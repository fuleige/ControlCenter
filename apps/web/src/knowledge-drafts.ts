import { isRecord } from "@controller-center/protocol";

export interface KnowledgeSource {
  conversationId: string;
  messageId: string;
  title: string;
}

export interface KnowledgeDraft {
  id: string;
  title: string;
  body: string;
  tags: string[];
  source: KnowledgeSource | null;
  pinned: boolean;
  revision: number;
}

export interface DraftFields {
  title: string;
  body: string;
  tags: string;
}

interface StoredDraft {
  base: KnowledgeDraft;
  fields: DraftFields;
  updatedAt: number;
}

const prefix = "controller-center:knowledge-draft:";

function draftKey(base: KnowledgeDraft): string {
  if (base.revision) return `${prefix}note:${base.id}`;
  if (!base.source) return `${prefix}new`;
  return `${prefix}capture:${JSON.stringify([base.source.conversationId, base.source.messageId])}`;
}

function parseDraft(raw: string): StoredDraft | null {
  try {
    const data: unknown = JSON.parse(raw);
    if (!isRecord(data) || typeof data.updatedAt !== "number" || !Number.isFinite(data.updatedAt)) return null;
    const { base, fields } = data;
    if (!isRecord(base) || !isRecord(fields) || typeof base.id !== "string" || typeof base.revision !== "number"
      || typeof base.title !== "string" || typeof base.body !== "string" || typeof base.pinned !== "boolean"
      || !Array.isArray(base.tags) || base.tags.some((tag) => typeof tag !== "string")
      || typeof fields.title !== "string" || typeof fields.body !== "string" || typeof fields.tags !== "string") return null;
    const source = base.source;
    if (source !== null && (!isRecord(source) || typeof source.conversationId !== "string"
      || typeof source.messageId !== "string" || typeof source.title !== "string")) return null;
    return data as unknown as StoredDraft;
  } catch {
    return null;
  }
}

export function readKnowledgeDraft(base: KnowledgeDraft): { draft: StoredDraft; token: string } | null {
  try {
    const token = window.localStorage.getItem(draftKey(base));
    const draft = token ? parseDraft(token) : null;
    return token && draft && draftKey(draft.base) === draftKey(base) ? { draft, token } : null;
  } catch {
    return null;
  }
}

export function writeKnowledgeDraft(base: KnowledgeDraft, fields: DraftFields): string | null {
  try {
    const token = JSON.stringify({ base, fields, updatedAt: Date.now() });
    window.localStorage.setItem(draftKey(base), token);
    return token;
  } catch {
    return null;
  }
}

export function clearKnowledgeDraft(base: KnowledgeDraft, token: string | null): void {
  if (!token) return;
  try {
    const key = draftKey(base);
    if (window.localStorage.getItem(key) === token) window.localStorage.removeItem(key);
  } catch { /* Leave the stored draft available if storage is temporarily unavailable. */ }
}

export function listKnowledgeDrafts(): StoredDraft[] {
  try {
    const drafts: StoredDraft[] = [];
    for (let index = 0; index < window.localStorage.length; index++) {
      const key = window.localStorage.key(index);
      if (!key?.startsWith(prefix)) continue;
      const raw = window.localStorage.getItem(key);
      const draft = raw ? parseDraft(raw) : null;
      if (draft && draftKey(draft.base) === key) drafts.push(draft);
    }
    return drafts.sort((left, right) => right.updatedAt - left.updatedAt);
  } catch {
    return [];
  }
}
