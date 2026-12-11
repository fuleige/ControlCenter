import { constants, mkdirSync, readFileSync, writeFileSync, renameSync, existsSync, lstatSync, unlinkSync, type Stats } from 'node:fs';
import { access, lstat, mkdir, open, opendir, readdir, realpath, rename, rmdir, stat, unlink, type FileHandle } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import {
  NODE_FILE_CHUNK_BYTES, NODE_FILE_DELETE_MAX_ENTRIES, NODE_TOOL_LEASE_MS, DirectConnectionError, type NodeDownloadSource, type NodeToolCommand, type NodeToolEvent,
  type NodeUploadTarget, type NodeFileIdentity, type NodeFileEntry, type NodeDirectory, type NodeFileDeleteRequest, type NodeFileDeleteResult,
} from '@controller-center/protocol';
import { fileName, filePath, fileSize, hashFile, identity, readChunk, readableError, sameIdentity, sha256, validHash, writeChunk } from '@controller-center/node-files';
import type { OutboundNetwork } from './outbound-network.js';
import { AgentDirectFiles, type DirectAgentTask } from './direct-files.js';

type FileCommand = Extract<NodeToolCommand, { action: `files.${string}` }>;
interface Transfer { controller: AbortController; expires: number; generation: string; path: string; committing: boolean; direct?: DirectAgentTask }
interface CleanupEntry { path: string; dev?: number; ino?: number }

function deleteIdentity(info: Stats): string {
  return sha256(Buffer.from(JSON.stringify([info.dev, info.ino, info.birthtimeMs, info.mode, info.size, info.mtimeMs])));
}

function directoryIdentity(info: Stats): string {
  return sha256(Buffer.from(JSON.stringify([info.dev, info.ino, info.birthtimeMs])));
}

function containsPath(directory: string, candidate: string): boolean {
  const relative = path.relative(directory, candidate);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

async function removeDirectory(directory: string, device: number): Promise<void> {
  if (await realpath(directory) !== directory) throw new Error('文件夹位置已变化，请刷新目录后重试');
  for (const name of await readdir(directory)) {
    const child = path.join(directory, name);
    const info = await lstat(child);
    if (info.dev !== device) throw new Error('文件夹内含其他挂载文件系统');
    if (info.isDirectory()) await removeDirectory(child, device);
    else await unlink(child);
  }
  await rmdir(directory);
}

export class NodeFiles {
  readonly direct: AgentDirectFiles;
  private readonly transfers = new Map<string, Transfer>();
  private readonly deleting = new Set<string>();
  private readonly cancelled = new Set<string>();
  private readonly registryPath: string;
  private registry: Record<string, CleanupEntry> = {};
  private registryDirty = false;
  private readonly timer: NodeJS.Timeout;
  constructor(private readonly dataDirectory: string, private readonly cwd: string,
    private readonly network: OutboundNetwork, private readonly controlUrl: string,
    private readonly emit: (event: NodeToolEvent, generation: string) => boolean, private readonly limit = 2) {
    this.direct = new AgentDirectFiles(emit);
    this.registryPath = path.join(dataDirectory, 'node-upload-cleanup.json');
    if (existsSync(this.registryPath)) {
      const value: unknown = JSON.parse(readFileSync(this.registryPath, 'utf8'));
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('上传清理登记损坏，需检查 Agent 数据目录');
      this.registry = value as Record<string, CleanupEntry>;
    }
    this.cleanupRegistered();
    this.timer = setInterval(() => {
      for (const [id, transfer] of this.transfers) if (transfer.expires <= Date.now()) this.cancel(id);
      this.cleanupRegistered();
    }, 5_000);
    this.timer.unref();
  }
  private saveRegistry(): void {
    mkdirSync(this.dataDirectory, { recursive: true, mode: 0o700 });
    const temp = `${this.registryPath}.tmp`;
    writeFileSync(temp, JSON.stringify(this.registry), { mode: 0o600 }); renameSync(temp, this.registryPath);
    this.registryDirty = false;
  }
  private cleanupRegistered(): void {
    let changed = false;
    for (const [id, entry] of Object.entries(this.registry)) {
      if (this.transfers.has(id)) continue;
      if (!/^[a-f0-9-]{36}$/i.test(id) || typeof entry.path !== 'string' || path.basename(entry.path) !== `.cc-upload-${id}.part`) continue;
      try {
        const info = lstatSync(entry.path);
        if (!info.isFile() || info.uid !== process.getuid?.() || (entry.dev !== undefined && (info.dev !== entry.dev || info.ino !== entry.ino))) continue;
        unlinkSync(entry.path); delete this.registry[id]; changed = true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') { delete this.registry[id]; changed = true; }
      }
    }
    if (changed) this.registryDirty = true;
    if (this.registryDirty) {
      try { this.saveRegistry(); }
      catch (error) { console.warn('[agent] upload cleanup registry update failed; will retry:', readableError(error)); }
    }
  }
  async handle(command: FileCommand, generation: string): Promise<void> {
    if (command.action === 'files.direct.signal') { this.direct.signal(command, generation); return; }
    if (command.action === 'files.direct.close') { this.direct.close(command.pageId); return; }
    if (command.action === 'files.direct.lease') { this.direct.lease(command.pageId); return; }
    if (command.action === 'files.direct.resume') { this.direct.resume(command, generation); return; }
    if (command.action === 'files.cancel') { this.cancel(command.id); return; }
    if (command.action === 'files.lease') {
      if (!Array.isArray(command.ids) || command.ids.length > 100) return;
      for (const id of command.ids) {
        const current = this.transfers.get(id);
        if (current?.generation === generation) current.expires = Date.now() + NODE_TOOL_LEASE_MS;
      }
      return;
    }
    if ('requestId' in command) {
      try {
        const result = command.action === 'files.list' ? await this.list(command.path || this.cwd, command.cursor, command.resolveFile)
          : command.action === 'files.preflight' ? await this.preflight(command.directory, command.files)
          : command.action === 'files.mkdir' ? await this.createDirectory(command.directory, command.name)
          : command.action === 'files.delete' ? await this.deleteEntries(command)
          : await this.source(command.path);
        this.emit({ action: 'files.result', requestId: command.requestId, result }, generation);
      } catch (error) { this.emit({ action: 'files.result', requestId: command.requestId, error: readableError(error) }, generation); }
      return;
    }
    const id = command.id;
    if (!/^[a-f0-9-]{36}$/i.test(id) || this.transfers.has(id) || this.cancelled.has(id)) return;
    try {
      if (this.transfers.size >= this.limit) throw new Error('节点同时进行的文件任务过多，请稍后再试');
      if ('url' in command) this.transferUrl(command.url);
      const uploading = command.action === 'files.upload' || command.action === 'files.direct.upload';
      const targetPath = uploading ? command.target.path : command.source.path;
      filePath(targetPath);
      if ([...this.deleting].some(target => containsPath(target, targetPath))) throw new Error('目标正在删除，请稍后重试');
      if (uploading && [...this.transfers.values()].some((current) => current.path === targetPath)) throw new Error('此目标文件正在上传');
      const transfer: Transfer = { controller: new AbortController(), expires: Date.now() + NODE_TOOL_LEASE_MS, generation, path: targetPath, committing: false };
      this.transfers.set(id, transfer);
      try {
        if (command.action === 'files.direct.upload' || command.action === 'files.direct.download') { transfer.direct = this.direct.register(command, generation); await transfer.direct.ready(transfer.controller.signal); }
        if (command.action === 'files.upload' || command.action === 'files.direct.upload') await this.upload(command, transfer);
        else await this.download(command, transfer);
      } catch (error) {
        const reason = transfer.committing ? new Error(`提交结果不确定，请检查目标文件；${readableError(error)}`, { cause: error })
          : error instanceof DirectConnectionError ? error : new Error(readableError(error), { cause: error });
        this.direct.finish(id, reason); throw reason;
      } finally {
        this.direct.finish(id); this.transfers.delete(id); this.cleanupRegistered();
      }
    } catch (error) {
      this.emit({ action: 'files.error', id, error: readableError(error), kind: error instanceof DirectConnectionError ? 'connection' : 'business' }, generation);
    } finally { this.emit({ action: 'files.stopped', id }, generation); }
  }
  private transferUrl(value: string): void {
    const allowed = new URL(this.controlUrl); allowed.protocol = allowed.protocol === 'wss:' ? 'https:' : 'http:';
    const actual = new URL(value);
    if (actual.origin !== allowed.origin || !actual.pathname.startsWith('/agent/node-files/') || actual.username || actual.password || actual.search) throw new Error('文件传输地址无效');
  }
  private async currentTarget(file: string): Promise<NodeFileIdentity | null> {
    try {
      const info = await lstat(file);
      if (!info.isFile() || info.isSymbolicLink()) throw new Error('上传不能覆盖目录、软链接或特殊文件');
      return identity(info);
    } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  }
  private async entry(directory: string, name: string): Promise<NodeFileEntry> {
    const requested = path.join(directory, name);
    const info = await lstat(requested);
    let linked: Awaited<ReturnType<typeof stat>> | null = null;
    if (info.isSymbolicLink()) { try { linked = await stat(requested); } catch { /* inaccessible/dangling link remains visible */ } }
    return {
      name, path: requested,
      type: info.isSymbolicLink() ? 'symlink' : info.isDirectory() ? 'directory' : info.isFile() ? 'file' : 'other',
      size: linked?.isFile() ? linked.size : info.size, modifiedAt: info.mtime.toISOString(),
      ...(info.isFile() || info.isDirectory() || info.isSymbolicLink() ? { deleteIdentity: deleteIdentity(info) } : {}),
      ...(info.isSymbolicLink() ? { linkType: !linked ? 'unavailable' : linked.isFile() ? 'file' : linked.isDirectory() ? 'directory' : 'other' } : {}),
    };
  }
  private async list(input: string, cursor: number, resolveFile = false): Promise<NodeDirectory> {
    if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor > 1_000_000) throw new Error('目录分页位置无效');
    let canonical = await realpath(filePath(input));
    let focusedFile: NodeFileEntry | undefined;
    if (resolveFile && cursor === 0 && (await stat(canonical)).isFile()) {
      canonical = await realpath(path.dirname(input));
      focusedFile = await this.entry(canonical, path.basename(input));
      if (focusedFile.type !== 'file' && focusedFile.linkType !== 'file') throw new Error('目标文件已变化，请重新打开');
    }
    const parentInfo = await lstat(canonical);
    const directory = await opendir(canonical);
    const entries = [];
    let index = 0; let more = false;
    try {
      for await (const item of directory) {
        if (index++ < cursor) continue;
        if (entries.length >= 200) { more = true; break; }
        try { entries.push(await this.entry(canonical, item.name)); }
        catch { /* entries can disappear during a bounded directory read */ }
      }
    } finally { await directory.close().catch(() => undefined); }
    return { path: canonical, parent: path.dirname(canonical), entries, nextCursor: more ? index - 1 : null, user: os.userInfo().username,
      deleteIdentity: directoryIdentity(parentInfo), ...(focusedFile ? { focusedFile } : {}) };
  }
  private async createDirectory(directory: string, input: string) {
    const name = fileName(input);
    const parent = await realpath(filePath(directory));
    const destination = path.join(parent, name);
    try { await mkdir(destination); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('已存在同名文件或文件夹');
      if ((error as NodeJS.ErrnoException).code === 'EROFS') throw new Error('目标文件系统为只读，无法创建文件夹');
      throw error;
    }
    return { path: destination };
  }
  private async deleteEntries(request: NodeFileDeleteRequest): Promise<NodeFileDeleteResult> {
    const directory = filePath(request.directory);
    if (!validHash(request.directoryIdentity) || !Array.isArray(request.entries)
      || !request.entries.length || request.entries.length > NODE_FILE_DELETE_MAX_ENTRIES) throw new Error('待删除项目无效');
    if (this.deleting.size) throw new Error('节点已有删除操作正在进行');
    const targets = new Map<string, NodeFileDeleteRequest['entries'][number]>();
    for (const entry of request.entries) {
      const name = fileName(entry?.name);
      const target = path.join(directory, name);
      if (!validHash(entry.identity) || targets.has(target)) throw new Error('待删除项目无效');
      targets.set(target, entry);
    }
    for (const target of targets.keys()) this.deleting.add(target);
    try {
      const result: NodeFileDeleteResult = { deleted: [], failed: [] };
      for (const [target, entry] of targets) {
        try {
          const parentInfo = await lstat(directory);
          if (!parentInfo.isDirectory() || directoryIdentity(parentInfo) !== request.directoryIdentity
            || await realpath(directory) !== directory) throw new Error('当前目录已变化，请刷新后重新选择');
          const info = await lstat(target);
          if (deleteIdentity(info) !== entry.identity) throw new Error('项目已变化，请刷新后重新选择');
          if ([...this.transfers.values()].some(transfer => containsPath(target, transfer.path))) throw new Error('项目正在上传或下载');
          if (info.dev !== parentInfo.dev) throw new Error('项目是独立文件系统的挂载点');
          if (info.isDirectory()) await removeDirectory(target, parentInfo.dev);
          else if (info.isFile() || info.isSymbolicLink()) await unlink(target);
          else throw new Error('此类文件无法从网页删除');
          result.deleted.push(entry.name);
        } catch (error) {
          result.failed.push({ name: entry.name, error: readableError(error) });
        }
      }
      return result;
    } finally {
      this.deleting.clear();
    }
  }
  private async preflight(directory: string, files: Array<{ name: string; size: number }>): Promise<NodeUploadTarget[]> {
    if (!Array.isArray(files) || files.length === 0 || files.length > 100) throw new Error('每批请选择 1 至 100 个文件');
    const canonical = await realpath(filePath(directory));
    if (!(await stat(canonical)).isDirectory()) throw new Error('上传目标不是目录');
    await access(canonical, constants.W_OK | constants.X_OK);
    const seen = new Set<string>(); const targets = [];
    for (const file of files) {
      const name = fileName(file.name); const size = fileSize(file.size);
      if (seen.has(name)) throw new Error('同一批次不能包含重名文件'); seen.add(name);
      const target = path.join(canonical, name);
      targets.push({ name, path: target, size, existing: await this.currentTarget(target) });
    }
    return targets;
  }
  private async source(input: string): Promise<NodeDownloadSource> {
    const canonical = await realpath(filePath(input));
    const handle = await open(canonical, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    try {
      const info = await handle.stat();
      if (!info.isFile()) throw new Error('只能下载普通文件');
      return { path: canonical, name: path.basename(canonical), size: fileSize(info.size), identity: identity(info) };
    } finally { await handle.close(); }
  }
  private async request(url: string, token: string, transfer: Transfer, init: Parameters<OutboundNetwork['fetch']>[1] = {}) {
    return this.network.fetch(url, { ...init, redirect: 'error', signal: AbortSignal.any([transfer.controller.signal, AbortSignal.timeout(30_000)]),
      headers: { ...init?.headers as Record<string, string>, Authorization: `Bearer ${token}` } });
  }
  private async retry<T>(operation: () => Promise<T>, transfer: Transfer): Promise<T> {
    for (let attempt = 0;; attempt++) {
      transfer.controller.signal.throwIfAborted();
      try { return await operation(); } catch (error) {
        if (transfer.controller.signal.aborted || (error as { permanent?: boolean }).permanent || attempt >= 5) throw error;
        await new Promise<void>((resolve, reject) => {
          const signal = transfer.controller.signal;
          const abort = () => { clearTimeout(timer); signal.removeEventListener('abort', abort); reject(signal.reason); };
          const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, Math.min(5_000, 500 * 2 ** attempt));
          signal.addEventListener('abort', abort, { once: true });
          if (signal.aborted) abort();
        });
      }
    }
  }
  private async responseJson(response: Awaited<ReturnType<OutboundNetwork['fetch']>>) {
    const value = await response.json() as { offset?: number; error?: string };
    if (!response.ok) throw Object.assign(new Error(value.error || `文件传输请求失败 (${response.status})`), { permanent: response.status >= 400 && response.status < 500 && response.status !== 409 });
    return value;
  }
  private async upload(command: Extract<FileCommand, { action: 'files.upload' | 'files.direct.upload' }>, transfer: Transfer): Promise<void> {
    const { id, target, token } = command;
    const url = 'url' in command ? command.url : '';
    const size = fileSize(target.size);
    if ('sha256' in command && !validHash(command.sha256)) throw new Error('上传校验值无效');
    const directory = path.dirname(target.path);
    if (await realpath(directory) !== directory || fileName(target.name) !== path.basename(target.path)) throw new Error('目标目录已变化');
    if (!sameIdentity(await this.currentTarget(target.path), target.existing)) throw new Error('目标文件在确认后已变化，请重新上传');
    const tempPath = path.join(directory, `.cc-upload-${id}.part`);
    this.registry[id] = { path: tempPath }; this.saveRegistry();
    let handle: FileHandle | null = null;
    let created = false;
    try {
      handle = await open(tempPath, 'wx+', 0o600); created = true;
      const initial = await handle.stat(); this.registry[id] = { path: tempPath, dev: initial.dev, ino: initial.ino }; this.saveRegistry();
      let finish: Awaited<ReturnType<DirectAgentTask['receive']>> | null = null;
      if (transfer.direct) {
        while (!finish) {
          transfer.controller.signal.throwIfAborted();
          const incoming = await transfer.direct.receive(transfer.controller.signal);
          if (incoming.value.kind === 'finish') { if (transfer.direct.offset !== size) throw new Error('上传文件尚未完整接收'); finish = incoming; break; }
          if (incoming.value.kind !== 'chunk' || !incoming.bytes || typeof incoming.value.offset !== 'number' || typeof incoming.value.sha256 !== 'string') throw new Error('直连上传分片格式无效');
          if (incoming.value.offset % NODE_FILE_CHUNK_BYTES !== 0 || incoming.bytes.length !== Math.min(NODE_FILE_CHUNK_BYTES, size - incoming.value.offset)) throw new Error('直连上传分片边界无效');
          transfer.direct.offset = await writeChunk(handle, transfer.direct.offset, incoming.value.offset, size, Buffer.from(incoming.bytes), incoming.value.sha256);
          this.emit({ action: 'files.progress', id, offset: transfer.direct.offset, phase: 'transferring' }, transfer.generation);
          incoming.resolve({ offset: transfer.direct.offset });
        }
      } else for (let offset = 0; offset < size;) {
        transfer.controller.signal.throwIfAborted();
        const end = Math.min(offset + NODE_FILE_CHUNK_BYTES, size) - 1;
        const response = await this.retry(async () => {
          const received = await this.request(url, token, transfer, { headers: { Range: `bytes=${offset}-${end}` } });
          if (!received.ok) { await this.responseJson(received); throw new Error('无法获取文件分片'); }
          const expected = end - offset + 1;
          if (received.status !== 206 || received.headers.get('content-length') !== String(expected) || received.headers.get('content-range') !== `bytes ${offset}-${end}/${size}`) {
            await received.body?.cancel(); throw Object.assign(new Error('文件分片响应无效'), { permanent: true });
          }
          // A malicious/misconfigured endpoint must not bypass the bounded-chunk limit.
          const chunks: Uint8Array[] = []; let length = 0;
          for await (const chunk of received.body!) {
            length += chunk.length;
            if (length > expected) throw Object.assign(new Error('文件分片超过声明大小'), { permanent: true });
            chunks.push(chunk);
          }
          if (length !== expected) throw new Error('文件分片传输中断');
          return Buffer.concat(chunks, length);
        }, transfer);
        let written = 0;
        while (written < response.length) {
          const result = await handle.write(response, written, response.length - written, offset + written);
          if (!result.bytesWritten) throw new Error('节点写入失败'); written += result.bytesWritten;
        }
        offset += written;
        this.emit({ action: 'files.progress', id, offset, phase: 'transferring' }, transfer.generation);
      }
      this.emit({ action: 'files.progress', id, offset: size, phase: 'verifying' }, transfer.generation);
      const hash = await hashFile(handle, size, transfer.controller.signal);
      const expected = finish ? finish.value.sha256 : 'sha256' in command ? command.sha256 : null;
      if ((finish && finish.value.kind !== 'finish') || hash !== expected) throw new Error('节点文件整体校验失败');
      transfer.controller.signal.throwIfAborted();
      if (await realpath(directory) !== directory || !sameIdentity(await this.currentTarget(target.path), target.existing)) throw new Error('目标文件在确认后已变化，请重新上传');
      if (target.existing) {
        await handle.chown(target.existing.uid, target.existing.gid);
        await handle.chmod(target.existing.mode & 0o7777);
      } else await handle.chmod(0o666 & ~process.umask());
      await handle.sync(); await handle.close(); handle = null;
      // Cancellation is checked immediately before commit. Rename is the commit boundary;
      // cancellation during the syscall never deletes the committed target.
      transfer.controller.signal.throwIfAborted(); transfer.committing = true;
      this.emit({ action: 'files.progress', id, offset: size, phase: 'committing' }, transfer.generation);
      await rename(tempPath, target.path);
      const parent = await open(directory, constants.O_RDONLY);
      try { await parent.sync(); } finally { await parent.close(); }
      delete this.registry[id]; this.saveRegistry();
      this.emit({ action: 'files.complete', id, sha256: hash }, transfer.generation);
      finish?.resolve({ sha256: hash, committed: true });
    } finally {
      await handle?.close().catch(() => undefined);
      // Registry removal is deferred until transfer ownership ends; failed deletes
      // remain registered and will be retried by the startup/periodic collector.
      if (!created) { delete this.registry[id]; this.saveRegistry(); }
    }
  }
  private async download(command: Extract<FileCommand, { action: 'files.download' | 'files.direct.download' }>, transfer: Transfer): Promise<void> {
    const { id, source, token } = command;
    const url = 'url' in command ? command.url : '';
    const size = fileSize(source.size);
    const handle = await open(filePath(source.path), constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    try {
      const info = await handle.stat();
      if (!info.isFile() || !sameIdentity(identity(info), source.identity)) throw new Error('源文件在开始下载前已变化');
      let offset = 0;
      while (offset < size) {
        transfer.controller.signal.throwIfAborted();
        const chunk = await readChunk(handle, offset, size);
        const checksum = sha256(chunk);
        if (transfer.direct) {
          const ack = await transfer.direct.send({ kind: 'chunk', offset, sha256: checksum }, transfer.controller.signal, chunk);
          if (ack.offset !== offset + chunk.length) throw new Error('直连下载确认位置无效');
          offset += chunk.length;
          transfer.direct.offset = offset;
        } else offset = await this.retry(async () => {
          // Query acknowledged offset on every retry, including a lost PUT response.
          const current = await this.responseJson(await this.request(url, token, transfer));
          if (!Number.isSafeInteger(current.offset) || current.offset! < offset || current.offset! > offset + chunk.length) throw Object.assign(new Error('暂存文件位置无效'), { permanent: true });
          if (current.offset === offset + chunk.length) return current.offset;
          if (current.offset !== offset) throw Object.assign(new Error('暂存文件位置不一致'), { permanent: true });
          const response = await this.request(`${url}/chunks/${offset}`, token, transfer,
            { method: 'PUT', body: chunk, headers: { 'Content-Type': 'application/octet-stream', 'X-Chunk-SHA256': checksum } });
          const result = await this.responseJson(response);
          if (result.offset !== offset + chunk.length) throw new Error('分片确认位置无效');
          return result.offset;
        }, transfer);
        this.emit({ action: 'files.progress', id, offset, phase: 'transferring' }, transfer.generation);
      }
      this.emit({ action: 'files.progress', id, offset: size, phase: 'verifying' }, transfer.generation);
      const hash = await hashFile(handle, size, transfer.controller.signal);
      if (!sameIdentity(identity(await handle.stat()), source.identity) || !sameIdentity(identity(await stat(source.path)), source.identity)) throw new Error('源文件在下载期间已变化，请停止修改后重试');
      if (transfer.direct) {
        const ack = await transfer.direct.send({ kind: 'finish', sha256: hash, size }, transfer.controller.signal);
        if (ack.sha256 !== hash) throw new Error('浏览器整体校验结果不一致');
      } else await this.retry(async () => {
        const response = await this.request(`${url}/finalize`, token, transfer,
          { method: 'POST', body: JSON.stringify({ sha256: hash }), headers: { 'Content-Type': 'application/json' } });
        await this.responseJson(response);
      }, transfer);
      this.emit({ action: 'files.complete', id, sha256: hash }, transfer.generation);
    } finally { await handle.close(); }
  }
  cancel(id: string): void {
    this.cancelled.add(id); if (this.cancelled.size > 1024) this.cancelled.delete(this.cancelled.values().next().value!);
    const transfer = this.transfers.get(id);
    if (transfer && !transfer.committing) transfer.controller.abort(new Error('文件任务已取消或连接已失联'));
  }
  get busy(): boolean { return this.transfers.size > 0 || this.deleting.size > 0; }
  reset(): void { for (const id of this.transfers.keys()) this.cancel(id); this.direct.reset(); }
  dispose(): void { clearInterval(this.timer); this.reset(); this.direct.dispose(); }
}
