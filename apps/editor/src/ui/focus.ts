/** Where the keyboard is, how it came there, and where it goes when what it was on is no longer there. */
/**
 * The keys that carry focus from one control to another: Tab, F6 from one part of the window to the
 * next, and the keys that step through a list.
 */
const FOCUS_KEYS = new Set([
  'Tab',
  'F6',
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
  'Home',
  'End',
  'PageUp',
  'PageDown',
]);

/**
 * Follow how the focused control came by its focus: `true` from the function returned while the
 * keyboard brought it there (Tab, an arrow key in a tab list or a menu), `false` once a press of
 * the pointer has. `:focus-visible` cannot be asked instead: in Chromium any key press, the very
 * Space in question included, turns it on for a button that a click left focused.
 *
 * Focus also arrives without having been brought: a menu, a dialog or the palette closes on Escape
 * or Enter and hands it back, or the window comes to the front again. The control it returns to is
 * then what it was the last time it had the focus, so a button that was clicked before the palette
 * opened is not operated by the Space that follows, and one that was reached with Tab still is.
 *
 * `bring` moves the focus for whoever has just pressed something, and it counts as brought by the
 * keyboard unless that was the pointer: a command that ends at a question has its first answer
 * ready for Space.
 */
export function watchFocus(
  target: Pick<Window, 'addEventListener'>,
): (() => boolean) & { bring(el: { focus(o?: FocusOptions): void }, o?: FocusOptions): void } {
  // What focus that arrives now follows from: a key that moves it, a press of the pointer, or
  // neither of them.
  let cause: 'key' | 'pointer' | null = null;
  let focused: object | null = null;
  let byKeyboard = false;
  const brought = new WeakMap<object, boolean>();
  const note = (keyboard: boolean): void => {
    byKeyboard = keyboard;
    if (focused) brought.set(focused, keyboard);
  };
  target.addEventListener(
    'keydown',
    (e) => {
      // With Ctrl, Alt or the command key these keys switch tabs and windows, or are shortcuts.
      const moves = FOCUS_KEYS.has(e.key) && !e.ctrlKey && !e.altKey && !e.metaKey;
      cause = moves ? 'key' : null;
    },
    true,
  );
  target.addEventListener(
    'pointerdown',
    () => {
      cause = 'pointer';
      // Also when the press lands on the control that already has focus, and so moves none.
      note(false);
    },
    true,
  );
  target.addEventListener(
    'blur',
    (e) => {
      // The window itself, not a control in it: whatever was pressed last, here or elsewhere, it
      // is not what gives the focus back when the window returns.
      if (e.target === target) cause = null;
    },
    true,
  );
  target.addEventListener(
    'focusin',
    (e) => {
      focused = e.target;
      const before = focused ? brought.get(focused) : undefined;
      note(cause === 'key' || (cause === null && before === true));
    },
    true,
  );
  return Object.assign(() => byKeyboard, {
    bring(el: { focus(o?: FocusOptions): void }, o?: FocusOptions) {
      if (cause !== 'pointer') cause = 'key';
      el.focus(o);
    },
  });
}

/** Whether the control that has the focus was given it by the keyboard (see `watchFocus`). */
export const focusedByKeyboard = watchFocus(
  typeof window === 'undefined' ? { addEventListener() {} } : window,
);

/** Move the focus to `el` as what the last press leads to (see `watchFocus`). */
export const bringFocus = focusedByKeyboard.bring;
