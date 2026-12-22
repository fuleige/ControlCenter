import {
  Children,
  lazy,
  Suspense,
  isValidElement,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type FormEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { NodeToolButtons, openNodeTerminal } from "./NodeToolButtons";
import { ConversationTerminal } from "./ConversationTerminal";
import { AgentMaintenanceDialog } from "./AgentMaintenanceDialog";
import { nodeFilesPath } from "./node-tools-api";
import { ToolIcon } from "./node-tools-ui";
import { copyToClipboard } from "./clipboard";
import { ChatAttachmentPreview } from "./ChatAttachmentPreview";
import { NodeQuotaDialog } from "./NodeQuotaDialog";
import { runtimeDefaults, runtimeLabel, supportsFastMode } from "./conversation-options";
import { OutputSpeed } from "./OutputSpeed";
import { RuntimeIcon } from "./RuntimeIcon";
import { SideChatPanel } from "./SideChatPanel";
import { defaultThemeTimeZone, saveAppearancePreferences, setTheme, themeTimeZones, useAppearancePreferences, useTheme, type AppearancePreferences, type Theme } from "./theme";
import { KnowledgeEditor, KnowledgePage } from "./KnowledgePage";
import type { KnowledgeDraft } from "./knowledge-drafts";
import { CODEX_SIDE_CHAT_CAPABILITY, TERMINAL_SESSION_CAPABILITY, type TerminalSessionView } from "@controller-center/protocol";
import { groupNodeMachines, machineRuntimeLabels, mergeMachineWorkspaces, type MachineWorkspace, type NodeMachine } from "./node-machines";
import { agentPackageTargetLabel, macOSPackageVerification, selectAgentPackage } from "./agent-package-ui";
const NodeToolsPage = lazy(() => import("./NodeToolsPage"));
import "./node-tools.css";
import { createPortal } from "react-dom";
import { useVirtualizer } from "@tanstack/react-virtual";
import ReactMarkdown from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import rehypeKatex from "rehype-katex";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import rehypeSlug from "rehype-slug";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import {
  ApiError,
  compactConversation,
  deleteConversation,
  deleteConversationOpenedFile,
  dismissTaskError,
  createEnrollmentToken,
  createNodeWorkspace,
  deleteNode,
  deleteNodeWorkspace,
  createAttachmentUpload,
  deleteAttachmentUpload,
  downloadAgentPackage,
  createAgentPackageDownloadLink,
  fetchWorkspaceFileContent,
  getConversation,
  getWorkspaceFile,
  getAuthSession,
  getAgentPackageInfo,
  getSettings,
  getTaskCenter,
  getUserDialogue,
  interruptRun,
  isWorkspaceConcurrencyConflict,
  listConversations,
  listConversationOpenedFiles,
  listEnrollmentTokens,
  listNodeInventory,
  listNodeWorkspaces,
  listPendingApprovals,
  markAllNotificationsRead,
  clearTaskCenter,
  markConversationRead,
  markConversationUnread,
  loginAdmin,
  logoutAdmin,
  openWorkspaceFile,
  removeNodeRuntime,
  restoreNodeRuntime,
  retryRun,
  resolveApproval,
  revokeNodeAccess,
  revokeEnrollmentToken,
  startConversation,
  startRun,
  steerRun,
  streamUrl,
  updateConversation,
  updateNodeName,
  updateNodeWorkspace,
  updatePresence,
  updateSettings,
  uploadAttachmentContent,
  validateNodeWorkspace,
  formatErrorMessage,
} from "./api";
import type {
  Approval,
  AgentPackageInfo,
  AgentPackageDownloadLink,
  AttachmentRecord,
  Conversation,
  ConversationAttentionUpdate,
  ConversationCompaction,
  ConversationDetail,
  ConversationOpenedFile,
  ConversationTokenUsage,
  EnrollmentToken,
  GlobalSettings,
  Message,
  NodeQuota,
  NodeRecord,
  ReasoningEffort,
  Run,
  TaskCenterEntry,
  TaskCenterPolicy,
  UserDialogueDirection,
  Workspace,
  WorkspaceFileDescriptor,
} from "./types";
import { AttentionStateVersions } from "./attention-state";
import { BackLayer, useBackLayer } from "./back-navigation";
import { agentUpgradeTarget, contextLevel, quotaAlert, recordConnections, unstableReconnects, type QuotaAlert } from "./status-levels";
import { RefreshScheduler } from "./refresh-scheduler";

type MobilePane = "nodes" | "conversations" | "chat";
type PrimaryView = "workspace" | "tasks" | "knowledge";
type JsonRecord = Record<string, unknown>;
type BackgroundIssueSource = "nodes" | "conversations" | "detail" | "approvals" | "settings" | "tasks";

interface BackgroundIssue {
  source: BackgroundIssueSource;
  message: string;
  occurredAt: number;
}

const selectedNodeStorageKey = "controller-center:selected-node";
const selectedConversationStorageKey = "controller-center:selected-conversation";
const nodeConversationStorageKeyPrefix = "controller-center:selected-conversation-by-node:";
const draftRequestStorageKey = "controller-center:draft-request";
const nodesCollapsedStorageKey = "controller-center:nodes-collapsed";
const historyCollapsedStorageKey = "controller-center:history-collapsed";
const streamRevisionStorageKey = "controller-center:stream-revision";
const browserSessionStorageKey = "controller-center:browser-session";
const quotaSnapshotsStorageKey = "controller-center:quota-snapshots";
const navigationModifier = typeof navigator !== "undefined" && /Mac/u.test(navigator.platform) ? "Meta" : "Control";
const navigationShortcut = navigationModifier === "Meta" ? "⌘ + Shift" : "Ctrl + Shift";
const newConversationShortcut = `${navigationModifier}+Shift+Enter`;
const newConversationShortcutLabel = `${navigationShortcut} + Enter`;
const enrollmentRefreshIntervalMs = 10_000;
const connectedSafetySyncIntervalMs = 60_000;
const disconnectedFallbackSyncIntervalMs = 10_000;
const presenceHeartbeatIntervalMs = 25_000;
const conversationPageSize = 50;
export const conversationCacheLimit = 300;
const recentMessagePageSize = 60;
export const messageHistoryCacheLimit = 500;
const timelineBottomThreshold = 96;
const dialogueHoldDelayMs = 350;
const mobileLayoutMaxWidth = 840;

function isTimelineAwayFromBottom(element: HTMLElement): boolean {
  return element.scrollHeight - element.scrollTop - element.clientHeight >= timelineBottomThreshold;
}

function storedValue(key: string): string | null {
  try { return window.localStorage.getItem(key); } catch { return null; }
}

function storeValue(key: string, value: string | null): void {
  try {
    if (value) window.localStorage.setItem(key, value);
    else window.localStorage.removeItem(key);
  } catch {
    // Storage can be unavailable in private or embedded browser contexts.
  }
}

function sessionStoredValue(key: string): string | null {
  try { return window.sessionStorage.getItem(key); } catch { return null; }
}

function sessionStoreValue(key: string, value: string | null): void {
  try {
    if (value) window.sessionStorage.setItem(key, value);
    else window.sessionStorage.removeItem(key);
  } catch {
    // Storage can be unavailable in private or embedded browser contexts.
  }
}

function storedBoolean(key: string): boolean {
  return storedValue(key) === "true";
}

function nodeConversationStorageKey(nodeId: string): string {
  return `${nodeConversationStorageKeyPrefix}${encodeURIComponent(nodeId)}`;
}

function newDraftRequestId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `draft-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

interface TimelineEntry {
  id: string;
  at: string;
  kind: "user" | "agent";
  title?: string;
  content: string;
  attachmentIds: string[];
  complete?: boolean;
  outputStats?: Message["outputStats"];
}

function record(value: unknown): JsonRecord | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as JsonRecord : null;
}

function stringValue(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function formatDate(value: string): string {
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

function relativeTime(value: string): string {
  const seconds = Math.round((Date.now() - new Date(value).getTime()) / 1000);
  if (seconds < 30) return "刚刚";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟前`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} 小时前`;
  return formatDate(value);
}

function compactTokenCount(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "--";
  if (value < 1_000) return Math.round(value).toLocaleString("zh-CN");
  if (value < 1_000_000) return `${(value / 1_000).toFixed(value < 10_000 ? 1 : 0)}k`;
  return `${(value / 1_000_000).toFixed(value < 10_000_000 ? 1 : 0)}m`;
}

const activeCompactionStatuses = new Set<ConversationCompaction["status"]>(["queued", "dispatching", "running", "recovering"]);
const compactionStatusText: Partial<Record<TaskCenterEntry["status"], string>> = {
  queued: "等待节点压缩",
  dispatching: "正在启动压缩…",
  running: "正在压缩上下文…",
  recovering: "正在恢复压缩状态…",
  completed: "上下文已压缩",
  failed: "上下文压缩失败",
};

function CompactionStatusBar({ compaction, submitting }: {
  compaction: ConversationCompaction | null;
  submitting: boolean;
}) {
  const [expiredId, setExpiredId] = useState<string | null>(null);
  const completedId = compaction?.status === "completed" ? compaction.id : null;
  const finishedAt = compaction?.finishedAt;
  const completionDeadline = finishedAt ? Date.parse(finishedAt) + 4_000 : 0;
  useEffect(() => {
    if (!completedId || completionDeadline <= Date.now()) return;
    const timer = window.setTimeout(() => setExpiredId(completedId), completionDeadline - Date.now());
    return () => window.clearTimeout(timer);
  }, [completedId, completionDeadline]);

  const active = submitting || Boolean(compaction && activeCompactionStatuses.has(compaction.status));
  const showCompletion = completedId && expiredId !== completedId && completionDeadline > Date.now();
  if (!active && !showCompletion) return null;
  const status = submitting ? "dispatching" : compaction?.status ?? "queued";
  return <section className="run-float compaction-status" role="status" aria-label="当前压缩状态">
    <div className="run-float-detail">
      <strong className={`stream-state stream-state-${status}`}>
        {active && <i aria-hidden="true" />}{submitting ? "正在提交压缩…" : compactionStatusText[status]}
      </strong>
      {status === "completed" && compaction?.beforeContextTokens != null && compaction.afterContextTokens != null
        && <span>{compactTokenCount(compaction.beforeContextTokens)} → {compactTokenCount(compaction.afterContextTokens)} Token</span>}
    </div>
  </section>;
}

function ConversationUsageBar({
  usage,
  draft,
  compaction,
  disabled,
  recommended,
  onRequestCompact,
}: {
  usage: ConversationTokenUsage | null;
  draft: boolean;
  compaction: ConversationCompaction | null;
  disabled: boolean;
  recommended: boolean;
  onRequestCompact: () => void;
}) {
  if (draft) return null;
  const contextWindow = usage?.modelContextWindow ?? null;
  const context = usage && contextWindow ? contextLevel(usage.contextTokens, contextWindow) : null;
  const contextPercent = context?.percent ?? null;
  const exact = (value: number | null | undefined) => value === null || value === undefined ? "尚未获取" : `${value.toLocaleString("zh-CN")} Token`;
  const active = Boolean(compaction && activeCompactionStatuses.has(compaction.status));
  const label = compaction?.status === "queued"
    ? "等待节点"
    : compaction?.status === "dispatching"
      ? "正在启动"
      : compaction?.status === "running"
        ? "正在压缩"
        : compaction?.status === "recovering"
          ? "正在恢复"
          : compaction?.status === "failed"
            ? "重试压缩"
            : "压缩";
  return (
    <section className={`conversation-usage ${usage ? "" : "pending"}`} aria-label="当前会话 Token 使用情况">
      <span title={[exact(usage?.totalTokens), ...(usage?.outputTokens !== undefined ? [`累计输出：${exact(usage.outputTokens)}`] : []), ...(usage?.reasoningOutputTokens !== undefined ? [`其中推理：${exact(usage.reasoningOutputTokens)}`] : [])].join("\n")}><small>总计</small><strong>{compactTokenCount(usage?.totalTokens)}</strong></span>
      <span title={exact(contextWindow)}><small>窗口</small><strong>{compactTokenCount(contextWindow)}</strong></span>
      <span
        className={`context-usage context-${context?.level ?? "unknown"}`}
        title={usage && contextWindow
          ? `${usage.contextTokens.toLocaleString("zh-CN")} / ${contextWindow.toLocaleString("zh-CN")} Token\n占用 60% 起提示偏高，80% 起提示将满并建议压缩`
          : "尚未获取"}
      >
        <small>占用</small><strong>{contextPercent === null ? "--" : `${contextPercent}%`}</strong>
        {context && context.level !== "normal" && <em>{context.level === "critical" ? "将满" : "偏高"}</em>}
        {context && <i className="context-meter" aria-hidden="true"><b style={{ width: `${Math.min(100, context.percent)}%` }} /></i>}
      </span>
      <button
        type="button"
        className={`compact-button ${recommended ? "recommended" : ""} ${compaction?.status === "failed" ? "failed" : ""}`}
        disabled={disabled || active}
        title={active ? "上下文压缩正在进行" : recommended ? "上下文将满，建议压缩：概括当前有效上下文以释放空间" : "概括当前有效上下文以释放空间"}
        onClick={onRequestCompact}
      >
        {active && <i aria-hidden="true" />}{label}
      </button>
    </section>
  );
}

const statusText: Record<string, string> = {
  draft: "草稿",
  creating: "正在创建",
  ready: "就绪",
  error: "异常",
  queued: "排队中",
  dispatching: "正在投递",
  running: "执行中",
  waiting_approval: "等待审批",
  waiting_user: "等待操作",
  recovering: "恢复中",
  completed: "已完成",
  failed: "失败",
  interrupted: "已中断",
};

export function buildTimeline(detail: ConversationDetail | null): TimelineEntry[] {
  if (!detail) return [];
  const finishedRuns = new Set(detail.runs.filter((run) => ["completed", "failed", "interrupted"].includes(run.status)).map((run) => run.id));
  return detail.messages
    .map((message): TimelineEntry => ({
      id: message.id,
      at: message.createdAt,
      kind: message.role === "assistant" ? "agent" : "user",
      content: message.content,
      attachmentIds: message.attachmentIds,
      complete: message.complete || Boolean(message.runId && finishedRuns.has(message.runId)),
      outputStats: message.outputStats,
    }))
    .filter((entry) => entry.content.trim() || entry.attachmentIds.length > 0)
    .sort((left, right) => left.at.localeCompare(right.at));
}

function compareMessages(left: Message, right: Message): number {
  const timeOrder = left.createdAt.localeCompare(right.createdAt);
  if (timeOrder !== 0) return timeOrder;
  const roleOrder = (left.role === "user" ? 0 : 1) - (right.role === "user" ? 0 : 1);
  return roleOrder || left.id.localeCompare(right.id);
}

export function limitConversationCache(conversations: Conversation[]): Conversation[] {
  return conversations.slice(0, conversationCacheLimit);
}

export function boundedConversationDetail(
  detail: ConversationDetail,
  keep: "latest" | "oldest" = "latest",
  limit = messageHistoryCacheLimit,
): ConversationDetail {
  const sortedMessages = [...detail.messages].sort(compareMessages);
  const messages = sortedMessages.length <= limit
    ? sortedMessages
    : keep === "latest"
      ? sortedMessages.slice(-limit)
      : sortedMessages.slice(0, limit);
  const referencedAttachments = new Set(messages.flatMap((message) => message.attachmentIds));
  return {
    ...detail,
    messages,
    attachments: detail.attachments.filter((attachment) => referencedAttachments.has(attachment.id)),
  };
}

export function mergedConversationDetail(
  current: ConversationDetail | null,
  incoming: ConversationDetail,
  pageMode: "preserve" | "older" = "preserve",
): ConversationDetail {
  if (!current || current.conversation.id !== incoming.conversation.id) {
    return boundedConversationDetail(incoming, pageMode === "older" ? "oldest" : "latest");
  }
  const messages = new Map(current.messages.map((message) => [message.id, message]));
  for (const message of incoming.messages) {
    const existing = messages.get(message.id);
    if (!existing || message.revision >= existing.revision) messages.set(message.id, message);
  }
  const allMessages = [...messages.values()].sort(compareMessages);
  const mergedMessages = allMessages.length <= messageHistoryCacheLimit
    ? allMessages
    : pageMode === "older"
      ? allMessages.slice(0, messageHistoryCacheLimit)
      : allMessages.slice(-messageHistoryCacheLimit);
  const referencedAttachments = new Set(mergedMessages.flatMap((message) => message.attachmentIds));
  const attachments = new Map(current.attachments.map((attachment) => [attachment.id, attachment]));
  for (const attachment of incoming.attachments) attachments.set(attachment.id, attachment);
  return {
    ...incoming,
    messages: mergedMessages,
    attachments: [...attachments.values()].filter((attachment) => referencedAttachments.has(attachment.id)),
    messagePage: pageMode === "older" ? incoming.messagePage : current.messagePage,
  };
}

const animatedStatuses = new Set(["creating", "queued", "dispatching", "running", "recovering"]);
/** States that wait for a person; they pulse in amber so they stand out from ordinary work. */
const attentionStatuses = new Set(["waiting_approval", "waiting_user"]);

function StatusBadge({ status }: { status: string }) {
  return (
    <span className={`status status-${status}`}>
      {animatedStatuses.has(status) && <i className="status-spinner" aria-hidden="true" />}
      {attentionStatuses.has(status) && <i className="status-attention" aria-hidden="true" />}
      {statusText[status] ?? status}
    </span>
  );
}

function WorkspaceConcurrencyDialog({
  workspace,
  detail,
  busy,
  onCancel,
  onConfirm,
}: {
  workspace?: Pick<Workspace, "name" | "path"> | null;
  detail?: string;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  useBackLayer(true, () => { if (busy) return false; onCancel(); }, BackLayer.dialog);
  return (
    <div className="compact-confirm-backdrop" role="presentation">
      <section className="compact-confirm workspace-concurrency-confirm" role="dialog" aria-modal="true" aria-labelledby="workspace-concurrency-title">
        <span className="compact-confirm-icon" aria-hidden="true">!</span>
        <div>
          <h2 id="workspace-concurrency-title">当前工作区已有任务</h2>
          <p>{workspace
            ? <>“{workspace.name}”中已有任务正在运行或排队。继续后，多个任务可能同时修改 <code>{workspace.path}</code> 下的文件。</>
            : detail ?? "当前工作区已有任务正在运行或排队，继续后多个任务可能同时修改同一批文件。"}</p>
          <p className="compact-confirm-note">并发修改可能导致文件覆盖、补丁冲突或测试结果互相影响，请确认这些风险可以接受。</p>
          <div className="compact-confirm-actions">
            <button type="button" disabled={busy} onClick={onCancel}>取消</button>
            <button className="primary-button" type="button" autoFocus disabled={busy} onClick={onConfirm}>
              {busy ? "正在启动…" : "仍然继续"}
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}

function GaugeIcon() {
  return <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 4a7 7 0 0 0-5.6 11.2l1.2-.9A5.5 5.5 0 1 1 15.5 11c0 1.2-.4 2.4-1.1 3.3l1.2.9A7 7 0 0 0 10 4Zm3.6 3.4-4.4 3a1.3 1.3 0 1 0 1.7 1.8l2.7-4.8Z" /></svg>;
}

function PencilIcon() {
  return <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 13.7V16h2.3L15 7.3 12.7 5 4 13.7Zm12.8-8.3a.8.8 0 0 0 0-1.1l-1.1-1.1a.8.8 0 0 0-1.1 0l-1.1 1.1 2.3 2.3 1-1.2Z" /></svg>;
}

function TrashIcon() {
  return <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M6.5 3.5h7l.7 1.5H17v1.5H3V5h2.8l.7-1.5ZM5 8h10l-.7 8.5H5.7L5 8Zm3 1.5v5h1.3v-5H8Zm2.7 0v5H12v-5h-1.3Z" /></svg>;
}

function BellIcon() {
  return <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 2.5a4.2 4.2 0 0 0-4.2 4.2v2.1c0 1.1-.4 2.2-1.2 3l-.8.8v1.2h12.4v-1.2l-.8-.8a4.2 4.2 0 0 1-1.2-3V6.7A4.2 4.2 0 0 0 10 2.5Zm-1.7 12.7h3.4a1.7 1.7 0 0 1-3.4 0Z" /></svg>;
}

function SearchIcon() {
  return <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M8.7 3a5.7 5.7 0 1 0 3.5 10.2l3.9 3.9 1-1-3.9-3.9A5.7 5.7 0 0 0 8.7 3Zm0 1.5a4.2 4.2 0 1 1 0 8.4 4.2 4.2 0 0 1 0-8.4Z" /></svg>;
}

function HistoryIcon() {
  return <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 4.5h12V6H4V4.5Zm0 4.75h12v1.5H4v-1.5ZM4 14h8v1.5H4V14Z" /></svg>;
}

function FilesIcon() {
  return <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4.2 2.5h7.1l4.5 4.4v9.4c0 .7-.6 1.2-1.2 1.2H4.2c-.7 0-1.2-.6-1.2-1.2V3.7c0-.7.5-1.2 1.2-1.2Zm6.4 1.6H4.7v11.8h9.5V7.6h-3.6V4.1Zm1.6.7V6h1.3l-1.3-1.2ZM6.4 9h5.9v1.4H6.4V9Zm0 3h5.9v1.4H6.4V12Z" /></svg>;
}

function SettingsIcon() {
  return <svg viewBox="0 0 20 20" aria-hidden="true"><path d="m16.4 11.2 1.1.9-1.5 2.6-1.4-.5c-.5.4-1 .7-1.6.9l-.3 1.4h-3l-.3-1.4c-.6-.2-1.1-.5-1.6-.9l-1.4.5-1.5-2.6 1.1-.9a6.5 6.5 0 0 1 0-1.9l-1.1-.9 1.5-2.6 1.4.5c.5-.4 1-.7 1.6-.9l.3-1.4h3l.3 1.4c.6.2 1.1.5 1.6.9l1.4-.5 1.5 2.6-1.1.9a6.5 6.5 0 0 1 0 1.9ZM11.2 8a2.2 2.2 0 1 0 0 4.4 2.2 2.2 0 0 0 0-4.4Z" /></svg>;
}

function NodesIcon() {
  return <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 2.8h12a1.7 1.7 0 0 1 1.7 1.7v3A1.7 1.7 0 0 1 16 9.2H4a1.7 1.7 0 0 1-1.7-1.7v-3A1.7 1.7 0 0 1 4 2.8Zm0 1.5a.2.2 0 0 0-.2.2v3c0 .1.1.2.2.2h12a.2.2 0 0 0 .2-.2v-3a.2.2 0 0 0-.2-.2H4Zm0 6.5h12a1.7 1.7 0 0 1 1.7 1.7v3a1.7 1.7 0 0 1-1.7 1.7H4a1.7 1.7 0 0 1-1.7-1.7v-3A1.7 1.7 0 0 1 4 10.8Zm0 1.5a.2.2 0 0 0-.2.2v3c0 .1.1.2.2.2h12a.2.2 0 0 0 .2-.2v-3a.2.2 0 0 0-.2-.2H4Zm1.2-6.8h1.6V7H5.2V5.5Zm0 8h1.6V15H5.2v-1.5Z" /></svg>;
}

function PinIcon() {
  return <svg viewBox="0 0 20 20" aria-hidden="true"><path d="m12.8 3.2 4 4-1.4 1.4-1-.3-2.6 2.6.5 2-1 1-2.1-2.1-4.6 4.6-1-1 4.6-4.6-2.1-2.1 1-1 2 .5 2.6-2.6-.3-1 1.4-1.4Z" /></svg>;
}

function nodeShortLabel(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "?";
  const characters = Array.from(trimmed);
  if (/^[\p{Script=Han}]/u.test(trimmed)) return characters[0] ?? "?";
  return characters.slice(0, 2).join("").toUpperCase();
}

function reactNodeText(value: ReactNode): string {
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.map(reactNodeText).join("");
  if (isValidElement<{ children?: ReactNode }>(value)) return reactNodeText(value.props.children);
  return "";
}

export function normalizeMathMarkdown(source: string): string {
  let fence: { marker: string; length: number } | null = null;
  return source.split("\n").map((line) => {
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1][0] ?? "`";
      if (!fence) fence = { marker, length: fenceMatch[1].length };
      else if (fence.marker === marker && fenceMatch[1].length >= fence.length) fence = null;
      return line;
    }
    if (fence) return line;

    let normalized = "";
    let inlineCodeTicks = 0;
    for (let index = 0; index < line.length;) {
      if (line[index] === "`") {
        let count = 1;
        while (line[index + count] === "`") count += 1;
        normalized += line.slice(index, index + count);
        if (inlineCodeTicks === 0) inlineCodeTicks = count;
        else if (inlineCodeTicks === count) inlineCodeTicks = 0;
        index += count;
        continue;
      }
      if (inlineCodeTicks === 0 && line[index] === "\\") {
        const delimiter = line[index + 1];
        if (delimiter === "(" || delimiter === ")") {
          normalized += "$";
          index += 2;
          continue;
        }
        if (delimiter === "[" || delimiter === "]") {
          normalized += "$$";
          index += 2;
          continue;
        }
      }
      normalized += line[index];
      index += 1;
    }
    return normalized;
  }).join("\n");
}

export function previewLineNumberText(source: string): string {
  const content = source.replace(/(?:\r\n|\n|\r)$/u, "");
  const lineCount = content ? content.split(/\r\n|\n|\r/u).length : 1;
  if (lineCount > 100_000) return "";
  return Array.from({ length: lineCount }, (_, index) => String(index + 1)).join("\n");
}

function CopyableCodeBlock({
  children,
  node: _node,
  showLineNumbers = false,
  highlightedLine = null,
  lineAnchorPrefix,
  ...props
}: ComponentPropsWithoutRef<"pre"> & {
  node?: unknown;
  showLineNumbers?: boolean;
  highlightedLine?: number | null;
  lineAnchorPrefix?: string;
}) {
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const code = reactNodeText(children).replace(/\n$/, "");
  const lineNumbers = showLineNumbers ? previewLineNumberText(code) : "";
  const lineNumberValues = lineNumbers ? lineNumbers.split("\n") : [];
  const hasHighlightedLine = highlightedLine !== null && highlightedLine >= 1 && highlightedLine <= lineNumberValues.length;
  const codeElement = Children.toArray(children).find((child) => isValidElement(child));
  const className = isValidElement<{ className?: string }>(codeElement) ? codeElement.props.className ?? "" : "";
  const language = /(?:^|\s)language-([^\s]+)/.exec(className)?.[1] ?? "代码";

  useEffect(() => {
    if (copyState === "idle") return;
    const timer = window.setTimeout(() => setCopyState("idle"), 1800);
    return () => window.clearTimeout(timer);
  }, [copyState]);

  return (
    <div className="code-block">
      <div className="code-block-toolbar">
        <span>{language}</span>
        <button
          type="button"
          onClick={() => {
            void copyToClipboard(code)
              .then(() => setCopyState("copied"))
              .catch(() => setCopyState("failed"));
          }}
          aria-label="复制代码"
        >
          {copyState === "copied" ? "已复制" : copyState === "failed" ? "复制失败" : "复制"}
        </button>
      </div>
      <div className={`code-block-scroll ${lineNumbers ? "with-line-numbers" : ""}`}>
        {lineNumbers && <pre className="code-line-numbers" aria-hidden="true">{hasHighlightedLine ? <>
          {lineNumberValues.slice(0, highlightedLine - 1).join("\n")}{highlightedLine > 1 ? "\n" : ""}
          <span id={lineAnchorPrefix ? `${lineAnchorPrefix}-${highlightedLine}` : undefined} className="code-line-number-target">{highlightedLine}</span>
          {highlightedLine < lineNumberValues.length ? `\n${lineNumberValues.slice(highlightedLine).join("\n")}` : ""}
        </> : lineNumbers}</pre>}
        <pre {...props} className={[props.className, "code-block-content"].filter(Boolean).join(" ")}>{children}</pre>
      </div>
    </div>
  );
}

const markdownIdPrefix = "cc-md-";
const markdownSanitizeSchema = {
  ...defaultSchema,
  clobberPrefix: markdownIdPrefix,
  tagNames: [...new Set([...(defaultSchema.tagNames ?? []), "details", "summary"])],
  attributes: {
    ...defaultSchema.attributes,
    details: [...(defaultSchema.attributes?.details ?? []), "open"],
  },
  protocols: {
    ...defaultSchema.protocols,
    href: [...new Set([...(defaultSchema.protocols?.href ?? []), "file", "ftp", "http", "https", "mailto", "ssh", "tel", "ws", "wss"])],
    src: [...new Set([...(defaultSchema.protocols?.src ?? []), "file", "http", "https"])],
  },
};

let mermaidModulePromise: Promise<typeof import("mermaid")> | null = null;
let mermaidTheme: Theme | null = null;
let mermaidRenderSequence = 0;

function MermaidDiagram({ source }: { source: string }) {
  const theme = useTheme();
  const reactId = useId().replace(/[^a-zA-Z0-9_-]/gu, "");
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setSvg(null);
    setError(null);
    mermaidModulePromise ??= import("mermaid");
    void mermaidModulePromise
      .then(async ({ default: mermaid }) => {
        if (!active) return null;
        if (mermaidTheme !== theme) {
          mermaid.initialize({
            startOnLoad: false,
            securityLevel: "strict",
            theme: theme === "dark" ? "dark" : "neutral",
            suppressErrorRendering: true,
          });
          mermaidTheme = theme;
        }
        const renderId = `cc-mermaid-${reactId}-${++mermaidRenderSequence}`;
        return mermaid.render(renderId, source);
      })
      .then((result) => {
        if (active && result) setSvg(result.svg);
      })
      .catch((reason) => {
        if (active) setError(reason instanceof Error ? reason.message : "Mermaid 图表渲染失败");
      });
    return () => { active = false; };
  }, [reactId, source, theme]);

  if (error) return <div className="mermaid-error"><strong>Mermaid 图表渲染失败</strong><span>{error}</span><pre>{source}</pre></div>;
  if (!svg) return <div className="mermaid-loading"><span className="loading-spinner" />正在渲染 Mermaid 图表…</div>;
  return <div className="mermaid-diagram" dangerouslySetInnerHTML={{ __html: svg }} />;
}

function MarkdownPre({
  children,
  node: _node,
  showLineNumbers = false,
  highlightedLine = null,
  lineAnchorPrefix,
  ...props
}: ComponentPropsWithoutRef<"pre"> & {
  node?: unknown;
  showLineNumbers?: boolean;
  highlightedLine?: number | null;
  lineAnchorPrefix?: string;
}) {
  const codeElement = Children.toArray(children).find((child) => isValidElement<{ className?: string; children?: ReactNode }>(child));
  const className = isValidElement<{ className?: string }>(codeElement) ? codeElement.props.className ?? "" : "";
  if (/(?:^|\s)language-mermaid(?:\s|$)/u.test(className)) {
    return <MermaidDiagram source={reactNodeText(codeElement).replace(/\n$/u, "")} />;
  }
  return <CopyableCodeBlock
    {...props}
    showLineNumbers={showLineNumbers}
    highlightedLine={highlightedLine}
    lineAnchorPrefix={lineAnchorPrefix}
  >{children}</CopyableCodeBlock>;
}

const embeddedResourceFileLimit = 50;
const embeddedResourceByteLimit = 32 * 1024 * 1024;
const embeddedResourceConcurrency = 4;

interface LoadedEmbeddedResource {
  file: WorkspaceFileDescriptor;
  blob: Blob;
  objectUrl: string;
}

class EmbeddedWorkspaceResourceLoader {
  private readonly pending = new Map<string, Promise<LoadedEmbeddedResource>>();
  private readonly objectUrls = new Set<string>();
  private readonly queue: Array<() => void> = [];
  private active = 0;
  private totalBytes = 0;
  private disposed = false;

  constructor(private readonly conversationId: string) {}

  load(path: string, baseFileId?: string): Promise<LoadedEmbeddedResource> {
    if (this.disposed) return Promise.reject(new Error("文档预览已经关闭"));
    const key = `${baseFileId ?? ""}\0${path}`;
    const existing = this.pending.get(key);
    if (existing) return existing;
    if (this.pending.size >= embeddedResourceFileLimit) {
      return Promise.reject(new Error(`单个文档最多自动加载 ${embeddedResourceFileLimit} 个关联文件`));
    }
    const request = this.schedule(async () => {
      if (this.disposed) throw new Error("文档预览已经关闭");
      const file = await openWorkspaceFile(this.conversationId, path, baseFileId, { recordHistory: false });
      if (this.totalBytes + file.size > embeddedResourceByteLimit) {
        throw new Error("文档关联文件合计超过 32 MiB，已停止自动加载");
      }
      this.totalBytes += file.size;
      let blob: Blob;
      try {
        blob = await fetchWorkspaceFileContent(file);
      } catch (error) {
        this.totalBytes -= file.size;
        throw error;
      }
      const objectUrl = URL.createObjectURL(blob);
      if (this.disposed) {
        URL.revokeObjectURL(objectUrl);
        throw new Error("文档预览已经关闭");
      }
      this.objectUrls.add(objectUrl);
      return { file, blob, objectUrl };
    }).catch((error) => {
      this.pending.delete(key);
      throw error;
    });
    this.pending.set(key, request);
    return request;
  }

  dispose(): void {
    this.disposed = true;
    for (const url of this.objectUrls) URL.revokeObjectURL(url);
    this.objectUrls.clear();
    this.pending.clear();
  }

  private schedule<T>(work: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const start = () => {
        this.active += 1;
        void work().then(resolve, reject).finally(() => {
          this.active -= 1;
          this.queue.shift()?.();
        });
      };
      if (this.active < embeddedResourceConcurrency) start();
      else this.queue.push(start);
    });
  }
}

interface WorkspaceFileContext {
  conversationId: string;
  baseFileId?: string;
  baseDirectory?: string;
}

function WorkspaceFileLink({ path, fileContext, ...props }: Omit<ComponentPropsWithoutRef<"a">, "href"> & {
  path: string;
  fileContext: WorkspaceFileContext;
}) {
  return <a {...props} href={workspaceFileOpeningPath(path, fileContext)} target="_blank" rel="noreferrer noopener" />;
}

function LocalMarkdownImage({
  src,
  alt,
  fileContext,
  loadResource,
}: {
  src: string;
  alt: string;
  fileContext: WorkspaceFileContext;
  loadResource: (path: string, baseFileId?: string) => Promise<LoadedEmbeddedResource>;
}) {
  const [resource, setResource] = useState<LoadedEmbeddedResource | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { baseFileId } = fileContext;

  useEffect(() => {
    let active = true;
    setResource(null);
    setError(null);
    void loadResource(src, baseFileId)
      .then((value) => { if (active) setResource(value); })
      .catch((reason) => { if (active) setError(reason instanceof Error ? reason.message : "图片读取失败"); });
    return () => { active = false; };
  }, [baseFileId, loadResource, src]);

  if (error) return <WorkspaceFileLink className="local-image-error" title={error} path={src} fileContext={fileContext}>图片加载失败：{alt || src}</WorkspaceFileLink>;
  if (!resource) return <span className="local-image-loading"><span className="loading-spinner" />正在读取图片…</span>;
  return <WorkspaceFileLink className="local-image-preview" title="在新标签页打开图片" path={src} fileContext={fileContext}>
    <img src={resource.objectUrl} alt={alt} loading="lazy" />
  </WorkspaceFileLink>;
}

const uriSchemePattern = /^([a-z][a-z\d+.-]*):/iu;
const unsafeUriSchemes = new Set(["javascript", "data", "vbscript"]);

export interface WorkspaceFileReference {
  path: string;
  line: number | null;
  column: number | null;
}

function looksLikeWorkspaceFilePath(value: string): boolean {
  const path = value.trim();
  if (!path || path.includes("\n")) return false;
  if (/^file:/iu.test(path) || /^[a-z]:[\\/]/iu.test(path) || path.startsWith("\\\\")) return true;
  if (path.startsWith("/") || path.startsWith("./") || path.startsWith("../")) return true;
  if (path.includes("/") || path.includes("\\")) return true;
  return /(?:^|[\\/])(?:[^\\/]+\.[\p{L}][\p{L}\d]{0,15}|Dockerfile|Makefile|Jenkinsfile|Procfile|Gemfile|Rakefile)$/iu.test(path);
}

function strongInlineWorkspaceFilePath(value: string): boolean {
  const path = value.trim();
  return /^file:/iu.test(path)
    || /^[a-z]:[\\/]/iu.test(path)
    || path.startsWith("\\\\")
    || path.startsWith("/")
    || path.startsWith("./")
    || path.startsWith("../")
    || /(?:^|[\\/])(?:[^\\/]+\.[\p{L}][\p{L}\d]{0,15}|Dockerfile|Makefile|Jenkinsfile|Procfile|Gemfile|Rakefile)$/iu.test(path);
}

export function parseWorkspaceFileReference(value: string): WorkspaceFileReference {
  const original = value.trim();
  const candidate = original.replace(/[,.，。;；!！?？、]+$/u, "");
  const location = /^(.*?)(?:#L([1-9]\d*)(?:C([1-9]\d*))?(?:-L[1-9]\d*(?:C[1-9]\d*)?)?|:([1-9]\d*)(?::([1-9]\d*))?)$/iu.exec(candidate);
  const referencedPath = location?.[1] ?? "";
  const externalScheme = uriSchemePattern.exec(referencedPath)?.[1]?.toLowerCase();
  if (!location
    || !looksLikeWorkspaceFilePath(referencedPath)
    || externalScheme && externalScheme !== "file" && !/^[a-z]:[\\/]/iu.test(referencedPath)) {
    return { path: original, line: null, column: null };
  }
  const line = Number(location[2] ?? location[4]);
  const columnValue = location[3] ?? location[5];
  const column = columnValue ? Number(columnValue) : null;
  if (!Number.isSafeInteger(line) || line < 1 || column !== null && (!Number.isSafeInteger(column) || column < 1)) {
    return { path: original, line: null, column: null };
  }
  return { path: referencedPath, line, column };
}

export function isLocalWorkspaceHref(value: string): boolean {
  const href = value.trim();
  if (!href || href.startsWith("#") || href.startsWith("//")) return false;
  if (/^[a-z]:[\\/]/iu.test(href) || href.startsWith("\\\\")) return true;
  const scheme = uriSchemePattern.exec(href)?.[1]?.toLowerCase();
  return scheme ? scheme === "file" : true;
}

function isUnsafeHref(value: string): boolean {
  const scheme = uriSchemePattern.exec(value.trim())?.[1]?.toLowerCase();
  return Boolean(scheme && unsafeUriSchemes.has(scheme));
}

function safeMarkdownUrl(value: string): string {
  return isUnsafeHref(value) ? "" : value;
}

interface MarkdownAstNode {
  type: string;
  value?: string;
  url?: string;
  children?: MarkdownAstNode[];
  data?: { hProperties?: Record<string, unknown> };
  position?: {
    start?: { line?: number };
    end?: { line?: number };
  };
}

function fileReferenceNodes(value: string): MarkdownAstNode[] | null {
  const pattern = /(^|[^\p{L}\p{N}_./\\-])((?:(?:\.{0,2}[\\/]|[A-Za-z]:[\\/]|[\\/])?[^\s`"'<>()[\]{},，。；;！!?？、:：]+(?:[\\/][^\s`"'<>()[\]{},，。；;！!?？、:：]+)+|[\p{L}\p{N}_@.+~-]+\.[\p{L}][\p{L}\p{N}]{0,15})(?::[1-9]\d*(?::[1-9]\d*)?|#L[1-9]\d*(?:C[1-9]\d*)?))/giu;
  const nodes: MarkdownAstNode[] = [];
  let offset = 0;
  for (const match of value.matchAll(pattern)) {
    const prefix = match[1] ?? "";
    const reference = match[2] ?? "";
    const start = (match.index ?? 0) + prefix.length;
    const parsed = parseWorkspaceFileReference(reference);
    if (!parsed.line || !isLocalWorkspaceHref(parsed.path)) continue;
    if (start > offset) nodes.push({ type: "text", value: value.slice(offset, start) });
    nodes.push({
      type: "link",
      url: reference.includes("/") || reference.includes("\\") ? reference : `./${reference}`,
      children: [{ type: "text", value: reference }],
    });
    offset = start + reference.length;
  }
  if (!nodes.length) return null;
  if (offset < value.length) nodes.push({ type: "text", value: value.slice(offset) });
  return nodes;
}

function remarkWorkspaceFileReferences() {
  const protectedTypes = new Set(["code", "definition", "html", "image", "imageReference", "link", "linkReference"]);
  return (tree: MarkdownAstNode) => {
    const visit = (node: MarkdownAstNode) => {
      if (node.type === "link" && node.url) {
        const parsed = parseWorkspaceFileReference(node.url);
        if (parsed.line && !node.url.includes("/") && !node.url.includes("\\")) node.url = `./${node.url}`;
      }
      if (!node.children || protectedTypes.has(node.type)) return;
      node.children = node.children.flatMap((child) => {
        if (child.type === "text" && child.value) return fileReferenceNodes(child.value) ?? [child];
        visit(child);
        return [child];
      });
    };
    visit(tree);
  };
}

function remarkRenderedSourceLine(options?: { line?: number | null }) {
  const line = options?.line;
  const blockTypes = new Set(["blockquote", "code", "heading", "list", "listItem", "paragraph", "table", "tableRow", "thematicBreak"]);
  return (tree: MarkdownAstNode) => {
    if (!line || line < 1) return;
    let best: { node: MarkdownAstNode; contains: boolean; distance: number; span: number } | null = null;
    const visit = (node: MarkdownAstNode) => {
      const start = node.position?.start?.line;
      const end = node.position?.end?.line;
      if (blockTypes.has(node.type) && start && end) {
        const contains = start <= line && line <= end;
        const distance = contains ? 0 : Math.min(Math.abs(line - start), Math.abs(line - end));
        const span = end - start;
        if (!best
          || contains && !best.contains
          || contains === best.contains && distance < best.distance
          || contains === best.contains && distance === best.distance && span < best.span) {
          best = { node, contains, distance, span };
        }
      }
      node.children?.forEach(visit);
    };
    visit(tree);
    const target = (best as { node: MarkdownAstNode } | null)?.node;
    if (!target) return;
    target.data ??= {};
    target.data.hProperties = {
      ...target.data.hProperties,
      id: "workspace-markdown-source-target",
    };
  };
}

interface MarkdownContentProps {
  children: string;
  fileContext?: WorkspaceFileContext;
  loadEmbeddedResource?: (path: string, baseFileId?: string) => Promise<LoadedEmbeddedResource>;
  showCodeLineNumbers?: boolean;
  highlightedLine?: number | null;
  lineAnchorPrefix?: string;
  renderedSourceLine?: number | null;
}

function MarkdownContent({
  children,
  fileContext,
  loadEmbeddedResource,
  showCodeLineNumbers = false,
  highlightedLine = null,
  lineAnchorPrefix,
  renderedSourceLine = null,
}: MarkdownContentProps) {
  const markdown = useMemo(() => normalizeMathMarkdown(children), [children]);
  return (
    <div className="markdown-content">
      <ReactMarkdown
        remarkPlugins={[
          remarkGfm,
          remarkMath,
          remarkWorkspaceFileReferences,
          [remarkRenderedSourceLine, { line: renderedSourceLine }],
        ]}
        rehypePlugins={[
          rehypeRaw,
          rehypeSlug,
          [rehypeSanitize, markdownSanitizeSchema],
          [rehypeKatex, { strict: false, throwOnError: false }],
          rehypeHighlight,
        ]}
        urlTransform={safeMarkdownUrl}
        components={{
          pre: showCodeLineNumbers
            ? (props) => <MarkdownPre {...props} showLineNumbers highlightedLine={highlightedLine} lineAnchorPrefix={lineAnchorPrefix} />
            : MarkdownPre,
          a: ({ href = "", children: linkChildren, node: _node, ...props }) => {
            if (!href || isUnsafeHref(href)) return <span>{linkChildren}</span>;
            if (href.startsWith("#")) return <a {...props} href={`#${markdownIdPrefix}${href.slice(1)}`}>{linkChildren}</a>;
            if (fileContext && isLocalWorkspaceHref(href)) {
              return <WorkspaceFileLink {...props} path={href} fileContext={fileContext}>{linkChildren}</WorkspaceFileLink>;
            }
            return <a {...props} href={href} target="_blank" rel="noreferrer noopener">{linkChildren}</a>;
          },
          code: ({ className, children: codeChildren, node: _node, ...props }) => {
            const reference = reactNodeText(codeChildren).trim();
            const parsed = parseWorkspaceFileReference(reference);
            const isInlineReference = !className
              && !reference.includes("\n")
              && isLocalWorkspaceHref(parsed.path)
              && (parsed.line !== null || strongInlineWorkspaceFilePath(parsed.path));
            if (isInlineReference && fileContext) {
              const location = parsed.line ? `，第 ${parsed.line} 行${parsed.column ? `第 ${parsed.column} 列` : ""}` : "";
              return <WorkspaceFileLink
                className="local-file-reference"
                title={`打开 Agent 文件${location}`}
                path={reference}
                fileContext={fileContext}
              ><code {...props}>{codeChildren}</code></WorkspaceFileLink>;
            }
            return <code {...props} className={className}>{codeChildren}</code>;
          },
          img: ({ src = "", alt = "", node: _node, ...props }) => {
            if (!src || isUnsafeHref(src)) return <span className="local-image-unavailable">图片地址不可用</span>;
            if (fileContext && isLocalWorkspaceHref(src)) {
              if (loadEmbeddedResource) return <LocalMarkdownImage src={src} alt={alt} fileContext={fileContext} loadResource={loadEmbeddedResource} />;
              return <WorkspaceFileLink className="local-image-button" title={src} path={src} fileContext={fileContext}>查看 Agent 图片：{alt || src}</WorkspaceFileLink>;
            }
            return <img {...props} src={src} alt={alt} loading="lazy" referrerPolicy="no-referrer" />;
          },
        }}
      >
        {markdown}
      </ReactMarkdown>
    </div>
  );
}

export function parseDelimitedPreview(source: string, delimiter: "," | "\t"): { rows: string[][]; truncated: boolean } {
  const input = source.replace(/^\uFEFF/u, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let truncated = false;
  const pushRow = () => {
    row.push(cell);
    rows.push(row.slice(0, 100));
    if (row.length > 100) truncated = true;
    row = [];
    cell = "";
  };
  for (let index = 0; index < input.length; index += 1) {
    const character = input[index]!;
    if (character === '"') {
      if (quoted && input[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (character === delimiter && !quoted) {
      row.push(cell);
      cell = "";
    } else if ((character === "\n" || character === "\r") && !quoted) {
      if (character === "\r" && input[index + 1] === "\n") index += 1;
      pushRow();
      if (rows.length >= 1_001) {
        truncated = index < input.length - 1;
        break;
      }
    } else {
      cell += character;
    }
  }
  if (rows.length < 1_001 && (cell || row.length > 0)) pushRow();
  return { rows, truncated };
}

const sourceLanguageByExtension: Record<string, string> = {
  sh: "bash", bash: "bash", zsh: "bash", fish: "bash",
  py: "python", pyw: "python",
  js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascript",
  ts: "typescript", tsx: "typescript",
  go: "go", rs: "rust", java: "java",
  c: "c", h: "c", cc: "cpp", cpp: "cpp", cxx: "cpp", hpp: "cpp", hxx: "cpp",
  cs: "csharp", rb: "ruby", php: "php", pl: "perl", pm: "perl", lua: "lua",
  swift: "swift", kt: "kotlin", kts: "kotlin", scala: "scala", sql: "sql", r: "r", dart: "dart",
  css: "css", json: "json", yaml: "yaml", yml: "yaml", xml: "xml", toml: "ini", ini: "ini",
  conf: "ini", env: "ini", properties: "ini", gradle: "groovy", graphql: "graphql", gql: "graphql",
  proto: "protobuf", tf: "hcl", tfvars: "hcl", diff: "diff", patch: "diff",
  vue: "html", svelte: "html",
};

const sourceLanguageByName: Record<string, string> = {
  dockerfile: "dockerfile",
  makefile: "makefile",
  gnumakefile: "makefile",
  "cmakelists.txt": "cmake",
  jenkinsfile: "groovy",
  procfile: "bash",
  gemfile: "ruby",
  rakefile: "ruby",
  ".gitignore": "plaintext",
  ".dockerignore": "plaintext",
  ".editorconfig": "ini",
};

function sourceLanguage(file: WorkspaceFileDescriptor): string | null {
  const lowerName = file.name.toLowerCase();
  const named = sourceLanguageByName[lowerName];
  if (named) return named;
  const extension = lowerName.match(/\.([^.]+)$/u)?.[1] ?? "";
  return sourceLanguageByExtension[extension] ?? null;
}

function fencedSource(content: string, language: string): string {
  const longestTildes = Math.max(3, ...(content.match(/~+/gu) ?? []).map((value) => value.length));
  const fence = "~".repeat(longestTildes + 1);
  return `${fence}${language}\n${content}${content.endsWith("\n") ? "" : "\n"}${fence}`;
}

export function resolveWorkspaceFilePath(value: string, baseDirectory?: string): string {
  let path = parseWorkspaceFileReference(value).path;
  try {
    if (/^file:/iu.test(path)) {
      const url = new URL(path);
      path = decodeURIComponent(url.pathname);
      if (url.hostname && url.hostname !== "localhost") path = `\\\\${url.hostname}${path.replaceAll("/", "\\")}`;
      else if (/^\/[a-z]:[\/]/iu.test(path)) path = path.slice(1);
    } else {
      path = path.split(/[?#]/u, 1)[0]!;
      try { path = decodeURIComponent(path); } catch { /* Keep literal percent signs. */ }
    }
  } catch {
    return path;
  }
  if (!path) return "";
  const windows = /^(?:[a-z]:|\\\\)/iu.test(path) || /^(?:[a-z]:|\\\\)/iu.test(baseDirectory ?? "");
  const separator = windows ? "\\" : "/";
  const base = windows ? baseDirectory?.replaceAll("/", "\\") : baseDirectory;
  if (windows) path = path.replaceAll("/", "\\");
  const rootPattern = windows ? /^(?:[a-z]:\\|\\\\[^\\]+\\[^\\]+\\?)/iu : /^\//u;
  if (windows && path.startsWith("\\") && !path.startsWith("\\\\") && base) {
    const baseRoot = base.match(rootPattern)?.[0];
    if (baseRoot) path = `${baseRoot.replace(/\\$/u, "")}${path}`;
  }
  const candidate = rootPattern.test(path) || !base ? path : `${base}${separator}${path}`;
  const root = candidate.match(rootPattern)?.[0] ?? "";
  const parts: string[] = [];
  for (const part of candidate.slice(root.length).split(separator)) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (parts.length && parts.at(-1) !== "..") parts.pop();
      else if (!root) parts.push(part);
    } else parts.push(part);
  }
  const prefix = root && !root.endsWith(separator) ? `${root}${separator}` : root;
  return `${prefix}${parts.join(separator)}` || ".";
}

function workspaceFileDirectory(path: string): string {
  return path.slice(0, Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
}

function WorkspaceFilePath({ path, className = "" }: { path: string; className?: string }) {
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    setCopyState("idle");
  }, [path]);
  useEffect(() => {
    if (copyState === "idle") return;
    const timer = window.setTimeout(() => setCopyState("idle"), 1800);
    return () => window.clearTimeout(timer);
  }, [copyState]);
  if (!path) return null;
  return <div className={`workspace-file-path ${className}`}>
    <code title={path}>{path}</code>
    <button
      className={`workspace-file-path-copy ${copyState}`}
      type="button"
      aria-label="复制完整路径"
      title={copyState === "failed" ? "请选中路径手动复制" : "复制完整文件路径"}
      onClick={() => void copyToClipboard(path).then(() => setCopyState("copied")).catch(() => setCopyState("failed"))}
    >
      <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {copyState === "copied" ? <path d="m4 10 4 4 8-8" /> : <><rect x="7" y="7" width="9" height="10" rx="2" /><path d="M12 7V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2" /></>}
      </svg>
      <span aria-live="polite">{copyState === "copied" ? "已复制" : copyState === "failed" ? "复制失败" : "复制路径"}</span>
    </button>
  </div>;
}

function workspaceFilePreviewPath(file: WorkspaceFileDescriptor, location?: Pick<WorkspaceFileReference, "line" | "column">): string {
  const parameters = new URLSearchParams();
  if (location?.line) parameters.set("line", String(location.line));
  if (location?.column) parameters.set("column", String(location.column));
  const suffix = parameters.size ? `?${parameters}` : "";
  return `/workspace-files/${encodeURIComponent(file.id)}${suffix}#${new URLSearchParams({ fullPath: file.path })}`;
}

function workspaceFileOpeningPath(path: string, { conversationId, baseFileId, baseDirectory }: WorkspaceFileContext): string {
  const parameters = new URLSearchParams({ conversationId, path });
  if (baseFileId) parameters.set("baseFileId", baseFileId);
  return `/workspace-files/opening?${parameters}#${new URLSearchParams({ fullPath: resolveWorkspaceFilePath(path, baseDirectory) })}`;
}

interface WorkspaceFileOpenFailure {
  title: string;
  message: string;
  path: string;
  hint?: string;
  nodeFilesHref?: string;
}

function workspaceFileDisplayName(filePath: string): string {
  const trimmed = filePath.replace(/[\\/]+$/u, "");
  const name = trimmed.split(/[\\/]/u).at(-1) || trimmed || "目标文件";
  try { return decodeURIComponent(name); } catch { return name; }
}

function describeWorkspaceFileOpenFailure(reason: unknown, filePath: string): WorkspaceFileOpenFailure {
  const name = workspaceFileDisplayName(filePath);
  const code = reason instanceof ApiError ? reason.code : null;
  if (code === "not_found") return {
    title: "文件不存在",
    message: `Agent 上未找到“${name}”。`,
    path: filePath,
    hint: "请确认文件名、相对路径及字母大小写是否正确。",
  };
  if (code === "forbidden") return {
    title: "无权读取文件",
    message: `Agent 无法读取“${name}”。`,
    path: filePath,
    hint: reason instanceof Error ? reason.message : "请检查文件权限和路径范围。",
  };
  if (code === "not_file") return {
    title: "目标不是文件",
    message: `“${name}”指向的不是普通文件。`,
    path: filePath,
    hint: "如果目标是文件夹，可以在节点文件中打开。",
  };
  if (code === "agent_offline") return {
    title: "Agent 当前离线",
    message: `暂时无法读取“${name}”。`,
    path: filePath,
    hint: "请等待对应节点恢复在线后重试。",
  };
  if (code === "agent_upgrade_required") return {
    title: "Agent 需要升级",
    message: `当前 Agent 版本不支持预览“${name}”。`,
    path: filePath,
    hint: "请升级并重启 Agent 后重试。",
  };
  if (code === "base_file_expired") return {
    title: "原文件预览已失效",
    message: `无法确定“${name}”的相对路径。`,
    path: filePath,
    hint: "请从对话中重新打开原文件，再点击其中的链接。",
  };
  if (code === "invalid_file_path") return {
    title: "文件路径无效",
    message: `无法识别“${name}”的文件路径。`,
    path: filePath,
  };
  if (code === "workspace_file_rate_limited") return {
    title: "文件打开过于频繁",
    message: `暂时无法打开“${name}”。`,
    path: filePath,
    hint: "请稍后再试。",
  };
  return {
    title: "文件读取失败",
    message: reason instanceof Error && reason.message ? reason.message : `无法读取“${name}”。`,
    path: filePath,
    hint: "请确认 Agent 在线、文件路径正确且当前用户拥有读取权限。",
  };
}

const workspaceFileNodeFallback = new Set([
  "not_file", "not_found", "forbidden", "agent_upgrade_required", "base_file_expired",
  "agent_file_read_unavailable", "read_failed", "invalid_agent_file", "workspace_file_rate_limited",
]);

async function workspaceFileOpenFailure(
  error: unknown, referencePath: string, fullPath: string, conversationId: string, baseFileId?: string,
): Promise<WorkspaceFileOpenFailure> {
  if (!(error instanceof ApiError)) return describeWorkspaceFileOpenFailure(error, fullPath);
  const tooLarge = error.code === "too_large" || error.status === 413;
  if (!tooLarge && !workspaceFileNodeFallback.has(error.code ?? "") && ![502, 503, 504].includes(error.status ?? 0)) {
    return describeWorkspaceFileOpenFailure(error, fullPath);
  }
  const details = error.details as { nodeId?: unknown; path?: unknown } | undefined;
  let nodeId = typeof details?.nodeId === "string" ? details.nodeId : "";
  let path = typeof details?.path === "string" && details.path.startsWith("/") ? details.path : fullPath;
  try {
    if (!path.startsWith("/") && baseFileId) {
      const base = await getWorkspaceFile(baseFileId);
      if (base.conversationId === conversationId) path = resolveWorkspaceFilePath(referencePath, workspaceFileDirectory(base.path));
    }
    if (!nodeId || (!path.startsWith("/") && !baseFileId)) {
      const { conversation } = await getConversation(conversationId, { messageLimit: 1 });
      nodeId = conversation.nodeId;
      if (!path.startsWith("/") && !baseFileId) {
        const workspace = (await listNodeWorkspaces(nodeId)).find(candidate => candidate.id === conversation.workspaceId);
        if (workspace) path = resolveWorkspaceFilePath(referencePath, workspace.path);
      }
    }
  } catch { /* Keep the preview error and any location already known. */ }
  const openParent = error.code === "not_found" || error.code === "forbidden";
  const target = !path.startsWith("/") ? "" : openParent ? workspaceFileDirectory(path).replace(/\/$/u, "") || "/" : path;
  const nodeFilesHref = nodeId && target ? nodeFilesPath(nodeId, target) : undefined;
  const failure = tooLarge ? {
    title: "文件过大",
    message: `“${workspaceFileDisplayName(path)}”超过当前 8 MiB 的在线预览上限。`,
    path,
    hint: "可在对应节点的文件管理中下载。",
  } : describeWorkspaceFileOpenFailure(error, path);
  return { ...failure, nodeFilesHref, ...(openParent && nodeFilesHref && { hint: "可以前往节点文件查看所在目录。" }) };
}

function blobDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("文件编码失败"));
    reader.onerror = () => reject(reader.error ?? new Error("文件编码失败"));
    reader.readAsDataURL(blob);
  });
}

async function embeddedResourceDataUrl(
  path: string,
  baseFileId: string,
  loader: EmbeddedWorkspaceResourceLoader,
  cssDepth = 0,
): Promise<string> {
  const resource = await loader.load(path, baseFileId);
  const mediaType = resource.file.mediaType.split(";", 1)[0]?.toLowerCase();
  if (mediaType === "text/css" && cssDepth < 4) {
    const rewritten = await rewriteCssEmbeddedUrls(await resource.blob.text(), resource.file.id, loader, cssDepth + 1);
    return blobDataUrl(new Blob([rewritten], { type: "text/css;charset=utf-8" }));
  }
  return blobDataUrl(resource.blob);
}

export async function rewriteCssEmbeddedUrls(
  source: string,
  baseFileId: string,
  loader: EmbeddedWorkspaceResourceLoader,
  cssDepth = 0,
): Promise<string> {
  const matches = [...source.matchAll(/url\(\s*(["']?)([^"')]+)\1\s*\)/giu)];
  if (!matches.length) return source;
  let result = "";
  let offset = 0;
  for (const match of matches) {
    const index = match.index ?? 0;
    const reference = match[2]?.trim() ?? "";
    result += source.slice(offset, index);
    if (!reference || !isLocalWorkspaceHref(reference) || isUnsafeHref(reference)) {
      result += match[0];
    } else {
      try {
        const dataUrl = await embeddedResourceDataUrl(reference, baseFileId, loader, cssDepth);
        result += `url("${dataUrl}")`;
      } catch {
        result += match[0];
      }
    }
    offset = index + match[0].length;
  }
  return result + source.slice(offset);
}

async function prepareHtmlPreviewDocument(
  source: string,
  file: WorkspaceFileDescriptor,
  loader: EmbeddedWorkspaceResourceLoader,
): Promise<string> {
  const document = new DOMParser().parseFromString(source, "text/html");
  document.querySelectorAll("base, meta[http-equiv='content-security-policy' i]").forEach((element) => element.remove());

  const localDataUrl = (path: string, baseFileId = file.id) => embeddedResourceDataUrl(path, baseFileId, loader);
  const rewriteAttribute = async (element: Element, attribute: string, baseFileId = file.id) => {
    const value = element.getAttribute(attribute)?.trim() ?? "";
    if (!value || !isLocalWorkspaceHref(value) || isUnsafeHref(value)) return;
    try {
      element.setAttribute(attribute, await localDataUrl(value, baseFileId));
    } catch (reason) {
      element.removeAttribute(attribute);
      element.setAttribute("data-controller-center-resource-error", reason instanceof Error ? reason.message : "资源读取失败");
    }
  };

  const directResources: Array<[Element, string]> = [];
  document.querySelectorAll("img[src], input[type='image'][src], source[src], video[src], video[poster], audio[src], track[src]").forEach((element) => {
    for (const attribute of ["src", "poster"]) if (element.hasAttribute(attribute)) directResources.push([element, attribute]);
  });
  await Promise.all(directResources.map(([element, attribute]) => rewriteAttribute(element, attribute)));

  await Promise.all([...document.querySelectorAll("img[srcset], source[srcset]")].map(async (element) => {
    const candidates = (element.getAttribute("srcset") ?? "").split(",").map((candidate) => candidate.trim()).filter(Boolean);
    const rewritten = await Promise.all(candidates.map(async (candidate) => {
      const match = /^(\S+)(\s+.+)?$/u.exec(candidate);
      const reference = match?.[1] ?? "";
      if (!reference || !isLocalWorkspaceHref(reference) || isUnsafeHref(reference)) return candidate;
      try { return `${await localDataUrl(reference)}${match?.[2] ?? ""}`; } catch { return ""; }
    }));
    const usable = rewritten.filter(Boolean).join(", ");
    if (usable) element.setAttribute("srcset", usable);
    else element.removeAttribute("srcset");
  }));

  await Promise.all([...document.querySelectorAll("style")].map(async (element) => {
    element.textContent = await rewriteCssEmbeddedUrls(element.textContent ?? "", file.id, loader);
  }));
  await Promise.all([...document.querySelectorAll<HTMLElement>("[style]")].map(async (element) => {
    element.setAttribute("style", await rewriteCssEmbeddedUrls(element.getAttribute("style") ?? "", file.id, loader));
  }));

  await Promise.all([...document.querySelectorAll<HTMLLinkElement>("link[rel~='stylesheet'][href]")].map(async (link) => {
    const href = link.getAttribute("href")?.trim() ?? "";
    if (!href || !isLocalWorkspaceHref(href) || isUnsafeHref(href)) return;
    try {
      const stylesheet = await loader.load(href, file.id);
      const style = document.createElement("style");
      style.textContent = await rewriteCssEmbeddedUrls(await stylesheet.blob.text(), stylesheet.file.id, loader, 1);
      link.replaceWith(style);
    } catch (reason) {
      link.replaceWith(document.createComment(`本地样式读取失败：${reason instanceof Error ? reason.message : href}`));
    }
  }));

  await Promise.all([...document.querySelectorAll<HTMLScriptElement>("script[src]")].map(async (script) => {
    const src = script.getAttribute("src")?.trim() ?? "";
    if (!src || !isLocalWorkspaceHref(src) || isUnsafeHref(src)) return;
    try {
      const resource = await loader.load(src, file.id);
      script.removeAttribute("src");
      script.removeAttribute("integrity");
      script.removeAttribute("crossorigin");
      script.textContent = `${await resource.blob.text()}\n//# sourceURL=${resource.file.name.replace(/[\r\n]/gu, "_")}`;
    } catch (reason) {
      script.removeAttribute("src");
      script.textContent = `console.error(${JSON.stringify(`本地脚本读取失败：${reason instanceof Error ? reason.message : src}`)});`;
    }
  }));

  for (const anchor of document.querySelectorAll<HTMLAnchorElement>("a[href]")) {
    const href = anchor.getAttribute("href")?.trim() ?? "";
    if (!href || isUnsafeHref(href)) {
      anchor.removeAttribute("href");
      continue;
    }
    if (href.startsWith("#")) continue;
    anchor.target = "_blank";
    anchor.rel = "noreferrer noopener";
    if (isLocalWorkspaceHref(href)) {
      anchor.href = new URL(workspaceFileOpeningPath(href, {
        conversationId: file.conversationId,
        baseFileId: file.id,
        baseDirectory: workspaceFileDirectory(file.path),
      }), window.location.origin).toString();
    }
  }

  const securityPolicy = document.createElement("meta");
  securityPolicy.httpEquiv = "Content-Security-Policy";
  securityPolicy.content = [
    "default-src 'none'",
    "img-src data: blob: https: http:",
    "style-src 'unsafe-inline' data: https: http:",
    "font-src data: https: http:",
    "script-src 'unsafe-inline' data: blob: https: http:",
    "connect-src https: http: wss: ws:",
    "media-src data: blob: https: http:",
    "frame-src data: blob: https: http:",
    "worker-src data: blob:",
    "form-action https: http:",
    "object-src 'none'",
    "base-uri 'none'",
  ].join("; ");
  document.head.prepend(securityPolicy);
  return `<!doctype html>\n${document.documentElement.outerHTML}`;
}

function WorkspaceFileLoadingCard({ path = "" }: { path?: string }) {
  return (
    <section className="workspace-file-loading-card" role="status" aria-live="polite">
      <div className="workspace-file-loader" aria-hidden="true"><span /></div>
      <span className="workspace-file-loading-label">AGENT 文件预览</span>
      <h1>正在读取文件</h1>
      <p>正在通过当前会话连接对应 Agent，并准备安全的只读预览。</p>
      {path && <WorkspaceFilePath path={path} className="workspace-file-failure-path" />}
      <small>文件不会写入控制中心数据库</small>
    </section>
  );
}

function WorkspaceFileOpeningPage() {
  const parameters = useMemo(() => new URLSearchParams(window.location.search), []);
  const fullPath = new URLSearchParams(window.location.hash.slice(1)).get("fullPath")
    || resolveWorkspaceFilePath(parameters.get("path") ?? "");
  const openingStarted = useRef(false);
  const [failure, setFailure] = useState<WorkspaceFileOpenFailure | null>(() => parameters.get("state") === "error" ? {
    title: "文件读取失败",
    message: "未能读取目标文件。",
    path: fullPath,
    hint: "请确认 Agent 在线和文件路径正确后重试。",
  } : null);

  useEffect(() => {
    const conversationId = parameters.get("conversationId")?.trim() ?? "";
    const reference = parseWorkspaceFileReference(parameters.get("path")?.trim() ?? "");
    const baseFileId = parameters.get("baseFileId")?.trim() || undefined;
    if (failure || openingStarted.current) return;
    if (!conversationId || !reference.path) {
      openingStarted.current = true;
      setFailure({
        title: "文件预览地址无效",
        message: "打开链接中缺少会话或文件路径信息。",
        path: fullPath,
      });
      return;
    }
    openingStarted.current = true;
    void openWorkspaceFile(conversationId, reference.path, baseFileId)
      .then((descriptor) => window.location.replace(workspaceFilePreviewPath(descriptor, reference)))
      .catch(async (reason: unknown) => setFailure(await workspaceFileOpenFailure(reason, reference.path, fullPath, conversationId, baseFileId)));
  }, [failure, fullPath, parameters]);

  return (
    <main className="workspace-file-transition-page">
      {failure ? <section className="workspace-file-loading-card workspace-file-loading-failed" role="alert">
        <div className="workspace-file-failed-mark" aria-hidden="true">!</div>
        <span className="workspace-file-loading-label">AGENT 文件预览</span>
        <h1>{failure.title}</h1>
        <p>{failure.message}</p>
        <WorkspaceFilePath path={failure.path} className="workspace-file-failure-path" />
        {failure.hint && <small className="workspace-file-failure-hint">{failure.hint}</small>}
        <div className="workspace-file-failure-actions">
          {failure.nodeFilesHref && <a href={failure.nodeFilesHref}><ToolIcon name="folder" />前往节点文件</a>}
          <button type="button" onClick={() => window.close()}>关闭标签页</button>
        </div>
      </section> : <WorkspaceFileLoadingCard path={fullPath} />}
    </main>
  );
}

function WorkspaceFilePage({ fileId }: { fileId: string }) {
  const pathStorageKey = `controller-center:workspace-file-path:${fileId}`;
  const requestedLocation = useMemo(() => {
    const parameters = new URLSearchParams(window.location.search);
    const line = Number(parameters.get("line"));
    const column = Number(parameters.get("column"));
    return {
      fullPath: new URLSearchParams(window.location.hash.slice(1)).get("fullPath") || sessionStoredValue(pathStorageKey) || "",
      line: Number.isSafeInteger(line) && line > 0 ? line : null,
      column: Number.isSafeInteger(column) && column > 0 ? column : null,
    };
  }, [pathStorageKey]);
  const [file, setFile] = useState<WorkspaceFileDescriptor | null>(null);
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [textContent, setTextContent] = useState<string | null>(null);
  const [preparedHtml, setPreparedHtml] = useState<string | null>(null);
  const [htmlError, setHtmlError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const embeddedResourceLoader = useMemo(
    () => file ? new EmbeddedWorkspaceResourceLoader(file.conversationId) : null,
    [file],
  );

  useEffect(() => () => embeddedResourceLoader?.dispose(), [embeddedResourceLoader]);

  const loadEmbeddedResource = useCallback((path: string, baseFileId?: string) => {
    if (!embeddedResourceLoader) return Promise.reject(new Error("文档资源加载器尚未就绪"));
    return embeddedResourceLoader.load(path, baseFileId);
  }, [embeddedResourceLoader]);

  useEffect(() => {
    let active = true;
    let createdObjectUrl: string | null = null;
    setFile(null);
    setObjectUrl(null);
    setTextContent(null);
    setPreparedHtml(null);
    setHtmlError(null);
    setError(null);
    void getWorkspaceFile(fileId)
      .then(async (descriptor) => {
        if (!active) return;
        setFile(descriptor);
        sessionStoreValue(pathStorageKey, descriptor.path);
        if (!window.location.hash || new URLSearchParams(window.location.hash.slice(1)).has("fullPath")) {
          const url = new URL(window.location.href);
          url.hash = new URLSearchParams({ fullPath: descriptor.path }).toString();
          window.history.replaceState(window.history.state, "", url);
        }
        const blob = await fetchWorkspaceFileContent(descriptor);
        if (!active) return;
        createdObjectUrl = URL.createObjectURL(blob);
        const mediaType = descriptor.mediaType.split(";", 1)[0]!.toLowerCase();
        const isText = mediaType.startsWith("text/")
          || ["application/json", "application/xml", "application/yaml", "application/toml"].includes(mediaType);
        setObjectUrl(createdObjectUrl);
        if (isText) {
          const content = await blob.text();
          if (active) setTextContent(content);
        }
      })
      .catch((reason) => {
        if (active) setError(formatErrorMessage(reason, "打开 Agent 文件"));
      });
    return () => {
      active = false;
      if (createdObjectUrl) URL.revokeObjectURL(createdObjectUrl);
    };
  }, [fileId, pathStorageKey]);

  const mediaType = file?.mediaType.split(";", 1)[0]?.toLowerCase() ?? "";
  const extension = file?.name.match(/\.([^.]+)$/u)?.[1]?.toLowerCase() ?? "";
  const isMarkdown = mediaType === "text/markdown" || ["md", "markdown"].includes(extension);
  const isHtml = mediaType === "text/html" || ["html", "htm"].includes(extension);
  const isCsv = mediaType === "text/csv" || extension === "csv";
  const isTsv = mediaType === "text/tab-separated-values" || extension === "tsv";
  const language = file ? sourceLanguage(file) : null;
  const table = textContent !== null && (isCsv || isTsv)
    ? parseDelimitedPreview(textContent, isTsv ? "\t" : ",")
    : null;
  let visibleText = textContent;
  if (mediaType === "application/json" && textContent !== null) {
    try { visibleText = JSON.stringify(JSON.parse(textContent), null, 2); } catch { /* Keep the original invalid JSON visible. */ }
  }
  const sourcePreview = visibleText !== null && !isMarkdown && !isHtml && !isCsv && !isTsv;
  const sourcePreviewText = requestedLocation.line && textContent !== null ? textContent : visibleText;

  useEffect(() => {
    if (!file || !isHtml || textContent === null || !embeddedResourceLoader) {
      setPreparedHtml(null);
      setHtmlError(null);
      return;
    }
    let active = true;
    setPreparedHtml(null);
    setHtmlError(null);
    void prepareHtmlPreviewDocument(textContent, file, embeddedResourceLoader)
      .then((value) => { if (active) setPreparedHtml(value); })
      .catch((reason) => { if (active) setHtmlError(reason instanceof Error ? reason.message : "HTML 页面准备失败"); });
    return () => { active = false; };
  }, [embeddedResourceLoader, file, isHtml, textContent]);

  useEffect(() => {
    if (!requestedLocation.line || !isMarkdown && !sourcePreview) return;
    let secondFrame = 0;
    const firstFrame = window.requestAnimationFrame(() => {
      secondFrame = window.requestAnimationFrame(() => {
        const target = isMarkdown
          ? document.querySelector<HTMLElement>('.workspace-file-preview [id$="workspace-markdown-source-target"]')
          : document.getElementById(`workspace-source-line-${requestedLocation.line}`);
        target?.scrollIntoView({ block: "center" });
      });
    });
    return () => {
      window.cancelAnimationFrame(firstFrame);
      if (secondFrame) window.cancelAnimationFrame(secondFrame);
    };
  }, [isMarkdown, requestedLocation.line, sourcePreview, textContent]);

  const previewLayout = !file || error
    ? "status"
    : isMarkdown ? "document"
      : isHtml ? "html"
        : mediaType === "application/pdf" ? "media"
        : table ? "data"
          : mediaType.startsWith("image/") ? "image"
            : visibleText !== null ? "source"
              : "status";
  const previewKind = isMarkdown ? "Markdown"
    : isHtml ? "HTML"
      : isCsv ? "CSV"
        : isTsv ? "TSV"
          : mediaType === "application/pdf" ? "PDF"
            : mediaType.startsWith("image/") ? "图片"
              : language ? language.toUpperCase()
                : "文件";
  const previewBadge = isMarkdown ? "MD"
    : isHtml ? "HTML"
      : isCsv ? "CSV"
        : isTsv ? "TSV"
          : mediaType === "application/pdf" ? "PDF"
            : extension ? extension.slice(0, 4).toUpperCase()
              : "FILE";
  const fileSize = file ? `${(file.size / 1024).toFixed(file.size < 1024 ? 2 : 1)} KB` : "";
  const displayedPath = file?.path || requestedLocation.fullPath;

  return (
    <main className="workspace-file-page">
      <section className={`workspace-file-viewer ${isHtml ? "workspace-file-viewer-html" : ""}`} aria-label="Agent 文件预览">
        <header>
          <div className="workspace-file-brand">
            <span aria-hidden="true">A</span>
            <div>
              <strong>{isHtml && file ? file.name : "AGENT"}</strong>
              <small>文件预览</small>
            </div>
          </div>
          <div className="workspace-file-actions">
            {file && objectUrl && <a className="workspace-file-download" href={objectUrl} download={file.name}>下载</a>}
            <a className="workspace-file-home" href="/">控制中心</a>
            <button type="button" onClick={() => window.close()} aria-label="关闭文件预览">×</button>
          </div>
          {isHtml && <WorkspaceFilePath path={displayedPath} />}
        </header>
        <div className={`workspace-file-body ${isHtml ? "workspace-file-body-html" : ""}`}>
          <div className={`workspace-file-content workspace-file-content-${previewLayout}`}>
            {displayedPath && !isHtml && <header className="workspace-file-meta">
              <span className="workspace-file-type-badge" aria-hidden="true">{previewBadge}</span>
              <div className="workspace-file-meta-copy">
                <h1 id="workspace-file-title">{file?.name || workspaceFileDisplayName(displayedPath)}</h1>
              </div>
              {file && <div className="workspace-file-facts" aria-label="文件信息">
                <span>{previewKind}</span>
                <span>{fileSize}</span>
                {requestedLocation.line && <span className="workspace-file-location">引用第 {requestedLocation.line} 行{requestedLocation.column ? ` · 第 ${requestedLocation.column} 列` : ""}</span>}
                <span>只读</span>
              </div>}
              <WorkspaceFilePath path={displayedPath} />
            </header>}
            <div className="workspace-file-preview">
              {!objectUrl && !error && <WorkspaceFileLoadingCard />}
              {error && <div className="workspace-file-error" role="alert">{error}</div>}
              {htmlError && <div className="workspace-file-error" role="alert">{htmlError}</div>}
              {file && objectUrl && mediaType.startsWith("image/") && <img className="workspace-file-image" src={objectUrl} alt={file.name} />}
              {file && isMarkdown && textContent !== null && <MarkdownContent
                fileContext={{ conversationId: file.conversationId, baseFileId: file.id, baseDirectory: workspaceFileDirectory(file.path) }}
                loadEmbeddedResource={loadEmbeddedResource}
                renderedSourceLine={requestedLocation.line}
              >{textContent}</MarkdownContent>}
              {file && isHtml && textContent !== null && !preparedHtml && !htmlError && <WorkspaceFileLoadingCard />}
              {file && isHtml && preparedHtml && <iframe
                className="workspace-file-html"
                sandbox="allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads"
                referrerPolicy="no-referrer"
                srcDoc={preparedHtml}
                title={file.name}
              />}
              {file && table && <div className="workspace-file-table-wrap">
                <div className="workspace-file-table-summary"><strong>{Math.max(0, table.rows.length - 1)}</strong> 条记录 <span>·</span> <strong>{table.rows[0]?.length ?? 0}</strong> 个字段</div>
                <table className="workspace-file-table">
                  {table.rows[0] && <thead><tr><th className="workspace-file-row-number" title="记录序号">#</th>{table.rows[0].map((cell, index) => <th key={index}>{cell}</th>)}</tr></thead>}
                  <tbody>{table.rows.slice(1).map((row, rowIndex) => <tr key={rowIndex}><th className="workspace-file-row-number" scope="row">{rowIndex + 1}</th>{row.map((cell, cellIndex) => <td key={cellIndex}>{cell}</td>)}</tr>)}</tbody>
                </table>
                {table.truncated && <p>预览仅展示前 1000 条记录、100 列；可下载查看完整文件。</p>}
              </div>}
              {file && objectUrl && mediaType === "application/pdf" && <iframe className="workspace-file-pdf" src={objectUrl} title={file.name} />}
              {file && sourcePreviewText !== null && language && sourcePreview && <MarkdownContent
                showCodeLineNumbers
                highlightedLine={requestedLocation.line}
                lineAnchorPrefix="workspace-source-line"
              >{fencedSource(sourcePreviewText, language)}</MarkdownContent>}
              {file && sourcePreviewText !== null && !language && sourcePreview && <MarkdownContent
                showCodeLineNumbers
                highlightedLine={requestedLocation.line}
                lineAnchorPrefix="workspace-source-line"
              >{fencedSource(sourcePreviewText, "plaintext")}</MarkdownContent>}
              {file && objectUrl && textContent === null && !mediaType.startsWith("image/") && mediaType !== "application/pdf" && <div className="workspace-file-state">该文件类型暂不支持直接预览，请下载后查看。</div>}
            </div>
          </div>
        </div>
      </section>
    </main>
  );
}

function quotaAlertText(alert: QuotaAlert): string {
  const resets = alert.meter.resetsAt
    ? `，${new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(alert.meter.resetsAt))} 重置`
    : "";
  return `额度${alert.level === "critical" ? "即将用尽" : "偏高"}：${alert.meter.label}已用 ${Math.round(alert.meter.percent)}%${resets}（${relativeTime(alert.succeededAt)}查询的结果，点击查看或刷新）`;
}

const activeTaskStatuses = new Set(["queued", "dispatching", "running", "recovering"]);

function NodePanel({
  nodes,
  selectedId,
  onSelect,
  onRenamed,
  collapsed,
  onToggleCollapsed,
  nodeUnreadCounts,
  nodeCompactionCounts,
  unreadCount,
  taskCenterActive,
  knowledgeActive,
  onOpenSwitcher,
  onOpenTasks,
  onOpenKnowledge,
  onOpenSettings,
  toolWorkspace,
  onOpenTerminal,
  onCloseMobile,
  quotaAlerts,
  reconnects,
  onQuota,
}: {
  nodes: NodeRecord[];
  selectedId: string | null;
  onSelect: (node: NodeRecord) => void;
  onRenamed: (node: NodeRecord) => void;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  nodeUnreadCounts: Record<string, number>;
  nodeCompactionCounts: ReadonlyMap<string, number>;
  unreadCount: number;
  taskCenterActive: boolean;
  knowledgeActive: boolean;
  onOpenSwitcher: () => void;
  onOpenTasks: () => void;
  onOpenKnowledge: () => void;
  onOpenSettings: () => void;
  toolWorkspace: { id: string; name: string } | null;
  onOpenTerminal: (nodeId: string, session: TerminalSessionView) => void | Promise<void>;
  /** Closes the node drawer on phones. */
  onCloseMobile: () => void;
  /** Quota windows near their limit, from results this browser has seen. */
  quotaAlerts: Record<string, QuotaAlert>;
  /** Reconnects within ten minutes, for nodes whose connection is unstable. */
  reconnects: Record<string, number>;
  onQuota: (quota: NodeQuota) => void;
}) {
  const nextTheme = useTheme() === "dark" ? "light" : "dark";
  const themeToggleLabel = nextTheme === "light" ? "切换到日间模式" : "切换到夜间模式";
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [quotaNodeId, setQuotaNodeId] = useState<string | null>(null);
  const [maintenanceOpen, setMaintenanceOpen] = useState(false);
  const closeQuota = useCallback(() => setQuotaNodeId(null), []);
  const closeMaintenance = useCallback(() => setMaintenanceOpen(false), []);
  const quotaNode = quotaNodeId ? nodes.find((node) => node.id === quotaNodeId) ?? null : null;
  useBackLayer(quotaNode !== null, closeQuota, BackLayer.dialog);
  useBackLayer(maintenanceOpen, closeMaintenance, BackLayer.dialog);

  async function saveName(event: FormEvent, node: NodeRecord) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const updated = await updateNodeName(node.id, draftName);
      onRenamed(updated);
      setEditingId(null);
    } catch (reason) {
      setError(formatErrorMessage(reason, "重命名节点"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <aside className="pane nodes-pane" aria-keyshortcuts={`${navigationModifier}+Shift+ArrowLeft ${navigationModifier}+Shift+ArrowRight`}>
      <div className="brand">
        <div className="brand-mark">CC</div>
        <div className="brand-copy"><strong>Controller Center</strong><span>Codex / Claude 节点控制台</span></div>
      </div>
      <button
        className="sidebar-toggle node-toggle"
        type="button"
        onClick={onToggleCollapsed}
        aria-label={collapsed ? "展开节点栏" : "折叠节点栏"}
        title={collapsed ? "展开节点栏" : "折叠节点栏"}
      >
        {collapsed ? "›" : "‹"}
      </button>
      <div className="pane-heading node-list-heading">
        <div className="node-list-heading-label" title={`${navigationShortcut} + ← / → 切换节点`}>
          <span>节点</span><small>{nodes.filter((node) => node.status === "online").length} 在线</small>
        </div>
        <button className="node-tool-button node-maintenance-entry" type="button" title="节点维护" aria-label="节点维护"
          disabled={!nodes.length} onClick={() => setMaintenanceOpen(true)}><ToolIcon name="wrench" /><span>节点维护</span></button>
        <button className="icon-button node-list-mobile-close" type="button" onClick={onCloseMobile} aria-label="收起节点列表"><ToolIcon name="close" /></button>
      </div>
      <div className="node-list">
        {nodes.map((node) => {
          const nodeAttention = nodeUnreadCounts[node.id] ?? 0;
          const compactions = nodeCompactionCounts.get(node.id) ?? 0;
          return (
          <div className={`node-entry ${selectedId === node.id ? "node-entry-with-tools" : ""}`} key={node.id}>
            <div className="node-row">
              <button className={`node-card ${selectedId === node.id ? "selected" : ""}`} onClick={() => onSelect(node)}>
                <span className={`node-identity ${node.permissionMode === "danger-full-access" ? "full-access" : ""}`} title={`${node.name} · ${runtimeLabel(node)}${node.accessMode === "revoked" ? " · 已撤销" : ""}${node.permissionMode === "danger-full-access" ? " · 全权限" : ""}`}>{nodeShortLabel(node.name)}<span className="node-identity-runtime"><RuntimeIcon runtime={node.runtime} size={10} /></span></span>
                <span
                  className={`presence ${node.status} ${node.status === "online" && reconnects[node.id] ? "unstable" : ""}`}
                  title={node.status !== "online"
                    ? `离线 · 最后在线 ${relativeTime(node.lastSeenAt)}`
                    : reconnects[node.id] ? `连接不稳定：10 分钟内重连 ${reconnects[node.id]} 次` : "在线"}
                />
                <span className="node-main">
                  <span className="node-title"><strong>{node.name}</strong>
                    {node.accessMode === "revoked" && <em className="node-revoked-badge" title="接入凭证已撤销，Agent 无法再连接；可在设置 → 节点接入中删除该节点">已撤销</em>}
                    {node.accessMode !== "revoked" && node.permissionMode === "danger-full-access" && <em className="node-permission-badge" title={`此节点启动时启用了 --yolo，${runtimeLabel(node)} 操作不经过审批或沙箱`}>全权限</em>}
                    {node.status === "online" && reconnects[node.id] && <em className="node-unstable-badge" title={`10 分钟内重连 ${reconnects[node.id]} 次，请检查节点网络`}>不稳定</em>}
                  </span>
                  <small className="node-meta"><RuntimeIcon runtime={node.runtime} />{runtimeLabel(node)} · {node.platform} · {node.arch}
                    {node.accessMode !== "revoked" && agentUpgradeTarget(node.agentVersion) && <em className="node-upgrade-badge" role="img" aria-label="可升级" title={`可升级：Agent v${node.agentVersion} → v${agentUpgradeTarget(node.agentVersion)}；在“设置 → 节点接入”下载对应系统的安装包`}>↑</em>}
                  </small>
                </span>
                <span className="node-load" title={`常规任务 ${node.activeRuns}/${node.maxConcurrentRuns} · 进行中的压缩 ${compactions}`}>
                  {node.activeRuns + compactions}/{node.maxConcurrentRuns}
                </span>
                {nodeAttention > 0 && <span className="node-unread-badge" aria-label={`${nodeAttention} 个未读会话`}>{nodeAttention > 9 ? "9+" : nodeAttention}</span>}
              </button>
              <div className="node-row-actions">
                <button
                  className="row-action"
                  title="修改节点名称"
                  aria-label={`修改 ${node.name} 的名称`}
                  onClick={() => {
                    setEditingId(node.id);
                    setDraftName(node.name);
                    setError(null);
                  }}
                >
                  <PencilIcon />
                </button>
                <button
                  className={`row-action quota-action ${node.capabilities?.includes("quota_read_v1") && quotaAlerts[node.id] ? `quota-${quotaAlerts[node.id]!.level}` : ""}`}
                  title={!node.capabilities?.includes("quota_read_v1") ? "需升级 Agent 才能查询额度"
                    : quotaAlerts[node.id] ? quotaAlertText(quotaAlerts[node.id]!) : "查看额度"}
                  aria-label={`查看 ${node.name} 的额度`}
                  disabled={!node.capabilities?.includes("quota_read_v1")}
                  onClick={() => setQuotaNodeId(node.id)}
                >
                  <GaugeIcon />
                </button>
              </div>
            </div>
            {selectedId === node.id && <NodeToolButtons key={node.id} nodeId={node.id} online={node.status === "online"} workspace={toolWorkspace}
              supportsSessions={Boolean(node.capabilities?.includes(TERMINAL_SESSION_CAPABILITY))} openSession={(session) => onOpenTerminal(node.id, session)} />}
            {editingId === node.id && (
              <form className="node-rename" onSubmit={(event) => void saveName(event, node)}>
                <div className="node-rename-head">
                  <div><strong>重命名节点</strong><span>仅修改控制中心里的显示名称</span></div>
                  <button type="button" onClick={() => setEditingId(null)} aria-label="关闭重命名">×</button>
                </div>
                <label className="node-rename-field">
                  <span>显示名称</span>
                  <input
                    value={draftName}
                    onChange={(event) => setDraftName(event.target.value)}
                    placeholder={node.reportedName}
                    aria-label="节点显示名称"
                    maxLength={64}
                    autoFocus
                  />
                </label>
                <div className="node-rename-source">本机名称：{node.reportedName}</div>
                {error && <span className="form-error">{error}</span>}
                <div className="node-rename-actions">
                  <button type="button" className="rename-cancel" onClick={() => setEditingId(null)}>取消</button>
                  <button className="rename-save" disabled={busy || !draftName.trim()}>{busy ? "保存中…" : "保存"}</button>
                </div>
              </form>
            )}
          </div>
        )})}
        {nodes.length === 0 && <div className="empty compact">还没有 Agent 注册到控制中心。</div>}
      </div>
      {maintenanceOpen && <AgentMaintenanceDialog nodes={nodes} close={closeMaintenance} />}
      {quotaNode && <NodeQuotaDialog key={quotaNode.id} node={quotaNode} onClose={closeQuota} onQuota={onQuota} />}
      <div className="node-footer">
        <button type="button" onClick={onOpenSwitcher} title="快速切换节点或会话"><SearchIcon /><span>快速切换</span><kbd>⌘K</kbd></button>
        <button className={taskCenterActive ? "active" : ""} type="button" onClick={onOpenTasks} title="全局任务中心"><BellIcon /><span>任务中心</span>{unreadCount > 0 && <b>{unreadCount > 99 ? "99+" : unreadCount}</b>}</button>
        <button className={knowledgeActive ? "active" : ""} type="button" onClick={onOpenKnowledge} title="知识库"
          aria-label="知识库" aria-current={knowledgeActive ? "page" : undefined}><FilesIcon /><span>知识库</span></button>
        <button type="button" onClick={onOpenSettings} title="设置"><SettingsIcon /><span>设置</span></button>
        <div className="node-footer-bottom">
          <button className="theme-toggle" type="button" aria-label={themeToggleLabel} title={themeToggleLabel} onClick={() => setTheme(nextTheme)}>
            <ToolIcon name={nextTheme === "light" ? "sun" : "appearance"} />
          </button>
          <p className="agent-hint">节点凭据与 Codex / Claude Code 登录信息始终保留在本机。</p>
        </div>
      </div>
    </aside>
  );
}

function ConversationPanel({
  node,
  conversations,
  pendingApprovals,
  selectedId,
  onSelect,
  onNew,
  onDelete,
  onUpdate,
  onMarkUnread,
  onBack,
  onSwitchNode,
  collapsed,
  onToggleCollapsed,
  query,
  onQueryChange,
  filter,
  onFilterChange,
  total,
  loading,
  hasMore,
  cacheLimited,
  onLoadMore,
}: {
  node: NodeRecord | null;
  conversations: Conversation[];
  pendingApprovals: Approval[];
  selectedId: string | null;
  onSelect: (conversation: Conversation) => void;
  onNew: () => void;
  onDelete: (conversation: Conversation) => Promise<void>;
  onUpdate: (conversation: Conversation, input: { title?: string; pinned?: boolean }) => Promise<void>;
  onMarkUnread: (conversation: Conversation) => Promise<void>;
  /** Closes the history drawer on phones. */
  onBack: () => void;
  onSwitchNode: () => void;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  query: string;
  onQueryChange: (query: string) => void;
  filter: "all" | "active" | "failed";
  onFilterChange: (filter: "all" | "active" | "failed") => void;
  total: number;
  loading: boolean;
  hasMore: boolean;
  cacheLimited: boolean;
  onLoadMore: () => void;
}) {
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [titleDraft, setTitleDraft] = useState("");
  const [actionMenuId, setActionMenuId] = useState<string | null>(null);
  const [actionMenuPosition, setActionMenuPosition] = useState({ top: 0, left: 0 });
  const [markingUnreadId, setMarkingUnreadId] = useState<string | null>(null);
  useBackLayer(actionMenuId !== null, () => setActionMenuId(null), BackLayer.dialog);

  useEffect(() => {
    setError(null);
    setActionMenuId(null);
  }, [node?.id]);

  useEffect(() => {
    if (!actionMenuId) return;
    const closeOnOutside = (event: PointerEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest(".conversation-actions, .conversation-action-menu")) setActionMenuId(null);
    };
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") setActionMenuId(null); };
    const closeMenu = () => setActionMenuId(null);
    document.addEventListener("pointerdown", closeOnOutside);
    document.addEventListener("keydown", closeOnEscape);
    document.addEventListener("scroll", closeMenu, true);
    window.addEventListener("resize", closeMenu);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutside);
      document.removeEventListener("keydown", closeOnEscape);
      document.removeEventListener("scroll", closeMenu, true);
      window.removeEventListener("resize", closeMenu);
    };
  }, [actionMenuId]);

  async function markUnread(conversation: Conversation): Promise<void> {
    if (conversation.id === selectedId || conversation.unread) return;
    setActionMenuId(null);
    setMarkingUnreadId(conversation.id);
    setError(null);
    try { await onMarkUnread(conversation); }
    catch (reason) { setError(formatErrorMessage(reason, "标记会话未读")); }
    finally { setMarkingUnreadId(null); }
  }

  async function remove(conversation: Conversation) {
    if (!window.confirm(`确定删除“${conversation.title}”吗？此操作会同时删除节点上的${node ? ` ${runtimeLabel(node)} ` : ""}会话。`)) return;
    setDeletingId(conversation.id);
    setError(null);
    try {
      await onDelete(conversation);
    } catch (reason) {
      setError(formatErrorMessage(reason, "删除会话"));
    } finally {
      setDeletingId(null);
    }
  }

  async function saveTitle(conversation: Conversation) {
    const title = titleDraft.trim();
    if (!title) return;
    setError(null);
    try {
      await onUpdate(conversation, { title });
      setEditingId(null);
    } catch (reason) {
      setError(formatErrorMessage(reason, "重命名会话"));
    }
  }

  async function togglePinned(conversation: Conversation): Promise<void> {
    setError(null);
    try {
      await onUpdate(conversation, { pinned: !conversation.pinnedAt });
    } catch (reason) {
      setError(formatErrorMessage(reason, conversation.pinnedAt ? "取消置顶会话" : "置顶会话"));
    }
  }

  return (
    <aside className="pane conversations-pane" aria-keyshortcuts={`${navigationModifier}+Shift+ArrowUp ${navigationModifier}+Shift+ArrowDown`}>
      <div className="mobile-pane-title">
        <button className="icon-button" onClick={onBack} aria-label="返回会话">‹</button>
        <span>历史会话</span>
        <button type="button" className="mobile-switch-node" onClick={onSwitchNode}><NodesIcon />切换节点</button>
      </div>
      <button
        className="sidebar-toggle history-toggle"
        type="button"
        onClick={onToggleCollapsed}
        aria-label={collapsed ? "展开历史会话" : "折叠历史会话"}
        title={collapsed ? "展开历史会话" : "折叠历史会话"}
      >
        {collapsed ? "›" : "‹"}
      </button>
      <div className="pane-heading" title={`${navigationShortcut} + ↑ / ↓ 切换会话`}>
        <div><span>{node?.name ?? "选择节点"}</span>{node && <small><RuntimeIcon runtime={node.runtime} />{runtimeLabel(node)} · {total} 个{query || filter !== "all" ? "匹配" : "历史"}会话</small>}</div>
        <span className="history-rail-label" aria-hidden="true">历史会话</span>
        <button className={`new-button ${node && !selectedId ? "active" : ""}`} disabled={!node} onClick={onNew} aria-label="新建会话" aria-keyshortcuts={newConversationShortcut} title={`新建会话（${newConversationShortcutLabel}）`}>＋</button>
      </div>
      {node && <div className="conversation-tools">
        <input value={query} onChange={(event) => onQueryChange(event.target.value)} placeholder="按会话名称搜索" aria-label="搜索会话" />
        <div className="conversation-filters" role="group" aria-label="会话筛选">
          <button className={filter === "all" ? "active" : ""} onClick={() => onFilterChange("all")}>全部</button>
          <button className={filter === "active" ? "active" : ""} onClick={() => onFilterChange("active")}>进行中</button>
          <button className={filter === "failed" ? "active" : ""} onClick={() => onFilterChange("failed")}>失败</button>
        </div>
      </div>}
      <div className="conversation-list">
        {conversations.map((conversation) => {
          const approvalCount = pendingApprovals.filter((approval) => approval.conversationId === conversation.id).length;
          return (
            <div className="conversation-row" key={conversation.id}>
              {editingId === conversation.id ? (
                <form className="conversation-rename" onSubmit={(event) => { event.preventDefault(); void saveTitle(conversation); }}>
                  <input value={titleDraft} onChange={(event) => setTitleDraft(event.target.value)} maxLength={80} autoFocus aria-label="会话标题" />
                  <button className="primary-button" disabled={!titleDraft.trim()}>保存</button>
                  <button type="button" onClick={() => setEditingId(null)}>取消</button>
                </form>
              ) : <>
              <button
                className={`conversation-card ${selectedId === conversation.id ? "selected" : ""} ${approvalCount > 0 || attentionStatuses.has(conversation.latestRunStatus ?? conversation.status) ? "needs-attention" : ""}`}
                onClick={() => onSelect(conversation)}
              >
                <span className="conversation-title">{conversation.unread && <b className="conversation-unread-dot" aria-label="未读会话" />}{conversation.pinnedAt && <i title="已置顶">◆</i>}{conversation.title}</span>
                <span className="conversation-meta">
                  <StatusBadge status={conversation.latestRunStatus ?? conversation.status} /> {relativeTime(conversation.updatedAt)}
                  {approvalCount > 0 && <span className="approval-pill">{approvalCount} 项审批</span>}
                </span>
              </button>
              <div className="conversation-actions">
                <button className="row-action" aria-label={`会话操作 ${conversation.title}`} aria-haspopup="menu" aria-expanded={actionMenuId === conversation.id} disabled={markingUnreadId === conversation.id || deletingId === conversation.id} onClick={(event) => {
                  const bounds = event.currentTarget.getBoundingClientRect();
                  setActionMenuPosition({ top: Math.max(8, Math.min(bounds.bottom + 3, window.innerHeight - 168)), left: Math.max(8, Math.min(bounds.right - 152, window.innerWidth - 160)) });
                  setActionMenuId((current) => current === conversation.id ? null : conversation.id);
                }}>⋯</button>
                {actionMenuId === conversation.id && createPortal(<div className="conversation-action-menu" style={actionMenuPosition} role="menu" aria-label={`${conversation.title} 的操作`}>
                  {conversation.id !== selectedId && !conversation.unread && <button role="menuitem" onClick={() => void markUnread(conversation)}><BellIcon />标记未读</button>}
                  <button role="menuitem" onClick={() => { setActionMenuId(null); void togglePinned(conversation); }}><PinIcon />{conversation.pinnedAt ? "取消置顶" : "置顶"}</button>
                  <button role="menuitem" onClick={() => { setActionMenuId(null); setEditingId(conversation.id); setTitleDraft(conversation.title); }}><PencilIcon />重命名</button>
                  <button role="menuitem" className="danger" onClick={() => { setActionMenuId(null); void remove(conversation); }}><TrashIcon />删除会话</button>
                </div>, document.body)}
              </div>
              </>}
            </div>
          );
        })}
        {node && hasMore && <button type="button" className="load-more-conversations" disabled={loading} onClick={onLoadMore}>{loading ? "加载中…" : "加载更多会话"}</button>}
        {node && cacheLimited && (
          <div className="conversation-cache-hint">当前浏览器最多保留最近 {conversationCacheLimit} 个会话，请按名称搜索更早的会话。</div>
        )}
        {error && <div className="list-error">{error}</div>}
        {node && loading && conversations.length === 0 && <div className="empty compact">正在读取会话…</div>}
        {node && !loading && total === 0 && !query && filter === "all" && <div className="empty compact">还没有历史会话。发送第一条消息后，会话会自动出现在这里。</div>}
        {node && !loading && total === 0 && (Boolean(query) || filter !== "all") && <div className="empty compact">没有符合条件的会话。</div>}
        {!node && <div className="empty compact">请先从左侧选择一个节点。</div>}
      </div>
    </aside>
  );
}

function UserInputApproval({ approval, onResolve }: { approval: Approval; onResolve: (response: unknown) => Promise<void> }) {
  const details = record(approval.details);
  const questions = Array.isArray(details?.questions) ? details.questions : [];
  const [answers, setAnswers] = useState<Record<string, string>>({});
  return (
    <form onSubmit={(event) => {
      event.preventDefault();
      const response = Object.fromEntries(Object.entries(answers).map(([id, value]) => [id, { answers: [value] }]));
      void onResolve({ answers: response });
    }}>
      {questions.map((question, index) => {
        const item = record(question);
        const id = stringValue(item?.id) ?? String(index);
        const options = Array.isArray(item?.options) ? item.options : [];
        return (
          <label className="question" key={id}>
            <strong>{String(item?.header ?? "Codex 需要输入")}</strong>
            <span>{String(item?.question ?? "")}</span>
            {options.length > 0 ? (
              <select value={answers[id] ?? ""} onChange={(event) => setAnswers((current) => ({ ...current, [id]: event.target.value }))} required>
                <option value="">请选择</option>
                {options.map((option, optionIndex) => {
                  const value = record(option);
                  const label = String(value?.label ?? optionIndex);
                  return <option key={label} value={label}>{label} — {String(value?.description ?? "")}</option>;
                })}
              </select>
            ) : (
              <input
                type={item?.isSecret ? "password" : "text"}
                value={answers[id] ?? ""}
                onChange={(event) => setAnswers((current) => ({ ...current, [id]: event.target.value }))}
                required
              />
            )}
          </label>
        );
      })}
      <button className="primary-button">提交回答</button>
    </form>
  );
}

function ApprovalCard({ approval, onDone }: { approval: Approval; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const resolve = async (response: unknown) => {
    setBusy(true);
    setError(null);
    try {
      await resolveApproval(approval.id, response);
      onDone();
    } catch (reason) {
      setError(formatErrorMessage(reason, "处理确认请求"));
    } finally {
      setBusy(false);
    }
  };
  const decisionResponse = (decision: "accept" | "acceptForSession" | "decline") => {
    const details = record(approval.details);
    if (approval.method === "item/permissions/requestApproval") {
      return {
        permissions: decision === "decline" ? {} : details?.permissions ?? {},
        scope: decision === "acceptForSession" ? "session" : "turn",
      };
    }
    if (approval.method === "mcpServer/elicitation/request") {
      return { action: decision === "decline" ? "decline" : "accept", content: null, _meta: null };
    }
    return { decision };
  };
  const elicitationUrl = approval.method === "mcpServer/elicitation/request" ? stringValue(record(approval.details)?.url) : null;
  return (
    <section className="approval-card">
      <div className="approval-head"><span>需要你的确认</span></div>
      <strong className="approval-summary">{approval.summary}</strong>
      {approval.risk && <p className="approval-risk">{approval.risk}</p>}
      {elicitationUrl && <a className="approval-link" href={elicitationUrl} target="_blank" rel="noreferrer">打开请求页面</a>}
      {approval.method === "item/tool/requestUserInput" ? (
        <UserInputApproval approval={approval} onResolve={resolve} />
      ) : (
        <div className="approval-actions">
          <button disabled={busy} className="primary-button" onClick={() => void resolve(decisionResponse("accept"))}>允许一次</button>
          {(approval.method === "item/commandExecution/requestApproval" || approval.method === "item/fileChange/requestApproval" || approval.method === "item/permissions/requestApproval") && <button disabled={busy} onClick={() => void resolve(decisionResponse("acceptForSession"))}>本会话允许</button>}
          <button disabled={busy} className="danger-button" onClick={() => void resolve(decisionResponse("decline"))}>拒绝</button>
        </div>
      )}
      {error && <p className="form-error">{error}</p>}
    </section>
  );
}

function TimelineCard({
  entry,
  attachments,
  attachmentTime,
  onOpenAttachment,
  fileContext,
  onSaveKnowledge,
}: {
  entry: TimelineEntry;
  attachments: ReadonlyMap<string, AttachmentRecord>;
  attachmentTime: number;
  onOpenAttachment: (attachment: AttachmentRecord) => void;
  fileContext?: WorkspaceFileContext;
  onSaveKnowledge?: () => void;
}) {
  return (
    <article className={`timeline-card timeline-${entry.kind}${onSaveKnowledge ? " with-knowledge-action" : ""}`} title={formatDate(entry.at)}>
      {entry.attachmentIds.length > 0 && <div className="message-attachments">{entry.attachmentIds.map((id) => {
        const attachment = attachments.get(id);
        return attachment && Date.parse(attachment.expiresAt) > attachmentTime
          ? <button className="message-attachment" type="button" key={id} title={attachment.name} onClick={() => onOpenAttachment(attachment)}>
            <span className="message-attachment-icon"><ToolIcon name="file" /></span>
            <span className="message-attachment-label">{attachment.name}</span>
            <ToolIcon name="arrow" className="message-attachment-arrow" />
          </button>
          : <span className="message-attachment message-attachment-expired" key={id} title={attachment?.name}>
            <span className="message-attachment-icon"><ToolIcon name="file" /></span>
            <span className="message-attachment-label">附件已过期</span>
          </span>;
      })}</div>}
      <MarkdownContent fileContext={fileContext}>{entry.content}</MarkdownContent>
      {entry.kind === "agent" && entry.outputStats && <OutputSpeed stats={entry.outputStats} complete={entry.complete ?? true} />}
      {onSaveKnowledge && <button className="message-knowledge-action" type="button"
        aria-label="保存到知识库" title="保存到知识库" onClick={onSaveKnowledge}><ToolIcon name="file" /></button>}
    </article>
  );
}

function EmptyConversationGraphic() {
  return (
    <div className="empty-visual" aria-hidden="true">
      <svg viewBox="0 0 112 112" role="presentation">
        <circle cx="56" cy="56" r="54" className="empty-visual-halo" />
        <rect x="25" y="29" width="62" height="49" rx="14" className="empty-visual-card" />
        <path d="M42 78l-8 10 18-10" className="empty-visual-card" />
        <circle cx="43" cy="53.5" r="3.5" className="empty-visual-dot" />
        <circle cx="56" cy="53.5" r="3.5" className="empty-visual-dot" />
        <circle cx="69" cy="53.5" r="3.5" className="empty-visual-dot" />
        <path d="M76 21v12M70 27h12" className="empty-visual-spark" />
      </svg>
    </div>
  );
}

const effortLabels: Record<ReasoningEffort, string> = {
  none: "none · 无",
  minimal: "minimal · 极简",
  low: "low · 低",
  medium: "medium · 中",
  high: "high · 高",
  xhigh: "xhigh · 极高",
  max: "max · 最大",
};

const conversationDefaultRuntimes = [
  { runtime: "codex", label: "Codex", modelKey: "defaultModel", effortKey: "defaultEffort" },
  { runtime: "claude", label: "Claude", modelKey: "claudeDefaultModel", effortKey: "claudeDefaultEffort" },
] as const;

const workspaceSourceLabels: Record<Workspace["source"], string> = {
  default: "默认目录",
  config: "启动配置",
  web: "Web 添加",
  history: "历史保留",
};

const workspaceStatusLabels: Record<Workspace["status"], string> = {
  valid: "有效",
  invalid: "失效",
  offline: "节点离线",
  archived: "已停用",
};

function WorkspaceSettings({ nodes, initialNodeId, onChanged }: { nodes: NodeRecord[]; initialNodeId: string | null; onChanged: () => Promise<void> | void }) {
  // Workspaces are managed per machine: its runtimes share Web workspaces.
  const machines = useMemo(() => groupNodeMachines(nodes), [nodes]);
  const [machineId, setMachineId] = useState(nodes.find((node) => node.id === initialNodeId)?.machineId ?? machines[0]?.id ?? "");
  const [workspaces, setWorkspaces] = useState<MachineWorkspace[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const [newPath, setNewPath] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editPath, setEditPath] = useState("");
  const [confirmation, setConfirmation] = useState<{
    kind: "migration" | "archive" | "delete";
    item: MachineWorkspace;
    name?: string;
    path?: string;
  } | null>(null);
  const requestRevision = useRef(0);
  useBackLayer(confirmation !== null, () => { if (busyId) return false; setConfirmation(null); }, BackLayer.dialog);
  const selectedMachine = machines.find((machine) => machine.id === machineId) ?? null;
  const machineOnline = (machine: NodeMachine) => machine.entries.some((node) => node.status === "online");
  // New workspaces are validated by a connected runtime of the machine.
  const addingNode = selectedMachine?.entries.find((node) => node.status === "online") ?? null;
  const entryIds = selectedMachine?.entries.map((node) => node.id).join(",") ?? "";

  useEffect(() => {
    if (machines.length === 0) setMachineId("");
    else if (!machines.some((machine) => machine.id === machineId)) setMachineId(machines[0]!.id);
  }, [machineId, machines]);

  const refresh = useCallback(async () => {
    const entries = machines.find((machine) => machine.id === machineId)?.entries ?? [];
    if (entries.length === 0) {
      setWorkspaces([]);
      return;
    }
    const revision = ++requestRevision.current;
    setLoading(true);
    try {
      const lists = await Promise.all(entries.map(async (node) => ({ node, workspaces: await listNodeWorkspaces(node.id, true) })));
      if (revision === requestRevision.current) {
        setWorkspaces(mergeMachineWorkspaces(lists));
        setError(null);
      }
    } catch (reason) {
      if (revision === requestRevision.current) setError(formatErrorMessage(reason, "读取工作空间"));
    } finally {
      if (revision === requestRevision.current) setLoading(false);
    }
    // Re-read when the machine or its entries change, not on every node status update.
  }, [machineId, entryIds]);

  useEffect(() => { void refresh(); }, [refresh]);

  async function finishMutation(operation: () => Promise<unknown>, busyKey: string, operationName: string): Promise<boolean> {
    setBusyId(busyKey);
    setError(null);
    try {
      await operation();
      await refresh();
      await onChanged();
      setEditingId(null);
      setConfirmation(null);
      return true;
    } catch (reason) {
      const message = formatErrorMessage(reason, operationName);
      await refresh();
      setError(message);
      return false;
    } finally {
      setBusyId(null);
    }
  }

  async function addWorkspace(event: FormEvent) {
    event.preventDefault();
    if (!addingNode || !newPath.trim()) return;
    const added = await finishMutation(
      () => createNodeWorkspace(addingNode.id, { path: newPath.trim(), ...(newName.trim() ? { name: newName.trim() } : {}) }),
      "add",
      "添加工作空间",
    );
    if (!added) return;
    setNewName("");
    setNewPath("");
    setAdding(false);
  }

  function startEditing({ key, workspace }: MachineWorkspace) {
    setEditingId(key);
    setEditName(workspace.name);
    setEditPath(workspace.path);
    setError(null);
  }

  async function saveEditing(item: MachineWorkspace) {
    const { workspace } = item;
    const name = editName.trim();
    const workspacePath = editPath.trim();
    if (!name || !workspacePath) return setError("名称和路径不能为空");
    if (workspacePath !== workspace.path) {
      setConfirmation({ kind: "migration", item, name, path: workspacePath });
      return;
    }
    if (name === workspace.name) {
      setEditingId(null);
      return;
    }
    await finishMutation(() => updateNodeWorkspace(item.nodes[0]!.id, workspace.id, { name }), item.key, "更新工作空间");
  }

  async function confirmAction() {
    if (!confirmation) return;
    const { item } = confirmation;
    const nodeId = item.nodes[0]!.id;
    if (confirmation.kind === "migration") {
      await finishMutation(
        () => updateNodeWorkspace(nodeId, item.workspace.id, {
          name: confirmation.name,
          path: confirmation.path,
          confirmMigration: true,
        }),
        item.key,
        "迁移工作空间路径",
      );
    } else if (confirmation.kind === "archive") {
      await finishMutation(() => updateNodeWorkspace(nodeId, item.workspace.id, { archived: true }), item.key, "停用工作空间");
    } else {
      await finishMutation(() => deleteNodeWorkspace(nodeId, item.workspace.id), item.key, "删除工作空间");
    }
  }

  const multipleRuntimes = (selectedMachine?.entries.length ?? 0) > 1;
  const confirmed = confirmation?.item.workspace;
  return <section className="workspace-settings" aria-label="工作空间管理">
    <div className="settings-copy"><h3>工作空间</h3><p>按机器管理任务目录。手动添加的工作空间由这台机器上的 Codex、Claude 共用；默认目录是各自的 Agent 启动目录。</p></div>
    <div className="workspace-settings-toolbar">
      <label className="workspace-node-select"><span>节点</span><select aria-label="管理节点" value={machineId} disabled={Boolean(busyId) || machines.length === 0} onChange={(event) => { setMachineId(event.target.value); setAdding(false); setEditingId(null); setConfirmation(null); setError(null); }}>
        {machines.length === 0 && <option value="">没有节点</option>}
        {machines.map((machine) => <option key={machine.id} value={machine.id}>{machine.primary.name} · {machineOnline(machine) ? "在线" : "离线"}</option>)}
      </select></label>
      <button type="button" className="primary-button" disabled={!addingNode || adding} onClick={() => setAdding(true)}>添加工作空间</button>
    </div>
    <p className="workspace-list-summary">{loading ? '读取中…' : `${workspaces.filter(({ workspace }) => !workspace.archivedAt && workspace.source !== "history").length} 个可用于新会话`}</p>
    {adding && <form className="workspace-add-form" onSubmit={(event) => void addWorkspace(event)}>
      <label><span>名称（可选）</span><input value={newName} maxLength={64} onChange={(event) => setNewName(event.target.value)} placeholder="默认使用目录名称" /></label>
      <label><span>该节点上的路径</span><input value={newPath} onChange={(event) => setNewPath(event.target.value)} placeholder="例如 /root/codes/project-a" autoFocus /></label>
      <p>使用该节点上已存在、Agent 有权访问的目录。</p>
      <div><button type="button" onClick={() => { setAdding(false); setNewName(""); setNewPath(""); }}>取消</button><button className="primary-button" disabled={!newPath.trim() || busyId === "add"}>{busyId === "add" ? "验证中…" : "验证并添加"}</button></div>
    </form>}
    {error && <p className="form-error workspace-settings-error">{error}</p>}
    <div className="workspace-list">
      {loading && workspaces.length === 0 ? <div className="empty compact">正在读取工作空间…</div> : workspaces.map((item) => {
        const { key, workspace } = item;
        const actingOnline = item.nodes[0]!.status === "online";
        const editable = !workspace.isDefault && workspace.source !== "config" && workspace.status !== "archived";
        const isEditing = editingId === key;
        // On a machine running several runtimes, name the runtimes a non-shared directory belongs to.
        const owners = multipleRuntimes && workspace.source !== "web"
          ? <span className="workspace-runtimes">{item.nodes.map((node) => <span key={node.id}><RuntimeIcon runtime={node.runtime} />{runtimeLabel(node)}</span>)}</span>
          : null;
        return <article className={`workspace-card workspace-${workspace.status}${isEditing ? ' workspace-editing' : ''}`} key={key}>
          <div className="workspace-card-main">
            {isEditing ? <div className="workspace-edit-fields">
              <input aria-label="工作空间名称" value={editName} maxLength={64} onChange={(event) => setEditName(event.target.value)} />
              <input aria-label="工作空间路径" value={editPath} onChange={(event) => setEditPath(event.target.value)} />
            </div> : <div className="workspace-card-copy">
              <div><strong title={workspace.name}>{workspace.name}</strong>{workspace.isDefault ? <b>默认</b> : <span>{workspaceSourceLabels[workspace.source]}</span>}{owners}</div>
              <code title={workspace.path}>{workspace.path}</code>
              {workspace.validationError && <small>{workspace.validationError}</small>}
            </div>}
            <div className="workspace-card-meta"><span className={`workspace-status status-${workspace.status}`}>{workspaceStatusLabels[workspace.status]}</span><small>{workspace.conversationCount} 个会话</small></div>
          </div>
          <div className="workspace-card-actions">
            {isEditing ? <>
              <button type="button" onClick={() => setEditingId(null)}>取消</button>
              <button type="button" className="primary-button" disabled={busyId === key} onClick={() => void saveEditing(item)}>保存</button>
            </> : <>
              {!workspace.archivedAt && <button type="button" disabled={busyId === key || !actingOnline} onClick={() => void finishMutation(() => validateNodeWorkspace(item.nodes[0]!.id, workspace.id), key, "验证工作空间")}>验证</button>}
              {editable && <button type="button" onClick={() => startEditing(item)}>编辑</button>}
              {editable && <button type="button" className="danger-text" onClick={() => setConfirmation({ kind: workspace.conversationCount > 0 ? "archive" : "delete", item })}>{workspace.conversationCount > 0 ? "停用" : "删除"}</button>}
              {workspace.archivedAt && workspace.source !== "config" && <button type="button" disabled={busyId === key || !actingOnline} onClick={() => void finishMutation(() => updateNodeWorkspace(item.nodes[0]!.id, workspace.id, { archived: false }), key, "恢复工作空间")}>恢复</button>}
            </>}
          </div>
        </article>;
      })}
      {!loading && workspaces.length === 0 && <div className="empty compact">该节点还没有工作空间</div>}
    </div>
    {confirmation && confirmed && <div className="workspace-confirm" role="alertdialog" aria-label="确认工作空间操作">
      <strong>{confirmation.kind === "migration" ? "确认迁移路径" : confirmation.kind === "archive" ? "确认停用工作空间" : "确认删除工作空间"}</strong>
      <p>{confirmation.kind === "migration"
        ? confirmed.conversationCount > 0
          ? `这会影响 ${confirmed.conversationCount} 个历史会话，之后它们将在新路径中继续执行。`
          : `路径将从“${confirmed.path}”迁移到“${confirmation.path}”。`
        : confirmation.kind === "archive"
          ? `“${confirmed.name}”已有 ${confirmed.conversationCount} 个会话。停用后历史仍可查看，但不能继续执行。`
          : `“${confirmed.name}”尚未绑定会话，删除后不会保留。`}</p>
      <div><button type="button" disabled={Boolean(busyId)} onClick={() => setConfirmation(null)}>取消</button><button type="button" className="danger-button" disabled={Boolean(busyId)} onClick={() => void confirmAction()}>{busyId ? "处理中…" : "确认"}</button></div>
    </div>}
  </section>;
}

const enrollmentStatusLabels: Record<EnrollmentToken["status"], string> = {
  pending: "未注册",
  used: "已注册",
  revoked: "已撤销",
  expired: "已过期",
};

function enrollmentCountdown(expiresAt: string, clock: number): string {
  const remainingSeconds = Math.max(0, Math.ceil((Date.parse(expiresAt) - clock) / 1_000));
  return `${Math.floor(remainingSeconds / 60)}:${String(remainingSeconds % 60).padStart(2, "0")}`;
}

function formatFileSize(size: number): string {
  if (size < 1024 * 1024) return `${Math.max(1, Math.round(size / 1024))} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

function DeleteNodeDialog({ machine, onCancel, onDeleted }: { machine: NodeMachine; onCancel: () => void; onDeleted: () => void }) {
  const node = machine.primary;
  const runtimes = machineRuntimeLabels(machine);
  const [typedName, setTypedName] = useState("");
  const [conversationCount, setConversationCount] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nameMatches = typedName.trim() === node.name;
  useBackLayer(true, () => { if (busy) return false; onCancel(); }, BackLayer.dialog);

  useEffect(() => {
    let active = true;
    Promise.all(machine.entries.map((entry) => listConversations({ nodeId: entry.id, limit: 1 })))
      .then((results) => { if (active) setConversationCount(results.reduce((total, result) => total + result.total, 0)); })
      .catch(() => undefined);
    return () => { active = false; };
  }, [machine]);

  async function copyName(): Promise<void> {
    await copyToClipboard(node.name);
    setCopied(true);
  }

  async function confirmDelete(): Promise<void> {
    if (!nameMatches || busy) return;
    setBusy(true);
    setError(null);
    try {
      await deleteNode(node.id, typedName.trim());
      onDeleted();
    } catch (reason) {
      setError(formatErrorMessage(reason, "删除节点"));
      setBusy(false);
    }
  }

  return (
    <div className="compact-confirm-backdrop" role="presentation">
      <section
        className="compact-confirm delete-node-confirm"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="delete-node-title"
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          // Keep the settings panel open; only this dialog closes.
          event.stopPropagation();
          if (!busy) onCancel();
        }}
      >
        <span className="compact-confirm-icon" aria-hidden="true">!</span>
        <div>
          <h2 id="delete-node-title">删除节点“{node.name}”？</h2>
          <p>删除会先撤销这台机器的接入凭证{machine.entries.length > 1 ? `，${runtimes} 节点都会` : "并"}立即断开，然后永久删除{machine.entries.length > 1 ? "它们" : "它"}在控制中心的全部会话{conversationCount === null ? "" : `（${conversationCount} 个）`}、消息、审批、任务与附件记录，无法恢复。</p>
          <p className="compact-confirm-note">机器上的 Agent 程序和 {runtimes} 本地会话文件不受影响；之后要重新接入，需在 Web 生成新的注册 Token 并重新执行 login。</p>
          <div className="delete-node-name">
            <span id="delete-node-name-hint">请输入节点名称 <code>{node.name}</code> <button type="button" aria-label="复制节点名称" onClick={() => void copyName()}>{copied ? "已复制" : "复制"}</button> 以确认删除</span>
            <input
              autoFocus
              value={typedName}
              disabled={busy}
              aria-label="输入节点名称以确认删除"
              aria-describedby="delete-node-name-hint"
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setTypedName(event.target.value)}
              onKeyDown={(event) => { if (event.key === "Enter") void confirmDelete(); }}
            />
          </div>
          {error && <p className="form-error">{error}</p>}
          <div className="compact-confirm-actions">
            <button type="button" disabled={busy} onClick={onCancel}>取消</button>
            <button className="danger-button" type="button" disabled={!nameMatches || busy} onClick={() => void confirmDelete()}>
              {busy ? "正在删除…" : "撤销并删除"}
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}

function RemoveRuntimeDialog({ node, onCancel, onRemoved }: { node: NodeRecord; onCancel: () => void; onRemoved: () => void }) {
  const [keepHistory, setKeepHistory] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const runtime = runtimeLabel(node);
  useBackLayer(true, () => { if (busy) return false; onCancel(); }, BackLayer.dialog);

  async function remove(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await removeNodeRuntime(node.id, keepHistory);
      onRemoved();
    } catch (reason) {
      setError(formatErrorMessage(reason, `移除 ${runtime}`));
      setBusy(false);
    }
  }

  return <div className="compact-confirm-backdrop" role="presentation">
    <section className="compact-confirm delete-node-confirm remove-runtime-confirm" role="alertdialog" aria-modal="true" aria-labelledby="remove-runtime-title" onKeyDown={(event) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      if (!busy) onCancel();
    }}>
      <span className="compact-confirm-icon" aria-hidden="true">!</span>
      <div>
        <h2 id="remove-runtime-title">移除「{node.name}」的 {runtime}？</h2>
        <p>此运行时将从节点列表移除，打开的终端和文件任务会断开。可在「节点接入」恢复后使用原配置启动。</p>
        <label className="remove-runtime-history">
          <input type="checkbox" checked={keepHistory} onChange={(event) => setKeepHistory(event.target.checked)} disabled={busy} />
          <span>保留会话历史</span>
        </label>
        {!keepHistory && <p className="form-error">此运行时在控制中心的会话、消息、任务和附件将永久删除。</p>}
        {error && <p role="alert" className="form-error">{error}</p>}
      </div>
      <div className="compact-confirm-actions remove-runtime-actions">
        <button type="button" disabled={busy} onClick={onCancel} autoFocus>取消</button>
        <button className="danger-button" type="button" disabled={busy} onClick={() => void remove()}>{busy ? "正在移除…" : keepHistory ? "确认移除" : "移除并删除历史"}</button>
      </div>
    </section>
  </div>;
}

function EnrollmentSettings({ nodes, onNodesChanged }: { nodes: NodeRecord[]; onNodesChanged: () => Promise<void> | void }) {
  const [entries, setEntries] = useState<EnrollmentToken[]>([]);
  const [busy, setBusy] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [confirmNodeId, setConfirmNodeId] = useState<string | null>(null);
  const [deletingMachine, setDeletingMachine] = useState<NodeMachine | null>(null);
  const [removingRuntime, setRemovingRuntime] = useState<NodeRecord | null>(null);
  const [runtimeNotice, setRuntimeNotice] = useState<string | null>(null);
  const machines = useMemo(() => groupNodeMachines(nodes), [nodes]);
  const [clock, setClock] = useState(Date.now());
  const [agentPackage, setAgentPackage] = useState<AgentPackageInfo | null>(null);
  const [packageTarget, setPackageTarget] = useState<string>("");
  const availablePackages = agentPackage?.packages?.length ? agentPackage.packages : agentPackage?.target ? [agentPackage] : [];
  const selectedPackage = selectAgentPackage(agentPackage, packageTarget);
  const macOSVerification = selectedPackage ? macOSPackageVerification(selectedPackage) : null;
  const onlyLinuxPackages = availablePackages.length > 0 && availablePackages.every((item) => item.target?.startsWith("linux-"));
  const [packageLoading, setPackageLoading] = useState(true);
  const [packageDownloading, setPackageDownloading] = useState(false);
  const [packageLinkBusy, setPackageLinkBusy] = useState(false);
  const [packageLink, setPackageLink] = useState<AgentPackageDownloadLink | null>(null);
  const [clearPackageProxyEnv, setClearPackageProxyEnv] = useState(true);
  const [packageCopyStatus, setPackageCopyStatus] = useState('');
  const [wgetCopyCount, setWgetCopyCount] = useState(0);
  const [packageError, setPackageError] = useState<string | null>(null);
  const usedIds = useRef(new Set<string>());
  const refreshRevision = useRef(0);

  const refresh = useCallback(async () => {
    const revision = ++refreshRevision.current;
    let result: Awaited<ReturnType<typeof listEnrollmentTokens>>;
    try {
      result = await listEnrollmentTokens();
    } catch (reason) {
      if (revision === refreshRevision.current) setRefreshError(formatErrorMessage(reason, "刷新注册 Token"));
      throw reason;
    }
    if (revision !== refreshRevision.current) return;
    const currentTime = Date.now();
    const visibleEntries = result.data.filter((entry) => Date.parse(entry.expiresAt) > currentTime);
    const nextUsedIds = new Set(visibleEntries.filter((entry) => entry.status === "used").map((entry) => entry.id));
    const hasNewRegistration = [...nextUsedIds].some((id) => !usedIds.current.has(id));
    usedIds.current = nextUsedIds;
    setEntries(visibleEntries);
    setRefreshError(null);
    if (hasNewRegistration) await onNodesChanged();
  }, [onNodesChanged]);

  useEffect(() => {
    const update = () => void refresh().catch(() => undefined);
    update();
    const timer = window.setInterval(update, enrollmentRefreshIntervalMs);
    return () => window.clearInterval(timer);
  }, [refresh]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const currentTime = Date.now();
      setClock(currentTime);
      setEntries((current) => current.filter((entry) => Date.parse(entry.expiresAt) > currentTime));
    }, 1_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    let active = true;
    void getAgentPackageInfo().then((result) => {
      if (!active) return;
      setAgentPackage(result);
      setPackageError(null);
    }).catch((reason) => {
      if (active) setPackageError(formatErrorMessage(reason, "读取 Agent 安装包"));
    }).finally(() => {
      if (active) setPackageLoading(false);
    });
    return () => { active = false; };
  }, []);

  async function downloadPackage(): Promise<void> {
    if (!selectedPackage?.available || !selectedPackage.fileName) return;
    setPackageDownloading(true);
    setPackageError(null);
    try {
      await downloadAgentPackage(selectedPackage.fileName, selectedPackage.target);
    } catch (reason) {
      setPackageError(formatErrorMessage(reason, "下载 Agent 安装包"));
    } finally {
      setPackageDownloading(false);
    }
  }

  async function copyPackageLink(): Promise<void> {
    if (!selectedPackage?.available) return;
    setPackageLinkBusy(true); setPackageError(null); setPackageCopyStatus('');
    try {
      const link = await createAgentPackageDownloadLink(selectedPackage.target);
      setPackageLink(link);
      try { await navigator.clipboard.writeText(link.url); setPackageCopyStatus('下载链接已复制'); }
      catch { setPackageCopyStatus('链接已生成，请从下方手动复制'); }
    } catch (reason) { setPackageError(formatErrorMessage(reason, '生成安装包下载链接')); }
    finally { setPackageLinkBusy(false); }
  }

  async function copyPackageCommand(): Promise<void> {
    if (!packageLink || Date.parse(packageLink.expiresAt) <= clock) return;
    const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
    const wget = `wget -O ${quote(packageLink.fileName)} ${quote(packageLink.url)}`;
    const command = clearPackageProxyEnv
      ? `env -u http_proxy -u https_proxy -u all_proxy -u no_proxy -u HTTP_PROXY -u HTTPS_PROXY -u ALL_PROXY -u NO_PROXY ${wget}`
      : wget;
    try {
      await navigator.clipboard.writeText(command);
      setPackageCopyStatus('wget 命令已复制');
      setWgetCopyCount((count) => count + 1);
    } catch { setPackageCopyStatus('无法自动复制，可手动复制下载链接'); }
  }

  async function create(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const created = await createEnrollmentToken();
      setClock(Date.now());
      const entry = { ...created.enrollment, token: created.enrollment.token ?? created.token };
      setEntries((current) => [entry, ...current.filter((candidate) => candidate.id !== entry.id)]);
    } catch (reason) {
      setError(formatErrorMessage(reason, "生成注册 Token"));
    } finally {
      setBusy(false);
    }
  }

  async function revoke(entry: EnrollmentToken): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await revokeEnrollmentToken(entry.id);
      await refresh();
    } catch (reason) {
      setError(formatErrorMessage(reason, "撤销注册 Token"));
    } finally {
      setBusy(false);
    }
  }

  async function revokeAccess(node: NodeRecord): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await revokeNodeAccess(node.id);
      setConfirmNodeId(null);
      await onNodesChanged();
    } catch (reason) {
      setError(formatErrorMessage(reason, "撤销节点接入"));
    } finally {
      setBusy(false);
    }
  }

  async function nodeDeleted(): Promise<void> {
    setDeletingMachine(null);
    // Registration Tokens used by the node were deleted with it.
    void refresh().catch(() => undefined);
    await onNodesChanged();
  }

  async function restoreRuntime(node: NodeRecord): Promise<void> {
    setBusy(true);
    setError(null);
    setRuntimeNotice(null);
    try {
      await restoreNodeRuntime(node.id);
      await onNodesChanged();
      setRuntimeNotice(`已恢复 ${runtimeLabel(node)} 接入，请在节点上启动 Agent。`);
    } catch (reason) {
      setError(formatErrorMessage(reason, `恢复 ${runtimeLabel(node)} 接入`));
    } finally {
      setBusy(false);
    }
  }

  return <section className="enrollment-settings">
    <div className="settings-copy enrollment-heading">
      <div><h3>节点接入</h3><p>Token 有效期 10 分钟，注册一次即失效。</p></div>
      <button type="button" className="primary-button" disabled={busy} onClick={() => void create()}>{busy ? "生成中…" : "生成注册 Token"}</button>
    </div>
    <div className="agent-package-card">
      <div className="agent-package-heading">
        <strong>Agent 客户端安装包</strong>
        <span>{packageLoading ? '读取中…' : `v${selectedPackage?.version ?? agentPackage?.version ?? __APP_VERSION__}${selectedPackage?.available && selectedPackage.size !== null ? ` · ${formatFileSize(selectedPackage.size)}` : ''}`}</span>
      </div>
      <div className="agent-package-controls">
        {availablePackages.length > 0 && <select aria-label="Agent 安装目标" value={packageTarget} disabled={packageDownloading || packageLinkBusy} onChange={(event) => { setPackageTarget(event.target.value); setPackageError(null); setPackageLink(null); setPackageCopyStatus(''); }}><option value="" disabled>选择系统与架构</option>{availablePackages.map((item) => <option key={item.target} value={item.target}>{agentPackageTargetLabel(item.target!)}</option>)}</select>}
        <div className="agent-package-buttons">
          <button type="button" className="primary-button" disabled={packageLoading || packageDownloading || packageLinkBusy || !selectedPackage?.available} onClick={() => void downloadPackage()}>{packageDownloading ? "下载中…" : "下载客户端"}</button>
          <button type="button" disabled={packageLoading || packageDownloading || packageLinkBusy || !selectedPackage?.available} onClick={() => void copyPackageLink()}>{packageLinkBusy ? '生成中…' : '复制下载链接'}</button>
        </div>
      </div>
      {!packageLoading && !selectedPackage?.available && availablePackages.length === 0 && <span>安装包暂不可下载</span>}
      {(selectedPackage?.available || onlyLinuxPackages) && <div className="agent-package-footer">
        {onlyLinuxPackages && <p className="agent-package-notice" role="status">目前仅提供 Linux 安装包</p>}
        {selectedPackage?.target?.startsWith('darwin-') && (macOSVerification
          ? <p className="agent-package-verified" role="status" title={macOSVerification.title}>{macOSVerification.label}</p>
          : <p className="agent-package-notice" role="status" title="请先测试终端和文件上传、下载">macOS 待实机验证</p>)}
        {selectedPackage?.available && <details className="agent-package-details" key={selectedPackage.fileName}>
          <summary>安装包详情</summary>
          <code>{selectedPackage.fileName}</code><code>SHA-256 {selectedPackage.sha256}</code>
        </details>}
      </div>}
      {packageLink && <div className="agent-package-link">
        <div>
          <span role="status">
            {Date.parse(packageLink.expiresAt) <= clock ? '链接已过期，请重新复制'
              : packageCopyStatus === 'wget 命令已复制'
                ? <span key={wgetCopyCount} className="agent-package-copy-feedback">{packageCopyStatus}</span>
                : packageCopyStatus}
          </span>
          <div className="agent-package-wget">
            <label className="agent-package-proxy">
              <input type="checkbox" checked={clearPackageProxyEnv} onChange={(event) => setClearPackageProxyEnv(event.target.checked)} />
              清除代理环境变量
            </label>
            <button type="button" disabled={Date.parse(packageLink.expiresAt) <= clock} onClick={() => void copyPackageCommand()}>复制 wget 命令</button>
          </div>
        </div>
        <details open={packageCopyStatus.includes('手动')} key={packageLink.url}>
          <summary>查看链接 · 有效至 {new Date(packageLink.expiresAt).toLocaleTimeString()}</summary>
          <input readOnly aria-label="客户端临时下载链接" value={packageLink.url} onFocus={event => event.target.select()} />
          <small>其他设备无需登录；过期或服务重启后需重新复制。</small>
        </details>
      </div>}
    </div>
    {(error ?? refreshError ?? packageError) && <p className="form-error workspace-settings-error">{error ?? refreshError ?? packageError}</p>}
    {runtimeNotice && <p className="enrollment-runtime-notice" role="status">{runtimeNotice}</p>}
    {machines.length > 0 && <div className="enrollment-nodes">
      <header><strong>已登记节点 <small>{machines.length}</small></strong></header>
      {machines.map((machine) => {
        const node = machine.primary;
        return <article key={machine.id}>
          <div>
            <strong>{node.name}</strong>
            <small>{node.accessMode === "enrolled" ? "独立凭证" : node.accessMode === "revoked" ? "接入已撤销" : "旧共享凭证"}{machine.entries.length > 1 ? ` · ${machine.entries.length} 个运行时` : ""}</small>
            {machine.entries.map((entry) => <div className="enrollment-runtime-row" key={entry.id}>
              <small className="enrollment-node-runtime" title={entry.codexVersion}><RuntimeIcon runtime={entry.runtime} />{runtimeLabel(entry)}{entry.codexVersion && entry.codexVersion !== "unavailable" ? ` ${entry.codexVersion}` : ""} · {entry.runtimeRemovedAt ? "已移除" : entry.status === "online" ? "在线" : "离线"}{!entry.runtimeRemovedAt && entry.permissionMode === "danger-full-access" ? " · 全权限" : ""}</small>
              {entry.runtimeRemovedAt
                ? <button type="button" aria-label={`恢复 ${runtimeLabel(entry)} 接入`} title={entry.accessMode === "revoked" ? "请先重新注册整台机器" : undefined} disabled={busy || entry.accessMode === "revoked"} onClick={() => void restoreRuntime(entry)}>恢复接入</button>
                : <button type="button" className="danger-text" aria-label={`移除 ${runtimeLabel(entry)}`} disabled={busy} onClick={() => { setRuntimeNotice(null); setError(null); setConfirmNodeId(null); setRemovingRuntime(entry); }}>移除</button>}
            </div>)}
          </div>
          {confirmNodeId === machine.id ? <div className="enrollment-node-confirm"><span>{machine.entries.length > 1 ? `这台机器上的 ${machineRuntimeLabels(machine)} 节点都会立即断开` : "Agent 会立即断开"}，节点与会话记录保留</span><button type="button" onClick={() => setConfirmNodeId(null)}>取消</button><button type="button" className="danger-text" disabled={busy} onClick={() => void revokeAccess(node)}>确认撤销</button></div>
            : <div className="enrollment-node-actions">
              <button type="button" className="danger-text" disabled={busy || node.accessMode !== "enrolled"} onClick={() => setConfirmNodeId(machine.id)}>仅撤销</button>
              <button type="button" className="danger-text" disabled={busy} onClick={() => { setConfirmNodeId(null); setDeletingMachine(machine); }}>删除</button>
            </div>}
        </article>;
      })}
    </div>}
    {deletingMachine && <DeleteNodeDialog machine={deletingMachine} onCancel={() => setDeletingMachine(null)} onDeleted={() => void nodeDeleted()} />}
    {removingRuntime && <RemoveRuntimeDialog node={removingRuntime} onCancel={() => setRemovingRuntime(null)} onRemoved={() => {
      setRemovingRuntime(null);
      void onNodesChanged();
    }} />}
    {entries.length > 0 && <div className="enrollment-history">
      <header><strong>注册 Token</strong><span>到期自动清理</span></header>
      {entries.map((entry) => {
        const node = entry.nodeId ? nodes.find((candidate) => candidate.id === entry.nodeId) : null;
        return <article key={entry.id}>
          <div className="enrollment-token-info">
            <div className="enrollment-token-heading">
              <span className={`enrollment-dot enrollment-${entry.status}`} />
              <strong>{enrollmentStatusLabels[entry.status]}</strong>
              <small>{node?.name ?? (entry.nodeId ? "节点已登记" : `生成于 ${formatDate(entry.createdAt)}`)}</small>
              <time>剩余 {enrollmentCountdown(entry.expiresAt, clock)}</time>
            </div>
            {entry.token
              ? <code title={entry.token}>{entry.token}</code>
              : <span className="enrollment-token-unavailable">该 Token 创建于升级前，无法恢复原文，请重新生成</span>}
          </div>
          <div className="enrollment-token-actions">
            {entry.token && <button type="button" className="copy-token" onClick={() => void copyToClipboard(entry.token!).then(() => {
              setCopiedId(entry.id);
              window.setTimeout(() => setCopiedId((current) => current === entry.id ? null : current), 1_500);
            }).catch((reason) => setError(formatErrorMessage(reason, "复制注册 Token")))}>{copiedId === entry.id ? "已复制" : "复制"}</button>}
            {entry.status === "pending" && <button type="button" className="danger-text" disabled={busy} onClick={() => void revoke(entry)}>撤销</button>}
          </div>
        </article>;
      })}
    </div>}
  </section>;
}

function SettingsPanel({
  settings,
  nodes,
  removedRuntimes,
  onClose,
  onSaved,
  onNodesChanged,
  onLogout,
  selectedNodeId,
}: {
  settings: GlobalSettings;
  nodes: NodeRecord[];
  removedRuntimes: NodeRecord[];
  onClose: () => void;
  onSaved: (settings: GlobalSettings) => void;
  onNodesChanged: () => Promise<void> | void;
  onLogout: () => Promise<void> | void;
  selectedNodeId: string | null;
}) {
  // Each runtime offers the models and efforts its own nodes report.
  const catalogs = useMemo(() => new Map(conversationDefaultRuntimes.map(({ runtime }) => {
    const models = new Map<string, string>();
    const efforts = new Set<ReasoningEffort>();
    for (const node of nodes) if (node.runtime === runtime) for (const model of node.models) {
      models.set(model.id, model.displayName);
      for (const option of model.supportedReasoningEfforts) efforts.add(option.reasoningEffort);
    }
    return [runtime, { models: [...models].sort((left, right) => left[1].localeCompare(right[1])), efforts }];
  })), [nodes]);
  const [defaults, setDefaults] = useState<GlobalSettings>(settings);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [section, setSection] = useState<"defaults" | "appearance" | "workspaces" | "enrollment">("defaults");
  const savedAppearance = useAppearancePreferences();
  const [appearanceDraft, setAppearanceDraft] = useState<Partial<AppearancePreferences>>({});
  const [appearanceError, setAppearanceError] = useState(false);
  const appearance = { ...savedAppearance, ...appearanceDraft };
  const appearanceChanged = appearance.theme !== savedAppearance.theme || appearance.terminal !== savedAppearance.terminal
    || appearance.timeZone !== savedAppearance.timeZone;

  function editAppearance(changes: Partial<AppearancePreferences>) {
    setAppearanceDraft((draft) => ({ ...draft, ...changes }));
    setAppearanceError(false);
  }

  function saveAppearance(event: FormEvent) {
    event.preventDefault();
    if (!appearanceChanged) return;
    try {
      saveAppearancePreferences(appearanceDraft);
      onClose();
    } catch {
      setAppearanceError(true);
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onSaved(await updateSettings(defaults));
      onClose();
    } catch (reason) {
      setError(formatErrorMessage(reason, "保存设置"));
    } finally {
      setBusy(false);
    }
  }

  async function logout(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await onLogout();
    } catch (reason) {
      setError(formatErrorMessage(reason, "退出登录"));
    } finally {
      setBusy(false);
    }
  }

  return <div className="overlay-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="settings-panel" role="dialog" aria-modal="true" aria-label="设置">
      <header><div><span>Controller Center</span><h2>设置</h2></div><small className="settings-header-version">v{__APP_VERSION__}</small><button type="button" onClick={onClose} aria-label="关闭设置">×</button></header>
      <div className="settings-layout">
        <nav aria-label="设置分类">
          <button type="button" className={section === "defaults" ? "active" : ""} aria-current={section === "defaults" ? "page" : undefined} onClick={() => setSection("defaults")}><SettingsIcon /><span>对话默认值</span></button>
          <button type="button" className={section === "appearance" ? "active" : ""} aria-current={section === "appearance" ? "page" : undefined} onClick={() => setSection("appearance")}><ToolIcon name="appearance" /><span>外观</span></button>
          <button type="button" className={section === "workspaces" ? "active" : ""} aria-current={section === "workspaces" ? "page" : undefined} onClick={() => setSection("workspaces")}><FilesIcon /><span>工作空间</span></button>
          <button type="button" className={section === "enrollment" ? "active" : ""} aria-current={section === "enrollment" ? "page" : undefined} onClick={() => setSection("enrollment")}><NodesIcon /><span>节点接入</span></button>
          <button type="button" className="settings-logout" disabled={busy} onClick={() => void logout()}><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M8 3H4v14h4M12 6l4 4-4 4M7 10h9" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg><span>退出登录</span></button>
          <div className="settings-version"><span>Controller Center</span><strong>v{__APP_VERSION__}</strong></div>
        </nav>
        {section === "defaults" ? <form className="settings-form" onSubmit={(event) => void save(event)}>
          <div className="settings-copy"><h3>对话默认值</h3><p>仅影响新会话；Codex 和 Claude 节点分别设置，模型不可用时使用节点默认模型。</p></div>
          {conversationDefaultRuntimes.map(({ runtime, label, modelKey, effortKey }) => {
            const catalog = catalogs.get(runtime)!;
            const model = defaults[modelKey] ?? "";
            const effort = defaults[effortKey] ?? "";
            return <section className="settings-default-fields" key={runtime} aria-label={`${label} 对话默认值`}>
              <h4><RuntimeIcon runtime={runtime} size={14} />{label}</h4>
              <label><span>默认模型</span><select aria-label={`${label} 默认模型`} value={model} onChange={(event) => setDefaults((current) => ({ ...current, [modelKey]: event.target.value || null }))}>
                <option value="">各节点本机默认</option>
                {model && !catalog.models.some(([id]) => id === model) && <option value={model}>{model}</option>}
                {catalog.models.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
              </select></label>
              <label><span>默认思考强度</span><select aria-label={`${label} 默认思考强度`} value={effort} onChange={(event) => setDefaults((current) => ({ ...current, [effortKey]: (event.target.value || null) as ReasoningEffort | null }))}>
                <option value="">模型默认</option>
                {(Object.entries(effortLabels) as Array<[ReasoningEffort, string]>)
                  .filter(([value]) => catalog.efforts.size === 0 || catalog.efforts.has(value) || value === effort)
                  .map(([value, name]) => <option key={value} value={value}>{name}</option>)}
              </select></label>
            </section>;
          })}
          {error && <p className="form-error">{error}</p>}
          <div className="settings-actions"><button type="button" onClick={onClose}>取消</button><button className="primary-button" disabled={busy}>{busy ? "保存中…" : "保存设置"}</button></div>
        </form> : section === "appearance" ? <form className="settings-form appearance-settings" onSubmit={saveAppearance}>
          <div className="settings-copy"><h3>外观</h3></div>
          <div className="appearance-fields">
            <fieldset className="theme-options">
              <legend>界面主题</legend>
              {([["auto", "自适应"], ["light", "日间模式"], ["dark", "夜间模式"]] as const).map(([theme, label]) => <label key={theme}>
                <input type="radio" name="theme" checked={appearance.theme === theme} onChange={() => editAppearance({ theme })} /><span>{label}</span>
              </label>)}
              {appearance.theme === "auto" && <div className="theme-schedule">
                <label htmlFor="theme-time-zone">时区</label>
                <select id="theme-time-zone" value={appearance.timeZone} onChange={(event) => editAppearance({ timeZone: event.target.value })}>
                  {!themeTimeZones.includes(appearance.timeZone) && <option value={appearance.timeZone}>{appearance.timeZone}</option>}
                  {themeTimeZones.map((zone) => <option key={zone} value={zone}>{zone === defaultThemeTimeZone ? "东八区（UTC+08:00）" : zone}</option>)}
                </select>
                <small>当地时间 07:00–19:00 使用日间模式。</small>
              </div>}
            </fieldset>
            <fieldset className="theme-options">
              <legend>终端主题</legend>
              {([["follow", "跟随界面"], ["dark", "黑底"], ["light", "白底"]] as const).map(([terminal, label]) => <label key={terminal}>
                <input type="radio" name="terminal-theme" checked={appearance.terminal === terminal} onChange={() => editAppearance({ terminal })} /><span>{label}</span>
              </label>)}
            </fieldset>
          </div>
          <div className="appearance-actions">
            {appearanceError && <p className="form-error" role="alert">浏览器无法保存外观设置，请重试。</p>}
            <div className="settings-actions"><button type="button" onClick={onClose}>取消</button><button type="submit" className="primary-button" disabled={!appearanceChanged}>保存设置</button></div>
          </div>
        </form> : section === "workspaces"
          ? <WorkspaceSettings nodes={nodes} initialNodeId={selectedNodeId} onChanged={onNodesChanged} />
          : <EnrollmentSettings nodes={[...nodes, ...removedRuntimes]} onNodesChanged={onNodesChanged} />}
      </div>
    </section>
  </div>;
}

type QuickSwitchResult =
  | { key: string; kind: "node"; node: NodeRecord }
  | { key: string; kind: "conversation"; conversation: Conversation; node: NodeRecord | null };

function QuickSwitcher({ nodes, conversations, loading, error, onClose, onSearch, onNode, onConversation }: {
  nodes: NodeRecord[];
  conversations: Conversation[];
  loading: boolean;
  error: string | null;
  onClose: () => void;
  onSearch: (query: string) => void;
  onNode: (node: NodeRecord) => void;
  onConversation: (conversation: Conversation) => void;
}) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const hasQuery = query.trim().length > 0;
  const results = useMemo<QuickSwitchResult[]>(() => {
    const keyword = query.trim().toLocaleLowerCase();
    if (!keyword) return [];
    const matchingNodes = nodes
      .filter((node) => `${node.name} ${node.reportedName}`.toLocaleLowerCase().includes(keyword))
      .slice(0, 6)
      .map((node): QuickSwitchResult => ({ key: `node:${node.id}`, kind: "node", node }));
    const matchingConversations = conversations
      .map((conversation) => ({ conversation, node: nodes.find((node) => node.id === conversation.nodeId) ?? null }))
      .filter(({ conversation, node }) => `${conversation.title} ${node?.name ?? ""}`.toLocaleLowerCase().includes(keyword))
      .slice(0, 10)
      .map(({ conversation, node }): QuickSwitchResult => ({ key: `conversation:${conversation.id}`, kind: "conversation", conversation, node }));
    return [...matchingNodes, ...matchingConversations];
  }, [conversations, nodes, query]);

  useEffect(() => setActiveIndex(0), [query, results.length]);
  useEffect(() => {
    const timer = window.setTimeout(() => onSearch(query), query.trim() ? 200 : 0);
    return () => window.clearTimeout(timer);
  }, [onSearch, query]);

  function activate(result: QuickSwitchResult | undefined): void {
    if (!result) return;
    if (result.kind === "node") onNode(result.node);
    else onConversation(result.conversation);
  }

  return <div className="overlay-backdrop switcher-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="quick-switcher" role="dialog" aria-modal="true" aria-label="快速切换">
      <div className="switcher-search">
        <SearchIcon />
        <input
          autoFocus
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索节点或历史会话…"
          aria-label="搜索节点或历史会话"
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              if (results.length > 0) setActiveIndex((current) => Math.min(results.length - 1, current + 1));
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              setActiveIndex((current) => Math.max(0, current - 1));
            } else if (event.key === "Enter") {
              event.preventDefault();
              activate(results[activeIndex]);
            } else if (event.key === "Escape") onClose();
          }}
        />
        <kbd>ESC</kbd>
      </div>
      <div className="switcher-results">
        {!hasQuery && !loading && !error && <div className="switcher-state">输入节点名称或会话名称开始搜索</div>}
        {loading && results.length === 0 && <div className="switcher-state"><span className="loading-spinner" />正在搜索…</div>}
        {error && <div className="switcher-error">{error}</div>}
        {hasQuery && !loading && !error && results.length === 0 && <div className="switcher-state">没有找到匹配的节点或会话</div>}
        {results.map((result, index) => {
          if (result.kind === "node") return <button
            type="button"
            key={result.key}
            className={activeIndex === index ? "active" : ""}
            onMouseEnter={() => setActiveIndex(index)}
            onClick={() => activate(result)}
          >
            <span className="switcher-avatar">{nodeShortLabel(result.node.name)}</span>
            <span className="switcher-main"><strong>{result.node.name}</strong><small>节点 · <RuntimeIcon runtime={result.node.runtime} />{runtimeLabel(result.node)} · {result.node.workspaces.filter((workspace) => workspace.source !== "history" && !workspace.archivedAt).length} 个工作空间</small></span>
            <span className={`switcher-status ${result.node.status}`}>{result.node.status === "online" ? "在线" : "离线"}</span>
          </button>;
          const workspace = result.node?.workspaces.find((candidate) => candidate.id === result.conversation.workspaceId);
          return <button
            type="button"
            key={result.key}
            className={activeIndex === index ? "active" : ""}
            onMouseEnter={() => setActiveIndex(index)}
            onClick={() => activate(result)}
          >
            <span className="switcher-avatar conversation">聊</span>
            <span className="switcher-main"><strong>{result.conversation.title}</strong><small>{result.node ? <>{result.node.name} · <RuntimeIcon runtime={result.node.runtime} />{runtimeLabel(result.node)}</> : "未知节点"} · {workspace?.name ?? "工作空间"}</small></span>
            <time>{relativeTime(result.conversation.updatedAt)}</time>
          </button>;
        })}
      </div>
      <footer><span>↑↓ 选择</span><span>Enter 打开</span><span>Esc 关闭</span></footer>
    </section>
  </div>;
}

function replyPreviewLabel(preview: string, node: NodeRecord | undefined): string {
  return node ? `${runtimeLabel(node)}：${preview}` : preview;
}

/** Entries still running or waiting for the user; clearing keeps them. */
const busyTaskStatuses = new Set(["creating", "queued", "dispatching", "running", "recovering", "waiting_approval", "waiting_user"]);

function TaskCenterPage({ hidden, entries, nodes, unreadCount, policy, onBack, onOpen, onMarkAllRead, onRetry, onClear }: {
  hidden: boolean;
  entries: TaskCenterEntry[];
  nodes: NodeRecord[];
  unreadCount: number;
  policy: TaskCenterPolicy;
  onBack: () => void;
  onOpen: (entry: TaskCenterEntry) => void;
  onMarkAllRead: () => Promise<void>;
  onRetry: (entry: TaskCenterEntry, allowWorkspaceConcurrency: boolean) => Promise<void>;
  /** Hides entries (all when no IDs are given) and resolves with how many were cleared. */
  onClear: (conversationIds?: string[]) => Promise<number>;
}) {
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [notice, setNotice] = useState<string | null>(null);
  const [filter, setFilter] = useState<"all" | "active" | "attention" | "completed">("all");
  const [nodeId, setNodeId] = useState("all");
  const [query, setQuery] = useState("");
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [workspaceConflict, setWorkspaceConflict] = useState<{ entry: TaskCenterEntry; detail: string } | null>(null);
  const activeCount = entries.filter((entry) => activeTaskStatuses.has(entry.status)).length;
  const attentionCount = entries.filter((entry) => ["waiting_approval", "waiting_user"].includes(entry.status)).length;
  const keyword = query.trim().toLocaleLowerCase();
  const visible = entries.filter((entry) => (nodeId === "all" || entry.nodeId === nodeId)
    && (!keyword || `${entry.conversationTitle} ${entry.nodeName}`.toLocaleLowerCase().includes(keyword))
    && (filter === "all"
      || filter === "active" && activeTaskStatuses.has(entry.status)
      || filter === "attention" && (entry.unread || ["failed", "waiting_approval", "waiting_user"].includes(entry.status))
      || filter === "completed" && entry.status === "completed"));

  const clearable = (entry: TaskCenterEntry) => !busyTaskStatuses.has(entry.status);
  const visibleClearable = visible.filter(clearable);
  // Entries can leave the list while selected; only the ones still listed count.
  const selected = entries.filter((entry) => selectedIds.has(entry.conversationId) && clearable(entry));
  const allVisibleSelected = visibleClearable.length > 0 && visibleClearable.every((entry) => selectedIds.has(entry.conversationId));
  const clearableCount = entries.filter(clearable).length;

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 4000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  function stopSelecting(): void {
    setSelecting(false);
    setSelectedIds(new Set());
  }
  useBackLayer(!hidden && selecting, () => { if (busyAction !== null) return false; stopSelecting(); }, BackLayer.panel);

  function toggleSelected(entry: TaskCenterEntry): void {
    if (!clearable(entry)) return;
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(entry.conversationId)) next.delete(entry.conversationId);
      else next.add(entry.conversationId);
      return next;
    });
  }

  function toggleAllVisible(): void {
    setSelectedIds((current) => {
      const next = new Set(current);
      for (const entry of visibleClearable) {
        if (allVisibleSelected) next.delete(entry.conversationId);
        else next.add(entry.conversationId);
      }
      return next;
    });
  }

  async function clearEntries(conversationIds?: string[]): Promise<void> {
    const count = conversationIds?.length ?? clearableCount;
    const scope = conversationIds ? `选中的 ${count} 条任务记录` : "任务中心的全部记录";
    if (!window.confirm(`清除${scope}吗？\n\n只从任务中心移除，不会删除会话；未读记录会标为已读。会话有新的运行或通知时会重新出现。${conversationIds ? "" : "进行中和等待操作的任务会保留。"}`)) return;
    await runAction(conversationIds ? "clear-selected" : "clear-all", "清除任务记录", async () => {
      const cleared = await onClear(conversationIds);
      stopSelecting();
      setNotice(cleared > 0 ? `已清除 ${cleared} 条任务记录` : "没有可清除的任务记录");
    });
  }

  async function runAction(key: string, operation: string, action: () => Promise<void>): Promise<void> {
    setBusyAction(key);
    setError(null);
    try { await action(); }
    catch (reason) { setError(formatErrorMessage(reason, operation)); }
    finally { setBusyAction(null); }
  }

  async function requestRetry(entry: TaskCenterEntry, allowWorkspaceConcurrency = false): Promise<void> {
    const key = `retry:${entry.id}`;
    setBusyAction(key);
    setError(null);
    try {
      await onRetry(entry, allowWorkspaceConcurrency);
      setWorkspaceConflict(null);
    } catch (reason) {
      if (!allowWorkspaceConcurrency && isWorkspaceConcurrencyConflict(reason)) {
        setWorkspaceConflict({ entry, detail: reason.message });
      } else {
        setError(formatErrorMessage(reason, "重新执行任务"));
      }
    } finally {
      setBusyAction(null);
    }
  }

  return <main className="task-center-page" aria-label="全局任务中心" hidden={hidden}>
    <header className="task-center-page-header">
      <button type="button" onClick={onBack} aria-label="返回工作台">‹</button>
      <div><span>跨节点会话概览</span><h1>消息中心</h1><p>每个会话展示一条最新状态，查看运行进度、未读结果和待回看会话。</p></div>
      <div className="task-center-header-meta">{unreadCount > 0 ? `${unreadCount} 个未读会话` : "全部已读"}</div>
    </header>
    <div className="task-center-page-body">
      <section className="task-center-summary" aria-label="任务概览">
        <div><span>进行中</span><strong>{activeCount}</strong></div>
        <div><span>等待操作</span><strong>{attentionCount}</strong></div>
        <div><span>未读会话</span><strong>{unreadCount}</strong></div>
      </section>
      <section className="task-center-content">
        <div className="task-center-tools">
          <label className="task-search"><SearchIcon /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="按会话名称或节点名称搜索" aria-label="搜索全局任务" /></label>
          <select value={nodeId} onChange={(event) => setNodeId(event.target.value)} aria-label="按节点筛选">
            <option value="all">全部节点</option>
            {nodes.map((node) => <option key={node.id} value={node.id}>{node.name} · {runtimeLabel(node)}</option>)}
          </select>
          <button type="button" disabled={unreadCount === 0 || busyAction !== null} onClick={() => void runAction("read-all", "标记全部通知为已读", onMarkAllRead)}>{busyAction === "read-all" ? "处理中…" : "全部标为已读"}</button>
        </div>
        {selecting ? <div className="task-center-filters task-center-bulk" role="group" aria-label="批量清除">
          <label className="task-center-check-all">
            <input type="checkbox" checked={allVisibleSelected} disabled={visibleClearable.length === 0 || busyAction !== null} onChange={toggleAllVisible} />
            <span>全选当前列表</span>
          </label>
          <span className="task-center-selected-count">已选 {selected.length} 项</span>
          <div className="task-center-bulk-actions">
            <button type="button" className="danger" disabled={selected.length === 0 || busyAction !== null} onClick={() => void clearEntries(selected.map((entry) => entry.conversationId))}>{busyAction === "clear-selected" ? "清除中…" : "删除所选"}</button>
            <button type="button" disabled={busyAction !== null} onClick={stopSelecting}>取消</button>
          </div>
        </div> : <div className="task-center-filters" role="group" aria-label="按状态筛选">
          {([['all', '全部'], ['active', '进行中'], ['attention', '需要关注'], ['completed', '已完成']] as const).map(([value, label]) => <button type="button" key={value} className={filter === value ? "active" : ""} onClick={() => setFilter(value)}>{label}</button>)}
          <div className="task-center-bulk-actions">
            <button type="button" disabled={clearableCount === 0 || busyAction !== null} title="勾选要从任务中心移除的记录" onClick={() => { setNotice(null); setSelecting(true); }}>选择</button>
            <button type="button" className="danger" disabled={clearableCount === 0 || busyAction !== null} title="从任务中心移除全部记录，不删除会话" onClick={() => void clearEntries()}>{busyAction === "clear-all" ? "清除中…" : "全部清除"}</button>
          </div>
        </div>}
        {error && <div className="task-center-error">{error}</div>}
        {notice && <div className="task-center-notice" role="status">{notice}</div>}
        <div className={`task-center-list ${selecting ? "selecting" : ""}`}>
        {visible.map((entry) => <div key={entry.id} className={`task-center-item ${entry.unread ? "unread" : ""} ${selecting && selectedIds.has(entry.conversationId) && clearable(entry) ? "selected" : ""}`}>
          {selecting && <input
            type="checkbox"
            className="task-center-check"
            aria-label={`选择 ${entry.conversationTitle}`}
            title={clearable(entry) ? undefined : "进行中或等待操作的任务不能清除"}
            checked={clearable(entry) && selectedIds.has(entry.conversationId)}
            disabled={!clearable(entry) || busyAction !== null}
            onChange={() => toggleSelected(entry)}
          />}
          <button type="button" className="task-center-open" aria-disabled={selecting && !clearable(entry) ? true : undefined} onClick={() => selecting ? toggleSelected(entry) : onOpen(entry)}>
            <i className={`task-state-dot task-state-${entry.status}`} />
            <span className="task-center-main">
              <strong>{entry.conversationTitle}</strong>
              <span className="task-reply-preview">{entry.compactionId
                ? entry.progressLabel ?? compactionStatusText[entry.status]
                : entry.replyPreview ? replyPreviewLabel(entry.replyPreview, nodes.find((candidate) => candidate.id === entry.nodeId)) : entry.progressLabel ?? statusText[entry.status] ?? entry.status}</span>
              <small>{entry.nodeName} · {entry.manualUnread ? "待回看 · " : ""}{entry.compactionId ? "上下文压缩" : entry.progressLabel ?? statusText[entry.status] ?? entry.status}</small>
            </span>
            <span className="task-center-side"><StatusBadge status={entry.status} /><time title={`${entry.runId ? "任务时间" : "会话活动时间"}：${new Date(entry.occurredAt).toLocaleString()}`}>{entry.manualUnread ? "标记于 " : ""}{relativeTime(entry.manualUnreadAt ?? entry.occurredAt)}</time></span>
          </button>
          {!selecting && entry.runId && ["failed", "interrupted"].includes(entry.status) && <div className="task-center-actions">
            {entry.runId && ["failed", "interrupted"].includes(entry.status) && <button
              type="button"
              className="task-retry"
              disabled={busyAction !== null}
              onClick={() => void requestRetry(entry)}
            >{busyAction === `retry:${entry.id}` ? "正在重试…" : "重新执行"}</button>}
          </div>}
        </div>)}
        {visible.length === 0 && <div className="empty"><strong>这里暂时没有任务</strong><span>运行中的任务和需要你关注的结果会显示在这里。</span></div>}
        </div>
        <footer className="task-center-policy">
          每个会话展示一条，未读优先，最多 {policy.limit} 个会话；摘要最多 {policy.replyPreviewCharacters} 个字符。已读提醒保留 {policy.readRetentionDays} 天，自动未读保留 {policy.unreadRetentionDays} 天；手动标记保留至已读。清除只移除任务记录，会话有新的运行或通知时重新出现。会话历史保留。
        </footer>
      </section>
    </div>
    {workspaceConflict && <WorkspaceConcurrencyDialog
      detail={workspaceConflict.detail}
      busy={busyAction === `retry:${workspaceConflict.entry.id}`}
      onCancel={() => setWorkspaceConflict(null)}
      onConfirm={() => void requestRetry(workspaceConflict.entry, true)}
    />}
  </main>;
}

interface PendingUpload {
  localId: string;
  file: File;
  attachment: AttachmentRecord | null;
  progress: number;
  status: "uploading" | "ready" | "failed";
  error: string | null;
  previewUrl: string | null;
}

function openedFileTypeLabel(file: ConversationOpenedFile): string {
  const extension = file.name.match(/\.([^.]+)$/u)?.[1]?.toUpperCase();
  if (extension && extension.length <= 6) return extension;
  const mediaType = file.mediaType.split(";", 1)[0]?.toLowerCase() ?? "";
  if (mediaType.startsWith("image/")) return "IMG";
  if (mediaType === "application/pdf") return "PDF";
  return "FILE";
}

function ConversationFileHistoryPanel({
  files,
  fileContext,
  loading,
  error,
  deletingId,
  onClose,
  onAdd,
  onDelete,
}: {
  files: ConversationOpenedFile[];
  fileContext: WorkspaceFileContext;
  loading: boolean;
  error: string | null;
  deletingId: string | null;
  onClose: () => void;
  onAdd: (path: string) => Promise<void>;
  onDelete: (file: ConversationOpenedFile) => void;
}) {
  const [addOpen, setAddOpen] = useState(false);
  const [path, setPath] = useState("");
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  async function submitFilePath(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const requestedPath = path.trim();
    if (!requestedPath) {
      setAddError("请输入 Agent 上的文件路径");
      return;
    }
    if (!isLocalWorkspaceHref(requestedPath)) {
      setAddError("请输入 Agent 本地文件路径，而不是网页地址");
      return;
    }
    setAdding(true);
    setAddError(null);
    try {
      await onAdd(requestedPath);
      setPath("");
      setAddOpen(false);
    } catch (reason) {
      setAddError(formatErrorMessage(reason, "添加 Agent 文件"));
    } finally {
      setAdding(false);
    }
  }

  return <aside className="conversation-files-panel" aria-label="本会话文件">
    <header>
      <div><span>本会话文件</span><strong>{files.length} 个历史文件</strong></div>
      <div className="conversation-files-header-actions">
        <button
          className={addOpen ? "conversation-files-add-toggle active" : "conversation-files-add-toggle"}
          type="button"
          aria-expanded={addOpen}
          onClick={() => {
            setAddOpen((current) => !current);
            setAddError(null);
          }}
        ><span aria-hidden="true">＋</span>添加</button>
        <button className="conversation-files-close" type="button" onClick={onClose} aria-label="折叠文件侧边栏">×</button>
      </div>
    </header>
    {addOpen && <form className="conversation-files-add-form" onSubmit={(event) => void submitFilePath(event)}>
      <label htmlFor="conversation-file-path">Agent 文件路径</label>
      <div>
        <input
          id="conversation-file-path"
          value={path}
          maxLength={4096}
          autoComplete="off"
          autoFocus
          spellCheck={false}
          disabled={adding}
          placeholder="/home/ubuntu/documents/a.txt"
          onChange={(event) => {
            setPath(event.target.value);
            setAddError(null);
          }}
        />
        <button type="submit" disabled={adding || !path.trim()}>{adding && <i aria-hidden="true" />}{adding ? "验证中" : "添加"}</button>
      </div>
      {addError
        ? <><p role="alert">{addError}</p>{path.trim() && isLocalWorkspaceHref(path) && <WorkspaceFilePath path={resolveWorkspaceFilePath(path, fileContext.baseDirectory)} />}</>
        : <small>支持绝对路径；相对路径从当前会话工作空间解析</small>}
    </form>}
    {error && <div className="conversation-files-error" role="alert">{error}</div>}
    <div className="conversation-files-list">
      {loading && files.length === 0 && <div className="conversation-files-state"><span className="loading-spinner" />正在读取文件历史…</div>}
      {!loading && files.length === 0 && <div className="conversation-files-empty"><FilesIcon /><strong>还没有添加文件</strong><span>从对话中打开文件，或通过上方路径手动添加。</span></div>}
      {files.map((file) => <div className="conversation-file-row" key={file.id}>
        <WorkspaceFileLink className="conversation-file-open" path={file.path} fileContext={fileContext} title={file.path}>
          <span className="conversation-file-kind">{openedFileTypeLabel(file)}</span>
          <span className="conversation-file-copy">
            <strong>{file.name}</strong>
            <code>{file.path}</code>
            <small><time dateTime={file.lastOpenedAt} title={new Date(file.lastOpenedAt).toLocaleString()}>{relativeTime(file.lastOpenedAt)}</time> · {formatFileSize(file.size)}</small>
          </span>
        </WorkspaceFileLink>
        <button
          className="conversation-file-delete"
          type="button"
          disabled={deletingId !== null}
          onClick={() => onDelete(file)}
          aria-label={`删除 ${file.name} 的查看记录`}
          title="只删除查看记录，不删除实际文件"
        ><TrashIcon /></button>
      </div>)}
    </div>
    <footer>仅保存文件路径与查看时间；点击后从 Agent 重新读取最新内容。</footer>
  </aside>;
}

interface ConversationTerminalSelection { sessionId: string | null; key: string }
type DialogueScrollDirection = Exclude<UserDialogueDirection, "top">;
interface DialogueArrowHold { pointerId: number; timer: number; frame: number; scrolling: boolean }

function ChatPanel({
  detail,
  node,
  pendingApprovals,
  onRefresh,
  onCompactionAccepted,
  onLoadEarlier,
  onReturnLatest,
  onNavigateUserDialogue,
  sourceMessageId,
  onSourceMessageLocated,
  viewingHistoricalMessages,
  onBack,
  onNew,
  onOpenNodes,
  onWorkspaceChange,
  draftRequestId,
  isDraft,
  composerFocusRequested,
  composerFocusAllowed,
  onConversationStarted,
  terminalSelection,
  onToggleTerminal,
  onTerminalSession,
  settings,
}: {
  detail: ConversationDetail | null;
  node: NodeRecord | null;
  pendingApprovals: Approval[];
  onRefresh: () => void;
  onCompactionAccepted: (conversationId: string, compaction: ConversationCompaction) => void;
  onLoadEarlier: () => Promise<void>;
  onReturnLatest: () => Promise<void>;
  onNavigateUserDialogue: (direction: UserDialogueDirection, anchorMessage: string | undefined, signal: AbortSignal) =>
    Promise<{ messageId: string | null } | null>;
  sourceMessageId: string | null;
  onSourceMessageLocated: () => void;
  viewingHistoricalMessages: boolean;
  onBack: () => void;
  onNew: () => void;
  /** Opens the node drawer on phones. */
  onOpenNodes: () => void;
  /** Reports which workspace the composer uses for a new conversation. */
  onWorkspaceChange: (workspace: { nodeId: string; workspaceId: string } | null) => void;
  draftRequestId: string;
  isDraft: boolean;
  composerFocusRequested: RefObject<boolean>;
  composerFocusAllowed: boolean;
  onConversationStarted: (conversation: Conversation, run: Run, draftRequestId: string) => void;
  terminalSelection: ConversationTerminalSelection | null;
  onToggleTerminal: () => void;
  onTerminalSession: (key: string, sessionId: string) => void;
  settings: GlobalSettings;
}) {
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dismissedErrorIds, setDismissedErrorIds] = useState<Set<string>>(() => new Set());
  const [dismissingErrorId, setDismissingErrorId] = useState<string | null>(null);
  const [workspaceId, setWorkspaceId] = useState("");
  const [model, setModel] = useState("");
  const [effort, setEffort] = useState<ReasoningEffort | "">("");
  const [fastMode, setFastMode] = useState(false);
  const [messageRequestId, setMessageRequestId] = useState(newDraftRequestId);
  const [uploads, setUploads] = useState<PendingUpload[]>([]);
  const [attachmentPreview, setAttachmentPreview] = useState<AttachmentRecord | null>(null);
  const [knowledgeDraft, setKnowledgeDraft] = useState<KnowledgeDraft | null>(null);
  const [knowledgeSaved, setKnowledgeSaved] = useState(false);
  useEffect(() => {
    if (!knowledgeSaved) return;
    const timer = window.setTimeout(() => setKnowledgeSaved(false), 2600);
    return () => window.clearTimeout(timer);
  }, [knowledgeSaved]);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [returningLatest, setReturningLatest] = useState(false);
  const [loadEarlierError, setLoadEarlierError] = useState<string | null>(null);
  const [dialogueJump, setDialogueJump] = useState<{ messageId: string | null } | null>(null);
  const [highlightedDialogue, setHighlightedDialogue] = useState<string | null>(null);
  const [dialogueNotice, setDialogueNotice] = useState<{ text: string; offerTop?: boolean } | null>(null);
  const [navigatingDialogue, setNavigatingDialogue] = useState(false);
  const [showCompactConfirm, setShowCompactConfirm] = useState(false);
  const [showWorkspaceConcurrencyConfirm, setShowWorkspaceConcurrencyConfirm] = useState(false);
  const [compactSubmitting, setCompactSubmitting] = useState(false);
  const [compactionRequestId, setCompactionRequestId] = useState(newDraftRequestId);
  const [openedFiles, setOpenedFiles] = useState<ConversationOpenedFile[]>([]);
  const [fileHistoryOpen, setFileHistoryOpen] = useState(false);
  const [sideChatOpen, setSideChatOpen] = useState(false);
  const [fileHistoryLoading, setFileHistoryLoading] = useState(false);
  const [fileHistoryError, setFileHistoryError] = useState<string | null>(null);
  const [deletingFileId, setDeletingFileId] = useState<string | null>(null);
  const timelineElement = useRef<HTMLDivElement>(null);
  const timelineList = useRef<HTMLDivElement>(null);
  const dialogueAnchor = useRef<string | null>(null);
  const dialogueRequest = useRef<AbortController | null>(null);
  const dialogueArrowHold = useRef<DialogueArrowHold | null>(null);
  const promptElement = useRef<HTMLTextAreaElement>(null);
  const commaFocusedComposer = useRef(false);
  const promptComposing = useRef(false);
  const fileInputElement = useRef<HTMLInputElement>(null);
  const followStreamingOutput = useRef(true);
  const timelinePositioned = useRef(false);
  const programmaticTimelineScroll = useRef(false);
  const uploadsRef = useRef<PendingUpload[]>([]);
  const fileHistoryRequestRef = useRef(0);
  const fileHistoryDeleteRequestRef = useRef(0);
  const fileHistoryAddRequestRef = useRef(0);
  const fileHistoryConversationRef = useRef<string | null>(detail?.conversation.id ?? null);
  fileHistoryConversationRef.current = detail?.conversation.id ?? null;
  const timeline = useMemo(() => buildTimeline(detail), [detail]);
  const attachmentRecords = detail?.attachments;
  const attachments = useMemo(() => new Map(attachmentRecords?.map((attachment) => [attachment.id, attachment])), [attachmentRecords]);
  const [attachmentClock, setAttachmentClock] = useState(Date.now);
  const attachmentTime = Date.now();
  useEffect(() => {
    const time = Date.now();
    let nextExpiry = Infinity;
    for (const attachment of attachments.values()) {
      const expires = Date.parse(attachment.expiresAt);
      if (expires > time) nextExpiry = Math.min(nextExpiry, expires);
    }
    if (!Number.isFinite(nextExpiry)) return;
    const timer = window.setTimeout(() => setAttachmentClock(Date.now()), nextExpiry - time);
    return () => window.clearTimeout(timer);
  }, [attachments, attachmentClock]);
  const activeRun = detail?.runs.findLast((run) => ["queued", "dispatching", "running", "waiting_approval", "recovering"].includes(run.status));
  const compaction = detail?.conversation.compaction ?? null;
  const compactionActive = compactSubmitting || Boolean(compaction && activeCompactionStatuses.has(compaction.status));
  const latestContextError = detail?.runs.findLast((run) => run.errorCode === "context_window_exceeded");
  const contextUsage = detail?.conversation.tokenUsage ?? null;
  const contextNearlyFull = Boolean(contextUsage?.modelContextWindow
    && contextLevel(contextUsage.contextTokens, contextUsage.modelContextWindow).level === "critical");
  const compactRecommended = Boolean(latestContextError
    && (compaction?.status !== "completed"
      || (latestContextError.finishedAt ?? latestContextError.createdAt) > (compaction.finishedAt ?? compaction.requestedAt)));
  const currentApprovals = detail ? pendingApprovals.filter((approval) => approval.conversationId === detail.conversation.id) : [];
  const modelCatalog = node?.models ?? [];
  const selectedModel = modelCatalog.find((candidate) => candidate.id === model)
    ?? modelCatalog.find((candidate) => candidate.isDefault);
  const effortOptions = selectedModel?.supportedReasoningEfforts ?? [];
  const fastSupported = supportsFastMode(node, model);
  const fastModeStorageKey = `controller-center:fast-mode:${node?.id ?? "none"}:${detail?.conversation.id ?? "new"}`;
  const conversationId = detail?.conversation.id ?? null;
  useBackLayer(fileHistoryOpen && conversationId !== null, () => setFileHistoryOpen(false), BackLayer.panel);
  useBackLayer(showCompactConfirm, () => { if (compactSubmitting) return false; setShowCompactConfirm(false); }, BackLayer.dialog);
  const taskErrors = [
    ...(detail?.runs ?? []),
    ...(compaction?.status === "failed" ? [{
      ...compaction,
      error: compaction.error ? `压缩失败：${compaction.error}` : null,
      compactionConversationId: conversationId ?? undefined,
    }] : []),
  ].filter((task) => task.error && !task.errorDismissedAt && !dismissedErrorIds.has(task.id));
  const composerStorageKey = `controller-center:composer:${node?.id ?? "none"}:${detail?.conversation.id ?? "new"}`;
  const draftWorkspaceStorageKey = `controller-center:draft-workspace:${node?.id ?? "none"}`;
  const timelineVirtualizer = useVirtualizer({
    count: timeline.length,
    getScrollElement: () => timelineElement.current,
    estimateSize: (index) => timeline[index]?.kind === "user" ? 66 : 84,
    getItemKey: (index) => timeline[index]?.id ?? index,
    overscan: 6,
    scrollPaddingStart: Math.min(144, Math.round((timelineElement.current?.clientHeight ?? 0) / 4)),
    useFlushSync: false,
  });

  const refreshOpenedFiles = useCallback(async () => {
    const requestedConversationId = conversationId;
    if (requestedConversationId !== fileHistoryConversationRef.current) return;
    const revision = ++fileHistoryRequestRef.current;
    if (!requestedConversationId || isDraft) {
      setOpenedFiles([]);
      setFileHistoryLoading(false);
      setFileHistoryError(null);
      return;
    }
    setFileHistoryLoading(true);
    try {
      const result = await listConversationOpenedFiles(requestedConversationId);
      if (revision !== fileHistoryRequestRef.current || requestedConversationId !== fileHistoryConversationRef.current) return;
      setOpenedFiles(result);
      setFileHistoryError(null);
    } catch (reason) {
      if (revision === fileHistoryRequestRef.current && requestedConversationId === fileHistoryConversationRef.current) {
        setFileHistoryError(formatErrorMessage(reason, "读取文件历史"));
      }
    } finally {
      if (revision === fileHistoryRequestRef.current && requestedConversationId === fileHistoryConversationRef.current) {
        setFileHistoryLoading(false);
      }
    }
  }, [conversationId, isDraft]);

  useEffect(() => {
    fileHistoryDeleteRequestRef.current += 1;
    fileHistoryAddRequestRef.current += 1;
    setOpenedFiles([]);
    setFileHistoryOpen(false);
    setFileHistoryError(null);
    setDeletingFileId(null);
    void refreshOpenedFiles();
  }, [refreshOpenedFiles]);

  useEffect(() => {
    const refreshFromEvent = (event: Event) => {
      const affectedConversationId = (event as CustomEvent<{ conversationId?: string }>).detail?.conversationId;
      if (!affectedConversationId || affectedConversationId === conversationId) void refreshOpenedFiles();
    };
    window.addEventListener("controller-center:workspace-file-history", refreshFromEvent);
    return () => window.removeEventListener("controller-center:workspace-file-history", refreshFromEvent);
  }, [conversationId, refreshOpenedFiles]);

  useEffect(() => {
    if (!fileHistoryOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setFileHistoryOpen(false);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [fileHistoryOpen]);

  const defaults = runtimeDefaults(settings, node?.runtime);
  useEffect(() => {
    const preferredModel = defaults.model && node?.models.some((candidate) => candidate.id === defaults.model)
      ? defaults.model
      : null;
    const initialModel = detail?.conversation.model
      ?? preferredModel
      ?? node?.models.find((candidate) => candidate.isDefault)?.id
      ?? "";
    const descriptor = node?.models.find((candidate) => candidate.id === initialModel);
    const preferredEffort = detail?.conversation.effort ?? defaults.effort;
    const resolvedEffort = preferredEffort && (!descriptor || descriptor.supportedReasoningEfforts.length === 0 || descriptor.supportedReasoningEfforts.some((option) => option.reasoningEffort === preferredEffort))
      ? preferredEffort
      : descriptor?.defaultReasoningEffort ?? "";
    const activeWorkspaces = node?.workspaces.filter((workspace) => !workspace.archivedAt && workspace.source !== "history") ?? [];
    const storedWorkspaceId = isDraft ? storedValue(draftWorkspaceStorageKey) : null;
    const initialWorkspace = detail?.conversation.workspaceId
      ?? activeWorkspaces.find((workspace) => workspace.id === storedWorkspaceId)?.id
      ?? activeWorkspaces.find((workspace) => workspace.isDefault)?.id
      ?? activeWorkspaces[0]?.id
      ?? "";
    setWorkspaceId(initialWorkspace);
    setModel(initialModel);
    setEffort(resolvedEffort);
    const storedFastMode = storedValue(fastModeStorageKey);
    setFastMode(storedFastMode === null ? detail?.conversation.fastMode ?? false : storedFastMode === "true");
    setMessageRequestId(newDraftRequestId());
    setUploads((current) => {
      for (const upload of current) if (upload.previewUrl) URL.revokeObjectURL(upload.previewUrl);
      return [];
    });
    setError(null);
    setShowCompactConfirm(false);
    setShowWorkspaceConcurrencyConfirm(false);
    setCompactSubmitting(false);
  }, [node?.id, detail?.conversation.id, defaults.model, defaults.effort]);

  useEffect(() => {
    if (!showCompactConfirm) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !compactSubmitting) setShowCompactConfirm(false);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [showCompactConfirm, compactSubmitting]);

  useEffect(() => {
    if (!node || !isDraft && !detail) return;
    setPrompt(storedValue(composerStorageKey) ?? "");
  }, [composerStorageKey, isDraft]);

  useEffect(() => {
    if (isDraft) storeValue(draftWorkspaceStorageKey, workspaceId || null);
  }, [draftWorkspaceStorageKey, isDraft, workspaceId]);

  const draftWorkspaceId = isDraft ? workspaceId : null;
  const workspaceNodeId = node?.id;
  useEffect(() => {
    onWorkspaceChange(workspaceNodeId && draftWorkspaceId ? { nodeId: workspaceNodeId, workspaceId: draftWorkspaceId } : null);
  }, [onWorkspaceChange, workspaceNodeId, draftWorkspaceId]);

  useEffect(() => {
    if (!isDraft) return;
    const candidates = node?.workspaces.filter((workspace) => !workspace.archivedAt && workspace.source !== "history") ?? [];
    setWorkspaceId((current) => candidates.some((workspace) => workspace.id === current)
      ? current
      : candidates.find((workspace) => workspace.isDefault)?.id ?? candidates[0]?.id ?? "");
  }, [isDraft, node?.id, node?.workspaces]);

  useEffect(() => {
    uploadsRef.current = uploads;
  }, [uploads]);

  useEffect(() => () => {
    for (const upload of uploadsRef.current) if (upload.previewUrl) URL.revokeObjectURL(upload.previewUrl);
  }, []);

  useEffect(() => {
    if (!dialogueNotice) return;
    const timer = window.setTimeout(() => setDialogueNotice(null), 6_000);
    return () => window.clearTimeout(timer);
  }, [dialogueNotice]);

  useEffect(() => {
    if (!highlightedDialogue) return;
    const timer = window.setTimeout(() => setHighlightedDialogue(null), 1_500);
    return () => window.clearTimeout(timer);
  }, [highlightedDialogue]);

  useLayoutEffect(() => {
    const element = timelineElement.current;
    const jump = dialogueJump ?? (sourceMessageId ? { messageId: sourceMessageId } : null);
    if (!jump || !element) return;
    if (jump.messageId) {
      const index = timeline.findIndex((entry) => entry.id === jump.messageId);
      if (index < 0) return;
      timelineVirtualizer.scrollToIndex(index, { align: "start" });
    } else {
      element.scrollTop = 0;
    }
    if (!dialogueJump && sourceMessageId) {
      dialogueAnchor.current = sourceMessageId;
      onSourceMessageLocated();
    }
    setHighlightedDialogue(jump.messageId);
    setShowScrollToBottom(isTimelineAwayFromBottom(element));
    setDialogueJump(null);
  }, [dialogueJump, onSourceMessageLocated, sourceMessageId, timeline, timelineVirtualizer]);

  useEffect(() => {
    followStreamingOutput.current = true;
    timelinePositioned.current = false;
    programmaticTimelineScroll.current = false;
    setShowScrollToBottom(false);
  }, [detail?.conversation.id]);

  useEffect(() => {
    if (viewingHistoricalMessages) return;
    const initialPosition = !timelinePositioned.current;
    if (!initialPosition && !followStreamingOutput.current) return;
    programmaticTimelineScroll.current = true;
    const positionAtEnd = () => {
      if (!followStreamingOutput.current) return;
      const element = timelineElement.current;
      if (element) element.scrollTop = element.scrollHeight;
      setShowScrollToBottom(false);
    };
    let secondFrame = 0;
    let settleTimer = 0;
    const firstFrame = window.requestAnimationFrame(() => {
      positionAtEnd();
      secondFrame = window.requestAnimationFrame(() => {
        positionAtEnd();
        if (initialPosition) {
          settleTimer = window.setTimeout(() => {
            positionAtEnd();
            timelinePositioned.current = true;
            programmaticTimelineScroll.current = false;
          }, 80);
        } else {
          programmaticTimelineScroll.current = false;
        }
      });
    });
    return () => {
      window.cancelAnimationFrame(firstFrame);
      if (secondFrame) window.cancelAnimationFrame(secondFrame);
      if (settleTimer) window.clearTimeout(settleTimer);
      programmaticTimelineScroll.current = false;
    };
  }, [timeline, activeRun?.status, currentApprovals.length, viewingHistoricalMessages, error]);

  useLayoutEffect(() => {
    const input = promptElement.current;
    if (!input) return;
    const timeline = timelineElement.current;
    const keepTimelineAtBottom = Boolean(timeline
      && !viewingHistoricalMessages
      && dialogueAnchor.current === null
      && !isTimelineAwayFromBottom(timeline));

    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight, 180)}px`;
    if (!timeline || !keepTimelineAtBottom) return;

    timeline.scrollTop = timeline.scrollHeight;
    followStreamingOutput.current = true;
    setShowScrollToBottom(false);
  }, [prompt, viewingHistoricalMessages]);

  function scrollToTimelineBottom(): void {
    const element = timelineElement.current;
    if (!element) return;
    dialogueAnchor.current = null;
    setDialogueNotice(null);
    followStreamingOutput.current = true;
    setShowScrollToBottom(false);
    element.scrollTo({ top: element.scrollHeight, behavior: "auto" });
  }

  const scrollDialogueTimeline = useCallback((direction: DialogueScrollDirection, viewportFraction = 0.75): void => {
    const element = timelineElement.current;
    if (!element) return;
    dialogueAnchor.current = null;
    timelinePositioned.current = true;
    setDialogueNotice(null);
    setHighlightedDialogue(null);
    const distance = element.clientHeight * viewportFraction;
    element.scrollBy({ top: direction === "previous" ? -distance : distance, behavior: "auto" });
    const awayFromBottom = isTimelineAwayFromBottom(element);
    followStreamingOutput.current = !awayFromBottom;
    setShowScrollToBottom(awayFromBottom);
  }, []);

  const releaseDialogueArrow = useCallback((pointerId?: number): void => {
    const hold = dialogueArrowHold.current;
    if (!hold || pointerId !== undefined && hold.pointerId !== pointerId) return;
    window.clearTimeout(hold.timer);
    window.cancelAnimationFrame(hold.frame);
    dialogueArrowHold.current = null;
  }, []);

  useEffect(() => () => {
    dialogueRequest.current?.abort();
    releaseDialogueArrow();
  }, [releaseDialogueArrow]);

  useEffect(() => {
    if (!composerFocusAllowed) return;
    const handleChatShortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const comma = event.code === "Comma";
      const pageKey = event.key === "PageUp" || event.key === "PageDown";
      if (!comma && !pageKey || document.querySelector("dialog[open], [aria-modal='true']")) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const pageFocused = target === document.body || target === document.documentElement;
      if (comma) {
        const input = promptElement.current;
        if (!input || input.disabled || !pageFocused && target !== timelineElement.current) return;
        event.preventDefault();
        if (!event.repeat) {
          commaFocusedComposer.current = true;
          input.focus({ preventScroll: true });
        }
        return;
      }
      if (!conversationId || !pageFocused && !target.closest(".chat-pane")) return;
      if (target.closest(".terminal-page, .side-chat-area, .conversation-files-panel, input, select, [contenteditable]")
        || target instanceof HTMLTextAreaElement && target !== promptElement.current) return;
      event.preventDefault();
      scrollDialogueTimeline(event.key === "PageUp" ? "previous" : "next");
    };
    const releaseOnBlur = () => releaseDialogueArrow();
    window.addEventListener("keydown", handleChatShortcut);
    window.addEventListener("blur", releaseOnBlur);
    return () => {
      window.removeEventListener("keydown", handleChatShortcut);
      window.removeEventListener("blur", releaseOnBlur);
      releaseOnBlur();
    };
  }, [composerFocusAllowed, conversationId, scrollDialogueTimeline, releaseDialogueArrow]);

  function pressDialogueArrow(event: React.PointerEvent<HTMLButtonElement>, direction: DialogueScrollDirection): void {
    if (!event.isPrimary || event.button !== 0 || dialogueArrowHold.current) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const hold: DialogueArrowHold = { pointerId: event.pointerId, timer: 0, frame: 0, scrolling: false };
    dialogueArrowHold.current = hold;
    hold.timer = window.setTimeout(() => {
      hold.scrolling = true;
      let lastFrame = window.performance.now();
      const step = (time: number) => {
        scrollDialogueTimeline(direction, Math.max(0, Math.min(32, time - lastFrame)) * 0.0015);
        lastFrame = time;
        hold.frame = window.requestAnimationFrame(step);
      };
      hold.frame = window.requestAnimationFrame(step);
    }, dialogueHoldDelayMs);
  }

  function finishDialogueArrowPress(event: React.PointerEvent<HTMLButtonElement>, direction: DialogueScrollDirection): void {
    const hold = dialogueArrowHold.current;
    if (!hold || hold.pointerId !== event.pointerId) return;
    releaseDialogueArrow(event.pointerId);
    if (hold.scrolling) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    if (event.clientX >= bounds.left && event.clientX <= bounds.right && event.clientY >= bounds.top && event.clientY <= bounds.bottom) {
      // Touch input can suppress the compatibility click after dragging a floating window.
      void navigateDialogue(direction);
    }
  }

  function handleTimelineKeyDown(event: React.KeyboardEvent<HTMLDivElement>): void {
    if (event.target !== event.currentTarget || !composerFocusAllowed || event.defaultPrevented || event.nativeEvent.isComposing
      || event.nativeEvent.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      scrollDialogueTimeline(event.key === "ArrowUp" ? "previous" : "next", 0.15);
    } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      if (!event.repeat) void navigateDialogue(event.key === "ArrowLeft" ? "previous" : "next");
    } else if (["Home", "End", " "].includes(event.key)) {
      dialogueAnchor.current = null;
    }
  }

  function jumpToDialogue(messageId: string | null): void {
    dialogueAnchor.current = messageId;
    followStreamingOutput.current = false;
    timelinePositioned.current = true;
    setDialogueJump({ messageId });
  }

  function showDialogueBoundary(direction: DialogueScrollDirection): void {
    setDialogueNotice(direction === "previous"
      ? { text: "没有更早的用户对话", offerTop: true }
      : { text: "没有更新的用户对话" });
  }

  async function navigateDialogue(direction: UserDialogueDirection): Promise<void> {
    const element = timelineElement.current;
    const list = timelineList.current;
    if (!element || !list || dialogueRequest.current || loadingEarlier || returningLatest) return;
    setDialogueNotice(null);
    let anchorMessage: string | undefined;
    if (direction === "top") {
      if (!detail?.messagePage.hasMore) {
        jumpToDialogue(null);
        return;
      }
    } else {
      let anchorIndex = dialogueAnchor.current ? timeline.findIndex((entry) => entry.id === dialogueAnchor.current) : -1;
      if (anchorIndex < 0) {
        if (!viewingHistoricalMessages && followStreamingOutput.current) {
          anchorIndex = timeline.length;
        } else {
          const offset = Math.max(0, element.getBoundingClientRect().top - list.getBoundingClientRect().top);
          const row = timelineVirtualizer.getVirtualItemForOffset(offset);
          anchorIndex = row?.index ?? 0;
          if (direction === "previous" && row && offset - row.start > 12) anchorIndex += 1;
        }
      }
      const target = direction === "previous"
        ? timeline.findLast((entry, index) => entry.kind === "user" && index < anchorIndex)
        : timeline.find((entry, index) => entry.kind === "user" && index > anchorIndex);
      if (target) {
        jumpToDialogue(target.id);
        return;
      }
      anchorMessage = timeline[Math.min(anchorIndex, timeline.length - 1)]?.id;
      if (!anchorMessage || !(direction === "previous" ? detail?.messagePage.hasMore : viewingHistoricalMessages)) {
        showDialogueBoundary(direction);
        return;
      }
    }

    const request = new AbortController();
    dialogueRequest.current = request;
    setNavigatingDialogue(true);
    try {
      const target = await onNavigateUserDialogue(direction, anchorMessage, request.signal);
      if (request.signal.aborted) return;
      if (target) jumpToDialogue(target.messageId);
      else if (direction !== "top") showDialogueBoundary(direction);
    } catch (reason) {
      if (!request.signal.aborted) setDialogueNotice({ text: formatErrorMessage(reason, "定位用户对话") });
    } finally {
      dialogueRequest.current = null;
      if (!request.signal.aborted) setNavigatingDialogue(false);
    }
  }

  async function addOpenedFile(path: string): Promise<void> {
    if (!conversationId) throw new Error("请先打开一个会话");
    const requestedConversationId = conversationId;
    const revision = ++fileHistoryAddRequestRef.current;
    await openWorkspaceFile(requestedConversationId, path);
    if (revision !== fileHistoryAddRequestRef.current || requestedConversationId !== fileHistoryConversationRef.current) return;
    await refreshOpenedFiles();
  }

  async function removeOpenedFile(file: ConversationOpenedFile): Promise<void> {
    if (!conversationId || deletingFileId) return;
    const requestedConversationId = conversationId;
    const revision = ++fileHistoryDeleteRequestRef.current;
    setDeletingFileId(file.id);
    setFileHistoryError(null);
    try {
      await deleteConversationOpenedFile(requestedConversationId, file.id);
      if (revision === fileHistoryDeleteRequestRef.current && requestedConversationId === fileHistoryConversationRef.current) {
        setOpenedFiles((current) => current.filter((candidate) => candidate.id !== file.id));
      }
    } catch (reason) {
      if (revision === fileHistoryDeleteRequestRef.current && requestedConversationId === fileHistoryConversationRef.current) {
        setFileHistoryError(formatErrorMessage(reason, "删除文件查看记录"));
      }
    } finally {
      if (revision === fileHistoryDeleteRequestRef.current && requestedConversationId === fileHistoryConversationRef.current) {
        setDeletingFileId(null);
      }
    }
  }

  async function loadEarlierMessages(): Promise<void> {
    dialogueAnchor.current = null;
    const element = timelineElement.current;
    const previousHeight = element?.scrollHeight ?? 0;
    const previousTop = element?.scrollTop ?? 0;
    setLoadingEarlier(true);
    setLoadEarlierError(null);
    try {
      await onLoadEarlier();
      programmaticTimelineScroll.current = true;
      window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
        const current = timelineElement.current;
        if (current) current.scrollTop = previousTop + Math.max(0, current.scrollHeight - previousHeight);
        programmaticTimelineScroll.current = false;
      }));
    } catch (reason) {
      setLoadEarlierError(formatErrorMessage(reason, "加载更早消息"));
    } finally {
      setLoadingEarlier(false);
    }
  }

  async function returnToLatestMessages(): Promise<void> {
    dialogueAnchor.current = null;
    setDialogueNotice(null);
    setReturningLatest(true);
    setLoadEarlierError(null);
    try {
      await onReturnLatest();
      followStreamingOutput.current = true;
      programmaticTimelineScroll.current = true;
      window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
        const current = timelineElement.current;
        if (current) current.scrollTop = current.scrollHeight;
        timelinePositioned.current = true;
        programmaticTimelineScroll.current = false;
        setShowScrollToBottom(false);
      }));
    } catch (reason) {
      setLoadEarlierError(formatErrorMessage(reason, "返回最新消息"));
    } finally {
      setReturningLatest(false);
    }
  }

  function updateUpload(localId: string, patch: Partial<PendingUpload>): void {
    setUploads((current) => current.map((upload) => upload.localId === localId ? { ...upload, ...patch } : upload));
  }

  async function performUpload(localId: string, file: File, existing: AttachmentRecord | null): Promise<void> {
    updateUpload(localId, { status: "uploading", error: null });
    try {
      const attachment = existing ?? await createAttachmentUpload({
        file,
        messageClientId: detail ? messageRequestId : draftRequestId,
        ...(detail ? { conversationId: detail.conversation.id } : {}),
      });
      updateUpload(localId, { attachment, progress: attachment.receivedSize });
      const ready = await uploadAttachmentContent(file, attachment, (progress) => updateUpload(localId, { progress }));
      updateUpload(localId, { attachment: ready, progress: ready.size, status: "ready", error: null });
    } catch (reason) {
      updateUpload(localId, { status: "failed", error: formatErrorMessage(reason, "上传附件") });
    }
  }

  function addFiles(files: File[]): void {
    if (busy || compactionActive) return;
    const available = Math.max(0, 10 - uploads.length);
    const accepted = files.slice(0, available);
    if (files.length > available) setError("单条消息最多添加 10 个附件");
    for (const file of accepted) {
      if (file.size <= 0 || file.size > 20 * 1024 * 1024) {
        setError(`${file.name || "附件"} 超过 20MB 或为空文件`);
        continue;
      }
      const localId = newDraftRequestId();
      const upload: PendingUpload = {
        localId,
        file,
        attachment: null,
        progress: 0,
        status: "uploading",
        error: null,
        previewUrl: file.type.startsWith("image/") ? URL.createObjectURL(file) : null,
      };
      setUploads((current) => [...current, upload]);
      void performUpload(localId, file, null);
    }
  }

  function removeUpload(upload: PendingUpload): void {
    setUploads((current) => current.filter((candidate) => candidate.localId !== upload.localId));
    if (upload.previewUrl) URL.revokeObjectURL(upload.previewUrl);
    if (upload.attachment) void deleteAttachmentUpload(upload.attachment.id).catch(() => undefined);
  }

  function clearUploads(): void {
    setUploads((current) => {
      for (const upload of current) if (upload.previewUrl) URL.revokeObjectURL(upload.previewUrl);
      return [];
    });
  }

  function updatePrompt(value: string): void {
    storeValue(composerStorageKey, value || null);
    setPrompt(value);
  }

  function clearSentPrompt(): void {
    // The panel may unmount as soon as a conversation starts. Clear storage
    // synchronously, preserving any newer draft edited while sending.
    if (storedValue(composerStorageKey) === prompt) storeValue(composerStorageKey, null);
    setPrompt((current) => current === prompt ? "" : current);
  }

  async function sendMessage(allowWorkspaceConcurrency = false): Promise<void> {
    if (busy || !node || !workspaceId || !prompt.trim() || activeRun && !activeRun.remoteTurnId || uploads.some((upload) => upload.status !== "ready")) return;
    setBusy(true);
    setError(null);
    try {
      const attachmentIds = uploads.flatMap((upload) => upload.attachment?.id ? [upload.attachment.id] : []);
      const requestedModel = model || selectedModel?.id;
      if (!detail) {
        const result = await startConversation({
          nodeId: node.id,
          workspaceId,
          prompt: prompt.trim(),
          clientRequestId: draftRequestId,
          ...(requestedModel ? { model: requestedModel } : {}),
          ...(effort ? { effort } : {}),
          fastMode,
          ...(attachmentIds.length ? { attachmentIds } : {}),
          ...(allowWorkspaceConcurrency ? { allowWorkspaceConcurrency: true } : {}),
        });
        storeValue(fastModeStorageKey, null);
        clearSentPrompt();
        clearUploads();
        onConversationStarted(result.conversation, result.run, draftRequestId);
      } else if (activeRun?.remoteTurnId && ["running", "waiting_approval"].includes(activeRun.status)) {
        await steerRun(activeRun.id, prompt.trim(), {
          clientRequestId: messageRequestId,
          ...(attachmentIds.length ? { attachmentIds } : {}),
        });
        clearSentPrompt();
        clearUploads();
        setMessageRequestId(newDraftRequestId());
      } else {
        await startRun(detail.conversation.id, prompt.trim(), {
          clientRequestId: messageRequestId,
          ...(requestedModel ? { model: requestedModel } : {}),
          ...(effort ? { effort } : {}),
          fastMode,
          ...(attachmentIds.length ? { attachmentIds } : {}),
          ...(allowWorkspaceConcurrency ? { allowWorkspaceConcurrency: true } : {}),
        });
        storeValue(fastModeStorageKey, null);
        clearSentPrompt();
        clearUploads();
        setMessageRequestId(newDraftRequestId());
      }
      setShowWorkspaceConcurrencyConfirm(false);
      onRefresh();
    } catch (reason) {
      if (!allowWorkspaceConcurrency && isWorkspaceConcurrencyConflict(reason)) {
        setShowWorkspaceConcurrencyConfirm(true);
      } else {
        setShowWorkspaceConcurrencyConfirm(false);
        const operation = !detail ? "创建会话" : activeRun?.remoteTurnId ? "追加任务指令" : "发送消息";
        setError(formatErrorMessage(reason, operation));
      }
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent): void {
    event.preventDefault();
    void sendMessage();
  }

  async function interruptActiveRun(): Promise<void> {
    if (!activeRun?.remoteTurnId) return;
    setBusy(true);
    setError(null);
    try {
      await interruptRun(activeRun.id);
      onRefresh();
    } catch (reason) {
      setError(formatErrorMessage(reason, "中止任务"));
    } finally {
      setBusy(false);
    }
  }

  async function closeTaskError(errorId: string, compactionConversationId?: string): Promise<void> {
    if (dismissingErrorId) return;
    setDismissingErrorId(errorId);
    setError(null);
    try {
      await dismissTaskError(errorId, compactionConversationId);
      setDismissedErrorIds((current) => new Set(current).add(errorId));
      onRefresh();
    } catch (reason) {
      setError(formatErrorMessage(reason, "关闭任务错误提示"));
    } finally {
      setDismissingErrorId(null);
    }
  }

  function requestCompaction(): void {
    if (!detail || activeRun || compactionActive) return;
    setCompactionRequestId(newDraftRequestId());
    setError(null);
    setShowCompactConfirm(true);
  }

  async function confirmCompaction(): Promise<void> {
    if (!detail || compactSubmitting) return;
    const conversationId = detail.conversation.id;
    setCompactSubmitting(true);
    setShowCompactConfirm(false);
    setError(null);
    try {
      onCompactionAccepted(conversationId, await compactConversation(conversationId, compactionRequestId));
    } catch (reason) {
      setError(formatErrorMessage(reason, "压缩上下文"));
    } finally {
      setCompactSubmitting(false);
    }
  }

  const conversation = detail?.conversation ?? null;
  const effectiveWorkspaceId = isDraft ? workspaceId : conversation?.workspaceId ?? workspaceId;
  const workspace = node?.workspaces.find((item) => item.id === effectiveWorkspaceId);
  const canCompose = node?.status === "online"
    && Boolean(workspaceId)
    && workspace?.status === "valid"
    && !workspace.archivedAt
    && (!isDraft || workspace.source !== "history")
    && (isDraft || conversation?.status === "ready")
    && !compactionActive
    && (!activeRun || Boolean(activeRun.remoteTurnId) && ["running", "waiting_approval"].includes(activeRun.status));

  useLayoutEffect(() => {
    const input = promptElement.current;
    if (!composerFocusRequested.current || !composerFocusAllowed || !canCompose || !input) return;
    composerFocusRequested.current = false;
    input.focus({ preventScroll: true });
  }, [canCompose, composerFocusAllowed, composerFocusRequested]);

  if (!node) {
    return (
      <main className="chat-pane empty-state">
        <div className="empty-state-content">
          <EmptyConversationGraphic />
          <span className="empty-eyebrow">Controller Center</span>
          <h2>选择一个节点</h2>
          <p>选择一台在线节点，即可创建新会话或查看这台节点上的历史会话。</p>
          <button type="button" className="primary-button mobile-select-node" onClick={onOpenNodes}>选择节点</button>
        </div>
      </main>
    );
  }

  if (!isDraft && !detail) {
    return (
      <main className="chat-pane empty-state">
        <div className="empty-state-content loading-state">
          <span className="loading-spinner" aria-hidden="true" />
          <h2>正在恢复会话</h2>
          <p>正在读取历史消息和当前运行状态…</p>
        </div>
      </main>
    );
  }

  const activeStateText = activeRun?.status === "waiting_approval"
    ? "等待你的操作"
    : activeRun?.status === "recovering"
      ? "正在恢复任务状态"
    : activeRun?.status === "running"
      ? activeRun.progressLabel ?? "流式输出中"
      : "正在启动任务";
  const activeModelText = activeRun?.model || model || "本机默认模型";
  const activeEffortText = activeRun?.effort ? effortLabels[activeRun.effort] : "默认思考强度";
  const fileContext = conversationId ? { conversationId, baseDirectory: workspace?.path } : undefined;
  const showSideChat = !!conversationId && node.runtime === "codex";
  const supportsSideChat = !!node.capabilities?.includes(CODEX_SIDE_CHAT_CAPABILITY);
  const hasConversationTerminal = Boolean(conversationId && node.capabilities?.includes(TERMINAL_SESSION_CAPABILITY));
  const terminalOpen = hasConversationTerminal && terminalSelection !== null;
  const sideChatTitle = supportsSideChat ? "临时提问" : "临时提问需要升级节点 Agent 和 Codex CLI（0.152.0 或更高）";
  function toggleSideChat(): void {
    setFileHistoryOpen(false);
    setSideChatOpen((current) => !current);
  }
  return (
    <main className={`chat-pane ${isDraft ? "draft-state" : ""}`} aria-label={isDraft ? "新会话" : `对话：${conversation?.title ?? "正在加载"}`}>
      <header className="chat-header">
        <div className="chat-header-title">
          <h1 className="chat-title" title={conversation?.title ?? "新会话"}><strong>{conversation?.title ?? "新会话"}</strong></h1>
          {conversation && <StatusBadge status={conversation.latestRunStatus ?? conversation.status} />}
        </div>
        <div className="chat-header-meta">
          <span className="chat-header-node"><RuntimeIcon runtime={node.runtime} />{node.name} · {runtimeLabel(node)}</span>
          {workspace && <span className="chat-header-workspace" title={`工作空间：${workspace.name}\n${workspace.path}`}><span aria-hidden="true">⌂</span>{workspace.name}</span>}
        </div>
        {showSideChat && <button type="button" className="chat-header-action" disabled={!supportsSideChat}
          title={sideChatTitle} aria-expanded={sideChatOpen} onClick={toggleSideChat}>临时提问</button>}
        {hasConversationTerminal && <button
          type="button"
          className="chat-header-action"
          disabled={!terminalOpen && node.status !== "online"}
          aria-expanded={terminalOpen}
          title={node.status === "online" ? "打开或收起当前对话的终端" : "节点离线"}
          onClick={onToggleTerminal}
        ><ToolIcon name="terminal" /><span>终端</span></button>}
      </header>
      <header className={`mobile-chat-topbar${showSideChat ? " with-side-chat" : ""}${hasConversationTerminal ? " with-terminal" : ""}`}>
        <button type="button" onClick={() => { setFileHistoryOpen(false); setSideChatOpen(false); onOpenNodes(); }} aria-label="打开节点列表"><NodesIcon /><span>节点</span></button>
        <button type="button" onClick={() => { setFileHistoryOpen(false); setSideChatOpen(false); onBack(); }} aria-label="打开历史会话"><HistoryIcon /><span>历史</span></button>
        <div><strong>{conversation?.title ?? "新会话"}</strong><small>{node.name} · <RuntimeIcon runtime={node.runtime} />{runtimeLabel(node)}</small></div>
        <button type="button" onClick={() => { setFileHistoryOpen(false); onNew(); }} aria-label="新建会话" aria-keyshortcuts={newConversationShortcut}><span className="mobile-chat-new-mark">＋</span><span>新建</span></button>
        {showSideChat && <button type="button" disabled={!supportsSideChat} className={sideChatOpen ? "active" : ""}
          title={sideChatTitle} aria-label="临时提问" aria-expanded={sideChatOpen} onClick={toggleSideChat}><strong aria-hidden="true">?</strong><span>提问</span></button>}
        {hasConversationTerminal && <button type="button" disabled={!terminalOpen && node.status !== "online"} className={terminalOpen ? "active" : ""}
          aria-label="终端" aria-expanded={terminalOpen} onClick={onToggleTerminal}><ToolIcon name="terminal" /><span>终端</span></button>}
        {conversationId && <button
          type="button"
          className={fileHistoryOpen ? "active" : ""}
          aria-label={`打开本会话文件，${openedFiles.length} 个历史文件`}
          aria-expanded={fileHistoryOpen}
          onClick={() => { setSideChatOpen(false); setFileHistoryOpen((current) => !current); }}
        ><FilesIcon /><span>文件</span>{openedFiles.length > 0 && <b>{openedFiles.length > 99 ? "99+" : openedFiles.length}</b>}</button>}
      </header>
      {fileHistoryOpen && fileContext && <>
        <button className="conversation-files-backdrop" type="button" aria-label="折叠文件侧边栏" onClick={() => setFileHistoryOpen(false)} />
        <ConversationFileHistoryPanel
          files={openedFiles}
          fileContext={fileContext}
          loading={fileHistoryLoading}
          error={fileHistoryError}
          deletingId={deletingFileId}
          onClose={() => setFileHistoryOpen(false)}
          onAdd={addOpenedFile}
          onDelete={(file) => void removeOpenedFile(file)}
        />
      </>}
      {showSideChat && supportsSideChat && <SideChatPanel conversationId={conversationId}
        open={sideChatOpen} online={node.status === "online"} canInherit={!!conversation?.remoteThreadId && (detail?.runs.some((run) => run.status === "completed" && !!run.remoteTurnId) ?? false)}
        activePrompt={activeRun?.prompt} onHide={() => setSideChatOpen(false)} makeId={newDraftRequestId}
        renderAnswer={(text) => <MarkdownContent>{text}</MarkdownContent>} />}
      {terminalOpen && terminalSelection && conversationId && conversation && <ConversationTerminal key={terminalSelection.key}
        conversationId={conversationId} nodeId={node.id} nodeName={node.name} workspaceId={conversation.workspaceId}
        sessionId={terminalSelection.sessionId} onHide={onToggleTerminal} onSession={(id) => onTerminalSession(terminalSelection.key, id)} />}
      <div className="timeline-shell">
        <div
          className="timeline"
          role="region"
          aria-label="对话消息"
          aria-live="polite"
          aria-keyshortcuts=", ArrowUp ArrowDown ArrowLeft ArrowRight PageUp PageDown"
          tabIndex={0}
          ref={timelineElement}
          onWheel={() => { dialogueAnchor.current = null; }}
          onTouchMove={() => { dialogueAnchor.current = null; }}
          onPointerDown={() => { dialogueAnchor.current = null; }}
          onKeyDown={handleTimelineKeyDown}
          onScroll={(event) => {
            if (programmaticTimelineScroll.current) return;
            const element = event.currentTarget;
            const awayFromBottom = isTimelineAwayFromBottom(element);
            followStreamingOutput.current = !dialogueAnchor.current && !awayFromBottom;
            setShowScrollToBottom(awayFromBottom);
          }}
        >
          {!isDraft && detail?.messagePage.hasMore && (
            <div className="message-page-control">
              <button type="button" disabled={loadingEarlier || navigatingDialogue} onClick={() => void loadEarlierMessages()}>
                {loadingEarlier ? "正在加载…" : "加载更早消息"}
              </button>
              {loadEarlierError && !viewingHistoricalMessages && <span>{loadEarlierError}</span>}
            </div>
          )}
          {isDraft ? (
            <div className="draft-welcome">
              <EmptyConversationGraphic />
              <h2>开始一个新会话</h2>
              <p>直接输入任务即可。发送前不会创建任何记录，标题会根据第一条消息自动生成。</p>
            </div>
          ) : timeline.length === 0 && (
            <div className="empty">
              <strong>{conversation?.status === "creating" ? "正在创建会话并启动任务…" : "对话已经准备好"}</strong>
              <span>{conversation?.status === "creating" ? "节点响应后会自动开始流式输出。" : "在下方输入第一个任务。"}</span>
            </div>
          )}
          {timeline.length > 0 && <div className="virtual-timeline" ref={timelineList} style={{ height: `${timelineVirtualizer.getTotalSize()}px` }}>
            {timelineVirtualizer.getVirtualItems().map((virtualRow) => {
              const entry = timeline[virtualRow.index];
              if (!entry) return null;
              return <div
                className={highlightedDialogue === entry.id ? "virtual-timeline-row user-dialogue-highlight" : "virtual-timeline-row"}
                key={virtualRow.key}
                data-index={virtualRow.index}
                ref={timelineVirtualizer.measureElement}
                style={{ transform: `translateY(${virtualRow.start}px)` }}
              >
                <TimelineCard entry={entry} attachments={attachments} attachmentTime={attachmentTime} onOpenAttachment={setAttachmentPreview} fileContext={fileContext}
                  onSaveKnowledge={conversation && entry.content.trim() ? () => setKnowledgeDraft({
                    id: newDraftRequestId(), title: conversation.title.slice(0, 160), body: entry.content, tags: [], pinned: false, revision: 0,
                    source: { conversationId: conversation.id, messageId: entry.id, title: conversation.title.slice(0, 200) },
                  }) : undefined} />
              </div>;
            })}
          </div>}
          {currentApprovals.map((approval) => <ApprovalCard key={approval.id} approval={approval} onDone={onRefresh} />)}
          {[
            ...taskErrors.map((task) => ({
              id: task.id,
              error: task.error,
              onClose: () => void closeTaskError(task.id, "compactionConversationId" in task ? task.compactionConversationId : undefined),
            })),
            ...(error && !showCompactConfirm ? [{ id: "conversation-error", error, onClose: () => setError(null) }] : []),
          ].map((notice) => (
            <div className="run-error" role="status" key={`error-${notice.id}`}>
              <span>{notice.error}</span>
              <button
                className="error-notice-close"
                type="button"
                aria-label="关闭任务错误提示"
                title="关闭"
                disabled={dismissingErrorId !== null}
                onClick={notice.onClose}
              >×</button>
            </div>
          ))}
        </div>
        {conversationId && <button
          className={`conversation-files-rail ${fileHistoryOpen ? "active" : ""}`}
          type="button"
          aria-label={`${fileHistoryOpen ? "折叠" : "展开"}本会话文件，${openedFiles.length} 个历史文件`}
          aria-expanded={fileHistoryOpen}
          onClick={() => { setSideChatOpen(false); setFileHistoryOpen((current) => !current); }}
        ><FilesIcon /><span>文件</span>{openedFiles.length > 0 && <b>{openedFiles.length > 99 ? "99+" : openedFiles.length}</b>}</button>}
        <div className="chat-side-actions">
          {!isDraft && (detail?.messagePage.hasMore || viewingHistoricalMessages || timeline.some((entry) => entry.kind === "user")) && <div className="user-dialogue-nav">
            {dialogueNotice && <div className="user-dialogue-notice">
              <span role="status">{dialogueNotice.text}</span>
              {dialogueNotice.offerTop && <button type="button" onClick={() => void navigateDialogue("top")}>跳到顶部</button>}
            </div>}
            <div className="user-dialogue-buttons" role="group" aria-label="用户对话定位" onContextMenu={(event) => event.preventDefault()}
              onPointerCancel={(event) => releaseDialogueArrow(event.pointerId)}
              onLostPointerCapture={(event) => releaseDialogueArrow(event.pointerId)}>
              <button type="button" aria-label="上一条用户对话" aria-keyshortcuts="ArrowLeft" title="上一条用户对话（←），长按向上滚动"
                disabled={navigatingDialogue || loadingEarlier || returningLatest} onPointerDown={(event) => pressDialogueArrow(event, "previous")}
                onPointerUp={(event) => finishDialogueArrowPress(event, "previous")}
                onClick={(event) => { if (event.detail === 0) void navigateDialogue("previous"); }}>
                <span aria-hidden="true">↑</span>
              </button>
              <button type="button" aria-label="下一条用户对话" aria-keyshortcuts="ArrowRight" title="下一条用户对话（→），长按向下滚动"
                disabled={navigatingDialogue || loadingEarlier || returningLatest} onPointerDown={(event) => pressDialogueArrow(event, "next")}
                onPointerUp={(event) => finishDialogueArrowPress(event, "next")}
                onClick={(event) => { if (event.detail === 0) void navigateDialogue("next"); }}>
                <span aria-hidden="true">↓</span>
              </button>
            </div>
          </div>}
        </div>
        {viewingHistoricalMessages ? (
          <button
            className="return-to-latest"
            type="button"
            disabled={returningLatest || navigatingDialogue}
            title={`历史消息分批加载，当前浏览器最多保留 ${messageHistoryCacheLimit} 条`}
            onClick={() => void returnToLatestMessages()}
          >
            <span aria-hidden="true">↓</span>{returningLatest ? "正在返回最新消息…" : "历史阅读模式 · 返回最新消息"}
          </button>
        ) : showScrollToBottom && (
          <button className="scroll-to-bottom" type="button" onClick={scrollToTimelineBottom}>
            <span aria-hidden="true">↓</span>滑动到底部
          </button>
        )}
        {viewingHistoricalMessages && loadEarlierError && <div className="history-navigation-error" role="alert">
          <span>{loadEarlierError}</span>
          <button className="error-notice-close" type="button" aria-label="关闭历史消息错误提示" title="关闭" onClick={() => setLoadEarlierError(null)}>×</button>
        </div>}
      </div>
      <div className="run-dock">
        {activeRun ? (
          <section className={`run-float ${attentionStatuses.has(activeRun.status) ? "run-float-attention" : ""}`} aria-live="polite" aria-label="当前任务状态">
            <div className="run-float-detail">
              <strong className={`stream-state stream-state-${activeRun.status}`}><i aria-hidden="true" />{activeStateText}</strong>
              <span>{activeModelText} · {activeEffortText}{activeRun.fastMode ? " · Fast" : ""}</span>
            </div>
            <StatusBadge status={activeRun.status} />
            <button
              className="stop-button"
              type="button"
              disabled={busy || !activeRun.remoteTurnId}
              title="中止当前轮次；已执行的操作不会自动撤销"
              onClick={() => void interruptActiveRun()}
            >
              {activeRun.remoteTurnId ? "中止本轮" : "准备中…"}
            </button>
          </section>
        ) : <CompactionStatusBar compaction={compaction} submitting={compactSubmitting} />}
      </div>
      <form className="composer" onSubmit={submit} onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); addFiles([...event.dataTransfer.files]); }}>
        <ConversationUsageBar
          usage={conversation?.tokenUsage ?? null}
          draft={isDraft}
          compaction={compaction}
          disabled={busy || Boolean(activeRun) || compactSubmitting || node.status !== "online" || conversation?.status !== "ready"}
          recommended={compactRecommended || contextNearlyFull}
          onRequestCompact={requestCompaction}
        />
        {uploads.length > 0 && <div className="upload-list">{uploads.map((upload) => <div className={`upload-item upload-${upload.status}`} key={upload.localId}>
          {upload.previewUrl ? <img src={upload.previewUrl} alt="" /> : <span className="upload-file-icon">DOC</span>}
          <span className="upload-copy"><strong>{upload.file.name || "粘贴的图片"}</strong><small>{upload.status === "ready" ? `${(upload.file.size / 1024).toFixed(0)} KB · 已就绪` : upload.status === "failed" ? upload.error : `上传中 ${Math.round(upload.progress / upload.file.size * 100)}%`}</small></span>
          {upload.status === "failed" && <button type="button" onClick={() => void performUpload(upload.localId, upload.file, upload.attachment)}>重试</button>}
          <button type="button" className="upload-remove" onClick={() => removeUpload(upload)} aria-label={`移除 ${upload.file.name}`}>×</button>
        </div>)}</div>}
        <textarea
          ref={promptElement}
          value={prompt}
          onChange={(event) => updatePrompt(event.target.value)}
          onCompositionStart={() => { promptComposing.current = true; }}
          onCompositionEnd={() => { promptComposing.current = false; }}
          onKeyUp={(event) => { if (event.code === "Comma") commaFocusedComposer.current = false; }}
          onBlur={() => { commaFocusedComposer.current = false; }}
          placeholder={compactionActive ? "正在压缩上下文…" : activeRun ? "向正在执行的任务追加指令…" : `描述你希望 ${runtimeLabel(node)} 完成的任务…`}
          title="Esc 返回消息区，逗号键回到输入框"
          aria-keyshortcuts="Escape"
          rows={2}
          disabled={!canCompose}
          onPaste={(event) => {
            const images = [...event.clipboardData.files].filter((file) => file.type.startsWith("image/"));
            if (images.length > 0) addFiles(images);
          }}
          onKeyDown={(event) => {
            if (event.code === "Comma" && event.repeat && commaFocusedComposer.current) {
              event.preventDefault();
              return;
            }
            if (promptComposing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
              event.stopPropagation();
              return;
            }
            if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
            if (event.key === "Escape" && composerFocusAllowed && !fileHistoryOpen) {
              event.preventDefault();
              timelineElement.current?.focus({ preventScroll: true });
            } else if (event.key === "Enter") {
              event.preventDefault();
              if (!event.repeat) event.currentTarget.form?.requestSubmit();
            }
          }}
        />
        <div className="composer-footer">
          <div className="composer-toolbar" aria-label="会话选项">
            <input ref={fileInputElement} className="file-input" type="file" multiple onChange={(event) => { addFiles(Array.from(event.target.files ?? [])); event.currentTarget.value = ""; }} />
            <button className="attach-button" type="button" onClick={() => fileInputElement.current?.click()} disabled={busy || compactionActive || uploads.length >= 10} title="上传文件或图片">＋ 附件</button>
            {isDraft ? (
              <label className="setting-field workspace-setting">
                <select aria-label="选择工作空间" title="选择工作空间" value={workspaceId} onChange={(event) => setWorkspaceId(event.target.value)} disabled={busy || node.status !== "online"}>
                  {node.workspaces.filter((candidate) => !candidate.archivedAt && candidate.source !== "history").map((candidate) => (
                    <option key={candidate.id} value={candidate.id} disabled={candidate.status !== "valid"}>
                      {candidate.name}{candidate.isDefault ? "（默认）" : ""} · {candidate.path}
                    </option>
                  ))}
                  {node.workspaces.every((candidate) => Boolean(candidate.archivedAt) || candidate.source === "history") && <option value="">没有有效工作空间</option>}
                </select>
              </label>
            ) : (
              <div
                className="workspace-setting workspace-readonly"
                role="group"
                aria-label={`当前工作空间：${workspace?.name ?? "未知工作空间"}，${workspace?.path ?? effectiveWorkspaceId}。会话创建后不可更改`}
                title={`${workspace?.name ?? "未知工作空间"} · ${workspace?.path ?? effectiveWorkspaceId}\n会话创建后不可更改`}
              >
                <span className="workspace-readonly-icon" aria-hidden="true">⌂</span>
                <span className="workspace-readonly-copy">
                  <strong>{workspace?.name ?? "未知工作空间"}</strong>
                  <small>{workspace?.path ?? effectiveWorkspaceId}</small>
                </span>
              </div>
            )}
            <label className="setting-field model-setting">
              <select
                aria-label="选择模型"
                title="选择模型"
                value={model}
                disabled={busy || Boolean(activeRun) || compactionActive}
                onChange={(event) => {
                  const nextModel = event.target.value;
                  setModel(nextModel);
                  const descriptor = modelCatalog.find((candidate) => candidate.id === nextModel);
                  setEffort(descriptor?.defaultReasoningEffort ?? "");
                  if (!supportsFastMode(node, nextModel)) {
                    setFastMode(false);
                    storeValue(fastModeStorageKey, "false");
                  }
                }}
              >
                <option value="">本机默认</option>
                {conversation?.model && !modelCatalog.some((candidate) => candidate.id === conversation.model) && (
                  <option value={conversation.model}>{conversation.model}</option>
                )}
                {modelCatalog.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.displayName}</option>)}
              </select>
            </label>
            <label className="setting-field effort-setting">
              <select aria-label="选择思考强度" title="选择思考强度" value={effort} disabled={busy || Boolean(activeRun) || compactionActive} onChange={(event) => setEffort(event.target.value as ReasoningEffort | "")}>
                <option value="">模型默认</option>
                {conversation?.effort && !effortOptions.some((candidate) => candidate.reasoningEffort === conversation.effort) && (
                  <option value={conversation.effort}>{effortLabels[conversation.effort]}</option>
                )}
                {effortOptions.map((candidate) => (
                  <option key={candidate.reasoningEffort} value={candidate.reasoningEffort}>{effortLabels[candidate.reasoningEffort]}</option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="fast-mode-button"
              aria-label="Fast 模式"
              aria-pressed={fastMode}
              disabled={busy || Boolean(activeRun) || compactionActive || !fastSupported && !fastMode}
              onClick={() => {
                setFastMode(!fastMode);
                storeValue(fastModeStorageKey, String(!fastMode));
              }}
            ><span aria-hidden="true">ϟ</span> Fast</button>
          </div>
          <button className="send-button" disabled={busy || !prompt.trim() || !canCompose || uploads.some((upload) => upload.status !== "ready")}>
            {busy ? "…" : uploads.some((upload) => upload.status === "uploading") ? "上传中" : "发送"}
          </button>
        </div>
        {showCompactConfirm && (
          <div className="compact-confirm-backdrop" role="presentation">
            <section className="compact-confirm" role="dialog" aria-modal="true" aria-labelledby="compact-confirm-title">
              <span className="compact-confirm-icon" aria-hidden="true">↙↗</span>
              <div>
                <h2 id="compact-confirm-title">压缩当前会话？</h2>
                <p>{runtimeLabel(node)} 会概括当前有效上下文以释放空间。聊天记录仍会保留，但后续对话使用的是压缩后的摘要。</p>
                <p className="compact-confirm-note">压缩会消耗一定 Token，完成后不能直接撤销。</p>
                <div className="compact-confirm-actions">
                  <button type="button" autoFocus disabled={compactSubmitting} onClick={() => setShowCompactConfirm(false)}>取消</button>
                  <button className="primary-button" type="button" disabled={compactSubmitting} onClick={() => void confirmCompaction()}>
                    {compactSubmitting ? "正在提交…" : "确认压缩"}
                  </button>
                </div>
              </div>
            </section>
          </div>
        )}
        {showWorkspaceConcurrencyConfirm && (
          <WorkspaceConcurrencyDialog
            workspace={workspace}
            busy={busy}
            onCancel={() => setShowWorkspaceConcurrencyConfirm(false)}
            onConfirm={() => void sendMessage(true)}
          />
        )}
      </form>
      {attachmentPreview && conversationId && <ChatAttachmentPreview
        key={attachmentPreview.id}
        attachment={attachmentPreview}
        conversationId={conversationId}
        runtime={node?.runtime}
        expired={Date.parse(attachmentPreview.expiresAt) <= attachmentTime}
        onClose={() => setAttachmentPreview(null)}
      />}
      {knowledgeDraft && <KnowledgeEditor draft={knowledgeDraft} onCancel={() => setKnowledgeDraft(null)} onSaved={() => {
        setKnowledgeDraft(null);
        setKnowledgeSaved(true);
      }} renderMarkdown={(body) => <MarkdownContent>{body}</MarkdownContent>} />}
      {knowledgeSaved && <p className="knowledge-capture-toast" role="status">已保存到知识库</p>}
    </main>
  );
}

function visibleConversationId(context: {
  selectedConversationId: string | null;
  primaryView: PrimaryView;
  overlay: "settings" | "switcher" | null;
  mobilePane: MobilePane;
}): string | null {
  if (document.visibilityState !== "visible" || context.primaryView !== "workspace" || context.overlay !== null) return null;
  if (window.innerWidth <= mobileLayoutMaxWidth && context.mobilePane !== "chat") return null;
  return context.selectedConversationId;
}

function AuthenticatedApp({ onLogout }: { onLogout: () => Promise<void> | void }) {
  const [nodes, setNodes] = useState<NodeRecord[]>([]);
  const [removedRuntimes, setRemovedRuntimes] = useState<NodeRecord[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [conversationTotal, setConversationTotal] = useState(0);
  const [conversationNextCursor, setConversationNextCursor] = useState<string | null>(null);
  const [conversationLoading, setConversationLoading] = useState(false);
  const [conversationSearch, setConversationSearch] = useState("");
  const [conversationFilter, setConversationFilter] = useState<"all" | "active" | "failed">("all");
  const [detail, setDetail] = useState<ConversationDetail | null>(null);
  const [sourceMessageId, setSourceMessageId] = useState<string | null>(null);
  const [viewingHistoricalMessages, setViewingHistoricalMessages] = useState(false);
  const [pendingApprovals, setPendingApprovals] = useState<Approval[]>([]);
  const [settings, setSettings] = useState<GlobalSettings>({ defaultModel: null, defaultEffort: null, claudeDefaultModel: null, claudeDefaultEffort: null });
  const [taskEntries, setTaskEntries] = useState<TaskCenterEntry[]>([]);
  const [unreadTaskCount, setUnreadTaskCount] = useState(0);
  const [nodeUnreadCounts, setNodeUnreadCounts] = useState<Record<string, number>>({});
  const [taskPolicy, setTaskPolicy] = useState<TaskCenterPolicy>({ limit: 200, replyPreviewCharacters: 120, readRetentionDays: 30, unreadRetentionDays: 90 });
  const [quickConversations, setQuickConversations] = useState<Conversation[]>([]);
  const [quickLoading, setQuickLoading] = useState(false);
  const [quickError, setQuickError] = useState<string | null>(null);
  const [primaryView, setPrimaryView] = useState<PrimaryView>("workspace");
  const [overlay, setOverlay] = useState<"settings" | "switcher" | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(() => sessionStoredValue(selectedNodeStorageKey));
  const [selectedConversationId, setSelectedConversationId] = useState<string | null>(() => sessionStoredValue(selectedConversationStorageKey));
  const [openTerminals, setOpenTerminals] = useState<Record<string, ConversationTerminalSelection>>({});
  const [draftRequestId, setDraftRequestId] = useState(() => sessionStoredValue(draftRequestStorageKey) ?? newDraftRequestId());
  const composerFocusRequested = useRef(false);
  const [nodesCollapsed, setNodesCollapsed] = useState(() => storedBoolean(nodesCollapsedStorageKey));
  const [historyCollapsed, setHistoryCollapsed] = useState(() => selectedNodeId && !selectedConversationId
    ? false
    : storedBoolean(historyCollapsedStorageKey));
  const [mobilePane, setMobilePane] = useState<MobilePane>(() => selectedConversationId
    ? "chat"
    : selectedNodeId ? "conversations" : "nodes");
  const [chatOrigin, setChatOrigin] = useState<"nodes" | "tasks" | "knowledge">("nodes");
  useBackLayer(overlay !== null, () => setOverlay(null), BackLayer.overlay);
  useBackLayer(primaryView === "workspace" && (mobilePane === "nodes" || mobilePane === "conversations"), () => setMobilePane("chat"), BackLayer.panel);
  useBackLayer(primaryView !== "workspace", () => setPrimaryView("workspace"), BackLayer.view);
  useBackLayer(primaryView === "workspace" && mobilePane === "chat" && chatOrigin !== "nodes", () => {
    if (chatOrigin === "nodes") return;
    setChatOrigin("nodes");
    setPrimaryView(chatOrigin);
  }, BackLayer.view);
  // With nothing left to close, the first back only warns; a second one within
  // two seconds leaves, because the guard is off until then.
  const [exitArmed, setExitArmed] = useState(false);
  useBackLayer(!exitArmed, () => setExitArmed(true), BackLayer.exitGuard);
  useEffect(() => {
    if (!exitArmed) return;
    const timer = window.setTimeout(() => setExitArmed(false), 2000);
    return () => window.clearTimeout(timer);
  }, [exitArmed]);
  const [streamConnected, setStreamConnected] = useState(false);
  const [backgroundIssues, setBackgroundIssues] = useState<Partial<Record<BackgroundIssueSource, BackgroundIssue>>>({});
  const [dismissedBackgroundIssues, setDismissedBackgroundIssues] = useState<Partial<Record<BackgroundIssueSource, string>>>({});
  const selectedNodeIdRef = useRef(selectedNodeId);
  const selectedConversationIdRef = useRef(selectedConversationId);
  const draftRequestIdRef = useRef(draftRequestId);
  const nodesRequestRef = useRef(0);
  const approvalsRequestRef = useRef(0);
  const settingsRequestRef = useRef(0);
  const conversationListRequestRef = useRef(0);
  const conversationListAppliedRef = useRef(0);
  const conversationSearchRef = useRef("");
  const conversationFilterRef = useRef<"all" | "active" | "failed">("all");
  const conversationNextCursorRef = useRef<string | null>(null);
  const quickSearchRequestRef = useRef(0);
  const conversationDetailRequestRef = useRef(0);
  const conversationDetailAppliedRef = useRef(0);
  const taskCenterRequestRef = useRef(0);
  const taskCenterAppliedRef = useRef(0);
  const attentionVersionsRef = useRef(new AttentionStateVersions());
  const pendingReadsRef = useRef(new Map<string, { promise: Promise<void>; minimumRevision: number }>());
  const detailRef = useRef<ConversationDetail | null>(null);
  const viewingHistoricalMessagesRef = useRef(false);
  const lastVisibleConversationIdRef = useRef<string | null>(null);
  const presenceContextRef = useRef({
    selectedConversationId,
    primaryView,
    overlay,
    mobilePane,
  });
  const presenceReporterRef = useRef<(force?: boolean) => void>(() => undefined);
  const [browserSessionId] = useState(() => {
    try {
      const existing = window.sessionStorage.getItem(browserSessionStorageKey);
      if (existing) return existing;
      const created = newDraftRequestId();
      window.sessionStorage.setItem(browserSessionStorageKey, created);
      return created;
    } catch {
      return newDraftRequestId();
    }
  });

  const commitSelectedNode = useCallback((nodeId: string | null) => {
    selectedNodeIdRef.current = nodeId;
    conversationListRequestRef.current += 1;
    conversationListAppliedRef.current = conversationListRequestRef.current;
    conversationNextCursorRef.current = null;
    setConversationNextCursor(null);
    setConversationTotal(0);
    setSelectedNodeId(nodeId);
  }, []);

  const commitViewingHistoricalMessages = useCallback((value: boolean) => {
    viewingHistoricalMessagesRef.current = value;
    setViewingHistoricalMessages(value);
  }, []);

  const commitSelectedConversation = useCallback((conversationId: string | null) => {
    composerFocusRequested.current = false;
    setSourceMessageId(null);
    selectedConversationIdRef.current = conversationId;
    const nodeId = selectedNodeIdRef.current;
    if (nodeId) sessionStoreValue(nodeConversationStorageKey(nodeId), conversationId);
    conversationDetailRequestRef.current += 1;
    conversationDetailAppliedRef.current = conversationDetailRequestRef.current;
    commitViewingHistoricalMessages(false);
    setSelectedConversationId(conversationId);
  }, [commitViewingHistoricalMessages]);

  useEffect(() => {
    detailRef.current = detail;
  }, [detail]);

  presenceContextRef.current = { selectedConversationId, primaryView, overlay, mobilePane };

  const commitDraftRequestId = useCallback((requestId: string) => {
    draftRequestIdRef.current = requestId;
    setDraftRequestId(requestId);
  }, []);

  const clearBackgroundIssue = useCallback((source: BackgroundIssueSource) => {
    setBackgroundIssues((current) => {
      if (!current[source]) return current;
      const next = { ...current };
      delete next[source];
      return next;
    });
    setDismissedBackgroundIssues((current) => {
      if (!current[source]) return current;
      const next = { ...current };
      delete next[source];
      return next;
    });
  }, []);

  const reportBackgroundIssue = useCallback((source: BackgroundIssueSource, reason: unknown, operation: string) => {
    setBackgroundIssues((current) => ({
      ...current,
      [source]: {
        source,
        message: `${formatErrorMessage(reason, operation)}；系统将自动重试`,
        occurredAt: Date.now(),
      },
    }));
  }, []);

  const dismissBackgroundIssues = useCallback(() => {
    setDismissedBackgroundIssues((current) => {
      const next = { ...current };
      for (const issue of Object.values(backgroundIssues)) {
        if (issue) next[issue.source] = issue.message;
      }
      return next;
    });
  }, [backgroundIssues]);

  const backgroundIssue = useMemo(() => Object.values(backgroundIssues)
    .filter((issue): issue is BackgroundIssue => Boolean(issue) && dismissedBackgroundIssues[issue.source] !== issue.message)
    .sort((left, right) => right.occurredAt - left.occurredAt)[0] ?? null, [backgroundIssues, dismissedBackgroundIssues]);

  const selectedNode = nodes.find((node) => node.id === selectedNodeId) ?? null;
  const [shownDraftWorkspace, setShownDraftWorkspace] = useState<{ nodeId: string; workspaceId: string } | null>(null);
  const selectedConversation = detail?.conversation.id === selectedConversationId
    ? detail.conversation : conversations.find((conversation) => conversation.id === selectedConversationId);
  const toolWorkspaceId = selectedConversationId
    ? selectedConversation?.workspaceId
    : shownDraftWorkspace?.nodeId === selectedNodeId ? shownDraftWorkspace.workspaceId : undefined;
  const toolWorkspace = selectedNode?.workspaces.find((workspace) => workspace.id === toolWorkspaceId) ?? null;

  // Status hints use only what this page already has; none asks the server.
  // Quota results are the ones this browser saw in the quota dialog.
  const [quotaSnapshots, setQuotaSnapshots] = useState<Record<string, { report: NonNullable<NodeQuota["report"]>; succeededAt: string }>>(() => {
    try { return JSON.parse(storedValue(quotaSnapshotsStorageKey) ?? "{}") ?? {}; } catch { return {}; }
  });
  const recordQuota = useCallback((quota: NodeQuota) => {
    const { report, succeededAt } = quota;
    if (!report || !succeededAt) return;
    setQuotaSnapshots((current) => current[quota.nodeId]?.succeededAt === succeededAt ? current : { ...current, [quota.nodeId]: { report, succeededAt } });
  }, []);
  useEffect(() => {
    // Nodes that no longer exist are dropped when the list is known.
    const kept = nodes.length > 0 ? Object.fromEntries(Object.entries(quotaSnapshots).filter(([id]) => nodes.some((node) => node.id === id))) : quotaSnapshots;
    storeValue(quotaSnapshotsStorageKey, Object.keys(kept).length > 0 ? JSON.stringify(kept) : null);
  }, [nodes, quotaSnapshots]);
  const quotaAlerts: Record<string, QuotaAlert> = {};
  for (const [nodeId, snapshot] of Object.entries(quotaSnapshots)) {
    const alert = quotaAlert(snapshot);
    if (alert) quotaAlerts[nodeId] = alert;
  }
  // Connection starts come with the node list, which refreshes on every connect.
  const [connectionHistory, setConnectionHistory] = useState<ReadonlyMap<string, readonly number[]>>(() => new Map());
  const nodesForHistory = useRef(nodes);
  nodesForHistory.current = nodes;
  useEffect(() => {
    setConnectionHistory((current) => recordConnections(current, nodes));
  }, [nodes]);
  useEffect(() => {
    // Lets old reconnects age out while the list stays unchanged.
    const timer = window.setInterval(() => setConnectionHistory((current) => recordConnections(current, nodesForHistory.current)), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const reconnects: Record<string, number> = {};
  for (const [nodeId, starts] of connectionHistory) {
    const count = unstableReconnects(starts);
    if (count) reconnects[nodeId] = count;
  }

  const refreshNodes = useCallback(async () => {
    const requestRevision = ++nodesRequestRef.current;
    try {
      const { data: result, removedRuntimes = [] } = await listNodeInventory();
      if (requestRevision !== nodesRequestRef.current) return;
      setNodes(result);
      setRemovedRuntimes(removedRuntimes);
      if (result.length === 0 && (selectedNodeIdRef.current || selectedConversationIdRef.current)) {
        commitSelectedNode(null);
        commitSelectedConversation(null);
        setConversations([]);
        setConversationTotal(0);
        setDetail(null);
      }
      clearBackgroundIssue("nodes");
    } catch (error) {
      if (requestRevision === nodesRequestRef.current) reportBackgroundIssue("nodes", error, "刷新节点状态");
    }
  }, [clearBackgroundIssue, commitSelectedConversation, commitSelectedNode, reportBackgroundIssue]);

  const refreshConversations = useCallback(async (options: {
    mode?: "refresh" | "replace" | "append";
    query?: string;
    filter?: "all" | "active" | "failed";
  } = {}) => {
    const requestedNodeId = selectedNodeIdRef.current;
    if (!requestedNodeId) {
      clearBackgroundIssue("conversations");
      return;
    }
    const mode = options.mode ?? "refresh";
    const requestedQuery = options.query ?? conversationSearchRef.current;
    const requestedFilter = options.filter ?? conversationFilterRef.current;
    const requestedCursor = mode === "append" ? conversationNextCursorRef.current : null;
    if (mode === "append" && !requestedCursor) return;
    const requestRevision = ++conversationListRequestRef.current;
    setConversationLoading(true);
    try {
      const result = await listConversations({
        nodeId: requestedNodeId,
        query: requestedQuery,
        ...(requestedFilter === "all" ? {} : { status: requestedFilter }),
        limit: conversationPageSize,
        ...(requestedCursor ? { cursor: requestedCursor } : {}),
      });
      if (selectedNodeIdRef.current === requestedNodeId
        && conversationSearchRef.current === requestedQuery
        && conversationFilterRef.current === requestedFilter
        && requestRevision > conversationListAppliedRef.current
        && attentionVersionsRef.current.acceptSnapshot("conversations", result.revision)) {
        conversationListAppliedRef.current = requestRevision;
        if (mode === "append") {
          setConversations((current) => {
            const existing = new Set(current.map((conversation) => conversation.id));
            return limitConversationCache([...current, ...result.data.filter((conversation) => !existing.has(conversation.id))]);
          });
        } else if (mode === "refresh") {
          setConversations((current) => {
            const refreshed = new Set(result.data.map((conversation) => conversation.id));
            return limitConversationCache(
              [...result.data, ...current.filter((conversation) => !refreshed.has(conversation.id))].slice(0, result.total),
            );
          });
        } else {
          setConversations(limitConversationCache(result.data));
        }
        const nextCursor = mode === "refresh" && conversationNextCursorRef.current
          ? conversationNextCursorRef.current
          : result.nextCursor;
        conversationNextCursorRef.current = nextCursor;
        setConversationNextCursor(nextCursor);
        setConversationTotal(result.total);
        clearBackgroundIssue("conversations");
      }
    } catch (error) {
      if (selectedNodeIdRef.current === requestedNodeId && requestRevision > conversationListAppliedRef.current) {
        reportBackgroundIssue("conversations", error, "刷新会话列表");
      }
    } finally {
      if (requestRevision === conversationListRequestRef.current) setConversationLoading(false);
    }
  }, [clearBackgroundIssue, reportBackgroundIssue]);

  const refreshDetail = useCallback(async () => {
    const requestedConversationId = selectedConversationIdRef.current;
    if (!requestedConversationId) {
      clearBackgroundIssue("detail");
      return;
    }
    const requestRevision = ++conversationDetailRequestRef.current;
    try {
      const result = await getConversation(requestedConversationId, { messageLimit: recentMessagePageSize });
      if (selectedConversationIdRef.current === requestedConversationId && requestRevision > conversationDetailAppliedRef.current) {
        if (result.conversation.nodeId !== selectedNodeIdRef.current) {
          conversationDetailAppliedRef.current = requestRevision;
          clearBackgroundIssue("detail");
          commitSelectedConversation(null);
          setDetail(null);
          commitDraftRequestId(newDraftRequestId());
          return;
        }
        conversationDetailAppliedRef.current = requestRevision;
        if (viewingHistoricalMessagesRef.current) {
          setDetail((current) => current?.conversation.id === result.conversation.id
            ? {
                ...result,
                messages: current.messages,
                messagePage: current.messagePage,
                attachments: current.attachments,
              }
            : boundedConversationDetail(result, "latest", recentMessagePageSize));
        } else {
          setDetail(boundedConversationDetail(result, "latest", recentMessagePageSize));
        }
        clearBackgroundIssue("detail");
      }
    } catch (error) {
      if (selectedConversationIdRef.current === requestedConversationId && requestRevision > conversationDetailAppliedRef.current) {
        if (error instanceof ApiError
          && error.status === 404
          && ["Conversation not found", "会话不存在或已被删除"].includes(error.message)) {
          conversationDetailAppliedRef.current = requestRevision;
          clearBackgroundIssue("detail");
          commitSelectedConversation(null);
          setDetail(null);
          commitDraftRequestId(newDraftRequestId());
          setMobilePane("chat");
          return;
        }
        reportBackgroundIssue("detail", error, "恢复会话");
      }
    }
  }, [clearBackgroundIssue, commitDraftRequestId, commitSelectedConversation, reportBackgroundIssue]);

  const loadEarlierMessages = useCallback(async () => {
    const requestedConversationId = selectedConversationIdRef.current;
    const beforeMessage = detailRef.current?.conversation.id === requestedConversationId
      ? detailRef.current.messagePage.before
      : null;
    if (!requestedConversationId || !beforeMessage) return;
    const result = await getConversation(requestedConversationId, {
      beforeMessage,
      messageLimit: recentMessagePageSize,
    });
    if (selectedConversationIdRef.current !== requestedConversationId) return;
    commitViewingHistoricalMessages(true);
    setDetail((current) => mergedConversationDetail(current, result, "older"));
    clearBackgroundIssue("detail");
  }, [clearBackgroundIssue, commitViewingHistoricalMessages]);

  const navigateUserDialogue = useCallback(async (
    direction: UserDialogueDirection, anchorMessage: string | undefined, signal: AbortSignal,
  ) => {
    const requestedConversationId = selectedConversationIdRef.current;
    if (!requestedConversationId) return null;
    const target = await getUserDialogue(requestedConversationId, direction, anchorMessage, signal);
    if (!target || signal.aborted || selectedConversationIdRef.current !== requestedConversationId) return null;
    if (target.detail.conversation.nodeId !== selectedNodeIdRef.current) {
      throw new Error("会话所属节点已变化，请重新选择节点");
    }
    commitViewingHistoricalMessages(true);
    setDetail(target.detail);
    clearBackgroundIssue("detail");
    return { messageId: target.messageId };
  }, [clearBackgroundIssue, commitViewingHistoricalMessages]);

  const returnToLatestMessages = useCallback(async () => {
    const requestedConversationId = selectedConversationIdRef.current;
    if (!requestedConversationId) return;
    const requestRevision = ++conversationDetailRequestRef.current;
    const result = await getConversation(requestedConversationId, { messageLimit: recentMessagePageSize });
    if (selectedConversationIdRef.current !== requestedConversationId) return;
    if (result.conversation.nodeId !== selectedNodeIdRef.current) {
      throw new Error("会话所属节点已变化，请重新选择节点");
    }
    conversationDetailAppliedRef.current = Math.max(conversationDetailAppliedRef.current, requestRevision);
    commitViewingHistoricalMessages(false);
    setDetail(boundedConversationDetail(result, "latest", recentMessagePageSize));
    clearBackgroundIssue("detail");
  }, [clearBackgroundIssue, commitViewingHistoricalMessages]);

  const refreshApprovals = useCallback(async () => {
    const requestRevision = ++approvalsRequestRef.current;
    try {
      const result = await listPendingApprovals();
      if (requestRevision !== approvalsRequestRef.current) return;
      setPendingApprovals(result);
      clearBackgroundIssue("approvals");
    } catch (error) {
      if (requestRevision === approvalsRequestRef.current) reportBackgroundIssue("approvals", error, "刷新待处理请求");
    }
  }, [clearBackgroundIssue, reportBackgroundIssue]);

  const refreshSettings = useCallback(async () => {
    const requestRevision = ++settingsRequestRef.current;
    try {
      const result = await getSettings();
      if (requestRevision !== settingsRequestRef.current) return;
      setSettings(result);
      clearBackgroundIssue("settings");
    } catch (error) {
      if (requestRevision === settingsRequestRef.current) reportBackgroundIssue("settings", error, "刷新全局设置");
    }
  }, [clearBackgroundIssue, reportBackgroundIssue]);

  const refreshTasks = useCallback(async () => {
    const requestRevision = ++taskCenterRequestRef.current;
    try {
      const result = await getTaskCenter();
      if (requestRevision > taskCenterAppliedRef.current
        && attentionVersionsRef.current.acceptSnapshot("tasks", result.revision)) {
        taskCenterAppliedRef.current = requestRevision;
        setTaskEntries(result.entries);
        if (attentionVersionsRef.current.acceptCounts(result.revision)) {
          setUnreadTaskCount(result.unreadCount);
          setNodeUnreadCounts(result.nodeUnreadCounts);
        }
        setTaskPolicy(result.policy);
        clearBackgroundIssue("tasks");
      }
    } catch (error) {
      if (requestRevision > taskCenterAppliedRef.current) {
        reportBackgroundIssue("tasks", error, "刷新任务中心");
      }
    }
  }, [clearBackgroundIssue, reportBackgroundIssue]);

  const applyAttentionUpdate = useCallback((update: ConversationAttentionUpdate | null) => {
    if (!update) return; // Older Control Plane releases return 204; SSE remains the fallback.
    const versions = attentionVersionsRef.current;
    versions.record(update);
    if (versions.acceptCounts(update.revision)) {
      setUnreadTaskCount(update.unreadCount);
      setNodeUnreadCounts(update.nodeUnreadCounts);
    }
    setConversations((current) => versions.patchConversations(current));
    setTaskEntries((current) => versions.patchTasks(current));
  }, []);

  const readConversation = useCallback((conversationId: string, minimumRevision = 0): Promise<void> => {
    const pending = pendingReadsRef.current.get(conversationId);
    if (pending) {
      pending.minimumRevision = Math.max(pending.minimumRevision, minimumRevision);
      return pending.promise;
    }
    const state = { promise: Promise.resolve(), minimumRevision };
    const send = async () => {
      let result: ConversationAttentionUpdate | null;
      do {
        result = await markConversationRead(conversationId);
        applyAttentionUpdate(result);
        // A new reminder may arrive after the server processed a still-pending
        // read. Only that newer event requires another read request.
      } while (result && result.revision < state.minimumRevision);
    };
    state.promise = send()
      .finally(() => pendingReadsRef.current.delete(conversationId));
    pendingReadsRef.current.set(conversationId, state);
    return state.promise;
  }, [applyAttentionUpdate]);

  const refreshAll = useCallback(() => {
    void refreshNodes();
    void refreshConversations();
    void refreshDetail();
    void refreshApprovals();
    void refreshTasks();
  }, [refreshNodes, refreshConversations, refreshDetail, refreshApprovals, refreshTasks]);

  useEffect(() => {
    if (primaryView === "tasks") void refreshTasks();
  }, [primaryView, refreshTasks]);

  const searchQuickConversations = useCallback(async (query: string) => {
    const requestRevision = ++quickSearchRequestRef.current;
    setQuickError(null);
    const keyword = query.trim();
    if (!keyword) {
      setQuickConversations([]);
      setQuickLoading(false);
      return;
    }
    setQuickLoading(true);
    try {
      const result = await listConversations({ query: keyword, limit: 10, includeTotal: false });
      if (requestRevision === quickSearchRequestRef.current) setQuickConversations(result.data);
    } catch (reason) {
      if (requestRevision === quickSearchRequestRef.current) setQuickError(formatErrorMessage(reason, "搜索节点和会话"));
    } finally {
      if (requestRevision === quickSearchRequestRef.current) setQuickLoading(false);
    }
  }, []);

  const openQuickSwitcher = useCallback(() => {
    quickSearchRequestRef.current += 1;
    setOverlay("switcher");
    setQuickLoading(false);
    setQuickError(null);
    setQuickConversations([]);
  }, []);

  useEffect(() => {
    void refreshNodes();
    void refreshApprovals();
    void refreshSettings();
    void refreshTasks();
  }, [refreshApprovals, refreshNodes, refreshSettings, refreshTasks]);

  useEffect(() => {
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") refreshAll();
    };
    const interval = window.setInterval(
      refreshWhenVisible,
      streamConnected ? connectedSafetySyncIntervalMs : disconnectedFallbackSyncIntervalMs,
    );
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [refreshAll, streamConnected]);

  useEffect(() => {
    if (nodes.length === 0) return;
    if (!selectedNodeId || !nodes.some((node) => node.id === selectedNodeId)) {
      commitSelectedNode(nodes[0].id);
      commitSelectedConversation(null);
      setDetail(null);
      commitDraftRequestId(newDraftRequestId());
      setHistoryCollapsed(false);
      setMobilePane("conversations");
    }
  }, [nodes, selectedNodeId, commitSelectedNode, commitSelectedConversation, commitDraftRequestId]);

  useEffect(() => sessionStoreValue(selectedNodeStorageKey, selectedNodeId), [selectedNodeId]);
  useEffect(() => sessionStoreValue(selectedConversationStorageKey, selectedConversationId), [selectedConversationId]);
  useEffect(() => {
    if (selectedNodeId) sessionStoreValue(nodeConversationStorageKey(selectedNodeId), selectedConversationId);
  }, [selectedConversationId, selectedNodeId]);
  useEffect(() => sessionStoreValue(draftRequestStorageKey, draftRequestId), [draftRequestId]);
  useEffect(() => storeValue(nodesCollapsedStorageKey, String(nodesCollapsed)), [nodesCollapsed]);
  useEffect(() => storeValue(historyCollapsedStorageKey, String(historyCollapsed)), [historyCollapsed]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLocaleLowerCase() === "k") {
        event.preventDefault();
        if (overlay === "switcher") setOverlay(null);
        else openQuickSwitcher();
      } else if (event.key === "Escape" && overlay !== null) {
        setOverlay(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [openQuickSwitcher, overlay]);

  useEffect(() => {
    conversationSearchRef.current = conversationSearch;
    conversationFilterRef.current = conversationFilter;
    conversationNextCursorRef.current = null;
    setConversationNextCursor(null);
    if (!selectedNodeId) {
      setConversations([]);
      setConversationTotal(0);
      setConversationLoading(false);
      return;
    }
    setConversationLoading(true);
    const timer = window.setTimeout(() => {
      void refreshConversations({ mode: "replace", query: conversationSearch, filter: conversationFilter });
    }, conversationSearch.trim() ? 200 : 0);
    return () => window.clearTimeout(timer);
  }, [conversationFilter, conversationSearch, refreshConversations, selectedNodeId]);

  useEffect(() => {
    if (!selectedConversationId) {
      setDetail(null);
      return;
    }
    void refreshDetail();
  }, [selectedConversationId, refreshDetail]);

  useEffect(() => {
    let lastPresence = "";
    let resizeTimer: number | null = null;
    const report = (force = false) => {
      const context = presenceContextRef.current;
      const pageIsVisible = document.visibilityState === "visible";
      const conversationId = visibleConversationId(context);
      if (conversationId !== lastVisibleConversationIdRef.current) {
        lastVisibleConversationIdRef.current = conversationId;
        if (conversationId) void readConversation(conversationId).catch(() => undefined);
      }
      const signature = `${conversationId ?? ""}:${pageIsVisible}`;
      if (!force && signature === lastPresence) return;
      lastPresence = signature;
      void updatePresence(browserSessionId, conversationId, pageIsVisible).catch(() => undefined);
    };
    const onVisibilityChange = () => report(true);
    const onResize = () => {
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        resizeTimer = null;
        report(false);
      }, 300);
    };
    presenceReporterRef.current = report;
    report(true);
    const interval = window.setInterval(() => report(true), presenceHeartbeatIntervalMs);
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("resize", onResize);
    return () => {
      presenceReporterRef.current = () => undefined;
      window.clearInterval(interval);
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("resize", onResize);
      void updatePresence(browserSessionId, presenceContextRef.current.selectedConversationId, false).catch(() => undefined);
    };
  }, [browserSessionId, readConversation]);

  useEffect(() => {
    presenceReporterRef.current(false);
  }, [mobilePane, overlay, primaryView, selectedConversationId]);

  useEffect(() => {
    const storedRevision = Number(storedValue(streamRevisionStorageKey) ?? 0);
    const source = new EventSource(streamUrl(Number.isSafeInteger(storedRevision) ? storedRevision : 0), { withCredentials: true });
    const refreshScheduler = new RefreshScheduler();
    let hasBeenReady = false;
    let conversationOrderChanged = false;
    const refreshConversationList = () => {
      const mode = conversationOrderChanged ? "replace" : "refresh";
      conversationOrderChanged = false;
      void refreshConversations({ mode });
    };
    const schedule = (key: string, callback: () => void, delay: number) => {
      refreshScheduler.schedule(key, callback, delay);
    };
    source.addEventListener("ready", () => {
      setStreamConnected(true);
      window.dispatchEvent(new CustomEvent("controller-center:side-chat"));
      if (hasBeenReady) schedule("all", refreshAll, 100);
      hasBeenReady = true;
    });
    source.onerror = () => setStreamConnected(false);
    source.addEventListener("side-chat", (event) => {
      try {
        const detail: unknown = JSON.parse((event as MessageEvent<string>).data);
        window.dispatchEvent(new CustomEvent("controller-center:side-chat", { detail }));
      } catch { /* An invalid transient event does not affect the main stream. */ }
    });
    source.addEventListener("update", (event) => {
      const message = event as MessageEvent<string>;
      try {
        const data = JSON.parse(message.data) as {
          revision?: number;
          type?: string;
          resourceId?: string | null;
          conversationId?: string | null;
        };
        if (typeof data.revision === "number") storeValue(streamRevisionStorageKey, String(data.revision));
        if (typeof data.type !== "string") {
          schedule("all", refreshAll, 1_000);
          return;
        }
        const conversationId = data.conversationId
          ?? (data.type.startsWith("conversation.") ? data.resourceId : null);
        const selectedConversationAffected = !conversationId || conversationId === selectedConversationIdRef.current;
        if (["node.deleted", "node.runtime-removed", "node.runtime-restored"].includes(data.type)) {
          schedule("all", refreshAll, 250);
        } else if (data.type.startsWith("node.")) {
          schedule("nodes", () => void refreshNodes(), 250);
        } else if (data.type.startsWith("workspace-file-history.")) {
          window.dispatchEvent(new CustomEvent("controller-center:workspace-file-history", { detail: { conversationId } }));
        } else if (data.type.startsWith("workspace.")) {
          schedule("nodes", () => void refreshNodes(), 400);
        } else if (data.type.startsWith("conversation.")) {
          schedule("conversations", refreshConversationList, 400);
          if (["conversation.updated", "conversation.deleted", "conversation.compaction"].includes(data.type)) {
            schedule("tasks", () => void refreshTasks(), 400);
          }
          if (selectedConversationAffected) schedule("detail", () => void refreshDetail(), 400);
        } else if (data.type.startsWith("usage.")) {
          if (selectedConversationAffected) schedule("detail", () => void refreshDetail(), 400);
        } else if (data.type.startsWith("message.")) {
          if (selectedConversationAffected) schedule("detail", () => void refreshDetail(), 500);
          schedule("conversations", refreshConversationList, 1_500);
        } else if (data.type.startsWith("run.") || data.type === "agent.error") {
          if (data.type !== "run.progress" || presenceContextRef.current.primaryView === "tasks") {
            schedule("tasks", () => void refreshTasks(), data.type === "run.progress" ? 1_500 : 500);
          }
          if (selectedConversationAffected) schedule("detail", () => void refreshDetail(), 500);
          schedule("conversations", refreshConversationList, 1_000);
        } else if (data.type.startsWith("approval.")) {
          schedule("tasks", () => void refreshTasks(), 300);
          schedule("conversations", refreshConversationList, 300);
          schedule("approvals", () => void refreshApprovals(), 300);
          if (selectedConversationAffected) schedule("detail", () => void refreshDetail(), 500);
        } else if (data.type.startsWith("notification.")) {
          const delay = data.type === "notification.updated" ? 100 : 300;
          schedule("tasks", () => void refreshTasks(), delay);
          conversationOrderChanged = true;
          schedule("conversations", refreshConversationList, delay);
          if ((data.type === "notification.created" || data.type === "notification.unread") && conversationId
            && conversationId === visibleConversationId(presenceContextRef.current)) {
            void readConversation(conversationId, data.revision ?? 0).catch(() => undefined);
          }
        } else if (data.type.startsWith("settings.")) {
          schedule("settings", () => void refreshSettings(), 300);
        } else if (data.type.startsWith("enrollment.")) {
          schedule("nodes", () => void refreshNodes(), 500);
        } else if (!data.type.startsWith("command.")) {
          schedule("all", refreshAll, 1_000);
        }
      } catch {
        schedule("all", refreshAll, 1_000);
      }
    });
    return () => {
      refreshScheduler.cancelAll();
      source.close();
    };
  }, [readConversation, refreshAll, refreshApprovals, refreshConversations, refreshDetail, refreshNodes, refreshSettings, refreshTasks]);

  const beginNewConversation = useCallback(() => {
    setChatOrigin("nodes");
    commitSelectedConversation(null);
    setDetail(null);
    commitDraftRequestId(newDraftRequestId());
    setPrimaryView("workspace");
    setMobilePane("chat");
  }, [commitDraftRequestId, commitSelectedConversation]);

  const openNewConversation = useCallback(() => {
    if (selectedConversationIdRef.current) {
      beginNewConversation();
    } else {
      setChatOrigin("nodes");
      setPrimaryView("workspace");
      setMobilePane("chat");
      const input = document.querySelector<HTMLTextAreaElement>(".composer textarea:enabled");
      if (input && (mobilePane === "chat" || window.innerWidth > mobileLayoutMaxWidth)) {
        input.focus({ preventScroll: true });
        return;
      }
    }
    composerFocusRequested.current = true;
  }, [beginNewConversation, mobilePane]);

  const selectNode = useCallback((node: NodeRecord, openChat = false) => {
    setChatOrigin("nodes");
    const nodeChanged = selectedNodeIdRef.current !== node.id;
    if (!nodeChanged) {
      setPrimaryView("workspace");
      if (selectedConversationIdRef.current) {
        setMobilePane("chat");
      } else {
        setHistoryCollapsed(false);
        setMobilePane("conversations");
      }
      setOverlay(null);
      return;
    }
    conversationSearchRef.current = "";
    conversationFilterRef.current = "all";
    setConversationSearch("");
    setConversationFilter("all");
    const rememberedConversationId = sessionStoredValue(nodeConversationStorageKey(node.id));
    commitSelectedNode(node.id);
    commitSelectedConversation(rememberedConversationId);
    composerFocusRequested.current = true;
    setConversations([]);
    setDetail(null);
    commitDraftRequestId(newDraftRequestId());
    setPrimaryView("workspace");
    if (rememberedConversationId || openChat) {
      setMobilePane("chat");
    } else {
      setHistoryCollapsed(false);
      setMobilePane("conversations");
    }
    setOverlay(null);
  }, [commitDraftRequestId, commitSelectedConversation, commitSelectedNode]);

  const selectConversation = useCallback((conversation: Conversation, location?: { detail: ConversationDetail; messageId: string }) => {
    setChatOrigin("nodes");
    if (selectedNodeIdRef.current !== conversation.nodeId) {
      conversationSearchRef.current = "";
      conversationFilterRef.current = "all";
      setConversationSearch("");
      setConversationFilter("all");
      commitSelectedNode(conversation.nodeId);
      setConversations([]);
    }
    commitSelectedConversation(conversation.id);
    composerFocusRequested.current = !location;
    setDetail(location?.detail ?? null);
    if (location) {
      commitViewingHistoricalMessages(true);
      setSourceMessageId(location.messageId);
    }
    setPrimaryView("workspace");
    setMobilePane("chat");
    setOverlay(null);
    void refreshDetail();
  }, [commitSelectedConversation, commitSelectedNode, commitViewingHistoricalMessages, refreshDetail]);

  const openTerminalFromNode = useCallback(async (nodeId: string, session: TerminalSessionView) => {
    if (!session.conversationId || session.conversationTitle === null) { openNodeTerminal(nodeId, session.workspaceId, session.id); return; }
    const { conversation } = await getConversation(session.conversationId, { messageLimit: 1 });
    if (conversation.nodeId !== nodeId) throw new Error("终端关联的对话已换节点");
    if (selectedConversationIdRef.current !== conversation.id) selectConversation(conversation);
    else { setPrimaryView("workspace"); setMobilePane("chat"); setOverlay(null); }
    composerFocusRequested.current = false;
    setOpenTerminals((current) => ({ ...current, [conversation.id]: { sessionId: session.id, key: newDraftRequestId() } }));
  }, [selectConversation]);

  async function openKnowledgeSource(conversationId: string, messageId: string): Promise<void> {
    const located = await getConversation(conversationId, { aroundMessage: messageId });
    if (presenceContextRef.current.primaryView !== "knowledge") return;
    const found = located.messages.some((message) => message.id === messageId && (message.content.trim() || message.attachmentIds.length));
    selectConversation(located.conversation, found ? { detail: located, messageId } : undefined);
    setChatOrigin("knowledge");
  }

  function toggleConversationTerminal(): void {
    if (!selectedConversationId) return;
    const conversationId = selectedConversationId;
    const key = newDraftRequestId();
    setOpenTerminals((current) => {
      if (!current[conversationId]) return { ...current, [conversationId]: { sessionId: null, key } };
      const next = { ...current }; delete next[conversationId]; return next;
    });
  }

  function rememberTerminalSession(key: string, sessionId: string): void {
    if (!selectedConversationId) return;
    const conversationId = selectedConversationId;
    setOpenTerminals((current) => {
      const selection = current[conversationId];
      return selection?.key === key && selection.sessionId !== sessionId ? { ...current, [conversationId]: { key, sessionId } } : current;
    });
  }

  useEffect(() => {
    // Loading a conversation can take long enough for the user to focus another control.
    const cancelComposerFocus = () => { composerFocusRequested.current = false; };
    document.addEventListener("focusin", cancelComposerFocus);
    return () => document.removeEventListener("focusin", cancelComposerFocus);
  }, []);

  const keyboardSelection = useRef<"node" | "conversation" | null>(null);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (primaryView !== "workspace" || overlay || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      const primaryModifier = navigationModifier === "Meta" ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      if (!primaryModifier || !event.shiftKey || event.altKey) return;
      const newConversation = event.key === "Enter";
      const horizontal = event.key === "ArrowLeft" || event.key === "ArrowRight";
      const vertical = event.key === "ArrowUp" || event.key === "ArrowDown";
      if (!newConversation && !horizontal && !vertical) return;
      const target = event.target;
      const inComposer = target instanceof HTMLTextAreaElement && target.matches(".composer textarea");
      if ((target instanceof HTMLElement && target.isContentEditable)
        || (!inComposer && target instanceof Element && target.closest("input, textarea, select, [role='textbox'], [role='menu']"))
        || document.querySelector("[aria-modal='true']")) return;

      if (newConversation) {
        if (!selectedNode) return;
        event.preventDefault();
        if (!event.repeat) openNewConversation();
        return;
      }
      if (event.repeat) return;
      event.preventDefault();
      const forward = event.key === "ArrowRight" || event.key === "ArrowDown";
      if (horizontal) {
        const index = nodes.findIndex((node) => node.id === selectedNodeIdRef.current);
        const next = nodes[index === -1 ? (forward ? 0 : nodes.length - 1) : index + (forward ? 1 : -1)];
        if (!next) return;
        keyboardSelection.current = "node";
        selectNode(next, true);
      } else if (selectedNodeId === selectedNodeIdRef.current) {
        const index = conversations.findIndex((conversation) => conversation.id === selectedConversationIdRef.current);
        const next = conversations[index === -1 ? (forward ? 0 : conversations.length - 1) : index + (forward ? 1 : -1)];
        if (!next) return;
        keyboardSelection.current = "conversation";
        selectConversation(next);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [conversations, nodes, openNewConversation, overlay, primaryView, selectConversation, selectNode, selectedNode, selectedNodeId]);

  useEffect(() => {
    const kind = keyboardSelection.current;
    keyboardSelection.current = null;
    if (kind) document.querySelector(`.${kind}-card.selected`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selectedNodeId, selectedConversationId]);

  async function removeConversation(conversation: Conversation): Promise<void> {
    await deleteConversation(conversation.id);
    setConversations((current) => current.filter((candidate) => candidate.id !== conversation.id));
    setConversationTotal((current) => Math.max(0, current - 1));
    if (selectedConversationIdRef.current === conversation.id) beginNewConversation();
  }

  function conversationStarted(conversation: Conversation, run: Run, originatingDraftRequestId: string) {
    const matchesSearch = !conversationSearchRef.current.trim()
      || conversation.title.toLocaleLowerCase().includes(conversationSearchRef.current.trim().toLocaleLowerCase());
    const matchesFilter = conversationFilterRef.current === "all" || conversationFilterRef.current === "active";
    if (matchesSearch && matchesFilter) {
      setConversations((current) => limitConversationCache([conversation, ...current.filter((candidate) => candidate.id !== conversation.id)]));
      setConversationTotal((current) => current + 1);
    }
    if (selectedConversationIdRef.current !== null || draftRequestIdRef.current !== originatingDraftRequestId) return;
    commitSelectedConversation(conversation.id);
    setDetail({
      conversation,
      runs: [run],
      messages: [],
      messagePage: { hasMore: false, before: null },
      attachments: [],
      approvals: [],
    });
    commitDraftRequestId(newDraftRequestId());
    setMobilePane("chat");
  }

  async function changeConversation(conversation: Conversation, input: { title?: string; pinned?: boolean }): Promise<void> {
    const updated = await updateConversation(conversation.id, input);
    setConversations((current) => limitConversationCache(current.map((candidate) => candidate.id === updated.id ? updated : candidate)));
    setDetail((current) => current?.conversation.id === updated.id ? { ...current, conversation: updated } : current);
    void refreshConversations({ mode: "replace" });
  }

  function compactionAccepted(conversationId: string, compaction: ConversationCompaction): void {
    if (selectedConversationIdRef.current === conversationId) {
      conversationDetailAppliedRef.current = conversationDetailRequestRef.current;
      setDetail((current) => {
        if (current?.conversation.id !== conversationId) return current;
        const reported = current.conversation.compaction;
        if (reported && (reported.id === compaction.id || reported.requestedAt > compaction.requestedAt)) return current;
        return { ...current, conversation: { ...current.conversation, compaction } };
      });
      void refreshDetail();
    }
    void refreshTasks();
  }

  function openTask(entry: TaskCenterEntry): void {
    const node = nodes.find((candidate) => candidate.id === entry.nodeId);
    if (node && selectedNodeIdRef.current !== node.id) {
      conversationSearchRef.current = "";
      conversationFilterRef.current = "all";
      setConversationSearch("");
      setConversationFilter("all");
      commitSelectedNode(node.id);
      setConversations([]);
    }
    commitSelectedConversation(entry.conversationId);
    composerFocusRequested.current = true;
    setDetail(null);
    setMobilePane("chat");
    setChatOrigin("tasks");
    setPrimaryView("workspace");
    void refreshDetail();
  }

  const onlineNodeCount = nodes.filter((node) => node.status === "online").length;
  const nodeCompactionCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const entry of taskEntries) {
      if (entry.compactionId && activeTaskStatuses.has(entry.status)) {
        counts.set(entry.nodeId, (counts.get(entry.nodeId) ?? 0) + 1);
      }
    }
    return counts;
  }, [taskEntries]);

  return (
    <div className="app-root">
      {backgroundIssue && <div className="connection-banner" role="status">
        <span>{backgroundIssue.message}</span>
        <button className="connection-retry" type="button" onClick={refreshAll}>立即重试</button>
        <button className="error-notice-close" type="button" aria-label="关闭错误提示" title="关闭" onClick={dismissBackgroundIssues}>×</button>
      </div>}
      <div className={`layout mobile-${mobilePane} ${primaryView === "tasks" ? "task-center-active" : ""} ${primaryView === "knowledge" ? "knowledge-active" : ""} ${nodesCollapsed ? "nodes-collapsed" : ""} ${historyCollapsed ? "history-collapsed" : ""}`}>
        <NodePanel
          nodes={nodes}
          selectedId={selectedNodeId}
          onSelect={selectNode}
          onRenamed={(updated) => setNodes((current) => current.map((node) => node.id === updated.id ? updated : node))}
          collapsed={nodesCollapsed}
          onToggleCollapsed={() => setNodesCollapsed((current) => !current)}
          nodeUnreadCounts={nodeUnreadCounts}
          nodeCompactionCounts={nodeCompactionCounts}
          unreadCount={unreadTaskCount}
          taskCenterActive={primaryView === "tasks"}
          knowledgeActive={primaryView === "knowledge"}
          onOpenSwitcher={openQuickSwitcher}
          onOpenTasks={() => { setOverlay(null); setPrimaryView("tasks"); }}
          onOpenKnowledge={() => { setOverlay(null); setPrimaryView("knowledge"); }}
          onOpenSettings={() => setOverlay("settings")}
          toolWorkspace={toolWorkspace}
          onOpenTerminal={openTerminalFromNode}
          onCloseMobile={() => setMobilePane("chat")}
          quotaAlerts={quotaAlerts}
          reconnects={reconnects}
          onQuota={recordQuota}
        />
        <ConversationPanel
          node={selectedNode}
          conversations={conversations}
          pendingApprovals={pendingApprovals}
          selectedId={selectedConversationId}
          onSelect={selectConversation}
          onNew={openNewConversation}
          onDelete={removeConversation}
          onUpdate={changeConversation}
          onMarkUnread={async (conversation) => {
            if (conversation.id === selectedConversationIdRef.current) return;
            applyAttentionUpdate(await markConversationUnread(conversation.id));
          }}
          onBack={() => setMobilePane("chat")}
          onSwitchNode={() => setMobilePane("nodes")}
          collapsed={historyCollapsed}
          onToggleCollapsed={() => setHistoryCollapsed((current) => !current)}
          query={conversationSearch}
          onQueryChange={setConversationSearch}
          filter={conversationFilter}
          onFilterChange={setConversationFilter}
          total={conversationTotal}
          loading={conversationLoading}
          hasMore={Boolean(conversationNextCursor) && conversations.length < conversationCacheLimit}
          cacheLimited={conversationTotal > conversations.length && conversations.length >= conversationCacheLimit}
          onLoadMore={() => void refreshConversations({ mode: "append" })}
        />
        <button
          type="button"
          className="mobile-history-backdrop"
          aria-label={mobilePane === "nodes" ? "关闭节点列表" : "关闭历史会话"}
          onClick={() => setMobilePane("chat")}
        />
        {/* Stays mounted while hidden so its filters and selection survive switching views. */}
        <TaskCenterPage
          hidden={primaryView !== "tasks"}
          entries={taskEntries}
          nodes={nodes}
          unreadCount={unreadTaskCount}
          policy={taskPolicy}
          onBack={() => setPrimaryView("workspace")}
          onOpen={openTask}
          onMarkAllRead={async () => { applyAttentionUpdate(await markAllNotificationsRead()); }}
          onRetry={async (entry, allowWorkspaceConcurrency) => {
            if (!entry.runId) return;
            await retryRun(entry.runId, allowWorkspaceConcurrency);
            refreshAll();
          }}
          onClear={async (conversationIds) => {
            const result = await clearTaskCenter(conversationIds);
            // Only the counts apply: the read-all patch would also mark entries that were kept.
            if (attentionVersionsRef.current.acceptCounts(result.revision)) {
              setUnreadTaskCount(result.unreadCount);
              setNodeUnreadCounts(result.nodeUnreadCounts);
            }
            await refreshTasks();
            return result.cleared;
          }}
        />
        <KnowledgePage hidden={primaryView !== "knowledge"} makeId={newDraftRequestId}
          onBack={() => setPrimaryView("workspace")} onOpenSource={openKnowledgeSource}
          renderMarkdown={(body) => <MarkdownContent>{body}</MarkdownContent>} />
        {primaryView === "workspace" && <ChatPanel
          key={selectedConversationId ? `${selectedConversationId}:${detail?.conversation.id === selectedConversationId ? "ready" : "loading"}` : `draft:${draftRequestId}`}
          detail={detail}
          node={selectedNode}
          pendingApprovals={pendingApprovals}
          onRefresh={refreshAll}
          onCompactionAccepted={compactionAccepted}
          onLoadEarlier={loadEarlierMessages}
          onReturnLatest={returnToLatestMessages}
          onNavigateUserDialogue={navigateUserDialogue}
          sourceMessageId={sourceMessageId}
          onSourceMessageLocated={() => setSourceMessageId(null)}
          viewingHistoricalMessages={viewingHistoricalMessages}
          onBack={() => setMobilePane("conversations")}
          onNew={openNewConversation}
          onOpenNodes={() => setMobilePane("nodes")}
          onWorkspaceChange={setShownDraftWorkspace}
          draftRequestId={draftRequestId}
          isDraft={selectedConversationId === null}
          composerFocusRequested={composerFocusRequested}
          composerFocusAllowed={overlay === null && (mobilePane === "chat" || window.innerWidth > mobileLayoutMaxWidth)}
          onConversationStarted={conversationStarted}
          terminalSelection={selectedConversationId && (window.innerWidth > mobileLayoutMaxWidth || mobilePane === "chat") ? openTerminals[selectedConversationId] ?? null : null}
          onToggleTerminal={toggleConversationTerminal}
          onTerminalSession={rememberTerminalSession}
          settings={settings}
        />}
      </div>
      <nav className="mobile-toolbar" aria-label="移动端主导航">
        <button
          className={primaryView === "workspace" && overlay === null ? "active" : ""}
          type="button"
          aria-label={`节点与会话，${onlineNodeCount} 个在线，共 ${nodes.length} 个节点`}
          aria-current={primaryView === "workspace" && overlay === null ? "page" : undefined}
          onClick={() => {
            // The node tab holds the conversation; tapping it again toggles the node drawer.
            setChatOrigin("nodes");
            if (primaryView === "workspace" && overlay === null) setMobilePane((current) => current === "nodes" ? "chat" : "nodes");
            else { setOverlay(null); setPrimaryView("workspace"); }
          }}
        >
          <NodesIcon />
          <span className="mobile-nav-label">节点<small title={`${onlineNodeCount} 个在线，共 ${nodes.length} 个节点`}>{onlineNodeCount}/{nodes.length}</small></span>
        </button>
        <button
          className={primaryView === "tasks" ? "active" : ""}
          type="button"
          aria-label="消息中心"
          aria-current={primaryView === "tasks" ? "page" : undefined}
          onClick={() => { setOverlay(null); setPrimaryView("tasks"); }}
        >
          <BellIcon /><span>消息</span>{unreadTaskCount > 0 && <b>{unreadTaskCount > 99 ? "99+" : unreadTaskCount}</b>}
        </button>
        <button className={primaryView === "knowledge" ? "active" : ""} type="button" aria-label="知识库"
          aria-current={primaryView === "knowledge" ? "page" : undefined}
          onClick={() => { setOverlay(null); setPrimaryView("knowledge"); }}><FilesIcon /><span>知识库</span></button>
        <button className={overlay === "switcher" ? "active" : ""} type="button" aria-label="快速切换" onClick={openQuickSwitcher}>
          <SearchIcon /><span>搜索</span>
        </button>
        <button className={overlay === "settings" ? "active" : ""} type="button" aria-label="设置" onClick={() => setOverlay("settings")}>
          <SettingsIcon /><span>设置</span>
        </button>
      </nav>
      {exitArmed && <div className="back-exit-toast" role="status">再按一次返回将离开控制中心</div>}
      {overlay === "settings" && <SettingsPanel settings={settings} nodes={nodes} removedRuntimes={removedRuntimes} selectedNodeId={selectedNodeId} onClose={() => setOverlay(null)} onSaved={setSettings} onNodesChanged={refreshNodes} onLogout={onLogout} />}
      {overlay === "switcher" && <QuickSwitcher
        nodes={nodes}
        conversations={quickConversations}
        loading={quickLoading}
        error={quickError}
        onClose={() => setOverlay(null)}
        onSearch={searchQuickConversations}
        onNode={(node) => {
          selectNode(node);
          setOverlay(null);
        }}
        onConversation={selectConversation}
      />}
    </div>
  );
}

function LoginScreen({ initialError, onAuthenticated, onRetry }: {
  initialError?: string | null;
  onAuthenticated: () => void;
  onRetry: () => void;
}) {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(initialError ?? null);

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (!token.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await loginAdmin(token.trim());
      setToken("");
      onAuthenticated();
    } catch (reason) {
      setError(formatErrorMessage(reason, "登录"));
    } finally {
      setBusy(false);
    }
  }

  return <main className="login-page">
    <section className="login-card">
      <div className="login-brand"><span>CC</span><div><strong>Controller Center</strong><small>集中调度你的 Codex / Claude 节点</small></div></div>
      <div className="login-copy"><span>ADMIN ACCESS</span><h1>登录控制中心</h1><p>输入部署机器上保存的管理员 Token。验证通过后，浏览器只保存安全会话 Cookie，不保存原始 Token。</p></div>
      <form onSubmit={(event) => void submit(event)}>
        <label><span>管理员 Token</span><input type="password" value={token} onChange={(event) => setToken(event.target.value)} placeholder="cca_…" autoComplete="current-password" autoFocus /></label>
        {error && <div className="login-error"><span>{error}</span>{initialError && <button type="button" onClick={onRetry}>重试连接</button>}</div>}
        <button className="primary-button" disabled={busy || !token.trim()}>{busy ? "正在验证…" : "进入控制中心"}</button>
      </form>
      <footer>管理员 Token 可在控制中心服务器本机通过管理命令查询。</footer>
    </section>
  </main>;
}

export function App() {
  const [state, setState] = useState<"loading" | "authenticated" | "anonymous" | "error">("loading");
  const [error, setError] = useState<string | null>(null);

  const checkSession = useCallback(async () => {
    setState("loading");
    setError(null);
    try {
      const session = await getAuthSession();
      setState(session.authenticated ? "authenticated" : "anonymous");
    } catch (reason) {
      setError(formatErrorMessage(reason, "检查登录状态"));
      setState("error");
    }
  }, []);

  useEffect(() => { void checkSession(); }, [checkSession]);
  useEffect(() => {
    const unauthorized = () => setState("anonymous");
    window.addEventListener("controller-center:unauthorized", unauthorized);
    return () => window.removeEventListener("controller-center:unauthorized", unauthorized);
  }, []);

  if (state === "loading") return <main className="auth-loading"><span /><strong>正在连接控制中心…</strong></main>;
  if (state !== "authenticated") {
    return <LoginScreen
      initialError={state === "error" ? error : null}
      onRetry={() => void checkSession()}
      onAuthenticated={() => setState("authenticated")}
    />;
  }
  const nodeToolRoute = /^\/nodes\/([^/]+)\/(terminal|files)\/?$/u.exec(window.location.pathname);
  if (nodeToolRoute) {
    try { return <Suspense fallback={<main className="auth-loading">正在加载节点工具…</main>}><NodeToolsPage nodeId={decodeURIComponent(nodeToolRoute[1]!)} mode={nodeToolRoute[2] as "terminal" | "files"} /></Suspense>; }
    catch { return <main>节点工具地址无效</main>; }
  }
  if (/^\/workspace-files\/opening\/?$/u.test(window.location.pathname)) return <WorkspaceFileOpeningPage />;
  const workspaceFileRoute = /^\/workspace-files\/([^/]+)\/?$/u.exec(window.location.pathname);
  if (workspaceFileRoute) {
    try {
      return <WorkspaceFilePage fileId={decodeURIComponent(workspaceFileRoute[1]!)} />;
    } catch {
      return <main className="workspace-file-page"><div className="workspace-file-error">文件预览地址无效</div></main>;
    }
  }
  return <AuthenticatedApp onLogout={async () => {
    await logoutAdmin();
    setState("anonymous");
  }} />;
}
