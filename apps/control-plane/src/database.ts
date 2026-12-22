import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  AgentErrorPayload,
  AgentRuntime,
  ConversationCompaction,
  ConversationCompactionPayload,
  ConversationTokenUsage,
  ConversationTokenUsagePayload,
  InteractionRequestedPayload,
  MessageSnapshotPayload,
  MessageOutputStats,
  ControlCommand,
  ModelDescriptor,
  NodeDescriptor,
  RunProgressPayload,
  RunFinishedPayload,
  RunStartedPayload,
  RunErrorCode,
  RuntimeQuotaReport,
  WorkspaceSource,
  WorkspaceStatus,
} from "@controller-center/protocol";

type Row = Record<string, unknown>;

export interface NodeRecord {
  id: string;
  /** Machine whose credential this runtime entry uses; access is granted per machine. */
  machineId: string;
  name: string;
  reportedName: string;
  platform: string;
  arch: string;
  agentVersion: string;
  runtime: AgentRuntime;
  /** Version string reported by the runtime's CLI. */
  codexVersion: string;
  permissionMode: "workspace-write" | "danger-full-access";
  maxConcurrentRuns: number;
  activeRuns: number;
  status: "online" | "offline";
  runtimeRemovedAt: string | null;
  accessMode: "enrolled" | "revoked" | "legacy";
  bootId: string | null;
  lastSeenAt: string;
  connectedAt: string | null;
  workspaces: WorkspaceRecord[];
  models: ModelDescriptor[];
  capabilities?: string[];
}

/** The last plan-quota read of a node, kept so any browser sees the same data and cooldowns. */
export interface NodeQuotaRecord {
  nodeId: string;
  /** The last successful report; a later failure keeps it. */
  report: RuntimeQuotaReport | null;
  succeededAt: string | null;
  /** When the most recent read finished, successful or not. */
  attemptedAt: string;
  /** Why the most recent read failed; null when it succeeded. */
  error: string | null;
}

/** One attempt to redeem a reset credit; retries of an unknown result reuse it. */
export interface NodeQuotaResetRecord {
  /** Also the idempotency key sent to the runtime. */
  id: string;
  nodeId: string;
  creditId: string;
  /** How the Web named the credit when it was picked; redeemed credits leave the list. */
  creditLabel: string | null;
  requestedAt: string;
  finishedAt: string | null;
  /** The runtime's outcome; null while running or when the result is unknown. */
  outcome: string | null;
  error: string | null;
}

export interface WorkspaceRecord {
  id: string;
  nodeId: string;
  name: string;
  path: string;
  source: WorkspaceSource;
  isDefault: boolean;
  status: WorkspaceStatus;
  validationError: string | null;
  lastValidatedAt: string | null;
  archivedAt: string | null;
  conversationCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ConversationRecord {
  id: string;
  nodeId: string;
  workspaceId: string;
  title: string;
  model: string | null;
  effort: string | null;
  fastMode?: boolean;
  clientRequestId: string | null;
  remoteThreadId: string | null;
  status: "creating" | "ready" | "error";
  error: string | null;
  pinnedAt: string | null;
  unread: boolean;
  unreadAt: string | null;
  latestRunStatus: RunRecord["status"] | null;
  tokenUsage: ConversationTokenUsage | null;
  compaction: ConversationCompaction | null;
  createdAt: string;
  updatedAt: string;
}

export interface ConversationListCursor {
  pinned: 0 | 1;
  unread: 0 | 1;
  sortAt: string;
  updatedAt: string;
  id: string;
}

export interface ConversationPage {
  data: ConversationRecord[];
  total?: number;
  nextCursor: ConversationListCursor | null;
}

export interface MessageListCursor {
  createdAt: string;
  roleOrder: 0 | 1;
  id: string;
}

export interface MessagePage {
  data: MessageRecord[];
  nextCursor: MessageListCursor | null;
}

const messageRoleOrder = "CASE role WHEN 'user' THEN 0 ELSE 1 END";

export interface RunRecord {
  id: string;
  conversationId: string;
  prompt: string;
  model: string | null;
  effort: string | null;
  fastMode?: boolean;
  clientRequestId: string | null;
  remoteTurnId: string | null;
  status: "queued" | "dispatching" | "running" | "waiting_approval" | "recovering" | "completed" | "failed" | "interrupted";
  progressPhase: string | null;
  progressLabel: string | null;
  progressUpdatedAt: string | null;
  recoveryDeadlineAt: string | null;
  error: string | null;
  errorCode: RunErrorCode | null;
  errorDismissedAt: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface MessageRecord {
  id: string;
  conversationId: string;
  runId: string | null;
  role: "user" | "assistant";
  content: string;
  revision: number;
  complete: boolean;
  outputStats?: MessageOutputStats;
  attachmentIds: string[];
  createdAt: string;
  updatedAt: string;
}

export interface NotificationRecord {
  id: string;
  nodeId: string;
  conversationId: string;
  runId: string | null;
  kind: "completed" | "failed" | "waiting_user" | "manual";
  title: string;
  readAt: string | null;
  createdAt: string;
  attentionAt: string;
  manualUnreadAt: string | null;
}

/** New-conversation defaults; the unprefixed pair predates Claude and applies to Codex. */
export interface GlobalSettingsRecord {
  defaultModel: string | null;
  defaultEffort: string | null;
  claudeDefaultModel: string | null;
  claudeDefaultEffort: string | null;
}

const globalSettingKeys = ["defaultModel", "defaultEffort", "claudeDefaultModel", "claudeDefaultEffort"] as const;

/** Used until Claude defaults are first saved: Opus (Claude Code's alias for Opus 5.5) at extra-high effort. */
const initialGlobalSettings: GlobalSettingsRecord = {
  defaultModel: null,
  defaultEffort: null,
  claudeDefaultModel: "opus",
  claudeDefaultEffort: "xhigh",
};

export interface AdminSessionRecord {
  id: string;
  tokenHash: string;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  revokedAt: string | null;
}

export interface EnrollmentTokenRecord {
  id: string;
  tokenHash: string;
  tokenCiphertext: string | null;
  createdAt: string;
  expiresAt: string;
  usedAt: string | null;
  revokedAt: string | null;
  nodeId: string | null;
  credentialId: string | null;
}

export interface NodeCredentialRecord {
  id: string;
  nodeId: string;
  tokenHash: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface AttachmentRecord {
  id: string;
  conversationId: string | null;
  messageClientId: string;
  name: string;
  mediaType: string;
  size: number;
  receivedSize: number;
  sha256: string | null;
  status: "uploading" | "ready" | "failed" | "consumed";
  storageKey: string;
  downloadToken: string;
  expiresAt: string;
  createdAt: string;
}

export interface ConversationOpenedFileRecord {
  id: string;
  conversationId: string;
  path: string;
  name: string;
  mediaType: string;
  size: number;
  openCount: number;
  firstOpenedAt: string;
  lastOpenedAt: string;
}

export interface UiEventRecord {
  revision: number;
  type: string;
  resourceId: string | null;
  conversationId: string | null;
  occurredAt: string;
}

export interface TaskCenterRecord {
  id: string;
  notificationId: string | null;
  nodeId: string;
  nodeName: string;
  conversationId: string;
  conversationTitle: string;
  runId: string | null;
  compactionId: string | null;
  status: RunRecord["status"] | ConversationRecord["status"];
  progressLabel: string | null;
  replyPreview: string | null;
  unread: boolean;
  manualUnread: boolean;
  manualUnreadAt: string | null;
  attentionAt: string;
  occurredAt: string;
}

export interface ApprovalRecord {
  id: string;
  nodeId: string;
  conversationId: string;
  runId: string | null;
  method: string;
  requestId: string;
  summary: string;
  risk: string | null;
  details: unknown;
  response: unknown | null;
  status: "pending" | "resolved" | "expired";
  requestedAt: string;
  resolvedAt: string | null;
}

export interface CommandRecord {
  id: string;
  nodeId: string;
  kind: string;
  command: ControlCommand;
  status: "queued" | "accepted" | "completed" | "failed";
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

function text(row: Row, key: string): string {
  return String(row[key]);
}

function nullableText(row: Row, key: string): string | null {
  const value = row[key];
  return value === null || value === undefined ? null : String(value);
}

/**
 * A node's display name. An entry nobody renamed takes its machine's Codex entry
 * name, so a Claude entry started on that machine reads as the same machine.
 */
/** Activity states the task center keeps visible, even after clearing the list. */
const taskCenterBusyStatusSql = "'queued', 'dispatching', 'running', 'waiting_approval', 'recovering'";
const taskCenterStatusSql = "COALESCE(p.status, r.status)";

/**
 * One row per conversation. A current compaction takes the place of the previous run,
 * and a more recent run takes over after compaction. Both listing and clearing use
 * the same activity and read-retention cutoff.
 */
const taskCenterEntriesSql = `
  FROM conversations c
  JOIN nodes n ON n.id = c.node_id
  LEFT JOIN notifications x ON x.conversation_id = c.id
  LEFT JOIN runs r ON r.id = (
    SELECT latest.id FROM runs latest WHERE latest.conversation_id = c.id
    ORDER BY latest.created_at DESC, latest.id DESC LIMIT 1
  )
  LEFT JOIN (
    SELECT id AS conversation_id,
      json_extract(compaction_json, '$.id') AS id,
      json_extract(compaction_json, '$.status') AS status,
      json_extract(compaction_json, '$.requestedAt') AS requested_at,
      json_extract(compaction_json, '$.startedAt') AS started_at,
      json_extract(compaction_json, '$.finishedAt') AS finished_at,
      json_extract(compaction_json, '$.error') AS error
    FROM conversations WHERE json_valid(compaction_json)
  ) p ON p.conversation_id = c.id
    AND COALESCE(r.status, '') NOT IN (${taskCenterBusyStatusSql})
    AND (p.status IN (${taskCenterBusyStatusSql}) OR p.requested_at >= COALESCE(r.created_at, ''))
  WHERE n.runtime_removed_at IS NULL
    AND (x.id IS NOT NULL OR ${taskCenterStatusSql} IN (${taskCenterBusyStatusSql})
      OR COALESCE(p.finished_at, p.requested_at, r.finished_at, r.created_at) >= ?)
    AND (c.task_center_cleared_at IS NULL OR ${taskCenterStatusSql} IN (${taskCenterBusyStatusSql})
      OR MAX(COALESCE(x.attention_at, ''), COALESCE(p.requested_at, r.created_at, ''),
        COALESCE(p.finished_at, r.finished_at, '')) > c.task_center_cleared_at)`;

function nodeNameSql(alias: string): string {
  return `COALESCE(NULLIF(${alias}.display_name, ''), `
    + `(SELECT NULLIF(m.display_name, '') FROM nodes m WHERE m.id = ${alias}.machine_id AND m.id <> ${alias}.id), ${alias}.name)`;
}

/** SQL matching the entries on the machine of the node id expression `nodeIdSql`. */
function machineEntriesSql(nodeIdSql: string): string {
  return `SELECT m.id FROM nodes m WHERE COALESCE(m.machine_id, m.id) = (SELECT COALESCE(o.machine_id, o.id) FROM nodes o WHERE o.id = ${nodeIdSql})`;
}

/**
 * Conversations using workspace row `w`. A Web workspace is shared by the
 * runtimes of its machine, so its count covers all of their conversations.
 */
const workspaceConversationCountSql = `(SELECT COUNT(*) FROM conversations c WHERE c.workspace_id = w.id
  AND (c.node_id = w.node_id OR (w.source = 'web' AND c.node_id IN (${machineEntriesSql("w.node_id")})))) AS conversation_count`;

function nodeQuotaReset(row: Row): NodeQuotaResetRecord {
  return {
    id: text(row, "id"),
    nodeId: text(row, "node_id"),
    creditId: text(row, "credit_id"),
    creditLabel: nullableText(row, "credit_label"),
    requestedAt: text(row, "requested_at"),
    finishedAt: nullableText(row, "finished_at"),
    outcome: nullableText(row, "outcome"),
    error: nullableText(row, "error"),
  };
}

function parseJson(value: unknown): unknown {
  return JSON.parse(String(value));
}

function conversationTokenUsage(value: unknown): ConversationTokenUsage | null {
  if (value === null || value === undefined) return null;
  try {
    const usage = parseJson(value) as Partial<ConversationTokenUsage>;
    if (!usage || typeof usage !== "object"
      || !Number.isSafeInteger(usage.totalTokens) || Number(usage.totalTokens) < 0
      || !Number.isSafeInteger(usage.contextTokens) || Number(usage.contextTokens) < 0
      || usage.modelContextWindow !== null && (!Number.isSafeInteger(usage.modelContextWindow) || Number(usage.modelContextWindow) <= 0)
      || typeof usage.updatedAt !== "string") return null;
    return usage as ConversationTokenUsage;
  } catch {
    return null;
  }
}

function messageOutputStats(value: unknown): MessageOutputStats | null {
  if (value === null || value === undefined) return null;
  try {
    const stats = parseJson(value) as MessageOutputStats;
    if (!stats || !Number.isSafeInteger(stats.estimatedTokens) || stats.estimatedTokens < 0
      || !Number.isSafeInteger(stats.elapsedMs) || stats.elapsedMs < 0
      || ![stats.averageTokensPerSecond, stats.recentTokensPerSecond].every((rate) => rate === null || typeof rate === "number" && Number.isFinite(rate) && rate >= 0)) return null;
    return stats;
  } catch { return null; }
}

const compactionStatuses = new Set<ConversationCompaction["status"]>([
  "queued", "dispatching", "running", "recovering", "completed", "failed",
]);

function conversationCompaction(value: unknown): ConversationCompaction | null {
  if (value === null || value === undefined) return null;
  try {
    const compaction = parseJson(value) as Partial<ConversationCompaction>;
    if (!compaction || typeof compaction !== "object"
      || typeof compaction.id !== "string" || !compaction.id
      || typeof compaction.status !== "string" || !compactionStatuses.has(compaction.status as ConversationCompaction["status"])
      || typeof compaction.requestedAt !== "string") return null;
    return {
      id: compaction.id,
      status: compaction.status as ConversationCompaction["status"],
      beforeContextTokens: Number.isSafeInteger(compaction.beforeContextTokens) && Number(compaction.beforeContextTokens) >= 0
        ? Number(compaction.beforeContextTokens)
        : null,
      afterContextTokens: Number.isSafeInteger(compaction.afterContextTokens) && Number(compaction.afterContextTokens) >= 0
        ? Number(compaction.afterContextTokens)
        : null,
      errorCode: typeof compaction.errorCode === "string" ? compaction.errorCode as RunErrorCode : null,
      error: typeof compaction.error === "string" ? compaction.error : null,
      errorDismissedAt: typeof compaction.errorDismissedAt === "string" ? compaction.errorDismissedAt : null,
      requestedAt: compaction.requestedAt,
      startedAt: typeof compaction.startedAt === "string" ? compaction.startedAt : null,
      finishedAt: typeof compaction.finishedAt === "string" ? compaction.finishedAt : null,
      recoveryDeadlineAt: typeof compaction.recoveryDeadlineAt === "string" ? compaction.recoveryDeadlineAt : null,
    };
  } catch {
    return null;
  }
}

function notificationPreview(value: string | null): string | null {
  if (!value) return null;
  const compact = value
    .replace(/```[\s\S]*?```/g, " [代码] ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*_#>`~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!compact) return null;
  const characters = Array.from(compact);
  return characters.length > 120 ? `${characters.slice(0, 120).join("")}…` : compact;
}

export class ControlDatabase {
  readonly sqlite: DatabaseSync;

  constructor(databasePath: string, options: { recoverRuntimeState?: boolean } = {}) {
    mkdirSync(path.dirname(databasePath), { recursive: true });
    this.sqlite = new DatabaseSync(databasePath);
    this.sqlite.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    this.migrate();
    if (options.recoverRuntimeState !== false) {
      this.sqlite.prepare("UPDATE nodes SET status = 'offline', active_runs = 0, connected_at = NULL").run();
      const recoveryDeadline = new Date(Date.now() + 120_000).toISOString();
      this.sqlite.prepare(`
        UPDATE runs SET status = 'recovering', recovery_deadline_at = ?
        WHERE status IN ('dispatching', 'running', 'waiting_approval')
      `).run(recoveryDeadline);
      this.markCompactionsRecovering(null, recoveryDeadline);
    }
  }

  close(): void {
    this.sqlite.close();
  }

  transaction<T>(work: () => T): T {
    this.sqlite.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.sqlite.exec("COMMIT");
      return result;
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
  }

  private migrate(): void {
    this.sqlite.exec(`
      CREATE TABLE IF NOT EXISTS nodes (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        display_name TEXT,
        platform TEXT NOT NULL,
        arch TEXT NOT NULL,
        agent_version TEXT NOT NULL,
        codex_version TEXT NOT NULL,
        permission_mode TEXT NOT NULL DEFAULT 'workspace-write',
        max_concurrent_runs INTEGER NOT NULL DEFAULT 1,
        active_runs INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'offline',
        boot_id TEXT,
        last_seen_at TEXT NOT NULL,
        connected_at TEXT,
        model_catalog_json TEXT NOT NULL DEFAULT '[]',
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS workspaces (
        node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
        id TEXT NOT NULL,
        name TEXT NOT NULL,
        path TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'config',
        is_default INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'valid',
        validation_error TEXT,
        last_validated_at TEXT,
        archived_at TEXT,
        created_at TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL DEFAULT '',
        PRIMARY KEY (node_id, id)
      );
      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY,
        node_id TEXT NOT NULL REFERENCES nodes(id),
        workspace_id TEXT NOT NULL,
        title TEXT NOT NULL,
        model TEXT,
        effort TEXT,
        client_request_id TEXT,
        remote_thread_id TEXT,
        status TEXT NOT NULL,
        error TEXT,
        compaction_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS conversations_node_idx ON conversations(node_id, updated_at DESC);
      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        prompt TEXT NOT NULL,
        model TEXT,
        effort TEXT,
        remote_turn_id TEXT,
        status TEXT NOT NULL,
        error TEXT,
        error_code TEXT,
        error_dismissed_at TEXT,
        created_at TEXT NOT NULL,
        started_at TEXT,
        finished_at TEXT
      );
      CREATE INDEX IF NOT EXISTS runs_conversation_idx ON runs(conversation_id, created_at);
      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        run_id TEXT REFERENCES runs(id) ON DELETE SET NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1,
        complete INTEGER NOT NULL DEFAULT 1,
        attachment_ids_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS messages_conversation_idx ON messages(conversation_id, created_at);
      CREATE TABLE IF NOT EXISTS events (
        id TEXT PRIMARY KEY,
        node_id TEXT NOT NULL REFERENCES nodes(id),
        conversation_id TEXT,
        run_id TEXT,
        method TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        occurred_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS events_conversation_idx ON events(conversation_id, occurred_at);
      CREATE TABLE IF NOT EXISTS approvals (
        id TEXT PRIMARY KEY,
        node_id TEXT NOT NULL REFERENCES nodes(id),
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        run_id TEXT,
        method TEXT NOT NULL,
        request_id TEXT NOT NULL,
        details_json TEXT NOT NULL,
        response_json TEXT,
        status TEXT NOT NULL,
        requested_at TEXT NOT NULL,
        resolved_at TEXT
      );
      CREATE INDEX IF NOT EXISTS approvals_status_idx ON approvals(status, requested_at);
      CREATE TABLE IF NOT EXISTS commands (
        id TEXT PRIMARY KEY,
        node_id TEXT NOT NULL REFERENCES nodes(id),
        kind TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL,
        error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS commands_node_status_idx ON commands(node_id, status, created_at);
      CREATE TABLE IF NOT EXISTS deliveries (
        node_id TEXT NOT NULL,
        boot_id TEXT NOT NULL,
        sequence INTEGER NOT NULL,
        received_at TEXT NOT NULL,
        PRIMARY KEY (node_id, boot_id, sequence)
      );
      CREATE TABLE IF NOT EXISTS notifications (
        id TEXT PRIMARY KEY,
        node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        run_id TEXT REFERENCES runs(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        read_at TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS notifications_unread_idx ON notifications(read_at, created_at DESC);
      CREATE TABLE IF NOT EXISTS settings (
        scope TEXT NOT NULL,
        scope_id TEXT NOT NULL,
        key TEXT NOT NULL,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (scope, scope_id, key)
      );
      CREATE TABLE IF NOT EXISTS knowledge_notes (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        tags_json TEXT NOT NULL,
        source_json TEXT,
        pinned INTEGER NOT NULL DEFAULT 0,
        revision INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT
      );
      CREATE INDEX IF NOT EXISTS knowledge_notes_order
        ON knowledge_notes(pinned DESC, updated_at DESC, id DESC) WHERE deleted_at IS NULL;
      CREATE TABLE IF NOT EXISTS attachments (
        id TEXT PRIMARY KEY,
        conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
        message_client_id TEXT NOT NULL,
        name TEXT NOT NULL,
        media_type TEXT NOT NULL,
        size INTEGER NOT NULL,
        received_size INTEGER NOT NULL DEFAULT 0,
        sha256 TEXT,
        status TEXT NOT NULL,
        storage_key TEXT NOT NULL,
        download_token TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS attachments_expiry_idx ON attachments(status, expires_at);
      CREATE INDEX IF NOT EXISTS attachments_conversation_idx ON attachments(conversation_id, created_at);
      CREATE TABLE IF NOT EXISTS conversation_opened_files (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        path TEXT NOT NULL,
        name TEXT NOT NULL,
        media_type TEXT NOT NULL,
        size INTEGER NOT NULL,
        open_count INTEGER NOT NULL DEFAULT 1,
        first_opened_at TEXT NOT NULL,
        last_opened_at TEXT NOT NULL,
        UNIQUE (conversation_id, path)
      );
      CREATE INDEX IF NOT EXISTS conversation_opened_files_order_idx
        ON conversation_opened_files(conversation_id, last_opened_at DESC, id DESC);
      CREATE TABLE IF NOT EXISTS ui_events (
        revision INTEGER PRIMARY KEY AUTOINCREMENT,
        type TEXT NOT NULL,
        resource_id TEXT,
        conversation_id TEXT,
        occurred_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS admin_credentials (
        id TEXT PRIMARY KEY CHECK (id = 'primary'),
        token_hash TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS admin_sessions (
        id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL,
        created_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        revoked_at TEXT
      );
      CREATE INDEX IF NOT EXISTS admin_sessions_expiry_idx ON admin_sessions(expires_at, revoked_at);
      CREATE TABLE IF NOT EXISTS enrollment_tokens (
        id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL,
        token_ciphertext TEXT,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        used_at TEXT,
        revoked_at TEXT,
        node_id TEXT,
        credential_id TEXT
      );
      CREATE INDEX IF NOT EXISTS enrollment_tokens_expiry_idx ON enrollment_tokens(expires_at, used_at, revoked_at);
      CREATE TABLE IF NOT EXISTS node_credentials (
        id TEXT PRIMARY KEY,
        node_id TEXT NOT NULL,
        token_hash TEXT NOT NULL,
        created_at TEXT NOT NULL,
        last_used_at TEXT,
        revoked_at TEXT
      );
      CREATE INDEX IF NOT EXISTS node_credentials_node_idx ON node_credentials(node_id, revoked_at);
      CREATE TABLE IF NOT EXISTS node_quotas (
        node_id TEXT PRIMARY KEY,
        report_json TEXT,
        succeeded_at TEXT,
        attempted_at TEXT NOT NULL,
        error TEXT
      );
      CREATE TABLE IF NOT EXISTS node_quota_resets (
        id TEXT PRIMARY KEY,
        node_id TEXT NOT NULL,
        credit_id TEXT NOT NULL,
        credit_label TEXT,
        requested_at TEXT NOT NULL,
        finished_at TEXT,
        outcome TEXT,
        error TEXT
      );
      CREATE INDEX IF NOT EXISTS node_quota_resets_node_idx ON node_quota_resets(node_id, requested_at);
    `);
    this.ensureColumn("nodes", "display_name", "TEXT");
    this.ensureColumn("nodes", "model_catalog_json", "TEXT NOT NULL DEFAULT '[]'");
    this.ensureColumn("nodes", "capabilities_json", "TEXT NOT NULL DEFAULT '[]'");
    this.ensureColumn("nodes", "permission_mode", "TEXT NOT NULL DEFAULT 'workspace-write'");
    // Rows written before runtimes were selectable all came from Codex Agents.
    this.ensureColumn("nodes", "runtime", "TEXT NOT NULL DEFAULT 'codex'");
    // NULL for nodes from Agents that predate shared machines: their id is the machine.
    this.ensureColumn("nodes", "machine_id", "TEXT");
    this.ensureColumn("nodes", "runtime_removed_at", "TEXT");
    this.ensureColumn("workspaces", "source", "TEXT NOT NULL DEFAULT 'config'");
    this.ensureColumn("workspaces", "is_default", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("workspaces", "status", "TEXT NOT NULL DEFAULT 'valid'");
    this.ensureColumn("workspaces", "validation_error", "TEXT");
    this.ensureColumn("workspaces", "last_validated_at", "TEXT");
    this.ensureColumn("workspaces", "archived_at", "TEXT");
    this.ensureColumn("workspaces", "created_at", "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn("workspaces", "updated_at", "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn("conversations", "effort", "TEXT");
    this.ensureColumn("conversations", "fast_mode", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("conversations", "client_request_id", "TEXT");
    this.ensureColumn("conversations", "pinned_at", "TEXT");
    this.ensureColumn("conversations", "token_usage_json", "TEXT");
    this.ensureColumn("conversations", "compaction_json", "TEXT");
    this.ensureColumn("conversations", "task_center_cleared_at", "TEXT");
    this.ensureColumn("notifications", "attention_at", "TEXT");
    this.ensureColumn("notifications", "manual_unread_at", "TEXT");
    this.migrateConversationNotifications();
    this.ensureColumn("runs", "client_request_id", "TEXT");
    this.ensureColumn("runs", "fast_mode", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("messages", "output_stats_json", "TEXT");
    this.ensureColumn("runs", "progress_phase", "TEXT");
    this.ensureColumn("runs", "progress_label", "TEXT");
    this.ensureColumn("runs", "progress_updated_at", "TEXT");
    this.ensureColumn("runs", "recovery_deadline_at", "TEXT");
    this.ensureColumn("runs", "error_code", "TEXT");
    this.ensureColumn("runs", "error_dismissed_at", "TEXT");
    this.ensureColumn("approvals", "summary", "TEXT NOT NULL DEFAULT '需要你的确认'");
    this.ensureColumn("approvals", "risk", "TEXT");
    this.ensureColumn("enrollment_tokens", "token_ciphertext", "TEXT");
    this.ensureColumn("ui_events", "conversation_id", "TEXT");
    this.sqlite.exec("CREATE UNIQUE INDEX IF NOT EXISTS conversations_client_request_idx ON conversations(client_request_id) WHERE client_request_id IS NOT NULL;");
    this.sqlite.exec("CREATE INDEX IF NOT EXISTS conversations_node_order_idx ON conversations(node_id, pinned_at DESC, updated_at DESC, id DESC);");
    this.sqlite.exec("CREATE INDEX IF NOT EXISTS conversations_order_idx ON conversations(pinned_at DESC, updated_at DESC, id DESC);");
    this.sqlite.exec("CREATE UNIQUE INDEX IF NOT EXISTS runs_client_request_idx ON runs(client_request_id) WHERE client_request_id IS NOT NULL;");
    this.sqlite.exec("CREATE INDEX IF NOT EXISTS workspaces_node_status_idx ON workspaces(node_id, archived_at, is_default DESC, name);");
    this.sqlite.exec("CREATE INDEX IF NOT EXISTS ui_events_occurred_idx ON ui_events(occurred_at);");
    this.sqlite.prepare("UPDATE workspaces SET created_at = CASE WHEN created_at = '' THEN ? ELSE created_at END, updated_at = CASE WHEN updated_at = '' THEN ? ELSE updated_at END").run(new Date().toISOString(), new Date().toISOString());
    this.migrateLegacyMessages();
  }

  private migrateConversationNotifications(): void {
    if (this.sqlite.prepare("SELECT 1 FROM sqlite_master WHERE name = 'notifications_conversation_idx'").get()) return;
    this.transaction(() => {
      // Preserve unread from every old task notification while retaining the newest event.
      this.sqlite.exec(`
        UPDATE notifications SET
          attention_at = COALESCE(attention_at, created_at),
          read_at = CASE WHEN EXISTS (
            SELECT 1 FROM notifications old
            WHERE old.conversation_id = notifications.conversation_id AND old.read_at IS NULL
          ) THEN NULL ELSE read_at END;
        DELETE FROM notifications WHERE id NOT IN (
          SELECT id FROM (
            SELECT id, ROW_NUMBER() OVER (
              PARTITION BY conversation_id ORDER BY created_at DESC, id DESC
            ) AS position FROM notifications
          ) WHERE position = 1
        );
        DROP INDEX IF EXISTS notifications_run_kind_idx;
        CREATE UNIQUE INDEX notifications_conversation_idx ON notifications(conversation_id);
        CREATE INDEX IF NOT EXISTS notifications_attention_idx ON notifications(read_at, attention_at DESC);
      `);
    });
  }

  private migrateLegacyMessages(): void {
    const existing = this.sqlite.prepare("SELECT COUNT(*) AS count FROM messages").get() as Row;
    if (Number(existing.count) > 0) return;
    const runs = this.sqlite.prepare("SELECT id, conversation_id, prompt, created_at FROM runs ORDER BY created_at").all() as Row[];
    const insert = this.sqlite.prepare(`
      INSERT OR IGNORE INTO messages (
        id, conversation_id, run_id, role, content, revision, complete, attachment_ids_json, created_at, updated_at
      ) VALUES (?, ?, ?, 'user', ?, 1, 1, '[]', ?, ?)
    `);
    for (const run of runs) {
      insert.run(`legacy-user-${text(run, "id")}`, text(run, "conversation_id"), text(run, "id"), text(run, "prompt"), text(run, "created_at"), text(run, "created_at"));
    }

    const events = this.sqlite.prepare(`
      SELECT id, conversation_id, run_id, method, payload_json, occurred_at
      FROM events WHERE conversation_id IS NOT NULL ORDER BY occurred_at
    `).all() as Row[];
    const messages = new Map<string, { id: string; conversationId: string; runId: string | null; content: string; at: string }>();
    for (const event of events) {
      const payload = parseJson(event.payload_json) as Record<string, unknown>;
      const item = payload && typeof payload.item === "object" && payload.item !== null
        ? payload.item as Record<string, unknown>
        : null;
      const itemId = typeof payload.itemId === "string" ? payload.itemId : typeof item?.id === "string" ? item.id : text(event, "id");
      const key = `${text(event, "conversation_id")}:${itemId}`;
      if (text(event, "method") === "item/agentMessage/delta" && typeof payload.delta === "string") {
        const current = messages.get(key);
        if (current) current.content += payload.delta;
        else messages.set(key, { id: `legacy-agent-${itemId}`, conversationId: text(event, "conversation_id"), runId: nullableText(event, "run_id"), content: payload.delta, at: text(event, "occurred_at") });
      } else if (text(event, "method") === "item/completed" && item?.type === "agentMessage" && typeof item.text === "string") {
        const current = messages.get(key);
        if (current) current.content = item.text;
        else messages.set(key, { id: `legacy-agent-${itemId}`, conversationId: text(event, "conversation_id"), runId: nullableText(event, "run_id"), content: item.text, at: text(event, "occurred_at") });
      }
    }
    const insertAssistant = this.sqlite.prepare(`
      INSERT OR IGNORE INTO messages (
        id, conversation_id, run_id, role, content, revision, complete, attachment_ids_json, created_at, updated_at
      ) VALUES (?, ?, ?, 'assistant', ?, 1, 1, '[]', ?, ?)
    `);
    for (const message of messages.values()) {
      if (message.content.trim()) insertAssistant.run(message.id, message.conversationId, message.runId, message.content, message.at, message.at);
    }
  }

  private ensureColumn(table: string, column: string, definition: string): void {
    const columns = this.sqlite.prepare(`PRAGMA table_info(${table})`).all() as Row[];
    if (!columns.some((entry) => String(entry.name) === column)) {
      this.sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }

  private workspaceFromRow(row: Row, nodeOffline = false): WorkspaceRecord {
    const archivedAt = nullableText(row, "archived_at");
    const storedStatus = text(row, "status") as WorkspaceStatus;
    return {
      id: text(row, "id"),
      nodeId: text(row, "node_id"),
      name: text(row, "name"),
      path: text(row, "path"),
      source: text(row, "source") as WorkspaceSource,
      isDefault: Number(row.is_default) === 1,
      status: archivedAt ? "archived" : nodeOffline ? "offline" : storedStatus,
      validationError: nullableText(row, "validation_error"),
      lastValidatedAt: nullableText(row, "last_validated_at"),
      archivedAt,
      conversationCount: Number(row.conversation_count ?? 0),
      createdAt: text(row, "created_at"),
      updatedAt: text(row, "updated_at"),
    };
  }

  upsertNode(node: NodeDescriptor, bootId: string, now: string): boolean {
    const previous = this.sqlite.prepare("SELECT boot_id FROM nodes WHERE id = ?").get(node.id) as Row | undefined;
    const restarted = Boolean(previous?.boot_id && String(previous.boot_id) !== bootId);
    this.sqlite.exec("BEGIN");
    try {
      this.sqlite.prepare(`
        INSERT INTO nodes (
          id, machine_id, name, platform, arch, agent_version, runtime, codex_version,
          permission_mode, max_concurrent_runs, active_runs, status, boot_id, last_seen_at, connected_at, model_catalog_json, capabilities_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'online', ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          machine_id = excluded.machine_id,
          name = excluded.name,
          platform = excluded.platform,
          arch = excluded.arch,
          agent_version = excluded.agent_version,
          runtime = excluded.runtime,
          codex_version = excluded.codex_version,
          permission_mode = excluded.permission_mode,
          max_concurrent_runs = excluded.max_concurrent_runs,
          status = 'online',
          boot_id = excluded.boot_id,
          last_seen_at = excluded.last_seen_at,
          connected_at = excluded.connected_at,
          model_catalog_json = excluded.model_catalog_json,
          capabilities_json = excluded.capabilities_json,
          updated_at = excluded.updated_at
      `).run(
        node.id,
        node.machineId ?? node.id,
        node.name,
        node.platform,
        node.arch,
        node.agentVersion,
        node.runtime === "claude" ? "claude" : "codex",
        node.codexVersion,
        node.permissionMode === "danger-full-access" ? "danger-full-access" : "workspace-write",
        node.maxConcurrentRuns,
        bootId,
        now,
        now,
        JSON.stringify(node.models ?? []),
        JSON.stringify(Array.isArray(node.capabilities) ? node.capabilities.filter((capability) => typeof capability === "string") : []),
        now,
      );
      this.sqlite.prepare("UPDATE workspaces SET is_default = 0 WHERE node_id = ?").run(node.id);
      const previousLocal = this.sqlite.prepare(
        "SELECT id FROM workspaces WHERE node_id = ? AND source IN ('default', 'config')",
      ).all(node.id) as Row[];
      const incomingIds = new Set(node.workspaces.map((workspace) => workspace.id));
      const upsert = this.sqlite.prepare(`
        INSERT INTO workspaces (
          node_id, id, name, path, source, is_default, status,
          validation_error, last_validated_at, archived_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'valid', NULL, ?, NULL, ?, ?)
        ON CONFLICT(node_id, id) DO UPDATE SET
          name = excluded.name,
          path = excluded.path,
          source = excluded.source,
          is_default = excluded.is_default,
          status = 'valid',
          validation_error = NULL,
          last_validated_at = excluded.last_validated_at,
          archived_at = NULL,
          updated_at = excluded.updated_at
      `);
      for (const workspace of node.workspaces) {
        const conflict = this.sqlite.prepare(
          `SELECT source, path,
            (SELECT COUNT(*) FROM conversations c WHERE c.node_id = workspaces.node_id AND c.workspace_id = workspaces.id) AS conversation_count
           FROM workspaces WHERE node_id = ? AND id = ?`,
        ).get(node.id, workspace.id) as Row | undefined;
        if (conflict && !["default", "config", "history"].includes(text(conflict, "source"))) {
          throw new Error(`Agent workspace id conflicts with a Web workspace: ${workspace.id}`);
        }
        if (conflict && text(conflict, "path") !== workspace.path && Number(conflict.conversation_count ?? 0) > 0) {
          throw new Error(`Agent workspace id ${workspace.id} cannot move because existing conversations use its previous path`);
        }
        upsert.run(
          node.id,
          workspace.id,
          workspace.name,
          workspace.path,
          workspace.source,
          workspace.isDefault ? 1 : 0,
          now,
          now,
          now,
        );
      }
      for (const previous of previousLocal) {
        const workspaceId = text(previous, "id");
        if (incomingIds.has(workspaceId)) continue;
        const usage = this.sqlite.prepare(
          "SELECT COUNT(*) AS count FROM conversations WHERE node_id = ? AND workspace_id = ?",
        ).get(node.id, workspaceId) as Row;
        if (Number(usage.count) > 0) {
          this.sqlite.prepare(`
            UPDATE workspaces
            SET source = 'history', is_default = 0, archived_at = NULL, updated_at = ?
            WHERE node_id = ? AND id = ?
          `).run(now, node.id, workspaceId);
        } else {
          this.sqlite.prepare("DELETE FROM workspaces WHERE node_id = ? AND id = ?").run(node.id, workspaceId);
        }
      }
      for (const workspace of node.workspaces) {
        const aliases = this.sqlite.prepare(`
          SELECT id FROM workspaces
          WHERE node_id = ? AND path = ? AND id <> ? AND source IN ('web', 'history') AND archived_at IS NULL
        `).all(node.id, workspace.path, workspace.id) as Row[];
        for (const alias of aliases) {
          const aliasId = text(alias, "id");
          const usage = this.sqlite.prepare(
            "SELECT COUNT(*) AS count FROM conversations WHERE node_id = ? AND workspace_id = ?",
          ).get(node.id, aliasId) as Row;
          if (Number(usage.count) > 0) {
            this.sqlite.prepare("UPDATE workspaces SET source = 'history', is_default = 0, updated_at = ? WHERE node_id = ? AND id = ?")
              .run(now, node.id, aliasId);
          } else {
            this.sqlite.prepare("DELETE FROM workspaces WHERE node_id = ? AND id = ?").run(node.id, aliasId);
          }
        }
      }
      this.copyMachineWebWorkspaces(node.id, now);
      this.sqlite.exec("COMMIT");
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
    if (restarted) {
      const recoveryDeadline = new Date(new Date(now).getTime() + 120_000).toISOString();
      this.sqlite.prepare(`
        UPDATE runs
        SET status = 'recovering', error = NULL, error_dismissed_at = NULL, recovery_deadline_at = ?
        WHERE conversation_id IN (SELECT id FROM conversations WHERE node_id = ?)
          AND status IN ('dispatching', 'running', 'waiting_approval')
      `).run(recoveryDeadline, node.id);
      this.markCompactionsRecovering(node.id, recoveryDeadline);
    }
    return restarted;
  }

  updateHeartbeat(nodeId: string, activeRuns: number, now: string): boolean {
    const previous = this.sqlite.prepare("SELECT active_runs FROM nodes WHERE id = ?").get(nodeId) as Row | undefined;
    this.sqlite.prepare(
      "UPDATE nodes SET active_runs = ?, status = 'online', last_seen_at = ?, updated_at = ? WHERE id = ?",
    ).run(activeRuns, now, now, nodeId);
    return previous !== undefined && Number(previous.active_runs) !== activeRuns;
  }

  syncNodeActiveRuns(nodeId: string): boolean {
    const row = this.sqlite.prepare(`
      SELECT n.active_runs,
        (SELECT COUNT(*) FROM runs r JOIN conversations c ON c.id = r.conversation_id
         WHERE c.node_id = n.id AND r.status IN ('running', 'waiting_approval')) AS running_count
      FROM nodes n WHERE n.id = ?
    `).get(nodeId) as Row | undefined;
    if (!row || Number(row.active_runs) === Number(row.running_count)) return false;
    this.sqlite.prepare("UPDATE nodes SET active_runs = ? WHERE id = ?").run(Number(row.running_count), nodeId);
    return true;
  }

  markNodeOffline(nodeId: string, now: string): void {
    const deadline = new Date(new Date(now).getTime() + 120_000).toISOString();
    this.sqlite.exec("BEGIN");
    try {
      this.sqlite.prepare(
        "UPDATE nodes SET status = 'offline', active_runs = 0, connected_at = NULL, updated_at = ? WHERE id = ?",
      ).run(now, nodeId);
      this.sqlite.prepare(`
        UPDATE runs SET status = 'recovering', recovery_deadline_at = ?
        WHERE conversation_id IN (SELECT id FROM conversations WHERE node_id = ?)
          AND status IN ('dispatching', 'running', 'waiting_approval')
      `).run(deadline, nodeId);
      this.markCompactionsRecovering(nodeId, deadline);
      this.sqlite.exec("COMMIT");
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
  }

  markStaleNodesOffline(cutoff: string, now: string): string[] {
    const rows = this.sqlite.prepare(
      "SELECT id FROM nodes WHERE status = 'online' AND last_seen_at < ?",
    ).all(cutoff) as Row[];
    const ids = rows.map((row) => text(row, "id"));
    for (const id of ids) this.markNodeOffline(id, now);
    return ids;
  }

  listNodes(includeRemoved = false): NodeRecord[] {
    const rows = this.sqlite.prepare(`
      SELECT n.*, ${nodeNameSql("n")} AS display_label,
        EXISTS(SELECT 1 FROM node_credentials nc WHERE nc.node_id = COALESCE(n.machine_id, n.id)) AS has_credentials,
        EXISTS(SELECT 1 FROM node_credentials nc WHERE nc.node_id = COALESCE(n.machine_id, n.id) AND nc.revoked_at IS NULL) AS has_active_credentials
      FROM nodes n ${includeRemoved ? "" : "WHERE n.runtime_removed_at IS NULL"}
      ORDER BY n.status DESC, n.name
    `).all() as Row[];
    const workspaceStatement = this.sqlite.prepare(`
      SELECT w.*, ${workspaceConversationCountSql}
      FROM workspaces w
      WHERE w.node_id = ?
      ORDER BY w.is_default DESC, w.archived_at IS NOT NULL, w.name
    `);
    return rows.map((row) => ({
      id: text(row, "id"),
      machineId: nullableText(row, "machine_id") ?? text(row, "id"),
      name: text(row, "display_label"),
      reportedName: text(row, "name"),
      platform: text(row, "platform"),
      arch: text(row, "arch"),
      agentVersion: text(row, "agent_version"),
      codexVersion: text(row, "codex_version"),
      runtime: text(row, "runtime") === "claude" ? "claude" : "codex",
      permissionMode: text(row, "permission_mode") === "danger-full-access" ? "danger-full-access" : "workspace-write",
      maxConcurrentRuns: Number(row.max_concurrent_runs),
      activeRuns: Number(row.active_runs),
      status: text(row, "status") as NodeRecord["status"],
      runtimeRemovedAt: nullableText(row, "runtime_removed_at"),
      accessMode: Number(row.has_active_credentials) === 1 ? "enrolled" : Number(row.has_credentials) === 1 ? "revoked" : "legacy",
      bootId: nullableText(row, "boot_id"),
      lastSeenAt: text(row, "last_seen_at"),
      connectedAt: nullableText(row, "connected_at"),
      models: parseJson(row.model_catalog_json ?? "[]") as ModelDescriptor[],
      capabilities: parseJson(row.capabilities_json ?? "[]") as string[],
      workspaces: (workspaceStatement.all(text(row, "id")) as Row[])
        .map((workspace) => this.workspaceFromRow(workspace, text(row, "status") !== "online")),
    }));
  }

  updateNodeName(nodeId: string, name: string | null, now: string): boolean {
    const result = this.sqlite.prepare(
      "UPDATE nodes SET display_name = ?, updated_at = ? WHERE id = ?",
    ).run(name, now, nodeId);
    return result.changes > 0;
  }

  getWorkspace(nodeId: string, workspaceId: string): WorkspaceRecord | null {
    const row = this.sqlite.prepare(`
      SELECT w.*, ${workspaceConversationCountSql}
      FROM workspaces w WHERE w.node_id = ? AND w.id = ?
    `).get(nodeId, workspaceId) as Row | undefined;
    if (!row) return null;
    const node = this.sqlite.prepare("SELECT status FROM nodes WHERE id = ?").get(nodeId) as Row | undefined;
    return this.workspaceFromRow(row, node ? text(node, "status") !== "online" : true);
  }

  listWorkspaces(nodeId: string, includeArchived = false): WorkspaceRecord[] {
    const rows = this.sqlite.prepare(`
      SELECT w.*, ${workspaceConversationCountSql}
      FROM workspaces w
      WHERE w.node_id = ? ${includeArchived ? "" : "AND w.archived_at IS NULL"}
      ORDER BY w.is_default DESC, w.archived_at IS NOT NULL, w.name
    `).all(nodeId) as Row[];
    const node = this.sqlite.prepare("SELECT status FROM nodes WHERE id = ?").get(nodeId) as Row | undefined;
    const offline = !node || text(node, "status") !== "online";
    return rows.map((row) => this.workspaceFromRow(row, offline));
  }

  listManagedWorkspacesForAgent(nodeId: string): Array<{ id: string; name: string; path: string; source: "web" | "history" }> {
    return (this.sqlite.prepare(`
      SELECT id, name, path, source FROM workspaces
      WHERE node_id = ? AND source IN ('web', 'history') AND archived_at IS NULL
      ORDER BY name
    `).all(nodeId) as Row[]).map((row) => ({
      id: text(row, "id"),
      name: text(row, "name"),
      path: text(row, "path"),
      source: text(row, "source") as "web" | "history",
    }));
  }

  findWorkspaceByPath(nodeId: string, workspacePath: string, exceptId?: string): WorkspaceRecord | null {
    const row = this.sqlite.prepare(`
      SELECT w.*, ${workspaceConversationCountSql}
      FROM workspaces w
      WHERE w.node_id = ? AND w.path = ? ${exceptId ? "AND w.id <> ?" : ""}
      LIMIT 1
    `).get(...(exceptId ? [nodeId, workspacePath, exceptId] : [nodeId, workspacePath])) as Row | undefined;
    return row ? this.workspaceFromRow(row) : null;
  }

  /**
   * Entries holding a copy of a workspace. A Web workspace is a directory of the
   * machine, so each runtime entry on it has a copy under the same id.
   */
  workspaceCopyNodeIds(nodeId: string, id: string): string[] {
    return (this.sqlite.prepare(`
      SELECT w.node_id FROM workspaces w
      WHERE w.id = ? AND (w.node_id = ? OR (
        w.source = 'web' AND w.node_id IN (${machineEntriesSql("?")})
        AND (SELECT own.source FROM workspaces own WHERE own.node_id = ? AND own.id = w.id) = 'web'
      ))
      ORDER BY w.node_id
    `).all(id, nodeId, nodeId, nodeId) as Row[]).map((row) => text(row, "node_id"));
  }

  /** Gives a runtime entry the Web workspaces the other runtimes of its machine list. */
  private copyMachineWebWorkspaces(nodeId: string, now: string): void {
    this.sqlite.prepare(`
      INSERT INTO workspaces (
        node_id, id, name, path, source, is_default, status,
        validation_error, last_validated_at, archived_at, created_at, updated_at
      )
      SELECT ?, w.id, w.name, w.path, 'web', 0, w.status, w.validation_error, w.last_validated_at, w.archived_at, w.created_at, ?
      FROM workspaces w
      WHERE w.source = 'web' AND w.node_id <> ? AND w.node_id IN (${machineEntriesSql("?")})
        -- An entry already listing the directory (e.g. as its startup directory) keeps its own row.
        AND NOT EXISTS (SELECT 1 FROM workspaces own WHERE own.node_id = ? AND (own.id = w.id OR own.path = w.path))
      GROUP BY w.id
    `).run(nodeId, now, nodeId, nodeId, nodeId);
  }

  createWebWorkspace(input: { id: string; nodeId: string; name: string; path: string; now: string }): WorkspaceRecord {
    this.sqlite.exec("BEGIN");
    try {
      this.sqlite.prepare(`
        INSERT INTO workspaces (
          node_id, id, name, path, source, is_default, status,
          validation_error, last_validated_at, archived_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, 'web', 0, 'valid', NULL, ?, NULL, ?, ?)
      `).run(input.nodeId, input.id, input.name, input.path, input.now, input.now, input.now);
      for (const entryId of this.machineNodeIds(this.machineIdOf(input.nodeId)!)) {
        if (entryId !== input.nodeId) this.copyMachineWebWorkspaces(entryId, input.now);
      }
      this.sqlite.exec("COMMIT");
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
    return this.getWorkspace(input.nodeId, input.id)!;
  }

  updateWorkspace(input: { nodeId: string; id: string; name?: string; path?: string; archived?: boolean; now: string }): WorkspaceRecord | null {
    const current = this.getWorkspace(input.nodeId, input.id);
    if (!current) return null;
    const name = input.name ?? current.name;
    const workspacePath = input.path ?? current.path;
    const archivedAt = input.archived === undefined ? current.archivedAt : input.archived ? input.now : null;
    const status = archivedAt
      ? "archived"
      : input.archived === false || input.path
        ? "valid"
        : current.status === "offline" ? "valid" : current.status;
    const copies = this.workspaceCopyNodeIds(input.nodeId, input.id);
    this.sqlite.prepare(`
      UPDATE workspaces SET name = ?, path = ?, status = ?, validation_error = ?,
        last_validated_at = ?, archived_at = ?, updated_at = ?
      WHERE id = ? AND node_id IN (${copies.map(() => "?").join(", ")})
    `).run(
      name,
      workspacePath,
      status,
      input.path ? null : current.validationError,
      input.path ? input.now : current.lastValidatedAt,
      archivedAt,
      input.now,
      input.id,
      ...copies,
    );
    return this.getWorkspace(input.nodeId, input.id);
  }

  updateWorkspaceValidation(nodeId: string, id: string, valid: boolean, error: string | null, now: string): WorkspaceRecord | null {
    const copies = this.workspaceCopyNodeIds(nodeId, id);
    this.sqlite.prepare(`
      UPDATE workspaces SET status = ?, validation_error = ?, last_validated_at = ?, updated_at = ?
      WHERE id = ? AND node_id IN (${copies.map(() => "?").join(", ")}) AND archived_at IS NULL
    `).run(valid ? "valid" : "invalid", valid ? null : error, now, now, id, ...copies);
    return this.getWorkspace(nodeId, id);
  }

  deleteUnusedWorkspace(nodeId: string, id: string): boolean {
    const copies = this.workspaceCopyNodeIds(nodeId, id);
    const placeholders = copies.map(() => "?").join(", ");
    return this.sqlite.prepare(`
      DELETE FROM workspaces
      WHERE id = ? AND node_id IN (${placeholders}) AND is_default = 0
        AND NOT EXISTS (SELECT 1 FROM conversations c WHERE c.workspace_id = workspaces.id AND c.node_id IN (${placeholders}))
    `).run(id, ...copies, ...copies).changes > 0;
  }

  createConversation(record: Omit<ConversationRecord, "unread" | "unreadAt">): void {
    this.sqlite.prepare(`
      INSERT INTO conversations (
        id, node_id, workspace_id, title, model, effort, fast_mode, client_request_id,
        remote_thread_id, status, error, compaction_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      record.id,
      record.nodeId,
      record.workspaceId,
      record.title,
      record.model,
      record.effort,
      record.fastMode === true ? 1 : 0,
      record.clientRequestId,
      record.remoteThreadId,
      record.status,
      record.error,
      record.compaction ? JSON.stringify(record.compaction) : null,
      record.createdAt,
      record.updatedAt,
    );
  }

  private conversationFromRow(row: Row): ConversationRecord {
    const hasEmbeddedLatestRun = Object.hasOwn(row, "latest_run_status");
    const latestRun = hasEmbeddedLatestRun ? undefined : this.sqlite.prepare(
      "SELECT status FROM runs WHERE conversation_id = ? ORDER BY created_at DESC, id DESC LIMIT 1",
    ).get(text(row, "id")) as Row | undefined;
    const attention = Object.hasOwn(row, "unread") ? row : this.sqlite.prepare(
      "SELECT 1 AS unread, attention_at AS unread_at FROM notifications WHERE conversation_id = ? AND read_at IS NULL",
    ).get(text(row, "id")) as Row | undefined;
    return {
      id: text(row, "id"),
      nodeId: text(row, "node_id"),
      workspaceId: text(row, "workspace_id"),
      title: text(row, "title"),
      model: nullableText(row, "model"),
      effort: nullableText(row, "effort"),
      fastMode: Number(row.fast_mode) === 1,
      clientRequestId: nullableText(row, "client_request_id"),
      remoteThreadId: nullableText(row, "remote_thread_id"),
      status: text(row, "status") as ConversationRecord["status"],
      error: nullableText(row, "error"),
      pinnedAt: nullableText(row, "pinned_at"),
      unread: Number(attention?.unread ?? 0) === 1,
      unreadAt: attention ? nullableText(attention, "unread_at") : null,
      latestRunStatus: hasEmbeddedLatestRun
        ? nullableText(row, "latest_run_status") as RunRecord["status"] | null
        : latestRun ? text(latestRun, "status") as RunRecord["status"] : null,
      tokenUsage: conversationTokenUsage(row.token_usage_json),
      compaction: conversationCompaction(row.compaction_json),
      createdAt: text(row, "created_at"),
      updatedAt: text(row, "updated_at"),
    };
  }

  getConversation(id: string): ConversationRecord | null {
    const row = this.sqlite.prepare("SELECT * FROM conversations WHERE id = ?").get(id) as Row | undefined;
    return row ? this.conversationFromRow(row) : null;
  }

  getConversationByClientRequestId(clientRequestId: string): ConversationRecord | null {
    const row = this.sqlite.prepare(
      "SELECT * FROM conversations WHERE client_request_id = ?",
    ).get(clientRequestId) as Row | undefined;
    return row ? this.conversationFromRow(row) : null;
  }

  private conversationOpenedFileFromRow(row: Row): ConversationOpenedFileRecord {
    return {
      id: text(row, "id"),
      conversationId: text(row, "conversation_id"),
      path: text(row, "path"),
      name: text(row, "name"),
      mediaType: text(row, "media_type"),
      size: Number(row.size),
      openCount: Number(row.open_count),
      firstOpenedAt: text(row, "first_opened_at"),
      lastOpenedAt: text(row, "last_opened_at"),
    };
  }

  upsertConversationOpenedFile(record: Omit<ConversationOpenedFileRecord, "openCount" | "firstOpenedAt" | "lastOpenedAt"> & { openedAt: string }): ConversationOpenedFileRecord {
    this.sqlite.prepare(`
      INSERT INTO conversation_opened_files (
        id, conversation_id, path, name, media_type, size, open_count, first_opened_at, last_opened_at
      ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
      ON CONFLICT(conversation_id, path) DO UPDATE SET
        name = excluded.name,
        media_type = excluded.media_type,
        size = excluded.size,
        open_count = conversation_opened_files.open_count + 1,
        last_opened_at = excluded.last_opened_at
    `).run(
      record.id,
      record.conversationId,
      record.path,
      record.name,
      record.mediaType,
      record.size,
      record.openedAt,
      record.openedAt,
    );
    const row = this.sqlite.prepare(
      "SELECT * FROM conversation_opened_files WHERE conversation_id = ? AND path = ?",
    ).get(record.conversationId, record.path) as Row | undefined;
    if (!row) throw new Error("Conversation opened file was not persisted");
    return this.conversationOpenedFileFromRow(row);
  }

  listConversationOpenedFiles(conversationId: string): ConversationOpenedFileRecord[] {
    return (this.sqlite.prepare(`
      SELECT * FROM conversation_opened_files
      WHERE conversation_id = ?
      ORDER BY last_opened_at DESC, id DESC
    `).all(conversationId) as Row[]).map((row) => this.conversationOpenedFileFromRow(row));
  }

  deleteConversationOpenedFile(conversationId: string, id: string): boolean {
    return this.sqlite.prepare(
      "DELETE FROM conversation_opened_files WHERE conversation_id = ? AND id = ?",
    ).run(conversationId, id).changes > 0;
  }

  listConversations(nodeId?: string): ConversationRecord[] {
    const rows = (nodeId
      ? this.sqlite.prepare("SELECT * FROM conversations WHERE node_id = ? ORDER BY updated_at DESC").all(nodeId)
      : this.sqlite.prepare("SELECT * FROM conversations ORDER BY updated_at DESC").all()) as Row[];
    return rows.map((row) => this.conversationFromRow(row));
  }

  ownsConversation(nodeId: string, conversationId: string): boolean {
    return Boolean(this.sqlite.prepare("SELECT 1 FROM conversations WHERE id = ? AND node_id = ?").get(conversationId, nodeId));
  }

  listTokenUsageBackfill(nodeId: string): Array<{ conversationId: string; threadId: string }> {
    const rows = this.sqlite.prepare(`
      SELECT id, remote_thread_id
      FROM conversations
      WHERE node_id = ? AND remote_thread_id IS NOT NULL AND token_usage_json IS NULL
      ORDER BY updated_at DESC, id DESC
    `).all(nodeId) as Row[];
    return rows.map((row) => ({
      conversationId: text(row, "id"),
      threadId: text(row, "remote_thread_id"),
    }));
  }

  listConversationPage(options: {
    nodeId?: string;
    query?: string;
    runStatus?: "active" | "failed";
    limit: number;
    cursor?: ConversationListCursor;
    includeTotal?: boolean;
  }): ConversationPage {
    const predicates: string[] = [];
    const baseParameters: Array<string | number> = [];
    if (options.nodeId) {
      predicates.push("c.node_id = ?");
      baseParameters.push(options.nodeId);
    } else {
      predicates.push("n.runtime_removed_at IS NULL");
    }
    const query = options.query?.trim();
    if (query) {
      if (options.nodeId) {
        predicates.push("instr(lower(c.title), lower(?)) > 0");
        baseParameters.push(query);
      } else {
        predicates.push(`(
          instr(lower(c.title), lower(?)) > 0
          OR instr(lower(${nodeNameSql("n")}), lower(?)) > 0
        )`);
        baseParameters.push(query, query);
      }
    }
    if (options.runStatus) {
      const latestRunStatus = "(SELECT r.status FROM runs r WHERE r.conversation_id = c.id ORDER BY r.created_at DESC, r.id DESC LIMIT 1)";
      if (options.runStatus === "active") {
        predicates.push(`${latestRunStatus} IN ('queued', 'dispatching', 'running', 'waiting_approval', 'recovering')`);
      } else {
        predicates.push(`${latestRunStatus} = 'failed'`);
      }
    }
    const baseWhere = predicates.length ? `WHERE ${predicates.join(" AND ")}` : "";
    const total = options.includeTotal === false ? undefined : Number((this.sqlite.prepare(`
        SELECT COUNT(*) AS count
        FROM conversations c
        JOIN nodes n ON n.id = c.node_id
        ${baseWhere}
      `).get(...baseParameters) as Row).count);

    const pagePredicates = [...predicates];
    const pageParameters = [...baseParameters];
    const pinnedOrder = "(CASE WHEN c.pinned_at IS NULL THEN 0 ELSE 1 END)";
    const unreadOrder = "(CASE WHEN x.id IS NOT NULL AND x.read_at IS NULL THEN 1 ELSE 0 END)";
    const timeOrder = `(CASE WHEN ${unreadOrder} = 1 THEN x.attention_at ELSE c.updated_at END)`;
    if (options.cursor) {
      pagePredicates.push(`(${pinnedOrder}, ${unreadOrder}, ${timeOrder}, c.id) < (?, ?, ?, ?)`);
      pageParameters.push(options.cursor.pinned, options.cursor.unread, options.cursor.sortAt, options.cursor.id);
    }
    const pageWhere = pagePredicates.length ? `WHERE ${pagePredicates.join(" AND ")}` : "";
    const rows = this.sqlite.prepare(`
      SELECT c.*, ${unreadOrder} AS unread,
        CASE WHEN ${unreadOrder} = 1 THEN x.attention_at END AS unread_at,
        ${timeOrder} AS sort_at,
        (SELECT r.status FROM runs r WHERE r.conversation_id = c.id ORDER BY r.created_at DESC, r.id DESC LIMIT 1) AS latest_run_status
      FROM conversations c
      JOIN nodes n ON n.id = c.node_id
      LEFT JOIN notifications x ON x.conversation_id = c.id
      ${pageWhere}
      ORDER BY ${pinnedOrder} DESC, ${unreadOrder} DESC, ${timeOrder} DESC, c.id DESC
      LIMIT ?
    `).all(...pageParameters, options.limit + 1) as Row[];
    const hasMore = rows.length > options.limit;
    const pageRows = hasMore ? rows.slice(0, options.limit) : rows;
    const last = pageRows.at(-1);
    return {
      data: pageRows.map((row) => this.conversationFromRow(row)),
      ...(total === undefined ? {} : { total }),
      nextCursor: hasMore && last ? {
        pinned: nullableText(last, "pinned_at") ? 1 : 0,
        unread: Number(last.unread) === 1 ? 1 : 0,
        sortAt: text(last, "sort_at"),
        updatedAt: text(last, "updated_at"),
        id: text(last, "id"),
      } : null,
    };
  }

  bindConversation(id: string, threadId: string, now: string): void {
    this.sqlite.prepare(
      "UPDATE conversations SET remote_thread_id = ?, status = 'ready', error = NULL, updated_at = ? WHERE id = ?",
    ).run(threadId, now, id);
  }

  updateConversationPreferences(id: string, model: string | null, effort: string | null, now: string, fastMode?: boolean): void {
    this.sqlite.prepare(
      "UPDATE conversations SET model = ?, effort = ?, updated_at = ?, fast_mode = COALESCE(?, fast_mode) WHERE id = ?",
    ).run(model, effort, now, fastMode === undefined ? null : fastMode ? 1 : 0, id);
  }

  updateConversationTokenUsage(nodeId: string, payload: ConversationTokenUsagePayload): boolean {
    const conversation = this.sqlite.prepare(
      "SELECT remote_thread_id, token_usage_json FROM conversations WHERE id = ? AND node_id = ?",
    ).get(payload.conversationId, nodeId) as Row | undefined;
    if (!conversation || nullableText(conversation, "remote_thread_id") !== payload.threadId) return false;
    const previous = conversationTokenUsage(conversation.token_usage_json);
    if (previous && previous.updatedAt > payload.updatedAt) return false;
    return this.sqlite.prepare(
      "UPDATE conversations SET token_usage_json = ? WHERE id = ? AND node_id = ?",
    ).run(JSON.stringify({
      totalTokens: payload.totalTokens,
      contextTokens: payload.contextTokens,
      modelContextWindow: payload.modelContextWindow,
      updatedAt: payload.updatedAt,
      ...(payload.outputTokens !== undefined ? { outputTokens: payload.outputTokens } : {}),
      ...(payload.reasoningOutputTokens !== undefined ? { reasoningOutputTokens: payload.reasoningOutputTokens } : {}),
    } satisfies ConversationTokenUsage), payload.conversationId, nodeId).changes > 0;
  }

  createConversationCompaction(conversationId: string, compactionId: string, requestedAt: string): ConversationCompaction {
    const conversation = this.getConversation(conversationId);
    if (!conversation) throw new Error(`Conversation not found: ${conversationId}`);
    if (conversation.compaction && ["queued", "dispatching", "running", "recovering"].includes(conversation.compaction.status)) {
      throw new Error("Conversation already has an active compaction");
    }
    const compaction: ConversationCompaction = {
      id: compactionId,
      status: "queued",
      beforeContextTokens: conversation.tokenUsage?.contextTokens ?? null,
      afterContextTokens: null,
      errorCode: null,
      error: null,
      errorDismissedAt: null,
      requestedAt,
      startedAt: null,
      finishedAt: null,
      recoveryDeadlineAt: null,
    };
    this.sqlite.prepare("UPDATE conversations SET compaction_json = ? WHERE id = ?")
      .run(JSON.stringify(compaction), conversationId);
    return compaction;
  }

  markConversationCompactionDispatching(conversationId: string, compactionId: string): void {
    const current = this.getConversation(conversationId)?.compaction;
    if (!current || current.id !== compactionId || current.status !== "queued") return;
    const next: ConversationCompaction = { ...current, status: "dispatching" };
    this.sqlite.prepare("UPDATE conversations SET compaction_json = ? WHERE id = ?")
      .run(JSON.stringify(next), conversationId);
  }

  updateConversationCompaction(nodeId: string, payload: ConversationCompactionPayload): boolean {
    const conversation = this.getConversation(payload.conversationId);
    const current = conversation?.compaction;
    if (!conversation || conversation.nodeId !== nodeId || conversation.remoteThreadId !== payload.threadId
      || !current || current.id !== payload.compactionId
      || ["completed", "failed"].includes(current.status)) return false;
    const next: ConversationCompaction = {
      ...current,
      status: payload.status,
      beforeContextTokens: payload.beforeContextTokens ?? current.beforeContextTokens,
      afterContextTokens: payload.afterContextTokens ?? current.afterContextTokens,
      errorCode: payload.errorCode ?? null,
      error: payload.error ?? null,
      startedAt: current.startedAt ?? (payload.status === "running" ? payload.occurredAt : null),
      finishedAt: payload.status === "running" ? null : payload.occurredAt,
      recoveryDeadlineAt: null,
    };
    return this.sqlite.prepare("UPDATE conversations SET compaction_json = ? WHERE id = ?")
      .run(JSON.stringify(next), conversation.id).changes > 0;
  }

  failConversationCompaction(
    conversationId: string,
    compactionId: string,
    error: string,
    now: string,
    errorCode: RunErrorCode | null = null,
  ): boolean {
    const current = this.getConversation(conversationId)?.compaction;
    if (!current || current.id !== compactionId || ["completed", "failed"].includes(current.status)) return false;
    const next: ConversationCompaction = {
      ...current,
      status: "failed",
      errorCode,
      error,
      finishedAt: now,
      recoveryDeadlineAt: null,
    };
    return this.sqlite.prepare("UPDATE conversations SET compaction_json = ? WHERE id = ?")
      .run(JSON.stringify(next), conversationId).changes > 0;
  }

  dismissConversationCompactionError(conversationId: string, compactionId: string, now: string): boolean {
    return this.sqlite.prepare(`
      UPDATE conversations SET compaction_json = json_set(compaction_json, '$.errorDismissedAt', ?)
      WHERE id = ? AND json_extract(compaction_json, '$.id') = ?
        AND json_extract(compaction_json, '$.status') = 'failed'
        AND COALESCE(json_extract(compaction_json, '$.error'), '') <> ''
    `).run(now, conversationId, compactionId).changes > 0;
  }

  hasActiveConversationCompaction(conversationId: string): boolean {
    const compaction = this.getConversation(conversationId)?.compaction;
    return Boolean(compaction && ["queued", "dispatching", "running", "recovering"].includes(compaction.status));
  }

  private markCompactionsRecovering(nodeId: string | null, deadline: string): void {
    const rows = (nodeId
      ? this.sqlite.prepare("SELECT id, compaction_json FROM conversations WHERE node_id = ? AND compaction_json IS NOT NULL").all(nodeId)
      : this.sqlite.prepare("SELECT id, compaction_json FROM conversations WHERE compaction_json IS NOT NULL").all()) as Row[];
    const update = this.sqlite.prepare("UPDATE conversations SET compaction_json = ? WHERE id = ?");
    for (const row of rows) {
      const compaction = conversationCompaction(row.compaction_json);
      if (!compaction || !["dispatching", "running"].includes(compaction.status)) continue;
      update.run(JSON.stringify({ ...compaction, status: "recovering", recoveryDeadlineAt: deadline }), text(row, "id"));
    }
  }

  reconcileNodeCompactions(nodeId: string, activeCompactionIds: string[], now: string): string[] {
    const rows = this.sqlite.prepare(
      "SELECT id, compaction_json FROM conversations WHERE node_id = ? AND compaction_json IS NOT NULL",
    ).all(nodeId) as Row[];
    const active = new Set(activeCompactionIds);
    const changedConversationIds: string[] = [];
    for (const row of rows) {
      const compaction = conversationCompaction(row.compaction_json);
      if (!compaction || compaction.status !== "recovering") continue;
      if (active.has(compaction.id)) {
        this.sqlite.prepare("UPDATE conversations SET compaction_json = ? WHERE id = ?")
          .run(JSON.stringify({ ...compaction, status: "running", recoveryDeadlineAt: null }), text(row, "id"));
        changedConversationIds.push(text(row, "id"));
      } else if (this.failConversationCompaction(
        text(row, "id"),
        compaction.id,
        "节点重连后无法确认上下文压缩状态，请重新发起压缩",
        now,
        "internal_error",
      )) {
        changedConversationIds.push(text(row, "id"));
      }
    }
    return changedConversationIds;
  }

  failExpiredRecoveringCompactions(now: string): string[] {
    const rows = this.sqlite.prepare("SELECT id, compaction_json FROM conversations WHERE compaction_json IS NOT NULL").all() as Row[];
    const failedConversationIds: string[] = [];
    for (const row of rows) {
      const compaction = conversationCompaction(row.compaction_json);
      if (!compaction || compaction.status !== "recovering" || !compaction.recoveryDeadlineAt
        || compaction.recoveryDeadlineAt >= now) continue;
      if (this.failConversationCompaction(
        text(row, "id"),
        compaction.id,
        "无法确认远端上下文压缩状态，恢复等待已超时",
        now,
        "internal_error",
      )) failedConversationIds.push(text(row, "id"));
    }
    return failedConversationIds;
  }

  updateConversation(id: string, input: { title?: string; pinned?: boolean }, now: string): ConversationRecord | null {
    const current = this.getConversation(id);
    if (!current) return null;
    const title = input.title ?? current.title;
    const pinnedAt = input.pinned === undefined ? current.pinnedAt : input.pinned ? now : null;
    this.sqlite.prepare(
      "UPDATE conversations SET title = ?, pinned_at = ?, updated_at = ? WHERE id = ?",
    ).run(title, pinnedAt, now, id);
    return this.getConversation(id);
  }

  deleteConversation(id: string): boolean {
    this.sqlite.exec("BEGIN");
    try {
      this.sqlite.prepare("DELETE FROM events WHERE conversation_id = ?").run(id);
      const result = this.sqlite.prepare("DELETE FROM conversations WHERE id = ?").run(id);
      this.sqlite.exec("COMMIT");
      return result.changes > 0;
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
  }

  failConversation(id: string, error: string, now: string): void {
    this.sqlite.prepare(
      "UPDATE conversations SET status = 'error', error = ?, updated_at = ? WHERE id = ?",
    ).run(error, now, id);
  }

  createRun(record: RunRecord): void {
    this.sqlite.prepare(`
      INSERT INTO runs (
        id, conversation_id, prompt, model, effort, fast_mode, client_request_id, remote_turn_id, status,
        progress_phase, progress_label, progress_updated_at, recovery_deadline_at,
        error, error_code, error_dismissed_at, created_at, started_at, finished_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      record.id,
      record.conversationId,
      record.prompt,
      record.model,
      record.effort,
      record.fastMode === true ? 1 : 0,
      record.clientRequestId,
      record.remoteTurnId,
      record.status,
      record.progressPhase,
      record.progressLabel,
      record.progressUpdatedAt,
      record.recoveryDeadlineAt,
      record.error,
      record.errorCode ?? null,
      record.errorDismissedAt,
      record.createdAt,
      record.startedAt,
      record.finishedAt,
    );
    this.touchConversation(record.conversationId, record.createdAt);
  }

  createConversationWithRun(conversation: ConversationRecord, run: RunRecord): void {
    this.transaction(() => {
      this.createConversation(conversation);
      this.createRun(run);
    });
  }

  private runFromRow(row: Row): RunRecord {
    return {
      id: text(row, "id"),
      conversationId: text(row, "conversation_id"),
      prompt: text(row, "prompt"),
      model: nullableText(row, "model"),
      effort: nullableText(row, "effort"),
      fastMode: Number(row.fast_mode) === 1,
      clientRequestId: nullableText(row, "client_request_id"),
      remoteTurnId: nullableText(row, "remote_turn_id"),
      status: text(row, "status") as RunRecord["status"],
      progressPhase: nullableText(row, "progress_phase"),
      progressLabel: nullableText(row, "progress_label"),
      progressUpdatedAt: nullableText(row, "progress_updated_at"),
      recoveryDeadlineAt: nullableText(row, "recovery_deadline_at"),
      error: nullableText(row, "error"),
      errorCode: nullableText(row, "error_code") as RunErrorCode | null,
      errorDismissedAt: nullableText(row, "error_dismissed_at"),
      createdAt: text(row, "created_at"),
      startedAt: nullableText(row, "started_at"),
      finishedAt: nullableText(row, "finished_at"),
    };
  }

  getRun(id: string): RunRecord | null {
    const row = this.sqlite.prepare("SELECT * FROM runs WHERE id = ?").get(id) as Row | undefined;
    return row ? this.runFromRow(row) : null;
  }

  getRunByClientRequestId(clientRequestId: string): RunRecord | null {
    const row = this.sqlite.prepare("SELECT * FROM runs WHERE client_request_id = ?").get(clientRequestId) as Row | undefined;
    return row ? this.runFromRow(row) : null;
  }

  listRuns(conversationId: string): RunRecord[] {
    return (this.sqlite.prepare("SELECT * FROM runs WHERE conversation_id = ? ORDER BY created_at").all(conversationId) as Row[])
      .map((row) => this.runFromRow(row));
  }

  listRecentRuns(conversationId: string, limit = 100): RunRecord[] {
    const normalizedLimit = Math.max(1, Math.min(200, Math.trunc(limit)));
    return (this.sqlite.prepare(`
      SELECT * FROM runs WHERE conversation_id = ? ORDER BY created_at DESC LIMIT ?
    `).all(conversationId, normalizedLimit) as Row[])
      .reverse()
      .map((row) => this.runFromRow(row));
  }

  hasActiveRun(conversationId: string): boolean {
    return Boolean(this.sqlite.prepare(`
      SELECT 1 FROM runs
      WHERE conversation_id = ? AND status IN ('queued', 'dispatching', 'running', 'waiting_approval', 'recovering')
      LIMIT 1
    `).get(conversationId));
  }

  hasActiveRunInWorkspace(nodeId: string, workspaceId: string): boolean {
    const workspace = this.sqlite.prepare("SELECT path FROM workspaces WHERE node_id = ? AND id = ?").get(nodeId, workspaceId) as Row | undefined;
    if (!workspace) return false;
    return Boolean(this.sqlite.prepare(`
      SELECT 1
      FROM runs r
      JOIN conversations c ON c.id = r.conversation_id
      JOIN workspaces w ON w.node_id = c.node_id AND w.id = c.workspace_id
      JOIN nodes n ON n.id = c.node_id
      -- Codex and Claude entries of one machine share its directories.
      WHERE COALESCE(n.machine_id, n.id) = (SELECT COALESCE(machine_id, id) FROM nodes WHERE id = ?)
        AND w.path = ?
        AND r.status IN ('queued', 'dispatching', 'running', 'waiting_approval', 'recovering')
      LIMIT 1
    `).get(nodeId, text(workspace, "path")));
  }

  latestCompletedTurnId(conversationId: string): string | null {
    const row = this.sqlite.prepare(`
      SELECT remote_turn_id FROM runs
      WHERE conversation_id = ? AND status = 'completed' AND remote_turn_id IS NOT NULL
      ORDER BY created_at DESC, rowid DESC LIMIT 1
    `).get(conversationId) as Row | undefined;
    return row ? text(row, "remote_turn_id") : null;
  }

  canDispatchQueuedRun(nodeId: string, conversationId: string | null, reserved = 0): boolean {
    const node = this.sqlite.prepare("SELECT max_concurrent_runs FROM nodes WHERE id = ?").get(nodeId) as Row | undefined;
    if (!node) return false;
    const active = this.sqlite.prepare(`
      SELECT
        COUNT(*) AS node_count,
        SUM(CASE WHEN c.id = ? THEN 1 ELSE 0 END) AS conversation_count
      FROM runs r
      JOIN conversations c ON c.id = r.conversation_id
      WHERE c.node_id = ?
        AND r.status IN ('dispatching', 'running', 'waiting_approval', 'recovering')
    `).get(conversationId, nodeId) as Row;
    return Number(active.node_count) + reserved < Number(node.max_concurrent_runs)
      && Number(active.conversation_count ?? 0) === 0;
  }

  markRunDispatching(id: string): void {
    this.sqlite.prepare("UPDATE runs SET status = 'dispatching' WHERE id = ? AND status = 'queued'").run(id);
  }

  startRun(payload: RunStartedPayload): void {
    this.sqlite.prepare(`
      UPDATE runs SET remote_turn_id = ?, status = 'running', progress_phase = 'analyzing',
        progress_label = '正在分析任务', progress_updated_at = ?, recovery_deadline_at = NULL,
        error = NULL, error_code = NULL, error_dismissed_at = NULL, started_at = ? WHERE id = ?
    `).run(payload.turnId, payload.startedAt, payload.startedAt, payload.runId);
    this.touchConversation(payload.conversationId, payload.startedAt);
  }

  updateRunProgress(payload: RunProgressPayload): void {
    this.sqlite.prepare(`
      UPDATE runs SET progress_phase = ?, progress_label = ?, progress_updated_at = ?,
        status = CASE WHEN status = 'recovering' THEN 'running' ELSE status END,
        recovery_deadline_at = NULL
      WHERE id = ? AND status NOT IN ('completed', 'failed', 'interrupted')
    `).run(payload.phase, payload.label, payload.occurredAt, payload.runId);
    this.touchConversation(payload.conversationId, payload.occurredAt);
  }

  finishRun(payload: RunFinishedPayload): void {
    this.sqlite.prepare(`
      UPDATE runs SET status = ?, error = ?, error_code = ?, error_dismissed_at = NULL, finished_at = ?, recovery_deadline_at = NULL,
        progress_phase = NULL, progress_label = NULL, progress_updated_at = ? WHERE id = ?
        AND status NOT IN ('completed', 'failed', 'interrupted')
    `).run(payload.status, payload.error ?? null, payload.errorCode ?? null, payload.finishedAt, payload.finishedAt, payload.runId);
    this.sqlite.prepare(
      "UPDATE approvals SET status = 'expired', resolved_at = ? WHERE run_id = ? AND status = 'pending'",
    ).run(payload.finishedAt, payload.runId);
    this.touchConversation(payload.conversationId, payload.finishedAt);
  }

  failRun(id: string, error: string, now: string, errorCode: RunErrorCode | null = null): void {
    this.sqlite.prepare(
      `UPDATE runs SET status = 'failed', error = ?, error_code = ?, error_dismissed_at = NULL, finished_at = ?
       WHERE id = ? AND status NOT IN ('completed', 'failed', 'interrupted')`,
    ).run(error, errorCode, now, id);
  }

  dismissRunError(id: string, now: string): boolean {
    return this.sqlite.prepare(
      "UPDATE runs SET error_dismissed_at = ? WHERE id = ? AND error IS NOT NULL",
    ).run(now, id).changes > 0;
  }

  reconcileNodeRuns(nodeId: string, activeRunIds: string[], now: string): string[] {
    const recovering = this.sqlite.prepare(`
      SELECT r.id FROM runs r JOIN conversations c ON c.id = r.conversation_id
      WHERE c.node_id = ? AND r.status = 'recovering'
    `).all(nodeId) as Row[];
    const active = new Set(activeRunIds);
    const failed: string[] = [];
    for (const row of recovering) {
      const runId = text(row, "id");
      if (active.has(runId)) {
        this.sqlite.prepare("UPDATE runs SET status = 'running', recovery_deadline_at = NULL WHERE id = ?").run(runId);
      } else {
        this.failRun(runId, "节点重启后无法确认原任务状态，为避免重复执行，任务没有自动重跑", now);
        failed.push(runId);
      }
    }
    return failed;
  }

  failExpiredRecoveringRuns(now: string): string[] {
    const rows = this.sqlite.prepare(`
      SELECT id FROM runs WHERE status = 'recovering' AND recovery_deadline_at IS NOT NULL AND recovery_deadline_at < ?
    `).all(now) as Row[];
    for (const row of rows) this.failRun(text(row, "id"), "无法确认远端任务状态，恢复等待已超时", now);
    return rows.map((row) => text(row, "id"));
  }

  private touchConversation(id: string, now: string): void {
    this.sqlite.prepare("UPDATE conversations SET updated_at = ? WHERE id = ?").run(now, id);
  }

  insertUserMessage(input: {
    id: string;
    conversationId: string;
    runId: string | null;
    content: string;
    attachmentIds?: string[];
    createdAt: string;
  }): void {
    this.sqlite.prepare(`
      INSERT OR IGNORE INTO messages (
        id, conversation_id, run_id, role, content, revision, complete,
        attachment_ids_json, created_at, updated_at
      ) VALUES (?, ?, ?, 'user', ?, 1, 1, ?, ?, ?)
    `).run(
      input.id,
      input.conversationId,
      input.runId,
      input.content,
      JSON.stringify(input.attachmentIds ?? []),
      input.createdAt,
      input.createdAt,
    );
    this.touchConversation(input.conversationId, input.createdAt);
  }

  upsertMessageSnapshot(payload: MessageSnapshotPayload): boolean {
    const result = this.sqlite.prepare(`
      INSERT INTO messages (
        id, conversation_id, run_id, role, content, revision, complete,
        attachment_ids_json, output_stats_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        content = excluded.content,
        revision = excluded.revision,
        complete = excluded.complete,
        output_stats_json = excluded.output_stats_json,
        updated_at = excluded.updated_at
      WHERE excluded.revision > messages.revision
    `).run(
      payload.messageId,
      payload.conversationId,
      payload.runId,
      payload.role,
      payload.content,
      payload.revision,
      payload.complete ? 1 : 0,
      payload.outputStats ? JSON.stringify(payload.outputStats) : null,
      payload.occurredAt,
      payload.occurredAt,
    );
    if (result.changes > 0) this.touchConversation(payload.conversationId, payload.occurredAt);
    return result.changes > 0;
  }

  private messageFromRow(row: Row): MessageRecord {
    const outputStats = messageOutputStats(row.output_stats_json);
    return {
      id: text(row, "id"),
      conversationId: text(row, "conversation_id"),
      runId: nullableText(row, "run_id"),
      role: text(row, "role") as MessageRecord["role"],
      content: text(row, "content"),
      revision: Number(row.revision),
      complete: Number(row.complete) === 1,
      ...(outputStats ? { outputStats } : {}),
      attachmentIds: parseJson(row.attachment_ids_json ?? "[]") as string[],
      createdAt: text(row, "created_at"),
      updatedAt: text(row, "updated_at"),
    };
  }

  listMessages(conversationId: string): MessageRecord[] {
    const rows = this.sqlite.prepare(
      "SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at, CASE role WHEN 'user' THEN 0 ELSE 1 END, id",
    ).all(conversationId) as Row[];
    return rows.map((row) => this.messageFromRow(row));
  }

  listMessagePage(conversationId: string, limit: number, before?: MessageListCursor): MessagePage {
    const normalizedLimit = Math.max(1, Math.min(100, Math.trunc(limit)));
    const rows = (before
      ? this.sqlite.prepare(`
          SELECT * FROM messages
          WHERE conversation_id = ? AND (
            created_at < ?
            OR (created_at = ? AND ${messageRoleOrder} < ?)
            OR (created_at = ? AND ${messageRoleOrder} = ? AND id < ?)
          )
          ORDER BY created_at DESC, ${messageRoleOrder} DESC, id DESC
          LIMIT ?
        `).all(
          conversationId,
          before.createdAt,
          before.createdAt,
          before.roleOrder,
          before.createdAt,
          before.roleOrder,
          before.id,
          normalizedLimit + 1,
        )
      : this.sqlite.prepare(`
          SELECT * FROM messages
          WHERE conversation_id = ?
          ORDER BY created_at DESC, ${messageRoleOrder} DESC, id DESC
          LIMIT ?
        `).all(conversationId, normalizedLimit + 1)) as Row[];
    const pageRows = rows.slice(0, normalizedLimit);
    const earliest = pageRows.at(-1);
    const nextCursor = rows.length > normalizedLimit && earliest
      ? {
          createdAt: text(earliest, "created_at"),
          roleOrder: (text(earliest, "role") === "user" ? 0 : 1) as 0 | 1,
          id: text(earliest, "id"),
        }
      : null;
    return {
      data: pageRows.reverse().map((row) => this.messageFromRow(row)),
      nextCursor,
    };
  }

  listUserDialoguePage(conversationId: string, direction: "previous" | "next" | "top", anchorId?: string):
    { messageId: string | null; page: MessagePage } | null {
    if (direction === "top") {
      const rows = this.sqlite.prepare(`
        SELECT * FROM messages WHERE conversation_id = ?
        ORDER BY created_at, ${messageRoleOrder}, id
        LIMIT 60
      `).all(conversationId) as Row[];
      return { messageId: null, page: { data: rows.map((row) => this.messageFromRow(row)), nextCursor: null } };
    }

    const comparison = direction === "previous" ? "<" : ">";
    const order = direction === "previous" ? "DESC" : "ASC";
    const target = this.sqlite.prepare(`
      SELECT * FROM messages
      WHERE conversation_id = ? AND role = 'user'
        AND (trim(content, char(9, 10, 13, 32)) <> '' OR json_array_length(attachment_ids_json) > 0)
        AND (created_at, 0, id) ${comparison} (
          SELECT created_at, ${messageRoleOrder}, id FROM messages WHERE conversation_id = ? AND id = ?
        )
      ORDER BY created_at ${order}, id ${order}
      LIMIT 1
    `).get(conversationId, conversationId, anchorId ?? "") as Row | undefined;
    if (!target) return null;

    return { messageId: text(target, "id"), page: this.messageWindow(conversationId, target) };
  }

  listMessagePageAround(conversationId: string, messageId: string): MessagePage | null {
    const target = this.sqlite.prepare("SELECT * FROM messages WHERE conversation_id = ? AND id = ?")
      .get(conversationId, messageId) as Row | undefined;
    return target ? this.messageWindow(conversationId, target) : null;
  }

  private messageWindow(conversationId: string, target: Row): MessagePage {
    const message = this.messageFromRow(target);
    const roleOrder = message.role === "user" ? 0 : 1;
    const earlier = this.listMessagePage(conversationId, 12, { createdAt: message.createdAt, roleOrder, id: message.id });
    const later = this.sqlite.prepare(`
      SELECT * FROM messages
      WHERE conversation_id = ? AND (created_at, ${messageRoleOrder}, id) > (?, ?, ?)
      ORDER BY created_at, ${messageRoleOrder}, id
      LIMIT ?
    `).all(conversationId, message.createdAt, roleOrder, message.id, 59 - earlier.data.length) as Row[];
    return {
      data: [...earlier.data, message, ...later.map((row) => this.messageFromRow(row))],
      nextCursor: earlier.nextCursor,
    };
  }

  insertApproval(nodeId: string, approval: InteractionRequestedPayload): void {
    this.sqlite.prepare(`
      INSERT INTO approvals (
        id, node_id, conversation_id, run_id, method, request_id, summary, risk, details_json,
        response_json, status, requested_at, resolved_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'pending', ?, NULL)
      ON CONFLICT(id) DO NOTHING
    `).run(
      approval.approvalId,
      nodeId,
      approval.conversationId,
      approval.runId ?? null,
      approval.method,
      approval.requestId,
      approval.summary,
      approval.risk ?? null,
      JSON.stringify(approval.details),
      approval.requestedAt,
    );
    if (approval.runId) {
      this.sqlite.prepare(
        "UPDATE runs SET status = 'waiting_approval', progress_phase = 'waiting_user', progress_label = '等待你的操作', progress_updated_at = ? WHERE id = ? AND status = 'running'",
      ).run(approval.requestedAt, approval.runId);
    }
  }

  private approvalFromRow(row: Row): ApprovalRecord {
    return {
      id: text(row, "id"),
      nodeId: text(row, "node_id"),
      conversationId: text(row, "conversation_id"),
      runId: nullableText(row, "run_id"),
      method: text(row, "method"),
      requestId: text(row, "request_id"),
      summary: text(row, "summary"),
      risk: nullableText(row, "risk"),
      details: parseJson(row.details_json),
      response: row.response_json === null ? null : parseJson(row.response_json),
      status: text(row, "status") as ApprovalRecord["status"],
      requestedAt: text(row, "requested_at"),
      resolvedAt: nullableText(row, "resolved_at"),
    };
  }

  getApproval(id: string): ApprovalRecord | null {
    const row = this.sqlite.prepare("SELECT * FROM approvals WHERE id = ?").get(id) as Row | undefined;
    return row ? this.approvalFromRow(row) : null;
  }

  listApprovals(status?: string, conversationId?: string): ApprovalRecord[] {
    const clauses: string[] = [];
    const values: string[] = [];
    if (status) {
      clauses.push("status = ?");
      values.push(status);
    }
    if (conversationId) {
      clauses.push("conversation_id = ?");
      values.push(conversationId);
    } else {
      clauses.push("node_id IN (SELECT id FROM nodes WHERE runtime_removed_at IS NULL)");
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.sqlite.prepare(`SELECT * FROM approvals ${where} ORDER BY requested_at DESC`).all(...values) as Row[];
    return rows.map((row) => this.approvalFromRow(row));
  }

  resolveApproval(id: string, response: unknown, now: string): void {
    this.sqlite.prepare(`
      UPDATE approvals SET response_json = ?, status = 'resolved', resolved_at = ? WHERE id = ? AND status = 'pending'
    `).run(JSON.stringify(response), now, id);
    const approval = this.getApproval(id);
    if (approval?.runId) {
      this.sqlite.prepare(
        "UPDATE runs SET status = 'running', progress_phase = 'working', progress_label = '正在继续任务', progress_updated_at = ? WHERE id = ? AND status = 'waiting_approval'",
      ).run(now, approval.runId);
      this.sqlite.prepare(
        "DELETE FROM notifications WHERE run_id = ? AND kind = 'waiting_user' AND manual_unread_at IS NULL",
      ).run(approval.runId);
      this.sqlite.prepare(
        "UPDATE notifications SET kind = 'manual', title = '待回看' WHERE run_id = ? AND kind = 'waiting_user' AND manual_unread_at IS NOT NULL",
      ).run(approval.runId);
    }
  }

  createCommand(id: string, nodeId: string, command: ControlCommand, now: string): CommandRecord {
    const result = this.sqlite.prepare(`
      INSERT OR IGNORE INTO commands (id, node_id, kind, payload_json, status, error, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'queued', NULL, ?, ?)
    `).run(id, nodeId, command.type, JSON.stringify(command), now, now);
    if (result.changes === 0) {
      const existing = this.getCommand(id);
      if (!existing) throw new Error(`Unable to read existing command: ${id}`);
      return existing;
    }
    return { id, nodeId, kind: command.type, command, status: "queued", error: null, createdAt: now, updatedAt: now };
  }

  getCommand(id: string): CommandRecord | null {
    const row = this.sqlite.prepare("SELECT * FROM commands WHERE id = ?").get(id) as Row | undefined;
    if (!row) return null;
    return {
      id: text(row, "id"),
      nodeId: text(row, "node_id"),
      kind: text(row, "kind"),
      command: parseJson(row.payload_json) as ControlCommand,
      status: text(row, "status") as CommandRecord["status"],
      error: nullableText(row, "error"),
      createdAt: text(row, "created_at"),
      updatedAt: text(row, "updated_at"),
    };
  }

  updateCommand(id: string, status: CommandRecord["status"], error: string | null, now: string): void {
    this.sqlite.prepare(
      "UPDATE commands SET status = ?, error = ?, updated_at = ? WHERE id = ?",
    ).run(status, error, now, id);
  }

  listPendingCommands(nodeId: string, includeAccepted = false): CommandRecord[] {
    const rows = this.sqlite.prepare(includeAccepted ? `
      SELECT * FROM commands WHERE node_id = ? AND status IN ('queued', 'accepted') ORDER BY created_at
    ` : `
      SELECT * FROM commands WHERE node_id = ? AND status = 'queued' ORDER BY created_at
    `).all(nodeId) as Row[];
    return rows.map((row) => ({
      id: text(row, "id"),
      nodeId: text(row, "node_id"),
      kind: text(row, "kind"),
      command: parseJson(row.payload_json) as ControlCommand,
      status: text(row, "status") as CommandRecord["status"],
      error: nullableText(row, "error"),
      createdAt: text(row, "created_at"),
      updatedAt: text(row, "updated_at"),
    }));
  }

  deliveryExists(nodeId: string, bootId: string, sequence: number): boolean {
    return Boolean(this.sqlite.prepare(
      "SELECT 1 FROM deliveries WHERE node_id = ? AND boot_id = ? AND sequence = ?",
    ).get(nodeId, bootId, sequence));
  }

  recordDelivery(nodeId: string, bootId: string, sequence: number, now: string): void {
    this.sqlite.prepare(
      "INSERT OR IGNORE INTO deliveries (node_id, boot_id, sequence, received_at) VALUES (?, ?, ?, ?)",
    ).run(nodeId, bootId, sequence, now);
  }

  applyAgentError(error: AgentErrorPayload, now: string): void {
    if (error.runId) this.failRun(error.runId, error.message, now, error.errorCode ?? null);
    if (error.compactionId && error.conversationId) {
      this.failConversationCompaction(
        error.conversationId,
        error.compactionId,
        error.message,
        now,
        error.errorCode ?? null,
      );
    }
    if (error.conversationId && this.getConversation(error.conversationId)?.status === "creating") {
      this.failConversation(error.conversationId, error.message, now);
    }
  }

  createNotification(input: Omit<NotificationRecord, "id" | "readAt" | "attentionAt" | "manualUnreadAt"> & { id?: string }): NotificationRecord {
    const id = input.id ?? `conversation:${input.conversationId}`;
    this.sqlite.prepare(`
      INSERT INTO notifications (id, node_id, conversation_id, run_id, kind, title, read_at, created_at, attention_at)
      VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)
      ON CONFLICT(conversation_id) DO UPDATE SET
        run_id = excluded.run_id, kind = excluded.kind, title = excluded.title,
        read_at = NULL, created_at = excluded.created_at,
        attention_at = MAX(notifications.attention_at, excluded.attention_at)
      WHERE excluded.created_at >= notifications.created_at
    `).run(id, input.nodeId, input.conversationId, input.runId, input.kind, input.title, input.createdAt, input.createdAt);
    return this.notificationFromRow(this.sqlite.prepare("SELECT * FROM notifications WHERE conversation_id = ?").get(input.conversationId) as Row);
  }

  private notificationFromRow(row: Row): NotificationRecord {
    return {
      id: text(row, "id"), nodeId: text(row, "node_id"), conversationId: text(row, "conversation_id"),
      runId: nullableText(row, "run_id"), kind: text(row, "kind") as NotificationRecord["kind"],
      title: text(row, "title"), readAt: nullableText(row, "read_at"), createdAt: text(row, "created_at"),
      attentionAt: text(row, "attention_at"), manualUnreadAt: nullableText(row, "manual_unread_at"),
    };
  }

  listNotifications(unreadOnly = false): NotificationRecord[] {
    const rows = this.sqlite.prepare(`
      SELECT * FROM notifications ${unreadOnly ? "WHERE read_at IS NULL" : ""} ORDER BY attention_at DESC
    `).all() as Row[];
    return rows.map((row) => this.notificationFromRow(row));
  }

  unreadConversationCounts(): { unreadCount: number; nodeUnreadCounts: Record<string, number> } {
    const rows = this.sqlite.prepare(
      `SELECT x.node_id, COUNT(*) AS count FROM notifications x JOIN nodes n ON n.id = x.node_id
      WHERE x.read_at IS NULL AND n.runtime_removed_at IS NULL GROUP BY x.node_id`,
    ).all() as Row[];
    return {
      unreadCount: rows.reduce((total, row) => total + Number(row.count), 0),
      nodeUnreadCounts: Object.fromEntries(rows.map((row) => [text(row, "node_id"), Number(row.count)])),
    };
  }

  conversationAttentionState(conversationId: string | null) {
    const row = conversationId
      ? this.sqlite.prepare("SELECT read_at, attention_at, manual_unread_at FROM notifications WHERE conversation_id = ?").get(conversationId) as Row | undefined
      : undefined;
    const unread = Boolean(row && row.read_at === null);
    return {
      conversationId,
      unread,
      unreadAt: unread && row ? text(row, "attention_at") : null,
      manualUnreadAt: unread && row ? nullableText(row, "manual_unread_at") : null,
      ...this.unreadConversationCounts(),
      revision: this.currentUiRevision(),
    };
  }

  markConversationNotificationsRead(conversationId: string, now: string): number {
    return Number(this.sqlite.prepare(
      "UPDATE notifications SET read_at = ?, manual_unread_at = NULL WHERE conversation_id = ? AND read_at IS NULL",
    ).run(now, conversationId).changes);
  }

  markConversationUnread(conversationId: string, now: string): boolean | null {
    const conversation = this.getConversation(conversationId);
    if (!conversation) return null;
    if (conversation.unread) return false;
    this.sqlite.prepare(`
      INSERT INTO notifications (id, node_id, conversation_id, run_id, kind, title, read_at, created_at, attention_at, manual_unread_at)
      VALUES (?, ?, ?, NULL, 'manual', '待回看', NULL, ?, ?, ?)
      ON CONFLICT(conversation_id) DO UPDATE SET read_at = NULL, attention_at = excluded.attention_at,
        manual_unread_at = excluded.manual_unread_at
    `).run(`conversation:${conversationId}`, conversation.nodeId, conversationId, conversation.updatedAt, now, now);
    return true;
  }

  markNotificationRead(id: string, now: string): boolean {
    return this.sqlite.prepare(
      "UPDATE notifications SET read_at = ?, manual_unread_at = NULL WHERE id = ? AND read_at IS NULL",
    ).run(now, id).changes > 0;
  }

  notificationConversationId(id: string): string | null {
    const row = this.sqlite.prepare("SELECT conversation_id FROM notifications WHERE id = ?").get(id) as Row | undefined;
    return row ? text(row, "conversation_id") : null;
  }

  markAllNotificationsRead(now: string): number {
    return Number(this.sqlite.prepare(
      `UPDATE notifications SET read_at = ?, manual_unread_at = NULL WHERE read_at IS NULL
      AND node_id IN (SELECT id FROM nodes WHERE runtime_removed_at IS NULL)`,
    ).run(now).changes);
  }

  listTaskCenter(limit = 200, readCutoff = new Date(Date.now() - 30 * 86_400_000).toISOString()): TaskCenterRecord[] {
    const rows = this.sqlite.prepare(`
      SELECT c.id AS conversation_id, c.title AS conversation_title,
        n.id AS node_id, ${nodeNameSql("n")} AS node_name,
        x.id AS notification_id, x.manual_unread_at,
        CASE WHEN x.id IS NOT NULL AND x.read_at IS NULL THEN 1 ELSE 0 END AS unread,
        CASE WHEN p.id IS NULL THEN r.id END AS run_id, p.id AS compaction_id,
        COALESCE(${taskCenterStatusSql}, c.status) AS status,
        CASE WHEN p.id IS NOT NULL THEN p.error WHEN r.status = 'waiting_approval' THEN (
          SELECT a.summary FROM approvals a WHERE a.conversation_id = c.id AND a.status = 'pending'
          ORDER BY a.requested_at DESC LIMIT 1
        ) ELSE COALESCE(r.error, r.progress_label, c.error) END AS progress_label,
        COALESCE(p.finished_at, p.started_at, p.requested_at, r.finished_at, r.started_at, r.created_at, c.updated_at) AS occurred_at,
        CASE WHEN x.id IS NOT NULL AND x.read_at IS NULL THEN x.attention_at
          ELSE COALESCE(p.finished_at, p.started_at, p.requested_at,
            r.progress_updated_at, r.finished_at, r.started_at, r.created_at, c.updated_at) END AS attention_at,
        CASE WHEN p.id IS NULL THEN (SELECT m.content FROM messages m WHERE m.conversation_id = c.id AND m.role = 'assistant'
          AND (r.id IS NULL OR m.run_id = r.id)
          ORDER BY m.updated_at DESC, m.id DESC LIMIT 1) END AS latest_reply
      ${taskCenterEntriesSql}
      ORDER BY CASE WHEN p.status IN (${taskCenterBusyStatusSql}) THEN 1 ELSE 0 END DESC,
        unread DESC, attention_at DESC, c.id DESC
      LIMIT ?
    `).all(readCutoff, Math.max(1, Math.min(500, Math.trunc(limit)))) as Row[];
    return rows.map((row) => ({
      id: `conversation:${text(row, "conversation_id")}`, notificationId: nullableText(row, "notification_id"),
      nodeId: text(row, "node_id"), nodeName: text(row, "node_name"),
      conversationId: text(row, "conversation_id"), conversationTitle: text(row, "conversation_title"),
      runId: nullableText(row, "run_id"), compactionId: nullableText(row, "compaction_id"),
      status: text(row, "status") as TaskCenterRecord["status"],
      progressLabel: nullableText(row, "progress_label"), replyPreview: notificationPreview(nullableText(row, "latest_reply")),
      unread: Number(row.unread) === 1, manualUnread: row.manual_unread_at !== null,
      manualUnreadAt: nullableText(row, "manual_unread_at"),
      occurredAt: text(row, "occurred_at"), attentionAt: text(row, "attention_at"),
    }));
  }

  /**
   * Hides task center entries without touching their conversations, and marks them
   * read. Entries still running or waiting for the user stay. `null` clears every entry.
   */
  clearTaskCenter(
    conversationIds: string[] | null,
    now: string,
    readCutoff = new Date(Date.now() - 30 * 86_400_000).toISOString(),
  ): { cleared: string[]; read: number } {
    return this.transaction(() => {
      // Only entries the task center lists right now, so the count matches what disappears.
      const rows = this.sqlite.prepare(`
        SELECT c.id
        ${taskCenterEntriesSql}
          AND COALESCE(${taskCenterStatusSql}, '') NOT IN (${taskCenterBusyStatusSql})
          AND (? IS NULL OR c.id IN (SELECT value FROM json_each(?)))
      `).all(readCutoff, conversationIds ? 1 : null, JSON.stringify(conversationIds ?? [])) as Row[];
      const cleared = rows.map((row) => text(row, "id"));
      const clear = this.sqlite.prepare("UPDATE conversations SET task_center_cleared_at = ? WHERE id = ?");
      const markRead = this.sqlite.prepare("UPDATE notifications SET read_at = ?, manual_unread_at = NULL WHERE conversation_id = ? AND read_at IS NULL");
      let read = 0;
      for (const id of cleared) {
        clear.run(now, id);
        read += Number(markRead.run(now, id).changes);
      }
      return { cleared, read };
    });
  }

  getGlobalSettings(): GlobalSettingsRecord {
    const rows = this.sqlite.prepare(
      "SELECT key, value_json FROM settings WHERE scope = 'global' AND scope_id = 'default'",
    ).all() as Row[];
    const values = new Map(rows.map((row) => [text(row, "key"), parseJson(row.value_json)]));
    return Object.fromEntries(globalSettingKeys.map((key) => {
      const value = values.get(key);
      return [key, values.has(key) ? typeof value === "string" ? value : null : initialGlobalSettings[key]];
    })) as unknown as GlobalSettingsRecord;
  }

  updateGlobalSettings(settings: GlobalSettingsRecord, now: string): GlobalSettingsRecord {
    const statement = this.sqlite.prepare(`
      INSERT INTO settings (scope, scope_id, key, value_json, updated_at)
      VALUES ('global', 'default', ?, ?, ?)
      ON CONFLICT(scope, scope_id, key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
    `);
    this.sqlite.exec("BEGIN");
    try {
      for (const key of globalSettingKeys) statement.run(key, JSON.stringify(settings[key]), now);
      this.sqlite.exec("COMMIT");
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
    return this.getGlobalSettings();
  }

  createAttachment(record: AttachmentRecord): AttachmentRecord {
    this.sqlite.prepare(`
      INSERT INTO attachments (
        id, conversation_id, message_client_id, name, media_type, size, received_size,
        sha256, status, storage_key, download_token, expires_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      record.id, record.conversationId, record.messageClientId, record.name, record.mediaType,
      record.size, record.receivedSize, record.sha256, record.status, record.storageKey,
      record.downloadToken, record.expiresAt, record.createdAt,
    );
    return record;
  }

  totalAttachmentBytes(): number {
    const row = this.sqlite.prepare("SELECT COALESCE(SUM(size), 0) AS total FROM attachments").get() as Row;
    return Number(row.total);
  }

  private attachmentFromRow(row: Row): AttachmentRecord {
    return {
      id: text(row, "id"),
      conversationId: nullableText(row, "conversation_id"),
      messageClientId: text(row, "message_client_id"),
      name: text(row, "name"),
      mediaType: text(row, "media_type"),
      size: Number(row.size),
      receivedSize: Number(row.received_size),
      sha256: nullableText(row, "sha256"),
      status: text(row, "status") as AttachmentRecord["status"],
      storageKey: text(row, "storage_key"),
      downloadToken: text(row, "download_token"),
      expiresAt: text(row, "expires_at"),
      createdAt: text(row, "created_at"),
    };
  }

  getAttachment(id: string): AttachmentRecord | null {
    const row = this.sqlite.prepare("SELECT * FROM attachments WHERE id = ?").get(id) as Row | undefined;
    return row ? this.attachmentFromRow(row) : null;
  }

  listAttachments(ids: string[]): AttachmentRecord[] {
    return ids.map((id) => this.getAttachment(id)).filter((value): value is AttachmentRecord => Boolean(value));
  }

  listConversationAttachments(conversationId: string): AttachmentRecord[] {
    return (this.sqlite.prepare(
      "SELECT * FROM attachments WHERE conversation_id = ? ORDER BY created_at",
    ).all(conversationId) as Row[]).map((row) => this.attachmentFromRow(row));
  }

  updateAttachmentOffset(id: string, expectedOffset: number, chunkLength: number): AttachmentRecord | null {
    const result = this.sqlite.prepare(`
      UPDATE attachments SET received_size = received_size + ?
      WHERE id = ? AND status = 'uploading' AND received_size = ? AND received_size + ? <= size
    `).run(chunkLength, id, expectedOffset, chunkLength);
    return result.changes > 0 ? this.getAttachment(id) : null;
  }

  finalizeAttachment(id: string, sha256: string, storageKey: string): AttachmentRecord | null {
    const result = this.sqlite.prepare(`
      UPDATE attachments SET sha256 = ?, storage_key = ?, status = 'ready'
      WHERE id = ? AND status = 'uploading' AND received_size = size
    `).run(sha256, storageKey, id);
    return result.changes > 0 ? this.getAttachment(id) : null;
  }

  bindAttachments(ids: string[], conversationId: string): void {
    const statement = this.sqlite.prepare(
      "UPDATE attachments SET conversation_id = ?, status = 'consumed' WHERE id = ? AND status = 'ready'",
    );
    for (const id of ids) statement.run(conversationId, id);
  }

  listExpiredAttachments(now: string): AttachmentRecord[] {
    return (this.sqlite.prepare("SELECT * FROM attachments WHERE expires_at < ?").all(now) as Row[])
      .map((row) => this.attachmentFromRow(row));
  }

  deleteAttachment(id: string): void {
    this.sqlite.prepare("DELETE FROM attachments WHERE id = ?").run(id);
  }

  setAdminTokenHash(tokenHash: string, updatedAt: string): void {
    this.sqlite.prepare(`
      INSERT INTO admin_credentials (id, token_hash, updated_at)
      VALUES ('primary', ?, ?)
      ON CONFLICT(id) DO UPDATE SET token_hash = excluded.token_hash, updated_at = excluded.updated_at
    `).run(tokenHash, updatedAt);
  }

  getAdminTokenHash(): string | null {
    const row = this.sqlite.prepare("SELECT token_hash FROM admin_credentials WHERE id = 'primary'").get() as Row | undefined;
    return row ? text(row, "token_hash") : null;
  }

  createAdminSession(record: AdminSessionRecord): void {
    this.sqlite.prepare(`
      INSERT INTO admin_sessions (id, token_hash, created_at, last_seen_at, expires_at, revoked_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(record.id, record.tokenHash, record.createdAt, record.lastSeenAt, record.expiresAt, record.revokedAt);
  }

  getAdminSession(id: string): AdminSessionRecord | null {
    const row = this.sqlite.prepare("SELECT * FROM admin_sessions WHERE id = ?").get(id) as Row | undefined;
    return row ? {
      id: text(row, "id"),
      tokenHash: text(row, "token_hash"),
      createdAt: text(row, "created_at"),
      lastSeenAt: text(row, "last_seen_at"),
      expiresAt: text(row, "expires_at"),
      revokedAt: nullableText(row, "revoked_at"),
    } : null;
  }

  touchAdminSession(id: string, lastSeenAt: string): void {
    this.sqlite.prepare("UPDATE admin_sessions SET last_seen_at = ? WHERE id = ? AND revoked_at IS NULL").run(lastSeenAt, id);
  }

  revokeAdminSession(id: string, revokedAt: string): void {
    this.sqlite.prepare("UPDATE admin_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL").run(revokedAt, id);
  }

  revokeAllAdminSessions(revokedAt: string): number {
    return Number(this.sqlite.prepare("UPDATE admin_sessions SET revoked_at = ? WHERE revoked_at IS NULL").run(revokedAt).changes);
  }

  cleanupAdminSessions(cutoff: string): number {
    return Number(this.sqlite.prepare("DELETE FROM admin_sessions WHERE expires_at < ? OR (revoked_at IS NOT NULL AND revoked_at < ?)").run(cutoff, cutoff).changes);
  }

  createEnrollmentToken(record: EnrollmentTokenRecord): void {
    this.sqlite.prepare(`
      INSERT INTO enrollment_tokens (id, token_hash, token_ciphertext, created_at, expires_at, used_at, revoked_at, node_id, credential_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(record.id, record.tokenHash, record.tokenCiphertext, record.createdAt, record.expiresAt, record.usedAt, record.revokedAt, record.nodeId, record.credentialId);
  }

  private enrollmentTokenFromRow(row: Row): EnrollmentTokenRecord {
    return {
      id: text(row, "id"),
      tokenHash: text(row, "token_hash"),
      tokenCiphertext: nullableText(row, "token_ciphertext"),
      createdAt: text(row, "created_at"),
      expiresAt: text(row, "expires_at"),
      usedAt: nullableText(row, "used_at"),
      revokedAt: nullableText(row, "revoked_at"),
      nodeId: nullableText(row, "node_id"),
      credentialId: nullableText(row, "credential_id"),
    };
  }

  getEnrollmentToken(id: string): EnrollmentTokenRecord | null {
    const row = this.sqlite.prepare("SELECT * FROM enrollment_tokens WHERE id = ?").get(id) as Row | undefined;
    return row ? this.enrollmentTokenFromRow(row) : null;
  }

  listEnrollmentTokens(limit = 30): EnrollmentTokenRecord[] {
    return (this.sqlite.prepare("SELECT * FROM enrollment_tokens ORDER BY created_at DESC LIMIT ?").all(Math.max(1, Math.min(100, limit))) as Row[])
      .map((row) => this.enrollmentTokenFromRow(row));
  }

  revokeEnrollmentToken(id: string, revokedAt: string): boolean {
    return this.sqlite.prepare(`
      UPDATE enrollment_tokens SET revoked_at = ?
      WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?
    `).run(revokedAt, id, revokedAt).changes > 0;
  }

  cleanupEnrollmentTokens(expiredAt: string): number {
    return Number(this.sqlite.prepare("DELETE FROM enrollment_tokens WHERE expires_at <= ?").run(expiredAt).changes);
  }

  consumeEnrollmentToken(input: {
    id: string;
    nodeId: string;
    credentialId: string;
    credentialHash: string;
    usedAt: string;
  }): boolean {
    return this.transaction(() => {
      const token = this.getEnrollmentToken(input.id);
      if (!token || token.revokedAt || token.expiresAt <= input.usedAt) return false;
      const credentialWithSameId = this.getNodeCredential(input.credentialId);
      if (credentialWithSameId
        && (credentialWithSameId.nodeId !== input.nodeId || credentialWithSameId.tokenHash !== input.credentialHash)) return false;
      if (token.usedAt) {
        const existing = credentialWithSameId;
        return token.nodeId === input.nodeId
          && token.credentialId === input.credentialId
          && existing?.nodeId === input.nodeId
          && existing.tokenHash === input.credentialHash
          && !existing.revokedAt;
      }
      const claimed = this.sqlite.prepare(`
        UPDATE enrollment_tokens
        SET used_at = ?, node_id = ?, credential_id = ?
        WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?
      `).run(input.usedAt, input.nodeId, input.credentialId, input.id, input.usedAt);
      if (claimed.changes === 0) return false;
      this.sqlite.prepare(`
        INSERT INTO node_credentials (id, node_id, token_hash, created_at, last_used_at, revoked_at)
        VALUES (?, ?, ?, ?, NULL, NULL)
        ON CONFLICT(id) DO UPDATE SET
          node_id = excluded.node_id,
          token_hash = excluded.token_hash,
          created_at = excluded.created_at,
          last_used_at = NULL,
          revoked_at = NULL
      `).run(input.credentialId, input.nodeId, input.credentialHash, input.usedAt);
      return true;
    });
  }

  getNodeCredential(id: string): NodeCredentialRecord | null {
    const row = this.sqlite.prepare("SELECT * FROM node_credentials WHERE id = ?").get(id) as Row | undefined;
    return row ? {
      id: text(row, "id"),
      nodeId: text(row, "node_id"),
      tokenHash: text(row, "token_hash"),
      createdAt: text(row, "created_at"),
      lastUsedAt: nullableText(row, "last_used_at"),
      revokedAt: nullableText(row, "revoked_at"),
    } : null;
  }

  touchNodeCredential(id: string, usedAt: string): void {
    this.sqlite.prepare("UPDATE node_credentials SET last_used_at = ? WHERE id = ? AND revoked_at IS NULL").run(usedAt, id);
  }

  nodeHasCredentials(nodeId: string): boolean {
    return Boolean(this.sqlite.prepare("SELECT 1 FROM node_credentials WHERE node_id = ? LIMIT 1").get(nodeId));
  }

  revokeNodeCredentials(nodeId: string, revokedAt: string): number {
    return Number(this.sqlite.prepare(`
      UPDATE node_credentials SET revoked_at = ?
      WHERE node_id = ? AND revoked_at IS NULL
    `).run(revokedAt, nodeId).changes);
  }

  getNodeQuota(nodeId: string): NodeQuotaRecord | null {
    const row = this.sqlite.prepare("SELECT * FROM node_quotas WHERE node_id = ?").get(nodeId) as Row | undefined;
    if (!row) return null;
    let report: RuntimeQuotaReport | null = null;
    try {
      report = row.report_json === null ? null : parseJson(row.report_json) as RuntimeQuotaReport;
    } catch {
      report = null;
    }
    return {
      nodeId,
      report,
      succeededAt: nullableText(row, "succeeded_at"),
      attemptedAt: text(row, "attempted_at"),
      error: nullableText(row, "error"),
    };
  }

  recordNodeQuotaSuccess(nodeId: string, report: RuntimeQuotaReport, at: string): void {
    this.sqlite.prepare(`
      INSERT INTO node_quotas (node_id, report_json, succeeded_at, attempted_at, error) VALUES (?, ?, ?, ?, NULL)
      ON CONFLICT(node_id) DO UPDATE SET
        report_json = excluded.report_json, succeeded_at = excluded.succeeded_at, attempted_at = excluded.attempted_at, error = NULL
    `).run(nodeId, JSON.stringify(report), at, at);
  }

  recordNodeQuotaFailure(nodeId: string, error: string, at: string): void {
    this.sqlite.prepare(`
      INSERT INTO node_quotas (node_id, attempted_at, error) VALUES (?, ?, ?)
      ON CONFLICT(node_id) DO UPDATE SET attempted_at = excluded.attempted_at, error = excluded.error
    `).run(nodeId, at, error);
  }

  latestNodeQuotaReset(nodeId: string): NodeQuotaResetRecord | null {
    const row = this.sqlite.prepare("SELECT * FROM node_quota_resets WHERE node_id = ? ORDER BY requested_at DESC LIMIT 1").get(nodeId) as Row | undefined;
    return row ? nodeQuotaReset(row) : null;
  }

  /** The latest attempt on this credit that never got an outcome; retrying must reuse its key. */
  unresolvedNodeQuotaReset(nodeId: string, creditId: string): NodeQuotaResetRecord | null {
    const row = this.sqlite.prepare(`
      SELECT * FROM node_quota_resets WHERE node_id = ? AND credit_id = ? AND outcome IS NULL ORDER BY requested_at DESC LIMIT 1
    `).get(nodeId, creditId) as Row | undefined;
    return row ? nodeQuotaReset(row) : null;
  }

  startNodeQuotaReset(input: { id: string; nodeId: string; creditId: string; creditLabel?: string | null; requestedAt: string }): void {
    this.sqlite.prepare(`
      INSERT INTO node_quota_resets (id, node_id, credit_id, credit_label, requested_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        credit_label = COALESCE(excluded.credit_label, credit_label), requested_at = excluded.requested_at,
        finished_at = NULL, outcome = NULL, error = NULL
    `).run(input.id, input.nodeId, input.creditId, input.creditLabel ?? null, input.requestedAt);
  }

  finishNodeQuotaReset(id: string, result: { outcome: string } | { error: string }, at: string): void {
    this.sqlite.prepare("UPDATE node_quota_resets SET finished_at = ?, outcome = ?, error = ? WHERE id = ?")
      .run(at, "outcome" in result ? result.outcome : null, "error" in result ? result.error : null, id);
  }

  /** The machine a node-list entry belongs to, or null when the entry does not exist. */
  machineIdOf(nodeId: string): string | null {
    const row = this.sqlite.prepare("SELECT COALESCE(machine_id, id) AS machine_id FROM nodes WHERE id = ?").get(nodeId) as Row | undefined;
    return row ? text(row, "machine_id") : null;
  }

  machineNodeIds(machineId: string): string[] {
    return (this.sqlite.prepare("SELECT id FROM nodes WHERE COALESCE(machine_id, id) = ? ORDER BY id").all(machineId) as Row[])
      .map((row) => text(row, "id"));
  }

  /** Unfinished runs on the machine's connected entries, which a disconnect would orphan. */
  countActiveMachineRuns(machineId: string): number {
    const row = this.sqlite.prepare(`
      SELECT COUNT(*) AS count FROM runs r
      JOIN conversations c ON c.id = r.conversation_id
      JOIN nodes n ON n.id = c.node_id
      WHERE COALESCE(n.machine_id, n.id) = ? AND n.status = 'online'
        AND r.status IN ('queued', 'dispatching', 'running', 'waiting_approval', 'recovering')
    `).get(machineId) as Row;
    return Number(row.count);
  }

  isRuntimeRemoved(nodeId: string): boolean {
    return Boolean(this.sqlite.prepare("SELECT 1 FROM nodes WHERE id = ? AND runtime_removed_at IS NOT NULL").get(nodeId));
  }

  removeRuntime(nodeId: string, keepHistory: boolean, now: string):
    | { status: "removed"; expiredAttachments: Array<Pick<AttachmentRecord, "id" | "storageKey">> }
    | { status: "missing" | "busy" } {
    return this.transaction(() => {
      const node = this.sqlite.prepare("SELECT active_runs, status, runtime_removed_at FROM nodes WHERE id = ?").get(nodeId) as Row | undefined;
      if (!node) return { status: "missing" };
      if (node.runtime_removed_at !== null) return { status: "removed", expiredAttachments: [] };
      const online = node.status === "online";
      const busy = Number(node.active_runs) > 0 || this.sqlite.prepare(`
        SELECT 1 FROM conversations c WHERE c.node_id = ? AND (
          (? AND c.status = 'creating')
          OR json_extract(c.compaction_json, '$.status') IN ('queued', 'dispatching', 'running', 'recovering')
          OR EXISTS (SELECT 1 FROM runs r WHERE r.conversation_id = c.id AND (
            r.status IN ('dispatching', 'running', 'waiting_approval', 'recovering') OR (? AND r.status = 'queued')
          ))
        ) LIMIT 1
      `).get(nodeId, Number(online), Number(online));
      if (busy) return { status: "busy" };

      if (!online && keepHistory) {
        const reason = "运行时已移除，排队任务已取消";
        const queued = this.sqlite.prepare(`SELECT r.id FROM runs r JOIN conversations c ON c.id = r.conversation_id
          WHERE c.node_id = ? AND r.status = 'queued'`).all(nodeId) as Row[];
        for (const run of queued) this.failRun(text(run, "id"), reason, now);
        const creating = this.sqlite.prepare("SELECT id FROM conversations WHERE node_id = ? AND status = 'creating'").all(nodeId) as Row[];
        for (const conversation of creating) this.failConversation(text(conversation, "id"), reason, now);
        this.sqlite.prepare("UPDATE commands SET status = 'failed', error = ?, updated_at = ? WHERE node_id = ? AND status IN ('queued', 'accepted')")
          .run(reason, now, nodeId);
      }

      this.sqlite.prepare(`
        UPDATE nodes SET runtime_removed_at = ?, status = 'offline', active_runs = 0,
          connected_at = NULL, updated_at = ? WHERE id = ?
      `).run(now, now, nodeId);
      const expiredAttachments = keepHistory ? [] : this.deleteRuntimeHistory([nodeId], now);
      return { status: "removed", expiredAttachments };
    });
  }

  restoreRuntime(nodeId: string, now: string): void {
    this.sqlite.prepare("UPDATE nodes SET runtime_removed_at = NULL, updated_at = ? WHERE id = ? AND runtime_removed_at IS NOT NULL")
      .run(now, nodeId);
  }

  private deleteRuntimeHistory(nodeIds: string[], expireAttachmentsAt?: string): Array<Pick<AttachmentRecord, "id" | "storageKey">> {
    const entries = `(${nodeIds.map(() => "?").join(", ")})`;
    const nodeAttachments = `FROM attachments WHERE conversation_id IN (SELECT id FROM conversations WHERE node_id IN ${entries})`;
    const attachments = (this.sqlite.prepare(`SELECT id, storage_key ${nodeAttachments}`).all(...nodeIds) as Row[])
      .map((row) => ({ id: text(row, "id"), storageKey: text(row, "storage_key") }));
    if (expireAttachmentsAt) {
      // Retain cleanup records until their files are removed, so the expiry job can retry a failed unlink.
      this.sqlite.prepare(`UPDATE attachments SET expires_at = MIN(expires_at, ?), status = 'consumed'
        WHERE conversation_id IN (SELECT id FROM conversations WHERE node_id IN ${entries})`).run(expireAttachmentsAt, ...nodeIds);
    } else {
      this.sqlite.prepare(`DELETE ${nodeAttachments}`).run(...nodeIds);
    }
    for (const table of ["events", "approvals", "commands", "conversations"]) {
      this.sqlite.prepare(`DELETE FROM ${table} WHERE node_id IN ${entries}`).run(...nodeIds);
    }
    return attachments;
  }

  /**
   * Removes every runtime entry of a machine with their conversations and
   * history, plus the machine's credentials so none of its Agents can
   * reconnect. Runs, messages, approvals, notifications and workspaces cascade
   * from the rows deleted here. Returns the removed entry ids and the storage
   * keys of their conversation attachments for the caller to unlink.
   */
  deleteMachine(machineId: string): { nodeIds: string[]; attachmentStorageKeys: string[] } {
    this.sqlite.exec("BEGIN");
    try {
      const nodeIds = this.machineNodeIds(machineId);
      const entries = `(${nodeIds.map(() => "?").join(", ")})`;
      const attachmentStorageKeys = nodeIds.length > 0 ? this.deleteRuntimeHistory(nodeIds).map((attachment) => attachment.storageKey) : [];
      if (nodeIds.length > 0) {
        for (const table of ["deliveries", "node_quotas", "node_quota_resets"]) {
          this.sqlite.prepare(`DELETE FROM ${table} WHERE node_id IN ${entries}`).run(...nodeIds);
        }
        this.sqlite.prepare(`DELETE FROM nodes WHERE id IN ${entries}`).run(...nodeIds);
      }
      for (const table of ["node_credentials", "enrollment_tokens"]) {
        this.sqlite.prepare(`DELETE FROM ${table} WHERE node_id = ?`).run(machineId);
      }
      this.sqlite.exec("COMMIT");
      return { nodeIds, attachmentStorageKeys };
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
  }

  createUiEvent(type: string, resourceId: string | null, occurredAt: string, conversationId: string | null = null): UiEventRecord {
    const result = this.sqlite.prepare(
      "INSERT INTO ui_events (type, resource_id, conversation_id, occurred_at) VALUES (?, ?, ?, ?)",
    ).run(type, resourceId, conversationId, occurredAt);
    return { revision: Number(result.lastInsertRowid), type, resourceId, conversationId, occurredAt };
  }

  listUiEventsAfter(revision: number, limit = 1000): UiEventRecord[] {
    return (this.sqlite.prepare(
      "SELECT * FROM ui_events WHERE revision > ? ORDER BY revision LIMIT ?",
    ).all(revision, limit) as Row[]).map((row) => ({
      revision: Number(row.revision),
      type: text(row, "type"),
      resourceId: nullableText(row, "resource_id"),
      conversationId: nullableText(row, "conversation_id"),
      occurredAt: text(row, "occurred_at"),
    }));
  }

  currentUiRevision(): number {
    // AUTOINCREMENT survives event retention and process restarts; MAX(retained rows) does not.
    const row = this.sqlite.prepare("SELECT COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'ui_events'), 0) AS revision").get() as Row;
    return Number(row.revision);
  }

  cleanupNotifications(readCutoff: string, unreadCutoff: string, maximumStored = 2000): number {
    const expired = this.sqlite.prepare(`
      DELETE FROM notifications
      WHERE manual_unread_at IS NULL AND (
        (read_at IS NOT NULL AND MAX(read_at, attention_at) < ?)
        OR (read_at IS NULL AND attention_at < ?)
      )
    `).run(readCutoff, unreadCutoff);
    const overflow = this.sqlite.prepare(`
      DELETE FROM notifications
      WHERE read_at IS NOT NULL AND id IN (
        SELECT id FROM notifications
        ORDER BY attention_at DESC
        LIMIT -1 OFFSET ?
      )
    `).run(Math.max(1, Math.trunc(maximumStored)));
    return Number(expired.changes) + Number(overflow.changes);
  }

  cleanupUiEvents(cutoff: string): number {
    return Number(this.sqlite.prepare("DELETE FROM ui_events WHERE occurred_at < ?").run(cutoff).changes);
  }
}
