import { describe, expect, it, vi } from "vitest";
import type { AgentSideChatMessage, ControlSideChatMessage } from "@controller-center/protocol";
import { SideChats, supportsSideChats } from "./side-chats.js";

const start: ControlSideChatMessage = {
  type: "control.sideChat", action: "start", chatId: "side", turnId: "question", workspaceId: "workspace",
  prompt: "Explain our decision", source: { threadId: "main", lastTurnId: "finished" }, model: null, effort: null, create: true,
};

function setup(result = { thread: { id: "private", ephemeral: true }, sandbox: { type: "readOnly" }, approvalPolicy: "never" }) {
  const request = vi.fn(async (method: string, _params: unknown) => {
    switch (method) {
      case "config/read": return { config: { mcp_servers: { outside: { enabled: true } } } };
      case "thread/fork": return result;
      case "turn/start": return { turn: { id: "private-turn" } };
      default: return {};
    }
  });
  const events: AgentSideChatMessage[] = [];
  const chats = new SideChats({
    runtime: { start: async () => {}, request: async <T>(method: string, params: unknown) => await request(method, params) as T },
    workspacePath: () => "/workspace", canStart: () => true,
    send: (event) => { events.push(event); return true; },
  });
  return { chats, request, events };
}

describe("side chat App Server lifecycle", () => {
  it("forks with read-only permissions and closes only the child thread", async () => {
    const { chats, request, events } = setup();
    chats.handle(start);
    await vi.waitFor(() => expect(events.at(-1)?.event.action).toBe("running"));
    expect(request).toHaveBeenCalledWith("thread/fork", expect.objectContaining({
      threadId: "main", lastTurnId: "finished", ephemeral: true, excludeTurns: true, sandbox: "read-only", approvalPolicy: "never",
      config: expect.objectContaining({ mcp_servers: { outside: { enabled: false } } }),
    }));
    expect(request).toHaveBeenCalledWith("turn/start", expect.objectContaining({ threadId: "private", sandboxPolicy: { type: "readOnly" } }));
    expect(chats.notify({ method: "item/agentMessage/delta", params: { threadId: "main", turnId: "other", itemId: "item", delta: "main" } })).toBe(false);
    chats.handle({ type: "control.sideChat", action: "close", chatId: "side" });
    expect(request).toHaveBeenCalledWith("turn/interrupt", { threadId: "private", turnId: "private-turn" });
    chats.notify({ method: "turn/completed", params: { threadId: "private", turn: { id: "private-turn", status: "interrupted" } } });
    await vi.waitFor(() => expect(events.at(-1)?.event.action).toBe("closed"));
    expect(request).toHaveBeenCalledWith("thread/unsubscribe", { threadId: "private" });
    expect(chats.activeCount).toBe(0);
  });

  it("releases a fork when the runtime cannot enforce the read-only policy", async () => {
    const { chats, request, events } = setup({ thread: { id: "private", ephemeral: true }, sandbox: { type: "dangerFullAccess" }, approvalPolicy: "never" });
    chats.handle(start);
    await vi.waitFor(() => expect(events.at(-1)?.event.action).toBe("closed"));
    expect(request.mock.calls.some(([method]) => method === "turn/start")).toBe(false);
    expect(events.find(({ event }) => event.action === "finished")?.event).toMatchObject({ action: "finished", status: "failed" });
    expect(supportsSideChats("codex-cli 0.146.0")).toBe(false);
    expect(supportsSideChats("codex-cli 0.152.0")).toBe(true);
    expect(supportsSideChats("codex-cli 0.177.4-alpha.1")).toBe(false);
  });

  it("reports preparation, tool activity and retry without exposing intermediate content", async () => {
    const { chats, events } = setup();
    chats.handle(start);
    await vi.waitFor(() => expect(events.at(-1)?.event.action).toBe("running"));
    const params = { threadId: "private", turnId: "private-turn" };
    expect(chats.notify({ method: "item/started", params: { ...params, turnId: "old-turn", item: { id: "late", type: "commandExecution" } } })).toBe(true);
    const command = { id: "cmd", type: "commandExecution", command: "private command" };
    const search = { id: "search", type: "webSearch", query: "private search" };
    for (const item of [command, search]) chats.notify({ method: "item/started", params: { ...params, item } });
    chats.notify({ method: "item/completed", params: { ...params, item: search } });
    chats.notify({ method: "item/completed", params: { ...params, item: command } });
    chats.notify({ method: "error", params: { ...params, willRetry: true, error: { message: "private upstream error" } } });
    chats.notify({ method: "item/reasoning/textDelta", params: { ...params, delta: "private reasoning" } });
    chats.notify({ method: "item/agentMessage/delta", params: { ...params, itemId: "response", delta: "Visible reply" } });
    expect(events.map(({ event }) => event)).toEqual([
      { action: "progress", turnId: "question", phase: "loading_context" },
      { action: "running", turnId: "question" },
      { action: "progress", turnId: "question", phase: "working" },
      { action: "progress", turnId: "question", phase: "searching" },
      { action: "progress", turnId: "question", phase: "working" },
      { action: "progress", turnId: "question", phase: "analyzing" },
      { action: "progress", turnId: "question", phase: "retrying" },
      { action: "text", turnId: "question", itemId: "response", text: "Visible reply", replace: false },
    ]);
  });
});
