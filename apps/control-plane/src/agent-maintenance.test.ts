import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import type { WebSocket } from 'ws';
import { expect, it } from 'vitest';
import { AGENT_MAINTENANCE_CAPABILITY, AGENT_UPDATE_TARGET_PREFIX, type AgentMaintenanceJob, type ControlAgentMaintenanceMessage } from '@controller-center/protocol';
import { AgentMaintenance } from './agent-maintenance.js';
import { AgentPackageDownloadLinks } from './agent-package-download.js';
import { AgentConnections } from './connections.js';

it('bounds batch updates, pins each package, and confirms the reported version after reconnect', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'cc-maintenance-'));
  const app = Fastify();
  const connections = new AgentConnections();
  const emitted = new Map<string, ControlAgentMaintenanceMessage>();
  const capabilities = [AGENT_MAINTENANCE_CAPABILITY, `${AGENT_UPDATE_TARGET_PREFIX}linux-x64-glibc`];
  const nodes = ['one', 'two', 'three', 'four', 'busy', 'offline'].map(id => ({ id, agentVersion: '0.3.33', capabilities }));
  const settled: AgentMaintenanceJob[] = [];
  const links = new AgentPackageDownloadLinks();
  for (const node of nodes.filter(node => node.id !== 'offline')) {
    const socket = { readyState: 1, OPEN: 1, send: (raw: string) => emitted.set(node.id, JSON.parse(raw)) } as unknown as WebSocket;
    connections.set(node.id, 'boot', socket, capabilities);
  }
  writeFileSync(path.join(directory, 'controller-center-agent-v0.3.34-linux-x64-glibc.tar.gz'), 'new Agent archive');
  const manager = new AgentMaintenance({ connections, directory, version: '0.3.34', links,
    nodes: () => nodes, busy: nodeId => nodeId === 'busy', settled: job => settled.push({ ...job }),
  });
  manager.register(app);
  const enqueue = (nodeIds: string[]) => app.inject({ method: 'POST', url: '/api/agent-maintenance', payload: { action: 'update-agent', nodeIds } });
  try {
    const response = await enqueue(['busy', 'offline', 'one', 'two', 'three', 'four']);
    expect(response.statusCode).toBe(202);
    expect(response.json().jobs.map((job: AgentMaintenanceJob) => job.phase)).toEqual(['failed', 'failed', 'working', 'working', 'working', 'queued']);
    const first = emitted.get('one')!;
    expect(first).toMatchObject({ action: 'update-agent', package: { version: '0.3.34', target: 'linux-x64-glibc', size: 17 } });
    if (first.action !== 'update-agent') throw new Error('Expected update command');
    expect(links.read(first.package.ticket)).toMatchObject({ target: first.package.target, sha256: first.package.sha256 });
    expect((await enqueue(['one'])).json().jobs[0].id).toBe(first.id);
    expect(emitted.has('four')).toBe(false);
    expect(manager.blocksWork('one')).toBe(true);
    manager.receive('two', { type: 'agent.maintenance', id: first.id, phase: 'completed' });
    expect(manager.blocksWork('two')).toBe(true);
    manager.receive('one', { type: 'agent.maintenance', id: first.id, phase: 'working',
      progress: { step: 'downloading', receivedBytes: 8, route: 'forced-direct' },
    });
    for (const receivedBytes of [5, 18]) {
      manager.receive('one', { type: 'agent.maintenance', id: first.id, phase: 'working',
        progress: { step: 'downloading', receivedBytes, route: 'forced-direct' },
      });
    }
    const progress = (await app.inject('/api/agent-maintenance')).json().jobs.find((job: AgentMaintenanceJob) => job.id === first.id);
    expect(progress).toMatchObject({ phase: 'working', download: { receivedBytes: 8, totalBytes: 17, route: 'forced-direct' } });
    expect(progress.events.map((event: { step: string }) => event.step)).toEqual(['queued', 'working', 'downloading']);
    for (const step of ['verifying', 'extracting', 'preparing-restart'] as const) {
      manager.receive('one', { type: 'agent.maintenance', id: first.id, phase: 'working', progress: { step } });
    }
    manager.receive('one', { type: 'agent.maintenance', id: first.id, phase: 'working', progress: { step: 'verifying' } });
    manager.receive('one', { type: 'agent.maintenance', id: first.id, phase: 'restarting' });
    nodes[0]!.agentVersion = '0.3.34';
    manager.receive('one', { type: 'agent.maintenance', id: first.id, phase: 'completed' });
    expect(settled.at(-1)).toMatchObject({ nodeId: 'one', phase: 'completed' });
    expect(settled.at(-1)?.download?.receivedBytes).toBe(17);
    expect(settled.at(-1)?.events?.map(event => event.step))
      .toEqual(['queued', 'working', 'downloading', 'verifying', 'extracting', 'preparing-restart', 'restarting', 'completed']);
    expect(manager.blocksWork('one')).toBe(false);
    expect(emitted.has('four')).toBe(true);
    const second = emitted.get('two')!;
    manager.receive('two', { type: 'agent.maintenance', id: second.id, phase: 'completed' });
    expect(settled.at(-1)).toMatchObject({ nodeId: 'two', phase: 'failed', error: '节点重新连接时的版本与目标版本不一致' });
    expect(settled.at(-1)?.events?.map(event => event.step)).toEqual(['queued', 'working', 'failed']);
  } finally {
    manager.close();
    await app.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
