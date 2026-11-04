import { useEffect, useRef } from "react";

/**
 * On phones the back gesture closes what is on top (a dialog, a drawer, a view
 * opened from another tab) instead of leaving the page. While any such layer is
 * open, one extra history entry sits on top of the page's own; popping it closes
 * the topmost layer, and the entry is restored while layers remain. With nothing
 * open, back leaves the page as usual. Wider layouts are left alone.
 */

/** How layers stack when several are open; higher closes first. */
export const BackLayer = {
  /** Asks for a second back before leaving the page; below everything else. */
  exitGuard: 1,
  /** A view entered from another view, such as the message tab or a chat opened from it. */
  view: 10,
  /** Drawers and side panels over the current view. */
  panel: 20,
  /** Full-screen overlays such as settings and quick switch. */
  overlay: 30,
  /** Dialogs and menus. */
  dialog: 40,
  /** A confirmation opened from a dialog. */
  nestedDialog: 50,
} as const;

const narrowLayout = "(max-width: 840px)";
const marker = "controllerCenterBackLayer";

interface Layer {
  priority: number;
  order: number;
  /** Returns false when the layer cannot close now, for example while it submits. */
  onBack: () => void | boolean;
}

const layers = new Map<number, Layer>();
let nextId = 1;
let nextOrder = 1;
let syncQueued = false;
/** Pops this module started to remove its own entry; they must not close layers. */
let pendingOwnPops = 0;
let installed = false;

function isMarked(state: unknown): boolean {
  return typeof state === "object" && state !== null && (state as Record<string, unknown>)[marker] === true;
}

function enabled(): boolean {
  return layers.size > 0 && window.matchMedia(narrowLayout).matches;
}

function topLayer(): [number, Layer] | null {
  let best: [number, Layer] | null = null;
  for (const entry of layers) {
    const [, layer] = entry;
    if (!best || layer.priority > best[1].priority || (layer.priority === best[1].priority && layer.order > best[1].order)) best = entry;
  }
  return best;
}

function sync(): void {
  syncQueued = false;
  // Our own pop is still in flight; its popstate syncs again.
  if (pendingOwnPops > 0) return;
  const marked = isMarked(window.history.state);
  if (enabled() && !marked) {
    const state = typeof window.history.state === "object" && window.history.state !== null ? window.history.state : {};
    window.history.pushState({ ...state, [marker]: true }, "");
  } else if (!enabled() && marked) {
    pendingOwnPops += 1;
    window.history.back();
  }
}

function queueSync(): void {
  if (syncQueued) return;
  syncQueued = true;
  queueMicrotask(sync);
}

function onPopState(event: PopStateEvent): void {
  if (pendingOwnPops > 0) {
    pendingOwnPops -= 1;
    queueSync();
    return;
  }
  // Forward navigation back onto our entry closes nothing.
  if (isMarked(event.state)) {
    queueSync();
    return;
  }
  const top = enabled() ? topLayer() : null;
  // Forget a closed layer now, so the entry is restored only for the layers left;
  // a layer that stays open keeps its entry.
  if (top && top[1].onBack() !== false) layers.delete(top[0]);
  queueSync();
}

function install(): void {
  if (installed) return;
  installed = true;
  window.addEventListener("popstate", onPopState);
  window.matchMedia(narrowLayout).addEventListener("change", queueSync);
}

/**
 * While `open`, the phone back gesture calls `onBack` instead of leaving the page.
 * `onBack` closes the layer, or returns false to keep it (for example while it submits).
 */
export function useBackLayer(open: boolean, onBack: () => void | boolean, priority: number): void {
  const handler = useRef(onBack);
  handler.current = onBack;
  useEffect(() => {
    if (!open) return;
    install();
    const id = nextId++;
    layers.set(id, { priority, order: nextOrder++, onBack: () => handler.current() });
    queueSync();
    return () => {
      if (layers.delete(id)) queueSync();
    };
  }, [open, priority]);
}
