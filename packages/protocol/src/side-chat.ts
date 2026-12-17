import type { ReasoningEffort } from "./index.js";

export const CODEX_SIDE_CHAT_CAPABILITY = "codex_side_chat_v1";
export const SIDE_CHAT_PROMPT_LIMIT = 16_000;
export const SIDE_CHAT_OUTPUT_LIMIT = 96_000;
export const SIDE_CHAT_TAB_LIMIT = 8;

export type SideChatSource = { threadId: string; lastTurnId: string };

export type ControlSideChatMessage = { type: "control.sideChat"; chatId: string } & (
  | { action: "start"; turnId: string; workspaceId: string; source: SideChatSource | null; model: string | null;
      effort: ReasoningEffort | null; prompt: string; create: boolean }
  | { action: "stop"; turnId: string }
  | { action: "close" }
);

export type SideChatTurnStatus = "queued" | "starting" | "running" | "stopping" | "completed" | "interrupted" | "failed";
export const SIDE_CHAT_PROGRESS_PHASES = ["loading_context", "analyzing", "working", "searching", "compacting", "retrying", "answering"] as const;
export type SideChatProgressPhase = typeof SIDE_CHAT_PROGRESS_PHASES[number];

export interface SideChatTurnView {
  id: string;
  prompt: string;
  status: SideChatTurnStatus;
  submittedAt?: number;
  progress?: SideChatProgressPhase;
  replies: Array<{ id: string; text: string }>;
  truncated: boolean;
  error?: string;
}

export interface SideChatView {
  id: string;
  inherited: boolean;
  error: string | null;
  expiresAt?: number;
  turns: SideChatTurnView[];
}

export interface SideChatSnapshot {
  instanceId: string;
  revision: number;
  chats: SideChatView[];
}

export type AgentSideChatEvent =
  | { action: "running" | "deferred"; turnId: string }
  | { action: "progress"; turnId: string; phase: SideChatProgressPhase }
  | { action: "text"; turnId: string; itemId: string; text: string; replace: boolean }
  | { action: "finished"; turnId: string; status: "completed" | "interrupted" | "failed"; error?: string }
  | { action: "closed" }
  | { action: "lost"; error: string };

export interface AgentSideChatMessage {
  type: "agent.sideChat";
  chatId: string;
  event: AgentSideChatEvent;
}
