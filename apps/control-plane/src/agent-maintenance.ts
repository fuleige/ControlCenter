import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import {
  AGENT_MAINTENANCE_ACTIONS, AGENT_MAINTENANCE_CAPABILITY, AGENT_NETWORK_ROUTES, AGENT_PACKAGE_TARGETS, AGENT_UPDATE_STEPS, AGENT_UPDATE_TARGET_PREFIX,
  agentArchiveName, isAgentPackageTarget, isNewerAgentVersion,
  type AgentMaintenanceAction, type AgentMaintenanceEvent, type AgentMaintenanceJob, type AgentMaintenanceMessage,
  type AgentMaintenancePhase, type AgentUpdateProgress, type ControlAgentMaintenanceMessage,
} from '@controller-center/protocol';
import type { AgentConnections } from './connections.js';
import { findAgentPackage } from './agent-package.js';
import type { AgentPackageDownloadLinks } from './agent-package-download.js';

interface TargetNode {
  id: string;
  agentVersion: string;
  capabilities?: string[];
}

interface MaintenanceEntry {
  job: AgentMaintenanceJob & { events: AgentMaintenanceEvent[] };
  deadline: number;
  packageSize?: number;
}

function finished(job: AgentMaintenanceJob): boolean {
  return job.phase === 'completed' || job.phase === 'failed';
}

function setPhase(entry: MaintenanceEntry, phase: AgentMaintenancePhase): void {
  entry.job.phase = phase;
  entry.job.events.push({ step: phase, at: new Date().toISOString() });
}

export class AgentMaintenance {
  private readonly entries = new Map<string, MaintenanceEntry>();
  private readonly timer: NodeJS.Timeout;

  constructor(private readonly options: {
    connections: AgentConnections;
    directory: string;
    version: string;
    links: AgentPackageDownloadLinks;
    nodes: () => TargetNode[];
    busy: (nodeId: string) => boolean;
    settled: (job: AgentMaintenanceJob) => void;
  }) {
    this.timer = setInterval(() => this.advance(), 1000);
    this.timer.unref();
  }

  close(): void { clearInterval(this.timer); }

  blocksWork(nodeId: string): boolean {
    const job = this.entries.get(nodeId)?.job;
    return Boolean(job && job.action !== 'check-cli' && job.phase !== 'queued' && !finished(job));
  }

  register(app: FastifyInstance): void {
    app.get('/api/agent-maintenance', async (_request, reply) => {
      reply.header('Cache-Control', 'no-store');
      return {
        version: this.options.version,
        targets: AGENT_PACKAGE_TARGETS.filter(target => existsSync(path.join(this.options.directory, agentArchiveName(this.options.version, target)))),
        jobs: [...this.entries.values()].map(entry => entry.job),
      };
    });
    app.post<{ Body: { action?: AgentMaintenanceAction; nodeIds?: string[] } }>('/api/agent-maintenance', {
      schema: { body: { type: 'object', required: ['action', 'nodeIds'], additionalProperties: false, properties: {
        action: { type: 'string', enum: [...AGENT_MAINTENANCE_ACTIONS] },
        nodeIds: { type: 'array', minItems: 1, maxItems: 32, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 128 } },
      } } },
    }, async (request, reply) => {
      const { nodeIds, action } = request.body;
      if (!nodeIds || !action) return reply.code(400).send({ error: '请选择节点和维护操作' });
      if (this.entries.size > 256) return reply.code(429).send({ error: '维护任务过多，请稍后重试' });
      const registered = new Set(this.options.nodes().map(node => node.id));
      if (nodeIds.some(id => !registered.has(id))) return reply.code(404).send({ error: '所选节点已移除，请刷新列表' });
      for (const nodeId of nodeIds) {
        const current = this.entries.get(nodeId)?.job;
        if (current && !finished(current)) continue;
        const job: MaintenanceEntry['job'] = {
          id: randomUUID(), nodeId, action, phase: 'queued', events: [{ step: 'queued', at: new Date().toISOString() }],
        };
        if (action === 'update-agent') job.targetVersion = this.options.version;
        this.entries.set(nodeId, { job, deadline: Date.now() + 60 * 60_000 });
      }
      this.advance();
      return reply.code(202).send({ jobs: nodeIds.map(id => this.entries.get(id)!.job) });
    });
  }

  receive(nodeId: string, message: AgentMaintenanceMessage): void {
    const entry = this.entries.get(nodeId);
    if (!entry || entry.job.id !== message.id || entry.job.phase === 'queued' || finished(entry.job)) return;
    if (message.phase === 'working') {
      if (message.progress) this.recordProgress(entry, message.progress);
      return;
    }
    if (message.phase === 'restarting') {
      if (entry.job.phase !== 'working' || entry.job.action === 'check-cli') return;
      setPhase(entry, 'restarting');
      entry.deadline = Date.now() + 3 * 60_000;
    } else if (message.phase === 'failed') {
      this.finish(entry, typeof message.error === 'string' ? message.error.slice(0, 300) : '节点维护失败');
    } else if (message.phase === 'completed') {
      if (entry.job.action === 'update-agent' && this.options.nodes().find(node => node.id === nodeId)?.agentVersion !== entry.job.targetVersion) {
        this.finish(entry, '节点重新连接时的版本与目标版本不一致');
      } else {
        if ((entry.job.action === 'check-cli' || entry.job.action === 'update-cli') && typeof message.cliVersion === 'string' && message.cliVersion.trim()) {
          entry.job.cliVersion = message.cliVersion.trim().slice(0, 200);
        }
        this.finish(entry);
      }
    }
    this.advance();
  }

  private finish(entry: MaintenanceEntry, error?: string): void {
    setPhase(entry, error ? 'failed' : 'completed');
    if (error) entry.job.error = error;
    entry.deadline = Date.now() + 30 * 60_000;
    this.options.settled(entry.job);
  }

  private recordProgress(entry: MaintenanceEntry, progress: AgentUpdateProgress): void {
    const { job, packageSize } = entry;
    if (job.action !== 'update-agent' || job.phase !== 'working' || packageSize === undefined) return;
    const previous = job.events.at(-1)?.step;
    const previousIndex = AGENT_UPDATE_STEPS.findIndex(step => step === previous);
    const index = AGENT_UPDATE_STEPS.indexOf(progress.step);
    if (index < 0 || index < previousIndex) return;
    if (progress.step === 'downloading') {
      const { receivedBytes, route } = progress;
      if (!Number.isSafeInteger(receivedBytes) || receivedBytes < (job.download?.receivedBytes ?? 0) || receivedBytes > packageSize
        || !AGENT_NETWORK_ROUTES.includes(route) || (job.download && route !== job.download.route)) return;
      job.download = { receivedBytes, totalBytes: packageSize, route };
    } else if (job.download) {
      job.download.receivedBytes = packageSize;
    }
    if (index > previousIndex) job.events.push({ step: progress.step, at: new Date().toISOString() });
  }

  private advance(): void {
    const now = Date.now();
    for (const [nodeId, entry] of this.entries) {
      if (entry.deadline > now) continue;
      if (finished(entry.job)) this.entries.delete(nodeId);
      else this.finish(entry, '等待节点返回结果超时，请检查节点的当前版本和连接状态');
    }
    let remaining = 3 - [...this.entries.values()].filter(({ job }) => job.phase !== 'queued' && !finished(job)).length;
    if (remaining <= 0 || ![...this.entries.values()].some(({ job }) => job.phase === 'queued')) return;
    const nodes = this.options.nodes();
    for (const entry of this.entries.values()) {
      if (entry.job.phase !== 'queued') continue;
      try { this.start(entry, nodes.find(node => node.id === entry.job.nodeId)); }
      catch (error) { this.finish(entry, error instanceof Error ? error.message : '无法开始节点维护'); }
      if (!finished(entry.job) && --remaining <= 0) break;
    }
  }

  private start(entry: MaintenanceEntry, node?: TargetNode): void {
    if (!node || !this.options.connections.has(node.id)) throw new Error('节点离线，请在节点上线后重试');
    if (!this.options.connections.hasCapability(node.id, AGENT_MAINTENANCE_CAPABILITY)) throw new Error('请先安装新版 Agent，并通过 agent.sh 启动');
    const { action, id } = entry.job;
    if (action !== 'check-cli' && this.options.busy(node.id)) throw new Error('节点上有正在运行的任务、终端或文件传输，请在空闲时重试');
    let command: ControlAgentMaintenanceMessage;
    if (action === 'update-agent') {
      const target = node.capabilities?.find(value => value.startsWith(AGENT_UPDATE_TARGET_PREFIX))?.slice(AGENT_UPDATE_TARGET_PREFIX.length);
      if (!isAgentPackageTarget(target)) throw new Error('当前节点的安装目标不支持远程更新');
      if (!isNewerAgentVersion(this.options.version, node.agentVersion)) throw new Error('当前节点已经是最新版本');
      const descriptor = findAgentPackage(this.options.directory, this.options.version, target);
      if (!descriptor) throw new Error('当前平台的新版安装包尚未发布');
      entry.packageSize = descriptor.size;
      const { ticket } = this.options.links.issue(descriptor);
      command = { type: 'control.agentMaintenance', action, id, package: { version: descriptor.version, target, size: descriptor.size, sha256: descriptor.sha256, ticket } };
    } else command = { type: 'control.agentMaintenance', action, id };
    if (!this.options.connections.send(node.id, command)) throw new Error('节点连接已断开，请重试');
    setPhase(entry, 'working');
    entry.deadline = Date.now() + 8 * 60_000;
  }
}
