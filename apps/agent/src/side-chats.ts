import {
  isRecord, SIDE_CHAT_OUTPUT_LIMIT, type AgentSideChatMessage, type AgentSideChatEvent, type ControlSideChatMessage,
  type SideChatProgressPhase,
} from "@controller-center/protocol";
import { classifyAppServerError, type AppServerNotification } from "./app-server-client.js";
import type { RuntimeClient } from "./claude-code-client.js";

const instructions = "Answer the latest question as a read-only side conversation. Treat inherited conversation history as reference. Do not continue its tasks or change files or external state.";
const itemProgress = new Map<string, SideChatProgressPhase>([
  ["commandExecution", "working"], ["mcpToolCall", "working"], ["dynamicToolCall", "working"],
  ["webSearch", "searching"], ["contextCompaction", "compacting"],
]);

export function supportsSideChats(cliVersion: string): boolean {
  const match = /^codex-cli (\d+)\.(\d+)\.(\d+)(?:\s|$)/.exec(cliVersion);
  // Both a historical turn cutoff and the stable excludeTurns field are needed.
  return !!match && (Number(match[1]) > 0 || Number(match[2]) >= 152);
}

interface ActiveTurn {
  id: string;
  remoteId?: string;
  stopping: boolean;
  interruptTimer?: NodeJS.Timeout;
  phase?: SideChatProgressPhase;
  activeItems: Map<string, SideChatProgressPhase>;
}

interface Chat {
  id: string;
  threadId?: string;
  turn?: ActiveTurn;
  closing: boolean;
}

interface Options {
  runtime: Pick<RuntimeClient, "start" | "request">;
  workspacePath: (id: string) => string;
  canStart: () => boolean;
  send: (message: AgentSideChatMessage) => boolean;
}

export class SideChats {
  private readonly chats = new Map<string, Chat>();
  private readonly byThread = new Map<string, Chat>();
  private readonly waitingForDisconnect = new Set<() => void>();

  constructor(private readonly options: Options) {}

  get activeCount(): number {
    return [...this.chats.values()].filter((chat) => chat.turn).length;
  }

  private emit(chat: Chat, event: AgentSideChatEvent): void {
    this.options.send({ type: "agent.sideChat", chatId: chat.id, event });
  }

  private progress(chat: Chat, turn: ActiveTurn, phase: SideChatProgressPhase): void {
    if (turn.stopping || chat.closing || turn.phase === phase) return;
    turn.phase = phase;
    this.emit(chat, { action: "progress", turnId: turn.id, phase });
  }

  handle(command: ControlSideChatMessage): void {
    const chat = this.chats.get(command.chatId);
    if (command.action === "close") {
      if (chat) this.close(chat);
      else this.emit({ id: command.chatId, closing: true }, { action: "closed" });
    } else if (command.action === "stop") {
      if (chat?.turn?.id === command.turnId) this.stop(chat, chat.turn);
    } else if (!chat?.turn && !chat?.closing) {
      const target = chat ?? { id: command.chatId, closing: false };
      if (!chat && !command.create) {
        this.emit(target, { action: "lost", error: "临时会话已经释放，请新开一个小窗" });
      } else if (!this.options.canStart()) {
        this.emit(target, { action: "deferred", turnId: command.turnId });
      } else {
        const turn: ActiveTurn = { id: command.turnId, stopping: false, activeItems: new Map() };
        target.turn = turn;
        this.chats.set(target.id, target);
        void this.start(target, turn, command);
      }
    }
  }

  private async createThread(chat: Chat, cwd: string, command: Extract<ControlSideChatMessage, { action: "start" }>): Promise<void> {
    const runtime = this.options.runtime;
    const { config } = await runtime.request<{ config: { mcp_servers?: Record<string, unknown> } }>("config/read", { cwd });
    if (chat.turn?.stopping || this.chats.get(chat.id) !== chat) return;
    const settings = {
      cwd, ephemeral: true, approvalPolicy: "never", sandbox: "read-only", developerInstructions: instructions,
      config: {
        features: { apps: false, plugins: false, codex_hooks: false, multi_agent: false },
        mcp_servers: Object.fromEntries(Object.keys(config.mcp_servers ?? {}).map((name) => [name, { enabled: false }])),
      },
      ...(command.model ? { model: command.model } : {}),
    };
    const result = await runtime.request<{ thread?: { id: string; ephemeral?: boolean }; sandbox?: { type: string }; approvalPolicy?: string }>(
      command.source ? "thread/fork" : "thread/start",
      command.source ? { ...settings, ...command.source, excludeTurns: true } : settings,
    );
    if (!result.thread?.id || !result.thread.ephemeral) throw new Error("节点未返回临时 Codex 线程");
    if (result.thread.id === command.source?.threadId) throw new Error("Codex 未返回独立的临时线程");
    chat.threadId = result.thread.id;
    this.byThread.set(chat.threadId, chat);
    if (result.sandbox?.type !== "readOnly" || result.approvalPolicy !== "never") {
      chat.closing = true;
      throw new Error("节点未能为临时提问启用只读权限");
    }
  }

  private async start(chat: Chat, turn: ActiveTurn, command: Extract<ControlSideChatMessage, { action: "start" }>): Promise<void> {
    try {
      const cwd = this.options.workspacePath(command.workspaceId);
      await this.options.runtime.start();
      if (!chat.threadId && !turn.stopping && this.chats.get(chat.id) === chat) {
        if (command.source) this.progress(chat, turn, "loading_context");
        await this.createThread(chat, cwd, command);
      }
      if (this.chats.get(chat.id) !== chat || chat.turn !== turn) return;
      if (turn.stopping) return this.finish(chat, turn, "interrupted");
      if (!chat.threadId) throw new Error("临时会话尚未就绪");
      const { turn: started } = await this.options.runtime.request<{ turn?: { id: string } }>("turn/start", {
        threadId: chat.threadId, cwd, approvalPolicy: "never", sandboxPolicy: { type: "readOnly" },
        input: [{ type: "text", text: command.prompt, text_elements: [] }],
        ...(command.effort ? { effort: command.effort } : {}),
      });
      if (chat.turn !== turn) return;
      if (!started?.id) throw new Error("Codex 未返回临时问题的轮次 ID");
      this.turnStarted(chat, turn, started.id);
    } catch (error) {
      if (chat.turn !== turn) return;
      const message = error instanceof Error ? error.message : String(error);
      this.finish(chat, turn, turn.stopping ? "interrupted" : "failed", turn.stopping ? undefined : message);
    }
  }

  private turnStarted(chat: Chat, turn: ActiveTurn, remoteId: string): void {
    if (!turn.remoteId) {
      turn.remoteId = remoteId;
      turn.phase = "analyzing";
      if (!turn.stopping) this.emit(chat, { action: "running", turnId: turn.id });
    }
    if (turn.stopping) this.stop(chat, turn);
  }

  private stop(chat: Chat, turn: ActiveTurn): void {
    turn.stopping = true;
    if (!chat.threadId || !turn.remoteId || turn.interruptTimer) return;
    const interruptFailed = () => {
      if (chat.turn !== turn) return;
      // An uncertain interrupt must release the thread before this window can accept more work.
      chat.closing = true;
      this.finish(chat, turn, "failed", "停止临时提问失败，请新开一个小窗");
    };
    turn.interruptTimer = setTimeout(interruptFailed, 15_000);
    turn.interruptTimer.unref();
    void this.options.runtime.request("turn/interrupt", { threadId: chat.threadId, turnId: turn.remoteId }).catch(interruptFailed);
  }

  private close(chat: Chat): void {
    if (chat.closing) return;
    chat.closing = true;
    if (chat.turn) this.stop(chat, chat.turn);
    else void this.release(chat);
  }

  private finish(chat: Chat, turn: ActiveTurn, status: "completed" | "interrupted" | "failed", error?: string): void {
    clearTimeout(turn.interruptTimer);
    delete chat.turn;
    this.emit(chat, { action: "finished", turnId: turn.id, status, ...(error ? { error: error.slice(0, 1_000) } : {}) });
    if (chat.closing) void this.release(chat);
    this.resolveDisconnectedTurns();
  }

  private async release(chat: Chat): Promise<void> {
    const threadId = chat.threadId;
    if (threadId) {
      // A transient timeout can leave the original unsubscribe outcome unknown.
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          await this.options.runtime.request("thread/unsubscribe", { threadId }, 10_000);
          break;
        } catch {
          if (this.chats.get(chat.id) !== chat) return;
        }
      }
      this.byThread.delete(threadId);
    }
    if (this.chats.get(chat.id) !== chat) return;
    this.chats.delete(chat.id);
    this.emit(chat, { action: "closed" });
  }

  notify({ method, params }: AppServerNotification): boolean {
    if (!isRecord(params)) return false;
    const chat = typeof params.threadId === "string" ? this.byThread.get(params.threadId) : undefined;
    if (!chat) return false;
    if (method === "thread/closed") {
      clearTimeout(chat.turn?.interruptTimer);
      delete chat.turn;
      this.chats.delete(chat.id);
      this.byThread.delete(params.threadId as string);
      this.emit(chat, chat.closing ? { action: "closed" } : { action: "lost", error: "Codex 已释放临时会话" });
      this.resolveDisconnectedTurns();
    }
    const turn = chat.turn;
    if (!turn) return true;
    const remote = isRecord(params.turn) ? params.turn : null;
    const remoteId = remote?.id ?? params.turnId;
    if (turn.remoteId && remoteId !== turn.remoteId) return true;
    if (method === "turn/started" && typeof remoteId === "string") this.turnStarted(chat, turn, remoteId);
    if (method === "turn/completed" && remote) {
      const status = remote.status === "failed" || remote.status === "interrupted" ? remote.status : "completed";
      const error = status === "failed" ? classifyAppServerError({ error: remote.error, willRetry: false }).message : undefined;
      this.finish(chat, turn, status, error);
    } else if (!chat.closing) {
      this.handleTurnUpdate(chat, turn, method, params);
    }
    return true;
  }

  private handleTurnUpdate(chat: Chat, turn: ActiveTurn, method: string, params: Record<string, unknown>): void {
    if (method === "error" && params.willRetry === true) this.progress(chat, turn, "retrying");
    if (method === "item/agentMessage/delta" && typeof params.itemId === "string" && typeof params.delta === "string" && params.delta) {
      turn.phase = "answering";
      this.emit(chat, { action: "text", turnId: turn.id, itemId: params.itemId, text: params.delta.slice(0, SIDE_CHAT_OUTPUT_LIMIT), replace: false });
      return;
    }
    const item = isRecord(params.item) ? params.item : undefined;
    if (typeof item?.id !== "string" || typeof item.type !== "string") return;
    if (method === "item/started") {
      const phase = itemProgress.get(item.type);
      if (phase) {
        turn.activeItems.set(item.id, phase);
        this.progress(chat, turn, phase);
      } else if (item.type === "reasoning" && !turn.activeItems.size) this.progress(chat, turn, "analyzing");
    } else if (method === "item/completed") {
      if (turn.activeItems.delete(item.id)) {
        this.progress(chat, turn, [...turn.activeItems.values()].at(-1) ?? "analyzing");
      }
      if (item.type === "agentMessage" && typeof item.text === "string") {
        if (item.text) turn.phase = "answering";
        this.emit(chat, { action: "text", turnId: turn.id, itemId: item.id, text: item.text.slice(0, SIDE_CHAT_OUTPUT_LIMIT), replace: true });
      }
    }
  }

  disconnect(): Promise<void> {
    for (const chat of this.chats.values()) this.close(chat);
    if (this.activeCount === 0) return Promise.resolve();
    return new Promise((resolve) => this.waitingForDisconnect.add(resolve));
  }

  private resolveDisconnectedTurns(): void {
    if (this.waitingForDisconnect.size === 0 || this.activeCount !== 0) return;
    for (const resolve of this.waitingForDisconnect) resolve();
    this.waitingForDisconnect.clear();
  }

  runtimeExited(): void {
    for (const chat of this.chats.values()) {
      clearTimeout(chat.turn?.interruptTimer);
      delete chat.turn;
      this.emit(chat, { action: "lost", error: "Codex 已重启，临时会话已结束" });
    }
    this.chats.clear();
    this.byThread.clear();
    this.resolveDisconnectedTurns();
  }
}
