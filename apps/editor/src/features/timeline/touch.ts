/**
 * What fingers do on the lanes. A swipe moves the view, wherever it begins, so that nobody edits the
 * film who only looks through it. A tap is a click. A finger that rests on a clip that is selected takes
 * hold of it, and from there on it is the drag of the mouse; one that goes on resting opens the menu.
 * Two fingers zoom around the middle between them.
 *
 * The lanes hear of none of this but the presses that are for them: the events of fingers are taken
 * before they come there, and let through again once a clip is held.
 */
import { useEffect, useRef, type RefObject } from 'react';
import { cmd } from '../../state/commands';
import { useUI } from '../../state/ui';

/** Nearer than this to where it came down, a finger has not moved, in CSS pixels. */
export const SLOP = 8;
/** How long a finger rests on a selected clip until it holds it. */
export const LIFT_MS = 180;
/** How long until the menu opens. */
export const MENU_MS = 500;
/** How far in from the end of a clip a finger takes hold of that end. A narrow clip keeps a middle. */
const END_WIDTH = 22;
/** Two fingers side by side, or one over the other, are at least so far apart. */
const LEAST_GAP = 24;

/** Where a finger is on the page, and which it is. */
export interface Finger {
  target: EventTarget;
  clientX: number;
  clientY: number;
  pointerId: number;
}

/** What the lanes do for it. */
export interface TouchedLanes {
  /** What lies here takes the finger by itself, as it takes a mouse. */
  passes: (at: Finger) => boolean;
  /** Where in the page the selected clip under a finger lies. Null for any other, and where nothing may be edited. */
  holdable: (at: Finger) => { left: number; right: number } | null;
  tap: (at: Finger) => void;
  /** The finger holds the clip, by one of its ends or as a whole. */
  hold: (at: Finger, edge: 'start' | 'end' | null) => void;
  /** Whether the clip that is held has gone anywhere. */
  carried: () => boolean;
  /** The clip is given back as it was. */
  giveBack: () => void;
  menu: (at: Finger) => void;
  /** The furthest the view goes in time. */
  limit: () => number;
}

/** By which end a finger at `x` holds a clip that reaches from `left` to `right`, if by any. */
export function endUnder(x: number, left: number, right: number): 'start' | 'end' | null {
  const reach = Math.min(END_WIDTH, (right - left) / 3);
  return x <= left + reach ? 'start' : x >= right - reach ? 'end' : null;
}

/** A view that was swiped goes on for a moment, slower and slower. Per millisecond, and where it stops. */
const FRICTION = 0.004;
const STANDS_BELOW = 0.04;
const still = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches;

export function useTouch(ref: RefObject<HTMLElement | null>, lanes: TouchedLanes): void {
  const on = useRef(lanes);
  on.current = lanes;
  useEffect(() => {
    const el = ref.current!;
    const body = el.closest<HTMLElement>('.tl__body')!;
    const down = new Map<number, Finger>();
    /** What the first finger is doing. A swipe is one that has moved. */
    let one: { from: Finger; scrollX: number; scrollTop: number; does: 'rests' | 'swipes' | 'holds' } | null =
      null;
    let pinch: { gap: number; ppf: number; x: number; scrollX: number } | null = null;
    let lift: ReturnType<typeof setTimeout> | undefined;
    let menu: ReturnType<typeof setTimeout> | undefined;
    let glide = 0;
    /** The menu has come up under a finger that is still down. Lifted, it chooses nothing there. */
    let answered = false;
    /** How fast the swipe goes, in pixels per millisecond, and when that was last known. */
    let speed = { x: 0, y: 0, at: 0 };

    const settle = () => {
      clearTimeout(lift);
      clearTimeout(menu);
    };
    const giveBack = () => {
      delete el.dataset.held;
      on.current.giveBack();
    };
    const show = (scrollX: number, scrollTop: number) => {
      const now = useUI.getState().scrollX;
      // A view that is out beyond the limit already is not moved back by a touch.
      const to = Math.max(0, Math.min(scrollX, Math.max(now, on.current.limit())));
      if (to !== now) useUI.getState().set({ scrollX: to });
      body.scrollTop = scrollTop;
    };
    const goOn = () => {
      if (still() || performance.now() - speed.at > 60) return;
      let last = performance.now();
      const step = (now: number) => {
        const ms = Math.min(48, now - last);
        last = now;
        const slower = Math.exp(-FRICTION * ms);
        speed.x *= slower;
        speed.y *= slower;
        if (Math.hypot(speed.x, speed.y) < STANDS_BELOW) return;
        show(useUI.getState().scrollX - speed.x * ms, body.scrollTop - speed.y * ms);
        glide = requestAnimationFrame(step);
      };
      glide = requestAnimationFrame(step);
    };
    const between = () => {
      const [a, b] = [...down.values()];
      return {
        gap: Math.max(LEAST_GAP, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)),
        x: (a.clientX + b.clientX) / 2 - el.getBoundingClientRect().left,
      };
    };
    const fingerOf = ({ target, clientX, clientY, pointerId }: PointerEvent): Finger => ({
      target: target ?? el,
      clientX,
      clientY,
      pointerId,
    });

    const onDown = (e: PointerEvent) => {
      if (e.pointerType !== 'touch') return;
      cancelAnimationFrame(glide);
      const at = fingerOf(e);
      if (!down.size && on.current.passes(at)) return;
      e.stopPropagation();
      down.set(e.pointerId, at);
      if (down.size > 1) {
        // While a clip is carried another finger is only in the way.
        if (down.size > 2 || (one?.does === 'holds' && on.current.carried())) return;
        settle();
        if (one?.does === 'holds') giveBack();
        one = null;
        const { ppf, scrollX } = useUI.getState();
        pinch = { ...between(), ppf, scrollX };
        return;
      }
      el.setPointerCapture(e.pointerId);
      const { scrollX } = useUI.getState();
      one = { from: at, scrollX, scrollTop: body.scrollTop, does: 'rests' };
      speed = { x: 0, y: 0, at: 0 };
      const clip = on.current.holdable(at);
      if (clip)
        lift = setTimeout(() => {
          if (one?.does !== 'rests') return;
          one.does = 'holds';
          el.dataset.held = '';
          navigator.vibrate?.(8);
          const now = down.get(at.pointerId) ?? at;
          on.current.hold({ ...now, target: at.target }, endUnder(now.clientX, clip.left, clip.right));
        }, LIFT_MS);
      menu = setTimeout(() => {
        if (!one || one.does === 'swipes' || (one.does === 'holds' && on.current.carried())) return;
        if (one.does === 'holds') giveBack();
        one = null;
        answered = true;
        on.current.menu(at);
      }, MENU_MS);
    };

    const onMove = (e: PointerEvent) => {
      const was = down.get(e.pointerId);
      if (!was) return;
      down.set(e.pointerId, { ...was, clientX: e.clientX, clientY: e.clientY });
      if (one?.does === 'holds' && one.from.pointerId === e.pointerId) {
        if (Math.hypot(e.clientX - one.from.clientX, e.clientY - one.from.clientY) >= SLOP)
          clearTimeout(menu);
        return;
      }
      e.stopPropagation();
      if (pinch && down.size === 2) {
        const { gap, x } = between();
        // Around the middle, which goes along when both fingers do.
        cmd.zoom((pinch.ppf * gap) / pinch.gap / useUI.getState().ppf, Math.max(0, pinch.x));
        useUI.getState().set({ scrollX: Math.max(0, useUI.getState().scrollX - (x - pinch.x)) });
        pinch.x = x;
        return;
      }
      if (!one || one.from.pointerId !== e.pointerId) return;
      const [dx, dy] = [e.clientX - one.from.clientX, e.clientY - one.from.clientY];
      if (one.does === 'rests') {
        if (Math.hypot(dx, dy) < SLOP) return;
        settle();
        // From here on, so that the view does not jump by what it took to know a swipe.
        one = { ...one, does: 'swipes', from: { ...one.from, clientX: e.clientX, clientY: e.clientY } };
        speed.at = performance.now();
        return;
      }
      const now = performance.now();
      const ms = Math.max(1, now - speed.at);
      const [vx, vy] = [(e.clientX - was.clientX) / ms, (e.clientY - was.clientY) / ms];
      speed = { x: 0.6 * speed.x + 0.4 * vx, y: 0.6 * speed.y + 0.4 * vy, at: now };
      show(one.scrollX - dx, one.scrollTop - dy);
    };

    const onUp = (e: PointerEvent) => {
      if (!down.delete(e.pointerId)) return;
      const mine = one?.from.pointerId === e.pointerId ? one : null;
      if (mine) {
        settle();
        one = null;
        // The lanes let go of what they hold.
        delete el.dataset.held;
        if (mine.does === 'holds') return;
      }
      e.stopPropagation();
      if (pinch) {
        if (down.size < 2) pinch = null;
      } else if (mine && e.type === 'pointerup') {
        if (mine.does === 'swipes') goOn();
        else on.current.tap(mine.from);
      }
    };

    const onLift = (e: TouchEvent) => {
      if (answered && e.cancelable) e.preventDefault();
      if (!e.touches.length) answered = false;
    };
    /**
     * The view glides on by itself here. The browser would take the swipe for one of its own as well
     * and, for as long as its glide would last, the next tap for the one that ends it: a button
     * pressed right after a swipe did nothing.
     */
    const onSwipe = (e: TouchEvent) => {
      if (e.cancelable) e.preventDefault();
    };

    const first = { capture: true };
    el.addEventListener('pointerdown', onDown, first);
    el.addEventListener('pointermove', onMove, first);
    el.addEventListener('pointerup', onUp, first);
    el.addEventListener('pointercancel', onUp, first);
    el.addEventListener('touchend', onLift, { passive: false });
    el.addEventListener('touchmove', onSwipe, { passive: false });
    return () => {
      settle();
      cancelAnimationFrame(glide);
      el.removeEventListener('pointerdown', onDown, first);
      el.removeEventListener('pointermove', onMove, first);
      el.removeEventListener('pointerup', onUp, first);
      el.removeEventListener('pointercancel', onUp, first);
      el.removeEventListener('touchend', onLift);
      el.removeEventListener('touchmove', onSwipe);
    };
  }, [ref]);
}
