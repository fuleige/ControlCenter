import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import type { NodeToolEvent } from '@controller-center/protocol';
import { NodeTerminals } from './node-terminals.js';
const terminals: NodeTerminals[] = [];
afterEach(() => { for (const terminal of terminals.splice(0)) terminal.dispose(); });
describe('real node PTY', () => {
  it('runs interactive shell/TTY, resizes and closes each session independently', async () => {
    const events: NodeToolEvent[] = [];
    const manager = new NodeTerminals(os.tmpdir(), (event) => { events.push(event); return true; }); terminals.push(manager);
    expect(await manager.initialize()).toBe(true);
    const one = randomUUID(), two = randomUUID();
    manager.handle({ action: 'terminal.open', id: one, cols: 80, rows: 24 }, 'test');
    manager.handle({ action: 'terminal.open', id: two, cols: 80, rows: 24 }, 'test');
    manager.handle({ action: 'terminal.resize', id: one, cols: 110, rows: 35 }, 'test');
    manager.handle({ action: 'terminal.input', id: one, data: 'test -t 0 && printf "PTY_IS_REAL\\n"; stty size\r' }, 'test');
    await expect.poll(() => events.filter((e) => e.action === 'terminal.output' && e.id === one).map((e) => e.action === 'terminal.output' ? e.data : '').join('')).toContain('35 110');
    manager.handle({ action: 'terminal.close', id: one }, 'test');
    manager.handle({ action: 'terminal.input', id: two, data: 'printf "SECOND_ALIVE\\n"\r' }, 'test');
    await expect.poll(() => events.filter((e) => e.action === 'terminal.output' && e.id === two).map((e) => e.action === 'terminal.output' ? e.data : '').join('')).toContain('SECOND_ALIVE');
    expect(events.some((e) => e.action === 'terminal.exit' && e.id === one)).toBe(true);
    manager.handle({ action: 'terminal.open', id: one, cols: 80, rows: 24 }, 'test');
    expect(events.filter((e) => e.action === 'terminal.opened' && e.id === one)).toHaveLength(1);
  });
  it('does not resurrect a close-before-open session', async () => {
    const events: NodeToolEvent[] = [];
    const manager = new NodeTerminals(os.tmpdir(), (event) => { events.push(event); return true; }); terminals.push(manager);
    await manager.initialize(); const id = randomUUID();
    manager.handle({ action: 'terminal.close', id }, 'test');
    manager.handle({ action: 'terminal.open', id, cols: 80, rows: 24 }, 'test');
    expect(events).toHaveLength(0);
  });
  it('keeps a managed Shell when the Agent reconnects and limits its detached output history', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'cc-retained-pty-'));
    const events: NodeToolEvent[] = [];
    const manager = new NodeTerminals(directory, (event, generation) => {
      events.push(event);
      if (event.action === 'terminal.session.output') queueMicrotask(() => manager.handle({ action: 'terminal.session.ack',
        id: event.id, attachmentId: event.attachmentId, bytes: event.bytes }, generation));
      return true;
    });
    try {
      expect(await manager.initialize()).toBe(true);
      const id = randomUUID(), first = randomUUID(), second = randomUUID();
      manager.handle({ action: 'terminal.session.open', id, cols: 160, rows: 30, workspaceId: 'workspace', conversationId: 'conversation' }, 'before');
      manager.handle({ action: 'terminal.session.attach', id, attachmentId: first }, 'before');
      const output = (attachmentId: string) => events.flatMap((event) => event.action === 'terminal.session.output' && event.attachmentId === attachmentId ? [event.data] : []).join('');
      manager.handle({ action: 'terminal.session.input', id, attachmentId: first, data: `printf 'CC_%s=%s\n' PID "$$"\r` }, 'before');
      await expect.poll(() => output(first)).toMatch(/CC_PID=\d+/u);
      const pid = /CC_PID=(\d+)/u.exec(output(first))![1];
      manager.handle({ action: 'terminal.session.input', id, attachmentId: first,
        data: `sleep 0.3; awk 'BEGIN { for (i=1;i<=4200;i++) printf "Line-%04d %0100d\\n", i, i }'; touch complete\r` }, 'before');
      manager.reset();
      await expect.poll(async () => stat(path.join(directory, 'complete')).then(() => true, () => false)).toBe(true);
      manager.handle({ action: 'terminal.session.list' }, 'after');
      expect(events.at(-1)).toMatchObject({ action: 'terminal.session.list', sessions: [{ id, conversationId: 'conversation', workspaceId: 'workspace' }] });
      manager.handle({ action: 'terminal.session.attach', id, attachmentId: second }, 'after');
      await expect.poll(() => output(second)).toContain('Line-4200');
      expect(output(second)).not.toContain('Line-0001');
      manager.handle({ action: 'terminal.session.input', id, attachmentId: second, data: `printf 'CC_%s=%s\n' RESUMED "$$"\r` }, 'after');
      await expect.poll(() => output(second)).toContain(`CC_RESUMED=${pid}`);
    } finally { manager.dispose(); await rm(directory, { recursive: true, force: true }); }
  });
  it('starts in the requested workspace and reports an unusable one', async () => {
    const events: NodeToolEvent[] = [];
    const { mkdtempSync, realpathSync } = await import('node:fs');
    const path = await import('node:path');
    const workspace = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'cc-terminal-workspace-')));
    const manager = new NodeTerminals((workspaceId) => {
      if (!workspaceId) return os.tmpdir();
      if (workspaceId !== 'project') throw new Error('该工作空间不在本节点的可用列表中');
      return workspace;
    }, (event) => { events.push(event); return true; }); terminals.push(manager);
    expect(await manager.initialize()).toBe(true);
    const opened = randomUUID(), missing = randomUUID();
    manager.handle({ action: 'terminal.open', id: opened, cols: 80, rows: 24, workspaceId: 'project' }, 'test');
    expect(events.find((e) => e.action === 'terminal.opened' && e.id === opened)).toMatchObject({ cwd: workspace });
    manager.handle({ action: 'terminal.input', id: opened, data: 'pwd\r' }, 'test');
    await expect.poll(() => events.filter((e) => e.action === 'terminal.output' && e.id === opened).map((e) => e.action === 'terminal.output' ? e.data : '').join('')).toContain(workspace);
    manager.handle({ action: 'terminal.open', id: missing, cols: 80, rows: 24, workspaceId: 'gone' }, 'test');
    expect(events.find((e) => e.action === 'terminal.error' && e.id === missing)).toMatchObject({ error: '该工作空间不在本节点的可用列表中' });
    expect(events.some((e) => e.action === 'terminal.opened' && e.id === missing)).toBe(false);
  });
});

it('reaps a foreground program that ignores hangup without affecting an unrelated process', async () => {
  const { spawn } = await import('node:child_process');
  const unrelated = spawn('/bin/sh', ['-c', 'sleep 20'], { stdio: 'ignore' });
  const events: NodeToolEvent[] = [];
  const manager = new NodeTerminals(os.tmpdir(), (event) => { events.push(event); return true; }); terminals.push(manager);
  try {
    await manager.initialize(); const id = randomUUID();
    manager.handle({ action: 'terminal.open', id, cols: 80, rows: 24 }, 'test');
    manager.handle({ action: 'terminal.input', id, data: `sh -c 'trap "" HUP; printf "OWNED_PID=%s\\n" "$$"; sleep 20'\r` }, 'test');
    const text = () => events.filter((event) => event.action === 'terminal.output').map((event) => event.action === 'terminal.output' ? event.data : '').join('');
    await expect.poll(() => /OWNED_PID=(\d+)/.test(text())).toBe(true);
    const pid = Number(/OWNED_PID=(\d+)/.exec(text())![1]);
    manager.handle({ action: 'terminal.close', id }, 'test');
    await expect.poll(() => { try { process.kill(pid, 0); return true; } catch { return false; } }, { timeout: 4000 }).toBe(false);
    expect(unrelated.exitCode).toBeNull();
  } finally { unrelated.kill('SIGTERM'); }
});
