import { useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { BackLayer, useBackLayer } from './back-navigation';
import { openNodeTerminal } from './NodeToolButtons';
import TerminalView from './TerminalView';

const edges = ['n', 's', 'w', 'e', 'nw', 'ne', 'sw', 'se'] as const;
type Edge = typeof edges[number];
interface Bounds { left: number; top: number; width: number; height: number }
interface Drag { id: number; x: number; y: number; bounds: Bounds; edge?: Edge }
const clamp = (value: number, min: number, max: number) => Math.min(Math.max(min, value), Math.max(min, max));

function readBounds(key: string): Bounds | null {
  try {
    const stored = JSON.parse(sessionStorage.getItem(key) ?? 'null') as Bounds | null;
    return stored && [stored.left, stored.top, stored.width, stored.height].every(Number.isFinite) ? stored : null;
  } catch { return null; }
}

export function ConversationTerminal({ conversationId, nodeId, nodeName, workspaceId, sessionId, onHide, onSession }: {
  conversationId: string; nodeId: string; nodeName: string; workspaceId: string; sessionId: string | null; onHide: () => void; onSession: (id: string) => void;
}) {
  const key = `controller-center:terminal-window:${conversationId}`;
  const [bounds, setBounds] = useState(() => readBounds(key));
  const [initialSessionId] = useState(sessionId);
  const panel = useRef<HTMLElement>(null);
  const gesture = useRef<Drag | null>(null);
  useBackLayer(true, onHide, BackLayer.panel);

  function start(event: PointerEvent<HTMLElement>, edge?: Edge): void {
    const element = panel.current;
    if (!element || event.button !== 0 || !event.isPrimary || gesture.current || element.matches(':fullscreen')) return;
    if (!edge && (event.target as Element).closest('button, details')) return;
    gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY,
      bounds: { left: element.offsetLeft, top: element.offsetTop, width: element.offsetWidth, height: element.offsetHeight }, ...(edge ? { edge } : {}) };
    event.currentTarget.setPointerCapture(event.pointerId);
    event.preventDefault();
  }

  function move(event: PointerEvent<HTMLElement>): void {
    const drag = gesture.current;
    const element = panel.current;
    const area = element?.parentElement;
    if (!drag || drag.id !== event.pointerId || !area || !element) return;
    const { clientWidth: maxWidth, clientHeight: maxHeight } = area;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    const { left, top, width, height } = drag.bounds;
    const mobile = window.matchMedia('(max-width: 840px)').matches;
    const minimum = getComputedStyle(element);
    const minWidth = Math.min(maxWidth, parseInt(minimum.getPropertyValue('--terminal-min-width'), 10));
    const minHeight = Math.min(maxHeight, parseInt(minimum.getPropertyValue('--terminal-min-height'), 10));
    if (mobile) {
      setBounds({ left: 0, top: 0, width: maxWidth, height: clamp(height - dy, minHeight, maxHeight) });
    } else if (!drag.edge) {
      setBounds({ left: clamp(left + dx, 0, maxWidth - width), top: clamp(top + dy, 0, maxHeight - height), width, height });
    } else {
      const west = drag.edge.includes('w'), north = drag.edge.includes('n');
      const nextWidth = west || drag.edge.includes('e') ? clamp(width + (west ? -dx : dx), minWidth, west ? left + width : maxWidth - left) : width;
      const nextHeight = north || drag.edge.includes('s') ? clamp(height + (north ? -dy : dy), minHeight, north ? top + height : maxHeight - top) : height;
      setBounds({ left: west ? left + width - nextWidth : left, top: north ? top + height - nextHeight : top, width: nextWidth, height: nextHeight });
    }
  }

  const style = bounds ? { '--terminal-left': `${bounds.left}px`, '--terminal-top': `${bounds.top}px`, '--terminal-width': `${bounds.width}px`, '--terminal-height': `${bounds.height}px` } as CSSProperties : undefined;
  return <div className="conversation-terminal-area">
    <section ref={panel} className="terminal-page conversation-terminal" aria-label="对话终端" style={style} onPointerMove={move}
      onLostPointerCapture={(event) => {
        if (gesture.current?.id !== event.pointerId) return;
        gesture.current = null;
        if (bounds) try { sessionStorage.setItem(key, JSON.stringify(bounds)); } catch { /* Storage is optional. */ }
      }} onKeyDown={(event) => { if (event.target instanceof Element && event.target.closest('.xterm')) event.stopPropagation(); }}>
      <TerminalView nodeId={nodeId} name={nodeName} workspaceId={workspaceId}
        managed={{ sessionId: initialSessionId, conversationId, onSession, onExit: onHide }} onDragHeader={start} onHide={onHide}
        onOpenPage={(id) => { openNodeTerminal(nodeId, workspaceId, id); onHide(); }} />
      {edges.map((edge) => <div className="conversation-terminal-resize" data-edge={edge} key={edge} onPointerDown={(event) => start(event, edge)} />)}
    </section>
  </div>;
}
