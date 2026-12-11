import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, constants, existsSync } from 'node:fs';
import { access, lstat, mkdtemp, readFile, realpath, rm, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import {
  AGENT_MAINTENANCE_ACTIONS, AGENT_MAINTENANCE_CAPABILITY, AGENT_PACKAGE_ARCHIVE_ROOT,
  AGENT_PACKAGE_SHARED_PATH, AGENT_UPDATE_TARGET_PREFIX, agentDownloadName,
  isAgentPackageTarget, isNewerAgentVersion, isRecord,
  type AgentMaintenanceMessage, type AgentNetworkRoute, type AgentRuntime, type AgentUpdatePackage, type AgentUpdateProgress, type ControlAgentMaintenanceMessage,
} from '@controller-center/protocol';
import { agentPackageVersion, assertAgentPackageRuntime, currentRuntime } from './package-runtime.js';
import type { OutboundNetwork } from './outbound-network.js';

const execute = promisify(execFile);
const root = fileURLToPath(new URL('../', import.meta.url));
const releaseDirectory = process.connected ? process.env.CC_AGENT_UPDATE_RELEASES : undefined;
const target = currentRuntime().target;

function under(directory: string, candidate: string): boolean {
  const relative = path.relative(directory, candidate);
  return Boolean(relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

async function versionCommand(binary: string): Promise<string> {
  const { stdout } = await execute(binary, ['--version'], { timeout: 10_000, maxBuffer: 64 * 1024 });
  const version = stdout.trim().split(/\r?\n/, 1)[0];
  if (!version) throw new Error('未能读取 CLI 版本');
  return version.slice(0, 200);
}

async function commandPath(binary: string): Promise<string> {
  const candidates = binary.includes('/') ? [binary] : (process.env.PATH || '').split(path.delimiter).map(directory => path.join(directory, binary));
  for (const candidate of candidates) {
    try { await access(candidate, constants.X_OK); return await realpath(candidate); }
    catch { /* Continue searching the Agent's PATH. */ }
  }
  throw new Error('在 Agent 的 PATH 中找不到 CLI');
}

async function updateCommand(runtime: AgentRuntime, binary: string): Promise<{ command: string; args: string[] }> {
  const resolved = await commandPath(binary);
  const packageName = runtime === 'codex' ? '@openai/codex' : '@anthropic-ai/claude-code';
  try {
    const { stdout } = await execute('npm', ['root', '-g'], { timeout: 10_000, maxBuffer: 64 * 1024 });
    const packageRoot = await realpath(path.join(stdout.trim(), packageName));
    if (under(packageRoot, resolved)) return { command: 'npm', args: ['install', '-g', `${packageName}@latest`, '--no-audit', '--no-fund'] };
  } catch { /* This CLI may use a different installation method. */ }

  if (runtime === 'claude' && under(path.join(await realpath(os.homedir()), '.local/share/claude/versions'), resolved)) {
    return { command: binary, args: ['update'] };
  }
  if (process.platform === 'darwin') {
    for (const cask of runtime === 'codex' ? ['codex'] : ['claude-code', 'claude-code@latest']) {
      try {
        const { stdout } = await execute('brew', ['--caskroom', cask], { timeout: 10_000, maxBuffer: 64 * 1024 });
        if (under(await realpath(stdout.trim()), resolved)) return { command: 'brew', args: ['upgrade', '--cask', cask] };
      } catch { /* Homebrew or this cask may be absent. */ }
    }
  }
  throw new Error('无法识别当前 CLI 的安装方式，请在节点上用原安装方式更新');
}

async function stagePackage(
  info: AgentUpdatePackage, controlUrl: string, network: OutboundNetwork, report: (progress: AgentUpdateProgress) => void,
): Promise<string> {
  if (!releaseDirectory || !info || !isAgentPackageTarget(info.target) || info.target !== target
    || !isNewerAgentVersion(info.version, agentPackageVersion()) || !/^[\da-f]{64}$/.test(info.sha256)
    || !/^[\w-]{43}$/.test(info.ticket) || !Number.isSafeInteger(info.size) || info.size <= 0) throw new Error('更新包版本、平台或校验信息无效');
  const url = new URL(controlUrl);
  if (url.protocol !== 'wss:') throw new Error('Agent 远程更新需要使用 HTTPS 控制中心');
  url.protocol = 'https:';
  url.pathname = `${AGENT_PACKAGE_SHARED_PATH}/${info.ticket}/${agentDownloadName(info.target)}`;
  url.search = url.hash = '';
  const stage = await mkdtemp(path.join(releaseDirectory, `${info.version}-`));
  const archive = path.join(stage, 'download.tar.gz');
  try {
    const signal = AbortSignal.timeout(5 * 60_000);
    let route: AgentNetworkRoute = 'direct';
    const response = await network.fetch(url, { redirect: 'error', signal }, selectedRoute => {
      route = selectedRoute;
      report({ step: 'downloading', receivedBytes: 0, route });
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error(`安装包下载失败（HTTP ${response.status}）`);
    }
    const checksum = createHash('sha256');
    let size = 0;
    let lastReport = performance.now();
    await pipeline(response.body, async function* (stream) {
      for await (const chunk of stream) {
        size += chunk.byteLength;
        if (size > info.size) throw new Error('安装包大小与发布信息不符');
        checksum.update(chunk);
        yield chunk;
        const now = performance.now();
        if (now - lastReport >= 1000) {
          report({ step: 'downloading', receivedBytes: size, route });
          lastReport = now;
        }
      }
    }, createWriteStream(archive, { flags: 'wx', mode: 0o600 }), { signal });
    if (size !== info.size) throw new Error('安装包大小与发布信息不符');
    report({ step: 'verifying' });
    if (checksum.digest('hex') !== info.sha256) throw new Error('安装包完整性校验失败');
    report({ step: 'extracting' });
    await execute('tar', ['--no-same-owner', '-xzf', archive, '-C', stage], { timeout: 60_000, maxBuffer: 256 * 1024 });
    const release = path.join(stage, AGENT_PACKAGE_ARCHIVE_ROOT);
    if (!(await lstat(release)).isDirectory() || (await lstat(release)).isSymbolicLink()) throw new Error('安装包根目录无效');
    const buildInfo: unknown = JSON.parse(await readFile(path.join(release, 'BUILD-INFO.json'), 'utf8'));
    if (!isRecord(buildInfo) || buildInfo.version !== info.version || buildInfo.target !== target
      || agentPackageVersion(path.join(release, 'package.json')) !== info.version) throw new Error('安装包元数据与目标版本不匹配');
    assertAgentPackageRuntime(path.join(release, 'BUILD-INFO.json'));
    await access(path.join(release, 'dist/index.js'), constants.R_OK);
    await unlink(archive);
    return release;
  } catch (error) {
    await rm(stage, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

export class LocalAgentMaintenance {
  private active = false;
  private waiting: { id: string; accept: () => void } | undefined;
  private result: AgentMaintenanceMessage | undefined;

  constructor(private readonly options: {
    runtime: AgentRuntime;
    binary: string;
    controlUrl: string;
    network: OutboundNetwork;
    busy: () => boolean;
    send: (message: AgentMaintenanceMessage) => boolean;
    restart: () => void;
  }) {
    if (releaseDirectory) process.on('message', (message: unknown) => {
      if (!isRecord(message) || typeof message.id !== 'string') return;
      if (message.type === 'maintenance.accepted' && this.waiting?.id === message.id) this.waiting.accept();
      if (message.type === 'maintenance.result') {
        this.result = { type: 'agent.maintenance', id: message.id, phase: typeof message.error === 'string' ? 'failed' : 'completed',
          ...(typeof message.error === 'string' ? { error: message.error } : {}),
          ...(typeof message.cliVersion === 'string' ? { cliVersion: message.cliVersion } : {}),
        };
        this.flushResult();
      }
    });
  }

  get capabilities(): string[] {
    if (!releaseDirectory || !process.connected || !existsSync(path.join(root, 'BUILD-INFO.json'))) return [];
    return [AGENT_MAINTENANCE_CAPABILITY, ...(isAgentPackageTarget(target) && this.options.controlUrl.startsWith('wss:') ? [`${AGENT_UPDATE_TARGET_PREFIX}${target}`] : [])];
  }

  connected(runtimeReady: boolean): void {
    if (runtimeReady && releaseDirectory && process.connected) process.send?.({ type: 'maintenance.ready' }, () => undefined);
    this.flushResult();
  }

  private flushResult(): void {
    if (this.result && this.options.send(this.result)) this.result = undefined;
  }

  async run(command: ControlAgentMaintenanceMessage): Promise<void> {
    if (typeof command.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(command.id) || !AGENT_MAINTENANCE_ACTIONS.includes(command.action)) return;
    const report = (phase: AgentMaintenanceMessage['phase'], details: Pick<AgentMaintenanceMessage, 'error' | 'cliVersion' | 'progress'> = {}) =>
      this.options.send({ type: 'agent.maintenance', id: command.id, phase, ...details });
    if (this.active) { report('failed', { error: '该节点已有维护操作正在执行' }); return; }
    this.active = true;
    let release = root;
    let restartAccepted = false;
    try {
      if (command.action === 'check-cli') {
        report('completed', { cliVersion: await versionCommand(this.options.binary) });
        return;
      }
      if (!releaseDirectory || !process.connected) throw new Error('请通过安装包中的 agent.sh 启动 Agent');
      this.ensureIdle();
      let cliVersion: string | undefined;
      if (command.action === 'update-agent') {
        release = await stagePackage(command.package, this.options.controlUrl, this.options.network, progress => report('working', { progress }));
      }
      if (command.action === 'update-cli') {
        const update = await updateCommand(this.options.runtime, this.options.binary);
        this.ensureIdle();
        try { await execute(update.command, update.args, { timeout: 5 * 60_000, maxBuffer: 1024 * 1024 }); }
        catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          throw new Error(`${update.command} 更新失败${code === undefined ? '' : `（${code}）`}，请检查节点的安装权限和网络`);
        }
        cliVersion = await versionCommand(this.options.binary);
      }
      this.ensureIdle();
      if (command.action === 'update-agent') report('working', { progress: { step: 'preparing-restart' } });
      await this.switchRelease(command.id, release, cliVersion);
      restartAccepted = true;
      report('restarting');
      this.options.restart();
    } catch (error) {
      if (!restartAccepted && release !== root) await rm(path.dirname(release), { force: true, recursive: true }).catch(() => undefined);
      report('failed', { error: error instanceof Error ? error.message.split('\n', 1)[0]!.slice(0, 300) : '节点维护失败' });
    } finally {
      if (!restartAccepted) this.active = false;
    }
  }

  private ensureIdle(): void {
    if (this.options.busy()) throw new Error('节点仍有会话、终端或文件操作，请在空闲时重试');
  }

  private switchRelease(id: string, release: string, cliVersion?: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => { this.waiting = undefined; reject(new Error('启动器未确认重启')); }, 5000);
      this.waiting = { id, accept: () => { clearTimeout(timeout); this.waiting = undefined; resolve(); } };
      process.send?.({ type: 'maintenance.switch', id, release, cliVersion }, error => {
        if (!error) return;
        clearTimeout(timeout);
        this.waiting = undefined;
        reject(new Error('无法联系 Agent 启动器'));
      });
    });
  }
}
