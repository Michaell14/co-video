/**
 * A finger that rests asks for the menu that a mouse opens with its right button. Some phones say so with a
 * `contextmenu`. An iPhone does not, and here it is made for it, so that whoever has a menu has one place to
 * offer it from (`onContextMenu`), whatever it is asked with.
 *
 * The press ends as the menu comes. What it had begun, a drag from the library, a fader, the playhead, is told
 * by a `pointercancel`, and nobody hears of the finger that is still down, nor takes its lift for a tap.
 */
import { isTextEntry } from './layers';

/** How long a finger rests until the menu opens. */
export const MENU_MS = 500;
/** Nearer than this to where it came down, a finger has not moved, in CSS pixels. */
export const SLOP = 8;

let down: { id: number; x: number; y: number; target: Element } | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
/** The finger whose menu is open. What else it does until it has been lifted is for nobody. */
let answered: number | null = null;

/** Whether what asks for a menu is a finger: one from a phone does not say it in the same words everywhere. */
export const byFinger = (e: Event): boolean => down !== null || (e as PointerEvent).pointerType === 'touch';

function letGo(): void {
  clearTimeout(timer);
  down = null;
}

/** The menu has come: the press is over for everybody who has begun something with it. */
function answer({ id, x, y, target }: NonNullable<typeof down>): void {
  letGo();
  answered = null;
  target.dispatchEvent(
    new PointerEvent('pointercancel', {
      bubbles: true,
      pointerId: id,
      pointerType: 'touch',
      isPrimary: true,
      clientX: x,
      clientY: y,
    }),
  );
  for (let el: Element | null = target; el; el = el.parentElement)
    if (el.hasPointerCapture(id)) el.releasePointerCapture(id);
  answered = id;
}

function ask(): void {
  const finger = down;
  if (!finger?.target.isConnected) return letGo();
  const taken = !finger.target.dispatchEvent(
    new PointerEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      pointerId: finger.id,
      pointerType: 'touch',
      clientX: finger.x,
      clientY: finger.y,
    }),
  );
  // Whoever hears of it has answered by now, through `onAsked`. Where nobody has a menu, it is a long tap.
  if (!taken) letGo();
}

/** Listen for resting fingers in the whole page. Returns how to stop that. */
export function watchHolds(): () => void {
  const onDown = (e: PointerEvent) => {
    if (e.isPrimary) answered = null;
    letGo();
    // Two fingers want something else. In a field the phone has a menu of its own, and in a menu that is open
    // there is none to ask for: however slowly a row is pressed, it is a press.
    if (e.pointerType !== 'touch' || !e.isPrimary || !(e.target instanceof Element)) return;
    if (isTextEntry(e.target) || e.target.closest('.popover')) return;
    down = { id: e.pointerId, x: e.clientX, y: e.clientY, target: e.target };
    timer = setTimeout(ask, MENU_MS);
  };
  const onMove = (e: PointerEvent) => {
    if (e.pointerId === answered) return e.stopImmediatePropagation();
    if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) >= SLOP) letGo();
  };
  const onUp = (e: PointerEvent) => {
    if (e.pointerId === answered) return e.stopImmediatePropagation();
    if (e.pointerId === down?.id) letGo();
  };
  /** One of the phone's own, after the menu has come: on some it is sent as the finger is lifted. */
  const onLate = (e: MouseEvent) => {
    if (answered === null || (e as Partial<PointerEvent>).pointerType === 'mouse') return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  /** Somebody has opened a menu for a finger that is down, whoever said that it rests. */
  const onAsked = (e: MouseEvent) => {
    if (down && e.defaultPrevented) answer(down);
  };
  const onLift = (e: TouchEvent) => {
    if (answered !== null && e.cancelable) e.preventDefault();
  };
  const first = { capture: true };
  window.addEventListener('pointerdown', onDown, first);
  window.addEventListener('pointermove', onMove, first);
  window.addEventListener('pointerup', onUp, first);
  window.addEventListener('pointercancel', onUp, first);
  window.addEventListener('contextmenu', onLate, first);
  window.addEventListener('contextmenu', onAsked);
  window.addEventListener('touchend', onLift, { capture: true, passive: false });
  return () => {
    letGo();
    window.removeEventListener('pointerdown', onDown, first);
    window.removeEventListener('pointermove', onMove, first);
    window.removeEventListener('pointerup', onUp, first);
    window.removeEventListener('pointercancel', onUp, first);
    window.removeEventListener('contextmenu', onLate, first);
    window.removeEventListener('contextmenu', onAsked);
    window.removeEventListener('touchend', onLift, first);
  };
}
