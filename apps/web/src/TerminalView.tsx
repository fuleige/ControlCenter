import { useEffect, useLayoutEffect, useRef, useState, type PointerEventHandler } from 'react';
import type { ITheme, Terminal as XtermTerminal } from '@xterm/xterm';
import type { NodeToolEvent, TerminalSessionInfo } from '@controller-center/protocol';
import { formatErrorMessage } from './api';
import { createTerminalSession, newTerminalId, socketUrl, terminalSessionsPath } from './node-tools-api';
import { FileConfirmDialog, ToolIcon } from './node-tools-ui';
import { BackLayer, useBackLayer } from './back-navigation';
import { getTerminalTheme, useTerminalTheme, type Theme } from './theme';
import './node-tools.css';

const terminalThemes: Record<Theme, ITheme> = {
  dark: {
    background: '#101318', foreground: '#e6edf3', cursor: '#e6edf3', cursorAccent: '#101318',
    selectionBackground: '#294a72', selectionInactiveBackground: '#273649',
    black: '#101318', red: '#ff818b', green: '#7bd49a', yellow: '#e9c271', blue: '#76adfb', magenta: '#d6a3ef', cyan: '#78d1dc', white: '#d4dce6',
    brightBlack: '#8693a4', brightRed: '#ffa1aa', brightGreen: '#a4e5b2', brightYellow: '#ffe094', brightBlue: '#9fc6ff', brightMagenta: '#e8c1fb', brightCyan: '#a2e4eb', brightWhite: '#f6f8fc',
  },
  light: {
    background: '#f7f9fc', foreground: '#1d2939', cursor: '#1d2939', cursorAccent: '#f7f9fc',
    selectionBackground: '#cfe0ff', selectionInactiveBackground: '#e0e7f2',
    black: '#1d2939', red: '#a82232', green: '#086442', yellow: '#80570a', blue: '#1f59b9', magenta: '#873e99', cyan: '#146477', white: '#d6dfeb',
    brightBlack: '#59687c', brightRed: '#bb2937', brightGreen: '#097444', brightYellow: '#886302', brightBlue: '#2464cb', brightMagenta: '#9148a0', brightCyan: '#087083', brightWhite: '#fff',
  },
};

function clipboardFailureReason(reason: unknown, operation: 'readText' | 'writeText'): string {
  const action = operation === 'readText' ? '粘贴' : '复制';
  if (!window.isSecureContext) return '当前页面不是安全环境，请使用 HTTPS 打开';
  if (!navigator.clipboard?.[operation]) return '当前页面无法访问剪贴板接口';
  if (!document.hasFocus()) return `页面未处于前台，请切回终端后${action === '复制' ? '重新选择' : '重试'}`;
  if (reason instanceof Error && reason.name === 'NotAllowedError') return `浏览器未允许${operation === 'readText' ? '读取' : '写入'}剪贴板，请检查网站的剪贴板权限`;
  if (reason instanceof Error && reason.name === 'AbortError') return `${action}操作被取消，请${action === '复制' ? '重新选择' : '重试'}`;
  const detail = reason instanceof Error ? reason.message : typeof reason === 'string' ? reason : '';
  return detail.trim().slice(0, 180) || '浏览器未提供具体错误原因';
}
interface Props {
  nodeId: string;
  name: string;
  workspaceId: string | null;
  workspaceUnsupported?: boolean;
  managed?: {
    sessionId?: string | null;
    requestId?: string;
    conversationId?: string;
    onOpen?: (requestId: string) => void;
    onSession?: (id: string) => void;
    onExit?: () => void;
  };
  onDragHeader?: PointerEventHandler<HTMLElement>;
  onHide?: () => void;
  onOpenPage?: (id: string) => void;
  onNew?: () => void;
}
type BrowserTerminalEvent = NodeToolEvent
  | { action: 'terminal.session.connected'; session: TerminalSessionInfo }
  | { action: 'terminal.session.busy' }
  | { action: 'terminal.session.unavailable'; message: string };

export default function TerminalView({ nodeId, name, workspaceId, workspaceUnsupported, managed, onDragHeader, onHide, onOpenPage, onNew }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const actions = useRef<{ close(): void; reconnect(takeover: boolean): void } | null>(null);
  const callbacks = useRef(managed);
  callbacks.current = managed;
  const retained = Boolean(managed);
  const initialId = managed?.sessionId;
  const conversationId = managed?.conversationId ?? null;
  const [requestId] = useState(() => managed?.requestId ?? newTerminalId());
  const [sessionId, setSessionId] = useState(initialId ?? null);
  const [reconnect, setReconnect] = useState<'retry' | 'takeover' | null>(null);
  const [controlling, setControlling] = useState(false);
  const [showEndConfirm, setShowEndConfirm] = useState(false);
  useBackLayer(showEndConfirm, () => setShowEndConfirm(false), BackLayer.dialog);
  const terminalInstance = useRef<XtermTerminal | null>(null); const terminalEnded = useRef(false);
  const theme = useTerminalTheme();
  useLayoutEffect(() => {
    if (terminalInstance.current) terminalInstance.current.options.theme = terminalThemes[theme];
  }, [theme]);
  const fullscreenRequestId = useRef(0);
  const copyAnchor = useRef<{ x: number; y: number } | null>(null);
  const copyToast = useRef<HTMLParagraphElement>(null);
  const keyboard = (navigator as Navigator & { keyboard?: { lock(keys: string[]): Promise<void>; unlock(): void } }).keyboard;
  const [status, setStatus] = useState('正在启动终端…'); const [user, setUser] = useState(''); const [cwd, setCwd] = useState(''); const [ended, setEnded] = useState(false);
  const [fullscreen, setFullscreen] = useState(false); const [screenError, setScreenError] = useState('');
  const [copyNotice, setCopyNotice] = useState<{ success: boolean; message: string; anchor: { x: number; y: number } } | null>(null);
  const [workspaceNotice, setWorkspaceNotice] = useState(workspaceUnsupported);
  useEffect(() => {
    if (!workspaceNotice) return;
    const timer = window.setTimeout(() => setWorkspaceNotice(false), 10_000);
    return () => window.clearTimeout(timer);
  }, [workspaceNotice]);
  useEffect(() => {
    if (!copyNotice) return;
    const timer = window.setTimeout(() => setCopyNotice(null), copyNotice.success ? 1000 : 6000);
    return () => window.clearTimeout(timer);
  }, [copyNotice]);
  useLayoutEffect(() => {
    const toast = copyToast.current;
    const screen = container.current?.closest<HTMLElement>('.terminal-page');
    if (!copyNotice || !toast || !screen) return;
    const position = () => {
      const bounds = screen.getBoundingClientRect();
      const x = copyNotice.anchor.x - bounds.left; const y = copyNotice.anchor.y - bounds.top;
      toast.style.left = `${Math.max(10, Math.min(x + 14, bounds.width - toast.offsetWidth - 10))}px`;
      const below = y + 18;
      const top = below + toast.offsetHeight <= bounds.height - 10 ? below : y - toast.offsetHeight - 14;
      toast.style.top = `${Math.max(48, Math.min(top, bounds.height - toast.offsetHeight - 10))}px`;
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(screen);
    return () => observer.disconnect();
  }, [copyNotice]);
  useEffect(() => {
    const changed = () => {
      const isFullscreen = document.fullscreenElement === container.current?.closest('.terminal-page');
      setFullscreen(isFullscreen);
      if (!isFullscreen) { fullscreenRequestId.current++; keyboard?.unlock(); }
      if (!terminalEnded.current) terminalInstance.current?.focus();
    };
    document.addEventListener('fullscreenchange', changed);
    return () => { fullscreenRequestId.current++; document.removeEventListener('fullscreenchange', changed); keyboard?.unlock(); };
  }, [keyboard]);
  async function toggleFullscreen() {
    const requestId = ++fullscreenRequestId.current;
    setScreenError('');
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else {
        const screen = container.current?.closest<HTMLElement>('.terminal-page');
        if (!screen) return;
        // Request the lock before fullscreen consumes the click's user activation.
        const canLock = !terminalEnded.current && (!retained || controlling);
        const lock = canLock && keyboard
          ? keyboard.lock(['Escape', 'KeyW']).then(() => true, () => false)
          : Promise.resolve(false);
        await screen.requestFullscreen();
        const locked = await lock;
        if (requestId !== fullscreenRequestId.current) return;
        if (document.fullscreenElement !== screen || terminalEnded.current) keyboard?.unlock();
        else if (canLock && !locked) setScreenError('键盘锁定失败，Esc 仍会退出全屏');
      }
    } catch {
      if (requestId !== fullscreenRequestId.current) return;
      keyboard?.unlock(); setScreenError('无法进入全屏，请检查浏览器权限');
    } finally {
      if (requestId === fullscreenRequestId.current && !terminalEnded.current) terminalInstance.current?.focus();
    }
  }
  function closeTerminal() {
    if (conversationId) { setShowEndConfirm(true); return; }
    if (retained && !window.confirm('结束这个终端及其中运行的 Shell？')) return;
    actions.current?.close();
  }
  function finishTerminal(reason: string | ((current: string) => string)) {
    terminalEnded.current = true; setEnded(true); setStatus(reason);
    fullscreenRequestId.current++;
    keyboard?.unlock();
    const terminal = terminalInstance.current;
    if (terminal) {
      terminal.options.disableStdin = true; terminal.options.cursorBlink = false; terminal.options.cursorInactiveStyle = 'none';
      // Hide the cursor after pending output is consumed, including after clicking the read-only screen.
      terminal.write('\x1b[?25l');
      terminal.blur();
    }
  }
  useEffect(() => {
    let active = true; let dispose: (() => void) | null = null;
    const abort = new AbortController();
    void Promise.all([import('@xterm/xterm'), import('@xterm/addon-fit'), import('@xterm/xterm/css/xterm.css')]).then(([{ Terminal }, { FitAddon }]) => {
      if (!active || terminalEnded.current || !container.current) return;
      const screen = container.current;
      const terminal = new Terminal({ cursorBlink: true, rightClickSelectsWord: false, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: 14, scrollback: 3000,
        minimumContrastRatio: 4.5, theme: terminalThemes[getTerminalTheme()] });
      const fit = new FitAddon(); terminal.loadAddon(fit); terminal.open(screen); fit.fit(); terminal.focus();
      terminalInstance.current = terminal;
      let socket: WebSocket | null = null;
      let attachmentId: string | null = null;
      let liveId = initialId ?? null;
      let connecting = false;
      let opened = false;
      const size = () => ({ cols: Math.max(2, Math.min(500, terminal.cols)), rows: Math.max(2, Math.min(500, terminal.rows)) });
      const send = (value: Record<string, unknown>) => {
        if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ ...(retained && attachmentId ? { attachmentId } : {}), ...value }));
      };
      const setWritable = (value: boolean) => {
        opened = value;
        if (retained) {
          setControlling(value); terminal.options.disableStdin = !value; terminal.options.cursorBlink = value;
          if (!value && document.fullscreenElement === screen.closest('.terminal-page')) { fullscreenRequestId.current++; keyboard?.unlock(); }
        }
      };
      setWritable(false);
      const messageReceived = (connection: WebSocket, message: MessageEvent) => {
        if (!active || socket !== connection || terminalEnded.current) return;
        try {
          const event = JSON.parse(message.data) as BrowserTerminalEvent;
          if (event.action === 'terminal.opened') { opened = true; setUser(event.user); setCwd(event.cwd); setStatus('已连接'); }
          else if (event.action === 'terminal.output') terminal.write(event.data, () => { if (active) send({ action: 'ack', bytes: event.bytes }); });
          else if (event.action === 'terminal.exit') { opened = false; finishTerminal(event.reason); }
          else if (event.action === 'terminal.error') { opened = false; finishTerminal(event.error); }
          else if (event.action === 'terminal.session.connected') {
            setUser(event.session.user); setCwd(event.session.cwd); send({ action: 'attach' });
          } else if (event.action === 'terminal.session.busy') {
            attachmentId = null; setWritable(false); setReconnect('takeover'); setStatus('另一个窗口正在操作');
          } else if (event.action === 'terminal.session.screen') {
            attachmentId = event.attachmentId; setWritable(false); setReconnect(null); setStatus('正在恢复终端…');
            // This is a new reset boundary. Drain any writes from an earlier attachment before applying it.
            terminal.write('', () => {
              if (!active || socket !== connection) return;
              terminal.reset(); terminal.resize(event.cols, event.rows);
            });
          } else if (event.action === 'terminal.session.output') {
            if (attachmentId !== event.attachmentId) return;
            terminal.write(event.data, () => {
              if (active && socket === connection && attachmentId === event.attachmentId) send({ action: 'ack', bytes: event.bytes });
            });
          } else if (event.action === 'terminal.session.attached') {
            terminal.write('', () => {
              if (!active || terminalEnded.current || socket !== connection || attachmentId !== event.attachmentId) return;
              setWritable(true); setStatus('已连接'); setReconnect(null);
              fit.fit(); send({ action: 'resize', ...size() }); terminal.focus();
            });
          } else if (event.action === 'terminal.session.exit') {
            setWritable(false); setReconnect(null); finishTerminal(event.reason);
            callbacks.current?.onExit?.();
          } else if (event.action === 'terminal.session.unavailable') setStatus(event.message);
        } catch { setStatus('终端消息无效，连接已结束'); connection.close(); }
      };
      const connect = async () => {
        if (!active || connecting || terminalEnded.current) return;
        connecting = true; setReconnect(null); setStatus(liveId ? '正在接入终端…' : '正在启动终端…');
        try {
          if (retained && !liveId) {
            callbacks.current?.onOpen?.(requestId);
            const { session } = await createTerminalSession(nodeId, { id: requestId, ...size(), workspaceId, conversationId }, abort.signal);
            if (!active) return;
            liveId = session.id;
            setSessionId(liveId); callbacks.current?.onSession?.(liveId);
          }
          const endpoint = retained ? `${terminalSessionsPath(nodeId)}/${encodeURIComponent(liveId!)}/connect` : `/api/node-tools/nodes/${encodeURIComponent(nodeId)}/terminal`;
          const connection = new WebSocket(socketUrl(endpoint)); socket = connection;
          connection.onopen = () => { if (!retained) send({ action: 'open', ...size(), ...(workspaceId ? { workspaceId } : {}) }); };
          connection.onmessage = (message) => messageReceived(connection, message);
          connection.onclose = (event) => {
            if (!active || socket !== connection || terminalEnded.current) return;
            attachmentId = null; setWritable(false);
            if (retained) { setReconnect('retry'); setStatus(event.reason || '终端连接已断开，可以重新接入'); }
            else finishTerminal((current) => current === '已连接' || current === '正在启动终端…' ? '终端连接已结束，无法重新接回' : current);
          };
          connection.onerror = () => { if (active && socket === connection) setStatus('无法建立终端连接，请检查节点状态、登录状态及网络'); };
        } catch (reason) {
          if (active) { setStatus(formatErrorMessage(reason, '接入终端')); setReconnect('retry'); }
        } finally { connecting = false; }
      };
      actions.current = {
        close: () => {
          if (retained) { if (opened) send({ action: 'close' }); }
          else { send({ action: 'close' }); socket?.close(); finishTerminal('终端已关闭'); }
        },
        reconnect: (takeover) => {
          if (takeover && socket?.readyState === WebSocket.OPEN) {
            setReconnect(null); setStatus('正在接管终端…'); send({ action: 'attach', takeover: true });
          } else void connect();
        },
      };
      void connect();
      const input = terminal.onData((data) => {
        if (!opened || terminalEnded.current) return;
        // Split large pastes without splitting a Unicode code point.
        for (let index = 0; index < data.length;) {
          let end = Math.min(index + 8192, data.length);
          if (end < data.length && /[\uD800-\uDBFF]/u.test(data[end - 1]!)) end--;
          send({ action: 'input', data: data.slice(index, end) }); index = end;
        }
      });
      let copyRequestId = 0;
      const selection = terminal.onSelectionChange(async () => {
        const text = terminal.getSelection();
        if (!text) return;
        const requestId = ++copyRequestId;
        const bounds = container.current!.getBoundingClientRect();
        const anchor = copyAnchor.current ?? { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 };
        let notice: { success: boolean; message: string };
        try {
          await navigator.clipboard.writeText(text);
          notice = { success: true, message: '复制成功' };
        } catch (reason) {
          notice = { success: false, message: `复制失败：${clipboardFailureReason(reason, 'writeText')}。可使用 Shift + 右键菜单复制。` };
        }
        if (active && requestId === copyRequestId) setCopyNotice({ ...notice, anchor });
      });
      let pastePending = false;
      const pasteFromClipboard = async (event: MouseEvent) => {
        if (event.shiftKey || event.button !== 2 || !opened || terminalEnded.current || !navigator.clipboard?.readText) return;
        event.preventDefault();
        event.stopPropagation();
        if (pastePending) return;
        pastePending = true;
        const anchor = { x: event.clientX, y: event.clientY };
        try {
          const text = await navigator.clipboard.readText();
          if (!text || !active || !opened || terminalEnded.current || socket?.readyState !== WebSocket.OPEN) return;
          terminal.focus();
          terminal.paste(text);
        } catch (reason) {
          if (active && opened && !terminalEnded.current) setCopyNotice({ success: false, anchor, message: `粘贴失败：${clipboardFailureReason(reason, 'readText')}。可使用系统粘贴快捷键。` });
        } finally {
          pastePending = false;
        }
      };
      screen.addEventListener('contextmenu', pasteFromClipboard, true);
      const resize = new ResizeObserver(() => { try { if (!retained || opened) fit.fit(); if (opened && !terminalEnded.current) send({ action: 'resize', ...size() }); } catch { /* disposed */ } });
      resize.observe(screen);
      const close = () => { fullscreenRequestId.current++; keyboard?.unlock(); if (!retained) send({ action: 'close' }); socket?.close(); };
      const confirmLeaving = (event: BeforeUnloadEvent) => {
        if (!opened || terminalEnded.current) return;
        event.preventDefault(); event.returnValue = true;
      };
      if (!retained) window.addEventListener('beforeunload', confirmLeaving);
      window.addEventListener('pagehide', close);
      dispose = () => { screen.removeEventListener('contextmenu', pasteFromClipboard, true); window.removeEventListener('beforeunload', confirmLeaving); window.removeEventListener('pagehide', close); close(); resize.disconnect(); input.dispose(); selection.dispose(); terminal.dispose(); terminalInstance.current = null; actions.current = null; };
    }).catch((reason) => { if (active) finishTerminal(formatErrorMessage(reason, '加载终端')); });
    return () => { active = false; abort.abort(); dispose?.(); };
  }, [nodeId, keyboard, workspaceId, retained, initialId, conversationId, requestId]);
  return <><header className="node-terminal-toolbar" onPointerDown={onDragHeader}>
    <div className="node-terminal-identity"><ToolIcon name="terminal" /><h1 title={name}>{name}</h1>{user && <span className="node-terminal-user" title="Agent 系统用户">{user}</span>}{cwd && <span className="node-terminal-cwd" title={`启动目录：${cwd}`}><bdi dir="ltr">{cwd}</bdi></span>}</div>
    <span role="status" title={status} data-state={ended ? 'ended' : status === '已连接' ? 'online' : 'connecting'} className={`node-tool-connection ${ended ? 'node-tool-ended' : ''}`}><i aria-hidden="true" />{status}</span>
    <div className="node-terminal-controls">
      <details className="node-tool-info"><summary aria-label="终端信息" title="启动目录与使用说明"><ToolIcon name="info" /></summary><div className="node-tool-info-popover"><strong>终端信息</strong><dl><dt>系统用户</dt><dd>{user || '等待节点确认'}</dd><dt>启动目录</dt><dd>{cwd || '等待节点确认'}</dd></dl><p>右键粘贴剪贴板文本，Shift + 右键打开浏览器菜单。</p><p>全屏时可将 Ctrl+W、Esc 交给支持键盘锁定的浏览器终端。</p>{retained ? <p>关页或收起后可以从「终端操作」重新接回。点击「结束终端」或在 Shell 中输入 exit 可结束会话。</p> : <><p>终端运行期间，关闭标签页、刷新或跳转会要求浏览器确认；选择取消后可继续使用终端。</p><p>关闭、刷新或断线后终端结束，无法接回；请先保存编辑内容。终端使用上述系统用户的正常 Shell 权限。</p></>}</div></details>
      {reconnect && <button type="button" className="node-tool-button" onClick={() => actions.current?.reconnect(reconnect === 'takeover')}>{reconnect === 'takeover' ? '接管输入' : '重新接入'}</button>}
      {onOpenPage && sessionId && !ended && <button type="button" className="node-tool-button node-tool-button-ghost" aria-label="在独立页打开" title="在独立页打开" onClick={() => onOpenPage(sessionId)}><ToolIcon name="open" /></button>}
      <button type="button" className="node-tool-button node-tool-button-ghost" aria-label={fullscreen ? '退出全屏' : '全屏'} onClick={() => void toggleFullscreen()}><ToolIcon name={fullscreen ? 'collapse' : 'expand'} /><span>{fullscreen ? '退出全屏' : '全屏'}</span></button>
      {ended ? (onNew || !retained) && <button type="button" className="node-tool-button" onClick={onNew ?? (() => window.location.reload())}><ToolIcon name="terminal" />新开终端</button>
        : <button type="button" className="node-tool-button node-tool-button-ghost node-tool-button-danger" disabled={retained && !controlling} aria-label={retained ? '结束终端' : '关闭终端'} onClick={closeTerminal}><ToolIcon name="close" /><span>{retained ? '结束' : '关闭'}</span></button>}
      {onHide && <button type="button" className="node-tool-button node-tool-button-ghost" aria-label="收起终端" title="收起终端" onClick={onHide}><ToolIcon name="collapse" /><span>收起</span></button>}
    </div>
  </header><div className="node-terminal-notifications">
    {screenError && <p className="node-terminal-toast" role="alert">{screenError}</p>}
    {workspaceNotice && <p className="node-terminal-toast" role="status">该节点的 Agent 版本不支持按工作空间打开终端，已在默认目录打开；升级 Agent 后生效</p>}
  </div>
    {copyNotice && <p ref={copyToast} className="node-terminal-toast node-terminal-copy-toast" role={copyNotice.success ? 'status' : 'alert'} data-state={copyNotice.success ? 'success' : 'error'}>{copyNotice.message}</p>}
    <div className={`node-terminal ${ended ? 'node-terminal-ended' : ''}`} aria-label={ended ? '终端输出（已结束，只读）' : '交互终端'} ref={container}
      onPointerMove={(event) => { copyAnchor.current = { x: event.clientX, y: event.clientY }; }}
      onPointerDown={(event) => { copyAnchor.current = { x: event.clientX, y: event.clientY }; }} />
    {showEndConfirm && <FileConfirmDialog title="结束对话终端？" className="terminal-end-confirm" onCancel={() => setShowEndConfirm(false)} actions={<>
      <button type="button" className="node-tool-button" onClick={() => setShowEndConfirm(false)}>取消</button>
      <button type="button" className="node-tool-button node-tool-button-primary" disabled={!controlling} onClick={() => {
        setShowEndConfirm(false);
        actions.current?.close();
      }}>确认结束</button>
    </>}><p>Shell 和终端里正在运行的命令会结束。</p></FileConfirmDialog>}
    {ended && <div className="node-terminal-ended-notice">终端已结束 · 已显示的输出可以选中复制。{onNew || !retained ? '点击“新开终端”开始新的 Shell。' : ''}</div>}</>;
}
