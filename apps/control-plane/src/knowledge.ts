import type { FastifyInstance } from "fastify";
import { isRecord } from "@controller-center/protocol";
import type { ControlDatabase } from "./database.js";

interface NoteRow {
  id: string;
  title: string;
  body: string;
  tags_json: string;
  source_json: string | null;
  pinned: number;
  revision: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

interface NoteSource {
  conversationId: string;
  messageId: string;
  title: string;
}

const notePath = "/api/knowledge/notes";
const pageSize = 30;
const noteIdPattern = /^[a-zA-Z0-9_-]{1,100}$/u;
type NoteRoute = { Params: { id: string } };
type Cursor = [pinned: number, updatedAt: string, id: string];

function noteView(row: NoteRow) {
  return {
    id: row.id, title: row.title, body: row.body, tags: JSON.parse(row.tags_json) as string[],
    source: row.source_json ? JSON.parse(row.source_json) as NoteSource : null,
    pinned: Boolean(row.pinned), revision: row.revision, createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

function decodeCursor(value: unknown): Cursor | null {
  if (typeof value !== "string" || value.length > 256) return null;
  try {
    const key: unknown = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (Array.isArray(key) && key.length === 3 && (key[0] === 0 || key[0] === 1)
      && typeof key[1] === "string" && Number.isFinite(Date.parse(key[1]))
      && typeof key[2] === "string" && noteIdPattern.test(key[2])) return [key[0], key[1], key[2]];
  } catch { /* Invalid cursors are rejected by the route. */ }
  return null;
}

function searchExcerpt(body: string, pattern: RegExp | null): string {
  const match = pattern ? body.matchAll(pattern).next().value : null;
  const start = Math.max(0, (match?.index ?? 0) - 24);
  const end = start + 180;
  return `${start ? "…" : ""}${body.slice(start, end)}${end < body.length ? "…" : ""}`;
}

function searchMatches(text: string, pattern: RegExp | null): Array<[number, number]> {
  return pattern ? Array.from(text.matchAll(pattern), (match) => [match.index, match.index + match[0].length]) : [];
}

function fields(input: unknown) {
  if (!isRecord(input) || typeof input.title !== "string" || typeof input.body !== "string" || typeof input.pinned !== "boolean"
    || typeof input.revision !== "number" || !Number.isSafeInteger(input.revision) || input.revision < 0 || !Array.isArray(input.tags)) return null;
  const title = input.title.trim();
  if (!title || title.length > 160 || !input.body.trim() || input.body.length > 128_000 || input.tags.length > 16) return null;
  const tags: string[] = [];
  for (const tag of input.tags) {
    if (typeof tag !== "string" || !tag.trim() || tag.trim().length > 32 || /[,，\r\n]/u.test(tag)) return null;
    tags.push(tag.trim());
  }
  let source: NoteSource | null = null;
  if (input.source != null) {
    const value = input.source;
    if (!isRecord(value) || typeof value.conversationId !== "string" || !value.conversationId || value.conversationId.length > 256
      || typeof value.messageId !== "string" || !value.messageId || value.messageId.length > 256
      || typeof value.title !== "string" || !value.title.trim() || value.title.length > 200) return null;
    source = { conversationId: value.conversationId, messageId: value.messageId, title: value.title };
  }
  return {
    title, body: input.body, pinned: Number(input.pinned), revision: input.revision,
    tags: JSON.stringify([...new Set(tags)]), source: source ? JSON.stringify(source) : null,
  };
}

export function registerKnowledgeRoutes(app: FastifyInstance, database: ControlDatabase): void {
  const { sqlite } = database;
  const read = sqlite.prepare("SELECT * FROM knowledge_notes WHERE id = ?");
  const readNote = (id: string) => read.get(id) as NoteRow | undefined;
  const list = sqlite.prepare(`
    SELECT id, title, CASE WHEN ? THEN body ELSE substr(body, 1, 181) END AS body, tags_json, pinned, updated_at
    FROM knowledge_notes
    WHERE deleted_at IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM json_each(?) AS term
        WHERE instr(lower(title), lower(term.value)) = 0 AND instr(lower(body), lower(term.value)) = 0
      )
      AND (? = '' OR EXISTS (SELECT 1 FROM json_each(tags_json) WHERE value = ?))
      AND (? IS NULL OR (pinned, updated_at, id) < (?, ?, ?))
    ORDER BY pinned DESC, updated_at DESC, id DESC
    LIMIT ?
  `);
  const tags = sqlite.prepare(`
    SELECT DISTINCT value FROM knowledge_notes, json_each(tags_json)
    WHERE deleted_at IS NULL ORDER BY value COLLATE NOCASE, value
  `);
  const insert = sqlite.prepare(`
    INSERT INTO knowledge_notes (id, title, body, tags_json, source_json, pinned, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING
  `);
  const update = sqlite.prepare(`
    UPDATE knowledge_notes SET title = ?, body = ?, tags_json = ?, pinned = ?, updated_at = ?, revision = revision + 1
    WHERE id = ? AND revision = ? AND deleted_at IS NULL
  `);
  // Keep only the ID and timestamps after deletion so a retried create cannot restore a deleted note.
  const remove = sqlite.prepare(`
    UPDATE knowledge_notes SET title = '', body = '', tags_json = '[]', source_json = NULL, pinned = 0,
      deleted_at = ?, updated_at = ?, revision = revision + 1
    WHERE id = ? AND revision = ? AND deleted_at IS NULL
  `);

  app.register(async (routes) => {
    // The parent application's administrator authentication applies to every knowledge route.
    routes.addHook("onRequest", (_request, reply, done) => {
      reply.header("Cache-Control", "private, no-store");
      done();
    });

    // Keep personal search terms in the request body rather than in access-log URLs.
    routes.post(`${notePath}/search`, async (request, reply) => {
      const input = request.body;
      if (!isRecord(input) || typeof input.query !== "string" || input.query.length > 120
        || typeof input.tag !== "string" || input.tag.length > 32) return reply.code(400).send({ error: "搜索条件无效" });
      const cursor = input.before == null ? null : decodeCursor(input.before);
      if (input.before != null && !cursor) return reply.code(400).send({ error: "列表位置无效，请重新搜索" });
      const query = [...new Set(input.query.trim().split(/\s+/u).filter(Boolean))];
      const pattern = query.length ? new RegExp(
        query.map((term) => term.replace(/[\\^$.*+?()[\]{}|]/gu, "\\$&")).join("|"), "giu",
      ) : null;
      const tag = input.tag.trim();
      const rows = list.all(Number(query.length > 0), JSON.stringify(query), tag, tag, cursor?.[2] ?? null,
        cursor?.[0] ?? null, cursor?.[1] ?? null, cursor?.[2] ?? null, pageSize + 1) as unknown as Array<
          Pick<NoteRow, "id" | "title" | "body" | "tags_json" | "pinned" | "updated_at">
        >;
      const page = rows.slice(0, pageSize);
      const last = page.at(-1);
      return {
        data: page.map((row) => {
          const preview = searchExcerpt(row.body, pattern);
          return {
            id: row.id, title: row.title, preview, tags: JSON.parse(row.tags_json) as string[],
            pinned: Boolean(row.pinned), updatedAt: row.updated_at,
            titleMatches: searchMatches(row.title, pattern), previewMatches: searchMatches(preview, pattern),
          };
        }),
        tags: tags.all().map((row) => String(row.value)),
        before: rows.length > pageSize && last
          ? Buffer.from(JSON.stringify([last.pinned, last.updated_at, last.id])).toString("base64url") : null,
      };
    });

    routes.get<NoteRoute>(`${notePath}/:id`, async (request, reply) => {
      const current = readNote(request.params.id);
      if (!current || current.deleted_at) return reply.code(404).send({ error: "笔记已删除或不存在" });
      return { note: noteView(current) };
    });

    routes.put<NoteRoute>(`${notePath}/:id`, async (request, reply) => {
      const { id } = request.params;
      const input = fields(request.body);
      if (!noteIdPattern.test(id) || !input) return reply.code(400).send({
        error: "请填写标题和正文。标题最多 160 字，正文最多 128000 字符，可添加最多 16 个标签，每个标签最多 32 字。",
      });
      const result = database.transaction(() => {
        const current = readNote(id);
        const now = new Date().toISOString();
        if (!current && input.revision === 0) {
          insert.run(id, input.title, input.body, input.tags, input.source, input.pinned, now, now);
          return { row: readNote(id), created: true };
        }
        if (!current || current.deleted_at) return { missing: true } as const;
        const identical = current.title === input.title && current.body === input.body && current.tags_json === input.tags
          && current.pinned === input.pinned && current.source_json === input.source;
        if (identical) return { row: current, created: false };
        if (current.revision !== input.revision || current.source_json !== input.source) return { conflict: true } as const;
        update.run(input.title, input.body, input.tags, input.pinned, now, id, input.revision);
        return { row: readNote(id), created: false };
      });
      if (result.conflict) return reply.code(409).send({ error: "这条笔记已在其他页面更新。请保留当前编辑内容，重新打开笔记后再保存。" });
      if (!result.row) return reply.code(404).send({ error: "笔记已删除或不存在" });
      return reply.code(result.created ? 201 : 200).send({ note: noteView(result.row) });
    });

    routes.delete<NoteRoute & { Querystring: { revision?: string } }>(`${notePath}/:id`, async (request, reply) => {
      const revision = Number(request.query.revision);
      if (!Number.isSafeInteger(revision) || revision < 1) return reply.code(400).send({ error: "笔记版本无效" });
      const { id } = request.params;
      const now = new Date().toISOString();
      const deleted = remove.run(now, now, id, revision).changes > 0;
      const current = deleted ? undefined : readNote(id);
      if (current && !current.deleted_at) return reply.code(409).send({ error: "这条笔记已更新，请重新打开后再删除" });
      return reply.code(204).send();
    });
  });
}
