import { NODE_FILE_DELETE_TIMEOUT_MS, type NodeCreatedDirectory, type NodeDirectory, type NodeFileDeleteRequest, type NodeFileDeleteResult, type NodeFileTaskView, type NodeUploadTarget, type NodeFileSignal, type NodeFileTransport, type TerminalSessionView } from '@controller-center/protocol';
import { API_URL, ApiError, api } from './api';
export interface ToolInfo { online: boolean; terminal: boolean; files: boolean; terminalWorkspace?: boolean; terminalSessions?: boolean }
export const toolInfo = (nodeId: string) => api<ToolInfo>(`/api/node-tools/nodes/${encodeURIComponent(nodeId)}/info`, { signal: AbortSignal.timeout(30_000) });
export function socketUrl(endpoint: string): string {
  const url = new URL(`${API_URL}${endpoint}`, window.location.href); url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'; return url.toString();
}
export const terminalSessionsPath = (nodeId: string) => `/api/node-tools/nodes/${encodeURIComponent(nodeId)}/terminal-sessions`;
export const listTerminalSessions = (nodeId: string, signal: AbortSignal) => api<{ sessions: TerminalSessionView[] }>(terminalSessionsPath(nodeId), { signal });
export function createTerminalSession(nodeId: string, body: { id: string; cols: number; rows: number; workspaceId: string | null; conversationId: string | null }, signal: AbortSignal) {
  return api<{ session: TerminalSessionView }>(terminalSessionsPath(nodeId), { method: 'POST', body: JSON.stringify(body), signal });
}
export function newTerminalId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 15) | 64;
  bytes[8] = (bytes[8]! & 63) | 128;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
export const createFilePage = (nodeId: string) => api<{ pageId: string; direct: boolean; mkdir?: boolean; deleteEntries?: boolean; stunUrls: string[] }>(`/api/node-tools/nodes/${encodeURIComponent(nodeId)}/pages`, { method: 'POST', signal: AbortSignal.timeout(30_000) });
export function nodeFilesPath(nodeId: string, filePath: string): string {
  return `/nodes/${encodeURIComponent(nodeId)}/files#${new URLSearchParams({ path: filePath })}`;
}
export class FilePageApi {
  private readonly controller = new AbortController();
  constructor(readonly id: string) {}
  private request<T>(endpoint: string, init?: RequestInit, timeout = 30_000): Promise<T> {
    const signals = [this.controller.signal, AbortSignal.timeout(timeout)];
    if (init?.signal) signals.push(init.signal);
    return api<T>(endpoint, { ...init, signal: AbortSignal.any(signals), headers: { ...init?.headers as Record<string, string>, 'X-Node-Page': this.id } });
  }
  list(path: string, cursor = 0, resolveFile = false, signal?: AbortSignal) {
    const query = new URLSearchParams({ path, cursor: String(cursor) });
    if (resolveFile) query.set('resolveFile', '1');
    return this.request<{ directory: NodeDirectory }>(`/api/node-tools/files/list?${query}`, { signal });
  }
  async openPath(value: string, signal: AbortSignal): Promise<NodeDirectory> {
    if (!value.trim()) return (await this.list('', 0, false, signal)).directory;
    const paths = nodePathCandidates(value);
    if (!paths.length) throw new Error('请输入节点上文件或目录的绝对路径');
    let originalError: unknown;
    for (const path of paths) {
      signal.throwIfAborted();
      try { return (await this.list(path, 0, true, signal)).directory; }
      catch (reason) {
        if (!(reason instanceof ApiError) || (reason.status !== 400 && reason.status !== 404)) throw reason;
        originalError ??= reason;
        // Older Agents only list directories. Confirm the exact file in its parent.
        if (/不是目录|ENOTDIR|not a directory/iu.test(reason.message) && !path.endsWith('/')) {
          const separator = path.lastIndexOf('/');
          const { directory } = await this.list(path.slice(0, separator) || '/', 0, false, signal);
          const name = path.slice(separator + 1);
          let page = directory;
          for (;;) {
            const file = page.entries.find(entry => entry.name === name);
            if (file?.type === 'file' || file?.linkType === 'file') return { ...directory, focusedFile: file };
            if (file || page.nextCursor === null) break;
            const cursor = page.nextCursor;
            page = (await this.list(directory.path, cursor, false, signal)).directory;
            if (page.nextCursor !== null && page.nextCursor <= cursor) throw new Error('目录分页位置无效，请重新读取目录');
          }
        }
      }
    }
    throw originalError;
  }
  mkdir(directory: string, name: string) {
    return this.request<NodeCreatedDirectory>('/api/node-tools/files/directories', { method: 'POST', body: JSON.stringify({ directory, name }) });
  }
  deleteEntries(request: NodeFileDeleteRequest) {
    return this.request<NodeFileDeleteResult>('/api/node-tools/files/delete', { method: 'POST', body: JSON.stringify(request) }, NODE_FILE_DELETE_TIMEOUT_MS + 5_000);
  }
  preflight(directory: string, files: File[]) { return this.request<{ planId: string; targets: NodeUploadTarget[] }>('/api/node-tools/files/preflight',
    { method: 'POST', body: JSON.stringify({ directory, files: files.map(({ name, size }) => ({ name, size })) }) }); }
  upload(planId: string, index: number, overwrite: boolean, signal?: AbortSignal, transport: NodeFileTransport = 'relay') { return this.request<{ task: NodeFileTaskView; token?: string }>('/api/node-tools/files/uploads', { method: 'POST', signal, body: JSON.stringify({ planId, index, overwrite, transport }) }); }
  download(path: string, requestId: string, signal?: AbortSignal, transport: NodeFileTransport = 'relay') { return this.request<{ task: NodeFileTaskView; token?: string }>('/api/node-tools/files/downloads', { method: 'POST', signal, body: JSON.stringify({ path, requestId, transport }) }); }
  directSignal(connectionId: string, signal: NodeFileSignal, abortSignal?: AbortSignal) { return this.request<{ token: string }>('/api/node-tools/files/direct/signal', { method: 'POST', signal: abortSignal, body: JSON.stringify({ connectionId, signal }) }); }
  directStatus(signal?: AbortSignal) { return this.request<{ ready: boolean; connectionId: string | null }>('/api/node-tools/files/direct', { signal }); }
  resume(id: string, signal: AbortSignal) { return this.request<{ task: NodeFileTaskView }>(`/api/node-tools/tasks/${id}/resume`, { method: 'POST', signal }); }
  saved(id: string, sha256: string, signal: AbortSignal) { return this.request<{ task: NodeFileTaskView }>(`/api/node-tools/tasks/${id}/saved`, { method: 'POST', signal, body: JSON.stringify({ sha256 }) }); }
  task(id: string, signal?: AbortSignal) { return this.request<{ task: NodeFileTaskView }>(`/api/node-tools/tasks/${id}`, { signal }); }
  chunk(id: string, offset: number, bytes: Uint8Array, hash: string, signal: AbortSignal) { return this.request<{ offset: number }>(`/api/node-tools/tasks/${id}/chunks/${offset}`,
    { method: 'PUT', body: bytes as BodyInit, signal, headers: { 'Content-Type': 'application/octet-stream', 'X-Chunk-SHA256': hash } }); }
  finalize(id: string, hash: string, signal?: AbortSignal) { return this.request<{ task: NodeFileTaskView }>(`/api/node-tools/tasks/${id}/finalize`, { method: 'POST', signal, body: JSON.stringify({ sha256: hash }) }); }
  cancel(id: string) { return this.request<{ task: NodeFileTaskView }>(`/api/node-tools/tasks/${id}`, { method: 'DELETE' }); }
  close() {
    this.controller.abort();
    return api<void>(`/api/node-tools/pages/${this.id}`, { method: 'DELETE', keepalive: true, signal: AbortSignal.timeout(30_000) });
  }
}
function nodePathCandidates(value: string): string[] {
  const input = value.trim();
  const wrapped = /^(?:(["'`])([\s\S]+)\1|“([\s\S]+)”|‘([\s\S]+)’)$/u.exec(input);
  let path = wrapped?.[2] ?? wrapped?.[3] ?? wrapped?.[4] ?? input;
  if (/^file:/iu.test(path)) {
    try {
      const url = new URL(path);
      if (url.hostname && url.hostname !== 'localhost') return [];
      path = decodeURIComponent(url.pathname);
    } catch { return []; }
  }
  const candidates = new Set([value, path]);
  // Try literal names first. A POSIX file can have a colon, percent sign, or backslash in its name.
  candidates.add(path.replace(/(?:#L[1-9]\d*(?:C[1-9]\d*)?|:[1-9]\d*(?::[1-9]\d*)?)$/u, ''));
  candidates.add(path.replace(/\\([\s"'`\\])/gu, '$1'));
  if (/%[\da-f]{2}/iu.test(path)) {
    try { candidates.add(decodeURIComponent(path)); } catch { /* Keep the literal form. */ }
  }
  return [...candidates].filter(candidate => candidate.startsWith('/') && !candidate.includes('\0'));
}
export function retryable(error: unknown): boolean {
  return error instanceof ApiError && (error.kind === 'network' || (error.status !== null && [408, 429, 502, 503, 504].includes(error.status)));
}
export function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => { window.clearTimeout(timer); signal.removeEventListener('abort', abort); reject(signal.reason); };
    const timer = window.setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, ms);
    signal.addEventListener('abort', abort, { once: true }); if (signal.aborted) abort();
  });
}
