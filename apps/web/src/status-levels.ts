import { summarizeQuota, type QuotaMeter } from "./node-quota";
import type { NodeQuotaReport, NodeRecord } from "./types";

/** One severity scale for every status hint: warning is yellow, critical is red. */
export type StatusLevel = "normal" | "warning" | "critical";

/** Shares of the model window, the same for every runtime and model. */
export const CONTEXT_WARNING_PERCENT = 60;
export const CONTEXT_CRITICAL_PERCENT = 80;

export interface ContextLevel {
  level: StatusLevel;
  /** Share of the model window, as shown to people. */
  percent: number;
}

export function contextLevel(contextTokens: number, contextWindow: number): ContextLevel {
  const share = contextTokens / contextWindow * 100;
  return {
    level: share >= CONTEXT_CRITICAL_PERCENT ? "critical" : share >= CONTEXT_WARNING_PERCENT ? "warning" : "normal",
    percent: Math.max(0, Math.round(share)),
  };
}

export interface QuotaAlert {
  level: Exclude<StatusLevel, "normal">;
  meter: QuotaMeter;
  succeededAt: string;
}

/**
 * The worst quota window in the last stored result, for a hint in the node list.
 * Windows that have reset since are ignored, since their usage no longer applies.
 */
export function quotaAlert(snapshot: { report: NodeQuotaReport; succeededAt: string } | null | undefined, now = Date.now()): QuotaAlert | null {
  if (!snapshot) return null;
  let worst: QuotaMeter | null = null;
  for (const meter of summarizeQuota(snapshot.report).meters) {
    if (meter.severity === "normal") continue;
    if (meter.resetsAt && Date.parse(meter.resetsAt) <= now) continue;
    if (!worst || meter.percent > worst.percent) worst = meter;
  }
  return worst ? { level: worst.severity === "critical" ? "critical" : "warning", meter: worst, succeededAt: snapshot.succeededAt } : null;
}

/** Numeric x.y.z comparison; pre-release suffixes are ignored. */
export function compareVersions(left: string, right: string): number {
  const parts = (version: string) => version.replace(/^v/u, "").split(/[-+]/u)[0]!.split(".").map((part) => Number.parseInt(part, 10) || 0);
  const [a, b] = [parts(left), parts(right)];
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/**
 * The Agent version a node can upgrade to, or null. The latest version is fixed
 * when the Web is built from the same checkout that packages the Agent, so no
 * request is needed.
 */
export function agentUpgradeTarget(nodeVersion: string, latest: string = __AGENT_VERSION__): string | null {
  return nodeVersion && latest && compareVersions(nodeVersion, latest) < 0 ? latest : null;
}

/** Reconnects within this window that mark a connection as unstable. */
export const RECONNECT_WINDOW_MS = 10 * 60_000;
export const UNSTABLE_CONNECTIONS = 3;

/**
 * Remembers each connection start the page has seen per node (the node list
 * refreshes on every connect anyway) and drops starts older than the window.
 * Returns the same map when nothing changed.
 */
export function recordConnections(
  history: ReadonlyMap<string, readonly number[]>,
  nodes: ReadonlyArray<Pick<NodeRecord, "id" | "connectedAt">>,
  now = Date.now(),
): Map<string, number[]> | ReadonlyMap<string, readonly number[]> {
  let changed = false;
  const next = new Map<string, number[]>();
  for (const node of nodes) {
    const previous = history.get(node.id) ?? [];
    let starts = previous.filter((start) => now - start < RECONNECT_WINDOW_MS);
    const connectedAt = node.connectedAt ? Date.parse(node.connectedAt) : Number.NaN;
    if (Number.isFinite(connectedAt) && now - connectedAt < RECONNECT_WINDOW_MS && !starts.includes(connectedAt)) {
      starts = [...starts, connectedAt].sort((x, y) => x - y);
    }
    if (starts.length !== previous.length || starts.some((start, index) => start !== previous[index])) changed = true;
    if (starts.length > 0) next.set(node.id, starts);
  }
  if (!changed && next.size === history.size) return history;
  return next;
}

/** How many times a node reconnected within the window, when that makes it unstable. */
export function unstableReconnects(starts: readonly number[] | undefined, now = Date.now()): number | null {
  const recent = (starts ?? []).filter((start) => now - start < RECONNECT_WINDOW_MS).length;
  return recent >= UNSTABLE_CONNECTIONS ? recent - 1 : null;
}
