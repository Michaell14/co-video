/* Design-system primitives. Small, dependency-free and keyboard friendly. */
import { Check, ChevronDown, ChevronLeft, ChevronRight, Search } from 'lucide-react';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type MouseEventHandler,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type Ref,
  type RefObject,
} from 'react';
import { createPortal, flushSync } from 'react-dom';
import { isPhone } from '../features/share/device';
import { ariaKeys } from '../state/keys';
import { useDrag } from './dnd';
import { watchHolds } from './hold';
import {
  focusables,
  handFocus,
  isTextEntry,
  isTopLayer,
  keptBoxes,
  lastPointer,
  layerOpen,
  placeNotices,
  placePopover,
  placeTip,
  spendKeys,
  trapTab,
  typeAhead,
  useKeepClear,
  useLayer,
  usingKeyboard,
  watchKept,
  windowOpens,
  type PopoverPlace,
} from './layers';
import { type Standing, staying as stayingBeside } from './notices';
import { guardTyping, whenLost } from './strayKeys';
import { said } from './said';
import { isDoublePress, isDrag, type Press } from './press';
import { isSliderKey, sliderKey } from './slider';
import { unitInWords } from './spoken';
import { useOneStop, useToolbar } from './toolbar';

export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}

/**
 * Where in the page an event happened. One sent to the window itself happened at no node: it is
 * inside nothing, and `contains` does not take a window for an answer.
 */
const nodeOf = (target: EventTarget | null): Node | null => (target instanceof Node ? target : null);

/** The element an event happened at, when that is `root` or something inside it. */
function within(root: Element, target: EventTarget | null): Element | null {
  return target instanceof Element && root.contains(target) ? target : null;
}

// ──────────────────────────────────────────────────────────────── kbd ──

const KEY_LABELS: Record<string, string> = {
  mod: isMac ? '⌘' : 'Ctrl',
  shift: isMac ? '⇧' : 'Shift',
  alt: isMac ? '⌥' : 'Alt',
  ctrl: isMac ? '⌃' : 'Ctrl',
  space: 'Space',
  delete: isMac ? '⌫' : 'Del',
  backspace: '⌫',
  enter: '↵',
  escape: 'Esc',
  arrowleft: '←',
  arrowright: '→',
  arrowup: '↑',
  arrowdown: '↓',
  home: 'Home',
  end: 'End',
  equal: '+',
  minus: '−',
  backslash: '\\',
  comma: ',',
  period: '.',
  slash: '/',
  quote: "'",
};

/** Render a shortcut such as `mod+shift+z`. */
export function Kbd({ keys }: { keys: string }) {
  const parts = keys.split('+').map((k) => KEY_LABELS[k] ?? k.toUpperCase());
  return (
    <span className="kbd-group">
      {parts.map((p, i) => (
        <kbd className="kbd" key={i}>
          {p}
        </kbd>
      ))}
    </span>
  );
}

// ──────────────────────────────────────────────────────────── tooltip ──

interface TipState {
  text: ReactNode;
  keys?: string;
  /** The element the tip belongs to, in viewport coordinates. */
  anchor: DOMRect;
  place: TipSide;
}

type TipSide = 'top' | 'bottom' | 'right';

let showTip: (t: TipState | null) => void = () => {};
let tipTimer: ReturnType<typeof setTimeout> | undefined;
/** Whether a tip is on the screen, and not only waiting to be. */
let tipShown = false;
let lastTipAt = 0;

export function TooltipLayer() {
  const [tip, setTip] = useState<TipState | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    showTip = setTip;
    return () => {
      showTip = () => {};
    };
  }, []);
  // Placed once its size is known, so a tip beside a window edge is moved in rather than cut off.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !tip) return;
    const { left, top } = placeTip(
      tip.anchor,
      { width: el.offsetWidth, height: el.offsetHeight },
      { width: window.innerWidth, height: window.innerHeight },
      tip.place,
    );
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  }, [tip]);
  if (!tip) return null;
  return createPortal(
    <div ref={ref} className="tooltip" role="tooltip">
      <span>{said(tip.text)}</span>
      {tip.keys && <Kbd keys={tip.keys} />}
    </div>,
    document.body,
  );
}

let unwatchTip = () => {};
/** The element whose tip, waiting or showing, the keyboard asked for by arriving there. */
let keyboardTip: Element | null = null;

/**
 * Follow the element a tooltip belongs to for as long as its tip is waiting or showing. The
 * pointer leaving is not the only way a tip stops being true, and the others send no
 * pointerleave: the element is taken out of the page under a pointer that stays where it is (a
 * tab switched from the keyboard), it scrolls away, or the person turns to the keyboard or to
 * another window. `arrived` is a tip asked for by the keyboard arriving at the element, and `why` one
 * that says why the element is off: that is the answer to the keys pressed on it, so they leave it up.
 */
function watchTip(anchor: Element, arrived: boolean, why = false): void {
  // The pointer coming over the element the keyboard was brought to leaves the tip the
  // keyboard's. It need not have moved for that: scrolled into view, the element may come to
  // lie under a pointer that was resting there.
  const byKeyboard = arrived || keyboardTip === anchor;
  unwatchTip();
  keyboardTip = byKeyboard ? anchor : null;
  const removed = new MutationObserver(() => {
    if (!anchor.isConnected) hideTip();
  });
  removed.observe(document.body, { childList: true, subtree: true });
  const onScroll = (e: Event) => {
    // The window scrolls everything in it.
    if (nodeOf(e.target)?.contains(anchor) ?? true) hideTip();
  };
  const watchScroll = () => window.addEventListener('scroll', onScroll, true);
  // The keyboard arriving at an element scrolls it into view, and the page is told of that
  // scroll with its next frame, ahead of the frame's own callbacks. That scroll is how the
  // element came to be where the tip will point: only the ones after it take the tip away.
  const settled = byKeyboard ? requestAnimationFrame(watchScroll) : 0;
  if (!byKeyboard) watchScroll();
  const onKey = (e: KeyboardEvent) => {
    if (why && e.key !== 'Escape') return;
    // Escape pressed on a tip the keyboard brought up asks for the tip to go, and that is all
    // the press does, however long it is held. Passed on, it would drop the editor's selection,
    // and with the selection often the very control the keyboard is on. In a dialog or a menu
    // the key stays theirs: they close for it, and what the tip was on goes with them.
    if (e.key === 'Escape' && byKeyboard && tipShown && !layerOpen()) {
      e.preventDefault();
      e.stopImmediatePropagation();
      spendKeys();
    }
    hideTip();
  };
  // The timeline moves its content under the wheel without scrolling anything.
  window.addEventListener('wheel', hideTip, { capture: true, passive: true });
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('blur', hideTip);
  unwatchTip = () => {
    keyboardTip = null;
    removed.disconnect();
    cancelAnimationFrame(settled);
    window.removeEventListener('scroll', onScroll, true);
    window.removeEventListener('wheel', hideTip, true);
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('blur', hideTip);
    unwatchTip = () => {};
  };
}

/** The same, only while `asks` says of the element that it has something to add to what is seen. */
export function tipWhen(
  asks: (el: Element) => boolean,
  text: ReactNode,
  keys?: string,
  place: 'top' | 'bottom' = 'bottom',
) {
  const t = tip(text, keys, place);
  return {
    ...t,
    onPointerEnter: (e: React.PointerEvent) => {
      if (asks(e.currentTarget)) t.onPointerEnter(e);
    },
    onFocusCapture: (e: React.FocusEvent) => {
      if (asks(e.currentTarget)) t.onFocusCapture(e);
    },
  };
}

/**
 * The same for a text that is cut off where there is no room for all of it: it shows the whole of it
 * then, and nothing where it can all be read. `inside` finds the element that is cut in one that holds
 * more than that.
 */
export const whenCut = (text: string, place: 'top' | 'bottom' = 'bottom', inside?: string) =>
  tipWhen(
    (el) => {
      const of = inside ? el.querySelector(inside) : el;
      return !!of && of.scrollWidth > of.clientWidth;
    },
    <bdi>{text}</bdi>,
    undefined,
    place,
  );

/** Hide any visible tooltip (call from your own pointer-down handler when it replaces the tip's). */
export function hideTip(): void {
  clearTimeout(tipTimer);
  unwatchTip();
  tipShown = false;
  showTip(null);
}

/** How long a tap shows why something cannot be pressed: a finger has nothing to rest there with. */
const TAPPED_TIP_MS = 2000;

/** The words of a tip on something that is off: what it is called, and why it cannot be pressed now. */
export const offTip = (name: ReactNode, why: string): ReactNode => (
  <span className="tip-off">
    <b>{name}</b>
    {why}
  </span>
);

/**
 * Props to spread on any element to give it a tooltip. It shows for the pointer resting on the
 * element and for the keyboard arriving at it: for many icon buttons it is the only label there
 * is to see. Any key pressed afterwards takes it away again (`watchTip`), Escape included.
 *
 * With `why` the tip is the answer to a press as well: it says why the thing is off, so a press
 * leaves it up, and a tap brings it up for a moment. `now` is for one that is not waited for.
 */
export function tip(
  text: ReactNode,
  keys?: string,
  place: TipSide = 'bottom',
  { why, now }: { why?: boolean; now?: boolean } = {},
) {
  const show = (anchor: Element, arrived: boolean, tapped = false) => {
    clearTimeout(tipTimer);
    watchTip(anchor, arrived, why);
    // After the first tooltip, neighbours appear instantly: scanning a toolbar should feel fluid.
    const delay = now || tapped || performance.now() - lastTipAt < 400 ? 0 : 450;
    const appear = () => {
      // A menu grows to its size as it opens. Until it has, its entries do not reach as far as they
      // will, and a tip beside one of them would lie over the menu.
      if (anchor.closest('.popover')?.getAnimations().length) {
        tipTimer = setTimeout(appear, 16);
        return;
      }
      tipShown = true;
      // Measured as the tip appears: the element may have been scrolled into view since the tip
      // was asked for.
      showTip({ text, keys, anchor: anchor.getBoundingClientRect(), place });
      if (tapped) tipTimer = setTimeout(hideTip, TAPPED_TIP_MS);
    };
    tipTimer = setTimeout(appear, delay);
  };
  const leave = () => {
    hideTip();
    lastTipAt = performance.now();
  };
  return {
    onPointerEnter: (e: React.PointerEvent) => {
      // Something carried across the page is on its way to where it will be dropped: what it
      // passes over on the way is not being asked about.
      if (e.pointerType === 'touch' || lastPointer() === 'touch' || useDrag.getState().payload) return;
      show(e.currentTarget, false);
    },
    onPointerLeave: (e?: React.PointerEvent) => {
      // A finger that is lifted leaves at once, and what it asked for has just come up.
      if (why && e?.pointerType === 'touch') return;
      leave();
    },
    onPointerDown: (e?: React.PointerEvent) => {
      if (!why) hideTip();
      else if (e?.pointerType === 'touch') {
        show(e.currentTarget, false, true);
      }
    },
    // The capturing handlers, so that an element's own `onFocus` and `onBlur` stay its own
    // whichever is spread last.
    onFocusCapture: (e: React.FocusEvent) => {
      // Focus that a press of the pointer left behind is not a question (a text field shows it
      // as visible all the same), and neither is focus on something inside the element.
      const asked =
        e.target === e.currentTarget && usingKeyboard() && e.currentTarget.matches(':focus-visible');
      if (asked) show(e.currentTarget, true);
    },
    onBlurCapture: (e: React.FocusEvent) => {
      if (e.target === e.currentTarget) leave();
    },
  };
}

// ──────────────────────────────────────────────────────────── buttons ──

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'default' | 'primary' | 'ghost' | 'danger';
  size?: 'sm' | 'md' | 'lg';
  block?: boolean;
  icon?: ReactNode;
  /** What the button's own press began is still under way; see `useBusy`. */
  busy?: boolean;
  /** Why it cannot be pressed now; see `offProps`. `disabled` is for a button that waits for its form. */
  off?: string | false | null;
  ref?: Ref<HTMLButtonElement>;
}

/** A press on a busy button is nobody's: not its own, and not that of whatever it stands in. */
const swallow: MouseEventHandler = (e) => {
  e.preventDefault();
  e.stopPropagation();
};

/**
 * Space presses a button as it comes up, whenever that is: let down on a busy button and let go
 * once the work is over, it would press the button that is ready again. Refused as it goes down,
 * it has nothing to press as it comes up.
 */
const refuse = (e: React.KeyboardEvent) => {
  if (e.key === ' ') e.preventDefault();
};

/**
 * What a button carries for as long as what its own press began is under way, in place of being
 * switched off for that time. Switched off it would drop the keyboard: a browser takes focus from
 * a control as it is disabled, and the next Tab starts again from the top of the dialog or the
 * page. A busy button stays where it is and says that it is at work. It only does not act: Enter
 * and Space press a button as the pointer does, and none of them reaches `onClick`.
 *
 * `Button` takes this as its `busy`, and looks then as it does switched off. Nothing turns in it:
 * most of these buttons stand in dialogs, over a backdrop that is blurred live, and anything that
 * moves there has the whole page composited again for every frame it moves (see ui.css). A call
 * site whose work takes long says so in the button's words. A button of another kind (a card
 * pressed as a whole) spreads the result itself.
 *
 * Keeping the keyboard, the button also keeps getting the repeats of a key that stays down, and
 * the work may be over within milliseconds: a held Enter would start it again with every repeat
 * from then on. A key that is down as the work begins has set it going, and one that is down as
 * it ends was refused while it ran, by the button or by a field that asks as the button does.
 * Either has done its work until it is let go; pressed anew, it acts.
 */
export function useBusy<T extends Element>(busy: boolean | undefined, onClick?: MouseEventHandler<T>) {
  useLayoutEffect(() => {
    if (!busy) return;
    spendKeys();
    return spendKeys;
  }, [busy]);
  return busy
    ? { 'aria-disabled': true, 'aria-busy': true, onClick: swallow, onKeyDown: refuse }
    : { onClick };
}

/**
 * What a control carries that cannot be pressed at the moment. It is not switched off: a browser takes
 * the pointer and the keyboard from a control that is, and then there is no asking it why. It keeps
 * its place, says `why`, and does nothing. It is no stop for Tab, and one the keyboard is on as it goes
 * off keeps the keyboard.
 */
export const offProps = (why: string) => ({
  'aria-disabled': true,
  'aria-description': why,
  tabIndex: -1,
  onClick: swallow,
});

export function Button({
  variant = 'default',
  size = 'md',
  block,
  icon,
  busy,
  off,
  className,
  children,
  onClick,
  ...rest
}: ButtonProps) {
  // Switched off for a reason of its own, it is simply off: nobody is waiting on it.
  const press = useBusy(!!busy && !rest.disabled, onClick);
  return (
    <button
      type="button"
      className={cx(
        'btn',
        variant !== 'default' && `btn--${variant}`,
        size !== 'md' && `btn--${size}`,
        block && 'btn--block',
        className,
      )}
      {...rest}
      {...press}
      {...(off && { ...tip(off, undefined, 'bottom', { why: true }), ...offProps(off) })}
    >
      {icon}
      {children}
    </button>
  );
}

interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'disabled'> {
  label: string;
  /** What it does, in a sentence that the tooltip shows in place of a name that does not say it. */
  hint?: string;
  /**
   * What it is called read out, where that has to say more than the tooltip does: which of several
   * things it is for. For one that is on or off this does not change with it: `active` says that.
   */
  says?: string;
  keys?: string;
  active?: boolean;
  /** It is for several things, and on for some of them only. */
  mixed?: boolean;
  small?: boolean;
  tipPlace?: 'top' | 'bottom';
  /** Why it cannot be pressed now; see `offProps`. */
  off?: string | false | null;
}

export function IconButton({
  label,
  hint,
  says,
  keys,
  active,
  mixed,
  small,
  tipPlace,
  off,
  className,
  children,
  ...rest
}: IconButtonProps) {
  const t = off
    ? tip(offTip(hint ?? label, off), undefined, tipPlace, { why: true })
    : tip(hint ?? label, keys, tipPlace);
  return (
    <button
      type="button"
      aria-label={says ?? label}
      aria-description={hint}
      aria-keyshortcuts={keys && ariaKeys(keys, isMac)}
      aria-pressed={mixed ? 'mixed' : active}
      data-active={active && !mixed ? 'true' : undefined}
      className={cx('icon-btn', small && 'icon-btn--sm', className)}
      {...rest}
      {...(off && offProps(off))}
      onPointerEnter={t.onPointerEnter}
      onPointerLeave={t.onPointerLeave}
      onPointerDown={(e) => {
        t.onPointerDown(e);
        if (!off) rest.onPointerDown?.(e);
      }}
      onFocusCapture={t.onFocusCapture}
      onBlurCapture={t.onBlurCapture}
    >
      {children}
    </button>
  );
}

/** A row of buttons that is one stop of Tab, with the arrow keys inside (see `useOneStop`). */
export function ButtonRow({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <div ref={ref} className={cx('btn-row', className)} {...useToolbar(ref, label)}>
      {children}
    </div>
  );
}

const CHOSEN = '[aria-pressed="true"]';

/** A row of chips of which one is chosen. For Tab it is one stop, and that is the chosen one. */
export function Chips({
  label,
  className = 'chips',
  children,
}: {
  label: string;
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useOneStop(ref, { chosen: CHOSEN });
  return (
    <div ref={ref} className={className} role="group" aria-label={label}>
      {children}
    </div>
  );
}

// ───────────────────────────────────────────────────────────── labels ──

/** The id of the text that names the controls of the row they are in. */
const LabelCtx = createContext<string | undefined>(undefined);

/**
 * A label and the controls it names: a row of a property panel or of a form. The kit's fields,
 * sliders, selects, switches and segmented controls inside it take their accessible name from its
 * `LabelText`, unless they are given one of their own.
 */
export function Labelled({ className, children }: { className?: string; children: ReactNode }) {
  const id = useId();
  return (
    <LabelCtx.Provider value={id}>
      <div className={className}>{children}</div>
    </LabelCtx.Provider>
  );
}

/**
 * The words of a `Labelled` row's label. Only the words: a button that shares the label's place
 * (a keyframe toggle) stays outside, or its own name would be read as part of every control's.
 */
export function LabelText({ children }: { children: ReactNode }) {
  return <span id={useContext(LabelCtx)}>{children}</span>;
}

/** `aria-label` and `aria-labelledby` for a control: its own name if it has one, else the row's. */
function useName(own: string | undefined, ...parts: (string | false | undefined)[]) {
  const row = useContext(LabelCtx);
  if (own || !row) return { 'aria-label': own };
  return { 'aria-labelledby': [row, ...parts].filter(Boolean).join(' ') };
}

// ───────────────────────────────────────────────────────────── slider ──

export interface GestureProps {
  /** Called once when an interaction begins. */
  onStart?: () => void;
  /** Called once when it ends. */
  onEnd?: () => void;
}

interface SliderProps extends GestureProps {
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
  /** Value restored on double-click, and by Delete from the keyboard. */
  defaultValue?: number;
  /** Draw the fill from this value instead of from the minimum (bipolar controls). */
  origin?: number;
  disabled?: boolean;
  /** What the slider sets. In a `Labelled` row it need not be given: the row's label says it. */
  ariaLabel?: string;
  /** The value as it is read out (`L20`, `+3.5 dB`), where the bare number would say too little. */
  valueText?: (value: number) => string;
}

/** Half the thumb's width (`.slider__thumb` in ui.css). */
const SLIDER_INSET = 5.5;

/**
 * A run of key presses on a slider is one interaction, as one drag is, and whoever writes the
 * value makes one undo step of it: `onStart` comes before its first press, `onEnd` once the keys
 * have rested this long, the slider has lost the keyboard or it has been taken away.
 */
export const KEY_RUN_MS = 600;

/**
 * What ends each run of key presses under way, by the thumb the run is on. Any key that is not
 * the slider's own is the keyboard doing something else, and the run is over: a shortcut may
 * select another clip and leave the slider in place, working that clip, or make an edit of its
 * own. Neither that edit nor the presses after it belong in the undo step the run began.
 */
const keyRuns = new Map<() => void, EventTarget>();

if (typeof window !== 'undefined') {
  // Added as the module loads, so it hears of a key ahead of whoever acts on it, and of the keys
  // that someone takes before they reach the slider.
  window.addEventListener(
    'keydown',
    (e) => {
      for (const [end, thumb] of keyRuns) if (e.target !== thumb || !isSliderKey(e)) end();
    },
    true,
  );
}

/** Whether a finger that came down at `from` goes along the slider, and not up or down the panel. */
const sideways = (from: Press, to: { clientX: number; clientY: number }): boolean =>
  Math.abs(to.clientX - from.x) > Math.abs(to.clientY - from.y);

export function Slider({
  value,
  min,
  max,
  step,
  onChange,
  onStart,
  onEnd,
  defaultValue,
  origin,
  disabled,
  ariaLabel,
  valueText,
}: SliderProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(false);
  // The latest press: whether it was the second of a double-click, and whether it became a drag.
  const press = useRef<(Press & { second: boolean; dragged: boolean }) | null>(null);
  // A finger that has come down here and may still be on its way past, up or down the panel.
  const passing = useRef<Press | null>(null);
  const name = useName(ariaLabel);
  // The timer that ends the run of key presses under way.
  const run = useRef<ReturnType<typeof setTimeout> | null>(null);
  const ended = useRef(onEnd);
  useLayoutEffect(() => {
    ended.current = onEnd;
  });
  const endRun = useCallback(() => {
    if (run.current === null) return;
    clearTimeout(run.current);
    run.current = null;
    keyRuns.delete(endRun);
    ended.current?.();
  }, []);
  // What the last key press asked for, for as long as the value has not moved since. Whoever
  // takes the value may round it, and a press that rounds away leaves the slider where it was:
  // the next press goes on from what was asked, or a slider of whole numbers would never move.
  const asked = useRef<number | null>(null);
  useLayoutEffect(() => {
    asked.current = null;
  }, [value]);
  // A slider taken away in the middle of a run has ended it.
  useEffect(() => endRun, [endRun]);
  const span = max - min || 1;
  const frac = (v: number) => Math.min(1, Math.max(0, (v - min) / span));
  // The thumb stays inside the slider's own box, so its centre travels between the two insets.
  const at = (f: number) => `calc(${SLIDER_INSET}px + ${f} * (100% - ${2 * SLIDER_INSET}px))`;
  const fromX = (clientX: number) => {
    const r = ref.current!.getBoundingClientRect();
    const travel = Math.max(1, r.width - 2 * SLIDER_INSET);
    let v = min + ((clientX - r.left - SLIDER_INSET) / travel) * span;
    if (step) v = Math.round(v / step) * step;
    return Math.min(max, Math.max(min, v));
  };
  const take = (e: ReactPointerEvent<HTMLElement>, from: Press) => {
    const prev = press.current;
    const second = defaultValue !== undefined && !!prev && !prev.second && isDoublePress(prev, from);
    press.current = { ...from, second, dragged: false };
    setActive(true);
    endRun();
    // The second press of a double-click asks for the reset that follows it: jumping to the
    // pointer again would put a second step between the old value and the default. It changes
    // nothing unless it turns into a drag, which carries on the step the first press began.
    if (second) return;
    onStart?.();
    onChange(fromX(e.clientX));
  };
  const letGo = () => {
    setActive(false);
    onEnd?.();
  };
  const o = origin ?? min;
  const a = frac(Math.min(o, value));
  const b = frac(Math.max(o, value));
  return (
    <div
      ref={ref}
      className="slider"
      data-active={active}
      style={disabled ? { opacity: 0.4, pointerEvents: 'none' } : undefined}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        const from = { time: e.timeStamp, x: e.clientX, y: e.clientY };
        e.currentTarget.setPointerCapture(e.pointerId);
        // A panel is scrolled with the finger wherever it comes down, which must change nothing: a
        // finger has the slider once it goes sideways, or comes up again where it was.
        if (e.pointerType === 'touch') passing.current = from;
        else take(e, from);
      }}
      onPointerMove={(e) => {
        const from = passing.current;
        if (from && isDrag(from, e.clientX, e.clientY) && sideways(from, e)) {
          passing.current = null;
          take(e, from);
        }
        const held = press.current;
        if (!active || !held) return;
        held.dragged ||= isDrag(held, e.clientX, e.clientY);
        if (held.second && !held.dragged) return;
        onChange(fromX(e.clientX));
      }}
      onPointerUp={(e) => {
        const from = passing.current;
        passing.current = null;
        if (from && !isDrag(from, e.clientX, e.clientY)) take(e, from);
        else if (!active) return;
        e.currentTarget.releasePointerCapture(e.pointerId);
        letGo();
      }}
      onPointerCancel={() => {
        // The panel has taken the finger, to be scrolled.
        passing.current = null;
        if (active) letGo();
      }}
      onDoubleClick={() => {
        // The browser goes by the timing of the presses alone: one that became a drag has set a
        // value and is not asking for the default.
        if (defaultValue === undefined || press.current?.dragged) return;
        // No onStart: the reset belongs to the undo step the first press of the double-click began.
        onChange(defaultValue);
        onEnd?.();
      }}
    >
      <div className="slider__track">
        <div
          className="slider__fill"
          style={{ left: a === 0 ? 0 : at(a), right: b === 1 ? 0 : `calc(100% - ${at(b)})` }}
        />
      </div>
      {origin !== undefined && origin > min && origin < max && (
        <div className="slider__center" style={{ left: at(frac(origin)) }} />
      )}
      {/* The thumb is the slider for the keyboard and for assistive technology. The pointer works
          the whole control and never lands on the thumb itself (ui.css), so a press does not
          leave the keyboard here: the arrow keys stay the editor's for someone using the mouse. */}
      <div
        className="slider__thumb"
        style={{ left: at(frac(value)) }}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        {...name}
        aria-valuemin={min}
        aria-valuemax={max}
        // A value beyond the range is shown at the end it lies past: the position can say no more.
        aria-valuenow={Number(Math.min(max, Math.max(min, value)).toPrecision(6))}
        aria-valuetext={valueText?.(value)}
        aria-disabled={disabled || undefined}
        onBlur={() => {
          asked.current = null;
          endRun();
        }}
        onKeyDown={(e) => {
          // With these the same keys are the editor's shortcuts.
          if (e.ctrlKey || e.metaKey || e.altKey) return;
          const from = asked.current ?? value;
          const next = sliderKey(e.key, e.shiftKey, from, { min, max, step, defaultValue });
          if (next === undefined) return;
          // The slider's keys are its own while it has the keyboard, also where one of them has
          // nothing to do: Delete must not go on to delete the selected clips.
          e.preventDefault();
          e.stopPropagation();
          // Nothing to do: no default to go back to, or the slider is where the key would put it
          // (a step past the end of the range). Writing that again would begin an undo step for
          // nothing, and where the value shown stands in for one beyond the range, replace it.
          if (next === null || next === from) return;
          if (run.current === null) {
            onStart?.();
            keyRuns.set(endRun, e.currentTarget);
          } else clearTimeout(run.current);
          run.current = setTimeout(endRun, KEY_RUN_MS);
          asked.current = next;
          onChange(next);
        }}
      />
    </div>
  );
}

// ───────────────────────────────────────────────────── typed entries ──

/**
 * Fields holding text that is not applied yet. Each is told of every press, to settle on it:
 * where the press was, or `null` for one that was nowhere in the page.
 */
const pendingEntries = new Set<(pressed: Node | null) => void>();

if (typeof window !== 'undefined') {
  // Added as the module loads, so it runs ahead of every listener a component adds: nothing may
  // act on a press (select another clip, close the layer the field is in) before the entry that
  // press ends has been applied.
  window.addEventListener(
    'pointerdown',
    (e) => {
      for (const settle of pendingEntries) settle(nodeOf(e.target));
    },
    true,
  );
}

/**
 * Text typed into `field`, applied when the field is left. Losing focus is too late for a press
 * elsewhere: the press can change what the field stands for (it selects another clip) or take the
 * field away before focus moves, so the entry is applied the moment the press begins, while the
 * field still stands for what the text was typed for. It is applied by the field as it is then,
 * not as it was when the typing began: its handlers write on top of the values they were rendered
 * with, and those may have changed in the meantime. An entry whose field goes away for any other
 * reason goes with it, because what it was typed for is gone.
 */
function useEntry(field: RefObject<HTMLElement | null>, apply: (text: string) => void) {
  const [text, setText] = useState<string | null>(null);
  // Readable in the same tick it changes: Enter and Escape blur the field from inside their own
  // handler, and that blur must see what they just decided.
  const typed = useRef<string | null>(null);
  const edit = (next: string | null) => {
    typed.current = next;
    setText(next);
  };
  const commit = () => {
    const entered = typed.current;
    if (entered === null) return;
    edit(null);
    apply(entered);
  };
  const latest = useRef(commit);
  useLayoutEffect(() => {
    latest.current = commit;
  });
  const pending = text !== null;
  useLayoutEffect(() => {
    if (!pending) return;
    const settle = (pressed: Node | null) => {
      if (!field.current?.contains(pressed)) latest.current();
    };
    pendingEntries.add(settle);
    return () => void pendingEntries.delete(settle);
  }, [pending, field]);
  return { text, edit, commit };
}

// ─────────────────────────────────────────────────────── number field ──

interface NumberFieldProps extends GestureProps {
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  /** Change per pixel of horizontal drag (and per arrow key press). */
  step?: number;
  precision?: number;
  suffix?: string;
  prefix?: ReactNode;
  /** Display scale: shows value × scale (e.g. 100 for percentages). */
  scale?: number;
  defaultValue?: number;
  disabled?: boolean;
  style?: CSSProperties;
  mixed?: boolean;
  ariaLabel?: string;
  /** The value at this moment, where it moves without the field being drawn again. */
  now?: () => number;
}

/** A numeric input you can drag sideways to scrub, like every pro creative tool. */
export function NumberField({
  value,
  onChange,
  onStart,
  onEnd,
  min = -Infinity,
  max = Infinity,
  step = 1,
  precision = 0,
  suffix,
  prefix,
  scale = 1,
  defaultValue,
  disabled,
  style,
  mixed,
  ariaLabel,
  now,
}: NumberFieldProps) {
  const [scrubbing, setScrubbing] = useState(false);
  const drag = useRef<{ x: number; v: number; moved: boolean } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // A letter before the number (W and H, X and Y) tells two fields of one row apart.
  const prefixId = useId();
  const name = useName(ariaLabel, typeof prefix === 'string' && prefixId);
  const clampV = (v: number) => Math.min(max, Math.max(min, v));
  const shown = mixed ? '—' : (value * scale).toFixed(precision);
  const entry = useEntry(inputRef, (text) => {
    const n = parseFloat(text.replace(',', '.'));
    if (!Number.isFinite(n)) return;
    onStart?.();
    onChange(clampV(n / scale));
    onEnd?.();
  });

  return (
    <div
      className="field num"
      data-scrubbing={scrubbing}
      style={{ ...style, ...(disabled ? { opacity: 0.4, pointerEvents: 'none' } : null) }}
    >
      {prefix && (
        <span className="field__prefix" id={prefixId}>
          {prefix}
        </span>
      )}
      <input
        ref={inputRef}
        {...name}
        aria-description={suffix && unitInWords(suffix)}
        value={entry.text ?? shown}
        data-dirty={entry.text !== null ? '' : undefined}
        inputMode="decimal"
        spellCheck={false}
        onChange={(e) => entry.edit(e.target.value)}
        onBlur={entry.commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            entry.commit();
            inputRef.current?.blur();
          } else if (e.key === 'Escape') {
            entry.edit(null);
            inputRef.current?.blur();
          } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            const mult = e.shiftKey ? 10 : e.altKey ? 0.1 : 1;
            const dir = e.key === 'ArrowUp' ? 1 : -1;
            entry.edit(null);
            onStart?.();
            onChange(clampV((now?.() ?? value) + dir * step * mult));
            onEnd?.();
          }
          e.stopPropagation();
        }}
        onPointerDown={(e) => {
          if (e.button !== 0 || document.activeElement === inputRef.current) return;
          e.preventDefault();
          drag.current = { x: e.clientX, v: now?.() ?? value, moved: false };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          const dx = e.clientX - d.x;
          if (!d.moved) {
            if (Math.abs(dx) < 3) return;
            d.moved = true;
            setScrubbing(true);
            onStart?.();
          }
          const mult = e.shiftKey ? 10 : e.altKey ? 0.1 : 1;
          onChange(clampV(d.v + dx * step * mult));
        }}
        onPointerUp={(e) => {
          const d = drag.current;
          if (!d) return;
          drag.current = null;
          e.currentTarget.releasePointerCapture(e.pointerId);
          if (d.moved) {
            setScrubbing(false);
            onEnd?.();
          } else {
            inputRef.current?.focus();
            inputRef.current?.select();
          }
        }}
        onDoubleClick={() => {
          if (defaultValue === undefined) return;
          inputRef.current?.blur();
          onStart?.();
          onChange(defaultValue);
          onEnd?.();
        }}
      />
      {suffix && <span className="field__affix">{suffix}</span>}
    </div>
  );
}

// ───────────────────────────────────────────────────────── text field ──

interface TextFieldProps {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  multiline?: boolean;
  autoFocus?: boolean;
  onEnter?: () => void;
  onFocus?: () => void;
  onBlur?: () => void;
  prefix?: ReactNode;
  style?: CSSProperties;
  rows?: number;
  ariaLabel?: string;
  type?: string;
  readOnly?: boolean;
  /** What was entered cannot be used: the field says so until it changes. */
  invalid?: boolean;
  /** Id of the text that explains the field, or what is wrong with its content. */
  describedBy?: string;
  /** What to say when the field goes away from under someone who types into it: see `whenLost`. */
  onLost?: () => string | null;
}

export function TextField({
  value,
  onChange,
  placeholder,
  multiline,
  autoFocus,
  onEnter,
  onFocus,
  onBlur,
  prefix,
  style,
  rows = 3,
  ariaLabel,
  type,
  readOnly,
  invalid,
  describedBy,
  onLost,
}: TextFieldProps) {
  const name = useName(ariaLabel);
  const field = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = field.current?.querySelector('input, textarea');
    if (el && onLost) whenLost(el, onLost);
  });
  const stop = (e: React.KeyboardEvent) => {
    // In a field of several lines Enter alone is a new line.
    if (e.key === 'Enter' && onEnter && (!multiline || e.ctrlKey || e.metaKey)) {
      // The press ends here. Otherwise what is left of it goes to whatever has the focus next, and
      // a question that comes up for it would be answered by the very press that asked it.
      e.preventDefault();
      onEnter();
    }
    if (e.key === 'Escape') (e.target as HTMLElement).blur();
    e.stopPropagation();
  };
  return (
    <div
      ref={field}
      className={cx('field', multiline && 'field--area')}
      style={style}
      data-invalid={invalid ? '' : undefined}
    >
      {prefix && <span className="field__prefix">{prefix}</span>}
      {multiline ? (
        <textarea
          {...name}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          dir="auto"
          value={value}
          rows={rows}
          placeholder={placeholder}
          autoFocus={autoFocus}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={stop}
          onFocus={onFocus}
          onBlur={onBlur}
          spellCheck={false}
          readOnly={readOnly}
        />
      ) : (
        <input
          {...name}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          type={type}
          dir="auto"
          value={value}
          placeholder={placeholder}
          autoFocus={autoFocus}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={stop}
          onFocus={onFocus}
          onBlur={onBlur}
          spellCheck={false}
          readOnly={readOnly}
        />
      )}
    </div>
  );
}

// ──────────────────────────────────────────────────────────── popover ──

interface PopoverProps {
  anchor: DOMRect | { x: number; y: number } | null;
  onClose: () => void;
  children: ReactNode;
  align?: 'start' | 'end' | 'center';
  side?: 'bottom' | 'top' | 'right';
  className?: string;
  style?: CSSProperties;
  /** Match the anchor's width (dropdown selects). */
  matchWidth?: boolean;
  /** The control that opened it: pressing it again closes the popover, and focus returns to it. */
  trigger?: RefObject<HTMLElement | null>;
  /** For a submenu: closes it and the menu it belongs to. `onClose` only goes back to that menu. */
  onLeave?: () => void;
}

/** What the menu in a popover asks of it. */
interface PopoverHost {
  /** What the popover holds has another size: put it where that has room. */
  place: () => void;
  /** Goes back from a submenu that has taken the place of its menu; null while there is none. */
  back: { current: (() => void) | null };
}
const PopoverCtx = createContext<PopoverHost | null>(null);

export function Popover(props: PopoverProps) {
  return props.anchor ? <PopoverPanel {...props} anchor={props.anchor} /> : null;
}

/**
 * The entries of a menu or listbox that can be chosen. Those of a list that is walked from a field
 * over it (`SearchList`) are the field's: it keeps the keyboard, and says which of them it is on.
 */
const MENU_ITEM =
  ':is([role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="option"]):not(:disabled):not([data-typed] *)';
/** An entry that leads to a submenu, and can be gone into. */
const LEADS_ON = '[aria-haspopup="menu"]:not([aria-disabled="true"])';
const menuItems = (el: HTMLElement) => Array.from(el.querySelectorAll<HTMLElement>(MENU_ITEM));
const itemLabel = (el: HTMLElement) =>
  el.getAttribute('aria-label') ?? el.querySelector('.menu-item__label')?.textContent ?? el.textContent ?? '';
/** How long a pause ends a word typed to jump to an entry. */
const TYPE_AHEAD_MS = 700;

function PopoverPanel({
  anchor,
  onClose,
  children,
  align = 'start',
  side = 'bottom',
  className,
  style,
  matchWidth,
  trigger,
  onLeave,
}: PopoverProps & { anchor: DOMRect | { x: number; y: number } }) {
  const ref = useRef<HTMLDivElement>(null);
  const shade = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<PopoverPlace | null>(null);
  const typed = useRef({ text: '', at: 0 });
  const back = useRef<(() => void) | null>(null);

  const place = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    // As high as it would be, and not as it was made for what it held before.
    el.style.maxHeight = '';
    const control = 'width' in anchor;
    setPos(
      placePopover(
        control ? anchor : { left: anchor.x, top: anchor.y, width: 0, height: 0 },
        { width: el.offsetWidth, height: el.offsetHeight },
        { width: window.innerWidth, height: window.innerHeight },
        { side, align, control },
      ),
    );
  }, [anchor, align, side]);
  useLayoutEffect(place, [place]);
  const host = useMemo<PopoverHost>(() => ({ place, back }), [place]);

  // While it is open a popover owns the keyboard: nothing reaches the page's shortcuts behind it.
  useLayer(
    ref,
    false,
    (e) => {
      const el = ref.current;
      if (!el) return;
      if (e.key === 'Escape') {
        // A field holding an edit that is not applied yet takes Escape first, to drop that edit.
        if (within(el, e.target)?.matches('[data-dirty]')) return;
        e.stopPropagation();
        (back.current ?? onClose)();
        return;
      }
      const items = menuItems(el);
      if (e.key === 'Tab') {
        e.stopPropagation();
        // A menu is left with Tab, which lands on the control that opened it; a panel of fields
        // keeps Tab to itself.
        if (items.length || el.querySelector('[data-typed]')) {
          e.preventDefault();
          (onLeave ?? onClose)();
        } else trapTab(el, e);
        return;
      }
      // Text typed into one of the popover's own fields is that field's business, and so are the
      // keys of a slider in it.
      const target = within(el, e.target);
      if (target && (isTextEntry(target) || target.matches('[role="slider"]'))) return;
      e.stopPropagation();
      if (!items.length) return;
      const current = items.indexOf(document.activeElement as HTMLElement);
      const focus = (i: number) => {
        e.preventDefault();
        items[(i + items.length) % items.length].focus();
      };
      const inRow = current >= 0 && !!items[current].closest('.menu-swatches');
      // A submenu is gone into and out of here: the key is taken before an entry hears of it.
      const goBack = onLeave ? onClose : back.current;
      if (e.key === 'ArrowRight' && items[current]?.matches(LEADS_ON)) {
        e.preventDefault();
        items[current].click();
      } else if (e.key === 'ArrowLeft' && goBack && (!inRow || !items[current].previousElementSibling)) {
        e.preventDefault();
        goBack();
      } else if (e.key === 'ArrowDown') focus(current + 1);
      else if (e.key === 'ArrowUp') focus(current < 0 ? -1 : current - 1);
      else if (e.key === 'ArrowRight' && inRow) focus(current + 1);
      else if (e.key === 'ArrowLeft' && inRow) focus(current - 1);
      else if (e.key === 'Home' || e.key === 'PageUp') focus(0);
      else if (e.key === 'End' || e.key === 'PageDown') focus(-1);
      else if (e.key === 'Enter' || e.key === ' ') {
        // Pressing the highlighted entry is the browser's doing.
        if (current < 0) e.preventDefault();
      } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const text = e.timeStamp - typed.current.at < TYPE_AHEAD_MS ? typed.current.text + e.key : e.key;
        typed.current = { text, at: e.timeStamp };
        const match = typeAhead(items.map(itemLabel), text, current);
        if (match >= 0) focus(match);
      }
    },
    trigger,
  );

  const submenu = !!onLeave;
  // On a phone it comes from below as wide as the screen, and all else is out of reach until it goes.
  const [sheet] = useState(isPhone);
  const live = useRef(onClose);
  useLayoutEffect(() => {
    live.current = onLeave ?? onClose;
  });
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const el = ref.current;
      const target = nodeOf(e.target);
      // The trigger closes its own popover, and a layer opened on top is not "outside".
      if (!el || el.contains(target) || trigger?.current?.contains(target) || !isTopLayer(el)) return;
      // The shade is let go of first: gone with the press, it would leave the tap to what lies under it.
      if (target === shade.current && target) return;
      // Neither is the menu that a submenu belongs to: what is pressed there sees to it.
      if (submenu && (target as Element | null)?.closest?.('.popover')) return;
      live.current();
    };
    const onBlur = () => live.current();
    // Capture phase so the click that closes a menu does not also trigger what is underneath.
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [trigger, submenu]);

  // Focus moves in once the popover is placed (it cannot take focus while hidden): to the current
  // option of a select, to the first entry of a menu opened from the keyboard, to the first field
  // of a panel, and otherwise to the popover itself so that the arrow keys start from the top.
  const placed = pos !== null;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !placed || el.contains(document.activeElement)) return;
    const items = menuItems(el);
    const chosen =
      el.querySelector<HTMLElement>('[data-first]') ??
      items.find((i) => i.getAttribute('aria-selected') === 'true');
    const target = chosen ?? (items.length ? (usingKeyboard() ? items[0] : el) : (focusables(el)[0] ?? el));
    target.focus({ preventScroll: target === el });
  }, [placed]);

  const width = matchWidth && 'width' in anchor ? anchor.width : undefined;
  const panel = (
    <div
      ref={ref}
      tabIndex={-1}
      className={cx('popover', submenu && 'popover--sub', sheet && 'popover--sheet', className)}
      style={{
        left: pos?.left ?? -9999,
        top: pos?.top ?? -9999,
        visibility: pos ? 'visible' : 'hidden',
        ['--origin' as string]: pos?.origin,
        minWidth: width,
        maxHeight: pos?.maxHeight,
        ...style,
      }}
      onContextMenu={(e) => e.preventDefault()}
      // One highlight for pointer and keyboard alike: the entry under the pointer takes focus.
      onPointerMove={(e) => {
        const item = (e.target as HTMLElement).closest<HTMLElement>(MENU_ITEM);
        if (item && item !== document.activeElement) item.focus({ preventScroll: true });
      }}
      onPointerLeave={() => {
        const el = ref.current;
        if (el && menuItems(el).includes(document.activeElement as HTMLElement)) {
          el.focus({ preventScroll: true });
        }
      }}
    >
      <PopoverCtx.Provider value={host}>{children}</PopoverCtx.Provider>
    </div>
  );
  return createPortal(
    <>
      {sheet && <div className="popover-shade" ref={shade} onClick={onLeave ?? onClose} />}
      {panel}
    </>,
    document.body,
  );
}

// ─────────────────────────────────────────────────────────────── menu ──

/**
 * An entry of a menu. The words are the thing done, with a capital first and `…` where a dialog
 * follows; a switch has the name of what is on, and not two names in turn. What cannot be chosen now
 * keeps its place and says why (`off`).
 */
export interface MenuItemEntry {
  label: string;
  keys?: string;
  onSelect?: () => void;
  /** Why it cannot be chosen now. */
  off?: string | false | null;
  danger?: boolean;
  /** On or off. */
  checked?: boolean;
  /** One of several: `checked` says that it is the one. */
  radio?: boolean;
  /** The submenu it leads to. There is one level: none of these leads on. */
  items?: MenuEntry[] | (() => MenuEntry[]);
  /** The colour of the person it is about. */
  dot?: string;
  /** Not offered on a phone: it is for a wide screen, a mouse or a keyboard. */
  wide?: boolean;
}

export type MenuEntry =
  | MenuItemEntry
  | 'separator'
  /** Only in a menu of settings, where the entries say too little by themselves. */
  | { heading: string }
  /** A row of colour chips, for choosing one of a small palette without a line per colour. */
  | { swatches: { color: string; label: string; checked?: boolean; onSelect: () => void }[] }
  | false
  | null
  | undefined;

/** How long the pointer rests on an entry before its submenu opens, or the open one closes. */
const SUBMENU_MS = 130;
/** How often it is asked meanwhile whether the pointer is still on its way to the open one. */
const AIM_MS = 60;
/** A window narrower than this has no room for a submenu beside its menu. */
const SUBMENU_FROM = 640;
/** On a phone a menu is as wide as the screen, also when that lies on its side. */
const hasRoomBeside = (): boolean => window.innerWidth >= SUBMENU_FROM && !isPhone();

const isItem = (entry: MenuEntry): entry is MenuItemEntry =>
  !!entry && typeof entry === 'object' && 'label' in entry;

/** The entries that are there, without lines at the ends or one after the other. */
function shownEntries(items: MenuEntry[]): Exclude<MenuEntry, false | null | undefined>[] {
  const phone = isPhone();
  const there = items.filter((entry) => !!entry).filter((entry) => !(phone && isItem(entry) && entry.wide));
  return there.filter(
    (entry, i) => entry !== 'separator' || (i > 0 && i < there.length - 1 && there[i + 1] !== 'separator'),
  );
}

/**
 * Whether the pointer is on its way to the open submenu: between the lines from where it was a moment
 * ago to the two corners that are near. What it passes over on the way is not being asked about.
 */
function aimsAtSubmenu(path: { x: number; y: number; at: number }[]): boolean {
  const box = document.querySelector('.popover--sub')?.getBoundingClientRect();
  const from = path[0];
  const now = path[path.length - 1];
  if (!box || !from || performance.now() - now.at > 100) return false;
  const edge = box.left >= now.x ? box.left : box.right;
  const gone = (now.x - from.x) / (edge - from.x);
  if (!Number.isFinite(gone) || gone <= 0) return false;
  const between = (corner: number) => from.y + (corner - from.y) * gone;
  return now.y >= between(box.top) - 4 && now.y <= between(box.bottom) + 4;
}

export function MenuList({
  items,
  onClose,
  label,
}: {
  items: MenuEntry[];
  onClose: () => void;
  /** What the menu is called for who cannot see where it opened. */
  label?: string;
}) {
  const list = useRef<HTMLDivElement>(null);
  const host = useContext(PopoverCtx);
  const shown = shownEntries(items);
  const hasCheck = shown.some((entry) => isItem(entry) && entry.checked !== undefined);

  // Which submenu is open is known here, so that there is never more than one.
  const [open, setOpen] = useState<{ at: number; inside: boolean } | null>(null);
  const leading = open && shown[open.at];
  const lead = leading && isItem(leading) && leading.items && !leading.off ? leading : null;
  const path = useRef<{ x: number; y: number; at: number }[]>([]);
  const over = useRef(-1);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  // Heard at every move and not as an entry is entered: a menu that opens from the keyboard under a
  // pointer that rests there is entered as well.
  const rest = (at: number, leads: boolean): void => {
    if (over.current === at) return;
    over.current = at;
    clearTimeout(timer.current);
    if (open?.at === at) return;
    const go = (): void => {
      if (lead && aimsAtSubmenu(path.current)) timer.current = setTimeout(go, AIM_MS);
      // In a narrow window it takes the place of the menu, and that is for a press to ask for.
      else setOpen(leads && hasRoomBeside() ? { at, inside: false } : null);
    };
    timer.current = setTimeout(go, SUBMENU_MS);
  };

  // Where there is no room beside it, or under a finger, the submenu takes the place of the menu.
  const inside = !!open?.inside && !!lead;
  const was = useRef(-1);
  useLayoutEffect(() => {
    if (!host) return;
    if (inside) was.current = open.at;
    else if (was.current < 0) return;
    host.back.current = inside ? () => setOpen(null) : null;
    host.place();
    const entries = menuItems(list.current!);
    // The keyboard goes on at the first entry of the submenu, and back at the one that led there.
    const to = inside
      ? entries[1]
      : list.current!.querySelector<HTMLElement>(`[data-entry="${was.current}"]`);
    if (!inside) was.current = -1;
    if (usingKeyboard()) to?.focus();
    return () => {
      host.back.current = null;
    };
    // The entry that is open does not change while the submenu stands in its place.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inside, host]);

  // More above or below than there is room for: the entries fade out there.
  useLayoutEffect(() => {
    const el = list.current!;
    const measure = () => {
      const up = el.scrollTop > 1;
      const down = el.scrollTop + el.clientHeight < el.scrollHeight - 1;
      const more = up && down ? 'both' : up ? 'up' : down ? 'down' : null;
      if (more) el.dataset.more = more;
      else delete el.dataset.more;
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    el.addEventListener('scroll', measure, { passive: true });
    return () => {
      observer.disconnect();
      el.removeEventListener('scroll', measure);
    };
  }, [inside]);

  if (inside && lead) {
    return (
      <div role="menu" aria-label={lead.label} ref={list} className="menu">
        <button
          type="button"
          role="menuitem"
          tabIndex={-1}
          className="menu-item menu-item--back"
          aria-label={`Back from ${lead.label}`}
          onClick={() => setOpen(null)}
        >
          <ChevronLeft />
          <span className="menu-item__label">{said(lead.label)}</span>
        </button>
        <div className="menu-sep" role="separator" />
        <MenuEntries entries={shownEntries(submenuOf(lead))} onClose={onClose} />
      </div>
    );
  }
  return (
    <div
      role="menu"
      aria-label={label}
      ref={list}
      className="menu"
      onPointerMove={(e) => {
        // It has arrived in the submenu, which React counts as a part of this menu: nothing here is left
        // by that, and what the entries on the way have set going would close it under the pointer.
        if (!e.currentTarget.contains(e.target as Node)) {
          clearTimeout(timer.current);
          over.current = -1;
          path.current = [];
          return;
        }
        const now = performance.now();
        path.current = [
          ...path.current.filter((p) => now - p.at < 90).slice(-7),
          { x: e.clientX, y: e.clientY, at: now },
        ];
      }}
      onPointerLeave={() => {
        over.current = -1;
        clearTimeout(timer.current);
      }}
    >
      <MenuEntries
        entries={shown}
        hasCheck={hasCheck}
        onClose={onClose}
        open={lead ? open!.at : -1}
        onOpen={(at, inside) => {
          clearTimeout(timer.current);
          setOpen(at === null ? null : { at, inside });
        }}
        onRest={rest}
      />
    </div>
  );
}

const submenuOf = (entry: MenuItemEntry): MenuEntry[] =>
  (typeof entry.items === 'function' ? entry.items() : entry.items) ?? [];

interface MenuEntriesProps {
  entries: Exclude<MenuEntry, false | null | undefined>[];
  hasCheck?: boolean;
  onClose: () => void;
  /** The place of the entry whose submenu is open beside the menu. */
  open?: number;
  onOpen?: (at: number | null, inside: boolean) => void;
  /** The pointer rests on the entry `at`, which leads to a submenu or does not. */
  onRest?: (at: number, leads: boolean) => void;
}

function MenuEntries({ entries, hasCheck, onClose, open = -1, onOpen, onRest }: MenuEntriesProps) {
  const marks = hasCheck ?? entries.some((entry) => isItem(entry) && entry.checked !== undefined);
  return entries.map((entry, i) => {
    if (entry === 'separator') return <div key={i} className="menu-sep" role="separator" />;
    if ('heading' in entry) {
      return (
        <div key={i} className="menu-label">
          {entry.heading}
        </div>
      );
    }
    if ('swatches' in entry) {
      return (
        <div key={i} className="menu-swatches" role="group">
          {entry.swatches.map((sw) => (
            <button
              key={sw.color}
              type="button"
              role="menuitemradio"
              tabIndex={-1}
              aria-checked={!!sw.checked}
              aria-label={sw.label}
              title={sw.label}
              className="menu-swatch"
              style={{ background: sw.color }}
              onClick={() => {
                onClose();
                sw.onSelect();
              }}
            />
          ))}
        </div>
      );
    }
    return (
      <MenuItem
        key={i}
        at={i}
        entry={entry}
        marks={marks}
        onClose={onClose}
        open={open === i}
        onOpen={onOpen}
        onRest={onRest}
      />
    );
  });
}

function MenuItem({
  at,
  entry,
  marks,
  onClose,
  open,
  onOpen,
  onRest,
}: Pick<MenuEntriesProps, 'onClose' | 'onOpen' | 'onRest'> & {
  at: number;
  entry: MenuItemEntry;
  /** There is a column for ticks before the words. */
  marks: boolean;
  open: boolean;
}) {
  const { label, keys, off, danger, checked, radio, items, onSelect, dot } = entry;
  const button = useRef<HTMLButtonElement>(null);
  const finger = useRef(false);
  // A submenu is as high as its entry stands, and beside the whole menu.
  const anchor = useMemo(() => {
    if (!open || !button.current) return null;
    const row = button.current.getBoundingClientRect();
    const menu = button.current.closest('.popover')!.getBoundingClientRect();
    return new DOMRect(menu.left + 5, row.top - 4, menu.width - 10, row.height);
  }, [open]);
  const back = useCallback(() => onOpen?.(null, false), [onOpen]);
  // The submenu goes first and gives the keyboard back to its entry, and then the menu gives it back
  // to where it was opened.
  const leave = () => {
    flushSync(back);
    onClose();
  };
  const t = off ? tip(off, undefined, 'right', { why: true, now: true }) : null;
  return (
    <>
      <button
        ref={button}
        type="button"
        role={checked === undefined ? 'menuitem' : radio ? 'menuitemradio' : 'menuitemcheckbox'}
        aria-checked={checked}
        aria-haspopup={items ? 'menu' : undefined}
        aria-expanded={items && !off ? open : undefined}
        tabIndex={-1}
        className={cx('menu-item', danger && 'menu-item--danger')}
        data-entry={at}
        data-active={open || undefined}
        {...t}
        {...(off && { 'aria-disabled': true, 'aria-description': off })}
        onPointerDown={(e) => {
          finger.current = e.pointerType === 'touch';
          t?.onPointerDown(e);
        }}
        onPointerMove={(e) => {
          if (e.pointerType === 'mouse') onRest?.(at, !!items && !off);
        }}
        onClick={() => {
          if (off) return;
          if (items) {
            onOpen?.(at, finger.current || !hasRoomBeside());
            return;
          }
          onClose();
          onSelect?.();
        }}
      >
        {marks && <span className="menu-item__check">{checked && <Check />}</span>}
        {dot && <i className="menu-item__dot" style={{ background: dot }} />}
        <span className="menu-item__label">{said(label)}</span>
        {items ? <ChevronRight className="menu-item__more" /> : keys && <Kbd keys={keys} />}
      </button>
      {anchor && (
        <Popover anchor={anchor} side="right" onClose={back} onLeave={leave} trigger={button}>
          <MenuList items={submenuOf(entry)} onClose={leave} label={label} />
        </Popover>
      )}
    </>
  );
}

/**
 * Handlers for the button of a menu or select. A press toggles its list, and the arrow keys open
 * it, as Enter and Space do, for someone working it from the keyboard. After a press with the
 * pointer the arrow keys stay the editor's shortcuts, where those are live (not under a dialog),
 * until the person leaves the control or opens it with a key: looking into a list with the
 * pointer and then stepping through the timeline is not asking for the list again.
 */
function useListButton(
  button: RefObject<HTMLElement | null>,
  anchor: DOMRect | null,
  setAnchor: (anchor: DOMRect | null) => void,
) {
  const open = !!anchor;
  const pressed = useRef(false);
  // The control is left when focus goes from the button to anything but its own list, or does
  // not come back to the button when that list closes.
  useEffect(() => {
    if (!open && document.activeElement !== button.current) pressed.current = false;
  }, [button, open]);
  // A dialog that the list has opened and the pointer has closed hands the focus back: no key has asked
  // for it. React does not tell of that, because it happens while a layer is taken out of the page.
  useEffect(() => {
    const el = button.current;
    const onFocus = (): void => {
      if (!usingKeyboard()) pressed.current = true;
    };
    el?.addEventListener('focus', onFocus);
    return () => el?.removeEventListener('focus', onFocus);
  }, [button]);
  return {
    onPointerDown: () => {
      pressed.current = true;
    },
    onBlur: () => {
      if (!open) pressed.current = false;
    },
    onClick: (e: React.MouseEvent<HTMLElement>) => {
      // A click that no pointer made comes from Enter or Space.
      if (e.detail === 0) pressed.current = false;
      setAnchor(open ? null : e.currentTarget.getBoundingClientRect());
    },
    onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => {
      if (open || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
      if (pressed.current && !layerOpen()) return;
      e.preventDefault();
      e.stopPropagation();
      setAnchor(e.currentTarget.getBoundingClientRect());
    },
  };
}

/** A button that opens a menu. */
export function MenuButton({
  items,
  children,
  align = 'start',
  className,
  label,
  ...rest
}: {
  /** A function is asked as the menu opens, for what is known only then. */
  items: MenuEntry[] | (() => MenuEntry[]);
  children: ReactNode;
  align?: 'start' | 'end';
  className?: string;
  label?: string;
}) {
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setAnchor(null), []);
  const handlers = useListButton(button, anchor, setAnchor);
  const t = label ? tip(label) : null;
  return (
    <>
      <button
        ref={button}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={!!anchor}
        className={className}
        data-active={anchor ? 'true' : undefined}
        {...rest}
        {...handlers}
        onPointerEnter={t?.onPointerEnter}
        onPointerLeave={t?.onPointerLeave}
        onPointerDown={() => {
          handlers.onPointerDown();
          t?.onPointerDown();
        }}
        onFocusCapture={t?.onFocusCapture}
        onBlurCapture={t?.onBlurCapture}
      >
        {children}
      </button>
      {anchor && (
        <Popover anchor={anchor} onClose={close} align={align} trigger={button}>
          <MenuList items={typeof items === 'function' ? items() : items} onClose={close} label={label} />
        </Popover>
      )}
    </>
  );
}

// Context menu: one global instance, opened imperatively.
let openCtx: (state: { x: number; y: number; items: MenuEntry[] } | null) => void = () => {};

export function openContextMenu(
  e: { clientX: number; clientY: number; preventDefault: () => void },
  items: MenuEntry[],
): void {
  e.preventDefault();
  openCtx({ x: e.clientX, y: e.clientY, items });
}

export function ContextMenuLayer() {
  const [state, setState] = useState<{ x: number; y: number; items: MenuEntry[] } | null>(null);
  useEffect(() => {
    openCtx = setState;
    const unwatch = watchHolds();
    return () => {
      openCtx = () => {};
      unwatch();
    };
  }, []);
  const close = useCallback(() => setState(null), []);
  if (!state) return null;
  return (
    <Popover anchor={{ x: state.x, y: state.y }} onClose={close}>
      <MenuList items={state.items} onClose={close} />
    </Popover>
  );
}

// ───────────────────────────────────────────────────────────── select ──

export interface SelectOption<T extends string | number> {
  value: T;
  label: string;
  group?: string;
  style?: CSSProperties;
  /** Why it cannot be chosen now. It keeps its place in the list. */
  off?: string | false | null;
}

export interface OptionSearch<T extends string | number> {
  /** What the field is called, such as "Search fonts". */
  label: string;
  /** The options somebody means by `query`, the likeliest first. */
  find: (query: string) => SelectOption<T>[];
  /** What is said when there are none. */
  none: (query: string) => string;
}

/** The open list of a `Select` that is searched: the field keeps the keyboard and walks the list. */
function SearchList<T extends string | number>({
  value,
  options,
  onPick,
  search,
}: {
  value: T | null | undefined;
  options: SelectOption<T>[];
  onPick: (value: T) => void;
  search: OptionSearch<T>;
}) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(() =>
    Math.max(
      0,
      options.findIndex((o) => o.value === value),
    ),
  );
  const box = useRef<HTMLDivElement>(null);
  const listId = useId();
  const shown = query.trim() ? search.find(query) : options;
  const at = Math.min(active, shown.length - 1);

  /** The list keeps the width it opened with, and upwards of its button the height: it would come away from it. */
  const hold = (): void => {
    const el = box.current!;
    el.style.minWidth ||= `${el.offsetWidth}px`;
    const up = getComputedStyle(el.closest('.popover')!).transformOrigin.split(' ')[1] !== '0px';
    if (up) el.style.minHeight ||= `${el.offsetHeight}px`;
  };
  useLayoutEffect(() => {
    box.current!.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [at, query]);

  let lastGroup: string | undefined;
  return (
    <div className="search-list" ref={box}>
      <div className="search-list__field">
        <div className="field">
          <span className="field__prefix">
            <Search size={13} />
          </span>
          <input
            data-first
            role="combobox"
            aria-label={search.label}
            aria-autocomplete="list"
            aria-expanded
            aria-controls={listId}
            aria-activedescendant={at < 0 ? undefined : `${listId}-${at}`}
            placeholder={search.label}
            spellCheck={false}
            value={query}
            onChange={(e) => {
              hold();
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={(e) => {
              e.stopPropagation();
              // Enter and the arrows belong to the input method while it is composing.
              if (e.nativeEvent.isComposing) return;
              const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 8, PageUp: -8 }[e.key];
              if (step) {
                e.preventDefault();
                setActive(Math.max(0, Math.min(shown.length - 1, at + step)));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                if (at >= 0) onPick(shown[at].value);
              }
            }}
          />
        </div>
      </div>
      <div role="listbox" id={listId} aria-label={search.label} data-typed>
        {shown.map((o, i) => {
          // What was searched for comes by how well it fits, across the groups.
          const heading = !query.trim() && o.group && o.group !== lastGroup ? o.group : null;
          lastGroup = o.group;
          return (
            <div key={String(o.value)}>
              {heading && <div className="menu-label">{heading}</div>}
              <button
                type="button"
                role="option"
                id={`${listId}-${i}`}
                tabIndex={-1}
                aria-selected={o.value === value}
                className="menu-item"
                data-active={i === at}
                // A press leaves the keyboard in the field until the list has gone.
                onPointerDown={(e) => e.preventDefault()}
                onPointerMove={() => setActive(i)}
                onClick={() => onPick(o.value)}
              >
                <span className="menu-item__check">{o.value === value && <Check />}</span>
                <span className="menu-item__label" style={o.style}>
                  {o.label}
                </span>
              </button>
            </div>
          );
        })}
      </div>
      {shown.length === 0 && <div className="search-list__none">{search.none(query)}</div>}
      <div className="sr-only" role="status">
        {shown.length === 0 && search.none(query)}
      </div>
    </div>
  );
}

export function Select<T extends string | number>({
  value,
  options,
  onChange,
  placeholder,
  style,
  ariaLabel,
  search,
}: {
  value: T | null | undefined;
  options: SelectOption<T>[];
  onChange: (v: T) => void;
  placeholder?: string;
  style?: CSSProperties;
  ariaLabel?: string;
  /** A field at the top of the open list, for one too long to read through. */
  search?: OptionSearch<T>;
}) {
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setAnchor(null), []);
  const handlers = useListButton(button, anchor, setAnchor);
  const current = options.find((o) => o.value === value);
  // In a narrow panel the button may show less than all of it.
  const whole = whenCut(current?.label ?? '', 'bottom', 'span');
  // The button is read as what it sets and what that is set to: a name alone would take the
  // place of the value, which is all the button shows. Its own name, where it has one, is the
  // first part (an element may name itself by its `aria-label`), else the label of its row.
  const row = useContext(LabelCtx);
  const id = useId();
  const valueId = useId();
  const named = ariaLabel ? id : row;
  let lastGroup: string | undefined;
  const pick = (chosen: T): void => {
    close();
    onChange(chosen);
  };
  return (
    <>
      <button
        ref={button}
        type="button"
        id={id}
        className="select"
        style={style}
        aria-label={ariaLabel}
        aria-labelledby={named && `${named} ${valueId}`}
        aria-haspopup="listbox"
        aria-expanded={!!anchor}
        {...whole}
        {...handlers}
        onPointerDown={() => {
          whole.onPointerDown();
          handlers.onPointerDown();
        }}
      >
        <span id={valueId} style={current?.style}>
          {said(current?.label) ?? placeholder ?? '—'}
        </span>
        <ChevronDown />
      </button>
      {anchor && search && (
        <Popover anchor={anchor} onClose={close} matchWidth trigger={button}>
          <SearchList value={value} options={options} onPick={pick} search={search} />
        </Popover>
      )}
      {anchor && !search && (
        <Popover anchor={anchor} onClose={close} matchWidth trigger={button}>
          <div role="listbox" aria-label={ariaLabel} aria-labelledby={ariaLabel ? undefined : row}>
            {options.map((o) => {
              const heading = o.group && o.group !== lastGroup ? o.group : null;
              lastGroup = o.group;
              return (
                <div key={String(o.value)}>
                  {heading && <div className="menu-label">{heading}</div>}
                  <button
                    type="button"
                    role="option"
                    tabIndex={-1}
                    aria-selected={o.value === value}
                    className="menu-item"
                    onClick={() => pick(o.value)}
                    {...(o.off && {
                      ...tip(o.off, undefined, 'right', { why: true, now: true }),
                      'aria-disabled': true,
                      'aria-description': o.off,
                      onClick: undefined,
                    })}
                  >
                    <span className="menu-item__check">{o.value === value && <Check />}</span>
                    <span className="menu-item__label" style={o.style}>
                      {said(o.label)}
                    </span>
                  </button>
                </div>
              );
            })}
          </div>
        </Popover>
      )}
    </>
  );
}

// ─────────────────────────────────────────────────── switch / segmented ──

/** What is said of a switch that stands for several things, and is on for some of them only. */
const SOME_ON = 'On for some of them.';

export function Switch({
  checked,
  onChange,
  label,
  hint,
  mixed,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label?: string;
  /** What it does, in a sentence for the tooltip and for whoever has it read out. */
  hint?: string;
  /** It stands for several things, and is on for some of them only: a press turns it on for all. */
  mixed?: boolean;
}) {
  const name = useName(label);
  const said = [mixed && SOME_ON, hint].filter(Boolean).join(' ');
  return (
    <button
      type="button"
      role="switch"
      // A switch has no third state for a screen reader: it is off, and the description says the rest.
      aria-checked={checked && !mixed}
      aria-description={said || undefined}
      data-mixed={mixed ? '' : undefined}
      {...(said && tip(said))}
      {...name}
      className="switch"
      onClick={() => onChange(mixed || !checked)}
    />
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  block,
  ariaLabel,
}: {
  /** What is chosen. Null where it stands for several things that differ: nothing is marked then. */
  value: T | null;
  /** An option without a `label` is an icon alone: its `tip` is then its name as well. */
  options: { value: T; label?: ReactNode; icon?: ReactNode; tip?: string; keys?: string }[];
  onChange: (v: T) => void;
  block?: boolean;
  /** What is being chosen. In a `Labelled` row it need not be given: the row's label says it. */
  ariaLabel?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useOneStop(ref, { chosen: CHOSEN });
  const name = useName(ariaLabel);
  const [thumb, setThumb] = useState<{ x: number; w: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current?.querySelector<HTMLElement>('[aria-pressed="true"]');
    setThumb(el ? { x: el.offsetLeft, w: el.offsetWidth } : null);
  }, [value, options.length]);
  // A control that fills its box shares the width out among its segments again whenever the box
  // changes (a panel made wider or narrower), and one in a bar loses its words there: the thumb is put
  // where the chosen one now is.
  useLayoutEffect(() => {
    const group = ref.current;
    if (!group) return;
    const observer = new ResizeObserver(() => {
      const el = group.querySelector<HTMLElement>('[aria-pressed="true"]');
      if (!el) return;
      const now = { x: el.offsetLeft, w: el.offsetWidth };
      setThumb((was) => (was && was.x === now.x && was.w === now.w ? was : now));
    });
    observer.observe(group);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={ref} className={cx('seg', block && 'seg--block')} role="group" {...name}>
      {thumb && (
        <div
          className="seg__thumb"
          style={{ width: thumb.w, transform: `translateX(${thumb.x - 2}px)`, left: 2 }}
        />
      )}
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          className="seg__item"
          aria-label={o.label === undefined ? o.tip : undefined}
          aria-pressed={o.value === value}
          aria-keyshortcuts={o.keys && ariaKeys(o.keys, isMac)}
          onClick={() => onChange(o.value)}
          {...(o.tip ? tip(o.tip, o.keys) : null)}
        >
          {o.icon}
          {o.label}
        </button>
      ))}
    </div>
  );
}

// ───────────────────────────────────────────────────────────── colour ──

export function ColorField({
  value,
  onChange,
  onStart,
  onEnd,
  mixed,
}: {
  value: string;
  onChange: (v: string) => void;
  /** It stands for several things of different colours: what is chosen here all of them get. */
  mixed?: boolean;
} & GestureProps) {
  const hexRef = useRef<HTMLInputElement>(null);
  const entry = useEntry(hexRef, (hex) => {
    let v = hex.trim();
    if (!v.startsWith('#')) v = `#${v}`;
    if (!/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(v)) return;
    if (v.length === 4) v = `#${v[1]}${v[1]}${v[2]}${v[2]}${v[3]}${v[3]}`;
    onStart?.();
    onChange(v.toLowerCase());
    onEnd?.();
  });
  const picker = useRef<HTMLInputElement>(null);
  // In a labelled row each of the two inputs is read as the row's label and its own name (an
  // element may name itself by its `aria-label`): a panel holds more than one colour.
  const row = useContext(LabelCtx);
  const pickerId = useId();
  const hexId = useId();
  const started = useRef(false);
  const live = useRef(onEnd);
  useLayoutEffect(() => {
    live.current = onEnd;
  });
  // One pick is one gesture, however far the pointer travels inside the picker. It ends when
  // the browser reports the final colour: the native `change` event, which fires once when the
  // picker closes. React's onChange cannot tell, because it fires on every `input` event.
  useEffect(() => {
    const el = picker.current;
    if (!el) return;
    const end = () => {
      if (!started.current) return;
      started.current = false;
      live.current?.();
    };
    el.addEventListener('change', end);
    el.addEventListener('blur', end);
    return () => {
      el.removeEventListener('change', end);
      el.removeEventListener('blur', end);
    };
  }, []);
  return (
    <div style={{ display: 'flex', gap: 6, alignItems: 'center', minWidth: 0, flex: 1 }}>
      <div
        className="swatch"
        data-mixed={mixed ? '' : undefined}
        style={mixed ? undefined : { background: value }}
      >
        <input
          ref={picker}
          type="color"
          value={/^#[0-9a-f]{6}$/i.test(value) ? value : '#000000'}
          id={pickerId}
          aria-label={row ? 'picker' : 'Colour picker'}
          aria-labelledby={row && `${row} ${pickerId}`}
          onChange={(e) => {
            if (!started.current) {
              started.current = true;
              onStart?.();
            }
            onChange(e.target.value);
          }}
        />
      </div>
      <div className="field" style={{ flex: 1 }}>
        <input
          ref={hexRef}
          className="mono"
          id={hexId}
          aria-label={row ? 'hex' : 'Colour hex'}
          aria-labelledby={row && `${row} ${hexId}`}
          value={entry.text ?? (mixed ? '—' : value.toUpperCase())}
          data-dirty={entry.text !== null ? '' : undefined}
          spellCheck={false}
          onChange={(e) => entry.edit(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') entry.edit(null);
            if (e.key === 'Enter' || e.key === 'Escape') (e.target as HTMLElement).blur();
            e.stopPropagation();
          }}
          onBlur={entry.commit}
        />
      </div>
    </div>
  );
}

// ───────────────────────────────────────────────────────────── dialog ──

export function Dialog({
  title,
  onClose,
  children,
  footer,
  wide,
  narrow,
  icon,
  solid,
  describedBy,
  reads,
}: {
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  /** A short question rather than a form. */
  narrow?: boolean;
  icon?: ReactNode;
  /** Dim the page with a flat colour instead of a live blur (for long-running, GPU-heavy work). */
  solid?: boolean;
  /** Id of the element that says what the dialog is about, when the title alone does not. */
  describedBy?: string;
  /** What it holds is there to be read, and is scrolled with the keyboard though there is a field in it too. */
  reads?: boolean;
}) {
  const backdrop = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const foot = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useKeepClear(panel);
  useEffect(windowOpens, []);

  // Modal: the page behind is inert, Tab stays inside and focus returns to where it was.
  useLayer(backdrop, true, (e) => {
    const el = panel.current;
    if (!el) return;
    if (e.key === 'Tab') trapTab(el, e);
    // A field holding an edit that is not applied yet takes Escape first, to drop that edit.
    else if (e.key === 'Escape' && !(e.target instanceof Element && e.target.matches('[data-dirty]'))) {
      e.stopPropagation();
      onClose();
    }
  });

  // Focus starts on the first control of the content, not on the close button in the header.
  // Content without a control takes it itself, so that the keys that scroll act on it.
  useLayoutEffect(() => {
    const el = panel.current;
    if (!el || el.contains(document.activeElement)) return;
    const first = [body.current, foot.current].flatMap((part) => (part ? focusables(part) : []))[0];
    (first ?? body.current)?.focus();
    if (!el.contains(document.activeElement)) el.focus();
  }, []);

  // Content that scrolls and holds no control is a stop for Tab itself: nothing else in it could
  // have focus, and without focus there the keyboard cannot scroll it. So is one that is there to
  // be read (`reads`) under a field or two.
  const [scrolls, setScrolls] = useState(false);
  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    const observer = new ResizeObserver(() =>
      setScrolls(el.scrollHeight > el.clientHeight && (!!reads || focusables(el).length === 0)),
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [reads]);

  return createPortal(
    <div
      ref={backdrop}
      className={cx('dialog-backdrop', solid && 'dialog-backdrop--solid')}
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panel}
        className={cx('dialog', wide && 'dialog--wide', narrow && 'dialog--narrow')}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={describedBy}
        tabIndex={-1}
      >
        <div className="dialog__head">
          {icon && <span className="dialog__icon">{icon}</span>}
          <h2 className="dialog__title" id={titleId}>
            {said(title)}
          </h2>
          <IconButton label="Close" keys="escape" onClick={onClose}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </IconButton>
        </div>
        <div className="dialog__body" ref={body} tabIndex={scrolls ? 0 : -1}>
          {children}
        </div>
        {footer && (
          <div className="dialog__foot" ref={foot}>
            {footer}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}

// ───────────────────────────────────────────────────────────── toasts ──

export interface ToastAction {
  label: string;
  run: () => void;
  /** What the toast goes on with after that. Without it, or with null, the toast goes. */
  next?: () => ToastNews | null;
  /** One of a choice: whether it is the one that was chosen. */
  pressed?: boolean;
  tip?: string;
  /**
   * Watches whether there is anything left to offer, and calls `end` when there is not: the toast
   * goes then. Returns how to stop watching, as an effect does.
   */
  watch?: (end: () => void) => () => void;
  /** The other thing that is offered, beside this one. There is room for two. */
  or?: Omit<ToastAction, 'or' | 'watch'>;
}

/** What a toast goes on with after one of its buttons: other words, and what can be pressed now. */
export type ToastNews = Pick<Toast, 'text' | 'action' | 'watch'>;

export interface Toast {
  id: number;
  kind: 'info' | 'success' | 'error';
  text: string;
  action?: ToastAction;
  /** It stays until this has come, and for its usual time from then on. */
  until?: Promise<void>;
  /** What it is about, where only the last word on that counts: it takes the place of the one before it. */
  about?: string;
  /**
   * Watches whether what it says is still so, as `watch` of an action does for what is offered: what
   * it tells of can be undone, and the words on the screen go with that.
   */
  watch?: (end: () => void) => () => void;
}

let pushToast: (t: Toast) => void = () => {};
let toastId = 0;

export function toast(
  text: string,
  kind: Toast['kind'] = 'info',
  action?: Toast['action'],
  until?: Toast['until'],
  about?: string,
  watch?: Toast['watch'],
): void {
  pushToast({ id: ++toastId, kind, text, action, until, about, watch });
}

if (typeof window !== 'undefined') guardTyping((text, until) => toast(text, 'info', undefined, until));

/** Time a toast is given to fade out before it is taken away (`toast-out` in ui.css is shorter). */
const TOAST_EXIT_MS = 120;

/**
 * How long a toast stays. One that offers something to press has to be read, decided on and
 * reached: it gets about twice the time of one that only says something.
 */
function toastLife(t: Pick<Toast, 'kind' | 'action'>): number {
  if (t.action) return 9000;
  return t.kind === 'error' ? 7000 : 4000;
}

function ToastCard({
  toast: t,
  leaving,
  dismiss,
  goOn,
}: {
  toast: Toast;
  leaving: boolean;
  dismiss: (id: number) => void;
  /** It stays, and says something else. */
  goOn: (id: number, news: ToastNews) => void;
}) {
  // Its time does not run while the pointer rests on it or the keyboard is on its button: it
  // must not go from under someone who is reading it or about to press. A press with the pointer
  // leaves the focus on the button as well, with nobody there who would want it to stay.
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const { until } = t;
  const [waiting, setWaiting] = useState(!!until);
  useEffect(() => {
    let here = true;
    void until?.then(() => here && setWaiting(false));
    return () => {
      here = false;
    };
  }, [until]);
  const card = useRef<HTMLDivElement>(null);
  /** Where the keyboard was before it came to the buttons. It goes back there when the toast goes. */
  const from = useRef<Element | null>(null);
  const go = useCallback(() => {
    const el = document.activeElement;
    if (el instanceof HTMLElement && card.current?.contains(el)) {
      handFocus(el, () =>
        from.current instanceof HTMLElement && from.current.isConnected ? from.current : null,
      );
    }
    dismiss(t.id);
  }, [dismiss, t.id]);
  // One that is leaving has been pressed, and the keyboard was dealt with then. A key that comes
  // after a press with the pointer would bring it back to where nobody is any more.
  const [stands, offers] = leaving ? [] : [t.watch, t.action?.watch];
  useEffect(() => stands?.(go), [stands, go]);
  useEffect(() => offers?.(go), [offers, go]);
  const held = hovered || focused || waiting;
  const left = useRef(0);
  // What it says next has to be read as well.
  useLayoutEffect(() => {
    left.current = toastLife(t);
  }, [t]);
  useEffect(() => {
    if (held) return;
    const since = performance.now();
    const timer = setTimeout(() => dismiss(t.id), left.current);
    return () => {
      clearTimeout(timer);
      left.current -= performance.now() - since;
    };
  }, [held, dismiss, t]);
  return (
    <div
      ref={card}
      className="toast"
      data-kind={t.kind}
      data-leaving={leaving ? '' : undefined}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onFocus={(e) => setFocused(e.target.matches(':focus-visible'))}
      onBlur={() => setFocused(false)}
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {t.kind === 'error' ? (
          <path d="M12 8v5m0 3.5v.01M10.3 3.9 2.6 17a2 2 0 0 0 1.7 3h15.4a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" />
        ) : t.kind === 'success' ? (
          <path d="M5 12.5l4.5 4.5L19 7.5" />
        ) : (
          <path d="M12 11v6m0-9.5v.01M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z" />
        )}
      </svg>
      <span>{said(t.text)}</span>
      {[t.action, t.action?.or].map(
        (a, i) =>
          a && (
            <button
              key={i}
              className="toast__action"
              aria-pressed={a.pressed}
              aria-description={a.tip}
              onFocus={(e) => {
                if (!card.current?.contains(e.relatedTarget)) from.current = e.relatedTarget;
              }}
              onClick={() => {
                a.run();
                const news = a.next?.();
                // Shorter words must not pull the buttons from under the pointer.
                if (news && card.current) card.current.style.minWidth = `${card.current.offsetWidth}px`;
                if (news) goOn(t.id, news);
                else go();
              }}
              {...(a.tip && tip(a.tip))}
            >
              {a.label}
            </button>
          ),
      )}
    </div>
  );
}

/** The notices, and below them `staying`, for as long as whoever draws the layer gives it. */
export function ToastLayer({ staying }: { staying?: ReactNode }) {
  const stays = !!staying;
  const [list, setList] = useState<(Standing & { leaving?: boolean })[]>([]);
  const dismiss = useCallback((id: number) => {
    setList((l) => l.map((t) => (t.id === id ? { ...t, leaving: true } : t)));
    setTimeout(() => setList((l) => l.filter((t) => t.id !== id)), TOAST_EXIT_MS);
  }, []);
  const goOn = useCallback((id: number, news: ToastNews) => {
    const at = performance.now();
    setList((l) =>
      l.map((t) => (t.id === id ? { ...t, at, action: undefined, watch: undefined, ...news } : t)),
    );
  }, []);
  useEffect(() => {
    let pressed = 0;
    const press = () => {
      pressed = performance.now();
    };
    window.addEventListener('pointerdown', press, true);
    window.addEventListener('keydown', press, true);
    pushToast = (t) => {
      const [before, at] = [pressed, performance.now()];
      setList((l) => [...stayingBeside(l, t, before), { ...t, at }]);
    };
    return () => {
      window.removeEventListener('pointerdown', press, true);
      window.removeEventListener('keydown', press, true);
      pushToast = () => {};
    };
  }, []);

  // They are put where they lie on nothing a person is busy with, and again whenever that or they change.
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !(list.length || stays)) return;
    const page = document.documentElement;
    const put = () => {
      el.removeAttribute('style');
      page.style.removeProperty('--notices');
      const place = (few: boolean) => {
        el.toggleAttribute('data-few', few);
        return placeNotices(
          { width: el.offsetWidth, height: el.offsetHeight },
          { width: window.innerWidth, height: window.innerHeight },
          keptBoxes(),
        );
      };
      // Where all of them have no room, the older ones wait until there is some.
      let at = place(false);
      if (at.takes) at = place(true);
      el.style.left = `${at.centre}px`;
      if (at.maxWidth) el.style.setProperty('--notice-width', `${at.maxWidth}px`);
      if (at.bottom !== undefined) el.style.bottom = `${at.bottom}px`;
      else Object.assign(el.style, { bottom: 'auto', top: `${at.top}px` });
      if (at.takes) page.style.setProperty('--notices', `${at.takes}px`);
    };
    put();
    const unwatch = watchKept(put);
    return () => {
      unwatch();
      page.style.removeProperty('--notices');
    };
  }, [list, stays]);
  return createPortal(
    <div className="toasts" aria-live="polite" ref={box}>
      {list.map((t) => (
        <ToastCard key={t.id} toast={t} leaving={!!t.leaving} dismiss={dismiss} goOn={goOn} />
      ))}
      {staying}
    </div>,
    document.body,
  );
}

// ──────────────────────────────────────────────────────────── helpers ──

/** Collapsible section state shared across mounts, keyed by id. */
const collapsed = new Map<string, boolean>();
const CollapseCtx = createContext(0);

export function useCollapsed(id: string, initial = false): [boolean, () => void] {
  useContext(CollapseCtx);
  const [, force] = useState(0);
  const value = collapsed.get(id) ?? initial;
  return [
    value,
    () => {
      collapsed.set(id, !value);
      force((n) => n + 1);
    },
  ];
}
