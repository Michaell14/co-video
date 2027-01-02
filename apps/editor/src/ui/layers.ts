/**
 * Layers that open on top of the page: dialogs, the command palette, menus and other popovers.
 * The topmost layer owns the keyboard, a modal one puts everything beneath it out of reach, and
 * focus goes back to where it came from when a layer is closed from the keyboard.
 */
import { useLayoutEffect, useRef, useState, type RefObject } from 'react';

export interface Layer {
  el: HTMLElement;
  /** A modal layer makes the page and every layer under it inert. */
  modal: boolean;
  /** Where focus returns when the layer closes: the first of these that is still in the page. */
  returnTo: Element[];
  /** Every key pressed while this is the top layer, before anything else in the page sees it. */
  onKeyDown: (e: KeyboardEvent) => void;
}

const layers: Layer[] = [];

const top = (): Layer | undefined => layers[layers.length - 1];
const onKeyDown = (e: KeyboardEvent) => top()?.onKeyDown(e);

/** True while a dialog, the palette, a menu or any other popover is open. */
export function layerOpen(): boolean {
  return layers.length > 0;
}

export function isTopLayer(el: HTMLElement | null): boolean {
  return !!el && top()?.el === el;
}

/**
 * Take an element out of reach, or bring it back. `inert` does the work; `aria-hidden` says the
 * same to assistive technology and tools that do not read `inert` yet. Focus leaves first: a
 * hidden subtree must not hold it, and the browser only gets round to that later.
 */
function cover(el: HTMLElement, covered: boolean): void {
  const active = document.activeElement as HTMLElement | null;
  if (covered && active && el.contains(active)) active.blur();
  el.inert = covered;
  if (covered) el.setAttribute('aria-hidden', 'true');
  else el.removeAttribute('aria-hidden');
}

function sync(): void {
  let covered = false;
  for (let i = layers.length - 1; i >= 0; i--) {
    cover(layers[i].el, covered);
    covered ||= layers[i].modal;
  }
  const root = document.getElementById('root');
  if (root) cover(root, covered);
}

/**
 * Where focus should go back to once a layer that is about to open has closed again. Read it
 * before the layer mounts: a field inside it may take focus while mounting. When focus sits in a
 * layer that may be gone by then (a menu whose entry opens a dialog), that layer's own origin
 * follows as the fallback.
 */
export function focusOrigin(preferred?: Element | null): Element[] {
  const active = preferred ?? document.activeElement;
  if (!active || active === document.body) return [];
  const host = layers.find((l) => l.el.contains(active));
  return host ? [active, ...host.returnTo] : [active];
}

/** Put a layer on top. The returned function takes it away again and sees to where focus goes. */
export function openLayer(layer: Layer): () => void {
  if (layers.length === 0) window.addEventListener('keydown', onKeyDown, true);
  layers.push(layer);
  spendKeys();
  sync();
  return () => {
    const i = layers.indexOf(layer);
    if (i < 0) return;
    const active = document.activeElement;
    // Focus that has already moved on (the next dialog took it) is left where it is.
    const held = !active || active === document.body || layer.el.contains(active);
    layers.splice(i, 1);
    spendKeys();
    sync();
    if (layers.length === 0) window.removeEventListener('keydown', onKeyDown, true);
    if (!held) return;
    const back = layer.returnTo.find((el) => el.isConnected) as HTMLElement | undefined;
    // After a press of the pointer it goes back as well, as it would have stayed on a button that
    // was pressed: the keys pressed next are the editor's then, for all but Tab and Enter
    // (`spaceOperates`), and Tab goes on from here and not from the top of the page. Only a field is
    // left alone: whoever works with the pointer is done with typing into it. In a layer that is still
    // open (a dialog) it gets the keyboard back either way, which would fall out of the dialog.
    if (!back) return;
    if (usingKeyboard() || !isTextEntry(back) || layers.some((l) => l.el.contains(back))) {
      back.focus({ preventScroll: true });
    }
  };
}

/**
 * Keep `ref`'s element registered as a layer for as long as the component is mounted. `trigger`
 * is the control that opened it, when there is one: focus goes back there.
 */
export function useLayer(
  ref: RefObject<HTMLElement | null>,
  modal: boolean,
  onKeyDown: (e: KeyboardEvent) => void,
  trigger?: RefObject<HTMLElement | null>,
): void {
  const [returnTo] = useState(() => focusOrigin(trigger?.current));
  const live = useRef(onKeyDown);
  useLayoutEffect(() => {
    live.current = onKeyDown;
  });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    return openLayer({ el, modal, returnTo, onKeyDown: (e) => live.current(e) });
  }, [ref, modal, returnTo]);
}

/** Who hears of a window that opens in the middle of the page. */
const windows = new Set<() => void>();

/** Hear of every window as it opens. The palette is none: what it does is done to what is behind it. */
export function onWindow(fn: () => void): () => void {
  windows.add(fn);
  return () => void windows.delete(fn);
}
export const windowOpens = (): void => windows.forEach((fn) => fn());

const FOCUSABLE =
  'a[href], button:not(:disabled), input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

/** Elements inside `root` that Tab can reach, in document order. */
export function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) =>
      el.tabIndex >= 0 &&
      el.getClientRects().length > 0 &&
      getComputedStyle(el).visibility !== 'hidden' &&
      !el.closest('[inert]'),
  );
}

/**
 * Keep Tab inside `root`: leaving from either end comes back in at the other, and focus that has
 * strayed outside is brought in. Steps between elements inside are left to the browser, which
 * takes them in document order: it may go on as long as a stop lies on that side of the focused
 * element, which need not be a stop itself.
 */
export function trapTab(root: HTMLElement, e: KeyboardEvent): void {
  const list = focusables(root);
  const active = document.activeElement;
  const ahead = e.shiftKey ? Node.DOCUMENT_POSITION_PRECEDING : Node.DOCUMENT_POSITION_FOLLOWING;
  const inside = !!active && active !== root && root.contains(active);
  if (inside && list.some((el) => active.compareDocumentPosition(el) & ahead)) return;
  e.preventDefault();
  (list[e.shiftKey ? list.length - 1 : 0] ?? root).focus();
}

/** Whether keys typed into this element are text for it rather than commands. */
export function isTextEntry(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  if (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable) return true;
  if (el.tagName !== 'INPUT') return false;
  const type = (el as HTMLInputElement).type;
  return !['button', 'checkbox', 'color', 'file', 'radio', 'range', 'reset', 'submit'].includes(type);
}

let pointer = false;
let kind = '';

/**
 * Whether the person is working from the keyboard: their last press was not one of the pointer.
 * Activation that comes with neither (assistive technology clicks on the person's behalf) counts
 * as keyboard use.
 */
export function usingKeyboard(): boolean {
  return !pointer;
}

/**
 * What the last pointer was: `touch` for a finger, `mouse` or `pen`. A browser makes events of a mouse
 * after a touch, and when the window changes under a pointer, and a mouse that is there moves as well.
 */
export const lastPointer = (): string => kind;

/**
 * Hand the keyboard on from a control whose own action takes it out of the page: Close with its
 * panel, Delete with its card. The browser lets focus fall back to the document then, where the
 * ring is gone and a screen reader starts again from the top. Call this from the control's action;
 * once `from` has left the page, `to` says where the person carries on, asked at that moment, when
 * what the action leaves behind is there to choose from. Nothing happens when the control stays,
 * when focus has moved on by itself, or for someone working with the pointer, whose presses
 * decide about focus.
 *
 * The key that did it is still down when the focus arrives, and has done its work: held, it does
 * not go on to press the control it has been handed to. An action taken on `keydown` has to
 * prevent that event's default as well, or the same press is delivered once more as a `keypress`.
 */
export function handFocus(from: Element, to: () => HTMLElement | null | undefined): void {
  if (!usingKeyboard()) return;
  const done = () => {
    gone.disconnect();
    window.removeEventListener('focusin', done, true);
  };
  const gone = new MutationObserver(() => {
    if (from.isConnected) return;
    done();
    const active = document.activeElement;
    if (active && active !== document.body) return;
    spendKeys();
    to()?.focus();
  });
  gone.observe(document.body, { childList: true, subtree: true });
  window.addEventListener('focusin', done, true);
}

/** Keys that are down, and those among them that were down while a layer opened or closed. */
const down = new Set<string>();
const spent = new Set<string>();

/**
 * Mark the keys that are down as having done their work: until each comes up, its auto-repeat
 * reaches nothing (see `keyDown`).
 */
export function spendKeys(): void {
  for (const key of down) spent.add(key);
}

/**
 * Note a key going down and say whether it may act. A key that was down while a layer opened or
 * closed has done its work: the press that opens a dialog must not answer it as well, nor the one
 * that chooses from a menu open it again. Until it comes up, its auto-repeat does nothing.
 */
export function keyDown(key: string, repeat: boolean): boolean {
  // A new press is never spent, also when the release before it went unseen (macOS reports none
  // for a key let go while ⌘ is held).
  if (!repeat) spent.delete(key);
  down.add(key);
  return !spent.has(key);
}

export function keyUp(key: string): void {
  down.delete(key);
  spent.delete(key);
}

/** Whether a key goes to nothing because it was typed for a field that is gone: see `strayKeys.ts`. */
let astray: (e: KeyboardEvent) => boolean = () => false;
export function watchKeys(fn: typeof astray): void {
  astray = fn;
}

if (typeof window !== 'undefined') {
  const name = (e: KeyboardEvent) => e.code || e.key;
  // Registered before any other key listener, so a key that is spent or goes astray reaches nothing.
  window.addEventListener(
    'keydown',
    (e) => {
      pointer = false;
      if (keyDown(name(e), e.repeat) && !astray(e)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    },
    true,
  );
  window.addEventListener('keyup', (e) => keyUp(name(e)), true);
  window.addEventListener(
    'pointerdown',
    (e) => {
      pointer = true;
      kind = e.pointerType;
    },
    true,
  );
  window.addEventListener(
    'pointermove',
    (e) => {
      // Not one the browser makes up: a mouse that is moved goes somewhere.
      if (e.pointerType !== 'touch' && (e.movementX || e.movementY)) kind = e.pointerType;
    },
    { capture: true, passive: true },
  );
  // Keys let go while another window has the keyboard are never reported.
  window.addEventListener('blur', () => {
    down.clear();
    spent.clear();
  });
}

/**
 * Type-ahead in a list: the index of the entry the typed text selects, or -1. Typing one letter
 * again and again steps through the entries that start with it; anything longer goes to the
 * first entry starting with all of it, looking from the current entry onwards.
 */
export function typeAhead(labels: string[], typed: string, current: number): number {
  const text = typed.toLowerCase();
  if (!text || labels.length === 0) return -1;
  const repeated = text.length > 1 && text.split('').every((ch) => ch === text[0]);
  const needle = repeated ? text[0] : text;
  const start = text.length === 1 || repeated ? current + 1 : Math.max(0, current);
  for (let n = 0; n < labels.length; n++) {
    const i = (start + n) % labels.length;
    if (labels[i].trim().toLowerCase().startsWith(needle)) return i;
  }
  return -1;
}

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Top-left corner for a tooltip of `size` next to `anchor`: centred on it, on the wanted side
 * unless only the other side has room, and always wholly inside the viewport.
 */
export function placeTip(
  anchor: Box,
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  place: 'top' | 'bottom' | 'right',
): { left: number; top: number } {
  const gap = 7;
  const edge = 6;
  if (place === 'right') {
    // Of an entry of a menu: beside it, where it lies on none of the others.
    const after = anchor.left + anchor.width + gap;
    const before = anchor.left - gap - size.width;
    const middle = anchor.top + anchor.height / 2 - size.height / 2;
    return {
      left:
        after + size.width <= viewport.width - edge || before < edge
          ? Math.min(viewport.width - size.width - edge, after)
          : before,
      top: Math.max(edge, Math.min(viewport.height - size.height - edge, middle)),
    };
  }
  const above = anchor.top - gap - size.height;
  const below = anchor.top + anchor.height + gap;
  const fitsAbove = above >= edge;
  const fitsBelow = below + size.height <= viewport.height - edge;
  const top =
    place === 'top' ? (fitsAbove || !fitsBelow ? above : below) : fitsBelow || !fitsAbove ? below : above;
  const left = anchor.left + anchor.width / 2 - size.width / 2;
  return {
    left: Math.max(edge, Math.min(viewport.width - size.width - edge, left)),
    top: Math.max(edge, Math.min(viewport.height - size.height - edge, top)),
  };
}

/** Space between a popover and what it is anchored to, and between it and the window's edge. */
const POPOVER_GAP = 6;
const POPOVER_EDGE = 8;
/** The least height worth scrolling a list in: about five entries. */
const POPOVER_MIN_ROOM = 152;

export interface PopoverPlace {
  left: number;
  top: number;
  /** The corner the popover grows from, as a `transform-origin`. */
  origin: string;
  /** Set when the popover has to be shorter than its content, and scroll. */
  maxHeight?: number;
}

/**
 * Where a popover of `size` goes for `anchor`. Above or below, it takes the wanted side unless it
 * only fits on the other one, or fits on neither and the other one has more room. A list longer
 * than the room beside its `control` scrolls inside that room: slid back into the window it would
 * lie over the control it belongs to. A menu at the pointer has no control to keep clear, and a
 * sliver of a list is no use to anyone, so those are slid into the window instead.
 */
export function placePopover(
  anchor: Box,
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  {
    side,
    align,
    control,
  }: { side: 'bottom' | 'top' | 'right'; align: 'start' | 'end' | 'center'; control: boolean },
): PopoverPlace {
  const right = anchor.left + anchor.width;
  const bottom = anchor.top + anchor.height;
  let { height } = size;
  let left: number;
  let top: number;
  let up = false;
  let maxHeight: number | undefined;
  if (side === 'right') {
    left = right + POPOVER_GAP;
    top = anchor.top;
    if (left + size.width > viewport.width - POPOVER_EDGE) left = anchor.left - size.width - POPOVER_GAP;
  } else {
    left =
      align === 'end'
        ? right - size.width
        : align === 'center'
          ? anchor.left + anchor.width / 2 - size.width / 2
          : anchor.left;
    const below = viewport.height - POPOVER_EDGE - bottom - POPOVER_GAP;
    const above = anchor.top - POPOVER_GAP - POPOVER_EDGE;
    const [wanted, other] = side === 'top' ? [above, below] : [below, above];
    const stays = height <= wanted || other <= wanted;
    up = side === 'top' ? stays : !stays;
    const room = up ? above : below;
    if (height > room && control && room >= POPOVER_MIN_ROOM) height = maxHeight = room;
    top = up ? anchor.top - POPOVER_GAP - height : bottom + POPOVER_GAP;
  }
  return {
    left: Math.min(viewport.width - size.width - POPOVER_EDGE, Math.max(POPOVER_EDGE, left)),
    top: Math.min(viewport.height - height - POPOVER_EDGE, Math.max(POPOVER_EDGE, top)),
    origin: `${up ? 'bottom' : 'top'} ${align === 'end' ? 'right' : 'left'}`,
    maxHeight,
  };
}

/** How far passing notices stay from the edge of the window, and from what they must not lie on. */
const NOTICE_EDGE = 20;
const NOTICE_GAP = 8;
/** Narrower than this a notice is a column of single words. */
const NOTICE_LEAST = 240;

export interface NoticePlace {
  /** The middle of the notices, from the left of the window. */
  centre: number;
  top?: number;
  bottom?: number;
  /** The most a notice may be wide there, where that is less than it may be elsewhere. */
  maxWidth?: number;
  /** What the things they must not lie on have to leave free at the top of the window. */
  takes?: number;
}

/**
 * Where the passing notices go, as large as `size` all together, so that they lie on none of the
 * things in `keep`: an open dialog, the command palette, the report of an import, and in a small window
 * the tabs and the transport at its lower edge. They belong at the lower edge, in the middle. Else they go beside what is there, else above it, and where there is no
 * room at all the things move down a little and leave it at the top (`takes`).
 */
export function placeNotices(
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  keep: Box[],
): NoticePlace {
  const middle = viewport.width / 2;
  const free = (centre: number, width: number, top: number): boolean =>
    keep.every(
      (box) =>
        box.left >= centre + width / 2 + NOTICE_GAP ||
        box.left + box.width <= centre - width / 2 - NOTICE_GAP ||
        box.top >= top + size.height + NOTICE_GAP ||
        box.top + box.height <= top - NOTICE_GAP,
    );
  if (free(middle, size.width, viewport.height - NOTICE_EDGE - size.height))
    return { centre: middle, bottom: NOTICE_EDGE };

  const left = Math.min(...keep.map((box) => box.left));
  const right = Math.max(...keep.map((box) => box.left + box.width));
  const before = left - 2 * NOTICE_GAP;
  const after = viewport.width - right - 2 * NOTICE_GAP;
  if (Math.max(before, after) >= NOTICE_LEAST) {
    const centre = before > after ? left / 2 : (right + viewport.width) / 2;
    return { centre, bottom: NOTICE_EDGE, maxWidth: Math.max(before, after) };
  }

  // Over the lowest of them that has the room above it.
  for (const { top } of [...keep].sort((a, b) => b.top - a.top)) {
    const at = top - NOTICE_GAP - size.height;
    if (at >= NOTICE_GAP && free(middle, size.width, at))
      return { centre: middle, bottom: viewport.height - top + NOTICE_GAP };
  }
  return { centre: middle, top: NOTICE_GAP, takes: size.height + 2 * NOTICE_GAP };
}

const kept = new Set<HTMLElement>();
const watching = new Set<() => void>();
const keptChanged = () => watching.forEach((fn) => fn());
let resized: ResizeObserver | null = null;

/** Passing notices do not lie on this element for as long as it is in the page, and `on`. */
export function useKeepClear(ref: RefObject<HTMLElement | null>, on = true): void {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !on) return;
    resized ??= new ResizeObserver(keptChanged);
    resized.observe(el);
    kept.add(el);
    keptChanged();
    return () => {
      resized!.unobserve(el);
      kept.delete(el);
      keptChanged();
    };
  }, [ref, on]);
}

/** Hear when what notices must not lie on comes, goes, or takes another size. */
export function watchKept(fn: () => void): () => void {
  watching.add(fn);
  window.addEventListener('resize', fn);
  return () => {
    watching.delete(fn);
    window.removeEventListener('resize', fn);
  };
}

/** Where those things are. Something that is still opening is measured as large as it is going to be. */
export const keptBoxes = (): Box[] =>
  [...kept]
    .map((el) => {
      const rect = el.getBoundingClientRect();
      const [width, height] = [el.offsetWidth, el.offsetHeight];
      return {
        left: rect.left + (rect.width - width) / 2,
        top: rect.top + (rect.height - height) / 2,
        width,
        height,
      };
    })
    .filter((box) => box.width > 0 && box.height > 0);
