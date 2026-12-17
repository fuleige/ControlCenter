import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { accessSync, constants, existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import WebSocket from "ws";
import {
  CONTROL_PROTOCOL_VERSION,
  TERMINAL_PTY_CAPABILITY,
  TERMINAL_WORKSPACE_CAPABILITY,
  TERMINAL_SESSION_CAPABILITY,
  NODE_FILES_CAPABILITY,
  NODE_FILES_DIRECT_CAPABILITY,
  NODE_FILES_MKDIR_CAPABILITY,
  NODE_FILES_DELETE_CAPABILITY,
  WORKSPACE_FILE_READ_CAPABILITY,
  FAST_MODE_CAPABILITY,
  ATTACHMENT_CONTEXT_CAPABILITY,
  CODEX_SIDE_CHAT_CAPABILITY,
  QUOTA_READ_CAPABILITY,
  QUOTA_RESET_CAPABILITY,
  isRecord,
  parseControlMessage,
  toJsonValue,
  type AgentCommandAckMessage,
  type AgentToControlMessage,
  type AttachmentDescriptor,
  type ControlCommand,
  type DurableAgentPayload,
  type JsonValue,
  type ManagedWorkspaceDescriptor,
  type ModelDescriptor,
  type ReasoningEffort,
  type RunErrorCode,
  type RuntimeQuotaReport,
  type RunProgressPhase,
  type WorkspaceDescriptor,
} from "@controller-center/protocol";
import {
  AppServerClient,
  AppServerRpcError,
  classifyAppServerError,
  parseThreadTokenUsage,
  threadStartSecurity,
  turnSandboxPolicy,
  type AppServerNotification,
  type AppServerRequest,
  type RpcRequestId,
} from "./app-server-client.js";
import { ClaudeCodeClient, classifyClaudeCodeError, type RuntimeClient } from "./claude-code-client.js";
import { NodeTerminals } from "./node-terminals.js";
import { NodeFiles } from "./node-files.js";
import { loadConfig } from "./config.js";
import { formatErrorChain, hasProxyEnvironment, OutboundNetwork } from "./outbound-network.js";
import { AgentStateStore } from "./state-store.js";
import { readWorkspaceFile } from "./workspace-files.js";
import { agentPackageVersion, requireAgentPackageRuntime } from "./package-runtime.js";
import { MODEL_CACHE_SCHEMA_VERSION, parseCachedModelCatalog, parseModelCatalog, turnServiceTier } from "./model-catalog.js";
import { OutputSpeedTracker } from "./output-speed.js";
import { quotaErrorMessage, readRuntimeQuota, resetRuntimeQuota } from "./runtime-quota.js";
import { cleanupAttachmentCache, prepareAttachmentInputs } from "./attachment-inputs.js";
import { LocalAgentMaintenance } from "./agent-maintenance.js";
import { SideChats, supportsSideChats } from "./side-chats.js";

requireAgentPackageRuntime();

const AGENT_VERSION = agentPackageVersion();

interface ActiveRun {
  conversationId: string;
  runId: string;
  workspaceId: string;
  workspacePath: string;
  threadId: string;
  turnId: string;
  lastProgressPhase?: string;
  lastProgressLabel?: string;
  lastError?: { code: RunErrorCode; message: string };
}

interface ActiveCompaction {
  compactionId: string;
  conversationId: string;
  threadId: string;
  turnId?: string;
  beforeContextTokens?: number;
  lastError?: { code: RunErrorCode; message: string };
}

interface BufferedAssistantMessage {
  messageId: string;
  itemId: string;
  conversationId: string;
  runId: string;
  content: string;
  revision: number;
  timer: NodeJS.Timeout | null;
  complete: boolean;
  outputSpeed?: OutputSpeedTracker;
}

interface PendingApproval {
  requestId: RpcRequestId;
  method: string;
  conversationId: string;
  runId?: string;
}

interface ThreadResult {
  thread?: { id?: string };
}

interface TurnResult {
  turn?: { id?: string; status?: string };
}

interface ModelListResult {
  data?: unknown[];
}

function loadConfigOrExit(): ReturnType<typeof loadConfig> {
  try {
    return loadConfig();
  } catch (error) {
    console.error(`[agent] 启动配置无效：${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}

const config = loadConfigOrExit();
const bootId = randomUUID();
const state = new AgentStateStore(config.stateDirectory);
const appServer: RuntimeClient = config.runtime === "claude"
  ? new ClaudeCodeClient(config.claudeBinary, config.yolo, config.stateDirectory)
  : new AppServerClient(config.codexBinary, config.yolo, config.stateDirectory);
// User-facing name of the local CLI this Agent drives.
const runtimeLabel = config.runtime === "claude" ? "Claude" : "Codex";
const classifyRuntimeError = config.runtime === "claude" ? classifyClaudeCodeError : classifyAppServerError;
const outboundNetwork = new OutboundNetwork(config.codexProxyOnly);
const conversationByThread = new Map<string, string>();
const loadedThreads = new Set<string>();
const activeRunsByTurn = new Map<string, ActiveRun>();
const activeCompactionsByThread = new Map<string, ActiveCompaction>();
const activeCompactionsByTurn = new Map<string, ActiveCompaction>();
const startingRunIds = new Set<string>();
const pendingApprovals = new Map<string, PendingApproval>();
const assistantMessages = new Map<string, BufferedAssistantMessage>();
const tokenUsageSignatureByThread = new Map<string, string>();
const tokenUsageByThread = new Map<string, ReturnType<typeof parseThreadTokenUsage>>();
const tokenUsageBackfillQueue = new Map<string, string>();
const tokenUsageBackfillLoads = new Map<string, Promise<void>>();
const workspaceRegistry = new Map<string, WorkspaceDescriptor>(config.workspaces.map((workspace) => [workspace.id, workspace]));
let socket: WebSocket | null = null;
let toolGeneration = "";
const defaultDirectory = config.workspaces.find((workspace) => workspace.isDefault)!.path;
const emitNodeTool = (event: import("@controller-center/protocol").NodeToolEvent, generation: string): boolean => {
  if (generation !== toolGeneration || !socket || socket.bufferedAmount > 512 * 1024) return false;
  return send({ type: "agent.nodeTool", generation, event });
};
// A terminal opens in the requested workspace, or in the default one when none is named.
function terminalDirectory(workspaceId?: string): string {
  if (!workspaceId) return defaultDirectory;
  if (!workspaceRegistry.has(workspaceId)) throw new Error("该工作空间不在本节点的可用列表中，可能已被删除");
  return workspaceFor(workspaceId).path;
}
const nodeTerminals = new NodeTerminals(terminalDirectory, emitNodeTool, Number(process.env.NODE_TERMINAL_LIMIT) || 8);
let nodeFiles: NodeFiles | null = null;
let heartbeatTimer: NodeJS.Timeout | null = null;
let reconnectTimer: NodeJS.Timeout | null = null;
let reconnectStabilityTimer: NodeJS.Timeout | null = null;
let attachmentCleanupTimer: NodeJS.Timeout | null = null;
let reconnectAttempt = 0;
let shuttingDown = false;
let runtimeReady = false;
let inFlightCommands = 0;
let detectedCodexVersion: string | null = null;
let tokenUsageBackfillRunning = false;
const appServerSecurity = threadStartSecurity(config.yolo);
let availableModels: ModelDescriptor[] = [];
const sideChats = new SideChats({
  runtime: appServer,
  workspacePath: (id) => workspaceFor(id).path,
  canStart: () => runningAndStartingCount() < config.maxConcurrentRuns,
  send,
});
const maintenance = new LocalAgentMaintenance({
  runtime: config.runtime,
  binary: config.runtime === 'claude' ? config.claudeBinary : config.codexBinary,
  controlUrl: config.controlUrl,
  network: outboundNetwork,
  busy: () => shuttingDown || inFlightCommands > 0 || runningAndStartingCount() > 0
    || activeCompactionsByThread.size > 0 || nodeTerminals.busy || Boolean(nodeFiles?.busy),
  send,
  restart: () => shutdownAndExit(75),
});

function runningAndStartingCount(): number {
  return activeRunsByTurn.size + startingRunIds.size + sideChats.activeCount;
}

function timestamp(): string {
  return new Date().toISOString();
}

function codexVersion(): string {
  if (detectedCodexVersion !== null) return detectedCodexVersion;
  try {
    detectedCodexVersion = execFileSync(config.runtime === "claude" ? config.claudeBinary : config.codexBinary, ["--version"], { encoding: "utf8" }).trim();
  } catch {
    detectedCodexVersion = "unavailable";
  }
  return detectedCodexVersion;
}

function send(message: AgentToControlMessage): boolean {
  if (!socket || socket.readyState !== WebSocket.OPEN) return false;
  socket.send(JSON.stringify(message));
  return true;
}

function sendAck(commandId: string, status: AgentCommandAckMessage["status"], error?: string): void {
  send({ type: "agent.commandAck", commandId, status, ...(error ? { error } : {}) });
}

function validateWorkspacePath(input: string): { canonicalPath: string } | { error: string } {
  const candidate = input.trim();
  if (!candidate) return { error: "工作空间路径不能为空" };
  if (candidate.length > 4096) return { error: "工作空间路径过长" };
  try {
    const canonicalPath = realpathSync(path.resolve(candidate));
    if (!statSync(canonicalPath).isDirectory()) return { error: "目标路径不是目录" };
    accessSync(canonicalPath, constants.R_OK | constants.W_OK);
    return { canonicalPath };
  } catch (error) {
    const code = isRecord(error) && typeof error.code === "string" ? error.code : "";
    if (code === "ENOENT") return { error: "目录不存在" };
    if (code === "EACCES" || code === "EPERM") return { error: "Agent 运行用户没有目录读写权限" };
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

function applyManagedWorkspaces(workspaces: ManagedWorkspaceDescriptor[]): void {
  for (const [id, workspace] of workspaceRegistry) {
    if (workspace.source === "web" || workspace.source === "history") workspaceRegistry.delete(id);
  }
  for (const workspace of workspaces) {
    if (workspaceRegistry.has(workspace.id)) continue;
    workspaceRegistry.set(workspace.id, { ...workspace, isDefault: false });
  }
}

function flushOutbox(): void {
  if (!socket || socket.readyState !== WebSocket.OPEN) return;
  for (const message of state.pendingMessages()) send(message);
}

function emitDurable(payload: DurableAgentPayload): void {
  send(state.enqueue(bootId, payload));
}

function stringField(value: unknown, key: string): string | undefined {
  if (!isRecord(value)) return undefined;
  const field = value[key];
  return typeof field === "string" ? field : undefined;
}

function nestedString(value: unknown, objectKey: string, key: string): string | undefined {
  if (!isRecord(value)) return undefined;
  return stringField(value[objectKey], key);
}

const MODEL_CACHE_LIFETIME_MS = 24 * 60 * 60 * 1000;

function readModelCache(): { models: ModelDescriptor[]; fresh: boolean } | null {
  const cachePath = path.join(config.stateDirectory, "model-cache.json");
  if (!existsSync(cachePath)) return null;
  try {
    const cached = parseCachedModelCatalog(JSON.parse(readFileSync(cachePath, "utf8")), codexVersion());
    if (!cached) return null;
    return {
      models: cached.models,
      fresh: Number.isFinite(Date.parse(cached.fetchedAt))
        && Date.parse(cached.fetchedAt) >= Date.now() - MODEL_CACHE_LIFETIME_MS,
    };
  } catch {
    return null;
  }
}

function writeModelCache(models: ModelDescriptor[]): void {
  writeFileSync(path.join(config.stateDirectory, "model-cache.json"), `${JSON.stringify({
    schemaVersion: MODEL_CACHE_SCHEMA_VERSION,
    codexVersion: codexVersion(),
    fetchedAt: timestamp(),
    models,
  }, null, 2)}\n`, { mode: 0o600 });
}

function contextFor(params: unknown): { threadId?: string; turnId?: string; conversationId?: string; run?: ActiveRun; compaction?: ActiveCompaction } {
  const threadId = stringField(params, "threadId") ?? nestedString(params, "thread", "id");
  const turnId = stringField(params, "turnId") ?? nestedString(params, "turn", "id");
  let run = turnId ? activeRunsByTurn.get(turnId) : undefined;
  if (!run && threadId) run = [...activeRunsByTurn.values()].find((candidate) => candidate.threadId === threadId);
  let compaction = turnId ? activeCompactionsByTurn.get(turnId) : undefined;
  if (!compaction && threadId) compaction = activeCompactionsByThread.get(threadId);
  const conversationId = run?.conversationId ?? compaction?.conversationId ?? (threadId ? conversationByThread.get(threadId) : undefined);
  return {
    ...(threadId ? { threadId } : {}),
    ...(turnId ? { turnId } : {}),
    ...(conversationId ? { conversationId } : {}),
    ...(run ? { run } : {}),
    ...(compaction ? { compaction } : {}),
  };
}

function reportProgress(run: ActiveRun, phase: RunProgressPhase, label: string): void {
  if (run.lastProgressPhase === phase && run.lastProgressLabel === label) return;
  run.lastProgressPhase = phase;
  run.lastProgressLabel = label;
  emitDurable({
    type: "run.progress",
    conversationId: run.conversationId,
    runId: run.runId,
    phase,
    label,
    occurredAt: timestamp(),
  });
}

function flushAssistantMessage(message: BufferedAssistantMessage, complete = message.complete): void {
  if (message.timer) clearTimeout(message.timer);
  message.timer = null;
  message.complete = complete;
  if (!message.content && !complete) return;
  message.revision += 1;
  emitDurable({
    type: "message.snapshot",
    messageId: message.messageId,
    conversationId: message.conversationId,
    runId: message.runId,
    role: "assistant",
    revision: message.revision,
    content: message.content,
    complete,
    ...(message.outputSpeed ? { outputStats: message.outputSpeed.snapshot() } : {}),
    occurredAt: timestamp(),
  });
  if (complete) assistantMessages.delete(`${message.runId}:${message.itemId}`);
}

function appendAssistantDelta(run: ActiveRun, itemId: string, delta: string): void {
  const key = `${run.runId}:${itemId}`;
  let message = assistantMessages.get(key);
  if (!message) {
    message = {
      messageId: `${run.runId}:${itemId}`,
      itemId,
      conversationId: run.conversationId,
      runId: run.runId,
      content: "",
      revision: 0,
      timer: null,
      complete: false,
    };
    assistantMessages.set(key, message);
  }
  message.content += delta;
  message.outputSpeed ??= new OutputSpeedTracker();
  message.outputSpeed.append(delta);
  if (Buffer.byteLength(message.content) >= (message.revision + 1) * 2048) {
    flushAssistantMessage(message, false);
  } else if (!message.timer) {
    message.timer = setTimeout(() => flushAssistantMessage(message!, false), 250);
  }
}

function completeAssistantMessage(run: ActiveRun, item: Record<string, unknown>): void {
  const itemId = typeof item.id === "string" ? item.id : randomUUID();
  const key = `${run.runId}:${itemId}`;
  let message = assistantMessages.get(key);
  if (!message) {
    message = {
      messageId: `${run.runId}:${itemId}`,
      itemId,
      conversationId: run.conversationId,
      runId: run.runId,
      content: "",
      revision: 0,
      timer: null,
      complete: false,
    };
    assistantMessages.set(key, message);
  }
  if (typeof item.text === "string" && item.text !== message.content) {
    // Reconstructed/completed text has no trustworthy streaming timing.
    delete message.outputSpeed;
    message.content = item.text;
  }
  flushAssistantMessage(message, true);
}

function flushRunMessages(runId: string): void {
  for (const message of [...assistantMessages.values()]) {
    if (message.runId === runId) flushAssistantMessage(message, true);
  }
}

function handleNotification(notification: AppServerNotification): void {
  if (sideChats.notify(notification)) return;
  const context = contextFor(notification.params);
  const params = isRecord(notification.params) ? notification.params : null;
  const item = params && isRecord(params.item) ? params.item : null;

  if (notification.method === "turn/started" && context.threadId && context.turnId && context.compaction && !context.compaction.turnId) {
    context.compaction.turnId = context.turnId;
    activeCompactionsByTurn.set(context.turnId, context.compaction);
  }

  if (notification.method === "error") {
    const classified = classifyRuntimeError(notification.params);
    if (context.run) {
      if (classified.willRetry) {
        reportProgress(context.run, "retrying", classified.retryMessage);
      } else {
        context.run.lastError = { code: classified.code, message: classified.message };
      }
    }
    if (context.compaction && !classified.willRetry) {
      context.compaction.lastError = { code: classified.code, message: classified.message };
    }
  }

  if (notification.method === "thread/tokenUsage/updated" && context.threadId && context.conversationId) {
    const usage = parseThreadTokenUsage(notification.params);
    if (usage) {
      tokenUsageByThread.set(context.threadId, usage);
      const signature = JSON.stringify(usage);
      if (tokenUsageSignatureByThread.get(context.threadId) !== signature) {
        tokenUsageSignatureByThread.set(context.threadId, signature);
        emitDurable({
          type: "conversation.tokenUsage",
          conversationId: context.conversationId,
          threadId: context.threadId,
          ...(context.turnId ? { turnId: context.turnId } : {}),
          ...usage,
          updatedAt: timestamp(),
        });
      }
    }
  }

  if (context.run) {
    if (notification.method === "turn/backgroundTasks/updated") {
      const background = isRecord(notification.params) ? notification.params : {};
      const count = typeof background.count === "number" ? background.count : 0;
      const description = stringField(background, "description");
      reportProgress(context.run, "working", count > 0
        ? `后台任务运行中（${count}）${description ? `：${description.slice(0, 160)}` : ""}`
        : "后台任务已结束，正在等待 Claude 整理结果");
    }
    if (notification.method === "turn/plan/updated") reportProgress(context.run, "analyzing", "正在分析任务");
    if (notification.method === "item/started") {
      const itemType = stringField(item, "type");
      if (itemType === "contextCompaction") {
        reportProgress(context.run, "compacting", "正在自动压缩上下文");
      } else if (["commandExecution", "fileChange", "mcpToolCall", "dynamicToolCall", "collabAgentToolCall", "webSearch"].includes(itemType ?? "")) {
        reportProgress(context.run, "working", "正在处理任务");
      }
    }
    if (notification.method === "item/completed") {
      const itemType = stringField(item, "type");
      if (itemType === "agentMessage" && item) {
        reportProgress(context.run, "finalizing", "正在整理回复");
        completeAssistantMessage(context.run, item);
      } else if (itemType === "contextCompaction") {
        reportProgress(context.run, "working", "上下文压缩完成，正在继续任务");
      } else if (["commandExecution", "fileChange", "mcpToolCall", "dynamicToolCall"].includes(itemType ?? "")) {
        reportProgress(context.run, "verifying", "正在验证结果");
      }
    }
    if (notification.method === "item/agentMessage/delta") {
      const itemId = stringField(notification.params, "itemId") ?? "response";
      const delta = stringField(notification.params, "delta") ?? "";
      reportProgress(context.run, "finalizing", "正在整理回复");
      if (delta) appendAssistantDelta(context.run, itemId, delta);
    }
  }

  if (notification.method === "turn/completed" && context.run) {
    flushRunMessages(context.run.runId);
    const statusValue = nestedString(notification.params, "turn", "status");
    const status = statusValue === "interrupted" ? "interrupted" : statusValue === "failed" ? "failed" : "completed";
    const turn = isRecord(notification.params) && isRecord(notification.params.turn) ? notification.params.turn : undefined;
    const classified = context.run.lastError
      ?? (status === "failed" && turn && isRecord(turn.error)
        ? classifyRuntimeError({ error: turn.error, willRetry: false })
        : status === "failed"
          ? { code: "unknown" as const, message: `${runtimeLabel} 任务执行失败，未返回具体原因` }
          : undefined);
    emitDurable({
      type: "run.finished",
      conversationId: context.run.conversationId,
      runId: context.run.runId,
      threadId: context.run.threadId,
      turnId: context.run.turnId,
      status,
      ...(classified ? { errorCode: classified.code, error: classified.message } : {}),
      finishedAt: timestamp(),
    });
    activeRunsByTurn.delete(context.run.turnId);
  }

  if (notification.method === "turn/completed" && context.compaction) {
    const statusValue = nestedString(notification.params, "turn", "status");
    const turn = isRecord(notification.params) && isRecord(notification.params.turn) ? notification.params.turn : undefined;
    const classified = context.compaction.lastError
      ?? (statusValue === "failed" && turn && isRecord(turn.error)
        ? classifyRuntimeError({ error: turn.error, willRetry: false })
        : statusValue === "interrupted"
          ? { code: "unknown" as const, message: "上下文压缩已中止" }
          : statusValue !== "completed"
            ? { code: "unknown" as const, message: `上下文压缩失败，${runtimeLabel} 未返回具体原因` }
            : undefined);
    const usage = context.threadId ? tokenUsageByThread.get(context.threadId) : null;
    emitDurable({
      type: "conversation.compaction",
      compactionId: context.compaction.compactionId,
      conversationId: context.compaction.conversationId,
      threadId: context.compaction.threadId,
      status: statusValue === "completed" ? "completed" : "failed",
      ...(context.compaction.beforeContextTokens !== undefined ? { beforeContextTokens: context.compaction.beforeContextTokens } : {}),
      ...(usage ? { afterContextTokens: usage.contextTokens } : {}),
      ...(classified ? { errorCode: classified.code, error: classified.message } : {}),
      occurredAt: timestamp(),
    });
    if (context.compaction.turnId) activeCompactionsByTurn.delete(context.compaction.turnId);
    activeCompactionsByThread.delete(context.compaction.threadId);
  }

  if (notification.method === "serverRequest/resolved") {
    const resolvedRequestId = stringField(notification.params, "requestId");
    if (!resolvedRequestId) return;
    const entry = [...pendingApprovals.entries()].find(([, pending]) => String(pending.requestId) === resolvedRequestId);
    if (entry) {
      emitDurable({ type: "interaction.resolved", approvalId: entry[0], response: null, resolvedAt: timestamp() });
      pendingApprovals.delete(entry[0]);
    }
  }
}

const remotelyResolvableMethods = new Set([
  "item/commandExecution/requestApproval",
  "item/fileChange/requestApproval",
  "item/tool/requestUserInput",
  "item/permissions/requestApproval",
  "mcpServer/elicitation/request",
]);

function oneLine(value: unknown, fallback: string, maxLength = 220): string {
  const text = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  if (!text) return fallback;
  return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
}

function interactionPresentation(request: AppServerRequest): { summary: string; risk?: string; details: JsonValue } {
  const params = isRecord(request.params) ? request.params : {};
  if (request.method === "item/commandExecution/requestApproval") {
    const command = oneLine(params.command, "一条本地命令");
    return {
      summary: `执行命令：${command}`,
      risk: oneLine(params.reason, "该命令将在所选节点的工作区环境中执行。"),
      details: { kind: "command" },
    };
  }
  if (request.method === "item/fileChange/requestApproval") {
    return {
      summary: `允许 ${runtimeLabel} 修改工作区文件`,
      risk: oneLine(params.reason, "修改只发生在当前节点的所选工作区。"),
      details: { kind: "fileChange" },
    };
  }
  if (request.method === "item/tool/requestUserInput") {
    const questions = Array.isArray(params.questions) ? params.questions.map((value, index) => {
      const question = isRecord(value) ? value : {};
      const options = Array.isArray(question.options) ? question.options.map((option) => {
        const item = isRecord(option) ? option : {};
        return {
          label: oneLine(item.label, "选项", 80),
          description: oneLine(item.description, "", 180),
        };
      }) : [];
      return {
        id: oneLine(question.id, String(index), 80),
        header: oneLine(question.header, "需要输入", 80),
        question: oneLine(question.question, "请提供所需信息", 300),
        isSecret: question.isSecret === true,
        options,
      };
    }) : [];
    return { summary: `${runtimeLabel} 需要你补充信息`, details: toJsonValue({ kind: "userInput", questions }) };
  }
  if (request.method === "item/permissions/requestApproval") {
    return {
      summary: `${runtimeLabel} 请求额外权限`,
      risk: oneLine(params.reason, "请确认该权限是否是完成当前任务所必需的。"),
      details: toJsonValue({ kind: "permissions", permissions: params.permissions ?? {} }),
    };
  }
  if (request.method === "mcpServer/elicitation/request") {
    return {
      summary: oneLine(params.message, `${oneLine(params.serverName, "MCP 服务")} 需要你的输入`, 300),
      risk: "信息将提交给发起请求的 MCP 服务。",
      details: toJsonValue({
        kind: "mcpElicitation",
        mode: params.mode ?? "form",
        ...(typeof params.url === "string" ? { url: params.url } : {}),
      }),
    };
  }
  return {
    summary: `${runtimeLabel} 需要你的确认`,
    risk: "请仅在确认当前任务需要该操作时继续。",
    details: { kind: "confirmation" },
  };
}

function handleServerRequest(request: AppServerRequest): void {
  if (!remotelyResolvableMethods.has(request.method)) {
    appServer.respondError(request.id, -32601, `Controller Center cannot handle ${request.method}`);
    return;
  }
  const context = contextFor(request.params);
  if (!context.threadId || !context.conversationId) {
    appServer.respondError(request.id, -32000, "No Controller Center conversation is bound to this request");
    return;
  }
  const approvalId = randomUUID();
  pendingApprovals.set(approvalId, {
    requestId: request.id,
    method: request.method,
    conversationId: context.conversationId,
    ...(context.run ? { runId: context.run.runId } : {}),
  });
  const presentation = interactionPresentation(request);
  const payload = {
    type: "interaction.requested" as const,
    approvalId,
    conversationId: context.conversationId,
    ...(context.run ? { runId: context.run.runId } : {}),
    threadId: context.threadId,
    ...(context.turnId ? { turnId: context.turnId } : {}),
    method: request.method,
    requestId: String(request.id),
    summary: presentation.summary,
    ...(presentation.risk ? { risk: presentation.risk } : {}),
    details: presentation.details,
    requestedAt: timestamp(),
  };
  emitDurable(payload);
}

appServer.on("notification", (notification: AppServerNotification) => handleNotification(notification));
appServer.on("serverRequest", (request: AppServerRequest) => handleServerRequest(request));
appServer.on("stderr", (message: string) => process.stderr.write(`[${config.runtime}] ${message}`));
appServer.on("clientError", (error: Error) => console.error("[agent] app-server error", error.message));
appServer.on("exit", (error: Error) => {
  sideChats.runtimeExited();
  loadedThreads.clear();
  tokenUsageSignatureByThread.clear();
  tokenUsageByThread.clear();
  for (const run of activeRunsByTurn.values()) {
    flushRunMessages(run.runId);
    emitDurable({
      type: "run.finished",
      conversationId: run.conversationId,
      runId: run.runId,
      threadId: run.threadId,
      turnId: run.turnId,
      status: "failed",
      errorCode: "internal_error",
      error: error.message,
      finishedAt: timestamp(),
    });
  }
  for (const compaction of activeCompactionsByThread.values()) {
    emitDurable({
      type: "conversation.compaction",
      compactionId: compaction.compactionId,
      conversationId: compaction.conversationId,
      threadId: compaction.threadId,
      status: "failed",
      ...(compaction.beforeContextTokens !== undefined ? { beforeContextTokens: compaction.beforeContextTokens } : {}),
      errorCode: "internal_error",
      error: "Codex App Server 已退出，上下文压缩未完成",
      occurredAt: timestamp(),
    });
  }
  activeRunsByTurn.clear();
  activeCompactionsByThread.clear();
  activeCompactionsByTurn.clear();
  startingRunIds.clear();
  pendingApprovals.clear();
});

function workspaceFor(id: string) {
  const workspace = workspaceRegistry.get(id);
  if (!workspace) throw new Error(`Workspace is not allowed on this node: ${id}`);
  const validation = validateWorkspacePath(workspace.path);
  if ("error" in validation) throw new Error(`工作空间不可用：${validation.error}`);
  if (validation.canonicalPath !== workspace.path) throw new Error("工作空间实际路径已经变化，请重新验证");
  return { ...workspace, path: validation.canonicalPath };
}

async function ensureThreadLoaded(threadId: string): Promise<void> {
  const backfillLoad = tokenUsageBackfillLoads.get(threadId);
  if (backfillLoad) await backfillLoad;
  if (loadedThreads.has(threadId)) return;
  // Codex restores the stored context even when the resume reply omits the turns.
  await appServer.request("thread/resume", { threadId, excludeTurns: true });
  loadedThreads.add(threadId);
}

function categorizedError(message: string, errorCode: RunErrorCode): Error {
  return Object.assign(new Error(message), { errorCode });
}

function errorCodeFrom(error: unknown): RunErrorCode {
  if (!isRecord(error) || typeof error.errorCode !== "string") return "unknown";
  return error.errorCode as RunErrorCode;
}

async function compactConversation(command: Extract<ControlCommand, { type: "conversation.compact" }>): Promise<void> {
  if ([...activeRunsByTurn.values()].some((run) => run.threadId === command.threadId)) {
    throw categorizedError("当前会话仍有任务在运行，请等待任务完成或先中止任务", "active_turn_busy");
  }
  if (activeCompactionsByThread.has(command.threadId)) {
    throw categorizedError("当前会话已经在压缩上下文，请勿重复操作", "active_turn_busy");
  }
  conversationByThread.set(command.threadId, command.conversationId);
  await ensureThreadLoaded(command.threadId);
  const usage = tokenUsageByThread.get(command.threadId);
  const compaction: ActiveCompaction = {
    compactionId: command.compactionId,
    conversationId: command.conversationId,
    threadId: command.threadId,
    ...(usage ? { beforeContextTokens: usage.contextTokens } : {}),
  };
  activeCompactionsByThread.set(command.threadId, compaction);
  emitDurable({
    type: "conversation.compaction",
    compactionId: command.compactionId,
    conversationId: command.conversationId,
    threadId: command.threadId,
    status: "running",
    ...(usage ? { beforeContextTokens: usage.contextTokens } : {}),
    occurredAt: timestamp(),
  });
  try {
    await appServer.request("thread/compact/start", { threadId: command.threadId });
  } catch (error) {
    activeCompactionsByThread.delete(command.threadId);
    if (compaction.turnId) activeCompactionsByTurn.delete(compaction.turnId);
    if (error instanceof AppServerRpcError && error.code === -32601) {
      throw categorizedError(`当前节点的 ${runtimeLabel} 版本不支持手动压缩，请升级 ${runtimeLabel} 后重试`, "invalid_request");
    }
    if (error instanceof AppServerRpcError) {
      const classified = classifyRuntimeError(isRecord(error.data)
        ? error.data
        : { error: { message: error.message }, willRetry: false });
      throw categorizedError(classified.message, classified.code);
    }
    throw error;
  }
}

async function backfillTokenUsage(): Promise<void> {
  if (tokenUsageBackfillRunning) return;
  tokenUsageBackfillRunning = true;
  try {
    while (tokenUsageBackfillQueue.size > 0 && !shuttingDown) {
      const target = tokenUsageBackfillQueue.entries().next().value as [string, string] | undefined;
      if (!target) break;
      const [threadId, conversationId] = target;
      tokenUsageBackfillQueue.delete(threadId);
      conversationByThread.set(threadId, conversationId);
      if (tokenUsageSignatureByThread.has(threadId)
        || [...activeRunsByTurn.values()].some((run) => run.threadId === threadId)) continue;

      const load = (async () => {
        try {
          await appServer.request("thread/resume", { threadId, excludeTurns: true });
          await appServer.request("thread/unsubscribe", { threadId });
          loadedThreads.delete(threadId);
        } catch (error) {
          console.warn(`[agent] unable to backfill token usage for ${conversationId}`, error instanceof Error ? error.message : error);
        }
      })();
      tokenUsageBackfillLoads.set(threadId, load);
      try {
        await load;
      } finally {
        tokenUsageBackfillLoads.delete(threadId);
      }
    }
  } finally {
    tokenUsageBackfillRunning = false;
    if (tokenUsageBackfillQueue.size > 0 && !shuttingDown) void backfillTokenUsage();
  }
}

function scheduleTokenUsageBackfill(targets: Array<{ conversationId: string; threadId: string }> = []): void {
  for (const target of targets) {
    if (!target.conversationId || !target.threadId) continue;
    conversationByThread.set(target.threadId, target.conversationId);
    if (!tokenUsageSignatureByThread.has(target.threadId)) {
      tokenUsageBackfillQueue.set(target.threadId, target.conversationId);
    }
  }
  if (tokenUsageBackfillQueue.size > 0) void backfillTokenUsage();
}

async function startThread(workspacePath: string, model?: string): Promise<ThreadResult> {
  return appServer.request<ThreadResult>("thread/start", {
    cwd: workspacePath,
    approvalPolicy: appServerSecurity.approvalPolicy,
    sandbox: appServerSecurity.sandbox,
    serviceName: "controller_center",
    ...(model ? { model } : {}),
  });
}

const attachmentDirectory = path.join(config.stateDirectory, "attachments");

function downloadAttachment(attachment: AttachmentDescriptor, signal: AbortSignal) {
  const url = new URL(config.controlUrl);
  url.protocol = url.protocol === "wss:" ? "https:" : "http:";
  url.pathname = `/agent/attachments/${attachment.id}`;
  url.search = "";
  return outboundNetwork.fetch(url, { headers: { Authorization: `Bearer ${attachment.downloadToken}` }, signal });
}

async function startTurnForConversation(input: {
  commandId: string;
  conversationId: string;
  runId: string;
  workspaceId: string;
  threadId: string;
  prompt: string;
  model?: string;
  effort?: ReasoningEffort;
  fastMode?: boolean;
  attachments?: AttachmentDescriptor[];
  previousAttachments?: AttachmentDescriptor[];
  workspace?: WorkspaceDescriptor;
  reservationHeld?: boolean;
}): Promise<void> {
  if (activeCompactionsByThread.has(input.threadId)) {
    throw categorizedError("当前会话正在压缩上下文，请等待压缩完成后再发送消息", "active_turn_busy");
  }
  const workspace = input.workspace ?? workspaceFor(input.workspaceId);
  const reservationHeld = input.reservationHeld === true;
  if (!reservationHeld) {
    if (runningAndStartingCount() >= config.maxConcurrentRuns) throw new Error("Node concurrency limit reached");
    startingRunIds.add(input.runId);
  } else if (!startingRunIds.has(input.runId)) {
    throw new Error("Run reservation was lost before the task started");
  }
  try {
    conversationByThread.set(input.threadId, input.conversationId);
    await ensureThreadLoaded(input.threadId);
    const attachmentInputs = await prepareAttachmentInputs(attachmentDirectory, downloadAttachment, input.attachments, input.previousAttachments);
    const result = await appServer.request<TurnResult>("turn/start", {
      threadId: input.threadId,
      input: [{ type: "text", text: input.prompt, text_elements: [] }, ...attachmentInputs],
      cwd: workspace.path,
      approvalPolicy: appServerSecurity.approvalPolicy,
      sandboxPolicy: turnSandboxPolicy(config.yolo, workspace.path, config.networkAccess),
      ...(input.model ? { model: input.model } : {}),
      ...(input.effort ? { effort: input.effort } : {}),
      ...turnServiceTier(input.fastMode, input.model ? availableModels.find((model) => model.id === input.model)
        : availableModels.find((model) => model.isDefault)),
    });
    const turnId = result.turn?.id;
    if (!turnId) throw new Error("turn/start did not return a turn id");
    const active: ActiveRun = {
      conversationId: input.conversationId,
      runId: input.runId,
      workspaceId: input.workspaceId,
      workspacePath: workspace.path,
      threadId: input.threadId,
      turnId,
    };
    activeRunsByTurn.set(turnId, active);
    emitDurable({
      type: "run.started",
      commandId: input.commandId,
      conversationId: input.conversationId,
      runId: input.runId,
      threadId: input.threadId,
      turnId,
      startedAt: timestamp(),
    });
    reportProgress(active, "analyzing", "正在分析任务");
  } finally {
    if (!reservationHeld) startingRunIds.delete(input.runId);
  }
}

let quotaRead: Promise<RuntimeQuotaReport> | null = null;

/** Answers a Control Plane quota request; requests that arrive together share one runtime read. */
async function handleQuotaRead(requestId: string): Promise<void> {
  quotaRead ??= readRuntimeQuota(config.runtime, appServer).finally(() => { quotaRead = null; });
  try {
    send({ type: "agent.quota", requestId, ok: true, report: await quotaRead });
  } catch (error) {
    const message = quotaErrorMessage(config.runtime, error);
    console.warn(`[agent] quota read failed: ${error instanceof Error ? error.message : String(error)}`);
    send({ type: "agent.quota", requestId, ok: false, error: message });
  }
}

/** Redeems a reset credit; the Control Plane serializes resets per node and owns the idempotency key. */
async function handleQuotaReset(requestId: string, idempotencyKey: string, creditId: string): Promise<void> {
  try {
    const outcome = await resetRuntimeQuota(config.runtime, appServer, idempotencyKey, creditId);
    console.log(`[agent] quota reset credit ${creditId}: ${outcome}`);
    send({ type: "agent.quotaReset", requestId, ok: true, outcome });
  } catch (error) {
    console.warn(`[agent] quota reset failed: ${error instanceof Error ? error.message : String(error)}`);
    send({ type: "agent.quotaReset", requestId, ok: false, error: quotaErrorMessage(config.runtime, error, "额度重置") });
  }
}

async function executeCommand(commandId: string, command: ControlCommand): Promise<void> {
  await appServer.start();
  switch (command.type) {
    case "conversation.create": {
      const workspace = workspaceFor(command.workspaceId);
      const result = await startThread(workspace.path, command.model);
      const threadId = result.thread?.id;
      if (!threadId) throw new Error("thread/start did not return a thread id");
      conversationByThread.set(threadId, command.conversationId);
      loadedThreads.add(threadId);
      try {
        await appServer.request("thread/name/set", { threadId, name: command.title });
      } catch (error) {
        console.warn("[agent] unable to set thread name", error instanceof Error ? error.message : error);
      }
      emitDurable({
        type: "conversation.bound",
        commandId,
        conversationId: command.conversationId,
        threadId,
      });
      break;
    }
    case "conversation.start": {
      if (runningAndStartingCount() >= config.maxConcurrentRuns) throw new Error("Node concurrency limit reached");
      const workspace = workspaceFor(command.workspaceId);
      startingRunIds.add(command.runId);
      try {
        const result = await startThread(workspace.path, command.model);
        const threadId = result.thread?.id;
        if (!threadId) throw new Error("thread/start did not return a thread id");
        conversationByThread.set(threadId, command.conversationId);
        loadedThreads.add(threadId);
        try {
          await appServer.request("thread/name/set", { threadId, name: command.title });
        } catch (error) {
          console.warn("[agent] unable to set thread name", error instanceof Error ? error.message : error);
        }
        emitDurable({
          type: "conversation.bound",
          commandId,
          conversationId: command.conversationId,
          threadId,
        });
        await startTurnForConversation({
          commandId,
          conversationId: command.conversationId,
          runId: command.runId,
          workspaceId: command.workspaceId,
          threadId,
          prompt: command.prompt,
          workspace,
          reservationHeld: true,
          ...(command.model ? { model: command.model } : {}),
          ...(command.effort ? { effort: command.effort } : {}),
          ...(command.fastMode !== undefined ? { fastMode: command.fastMode } : {}),
          ...(command.attachments ? { attachments: command.attachments } : {}),
        });
      } finally {
        startingRunIds.delete(command.runId);
      }
      break;
    }
    case "conversation.delete":
      if (activeCompactionsByThread.has(command.threadId)) {
        throw categorizedError("当前会话正在压缩上下文，暂时不能删除", "active_turn_busy");
      }
      await appServer.request("thread/delete", { threadId: command.threadId });
      conversationByThread.delete(command.threadId);
      loadedThreads.delete(command.threadId);
      tokenUsageSignatureByThread.delete(command.threadId);
      tokenUsageByThread.delete(command.threadId);
      break;
    case "conversation.compact":
      await compactConversation(command);
      break;
    case "run.start": {
      await startTurnForConversation({
        commandId,
        conversationId: command.conversationId,
        runId: command.runId,
        workspaceId: command.workspaceId,
        threadId: command.threadId,
        prompt: command.prompt,
        ...(command.model ? { model: command.model } : {}),
        ...(command.effort ? { effort: command.effort } : {}),
        ...(command.fastMode !== undefined ? { fastMode: command.fastMode } : {}),
        ...(command.attachments ? { attachments: command.attachments } : {}),
        ...(command.previousAttachments ? { previousAttachments: command.previousAttachments } : {}),
      });
      break;
    }
    case "run.steer": {
      if (activeCompactionsByThread.has(command.threadId)) {
        throw categorizedError("当前会话正在压缩上下文，暂时不能追加指令", "active_turn_busy");
      }
      const attachmentInputs = await prepareAttachmentInputs(attachmentDirectory, downloadAttachment, command.attachments, command.previousAttachments);
      await appServer.request("turn/steer", {
        threadId: command.threadId,
        expectedTurnId: command.turnId,
        input: [{ type: "text", text: command.prompt, text_elements: [] }, ...attachmentInputs],
      });
      break;
    }
    case "run.interrupt":
      await appServer.request("turn/interrupt", { threadId: command.threadId, turnId: command.turnId });
      break;
    case "approval.resolve": {
      const pending = pendingApprovals.get(command.approvalId);
      if (!pending) throw new Error("Approval is no longer pending in the local app-server session");
      appServer.respond(pending.requestId, command.response);
      pendingApprovals.delete(command.approvalId);
      emitDurable({
        type: "interaction.resolved",
        approvalId: command.approvalId,
        response: command.response,
        resolvedAt: timestamp(),
      });
      break;
    }
  }
}

async function handleCommand(commandId: string, command: ControlCommand): Promise<void> {
  const existing = state.beginCommand(commandId, command);
  if (existing) {
    if (existing.status === "completed") sendAck(commandId, "completed");
    else if (existing.status === "failed" || existing.status === "uncertain") {
      const error = existing.error ?? "Command state is uncertain after an agent restart";
      sendAck(commandId, "failed", error);
      const fatalContext = existing.command.type === "conversation.start"
        ? { conversationId: existing.command.conversationId, runId: existing.command.runId }
        : existing.command.type === "conversation.create"
        ? { conversationId: existing.command.conversationId }
        : existing.command.type === "run.start"
          ? { conversationId: existing.command.conversationId, runId: existing.command.runId }
          : existing.command.type === "conversation.compact"
            ? { conversationId: existing.command.conversationId, compactionId: existing.command.compactionId }
          : {};
      emitDurable({
        type: "agent.error",
        commandId,
        ...fatalContext,
        errorCode: "unknown",
        message: error,
        occurredAt: timestamp(),
      });
    } else {
      sendAck(commandId, "accepted");
    }
    return;
  }

  sendAck(commandId, "accepted");
  try {
    await executeCommand(commandId, command);
    state.finishCommand(commandId);
    sendAck(commandId, "completed");
  } catch (error) {
    const message = formatErrorChain(error);
    state.finishCommand(commandId, message);
    sendAck(commandId, "failed", message);
    const fatalContext = command.type === "conversation.start"
      ? { conversationId: command.conversationId, runId: command.runId }
      : command.type === "conversation.create"
      ? { conversationId: command.conversationId }
      : command.type === "run.start"
        ? { conversationId: command.conversationId, runId: command.runId }
        : command.type === "conversation.compact"
          ? { conversationId: command.conversationId, compactionId: command.compactionId }
        : {};
    const errorCode = errorCodeFrom(error);
    emitDurable({
      type: "agent.error",
      commandId,
      ...fatalContext,
      errorCode,
      message,
      occurredAt: timestamp(),
    });
  }
}

function connect(): void {
  if (shuttingDown) return;
  const proxyAgent = outboundNetwork.webSocketAgent(config.controlUrl);
  const nextSocket = new WebSocket(config.controlUrl, {
    headers: { Authorization: `Bearer ${config.token}` },
    ...(proxyAgent ? { agent: proxyAgent } : {}),
  });
  socket = nextSocket;

  nextSocket.on("open", () => {
    const supportsTemporaryQuestions = config.runtime === "codex" && supportsSideChats(codexVersion());
    send({
      type: "agent.hello",
      protocolVersion: CONTROL_PROTOCOL_VERSION,
      bootId,
      node: {
        id: config.nodeId,
        machineId: config.machineId,
        name: config.nodeName,
        platform: os.platform(),
        arch: os.arch(),
        agentVersion: AGENT_VERSION,
        runtime: config.runtime,
        codexVersion: codexVersion(),
        permissionMode: config.yolo ? "danger-full-access" : "workspace-write",
        maxConcurrentRuns: config.maxConcurrentRuns,
        workspaces: config.workspaces,
        models: availableModels,
        capabilities: [WORKSPACE_FILE_READ_CAPABILITY, QUOTA_READ_CAPABILITY, ATTACHMENT_CONTEXT_CAPABILITY, ...maintenance.capabilities, ...(config.runtime === "codex" ? [QUOTA_RESET_CAPABILITY] : []), ...(supportsTemporaryQuestions ? [CODEX_SIDE_CHAT_CAPABILITY] : []), ...(availableModels.some((model) => model.supportsFastMode) ? [FAST_MODE_CAPABILITY] : []), ...(nodeTerminals.available ? [TERMINAL_PTY_CAPABILITY, TERMINAL_WORKSPACE_CAPABILITY, TERMINAL_SESSION_CAPABILITY] : []), ...(nodeFiles ? [NODE_FILES_CAPABILITY, NODE_FILES_MKDIR_CAPABILITY, NODE_FILES_DELETE_CAPABILITY] : []), ...(nodeFiles?.direct.available ? [NODE_FILES_DIRECT_CAPABILITY] : [])],
      },
    });
  });

  nextSocket.on("message", (data) => {
    if (shuttingDown) return;
    try {
      const message = parseControlMessage(data.toString());
      if (message.type === "control.agentMaintenance") {
        void maintenance.run(message);
      } else if (message.type === "control.sideChat") {
        if (config.runtime === "codex" && supportsSideChats(codexVersion())) sideChats.handle(message);
      } else if (message.type === "control.nodeTool") {
        if (message.command.action === "reset") {
          nodeTerminals.reset(); nodeFiles?.reset(); toolGeneration = message.generation;
        } else if (message.generation === toolGeneration) {
          if (message.command.action.startsWith("terminal.")) nodeTerminals.handle(message.command as Extract<import("@controller-center/protocol").NodeToolCommand, { action: `terminal.${string}` }>, toolGeneration);
          else if (message.command.action.startsWith("files.")) void nodeFiles?.handle(message.command as Extract<import("@controller-center/protocol").NodeToolCommand, { action: `files.${string}` }>, toolGeneration);
        }
      } else if (message.type === "control.welcome") {
        if (reconnectStabilityTimer) clearTimeout(reconnectStabilityTimer);
        reconnectStabilityTimer = setTimeout(() => {
          reconnectAttempt = 0;
          reconnectStabilityTimer = null;
        }, 30_000);
        flushOutbox();
        emitDurable({
          type: "agent.stateReport",
          activeRuns: [...activeRunsByTurn.values()].map((run) => ({
            conversationId: run.conversationId,
            runId: run.runId,
            threadId: run.threadId,
            turnId: run.turnId,
            workspaceId: run.workspaceId,
          })),
          activeCompactions: [...activeCompactionsByThread.values()].map((compaction) => ({
            compactionId: compaction.compactionId,
            conversationId: compaction.conversationId,
            threadId: compaction.threadId,
          })),
          reportedAt: timestamp(),
        });
        maintenance.connected(runtimeReady);
        scheduleTokenUsageBackfill(message.tokenUsageBackfill);
        if (heartbeatTimer) clearInterval(heartbeatTimer);
        heartbeatTimer = setInterval(() => {
          send({
            type: "agent.heartbeat",
            bootId,
            activeRuns: activeRunsByTurn.size + sideChats.activeCount,
            sentAt: timestamp(),
          });
        }, message.heartbeatIntervalMs);
      } else if (message.type === "control.deliveryAck") {
        state.acknowledge(message.bootId, message.sequence);
      } else if (message.type === "control.command") {
        inFlightCommands++;
        void handleCommand(message.commandId, message.command).finally(() => { inFlightCommands--; });
      } else if (message.type === "control.workspaceValidate") {
        const result = validateWorkspacePath(message.path);
        send({
          type: "agent.workspaceValidation",
          requestId: message.requestId,
          valid: !("error" in result),
          ...("error" in result ? { error: result.error } : {
            canonicalPath: result.canonicalPath,
            suggestedName: path.basename(result.canonicalPath) || result.canonicalPath,
          }),
        });
      } else if (message.type === "control.quotaRead") {
        inFlightCommands++;
        void handleQuotaRead(message.requestId).finally(() => { inFlightCommands--; });
      } else if (message.type === "control.quotaReset") {
        inFlightCommands++;
        void handleQuotaReset(message.requestId, message.idempotencyKey, message.creditId).finally(() => { inFlightCommands--; });
      } else if (message.type === "control.workspaceFileRead") {
        try {
          const workspace = workspaceFor(message.workspaceId);
          const result = readWorkspaceFile({
            workspacePath: workspace.path,
            requestedPath: message.path,
            ...(message.basePath ? { basePath: message.basePath } : {}),
            maxBytes: message.maxBytes,
          });
          send({ type: "agent.workspaceFile", requestId: message.requestId, ...result });
        } catch (error) {
          send({
            type: "agent.workspaceFile",
            requestId: message.requestId,
            ok: false,
            errorCode: "read_failed",
            error: error instanceof Error ? error.message : "读取文件失败",
          });
        }
      } else if (message.type === "control.workspaceSync") {
        applyManagedWorkspaces(message.workspaces);
      } else if (message.type === "control.error") {
        console.error(`[control] ${message.code}: ${message.message}`);
      }
    } catch (error) {
      console.error("[agent] invalid control message", error instanceof Error ? error.message : error);
    }
  });

  nextSocket.on("close", (code, reason) => {
    let sideChatsDrained: Promise<void> | undefined;
    if (socket === nextSocket) {
      nodeTerminals.reset(); nodeFiles?.reset(); toolGeneration = ""; socket = null;
      sideChatsDrained = sideChats.disconnect();
    }
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    heartbeatTimer = null;
    if (reconnectStabilityTimer) clearTimeout(reconnectStabilityTimer);
    reconnectStabilityTimer = null;
    if (shuttingDown) return;
    if (code === 4401) {
      // Unregistered, revoked or deleted: retrying cannot succeed, and stopping
      // also ends any turn that would otherwise keep running unattended.
      console.error(
        "[agent] 控制中心拒绝了节点凭据（未注册、已撤销或节点已被删除）。Agent 已停止，不再重连；"
          + "如需重新接入，请在 Web 生成注册 Token，执行 agent.sh login 后重新启动",
      );
      shutdownAndExit(CREDENTIAL_REJECTED_EXIT_CODE);
      return;
    }
    const baseDelay = Math.min(30_000, 1_000 * 2 ** reconnectAttempt++);
    const delay = baseDelay + Math.floor(Math.random() * 500);
    const diagnostic = code === 4400
      ? `Agent 使用 control-protocol/v${CONTROL_PROTOCOL_VERSION}，请升级并重启 Control Plane 后再连接`
      : code === 4403
          ? "节点身份与注册凭据不匹配，请确认 login 和 start 使用相同的 AGENT_DATA_DIR"
          : null;
    console.warn(
      `[agent] control connection closed (${code} ${reason.toString()})${diagnostic ? `；${diagnostic}` : ""}; reconnecting in ${delay}ms`,
    );
    // Control Plane forgets the disconnected side turns, so finish their local
    // cancellation before it can dispatch ordinary runs against those slots.
    reconnectTimer = setTimeout(() => {
      if (sideChatsDrained) void sideChatsDrained.then(connect);
      else connect();
    }, delay);
  });

  nextSocket.on("error", (error) => console.error("[agent] websocket error", formatErrorChain(error)));
}

function shutdown(): void {
  shuttingDown = true;
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  if (reconnectTimer) clearTimeout(reconnectTimer);
  if (reconnectStabilityTimer) clearTimeout(reconnectStabilityTimer);
  if (attachmentCleanupTimer) clearInterval(attachmentCleanupTimer);
  socket?.close(1000, "Agent shutting down");
  nodeTerminals.dispose();
  nodeFiles?.dispose();
  appServer.close();
  void outboundNetwork.destroy();
  state.close();
}

/** EX_CONFIG; the systemd unit's RestartPreventExitStatus keeps a rejected node stopped. */
const CREDENTIAL_REJECTED_EXIT_CODE = 78;

function shutdownAndExit(exitCode = 0): void {
  if (shuttingDown) return;
  shutdown();
  // PTY foreground cleanup includes bounded ps checks and a delayed SIGKILL.
  // Keep both service-stop and interactive-stop paths alive long enough to finish.
  setTimeout(() => process.exit(exitCode), 4_000);
}
process.on("SIGINT", () => shutdownAndExit());
process.on("SIGTERM", () => shutdownAndExit());
if (process.connected && process.env.CC_AGENT_UPDATE_RELEASES) process.on('disconnect', () => shutdownAndExit());

console.log(`[agent] node ${config.nodeName} (${config.nodeId})`);
console.log(`[agent] runtime: ${config.runtime === "claude" ? "Claude Code" : "Codex"} (${codexVersion()})`);
console.log(`[agent] workspaces: ${config.workspaces.map((workspace) => `${workspace.name}=${workspace.path}`).join(", ")}`);
if (config.yolo) console.warn(`[agent] 全权限模式已启用：${runtimeLabel} 命令不经过审批或沙箱隔离`);
if (config.codexProxyOnly) {
  console.log(`[agent] 代理模式：仅 ${runtimeLabel} 使用系统代理${hasProxyEnvironment() ? "" : "（当前未检测到代理环境变量）"}`);
}

async function bootstrap(): Promise<void> {
  await nodeTerminals.initialize();
  if (process.platform === "linux" || process.platform === "darwin") {
    try { nodeFiles = new NodeFiles(config.stateDirectory, defaultDirectory, outboundNetwork, config.controlUrl, emitNodeTool, Number(process.env.NODE_FILE_CONCURRENCY) || 2); }
    catch (error) { console.warn("[agent] node files unavailable:", error instanceof Error ? error.message : "初始化失败"); }
    await nodeFiles?.direct.initialize();
  }
  const cleanAttachments = () => cleanupAttachmentCache(attachmentDirectory, config.attachmentCacheRetentionDays);
  cleanAttachments();
  attachmentCleanupTimer = setInterval(cleanAttachments, 24 * 60 * 60 * 1000);
  try {
    await appServer.start();
    runtimeReady = true;
    const cachedModels = readModelCache();
    if (cachedModels?.fresh) {
      availableModels = cachedModels.models;
      console.log(`[agent] models: ${availableModels.map((model) => model.displayName).join(", ") || "local default"} (cached)`);
    } else {
      try {
        availableModels = parseModelCatalog(await appServer.request<ModelListResult>("model/list", {
          limit: 100,
          includeHidden: false,
        }));
        try {
          writeModelCache(availableModels);
        } catch (error) {
          console.warn("[agent] unable to persist model cache", error instanceof Error ? error.message : error);
        }
        console.log(`[agent] models: ${availableModels.map((model) => model.displayName).join(", ") || "local default"}`);
      } catch (error) {
        if (!cachedModels) throw error;
        availableModels = cachedModels.models;
        console.warn("[agent] unable to refresh models; using stale cache", error instanceof Error ? error.message : error);
      }
    }
  } catch (error) {
    console.warn("[agent] unable to discover models; using local default", error instanceof Error ? error.message : error);
  }
  connect();
}

void bootstrap();
