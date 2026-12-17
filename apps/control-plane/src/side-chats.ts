import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import {
  CODEX_SIDE_CHAT_CAPABILITY, isRecord, SIDE_CHAT_OUTPUT_LIMIT, SIDE_CHAT_PROGRESS_PHASES, SIDE_CHAT_PROMPT_LIMIT, SIDE_CHAT_TAB_LIMIT,
  type AgentSideChatMessage, type ReasoningEffort, type SideChatSnapshot, type SideChatSource, type SideChatTurnStatus, type SideChatTurnView,
} from "@controller-center/protocol";
import type { AgentConnections } from "./connections.js";

const idleMs = 20 * 60_000;
const maxChats = 64;
const maxTurns = 24;
const maxChatOutput = SIDE_CHAT_OUTPUT_LIMIT * 2;
const activeStates = new Set<SideChatTurnStatus>(["starting", "running", "stopping"]);

interface SideChatContext {
  nodeId: string;
  workspaceId: string;
  source: SideChatSource | null;
  model: string | null;
  effort: ReasoningEffort | null;
}

interface Chat extends SideChatContext {
  id: string;
  conversationId: string;
  turns: SideChatTurnView[];
  touchedAt: number;
  established: boolean;
  closing: boolean;
  error?: string;
  notifyTimer?: NodeJS.Timeout;
}

interface Options {
  connections: AgentConnections;
  authenticated: (request: FastifyRequest) => boolean;
  context: (conversationId: string) => SideChatContext;
  underMaintenance: (nodeId: string) => boolean;
  hasCapacity: (nodeId: string, reserved: number) => boolean;
  dispatch: (nodeId: string) => void;
}

export class SideChatError extends Error {
  constructor(message: string, readonly statusCode = 409) { super(message); }
}

function identifier(value: unknown): string {
  if (typeof value !== "string" || !/^[\w-]{1,128}$/.test(value)) throw new SideChatError("临时提问请求 ID 无效", 400);
  return value;
}

function visibleIn(chat: Chat, conversationId: string): boolean {
  return !chat.closing && chat.conversationId === conversationId;
}

type Route = { Params: { id: string; chatId: string }; Querystring: { keepAlive?: string }; Body: unknown };

/** Temporary chat transcripts and runs live in memory under their parent conversation. */
export class SideChats {
  private readonly chats = new Map<string, Chat>();
  private readonly listeners = new Set<(conversationId: string) => void>();
  private readonly instanceId = randomUUID();
  private revision = 0;

  constructor(app: FastifyInstance, private readonly options: Options) {
    const base = "/api/conversations/:id/side-chats";
    app.get<Route>(base, async (request, reply) => {
      reply.header("Cache-Control", "no-store");
      return this.snapshot(this.conversationId(request), request.query.keepAlive === "true");
    });
    app.post<Route>(`${base}/:chatId/turns`, async (request, reply) => {
      reply.header("Cache-Control", "no-store");
      const conversationId = this.conversationId(request);
      const body = isRecord(request.body) ? request.body : {};
      const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
      if (!prompt || prompt.length > SIDE_CHAT_PROMPT_LIMIT) throw new SideChatError(`请输入 1–${SIDE_CHAT_PROMPT_LIMIT} 个字符`, 400);
      this.enqueue(conversationId, identifier(request.params.chatId), identifier(body.turnId), prompt, body.create === true);
      return this.snapshot(conversationId);
    });
    app.post<Route>(`${base}/:chatId/stop`, async (request, reply) => {
      reply.header("Cache-Control", "no-store");
      const conversationId = this.conversationId(request);
      const body = isRecord(request.body) ? request.body : {};
      const chat = this.chats.get(request.params.chatId);
      if (!chat || !visibleIn(chat, conversationId)) throw new SideChatError("这个小窗已关闭或已过期", 404);
      this.stop(chat, identifier(body.turnId));
      return this.snapshot(conversationId);
    });
    app.delete<Route>(`${base}/:chatId`, async (request, reply) => {
      const conversationId = this.conversationId(request);
      const chat = this.chats.get(request.params.chatId);
      if (chat && visibleIn(chat, conversationId)) this.closeChat(chat);
      return reply.code(204).send();
    });
  }

  private conversationId(request: FastifyRequest<Route>): string {
    if (!this.options.authenticated(request)) throw new SideChatError("登录状态已失效", 401);
    this.expire();
    return request.params.id;
  }

  private snapshot(conversationId: string, touch = false): SideChatSnapshot {
    const accessedAt = Date.now();
    const chats = [...this.chats.values()].filter((chat) => visibleIn(chat, conversationId)).map((chat) => {
      if (touch && chat.touchedAt !== accessedAt) {
        chat.touchedAt = accessedAt;
        this.revision++;
      }
      return { id: chat.id, inherited: !!chat.source, error: chat.error ?? null, expiresAt: chat.touchedAt + idleMs, turns: chat.turns };
    });
    return { instanceId: this.instanceId, revision: this.revision, chats };
  }

  private enqueue(conversationId: string, id: string, turnId: string, prompt: string, create: boolean): void {
    let chat = this.chats.get(id);
    if (!chat && !create) throw new SideChatError("这个小窗已关闭或已过期", 404);
    if (chat) {
      if (!visibleIn(chat, conversationId)) throw new SideChatError("这个小窗已关闭或已过期", 404);
      const previous = chat.turns.find((turn) => turn.id === turnId);
      if (previous) {
        if (previous.prompt !== prompt) throw new SideChatError("请求 ID 已用于另一条提问");
        chat.touchedAt = Date.now();
        this.revision++;
        return;
      }
      if (chat.error) throw new SideChatError(chat.error);
      const last = chat.turns.at(-1);
      if (last && (last.status === "queued" || activeStates.has(last.status))) throw new SideChatError("等小窗当前问题结束后再追问");
      if (chat.turns.length >= maxTurns) throw new SideChatError("这个小窗已达到提问上限，请另开一个小窗");
    }
    const context = this.options.context(conversationId);
    if (!this.options.connections.hasCapability(context.nodeId, CODEX_SIDE_CHAT_CAPABILITY)) {
      throw new SideChatError("临时提问需要在线的 Codex 节点，以及支持此功能的 Agent 和 Codex CLI");
    }
    if (this.options.underMaintenance(context.nodeId)) throw new SideChatError("节点正在维护，请稍后再提问");
    const submittedAt = Date.now();
    if (!chat) {
      const tabs = [...this.chats.values()].filter((item) => visibleIn(item, conversationId));
      if (tabs.length >= SIDE_CHAT_TAB_LIMIT || this.chats.size >= maxChats) throw new SideChatError("临时提问小窗已满，请先关闭一个", 429);
      chat = { ...context, conversationId, id, turns: [], touchedAt: submittedAt, established: false, closing: false };
      this.chats.set(id, chat);
    }
    chat.touchedAt = submittedAt;
    chat.turns.push({ id: turnId, prompt, status: "queued", submittedAt, replies: [], truncated: false });
    this.changed(chat);
    this.options.dispatch(chat.nodeId);
  }

  activeCount(nodeId: string): number {
    return [...this.chats.values()].filter((chat) => {
      const turn = chat.turns.at(-1);
      return chat.nodeId === nodeId && !!turn && activeStates.has(turn.status);
    }).length;
  }

  hasActiveWork(nodeId: string): boolean {
    return this.activeCount(nodeId) > 0 || [...this.chats.values()].some((chat) =>
      chat.nodeId === nodeId && !chat.closing && chat.turns.at(-1)?.status === "queued");
  }

  dispatchPending(nodeId: string): void {
    if (!this.options.connections.hasCapability(nodeId, CODEX_SIDE_CHAT_CAPABILITY) || this.options.underMaintenance(nodeId)) return;
    let reserved = this.activeCount(nodeId);
    for (const chat of this.chats.values()) {
      const turn = chat.turns.at(-1);
      if (chat.nodeId !== nodeId || chat.closing || chat.error || turn?.status !== "queued") continue;
      if (!this.options.hasCapacity(nodeId, reserved)) break;
      if (!this.options.connections.send(nodeId, {
        type: "control.sideChat", action: "start", chatId: chat.id, turnId: turn.id, prompt: turn.prompt,
        workspaceId: chat.workspaceId, source: chat.source, model: chat.model, effort: chat.effort, create: !chat.established,
      })) break;
      turn.status = "starting";
      reserved++;
      this.changed(chat);
    }
  }

  handleAgent(nodeId: string, message: AgentSideChatMessage): void {
    const chat = this.chats.get(message.chatId);
    if (!chat || chat.nodeId !== nodeId || !isRecord(message.event)) return;
    const { event } = message;
    if (event.action === "closed" || event.action === "lost") {
      if (chat.closing) this.forget(chat);
      else this.lose(chat, event.action === "lost" && typeof event.error === "string" ? event.error.slice(0, 1_000) : "节点已释放临时会话");
      this.options.dispatch(nodeId);
      return;
    }
    const turn = chat.turns.at(-1);
    if (!turn || event.turnId !== turn.id || !activeStates.has(turn.status)) return;
    if (event.action === "text") {
      if (chat.closing || typeof event.text !== "string" || typeof event.itemId !== "string") return;
      const changed = this.addText(chat, turn, event);
      if (turn.status === "running" && event.text && turn.progress !== "answering") {
        turn.progress = "answering";
        this.changed(chat);
      } else if (changed) this.changed(chat, true);
      return;
    }
    if (event.action === "running") {
      chat.established = true;
      if (turn.status === "starting") {
        turn.status = "running";
        turn.progress = "analyzing";
      }
    } else if (event.action === "progress") {
      if (chat.closing || turn.status === "stopping" || turn.progress === event.phase || !SIDE_CHAT_PROGRESS_PHASES.includes(event.phase)) return;
      turn.progress = event.phase;
    } else if (event.action === "deferred") {
      turn.status = turn.status === "stopping" ? "interrupted" : "queued";
      delete turn.progress;
    } else if (event.action === "finished" && ["completed", "interrupted", "failed"].includes(event.status)) {
      turn.status = event.status;
      delete turn.progress;
      if (typeof event.error === "string") turn.error = event.error.slice(0, 1_000);
      this.options.dispatch(nodeId);
    } else return;
    this.changed(chat);
  }

  private addText(chat: Chat, turn: SideChatTurnView, event: Extract<AgentSideChatMessage["event"], { action: "text" }>): boolean {
    let reply = turn.replies.find((item) => item.id === event.itemId);
    if (!reply && turn.replies.length >= 32) {
      if (turn.truncated) return false;
      turn.truncated = true;
      return true;
    }
    const prior = reply?.text ?? "";
    const turnLength = turn.replies.reduce((sum, item) => sum + item.text.length, 0);
    const chatLength = chat.turns.reduce((sum, item) => sum + item.replies.reduce((length, text) => length + text.text.length, 0), 0);
    const allowance = Math.min(SIDE_CHAT_OUTPUT_LIMIT - turnLength, maxChatOutput - chatLength) + prior.length;
    const text = event.replace === true ? event.text : prior + event.text;
    const updated = text.slice(0, allowance);
    const truncated = turn.truncated || updated.length < text.length;
    if (updated === prior && truncated === turn.truncated) return false;
    turn.truncated = truncated;
    if (!reply) { reply = { id: event.itemId.slice(0, 128), text: "" }; turn.replies.push(reply); }
    reply.text = updated;
    return true;
  }

  private stop(chat: Chat, turnId: string): void {
    const turn = chat.turns.at(-1);
    if (!turn || turn.id !== turnId || turn.status === "stopping") return;
    if (turn.status === "queued") turn.status = "interrupted";
    else if (activeStates.has(turn.status)) {
      if (!this.options.connections.send(chat.nodeId, { type: "control.sideChat", action: "stop", chatId: chat.id, turnId })) {
        this.lose(chat, "节点连接已断开，临时会话已结束");
        return;
      }
      turn.status = "stopping";
    } else return;
    chat.touchedAt = Date.now();
    this.changed(chat);
  }

  private closeChat(chat: Chat): void {
    if (chat.closing) return;
    chat.closing = true;
    const sent = this.options.connections.hasCapability(chat.nodeId, CODEX_SIDE_CHAT_CAPABILITY)
      && this.options.connections.send(chat.nodeId, { type: "control.sideChat", action: "close", chatId: chat.id });
    const turn = chat.turns.at(-1);
    if (!sent || !turn || !activeStates.has(turn.status)) this.forget(chat);
    this.changed(chat);
  }

  private forget(chat: Chat): void {
    clearTimeout(chat.notifyTimer);
    this.chats.delete(chat.id);
  }

  private lose(chat: Chat, error: string): void {
    chat.error = error;
    const turn = chat.turns.at(-1);
    if (turn && (turn.status === "queued" || activeStates.has(turn.status))) turn.status = "failed";
    this.changed(chat);
  }

  nodeDisconnected(nodeId: string): void {
    for (const chat of this.chats.values()) {
      if (chat.nodeId !== nodeId) continue;
      if (chat.closing) this.forget(chat);
      else if (!chat.error) this.lose(chat, "节点连接已断开，临时会话已结束");
    }
  }

  closeConversation(conversationId: string): void {
    for (const chat of this.chats.values()) if (chat.conversationId === conversationId) this.closeChat(chat);
  }

  expire(): void {
    const cutoff = Date.now() - idleMs;
    for (const chat of this.chats.values()) if (chat.touchedAt <= cutoff) this.closeChat(chat);
  }

  private changed(chat: Chat, streaming = false): void {
    this.revision++;
    if (streaming && chat.notifyTimer) return;
    clearTimeout(chat.notifyTimer);
    delete chat.notifyTimer;
    const notify = () => {
      delete chat.notifyTimer;
      for (const listener of this.listeners) listener(chat.conversationId);
    };
    if (streaming) { chat.notifyTimer = setTimeout(notify, 200); chat.notifyTimer.unref(); }
    else notify();
  }

  subscribe(listener: (conversationId: string) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }
}
