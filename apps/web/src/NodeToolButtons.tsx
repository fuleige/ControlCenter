import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { TerminalSessionView } from '@controller-center/protocol';
import { listTerminalSessions, toolInfo, type ToolInfo } from './node-tools-api';
import { formatErrorMessage } from './api';
import { BackLayer, useBackLayer } from './back-navigation';
import { ToolIcon } from './node-tools-ui';

function openNodeTool(nodeId: string, tool: 'terminal' | 'files', workspaceId?: string | null, sessionId?: string | null): void {
  const query = new URLSearchParams();
  if (workspaceId) query.set('workspace', workspaceId);
  if (sessionId) query.set('session', sessionId);
  window.open(`/nodes/${encodeURIComponent(nodeId)}/${tool}${query.size ? `?${query}` : ''}`, '_blank', 'noopener');
}

export function openNodeTerminal(nodeId: string, workspaceId?: string | null, sessionId?: string | null): void {
  openNodeTool(nodeId, 'terminal', workspaceId, sessionId);
}

const sessionLabels: Record<TerminalSessionView['status'], string> = { attached: '使用中', detached: '可恢复', offline: '节点离线' };
const hoverOpenDelayMs = 300;

export function NodeToolButtons({ nodeId, online, workspace, supportsSessions, openSession }: {
  nodeId: string; online: boolean; workspace?: { id: string; name: string } | null; supportsSessions: boolean;
  openSession: (session: TerminalSessionView) => void | Promise<void>;
}) {
  const [info, setInfo] = useState<ToolInfo | null>(null);
  const [error, setError] = useState('');
  const [show, setShow] = useState(false);
  const [sessions, setSessions] = useState<TerminalSessionView[] | null>(null);
  const [listError, setListError] = useState('');
  const [jumpError, setJumpError] = useState('');
  const [position, setPosition] = useState({ left: 8, top: 8, width: 270, above: false, height: 260 });
  const anchor = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const hoverOpenTimer = useRef<number | undefined>(undefined);
  const closeTimer = useRef<number | undefined>(undefined);
  const focusMenu = useRef(false);
  const menuId = useId();
  const canCreate = online && Boolean(info?.terminal);
  const managed = supportsSessions || Boolean(info?.terminalSessions);
  useBackLayer(show, () => setShow(false), BackLayer.dialog);
  const cancelHoverOpen = useCallback(() => window.clearTimeout(hoverOpenTimer.current), []);
  const cancelClose = () => window.clearTimeout(closeTimer.current);
  const scheduleClose = () => { cancelClose(); closeTimer.current = window.setTimeout(() => setShow(false), 160); };
  useEffect(() => {
    let active = true; setInfo(null); setError('');
    if (online) void toolInfo(nodeId).then((result) => { if (active) setInfo(result); }).catch(() => { if (active) setError('无法读取节点工具状态'); });
    return () => { active = false; };
  }, [nodeId, online]);
  useEffect(() => {
    const cancelHoverOnScroll = (event: Event) => {
      if (event.target instanceof Node && event.target.contains(anchor.current)) cancelHoverOpen();
    };
    window.addEventListener('scroll', cancelHoverOnScroll, true);
    return () => {
      window.removeEventListener('scroll', cancelHoverOnScroll, true);
      cancelHoverOpen();
      window.clearTimeout(closeTimer.current);
    };
  }, [cancelHoverOpen]);
  useEffect(() => {
    if (!show) return;
    const controller = new AbortController();
    setListError(''); setSessions(null);
    if (managed) void listTerminalSessions(nodeId, controller.signal).then(({ sessions: current }) => {
      if (!controller.signal.aborted) setSessions(current);
    }).catch((reason) => { if (!controller.signal.aborted) setListError(formatErrorMessage(reason, '读取历史终端')); });
    return () => controller.abort();
  }, [managed, nodeId, show]);
  useEffect(() => {
    if (!show || !anchor.current) return;
    const reposition = () => {
      const bounds = anchor.current?.getBoundingClientRect();
      if (!bounds) return;
      const width = Math.min(300, window.innerWidth - 16);
      const below = window.innerHeight - bounds.bottom;
      const above = below < 230 && bounds.top > below;
      const height = Math.min(330, (above ? bounds.top : below) - 8);
      setPosition({ left: Math.max(8, Math.min(bounds.left, window.innerWidth - width - 8)), top: above ? bounds.top : bounds.bottom, above, width, height });
    };
    reposition();
    if (focusMenu.current) { focusMenu.current = false; menu.current?.focus(); }
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !menu.current?.contains(event.target) && !anchor.current?.contains(event.target)) setShow(false);
    };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { setShow(false); anchor.current?.focus(); } };
    window.addEventListener('pointerdown', outside);
    window.addEventListener('keydown', escape);
    window.addEventListener('resize', reposition);
    window.addEventListener('scroll', reposition, true);
    return () => {
      window.removeEventListener('pointerdown', outside); window.removeEventListener('keydown', escape);
      window.removeEventListener('resize', reposition); window.removeEventListener('scroll', reposition, true);
    };
  }, [show]);
  const hint = !online ? '节点离线' : error || (!info ? '正在检查节点能力' : (!info.terminal || !info.files) ? '需升级 Agent 才能使用未启用的节点工具' : '');
  const terminalTitle = managed || canCreate ? '新开或恢复终端' : hint;
  return <div className="node-tool-buttons" role="group" aria-label="节点工具">
    <button ref={anchor} type="button" disabled={!canCreate && !managed} title={terminalTitle} aria-expanded={show} aria-controls={show ? menuId : undefined}
      onPointerEnter={(event) => {
        if (event.pointerType !== 'mouse' || !window.matchMedia('(hover: hover)').matches) return;
        cancelClose();
        if (show) return;
        cancelHoverOpen();
        hoverOpenTimer.current = window.setTimeout(() => {
          if (anchor.current?.matches(':hover:enabled')) setShow(true);
        }, hoverOpenDelayMs);
      }}
      onPointerLeave={(event) => {
        if (event.pointerType !== 'mouse') return;
        cancelHoverOpen();
        scheduleClose();
      }}
      onClick={(event) => {
        cancelHoverOpen();
        cancelClose();
        setJumpError('');
        if (event.detail === 0 && !show) focusMenu.current = true;
        setShow((open) => event.detail === 0 || !window.matchMedia('(hover: hover)').matches ? !open : true);
      }}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowDown') return;
        event.preventDefault();
        cancelHoverOpen();
        cancelClose();
        if (show) menu.current?.focus();
        else {
          focusMenu.current = true;
          setShow(true);
        }
      }}>
      <ToolIcon name="terminal" /><span>终端操作</span>
    </button>
    <button type="button" disabled={!online || !info?.files}
      title={hint || (workspace ? `打开工作空间“${workspace.name}”的文件` : '打开独立文件管理标签页')}
      onClick={() => openNodeTool(nodeId, 'files', workspace?.id)}><ToolIcon name="folder" /><span>节点文件</span></button>
    {jumpError ? <small role="alert" title={jumpError}>{jumpError}</small> : hint ? <small>{hint}</small> : workspace && info?.terminal && <small title={workspace.name}>终端将在“{workspace.name}”中打开{info.terminalWorkspace ? '' : '（需升级 Agent）'}</small>}
    {show && createPortal(<div ref={menu} id={menuId} role="group" aria-label="终端操作菜单" tabIndex={-1} className="node-terminal-menu"
      style={{ left: position.left, top: position.top, width: position.width, maxHeight: position.height, transform: position.above ? 'translateY(-100%)' : undefined }}
      onPointerEnter={cancelClose} onPointerLeave={(event) => { if (event.pointerType === 'mouse') scheduleClose(); }}>
      <button className="node-terminal-menu-new" type="button" disabled={!canCreate} onClick={() => { openNodeTerminal(nodeId, workspace?.id); setShow(false); }}><ToolIcon name="terminal" />新开终端（全屏）</button>
      {managed && <div className="node-terminal-menu-history"><span>历史终端</span>
        {listError ? <p role="alert">{listError}</p> : !sessions ? <p role="status">正在读取…</p> : sessions.length === 0 ? <p>暂无可恢复的终端</p> : sessions.map((session, index) =>
          <button type="button" key={session.id} title={session.cwd} onClick={() => {
            setShow(false); setJumpError('');
            void Promise.resolve(openSession(session)).catch((reason) => setJumpError(formatErrorMessage(reason, '打开终端')));
          }}><span>{session.conversationTitle || `终端 ${sessions.length - index}`}<small>{session.conversationTitle ? '对话终端 · ' : ''}{sessionLabels[session.status]} · {new Date(session.createdAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</small></span><ToolIcon name="arrow" /></button>)}
      </div>}
    </div>, document.body)}
  </div>;
}
