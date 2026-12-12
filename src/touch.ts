// Touch input (iPhone/iPad), mapped onto what the editors already handle:
//
// - Long press        → a `contextmenu` event (the right-click menus).
// - Double tap        → a `dblclick` event (new loop, rename, add note…).
// - Two fingers       → pan the scroll area under them, and pinch to zoom
//                       where the area registered a zoom (registerPinch).
//
// One finger keeps editing: the editing surfaces are `touch-action: none`
// (styles.css), so a drag moves clips and notes instead of scrolling.
//
// All of this runs in capture listeners on the window, ahead of the editors.
// When a press turns into a long press or a second finger lands, the first
// finger's pointer events are swallowed from then on and its drag is cancelled
// with a synthetic `pointercancel` (each drag ends on that, and a drag that
// hasn't passed its threshold yet changes nothing).

const LONG_PRESS_MS = 500;
/** A finger that moves further than this isn't pressing or tapping. */
const SLOP_PX = 10;
/** Two taps closer together than this make a double tap. */
export const DOUBLE_TAP_MS = 350;
/**
 * How long a finger rests on empty space before a drag draws a selection box
 * instead of scrolling (the editors' hold-to-select, ahead of the long press).
 */
export const HOLD_MS = 400;
const DOUBLE_TAP_PX = 30;

type Zoom = (factor: number, clientX: number, clientY: number) => void;
const zoomers = new Map<HTMLElement, Zoom>();

/**
 * Let a pinch inside `el` zoom it: `factor` > 1 zooms in, anchored at the
 * pinch centre. Returns an unregister function.
 */
export function registerPinch(el: HTMLElement, zoom: Zoom): () => void {
  zoomers.set(el, zoom);
  return () => void zoomers.delete(el);
}

interface Touch {
  id: number;
  target: Element;
  startX: number;
  startY: number;
  x: number;
  y: number;
  downAt: number;
}

const touches = new Map<number, Touch>();
/** Pointers whose remaining events the editors must not see. */
const swallowed = new Set<number>();
let longPressTimer: ReturnType<typeof setTimeout> | undefined;
/** Swallow the click the browser sends after a long press or gesture. */
let swallowClickUntil = 0;
let lastTap: { x: number; y: number; at: number; target: Element } | null = null;
/** Native dblclicks are replaced by ours while touch is in use. */
let lastTouchAt = 0;

interface Gesture {
  scroller: HTMLElement | null;
  zoom: Zoom | undefined;
  midX: number;
  midY: number;
  dist: number;
}
let gesture: Gesture | null = null;

/** Our own synthetic events pass the capture listeners untouched. */
const synthetic = new WeakSet<Event>();

function dispatch(target: Element, event: Event) {
  synthetic.add(event);
  target.dispatchEvent(event);
}

/** End the editor's drag for a pointer and hide its remaining events. */
function cancelPointer(t: Touch) {
  if (swallowed.has(t.id)) return;
  swallowed.add(t.id);
  dispatch(t.target, new PointerEvent("pointercancel", { pointerId: t.id, pointerType: "touch", bubbles: true, clientX: t.x, clientY: t.y }));
}

function clearLongPress() {
  clearTimeout(longPressTimer);
  longPressTimer = undefined;
}

/** The nearest ancestor that scrolls (has overflow and room to move). */
function scrollerOf(el: Element | null): HTMLElement | null {
  for (let n = el instanceof HTMLElement ? el : el?.parentElement ?? null; n; n = n.parentElement) {
    const s = getComputedStyle(n);
    const scrolls = /(auto|scroll)/.test(s.overflowX + s.overflowY);
    if (scrolls && (n.scrollWidth > n.clientWidth || n.scrollHeight > n.clientHeight)) return n;
  }
  return null;
}

function zoomOf(el: Element | null): Zoom | undefined {
  for (let n: Element | null = el; n; n = n.parentElement) {
    const z = zoomers.get(n as HTMLElement);
    if (z) return z;
  }
  return undefined;
}

function twoFingers(): [Touch, Touch] | null {
  const list = [...touches.values()];
  return list.length >= 2 ? [list[0], list[1]] : null;
}

function startGesture() {
  const pair = twoFingers();
  if (!pair) return;
  clearLongPress();
  lastTap = null;
  for (const t of pair) cancelPointer(t);
  const [a, b] = pair;
  gesture = {
    scroller: scrollerOf(a.target),
    zoom: zoomOf(a.target),
    midX: (a.x + b.x) / 2,
    midY: (a.y + b.y) / 2,
    dist: Math.hypot(a.x - b.x, a.y - b.y),
  };
}

function moveGesture() {
  const pair = twoFingers();
  if (!gesture || !pair) return;
  const [a, b] = pair;
  const midX = (a.x + b.x) / 2;
  const midY = (a.y + b.y) / 2;
  const dist = Math.hypot(a.x - b.x, a.y - b.y);
  if (gesture.scroller) {
    gesture.scroller.scrollLeft -= midX - gesture.midX;
    gesture.scroller.scrollTop -= midY - gesture.midY;
  }
  // Ignore tiny changes so a two-finger pan doesn't creep the zoom.
  if (gesture.zoom && gesture.dist > 0 && Math.abs(dist - gesture.dist) > 2) {
    gesture.zoom(dist / gesture.dist, midX, midY);
    gesture.dist = dist;
  }
  gesture.midX = midX;
  gesture.midY = midY;
}

function onPointerDown(e: PointerEvent) {
  if (e.pointerType !== "touch" || synthetic.has(e)) return;
  lastTouchAt = Date.now();
  const target = e.target as Element;
  touches.set(e.pointerId, { id: e.pointerId, target, startX: e.clientX, startY: e.clientY, x: e.clientX, y: e.clientY, downAt: e.timeStamp });

  if (touches.size >= 2) {
    // A second finger: this one never reaches the editors.
    swallowed.add(e.pointerId);
    e.stopPropagation();
    e.preventDefault();
    if (!gesture) startGesture();
    return;
  }

  clearLongPress();
  // Sliders, fields and menus handle a held finger themselves.
  if (target.closest("input, select, textarea, .popover")) return;
  longPressTimer = setTimeout(() => {
    longPressTimer = undefined;
    const t = touches.get(e.pointerId);
    if (!t || touches.size !== 1) return;
    cancelPointer(t);
    lastTap = null;
    swallowClickUntil = Date.now() + 1000;
    navigator.vibrate?.(10);
    dispatch(t.target, new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: t.x, clientY: t.y, button: 2 }));
  }, LONG_PRESS_MS);
}

function onPointerMove(e: PointerEvent) {
  if (e.pointerType !== "touch" || synthetic.has(e)) return;
  const t = touches.get(e.pointerId);
  if (t) {
    t.x = e.clientX;
    t.y = e.clientY;
    if (Math.hypot(t.x - t.startX, t.y - t.startY) > SLOP_PX) clearLongPress();
  }
  if (gesture) moveGesture();
  if (swallowed.has(e.pointerId)) {
    e.stopPropagation();
    e.preventDefault();
  }
}

function onPointerEnd(e: PointerEvent) {
  if (e.pointerType !== "touch" || synthetic.has(e)) return;
  lastTouchAt = Date.now();
  const t = touches.get(e.pointerId);
  touches.delete(e.pointerId);
  if (touches.size === 0) clearLongPress();
  if (gesture && touches.size < 2) {
    gesture = null;
    swallowClickUntil = Date.now() + 500;
  }
  if (swallowed.has(e.pointerId)) {
    swallowed.delete(e.pointerId);
    e.stopPropagation();
    e.preventDefault();
    return;
  }
  // A tap (short, still): two in a row on the same spot make a double-click.
  if (e.type === "pointerup" && t && Math.hypot(t.x - t.startX, t.y - t.startY) <= SLOP_PX && e.timeStamp - t.downAt < LONG_PRESS_MS) {
    const now = Date.now();
    if (lastTap && now - lastTap.at < DOUBLE_TAP_MS && Math.hypot(t.x - lastTap.x, t.y - lastTap.y) < DOUBLE_TAP_PX) {
      lastTap = null;
      const target = t.target;
      // After this tap's own click has gone through.
      setTimeout(() => dispatch(target, new MouseEvent("dblclick", { bubbles: true, cancelable: true, clientX: t.x, clientY: t.y, detail: 2 })));
    } else {
      lastTap = { x: t.x, y: t.y, at: now, target: t.target };
    }
  }
}

function onClick(e: MouseEvent) {
  if (synthetic.has(e) || Date.now() > swallowClickUntil) return;
  swallowClickUntil = 0;
  e.stopPropagation();
  e.preventDefault();
}

function onNativeDblClick(e: MouseEvent) {
  // WebKit may send its own for a double tap; ours replaces it.
  if (!synthetic.has(e) && Date.now() - lastTouchAt < 1000) {
    e.stopPropagation();
    e.preventDefault();
  }
}

/**
 * Keep the finger that's down from becoming a long press: an editor that
 * gives a held finger its own meaning (the piano roll's hold-to-select) calls
 * this when it takes the press over.
 */
export function claimPress() {
  clearLongPress();
}

let scrollHeld = false;

/**
 * Stop one-finger scrolling while an editor drags something under the finger
 * (where touch-action lets the area scroll). Call with false when it ends.
 */
export function holdTouchScroll(on: boolean) {
  scrollHeld = on;
}

/** Install once at start-up. Does nothing until a finger touches the screen. */
export function initTouch() {
  const opts = { capture: true, passive: false } as const;
  window.addEventListener("pointerdown", onPointerDown, opts);
  window.addEventListener("pointermove", onPointerMove, opts);
  window.addEventListener("pointerup", onPointerEnd, opts);
  window.addEventListener("pointercancel", onPointerEnd, opts);
  window.addEventListener("click", onClick, opts);
  window.addEventListener("dblclick", onNativeDblClick, opts);
  // Some editors don't capture the pointer, so a finger leaving them stops
  // their moves; `touchmove` must not scroll the page under the gesture.
  window.addEventListener("touchmove", (e) => (gesture || scrollHeld) && e.preventDefault(), opts);
}
