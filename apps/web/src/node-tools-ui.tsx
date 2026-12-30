import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { NodeFileDeleteResult, NodeFileEntry, NodeFileTaskView, NodeFileTransport } from '@controller-center/protocol';
import { formatErrorMessage } from './api';

const iconPaths = {
  terminal: ['m5 7 5 5-5 5', 'M13 17h6'],
  folder: ['M3 7V5h6l2 2h10v13H3Z'],
  folderPlus: ['M3 7V5h6l2 2h10v13H3Z', 'M9 13h6m-3-3v6'],
  file: ['M6 3h8l4 4v14H6Z', 'M14 3v5h4', 'M9 12h6M9 16h6'],
  copy: ['M9 9h11v11H9Z', 'M15 9V4H4v11h5'],
  link: ['M10 13a4 4 0 0 0 6 .5l3-3a4 4 0 0 0-5.7-5.7l-1.7 1.7', 'M14 11a4 4 0 0 0-6-.5l-3 3a4 4 0 0 0 5.7 5.7l1.7-1.7'],
  trash: ['M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7'],
  upload: ['M12 16V3m-5 5 5-5 5 5', 'M4 16v5h16v-5'],
  download: ['M12 3v13m-5-5 5 5 5-5', 'M4 16v5h16v-5'],
  up: ['m6 12 6-6 6 6', 'M12 6v14'],
  refresh: ['M20 7v5h-5', 'M20 12a8 8 0 1 0-2 6'],
  search: ['M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z', 'm21 21-4.35-4.35'],
  wrench: ['M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94Z'],
  arrow: ['M4 12h16m-6-6 6 6-6 6'],
  close: ['m6 6 12 12M6 18 18 6'],
  expand: ['M8 3H3v5M16 3h5v5M21 16v5h-5M3 16v5h5'],
  open: ['M14 4h6v6m0-6-9 9', 'M10 5H5v14h14v-5'],
  collapse: ['M3 8h5V3M21 8h-5V3M16 21v-5h5M8 21v-5H3'],
  info: ['M12 11v6', 'M12 7h.01'],
  warning: ['M12 3 2 21h20Z', 'M12 9v5m0 3h.01'],
  check: ['m5 12 4 4L19 6'],
  back: ['M20 12H4m6-6-6 6 6 6'],
  appearance: ['M20.2 15a8.3 8.3 0 0 1-11.3-11A8.5 8.5 0 1 0 20.2 15Z'],
  sun: ['M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z', 'M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4 19 5'],
} as const;
export function ToolIcon({ name, className = '' }: { name: keyof typeof iconPaths; className?: string }) {
  return <svg className={`node-tool-icon ${className}`} width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {name === 'info' && <circle cx="12" cy="12" r="9" />}{iconPaths[name].map((d) => <path d={d} key={d} />)}
  </svg>;
}
export function sizeText(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 ** 2) return `${(size / 1024).toFixed(1)} KiB`;
  if (size < 1024 ** 3) return `${(size / 1024 ** 2).toFixed(1)} MiB`;
  return `${(size / 1024 ** 3).toFixed(2)} GiB`;
}
export function progressBytes(task: NodeFileTaskView): number {
  if (task.transport === 'direct') return task.agentOffset;
  return task.direction === 'upload' && (task.phase === 'node-upload' || task.phase === 'committing') ? task.agentOffset : task.offset;
}
export interface TransferRow {
  key: string; name: string; direction: 'upload' | 'download'; size: number; controller: AbortController;
  message: string; error: string; requested: boolean; task?: NodeFileTaskView;
  saveToFile?: boolean; saving?: boolean; browserSaved?: boolean;
  transport?: NodeFileTransport; directFailure?: boolean; retrying?: boolean;
  queuedAt: number; startedAt?: number; finishedAt?: number; progressAt?: number; speed?: number;
  measurement?: { at: number; offset: number; phase: NodeFileTaskView['phase'] };
}
const ended = new Set(['completed', 'failed', 'cancelled']);
export const transferFinished = (row: TransferRow) => !row.retrying
  && Boolean(row.error || row.message === '已取消' || row.browserSaved || ended.has(row.task?.status || ''));

export function FileConfirmDialog({ title, onCancel, children, actions, pending = false, className, titleIcon }: {
  title: string; onCancel: () => void; children: ReactNode; actions: ReactNode; pending?: boolean; className?: string; titleIcon?: keyof typeof iconPaths;
}) {
  const dialog = useRef<HTMLDialogElement>(null); const titleId = useId();
  useEffect(() => { const element = dialog.current; element?.showModal(); element?.querySelector<HTMLElement>('input:enabled, footer button:enabled')?.focus(); return () => element?.close(); }, []);
  return <dialog className={className ? `node-file-confirm-dialog ${className}` : 'node-file-confirm-dialog'} ref={dialog} aria-labelledby={titleId} onCancel={event => { event.preventDefault(); if (!pending) onCancel(); }}>
    <header><h2 id={titleId}>{titleIcon && <span className="node-dialog-title-icon"><ToolIcon name={titleIcon} /></span>}{title}</h2><button type="button" className="node-tool-button node-tool-button-ghost node-tool-button-icon" aria-label="关闭确认窗口" disabled={pending} onClick={onCancel}><ToolIcon name="close" /></button></header>
    <div className="node-file-confirm-content">{children}</div><footer>{actions}</footer>
  </dialog>;
}

export function CreateDirectoryDialog({ directory, onCancel, onCreate }: {
  directory: string; onCancel: () => void; onCreate: (name: string) => Promise<void>;
}) {
  const formId = useId();
  const [name, setName] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  return <FileConfirmDialog title="新建文件夹" onCancel={onCancel} pending={pending} actions={<>
    <button type="button" className="node-tool-button" disabled={pending} onClick={onCancel}>取消</button>
    <button type="submit" className="node-tool-button node-tool-button-primary" form={formId} disabled={pending || !name}>{pending ? '正在创建…' : '创建'}</button>
  </>}>
    <p className="node-create-directory-path" title={directory}>{directory}</p>
    <form id={formId} className="node-create-directory-form" onSubmit={async event => {
      event.preventDefault();
      if (pending) return;
      setPending(true); setError('');
      try { await onCreate(name); }
      catch (reason) { setError(formatErrorMessage(reason, '创建文件夹')); }
      finally { setPending(false); }
    }}>
      <label>文件夹名称<input value={name} onChange={event => setName(event.target.value)} required disabled={pending} maxLength={255} /></label>
      {error && <p role="alert" className="node-tools-error">{error}</p>}
    </form>
  </FileConfirmDialog>;
}

export function DeleteEntriesDialog({ directory, entries, onClose, onDelete }: {
  directory: string; entries: readonly NodeFileEntry[]; onClose: () => void; onDelete: () => Promise<NodeFileDeleteResult>;
}) {
  const deleting = useRef(false);
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<NodeFileDeleteResult | null>(null);
  const [error, setError] = useState('');
  const finished = Boolean(result || error);

  async function submit() {
    if (deleting.current || finished) return;
    deleting.current = true;
    setPending(true);
    try {
      const response = await onDelete();
      if (response.failed.length) setResult(response);
      else onClose();
    } catch (reason) {
      setError(formatErrorMessage(reason, '删除所选项目'));
    } finally {
      deleting.current = false;
      setPending(false);
    }
  }

  return <FileConfirmDialog title={finished ? '删除结果' : '确认删除'} titleIcon="trash" onCancel={onClose} pending={pending} actions={<>
    <button type="button" autoFocus className="node-tool-button" disabled={pending} onClick={onClose}>{finished ? '关闭' : '取消'}</button>
    {!finished && <button type="button" className="node-tool-button node-tool-button-danger" disabled={pending}
      onClick={() => void submit()}>{pending ? '正在删除…' : '确认删除'}</button>}
  </>}>
    {result ? <>
      <p role="alert">已删除 {result.deleted.length} 项，{result.failed.length} 项未能完整删除。请查看目录中的剩余内容。</p>
      <ul>{result.failed.map(item => <li key={item.name}><bdi>{item.name}</bdi> · {item.error}</li>)}</ul>
    </> : error ? <>
      <p role="alert">{error}</p>
      <p>请刷新目录确认实际结果后再重试。</p>
    </> : <>
      <p>将永久删除以下 {entries.length} 项。{entries.some(entry => entry.type === 'directory') && '选中的文件夹及其中的全部内容都会被删除。'}</p>
      <p className="node-create-directory-path" title={directory}>{directory}</p>
      <ul>{entries.map(entry => <li key={entry.path}><bdi>{entry.name}</bdi>{entry.type === 'directory' ? ' · 文件夹' : entry.type === 'symlink' ? ' · 软链接' : ''}</li>)}</ul>
      {entries.some(entry => entry.type === 'symlink') && <p className="node-delete-link-note">选中的软链接仅删除链接本身。</p>}
    </>}
  </FileConfirmDialog>;
}
const phaseLabels: Record<NodeFileTaskView['phase'], string> = {
  'browser-upload': '电脑 → 服务器', 'node-upload': '服务器 → 节点', 'node-download': '节点 → 服务器',
  verifying: '文件校验', committing: '节点文件提交', ready: '服务器准备完成', completed: '节点写入完成',
};
function elapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
}
function CopyTaskId({ id }: { id: string }) {
  const [message, setMessage] = useState('复制编号');
  return <button type="button" className="node-tool-text-button" onClick={() => {
    if (!navigator.clipboard) { setMessage('请选中编号复制'); return; }
    void navigator.clipboard.writeText(id).then(() => setMessage('已复制')).catch(() => setMessage('请选中编号复制'));
  }}>{message}</button>;
}
export function TransferPanel({ rows, onCancel, onDownload, onConfirmSaved, onLocate, onRetry, onClearFinished }: {
  rows: TransferRow[]; onCancel: (row: TransferRow) => void; onDownload: (key: string, id: string) => void;
  onConfirmSaved: (key: string) => void; onLocate: (path: string) => void;
  onRetry?: (row: TransferRow, transport: NodeFileTransport) => void;
  onClearFinished?: () => void;
}) {
  const pending = rows.filter(row => !transferFinished(row));
  const transferring = pending.some(row => row.task?.status !== 'ready' || row.saveToFile);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!transferring) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [transferring]);
  return <aside className="node-file-transfer-panel" aria-label="传输面板">
    <header className="node-panel-heading"><div><h2>传输</h2><span>{pending.length ? `${pending.length} 项待完成` : rows.length ? `${rows.length} 项记录` : '本页任务'}</span></div>
      <div className="node-transfer-header-actions">{transferring && <span className="node-transfer-live-dot" aria-hidden="true" />}{onClearFinished && rows.some(transferFinished) && <button type="button" className="node-tool-text-button" onClick={onClearFinished}>清理已结束</button>}</div></header>
    <div className="node-file-transfers-list">
      {!rows.length ? <div className="node-transfers-empty"><span><ToolIcon name="upload" /></span><strong>还没有传输任务</strong><p>上传文件，或选择节点文件后下载。</p><small>进度和结果会显示在这里</small></div> : rows.map((row) => {
        const task = row.task; const size = task?.size ?? row.size;
        const bytes = task ? progressBytes(task) : 0;
        const finished = row.finishedAt || now;
        const failed = Boolean(row.error || task?.status === 'failed');
        const cancelled = row.message === '已取消' || task?.status === 'cancelled';
        const ready = task?.status === 'ready';
        const browserDownload = ready && !row.saveToFile;
        const completed = Boolean(row.browserSaved || task?.status === 'completed');
        const queued = !row.startedAt && !transferFinished(row);
        const working = !transferFinished(row) && !browserDownload && !queued;
        const indeterminate = working && (row.retrying || row.saving || !task || bytes === 0 || bytes >= size
          || ready || task.status === 'verifying' || task.status === 'committing');
        const percent = completed ? 100 : size ? Math.min(100, Math.floor(bytes / size * 100)) : 0;
        const state = failed ? 'failed' : cancelled ? 'cancelled' : completed ? 'done' : browserDownload ? 'pending' : 'active';
        const badge = row.retrying ? '重新准备中' : failed ? '失败' : cancelled ? '已取消' : completed ? '已完成'
          : browserDownload ? row.requested ? '待确认保存' : '等待保存' : queued ? '排队中'
          : row.saving || ready ? '保存中' : task?.phase === 'verifying' ? '校验中' : task?.phase === 'committing' ? '提交中'
          : row.direction === 'download' ? task?.transport === 'direct' ? '下载中' : '准备中' : '上传中';
        const waiting = working && row.startedAt && now - (row.progressAt || row.startedAt) > 15_000;
        return <article className="node-transfer-card" key={row.key} data-state={state}>
          <div className="node-transfer-title"><span className="node-transfer-direction"><ToolIcon name={row.direction} /></span><strong title={row.name}>{row.name}</strong><span className="node-transfer-badge">{badge}</span></div>
          <div className="node-transfer-meta"><span>{row.direction === 'upload' ? '上传' : '下载'}{row.transport ? ` · ${row.transport === 'direct' ? '直连' : '中转'}` : ''}</span><span>{sizeText(size)}</span></div>
          <p className="node-transfer-message" role="status">{row.message}</p>
          {(!browserDownload || completed) && <>
            <div className="node-transfer-progress" role="progressbar" aria-label={`${row.name} ${row.direction === 'download' ? '下载' : '上传'}进度`}
              aria-valuenow={indeterminate ? undefined : percent} aria-valuetext={indeterminate ? row.message : undefined}
              data-animating={working} data-indeterminate={Boolean(indeterminate)}><i style={indeterminate ? undefined : { width: `${percent}%` }} /></div>
            <div className="node-transfer-numbers"><span>{sizeText(completed ? size : bytes)} / {sizeText(size)}</span>
              {!cancelled && !failed && !queued && !indeterminate && <span>{percent}%</span>}</div>
          </>}
          {row.startedAt && <p className="node-transfer-timing">{browserDownload && !completed ? '准备耗时' : '已用时'} {elapsed(finished - row.startedAt)}{row.speed && size > 1024 ** 2 && task?.status === 'transferring' ? ` · ${sizeText(row.speed)}/秒` : ''}</p>}
          {waiting && <p className="node-transfer-waiting">仍在等待新的进度，已等待 {elapsed(now - (row.progressAt || row.startedAt!))}。可以查看详情或取消。</p>}
          {row.error && <p role="alert" className="node-tools-error">{row.error}</p>}
          {task && <details className="node-transfer-details"><summary>任务详情</summary><dl><dt>传输方式</dt><dd>{task.transport === 'direct' ? '直连' : '中转'}</dd><dt>节点路径</dt><dd>{task.path}</dd><dt>任务编号</dt><dd><code>{task.id}</code><CopyTaskId id={task.id} /></dd><dt>当前阶段</dt><dd>{row.browserSaved ? '已手动确认保存' : completed && row.direction === 'download' ? '本地保存完成' : row.saving ? '正在提交本地文件' : browserDownload && row.requested ? '由浏览器下载列表管理' : task.transport === 'direct' && task.phase === 'node-download' ? '节点 → 电脑' : task.transport === 'direct' && task.phase === 'node-upload' ? '电脑 → 节点' : phaseLabels[task.phase]}</dd><dt>{task.transport === 'direct' ? '接收端确认' : '服务器确认'}</dt><dd>{sizeText(task.offset)} / {sizeText(task.size)}</dd></dl></details>}
          <div className="node-transfer-actions">
            {row.directFailure && onRetry && <><button type="button" className="node-tool-button" onClick={() => onRetry(row, 'direct')}>重试直连</button><button type="button" className="node-tool-button" onClick={() => onRetry(row, 'relay')}>改用中转</button><button type="button" className="node-tool-text-button" onClick={() => onCancel(row)}>取消</button></>}
            {completed && row.direction === 'upload' && task && <button type="button" className="node-tool-button" onClick={() => onLocate(task.path)}><ToolIcon name="search" />定位文件</button>}
            {browserDownload && !failed && !cancelled && <>
              {row.requested && !completed && <button type="button" className="node-tool-button" onClick={() => onConfirmSaved(row.key)}>我已确认保存</button>}
              <button type="button" className="node-tool-button node-tool-button-primary" onClick={() => onDownload(row.key, task.id)}><ToolIcon name="download" />{row.requested ? '再次下载' : '保存到电脑'}</button>
            </>}
            {!transferFinished(row) && !row.retrying && <button type="button" className="node-tool-text-button" onClick={() => onCancel(row)}>{browserDownload ? '取消下载' : '取消'}</button>}
          </div>
        </article>;
      })}
    </div>
    <footer className="node-transfer-footer"><span>传输期间请保持本页打开</span><details><summary>传输说明</summary><p>关闭或刷新本页可能中断传输。浏览器接管的下载请在浏览器下载列表确认保存结果。直连失败后可以确认改用中转，从头传输。</p></details></footer>
  </aside>;
}
