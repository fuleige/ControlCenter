import { fork } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { isNewerAgentVersion, isRecord } from '@controller-center/protocol';
import { agentDataDirectory, runtimeFromArgs } from './config.js';
import { agentPackageVersion } from './package-runtime.js';

interface SwitchRequest { id: string; release: string; cliVersion?: string | undefined }
interface Attempt extends SwitchRequest { rollback?: boolean }

const argv = process.argv.slice(2);
const runtime = runtimeFromArgs(argv);
const bootstrap = fileURLToPath(new URL('../', import.meta.url));
const directory = path.join(agentDataDirectory(), 'agent-updates', runtime);
const releases = path.join(directory, 'releases');
const selection = path.join(directory, 'current.json');
mkdirSync(releases, { recursive: true, mode: 0o700 });

// SQLite releases the exclusive lock when the supervisor exits, including after a crash.
const lease = new DatabaseSync(path.join(directory, 'supervisor-lock.db'));
try { lease.exec('BEGIN EXCLUSIVE'); }
catch (error) {
  lease.close();
  if (isRecord(error) && error.errcode === 5) throw new Error('该运行时已经通过 agent.sh 启动');
  throw error;
}
process.once('exit', () => lease.close());

function installedRelease(value: string): string {
  const location = realpathSync(value);
  if (location === realpathSync(bootstrap)) return location;
  const relative = path.relative(realpathSync(releases), location);
  if (!/^\d+\.\d+\.\d+-[A-Za-z0-9]+[\\/]controller-center-agent$/.test(relative)) throw new Error('更新目录不在已管理的 Agent 版本目录中');
  return location;
}

function readSelection(): { current: string; previous?: string } | null {
  try {
    const saved: unknown = JSON.parse(readFileSync(selection, 'utf8'));
    if (!isRecord(saved) || typeof saved.current !== 'string') throw new Error('当前版本记录无效');
    return { current: saved.current, ...(typeof saved.previous === 'string' ? { previous: saved.previous } : {}) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('[agent] 读取当前版本失败，使用启动包：', (error as Error).message);
    return null;
  }
}

function selectedRelease(): string {
  const base = installedRelease(bootstrap);
  const version = agentPackageVersion(path.join(base, 'package.json'));
  const saved = readSelection();
  if (!saved) return base;
  for (const candidate of [saved.current, saved.previous]) {
    if (!candidate) continue;
    try {
      const installed = installedRelease(candidate);
      const selected = agentPackageVersion(path.join(installed, 'package.json'));
      return isNewerAgentVersion(version, selected) ? base : installed;
    } catch { /* Try the previous release if the selected release is missing. */ }
  }
  return base;
}

function discardManagedRelease(release?: string): void {
  if (!release || release === current) return;
  try {
    const installed = installedRelease(release);
    if (installed !== realpathSync(bootstrap) && installed !== current) rmSync(path.dirname(installed), { recursive: true, force: true });
  } catch { /* A removed or unmanaged release is outside the retention policy. */ }
}

let current = selectedRelease();
let stopping: NodeJS.Signals | null = null;
let stopChild: (() => void) | undefined;
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => {
  stopping = signal;
  stopChild?.();
});

function run(release: string, attempt?: Attempt): Promise<{ code: number; request?: SwitchRequest; rollback?: Attempt }> {
  return new Promise(resolve => {
    const child = fork(path.join(release, 'dist/index.js'), argv, {
      stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
      env: { ...process.env, CC_AGENT_UPDATE_RELEASES: releases },
    });
    let ready = false;
    let request: SwitchRequest | undefined;
    let deadline: NodeJS.Timeout | undefined;
    let killTimer: NodeJS.Timeout | undefined;
    const terminate = () => {
      child.kill('SIGTERM');
      killTimer ??= setTimeout(() => child.kill('SIGKILL'), 8_000);
    };
    stopChild = terminate;
    if (attempt) deadline = setTimeout(terminate, 90_000);

    child.on('message', (message: unknown) => {
      if (!isRecord(message) || stopping) return;
      if (message.type === 'maintenance.ready' && !ready) {
        if (attempt && !attempt.rollback && release !== current) {
          try {
            const old = readSelection();
            const temporary = `${selection}.${randomUUID()}.tmp`;
            writeFileSync(temporary, JSON.stringify({ current: release, previous: current }), { mode: 0o600, flag: 'wx' });
            renameSync(temporary, selection);
            const retired = old?.current === current ? old.previous : old?.previous === current ? old.current : undefined;
            current = release;
            discardManagedRelease(retired);
          } catch (error) {
            console.error('[agent] 保存更新版本失败：', (error as Error).message);
            terminate();
            return;
          }
        }
        ready = true;
        if (deadline) clearTimeout(deadline);
        if (attempt && child.connected) child.send({ type: 'maintenance.result', id: attempt.id,
          ...(attempt.rollback ? { error: '新版启动或连接失败，已恢复上一个可用版本' } : {}), cliVersion: attempt.cliVersion,
        }, error => { if (error) console.warn('[agent] 无法上报维护结果'); });
      } else if (message.type === 'maintenance.switch' && typeof message.id === 'string' && typeof message.release === 'string' && !request) {
        try { request = { id: message.id, release: installedRelease(message.release), cliVersion: typeof message.cliVersion === 'string' ? message.cliVersion : undefined }; }
        catch { return; }
        if (child.connected) child.send({ type: 'maintenance.accepted', id: request.id }, () => undefined);
      }
    });

    let exited = false;
    const finish = (code: number) => {
      if (exited) return;
      exited = true;
      stopChild = undefined;
      if (deadline) clearTimeout(deadline);
      if (killTimer) clearTimeout(killTimer);
      if (stopping) resolve({ code: 0 });
      else if (attempt && !ready && !attempt.rollback) {
        discardManagedRelease(release);
        resolve({ code, rollback: { ...attempt, release: current, rollback: true } });
      }
      else if (request && code === 75) resolve({ code, request });
      else resolve({ code });
    };
    child.once('error', error => { console.error('[agent] 启动失败：', error.message); finish(1); });
    child.once('exit', code => finish(code ?? 1));
  });
}

let attempt: Attempt | undefined;
for (;;) {
  const result = await run(attempt?.release ?? current, attempt);
  attempt = result.request ?? result.rollback;
  if (!attempt || stopping) { process.exitCode = result.code; break; }
}
