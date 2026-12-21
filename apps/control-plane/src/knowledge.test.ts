import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { ControlDatabase } from "./database.js";
import { registerKnowledgeRoutes } from "./knowledge.js";

const base = "/api/knowledge/notes";
const input = {
  title: "节点维护笔记", body: "记录中文关键词 % 的用法。", tags: ["维护", "维护", "排查"], pinned: false, revision: 0,
  source: { conversationId: "conversation-deleted", messageId: "message-deleted", title: "原对话标题" },
};

function open(filename: string) {
  const database = new ControlDatabase(filename, { recoverRuntimeState: false });
  const app = Fastify();
  registerKnowledgeRoutes(app, database);
  return {
    get: (id: string) => app.inject({ method: "GET", url: `${base}/${id}` }),
    put: (id: string, payload = input) => app.inject({ method: "PUT", url: `${base}/${id}`, payload }),
    list: (payload: { query: string; tag: string; before?: string }) => app.inject({ method: "POST", url: `${base}/search`, payload }),
    remove: (id: string, revision: number) => app.inject({ method: "DELETE", url: `${base}/${id}?revision=${revision}` }),
    async close() { await app.close(); database.close(); },
  };
}

describe("personal knowledge notes", () => {
  it("persists a snapshot across restarts, rejects stale edits, and handles retries", async () => {
    const directory = mkdtempSync(path.join(tmpdir(), "cc-knowledge-"));
    const filename = path.join(directory, "test.db");
    let notes = open(filename);
    try {
      expect((await notes.put("entry")).statusCode).toBe(201);
      expect((await notes.put("entry")).json().note.revision).toBe(1);
      await notes.close();
      notes = open(filename);

      const response = await notes.get("entry");
      expect(response.headers["cache-control"]).toBe("private, no-store");
      expect(response.json().note).toMatchObject({ body: input.body, source: input.source, tags: ["维护", "排查"] });
      expect((await notes.list({ query: "关键词 %", tag: "维护" })).json().data).toMatchObject([{ id: "entry", preview: input.body }]);
      expect((await notes.list({ query: "关键词 _", tag: "维护" })).json().data).toEqual([]);

      const update = { ...input, body: "保存后的正文", pinned: true, revision: 1 };
      expect((await notes.put("entry", update)).json().note).toMatchObject({ pinned: true, revision: 2 });
      expect((await notes.put("entry", update)).json().note.revision).toBe(2);
      expect((await notes.put("entry", { ...update, body: "旧页面上的内容" })).statusCode).toBe(409);
      expect((await notes.remove("entry", 1)).statusCode).toBe(409);
      expect((await notes.remove("entry", 2)).statusCode).toBe(204);
      expect((await notes.remove("entry", 2)).statusCode).toBe(204);
      expect((await notes.put("entry")).statusCode).toBe(404);
      expect((await notes.get("entry")).statusCode).toBe(404);
      expect((await notes.list({ query: "", tag: "" })).json()).toEqual({ data: [], tags: [], before: null });
    } finally {
      await notes.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("lists pinned notes first and paginates without duplicates", async () => {
    const notes = open(":memory:");
    try {
      for (let index = 0; index < 32; index++) {
        expect((await notes.put(`note-${index}`, { ...input, pinned: index === 0 })).statusCode).toBe(201);
      }
      const search = { query: "", tag: "" };
      const first = (await notes.list(search)).json();
      const second = (await notes.list({ ...search, before: first.before })).json();
      expect(first.data[0].id).toBe("note-0");
      expect(first.data).toHaveLength(30);
      expect(first.data[0]).not.toHaveProperty("body");
      expect(second.data).toHaveLength(2);
      expect(second.before).toBeNull();
      expect(new Set([...first.data, ...second.data].map((note) => note.id)).size).toBe(32);
      expect((await notes.list({ ...search, before: "invalid" })).statusCode).toBe(400);
    } finally {
      await notes.close();
    }
  });

  it("matches all search terms across fields and returns a literal excerpt around the match", async () => {
    const notes = open(":memory:");
    try {
      const body = `${"较早的内容。".repeat(42)} 建立反向隧道后，检查端口 8080 与 SIGTERM [示例]。`;
      expect((await notes.put("match", { ...input, title: "SSH 部署", body })).statusCode).toBe(201);
      expect((await notes.put("partial", { ...input, title: "SSH 部署", body: "只有反向隧道。" })).statusCode).toBe(201);
      const { data } = (await notes.list({ query: "ssh  反向隧道　端口 [示例]", tag: "维护" })).json();
      expect(data.map((note) => note.id)).toEqual(["match"]);
      const [note] = data;
      expect(note.preview).toMatch(/^….*反向隧道.*端口/u);
      expect(note.titleMatches.map(([start, end]) => note.title.slice(start, end))).toEqual(["SSH"]);
      expect(note.previewMatches.map(([start, end]) => note.preview.slice(start, end))).toEqual(["反向隧道", "端口", "[示例]"]);
      expect((await notes.list({ query: "反向隧道 .*", tag: "" })).json().data).toEqual([]);
    } finally {
      await notes.close();
    }
  });
});
