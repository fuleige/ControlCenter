import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { AgentRuntime, WorkspaceDescriptor } from "@controller-center/protocol";
import { runtimeNodeId } from "@controller-center/protocol/node-identity";
import { codexProxyOnlyFromArgv } from "./outbound-network.js";

export interface AgentConfig {
  controlUrl: string;
  token: string;
  /** This runtime's entry in the node list. */
  nodeId: string;
  /** Shared by every runtime started from this data directory; owns the credential. */
  machineId: string;
  nodeName: string;
  dataDirectory: string;
  /** Runtime-private state: the outbox, model cache and attachments must not be shared. */
  stateDirectory: string;
  runtime: AgentRuntime;
  codexBinary: string;
  claudeBinary: string;
  maxConcurrentRuns: number;
  attachmentCacheRetentionDays: number;
  networkAccess: boolean;
  yolo: boolean;
  codexProxyOnly: boolean;
  workspaces: WorkspaceDescriptor[];
}

export interface SavedAgentConnection {
  controlUrl: string;
  credential: string;
}

function integerEnv(name: string, fallback: number): number {
  const parsed = Number.parseInt(process.env[name] ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function normalizeControlUrl(value: string): string {
  const url = new URL(value);
  if (url.protocol === "http:") url.protocol = "ws:";
  if (url.protocol === "https:") url.protocol = "wss:";
  if (url.protocol !== "ws:" && url.protocol !== "wss:") {
    throw new Error("CONTROL_CENTER_URL must use http(s) or ws(s)");
  }
  if (url.pathname === "/" || url.pathname === "") url.pathname = "/agent/connect";
  return url.toString();
}

function slug(value: string): string {
  const normalized = value.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  return normalized || "workspace";
}

function parseWorkspaces(dataDirectory: string): WorkspaceDescriptor[] {
  const configured = process.env.AGENT_WORKSPACES;
  let candidates: Array<{ id?: string; name?: string; path?: string }> = [];
  if (configured) {
    const parsed: unknown = JSON.parse(configured);
    if (!Array.isArray(parsed)) throw new Error("AGENT_WORKSPACES must be a JSON array");
    candidates = parsed as Array<{ id?: string; name?: string; path?: string }>;
  }

  const seenIds = new Set<string>();
  const seenPaths = new Set<string>();
  const configuredWorkspaces = candidates.map((candidate, index) => {
    if (!candidate.path) throw new Error(`Workspace at index ${index} is missing path`);
    const absolutePath = realpathSync(path.resolve(candidate.path));
    const id = candidate.id?.trim() || slug(candidate.name || path.basename(absolutePath));
    if (seenIds.has(id)) throw new Error(`Duplicate workspace id: ${id}`);
    if (seenPaths.has(absolutePath)) throw new Error(`Duplicate workspace path: ${absolutePath}`);
    seenIds.add(id);
    seenPaths.add(absolutePath);
    return { id, name: candidate.name?.trim() || path.basename(absolutePath), path: absolutePath };
  });

  // npm workspace scripts change process.cwd() to the package directory. INIT_CWD
  // preserves the directory from which the operator actually started the Agent.
  const startupDirectory = process.env.INIT_CWD?.trim() || process.cwd();
  const currentPath = realpathSync(path.resolve(startupDirectory));
  const identityPath = path.join(dataDirectory, "workspace-identities.json");
  let identities: Record<string, string> = {};
  if (existsSync(identityPath)) {
    const parsed = JSON.parse(readFileSync(identityPath, "utf8")) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) identities = parsed as Record<string, string>;
  }
  const configuredDefault = configuredWorkspaces.find((workspace) => workspace.path === currentPath);
  if (configuredDefault) {
    const conflictingIdentity = Object.entries(identities)
      .find(([workspacePath, id]) => workspacePath !== currentPath && id === configuredDefault.id);
    if (conflictingIdentity) {
      throw new Error(`Workspace id ${configuredDefault.id} is already assigned to ${conflictingIdentity[0]}`);
    }
    if (identities[currentPath] !== configuredDefault.id) {
      identities[currentPath] = configuredDefault.id;
      writeFileSync(identityPath, `${JSON.stringify(identities, null, 2)}\n`, { mode: 0o600 });
    }
    return [
      { ...configuredDefault, source: "default", isDefault: true },
      ...configuredWorkspaces.filter((workspace) => workspace.id !== configuredDefault.id)
        .map((workspace) => ({ ...workspace, source: "config" as const, isDefault: false })),
    ];
  }

  let defaultId = typeof identities[currentPath] === "string" ? identities[currentPath] : "";
  const reservedIds = new Set([...seenIds, ...Object.values(identities)]);
  if (!defaultId) {
    const baseId = slug(path.basename(currentPath));
    defaultId = reservedIds.has(baseId) ? `${baseId}-${randomUUID().slice(0, 8)}` : baseId;
    identities[currentPath] = defaultId;
    writeFileSync(identityPath, `${JSON.stringify(identities, null, 2)}\n`, { mode: 0o600 });
  }
  if (seenIds.has(defaultId)) throw new Error(`Default workspace id conflicts with AGENT_WORKSPACES: ${defaultId}`);
  return [
    { id: defaultId, name: path.basename(currentPath) || currentPath, path: currentPath, source: "default", isDefault: true },
    ...configuredWorkspaces.map((workspace) => ({ ...workspace, source: "config" as const, isDefault: false })),
  ];
}

export function agentDataDirectory(): string {
  return path.resolve(process.env.AGENT_DATA_DIR ?? path.join(os.homedir(), ".controller-center-agent"));
}

export function loadOrCreateNodeId(dataDirectory: string): string {
  const identityPath = path.join(dataDirectory, "identity.json");
  if (process.env.AGENT_ID) return process.env.AGENT_ID;
  if (existsSync(identityPath)) {
    const parsed = JSON.parse(readFileSync(identityPath, "utf8")) as { nodeId?: string };
    if (parsed.nodeId) return parsed.nodeId;
  }
  const nodeId = randomUUID();
  writeFileSync(identityPath, `${JSON.stringify({ nodeId }, null, 2)}\n`, { mode: 0o600 });
  return nodeId;
}

export function loadSavedConnection(dataDirectory: string): SavedAgentConnection | null {
  const connectionPath = path.join(dataDirectory, "connection.json");
  if (!existsSync(connectionPath)) return null;
  const parsed = JSON.parse(readFileSync(connectionPath, "utf8")) as Partial<SavedAgentConnection>;
  if (typeof parsed.controlUrl !== "string" || typeof parsed.credential !== "string") {
    throw new Error(`Invalid Agent connection file: ${connectionPath}`);
  }
  return { controlUrl: parsed.controlUrl, credential: parsed.credential };
}

/**
 * The runtime is a required positional argument with no default: an Agent must
 * never silently drive a different CLI than the operator chose.
 */
export function runtimeFromArgs(argv: string[]): AgentRuntime {
  const positional = argv.filter((argument) => !argument.startsWith("-"));
  if (positional.length === 0) throw new Error("未选择节点运行时；请在启动参数中写明 codex 或 claude，例如 ./agent.sh start claude");
  if (positional.length > 1) throw new Error(`只能选择一个节点运行时，收到：${positional.join(" ")}`);
  const runtime = positional[0]!;
  if (runtime !== "codex" && runtime !== "claude") throw new Error(`无效的节点运行时 "${runtime}"，只能是 codex 或 claude`);
  return runtime;
}

export function loadConfig(argv: string[] = process.argv.slice(2)): AgentConfig {
  // Validate the runtime choice before creating any node state.
  const runtime = runtimeFromArgs(argv);
  const attachmentCacheRetentionDays = Number(process.env.AGENT_ATTACHMENT_CACHE_RETENTION_DAYS?.trim() || "30");
  if (!Number.isSafeInteger(attachmentCacheRetentionDays) || attachmentCacheRetentionDays < 1) {
    throw new Error("AGENT_ATTACHMENT_CACHE_RETENTION_DAYS 必须是正整数，单位为天");
  }
  const dataDirectory = agentDataDirectory();
  mkdirSync(dataDirectory, { recursive: true, mode: 0o700 });
  chmodSync(dataDirectory, 0o700);
  // Codex keeps the data directory root, so existing nodes need no migration.
  const stateDirectory = runtime === "codex" ? dataDirectory : path.join(dataDirectory, "runtimes", runtime);
  mkdirSync(stateDirectory, { recursive: true, mode: 0o700 });
  const machineId = loadOrCreateNodeId(dataDirectory);
  const savedConnection = loadSavedConnection(dataDirectory);
  // Once enrollment has produced a node-bound credential it must win over a
  // legacy AGENT_TOKEN left in an existing systemd environment file.
  const token = savedConnection?.credential ?? process.env.AGENT_TOKEN ?? "dev-agent-token";
  return {
    controlUrl: normalizeControlUrl(process.env.CONTROL_CENTER_URL ?? savedConnection?.controlUrl ?? "ws://127.0.0.1:8787/agent/connect"),
    token,
    nodeId: runtimeNodeId(machineId, runtime),
    machineId,
    nodeName: process.env.AGENT_NAME?.trim() || os.hostname(),
    dataDirectory,
    stateDirectory,
    runtime,
    codexBinary: process.env.CODEX_BIN ?? "codex",
    claudeBinary: process.env.CLAUDE_BIN ?? "claude",
    maxConcurrentRuns: integerEnv("MAX_CONCURRENT_RUNS", 5),
    attachmentCacheRetentionDays,
    networkAccess: process.env.AGENT_NETWORK_ACCESS === "true",
    yolo: argv.includes("--yolo"),
    codexProxyOnly: codexProxyOnlyFromArgv(argv),
    workspaces: parseWorkspaces(dataDirectory),
  };
}
