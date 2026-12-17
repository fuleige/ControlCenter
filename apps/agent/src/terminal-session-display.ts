import headless, { type Terminal } from '@xterm/headless';
import { SerializeAddon } from '@xterm/addon-serialize';
import type { IPty } from 'node-pty';
import { TERMINAL_FRAME_BYTES, TERMINAL_WINDOW_BYTES, type TerminalSessionEvent } from '@controller-center/protocol';

type DisplayEvent = Extract<TerminalSessionEvent, { attachmentId: string }>;
const SCROLLBACK_LINES = 3_000;
const REPLAY_TARGET_BYTES = 2 * 1024 * 1024;

interface Attachment {
  id: string;
  frames: Array<{ data: string; replay: boolean }>;
  queued: number;
  pending: number;
  screen: { cols: number; rows: number } | null;
  needsSnapshot: boolean;
  announced: boolean;
}

function frames(data: string): string[] {
  const result: string[] = [];
  for (let start = 0; start < data.length;) {
    let end = Math.min(start + TERMINAL_FRAME_BYTES / 4, data.length);
    if (end < data.length && /[\uD800-\uDBFF]/u.test(data[end - 1]!)) end--;
    result.push(data.slice(start, end));
    start = end;
  }
  return result;
}

/** The PTY always feeds the local display. Browser credit applies only to its copy. */
export class TerminalSessionDisplay {
  private readonly terminal: Terminal;
  private readonly serializer = new SerializeAddon();
  private attachment: Attachment | null = null;
  private localPending = 0;
  private paused = false;
  private disposed = false;
  private retry: NodeJS.Timeout | null = null;

  constructor(private readonly id: string, private readonly pty: IPty, cols: number, rows: number,
    private readonly emit: (event: DisplayEvent) => boolean) {
    this.terminal = new headless.Terminal({ cols, rows, scrollback: SCROLLBACK_LINES, allowProposedApi: true });
    this.terminal.loadAddon(this.serializer);
    this.terminal.onData((response) => { if (!this.attachment?.announced) this.pty.write(response); });
  }

  output(data: string): void {
    if (this.disposed) return;
    const bytes = Buffer.byteLength(data);
    this.localPending += bytes;
    if (!this.paused && this.localPending >= TERMINAL_WINDOW_BYTES) { this.paused = true; this.pty.pause(); }
    this.terminal.write(data, () => {
      if (this.disposed) return;
      this.localPending -= bytes;
      if (this.paused && this.localPending < TERMINAL_WINDOW_BYTES / 2) { this.paused = false; this.pty.resume(); }
      const view = this.attachment;
      if (!view) return;
      if (!view.needsSnapshot) {
        // A slow viewer catches up from the current display once its earlier writes are confirmed.
        if (view.queued + bytes > TERMINAL_WINDOW_BYTES * 2) {
          view.frames = []; view.queued = 0; view.screen = null; view.needsSnapshot = true;
        } else {
          view.frames.push(...frames(data).map((part) => ({ data: part, replay: false }))); view.queued += bytes;
        }
      }
      this.flush(view);
    });
  }

  attach(id: string): void {
    this.detach();
    const view: Attachment = { id, frames: [], queued: 0, pending: 0, screen: null, needsSnapshot: true, announced: false };
    this.attachment = view;
    this.flush(view);
  }

  detach(id?: string): void {
    if (id && this.attachment?.id !== id) return;
    this.attachment = null;
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
  }

  owns(id: string): boolean { return this.attachment?.id === id && this.attachment.announced; }

  acknowledge(id: string, bytes: number): void {
    const view = this.attachment;
    if (!view || view.id !== id || !Number.isSafeInteger(bytes) || bytes <= 0 || bytes > view.pending) return;
    view.pending -= bytes;
    this.flush(view);
  }

  resize(cols: number, rows: number): void {
    if (this.terminal.cols === cols && this.terminal.rows === rows) return;
    this.terminal.resize(cols, rows);
    this.pty.resize(cols, rows);
  }

  afterOutput(callback: () => void): void {
    if (this.disposed) return;
    this.terminal.write('', () => { if (!this.disposed) callback(); });
  }

  dispose(): void {
    this.disposed = true;
    this.detach();
    this.terminal.dispose();
  }

  private snapshot(view: Attachment): void {
    // Use equivalent dimensions on the receiver before restoring cursor, modes and buffers.
    view.screen = { cols: this.terminal.cols, rows: this.terminal.rows };
    let scrollback = SCROLLBACK_LINES;
    let snapshot = this.serializer.serialize({ scrollback });
    while (scrollback && Buffer.byteLength(snapshot) > REPLAY_TARGET_BYTES) {
      scrollback = Math.floor(scrollback / 2);
      snapshot = this.serializer.serialize({ scrollback });
    }
    view.frames = frames(snapshot).map((data) => ({ data, replay: true }));
    view.queued = 0;
    view.needsSnapshot = false;
    view.announced = false;
  }

  private flush(view: Attachment): void {
    if (this.attachment !== view) return;
    if (view.needsSnapshot) {
      if (view.pending) return;
      this.snapshot(view);
    }
    const address = { id: this.id, attachmentId: view.id };
    if (view.screen) {
      if (!this.emit({ action: 'terminal.session.screen', ...address, ...view.screen })) { this.retryFlush(view); return; }
      view.screen = null;
    }
    while (true) {
      const frame = view.frames[0];
      if (!view.announced && !frame?.replay) {
        view.announced = this.emit({ action: 'terminal.session.attached', ...address });
        if (!view.announced) { this.retryFlush(view); return; }
      }
      if (!frame) return;
      const { data, replay } = frame;
      const bytes = Buffer.byteLength(data);
      if (view.pending + bytes > TERMINAL_WINDOW_BYTES) return;
      if (!this.emit({ action: 'terminal.session.output', ...address, data, bytes })) { this.retryFlush(view); return; }
      view.pending += bytes;
      if (!replay) view.queued -= bytes;
      view.frames.shift();
    }
  }

  private retryFlush(view: Attachment): void {
    if (!this.retry) {
      this.retry = setTimeout(() => { this.retry = null; this.flush(view); }, 50);
      this.retry.unref();
    }
  }
}
