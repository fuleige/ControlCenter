import { useCallback, useEffect, useId, useRef, useState, type CSSProperties, type FormEvent, type PointerEvent, type ReactNode } from "react";
import {
  SIDE_CHAT_PROMPT_LIMIT, SIDE_CHAT_TAB_LIMIT, type SideChatProgressPhase, type SideChatSnapshot, type SideChatTurnStatus,
} from "@controller-center/protocol";
import { api, formatErrorMessage } from "./api";
import { BackLayer, useBackLayer } from "./back-navigation";
import "./side-chat.css";

const activeStatus = new Set<SideChatTurnStatus>(["queued", "starting", "running", "stopping"]);
const statusLabels: Partial<Record<SideChatTurnStatus, string>> = {
  queued: "等待节点空出运行名额", starting: "正在准备临时会话", running: "正在分析问题", stopping: "正在停止",
};
const progressLabels: Record<SideChatProgressPhase, string> = {
  loading_context: "正在继承主线上下文", analyzing: "正在分析问题", working: "正在调用只读工具", searching: "正在搜索资料",
  compacting: "正在压缩上下文", retrying: "Codex 正在重试", answering: "正在生成回复",
};
const actionLabels = { send: "发送临时提问", stop: "停止临时提问", close: "关闭小窗" };

interface Draft { text: string; turnId: string }
interface PendingAction { type: keyof typeof actionLabels; startedAt: number }
interface WindowPosition { left: number; top: number }
interface WindowSize { width: number; height: number }
type WindowBounds = WindowPosition & WindowSize;
interface ResizeDirection { horizontal: -1 | 0 | 1; vertical: -1 | 0 | 1 }
const resizeHandles: Array<ResizeDirection & { edge: string }> = [
  { edge: "top", horizontal: 0, vertical: -1 },
  { edge: "right", horizontal: 1, vertical: 0 },
  { edge: "bottom", horizontal: 0, vertical: 1 },
  { edge: "left", horizontal: -1, vertical: 0 },
  { edge: "top-left", horizontal: -1, vertical: -1 },
  { edge: "top-right", horizontal: 1, vertical: -1 },
  { edge: "bottom-left", horizontal: -1, vertical: 1 },
  { edge: "bottom-right", horizontal: 1, vertical: 1 },
];
const windowKeyboardSteps: Partial<Record<string, WindowPosition>> = {
  ArrowLeft: { left: -24, top: 0 }, ArrowRight: { left: 24, top: 0 },
  ArrowUp: { left: 0, top: -24 }, ArrowDown: { left: 0, top: 24 },
};

function windowBounds(element: HTMLElement): WindowBounds {
  return { left: element.offsetLeft, top: element.offsetTop, width: element.offsetWidth, height: element.offsetHeight };
}

function resizeAxis(start: number, size: number, delta: number, direction: -1 | 0 | 1, extent: number, minimum: number, maximum: number) {
  if (direction === 0) return { start, size };
  const end = start + size;
  const available = Math.max(0, Math.min(maximum, direction < 0 ? end : extent - start));
  const nextSize = Math.min(available, Math.max(minimum, size + direction * delta));
  return { start: direction < 0 ? end - nextSize : start, size: nextSize };
}

interface Props {
  conversationId: string;
  open: boolean;
  online: boolean;
  canInherit: boolean;
  activePrompt?: string;
  onHide: () => void;
  makeId: () => string;
  renderAnswer: (text: string) => ReactNode;
}

function SideChatActivity({ label, since }: { label: string; since?: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (since === undefined) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [since]);
  const seconds = since === undefined ? 0 : Math.max(0, Math.floor((now - since) / 1_000));
  return <div className="side-chat-activity" role="status">
    <span className="loading-spinner" aria-hidden="true" />
    <span>{label}</span>
    {seconds > 0 && <span className="side-chat-elapsed" aria-hidden="true">已等待 {seconds} 秒</span>}
  </div>;
}

function SideChatWindow({ open, actions, children }: { open: boolean; actions: ReactNode; children: ReactNode }) {
  const [position, setPosition] = useState<WindowPosition | null>(null);
  const [size, setSize] = useState<Partial<WindowSize>>({});
  const panel = useRef<HTMLElement>(null);
  const drag = useRef<{ pointerId: number; x: number; y: number; bounds: WindowBounds; resize?: ResizeDirection } | null>(null);
  const headingId = useId();

  useEffect(() => {
    if (!open) drag.current = null;
  }, [open]);

  function movePanel(left: number, top: number): void {
    const element = panel.current;
    const area = element?.parentElement;
    if (!element || !area) return;
    setPosition({
      left: Math.max(0, Math.min(left, area.clientWidth - element.offsetWidth)),
      top: Math.max(0, Math.min(top, area.clientHeight - element.offsetHeight)),
    });
  }

  function resizePanel(bounds: WindowBounds, deltaX: number, deltaY: number, direction: ResizeDirection): void {
    const area = panel.current?.parentElement;
    if (!area) return;
    const style = getComputedStyle(area);
    const limit = (name: string) => Number.parseFloat(style.getPropertyValue(`--side-chat-${name}`));
    const horizontal = resizeAxis(bounds.left, bounds.width, deltaX, direction.horizontal, area.clientWidth, limit("min-width"), limit("max-width"));
    const vertical = resizeAxis(bounds.top, bounds.height, deltaY, direction.vertical, area.clientHeight, limit("min-height"), limit("max-height"));
    setPosition({ left: horizontal.start, top: vertical.start });
    setSize((prior) => ({
      width: direction.horizontal ? horizontal.size : prior.width,
      height: direction.vertical ? vertical.size : prior.height,
    }));
  }

  function startDrag(event: PointerEvent<HTMLElement>, resize?: ResizeDirection): void {
    const element = panel.current;
    if (!element || event.button !== 0 || !event.isPrimary || drag.current) return;
    drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, bounds: windowBounds(element), resize };
    event.currentTarget.setPointerCapture(event.pointerId);
    event.preventDefault();
  }

  if (!open) return null;
  const style = {
    "--side-chat-left": position && `${position.left}px`,
    "--side-chat-top": position && `${position.top}px`,
    "--side-chat-width": size.width === undefined ? undefined : `${size.width}px`,
    "--side-chat-height": size.height === undefined ? undefined : `${size.height}px`,
  } as CSSProperties;
  return <div className="side-chat-area">
    <aside className="side-chat" aria-labelledby={headingId} ref={panel} style={style}
      onPointerMove={(event) => {
        const current = drag.current;
        if (current?.pointerId !== event.pointerId) return;
        const deltaX = event.clientX - current.x;
        const deltaY = event.clientY - current.y;
        if (current.resize) resizePanel(current.bounds, deltaX, deltaY, current.resize);
        else movePanel(current.bounds.left + deltaX, current.bounds.top + deltaY);
      }}
      onLostPointerCapture={(event) => {
        if (drag.current?.pointerId === event.pointerId) drag.current = null;
      }}
    >
      <header className="side-chat-header"
        onPointerDown={(event) => {
          if (!(event.target as Element).closest("button")) startDrag(event);
        }}
      >
        <h2 id={headingId} tabIndex={0} title="拖动标题栏，或用方向键移动窗口" onKeyDown={(event) => {
          const element = panel.current;
          const step = windowKeyboardSteps[event.key];
          if (!element || !step) return;
          event.preventDefault();
          movePanel(element.offsetLeft + step.left, element.offsetTop + step.top);
        }}>临时提问</h2>
        {actions}
      </header>
      {children}
      {resizeHandles.map((handle) => handle.edge === "bottom-right"
        ? <button key={handle.edge} type="button" className="side-chat-resize-handle" data-resize-edge={handle.edge}
          aria-label="调整临时提问窗口大小" title="拖动边角，或用方向键调整窗口大小"
          onPointerDown={(event) => startDrag(event, handle)}
          onKeyDown={(event) => {
            const element = panel.current;
            const step = windowKeyboardSteps[event.key];
            if (!element || !step) return;
            event.preventDefault();
            resizePanel(windowBounds(element), step.left, step.top, handle);
          }} />
        : <span key={handle.edge} className="side-chat-resize-handle" data-resize-edge={handle.edge}
          aria-hidden="true" onPointerDown={(event) => startDrag(event, handle)} />)}
    </aside>
  </div>;
}

export function SideChatPanel({ conversationId, open, online, canInherit, activePrompt, onHide, makeId, renderAnswer }: Props) {
  const [snapshot, setSnapshot] = useState<SideChatSnapshot | null>(null);
  const [draftTabs, setDraftTabs] = useState<string[]>([]);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [selected, setSelected] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pending, setPending] = useState(new Map<string, PendingAction>());
  const pendingRef = useRef(new Map<string, PendingAction>());
  const wasSent = useRef(new Set<string>());
  const feed = useRef<HTMLDivElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);
  const follow = useRef(true);
  const base = `/api/conversations/${encodeURIComponent(conversationId)}/side-chats`;
  const tabs = [...new Set([...(snapshot?.chats.map((chat) => chat.id) ?? []), ...draftTabs])];
  const id = selected && tabs.includes(selected) ? selected : tabs.at(-1);
  const chat = snapshot?.chats.find((item) => item.id === id);
  const expiresAt = chat?.expiresAt === undefined ? null : new Date(chat.expiresAt);
  const current = chat?.turns.at(-1);
  const draft = id ? drafts[id] : undefined;
  const active = !!current && activeStatus.has(current.status);
  const hasRunningChat = snapshot?.chats.some((item) => item.turns.some((turn) => activeStatus.has(turn.status))) ?? false;
  const pendingAction = id ? pending.get(id) : undefined;
  const busy = !!pendingAction;
  const activityLabel = pendingAction?.type === "stop" || current?.status === "stopping" ? statusLabels.stopping
    : active && current ? (current.progress && progressLabels[current.progress]) || statusLabels[current.status]
    : pendingAction?.type === "send" ? "正在发送临时提问" : undefined;
  const activitySince = active ? current?.submittedAt : pendingAction?.startedAt;

  useBackLayer(open, onHide, BackLayer.panel);

  const applySnapshot = useCallback((next: SideChatSnapshot) => {
    setSnapshot((prior) => prior?.instanceId === next.instanceId && prior.revision > next.revision ? prior : next);
  }, []);

  const refresh = useCallback(async (signal?: AbortSignal) => {
    try {
      const next = await api<SideChatSnapshot>(document.hidden ? base : `${base}?keepAlive=true`, { signal });
      if (signal?.aborted) return;
      applySnapshot(next);
      setLoadError(null);
    } catch (error) {
      if (!signal?.aborted) setLoadError(formatErrorMessage(error, "读取临时提问"));
    }
  }, [applySnapshot, base]);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    let loading = false;
    let refreshAgain = false;
    async function load() {
      if (document.hidden) return;
      if (loading) { refreshAgain = true; return; }
      loading = true;
      do {
        refreshAgain = false;
        await refresh(controller.signal);
      } while (refreshAgain && !controller.signal.aborted && !document.hidden);
      loading = false;
    }
    const receive = (event: Event) => {
      const change = (event as CustomEvent<{ conversationId: string } | undefined>).detail;
      if (!change || change.conversationId === conversationId) void load();
    };
    window.addEventListener("controller-center:side-chat", receive);
    document.addEventListener("visibilitychange", load);
    const timer = window.setInterval(() => void load(), hasRunningChat ? 3_000 : 45_000);
    void load();
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener("controller-center:side-chat", receive);
      document.removeEventListener("visibilitychange", load);
    };
  }, [open, conversationId, hasRunningChat, refresh]);

  const addTab = useCallback(() => {
    const newId = makeId();
    setDraftTabs((items) => [...items, newId]);
    setSelected(newId);
  }, [makeId]);

  useEffect(() => {
    if (open && snapshot && tabs.length === 0) addTab();
  }, [open, snapshot, tabs.length, addTab]);

  useEffect(() => {
    follow.current = true;
    if (open && feed.current) feed.current.scrollTop = feed.current.scrollHeight;
    if (open && textarea.current && !textarea.current.disabled) textarea.current.focus({ preventScroll: true });
  }, [open, id]);

  useEffect(() => {
    if (open && follow.current && feed.current) feed.current.scrollTop = feed.current.scrollHeight;
  }, [open, chat]);

  function updateDraft(tabId: string, text: string): void {
    setDrafts((items) => ({ ...items, [tabId]: { text, turnId: makeId() } }));
  }

  async function act(tabId: string, type: keyof typeof actionLabels, work: () => Promise<void>) {
    if (pendingRef.current.has(tabId)) return;
    pendingRef.current.set(tabId, { type, startedAt: Date.now() });
    setPending(new Map(pendingRef.current));
    setErrors((items) => ({ ...items, [tabId]: undefined }));
    try { await work(); }
    catch (error) { setErrors((items) => ({ ...items, [tabId]: formatErrorMessage(error, actionLabels[type]) })); }
    finally { pendingRef.current.delete(tabId); setPending(new Map(pendingRef.current)); }
  }

  function submit(event: FormEvent): void {
    event.preventDefault();
    if (!id || !draft?.text.trim() || busy || active || !online || chat?.error) return;
    const { text, turnId } = draft;
    const create = !chat;
    void act(id, "send", async () => {
      wasSent.current.add(id);
      const next = await api<SideChatSnapshot>(`${base}/${id}/turns`, {
        method: "POST", body: JSON.stringify({ turnId, prompt: text.trim(), create }),
      });
      applySnapshot(next);
      setDraftTabs((items) => items.filter((item) => item !== id));
      setDrafts((items) => {
        if (items[id]?.turnId !== turnId) return items;
        const updated = { ...items };
        delete updated[id];
        return updated;
      });
    });
  }

  function closeTab(tabId: string): void {
    void act(tabId, "close", async () => {
      if (wasSent.current.has(tabId) || snapshot?.chats.some((item) => item.id === tabId)) {
        await api<void>(`${base}/${tabId}`, { method: "DELETE" });
        setSnapshot((prior) => prior ? { ...prior, chats: prior.chats.filter((item) => item.id !== tabId) } : prior);
        void refresh();
      }
      if (tabs.length === 1) onHide();
      wasSent.current.delete(tabId);
      setDraftTabs((items) => items.filter((item) => item !== tabId));
      setDrafts((items) => { const updated = { ...items }; delete updated[tabId]; return updated; });
      setSelected((item) => item === tabId ? null : item);
    });
  }

  return <SideChatWindow open={open} actions={<>
      {expiresAt && <time className="side-chat-expiry" dateTime={expiresAt.toISOString()}
        title={expiresAt.toLocaleString("zh-CN", { hour12: false })}>
        有效至 {expiresAt.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false })}
      </time>}
      <button type="button" className="side-chat-button" onClick={addTab} disabled={!snapshot || tabs.length >= SIDE_CHAT_TAB_LIMIT}>＋ 新提问</button>
      <button type="button" className="side-chat-button" onClick={onHide}>收起</button>
    </>}>
    {open && <>
    {tabs.length > 0 && <div className="side-chat-tab-strip" aria-label="临时提问标签页">
      {tabs.map((tabId, index) => {
        const label = snapshot?.chats.find((item) => item.id === tabId)?.turns[0]?.prompt ?? "新提问";
        return <div className={`side-chat-tab ${tabId === id ? "selected" : ""}`} key={tabId}>
          <button type="button" className="side-chat-tab-name" title={label} aria-pressed={tabId === id} onClick={() => setSelected(tabId)}>{label}</button>
          <button type="button" className="side-chat-tab-close" aria-label={`关闭小窗 ${index + 1}`}
            title={snapshot?.chats.some((item) => item.id === tabId) ? "结束该临时提问，所有设备同步" : "关闭草稿"}
            disabled={pending.has(tabId)} onClick={() => closeTab(tabId)}>×</button>
        </div>;
      })}
    </div>}
    <div className="side-chat-feed" ref={feed} onScroll={(event) => {
      const el = event.currentTarget;
      follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 42;
    }}>
      {loadError && <p className="side-chat-error" role="alert">{loadError} <button type="button" className="side-chat-button" onClick={() => void refresh()}>重试</button></p>}
      {!snapshot && !loadError && <p className="side-chat-hint" role="status">正在加载临时提问…</p>}
      {id && <p className="side-chat-hint">{(chat?.inherited ?? canInherit) ? "继承主线已完成的对话" : chat ? "从空白会话开始" : "主线暂无已完成的对话"} · 只读</p>}
      {chat?.turns.map((turn) => <section className="side-chat-turn" key={turn.id}>
        <div className="side-chat-question">{turn.prompt}</div>
        {turn.replies.map((reply) => <div className="side-chat-answer" key={reply.id}>{renderAnswer(reply.text)}</div>)}
        {turn.status === "interrupted" && <p className="side-chat-status">已停止</p>}
        {turn.truncated && <p className="side-chat-status">小窗回复已达到显示上限</p>}
        {turn.error && <p className="side-chat-error" role="alert">{turn.error}</p>}
      </section>)}
      {chat?.error && <p className="side-chat-error" role="alert">{chat.error}</p>}
    </div>
    {id && <form className="side-chat-composer" onSubmit={submit}>
      {activityLabel && <SideChatActivity label={activityLabel} since={activitySince} />}
      {errors[id] && <p className="side-chat-error" role="alert">{errors[id]}</p>}
      {!online && !chat?.error && <p className="side-chat-status">节点当前离线</p>}
      <textarea ref={textarea} value={draft?.text ?? ""} disabled={!!chat?.error} maxLength={SIDE_CHAT_PROMPT_LIMIT} rows={2}
        aria-label="临时提问内容" placeholder="问一个问题，或接着追问…" enterKeyHint="send"
        onChange={(event) => updateDraft(id, event.target.value)}
        onCompositionStart={() => { composing.current = true; }}
        onCompositionEnd={() => { composing.current = false; }}
        onKeyDown={(event) => {
          if (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
            event.stopPropagation();
            return;
          }
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }
        }} />
      <div className="side-chat-composer-actions">
        {activePrompt && !chat?.error && <button type="button" className="side-chat-button" onClick={() => {
          const quote = activePrompt.slice(0, 2_500).split("\n").map((line) => `> ${line}`).join("\n");
          updateDraft(id, `${draft?.text ? `${draft.text}\n\n` : ""}主线当前提问\n${quote}\n\n`.slice(0, SIDE_CHAT_PROMPT_LIMIT));
          textarea.current?.focus();
        }}>引用主线当前提问</button>}
        <span className="side-chat-settings-hint" title="首次发送时沿用主会话已保存的模型和思考强度，后续追问继续使用这组设置">
          模型和思考强度沿用主会话
        </span>
        {active && <button type="button" className="side-chat-button side-chat-send" disabled={busy || current.status === "stopping"} onClick={() => {
          void act(id, "stop", async () => applySnapshot(await api<SideChatSnapshot>(`${base}/${id}/stop`, {
            method: "POST", body: JSON.stringify({ turnId: current.id }),
          })));
        }}>停止</button>}
        {!active && <button type="submit" className="side-chat-button side-chat-send" disabled={busy || !!chat?.error || !draft?.text.trim() || !online}>发送</button>}
      </div>
    </form>}
    </>}
  </SideChatWindow>;
}
