import Fastify from "fastify";
import type { WebSocket } from "ws";
import { describe, expect, it, vi } from "vitest";
import { CODEX_SIDE_CHAT_CAPABILITY, type AgentSideChatEvent, type ControlSideChatMessage, type SideChatSnapshot } from "@controller-center/protocol";
import { AgentConnections } from "./connections.js";
import { SideChats } from "./side-chats.js";

function setup() {
  const app = Fastify();
  const messages: ControlSideChatMessage[] = [];
  const connections = new AgentConnections();
  connections.set("node", "boot", {
    OPEN: 1, readyState: 1, send: (wire: string) => messages.push(JSON.parse(wire) as ControlSideChatMessage),
  } as unknown as WebSocket, [CODEX_SIDE_CHAT_CAPABILITY]);
  const sessions = new Set(["desktop", "phone"]);
  let lastTurnId = "last-completed";
  const chats = new SideChats(app, {
    connections,
    authenticated: (request) => {
      const session = request.headers["test-session"];
      return typeof session === "string" && sessions.has(session);
    },
    context: () => ({ nodeId: "node", workspaceId: "workspace", source: { threadId: "main", lastTurnId }, model: null, effort: null }),
    underMaintenance: () => false,
    hasCapacity: (_node, reserved) => 1 + reserved < 2,
    dispatch: (node) => chats.dispatchPending(node),
  });
  const url = (conversation: string) => `/api/conversations/${conversation}/side-chats`;
  const read = (session = "desktop", conversation = "main", keepAlive = false) => app.inject({
    method: "GET", url: `${url(conversation)}${keepAlive ? "?keepAlive=true" : ""}`, headers: { "test-session": session },
  });
  const snapshot = async (session?: string, conversation?: string) => (await read(session, conversation, true)).json<SideChatSnapshot>();
  const submit = (id: string, turnId = `turn-${id}`, create = true, session = "desktop", conversation = "main") => app.inject({
    method: "POST", url: `${url(conversation)}/${id}/turns`, headers: { "test-session": session },
    payload: { turnId, create, prompt: `question-${turnId}` },
  });
  const close = (id: string, session = "desktop") => app.inject({
    method: "DELETE", url: `${url("main")}/${id}`, headers: { "test-session": session },
  });
  const event = (id: string, event: AgentSideChatEvent, node = "node") => chats.handleAgent(node, { type: "agent.sideChat", chatId: id, event });
  return { app, messages, chats, read, snapshot, submit, close, event, revoke: (session: string) => sessions.delete(session),
    setLastTurnId: (id: string) => { lastTurnId = id; } };
}

describe("temporary Codex chats", () => {
  it("uses spare node capacity and freezes a queued chat's history when it is submitted", async () => {
    const test = setup();
    try {
      await test.submit("a");
      await test.submit("b");
      await test.submit("b");
      expect(test.messages).toMatchObject([{ action: "start", chatId: "a", source: { lastTurnId: "last-completed" } }]);
      expect((await test.snapshot()).chats.map((chat) => chat.turns.map((turn) => turn.status))).toEqual([["starting"], ["queued"]]);
      test.setLastTurnId("new-main-turn");
      test.event("a", { action: "finished", turnId: "turn-a", status: "completed" });
      expect(test.messages.at(-1)).toMatchObject({ action: "start", chatId: "b", source: { lastTurnId: "last-completed" } });
    } finally { await test.app.close(); }
  });

  it("shares transcripts across admin sessions and retains the slot until a shared chat closes", async () => {
    const test = setup();
    const notifications = [vi.fn(), vi.fn()];
    const unsubscribe = notifications.map((notify) => test.chats.subscribe(notify));
    try {
      await test.submit("a");
      test.event("a", { action: "progress", turnId: "turn-a", phase: "loading_context" });
      expect((await test.snapshot()).chats[0]?.turns[0]).toMatchObject({ status: "starting", progress: "loading_context", submittedAt: expect.any(Number) });
      test.event("a", { action: "running", turnId: "turn-a" });
      test.event("a", { action: "progress", turnId: "turn-a", phase: "working" });
      expect((await test.snapshot()).chats[0]?.turns[0]).toMatchObject({ status: "running", progress: "working", replies: [] });
      test.event("a", { action: "text", turnId: "turn-a", itemId: "answer", text: "partial", replace: false });
      test.event("a", { action: "text", turnId: "turn-a", itemId: "answer", text: "final", replace: true });
      test.event("a", { action: "text", turnId: "turn-a", itemId: "answer", text: "other node", replace: true }, "wrong-node");
      expect((await test.snapshot("phone")).chats[0]?.turns[0]).toMatchObject({ progress: "answering", replies: [{ id: "answer", text: "final" }] });
      for (const notify of notifications) expect(notify).toHaveBeenCalledWith("main");
      expect((await test.snapshot("phone", "other-conversation")).chats).toEqual([]);
      expect((await test.submit("a", "other-turn", false, "phone", "other-conversation")).statusCode).toBe(404);
      test.revoke("desktop");
      expect((await test.read()).statusCode).toBe(401);
      expect((await test.snapshot("phone")).chats.map((chat) => chat.id)).toEqual(["a"]);
      await test.close("a", "phone");
      expect((await test.snapshot("phone")).chats).toEqual([]);
      await test.submit("b", "turn-b", true, "phone");
      expect(test.chats.activeCount("node")).toBe(1);
      expect(test.messages.at(-1)).toMatchObject({ action: "close", chatId: "a" });
      test.event("a", { action: "closed" });
      expect(test.messages.at(-1)).toMatchObject({ action: "start", chatId: "b" });
      expect((await test.submit("a", "followup", false, "phone")).statusCode).toBe(404);
    } finally {
      for (const stopListening of unsubscribe) stopListening();
      await test.app.close();
    }
  });

  it("renews expiry on a read and a follow-up from another device, and releases the expired thread", async () => {
    const test = setup();
    vi.useFakeTimers({ toFake: ["Date"] });
    const start = Date.now();
    const minute = 60_000;
    try {
      const created = (await test.submit("a")).json<SideChatSnapshot>();
      expect(created.chats[0]?.expiresAt).toBe(start + 20 * minute);
      test.event("a", { action: "running", turnId: "turn-a" });
      test.event("a", { action: "finished", turnId: "turn-a", status: "completed" });

      vi.setSystemTime(start + 19 * minute);
      const passiveRead = (await test.read("phone")).json<SideChatSnapshot>();
      expect(passiveRead.chats[0]?.expiresAt).toBe(start + 20 * minute);
      const renewed = await test.snapshot("phone");
      expect(renewed.chats[0]?.expiresAt).toBe(start + 39 * minute);
      expect(renewed.revision).toBeGreaterThan(passiveRead.revision);

      vi.setSystemTime(start + 38 * minute);
      const followup = await test.submit("a", "followup", false, "phone");
      expect(followup.statusCode).toBe(200);
      expect(followup.json<SideChatSnapshot>().chats[0]?.expiresAt).toBe(start + 58 * minute);
      expect(test.messages.at(-1)).toMatchObject({ action: "start", chatId: "a", turnId: "followup", create: false });

      vi.setSystemTime(start + 57 * minute);
      test.chats.expire();
      expect(test.messages.some((message) => message.action === "close")).toBe(false);
      expect((await test.read("phone")).json<SideChatSnapshot>().chats.map((chat) => chat.id)).toEqual(["a"]);

      vi.setSystemTime(start + 58 * minute);
      expect((await test.submit("a", "too-late", false)).statusCode).toBe(404);
      expect(test.messages.at(-1)).toMatchObject({ action: "close", chatId: "a" });
      expect((await test.snapshot()).chats).toEqual([]);
      test.event("a", { action: "closed" });
      expect((await test.submit("new-chat")).statusCode).toBe(200);
    } finally {
      vi.useRealTimers();
      await test.app.close();
    }
  });
});
