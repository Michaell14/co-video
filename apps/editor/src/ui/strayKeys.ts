/**
 * Keys typed on after the text field they were meant for has gone.
 *
 * A field someone is typing into can leave the page without their doing: somebody else deletes the
 * title, puts it into a compound clip, locks or removes its track, or whoever they follow goes to
 * another timeline. The keyboard then falls back to the page, where the next letters of the word
 * are shortcuts that cut, trim and move clips. So those keys reach nothing: not until the person
 * has shown that they mean something else by them. That is a press of the pointer, a key with Ctrl,
 * Alt or ⌘, a function key, Tab, Escape, or the keyboard in another text field. There is no time
 * after which a letter counts again, since nobody can say how long someone looks for a word; what
 * says what happened stays up for as long as it lasts.
 *
 * Space and the arrows are another matter. They play and move the playhead, which changes nothing in
 * the project, and someone who has seen the field go reaches for them first. They work again once
 * nothing has been typed for a moment (`PAUSE_MS`); and when no letter comes right after them, as
 * one would in a word, everything else does too.
 *
 * A field the person closed themselves (with Escape or Enter, by a press elsewhere, by leaving it)
 * holds nothing back, and the shortcuts work at once.
 */
import { isTextEntry, layerOpen, spendKeys, watchKeys } from './layers';

/** What says why a field went, by the field. Null when it has been said, or there is nothing to say. */
const reasons = new WeakMap<Element, () => string | null>();

/** Say what is told when `field` goes away from under the person: asked at that moment. */
export function whenLost(field: Element, reason: () => string | null): void {
  reasons.set(field, reason);
}

/** Whether somebody typing into `field` is told so why it went, if it goes. */
export const lossIsTold = (field: Element | null): boolean => field !== null && reasons.has(field);

/** Of a key press, what tells apart typing, leaving a field, and asking for something else. */
export type Pressed = Pick<
  KeyboardEvent,
  'key' | 'ctrlKey' | 'altKey' | 'metaKey' | 'defaultPrevented' | 'target'
> &
  Partial<Pick<KeyboardEvent, 'getModifierState' | 'isComposing'>>;

/** What the guard has to be told about the page. */
export interface Page {
  /** Whether keys that `target` gets are text for it. */
  isField(target: EventTarget | null): target is Element;
  /** Whether a field is still there to be typed into. */
  usable(field: Element): boolean;
  /** Whether it has the keyboard. */
  focused(field: Element): boolean;
  /** Whether a dialog, a menu or the palette is open: the keys are its own then. */
  covered(): boolean;
  /** Tell the person, for as long as `until` has not come and a little longer. */
  say(text: string, until: Promise<void>): void;
  /** Call `fn` once everything that the present event sets off has been done. */
  after(fn: () => void): void;
  /** Call `fn` in `ms` milliseconds, unless what is returned has been called by then. */
  wait(ms: number, fn: () => void): () => void;
}

/** For how long nobody has typed when Space and the arrows are no longer part of a text. */
export const PAUSE_MS = 1000;

const GO_ON = 'Press Escape or click to go on.';
// True of a field that has left the page, and of one that is still seen and takes no more text.
const ENDED = 'You can no longer type in that field.';

/** Keys that change a text or move about in one and are not a letter of it. */
const EDITING = new Set([
  'Enter',
  'Backspace',
  'Delete',
  'Insert',
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  // A letter on its way, by an accent or an input method.
  'Dead',
  'Compose',
  'Process',
  'Unidentified',
]);
const typed = (key: string): boolean => key.length === 1 || EDITING.has(key);
/** Those that play or move the playhead where there is no field, and change nothing in the project. */
const MOVING = new Set([' ', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End']);
/** Those that edit a text with Ctrl, Alt or ⌘ held as well (a word at a time), and are no shortcut then. */
const BY_THE_WORD = new Set(['Enter', 'Backspace', 'Delete', 'Insert', 'Home', 'End']);
const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock', 'Fn', 'NumLock']);

/** Whether the key is held with Ctrl, Alt or ⌘. AltGr, which types letters, is told as both of the first. */
const combined = (e: Pressed): boolean =>
  (e.ctrlKey || e.altKey || e.metaKey) && !e.getModifierState?.('AltGraph');

export class TypingGuard {
  /** The text field that has the keyboard, or had it when it went. */
  private field: Element | null = null;
  /** The last press of a key or the pointer, as far as it can have been what took the field away. */
  private lastKey: Pressed | null = null;
  private pointed = false;
  /** The event of that press is still being dealt with. */
  private acting: object | null = null;
  /** Set while keys are held back: what lets them go again, and when that is. */
  private letGo: (() => void) | null = null;
  private until: Promise<void> = Promise.resolve();
  /** The person has not been told yet why their keys do nothing. */
  private untold = false;
  /** Nothing has been typed for a moment since the field went. */
  private paused = false;
  /** Stops waiting for the moment that is waited for. */
  private stop: (() => void) | null = null;

  constructor(private readonly page: Page) {}

  get holding(): boolean {
    return this.letGo !== null;
  }

  /** Nobody is typing into a field: there is none to watch. */
  get idle(): boolean {
    return this.field === null;
  }

  /** The keyboard has gone to `target`. */
  focusIn(target: EventTarget | null): void {
    if (this.page.isField(target)) {
      this.release();
      this.field = target;
      // What brought the keyboard here is not what takes the field away again.
      this.lastKey = null;
      this.pointed = false;
    } else this.check();
  }

  /** The pointer was pressed on `target`: whatever it takes away, the person sees to where they go on. */
  pointerDown(target: EventTarget | null): void {
    this.release();
    this.lastKey = null;
    this.pointed = !(this.field && target === this.field);
  }

  /**
   * See whether the field that had the keyboard is still there. Called when something has left the
   * page or a control in it was disabled, when the keyboard has left the field, and at every key.
   */
  check(): void {
    const { field } = this;
    if (!field) return;
    if (this.page.usable(field)) {
      // Left as it stands: the person, or what they pressed, has put the keyboard elsewhere.
      if (!this.page.focused(field)) this.field = null;
      return;
    }
    this.field = null;
    if (this.closed(field)) return;
    this.until = new Promise<void>((resolve) => (this.letGo = resolve));
    const reason = reasons.get(field)?.() ?? null;
    this.untold = reason === null;
    if (reason !== null) this.page.say(`${reason} ${GO_ON}`, this.until);
    this.typing();
  }

  /** A key was pressed. True when it was typed for a field that is gone, and must reach nothing. */
  keyDown(e: Pressed): boolean {
    this.check();
    if (this.holding) {
      // A key that belongs to a dialog is not one that goes astray.
      if (this.page.covered() || MODIFIERS.has(e.key)) return false;
      if (e.key === 'Escape') {
        this.release();
        return true;
      }
      const command = combined(e) && !BY_THE_WORD.has(e.key);
      if (typed(e.key) && !command) {
        if (this.paused && !combined(e) && MOVING.has(e.key)) {
          this.inAMoment(() => this.release());
          return false;
        }
        this.typing();
        if (this.untold) this.page.say(`${ENDED} ${GO_ON}`, this.until);
        this.untold = false;
        return true;
      }
      // Any other key says nothing of what is meant: one that switches the input method, or the volume.
      if (command || e.key === 'Tab' || /^F\d+$/.test(e.key)) this.release();
      return false;
    }
    if (MODIFIERS.has(e.key)) return false;
    this.pointed = false;
    this.lastKey = e;
    const event = {};
    this.acting = event;
    this.page.after(() => {
      if (this.acting === event) this.acting = null;
    });
    return false;
  }

  /** Whether the last thing the person did is what took the field away. */
  private closed(field: Element): boolean {
    if (this.pointed) return true;
    const e = this.lastKey;
    // While an input method composes, its keys are its own: Enter takes what it offers.
    if (!e || e.isComposing) return false;
    if (e.key === 'Escape' || e.key === 'Tab') return true;
    // Enter breaks a line where a text has more than one, unless the field makes something else of it.
    if (e.key === 'Enter' && (field.tagName !== 'TEXTAREA' || combined(e) || e.defaultPrevented)) return true;
    // A command given from within the field, which has done its work by the time its event is over.
    return combined(e) && this.acting !== null;
  }

  /** Something was typed for the field that is gone. */
  private typing(): void {
    this.paused = false;
    this.inAMoment(() => (this.paused = true));
  }

  private inAMoment(fn: () => void): void {
    this.stop?.();
    this.stop = this.page.wait(PAUSE_MS, fn);
  }

  private release(): void {
    this.letGo?.();
    this.letGo = null;
  }
}

/** Keep the keys of this page from going astray. `say` tells the person what happened. */
export function guardTyping(say: Page['say']): void {
  const guard = new TypingGuard({
    isField: (target): target is Element => isTextEntry(target),
    usable: (field) =>
      field.isConnected && !field.matches(':disabled') && (layerOpen() || !field.closest('[inert]')),
    focused: (field) => document.activeElement === field,
    covered: layerOpen,
    say,
    after: (fn) => void setTimeout(fn, 0),
    wait: (ms, fn) => {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
  });
  const check = () => guard.check();
  // Only while there is a field to watch: a browser does not always say that a field with the
  // keyboard has left the page, and says so late of one that can no longer be used.
  const watch = new MutationObserver(() => {
    guard.check();
    if (guard.idle) watch.disconnect();
  });
  watchKeys((e) => {
    if (!guard.keyDown(e)) return false;
    // Held down, a key that was typed astray is not a shortcut later on either.
    spendKeys();
    return true;
  });
  window.addEventListener('pointerdown', (e) => guard.pointerDown(e.target), true);
  window.addEventListener(
    'focusin',
    (e) => {
      guard.focusIn(e.target);
      if (!guard.idle)
        watch.observe(document.body, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['disabled', 'inert'],
        });
    },
    true,
  );
  // A field that is being taken out of the page is told so while it is still in it.
  window.addEventListener('focusout', () => queueMicrotask(check), true);
}
