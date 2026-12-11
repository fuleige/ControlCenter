export const AGENT_MAINTENANCE_CAPABILITY = 'agent_maintenance_v1';
export const AGENT_UPDATE_TARGET_PREFIX = 'agent_update_target:';
export const AGENT_PACKAGE_SHARED_PATH = '/api/agent-package/shared';
export const AGENT_PACKAGE_ARCHIVE_ROOT = 'controller-center-agent';
export const AGENT_PACKAGE_TARGETS = ['linux-x64-glibc', 'linux-arm64-glibc', 'linux-x64-musl', 'linux-arm64-musl', 'darwin-arm64', 'darwin-x64'] as const;
export type AgentPackageTarget = typeof AGENT_PACKAGE_TARGETS[number];

export function isAgentPackageTarget(value: unknown): value is AgentPackageTarget {
  return AGENT_PACKAGE_TARGETS.some(target => target === value);
}

export function isStableAgentVersion(value: unknown): value is string {
  return typeof value === 'string' && /^\d{1,9}\.\d{1,9}\.\d{1,9}$/.test(value);
}

export function isNewerAgentVersion(candidate: string, installed: string): boolean {
  if (!isStableAgentVersion(candidate) || !isStableAgentVersion(installed)) return false;
  const left = candidate.split('.').map(Number);
  const right = installed.split('.').map(Number);
  const firstDifference = left.findIndex((value, index) => value !== right[index]);
  return firstDifference >= 0 && left[firstDifference]! > right[firstDifference]!;
}

export function agentArchiveName(version: string, target?: string): string {
  return `${AGENT_PACKAGE_ARCHIVE_ROOT}-v${version}${target ? `-${target}` : ''}.tar.gz`;
}

export function agentDownloadName(target?: string): string {
  return `${AGENT_PACKAGE_ARCHIVE_ROOT}${target ? `-${target}` : ''}.tar.gz`;
}

export const AGENT_MAINTENANCE_ACTIONS = ['update-agent', 'restart-agent', 'check-cli', 'update-cli'] as const;
export type AgentMaintenanceAction = typeof AGENT_MAINTENANCE_ACTIONS[number];
export type AgentMaintenancePhase = 'queued' | 'working' | 'restarting' | 'completed' | 'failed';
export const AGENT_UPDATE_STEPS = ['downloading', 'verifying', 'extracting', 'preparing-restart'] as const;
export type AgentUpdateStep = typeof AGENT_UPDATE_STEPS[number];
export const AGENT_NETWORK_ROUTES = ['forced-direct', 'direct', 'proxy'] as const;
export type AgentNetworkRoute = typeof AGENT_NETWORK_ROUTES[number];
export type AgentUpdateProgress =
  | { step: 'downloading'; receivedBytes: number; route: AgentNetworkRoute }
  | { step: Exclude<AgentUpdateStep, 'downloading'> };

export interface AgentMaintenanceEvent {
  step: AgentMaintenancePhase | AgentUpdateStep;
  at: string;
}

export interface AgentUpdatePackage {
  version: string;
  target: AgentPackageTarget;
  size: number;
  sha256: string;
  ticket: string;
}

export type ControlAgentMaintenanceMessage = { type: 'control.agentMaintenance'; id: string } & (
  | { action: 'update-agent'; package: AgentUpdatePackage }
  | { action: Exclude<AgentMaintenanceAction, 'update-agent'> }
);

export interface AgentMaintenanceMessage {
  type: 'agent.maintenance';
  id: string;
  phase: Exclude<AgentMaintenancePhase, 'queued'>;
  error?: string;
  cliVersion?: string;
  progress?: AgentUpdateProgress;
}

export interface AgentMaintenanceJob {
  id: string;
  nodeId: string;
  action: AgentMaintenanceAction;
  phase: AgentMaintenancePhase;
  targetVersion?: string;
  error?: string;
  cliVersion?: string;
  events?: AgentMaintenanceEvent[];
  download?: { receivedBytes: number; totalBytes: number; route: AgentNetworkRoute };
}
