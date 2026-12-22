/** Keys that go on being typed after the field they were meant for has left the page. */
import { describe, expect, it, vi } from 'vitest';
import { PAUSE_MS, TypingGuard, whenLost, type Page, type Pressed } from '../src/ui/strayKeys';

interface FakeField {
  tagName: string;
  there: boolean;
}
const at = (field: FakeField): Element => field as unknown as Element;

/** A page with text fields that are there until the test says otherwise. */
function page() {
  const said: { text: string; over: boolean }[] = [];
  const fields = new Set<unknown>();
  let active: unknown = null;
  let covered = false;
  const tasks: (() => void)[] = [];
  let now = 0;
  const timers = new Set<{ at: number; fn: () => void }>();
  const of: Page = {
    isField: (target): target is Element => fields.has(target),
    usable: (field) => (field as unknown as FakeField).there,
    focused: (field) => active === field,
    covered: () => covered,
    say: (text, until) => {
      const entry = { text, over: false };
      said.push(entry);
      void until.then(() => (entry.over = true));
    },
    after: (fn) => void tasks.push(fn),
    wait: (ms, fn) => {
      const timer = { at: now + ms, fn };
      timers.add(timer);
      return () => void timers.delete(timer);
    },
  };
  const guard = new TypingGuard(of);
  const settle = () => tasks.splice(0).forEach((fn) => fn());
  return {
    guard,
    said,
    settle,
    texts: () => said.map((s) => s.text),
    cover: (on: boolean) => (covered = on),
    /** Let time go by. */
    pass(ms: number) {
      now += ms;
      for (const timer of [...timers].filter((t) => t.at <= now)) {
        timers.delete(timer);
        timer.fn();
      }
    },
    /** Put the keyboard into a new field. */
    into(tagName: 'TEXTAREA' | 'INPUT' = 'TEXTAREA', words?: string | null): FakeField {
      const field: FakeField = { tagName, there: true };
      fields.add(field);
      if (words !== undefined) whenLost(at(field), () => words);
      active = field;
      guard.focusIn(at(field));
      return field;
    },
    /** Put the keyboard on something else, or on nothing. */
    out(to: unknown = null) {
      active = to;
      if (to) guard.focusIn(to as EventTarget);
      guard.check();
    },
    /** Take the field away, as somebody else's edit does. */
    take(field: FakeField) {
      field.there = false;
      active = null;
      guard.check();
    },
    /** Press a key; whether it was kept from the page is the answer. */
    press(key: string, e: Partial<Pressed> = {}): boolean {
      const kept = guard.keyDown({
        key,
        ctrlKey: false,
        altKey: false,
        metaKey: false,
        defaultPrevented: false,
        target: active as EventTarget,
        ...e,
      });
      return kept;
    },
    type(text: string, e: Partial<Pressed> = {}): boolean[] {
      return [...text].map((key) => {
        const kept = this.press(key, e);
        settle();
        return kept;
      });
    },
  };
}

const GO_ON = 'Press Escape or click to go on.';
const all = (kept: boolean[]) => kept.length > 0 && kept.every(Boolean);
const none = (kept: boolean[]) => !kept.some(Boolean);

describe('keys typed on after their field has gone', () => {
  it('reach nothing, however long they go on, and it is said once why', async () => {
    const p = page();
    const title = p.into('TEXTAREA', 'This title was removed.');
    expect(none(p.type('A bird'))).toBe(true);
    p.take(title);
    expect(p.texts()).toEqual([`This title was removed. ${GO_ON}`]);
    for (let i = 0; i < 20; i++) expect(all(p.type(' was sweet, we swam'))).toBe(true);
    for (const key of ['Enter', 'Backspace', 'Delete', 'ArrowLeft', 'Home', 'End', 'Dead', 'Process'])
      expect(p.press(key), key).toBe(true);
    // A capital letter is typed with Shift, and AltGr types letters too, told as Ctrl with Alt.
    expect(p.press('Shift')).toBe(false);
    expect(p.press('A')).toBe(true);
    // Ctrl by itself is not a command yet, and may come to nothing.
    expect(p.press('Control', { ctrlKey: true })).toBe(false);
    expect(p.press('x')).toBe(true);
    const altGraph = { ctrlKey: true, altKey: true, getModifierState: (key: string) => key === 'AltGraph' };
    expect(p.press('AltGraph', altGraph)).toBe(false);
    expect(p.press('@', altGraph)).toBe(true);
    expect(p.said).toHaveLength(1);
    // What says so stays up for as long as this lasts.
    await Promise.resolve();
    expect(p.said[0].over).toBe(false);
    expect(p.guard.holding).toBe(true);
  });

  it('play and move the playhead again after a moment, and no letter goes with them', async () => {
    const moves = [' ', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'];
    for (const key of moves) {
      const p = page();
      p.take(p.into('TEXTAREA', 'This title was removed.'));
      p.pass(PAUSE_MS - 1);
      expect(p.press(key), key).toBe(true);
      // It was one of the text, so the moment begins again with it.
      p.pass(PAUSE_MS - 1);
      expect(p.press('w'), key).toBe(true);
      p.pass(PAUSE_MS);
      expect(p.press(key), key).toBe(false);
      expect(p.press(key), key).toBe(false);
      // The next word, by someone who was looking for it.
      expect(all(p.type('was sweet')), key).toBe(true);
      expect(p.press(key), key).toBe(true);
      expect(p.guard.holding, key).toBe(true);
      expect(p.said).toHaveLength(1);
      expect(p.said[0].over).toBe(false);
    }
  });

  it('count again when nothing is typed after Space or an arrow that did something', async () => {
    const p = page();
    p.take(p.into('TEXTAREA', 'This title was removed.'));
    p.pass(PAUSE_MS);
    expect(p.press(' ')).toBe(false);
    p.pass(PAUSE_MS - 1);
    expect(p.press('ArrowLeft')).toBe(false);
    p.pass(PAUSE_MS - 1);
    expect(p.guard.holding).toBe(true);
    p.pass(1);
    expect(p.guard.holding).toBe(false);
    expect(none(p.type('sjkl'))).toBe(true);
    await vi.waitFor(() => expect(p.said[0].over).toBe(true));
    expect(p.said).toHaveLength(1);
    // The next field is watched like the first.
    p.take(p.into('TEXTAREA', 'This title was removed.'));
    expect(p.press(' ')).toBe(true);
    // A letter alone changes the project however long it took to come.
    p.pass(60_000);
    for (const key of ['w', 'Enter', 'Backspace', 'Delete']) expect(p.press(key), key).toBe(true);
  });

  it('are still typed when they edit a word at a time or switch the input method', () => {
    const p = page();
    p.take(p.into('TEXTAREA', 'This title was removed.'));
    for (const how of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }])
      for (const key of ['Backspace', 'Delete', 'Enter', 'Home', 'End'])
        expect(p.press(key, how), key).toBe(true);
    // These are no letters, and no shortcuts either: they do what they do.
    for (const key of ['HangulMode', 'KanaMode', 'AudioVolumeUp', 'ContextMenu'])
      expect(p.press(key), key).toBe(false);
    expect(all(p.type(' was sweet'))).toBe(true);
    // A second pause does not make a command of Ctrl with one of the keys above.
    p.pass(PAUSE_MS);
    expect(p.press('Home', { ctrlKey: true })).toBe(true);
    expect(p.press('ArrowLeft', { ctrlKey: true })).toBe(false);
    expect(p.guard.holding).toBe(false);
  });

  it('count again from a press of the pointer on, or a key that is not typed', async () => {
    const ways: [string, (p: ReturnType<typeof page>) => void][] = [
      ['a press', (p) => p.guard.pointerDown({} as EventTarget)],
      ['Ctrl', (p) => expect(p.press('z', { ctrlKey: true })).toBe(false)],
      ['Alt', (p) => expect(p.press('g', { altKey: true })).toBe(false)],
      ['⌘', (p) => expect(p.press('k', { metaKey: true })).toBe(false)],
      ['a function key', (p) => expect(p.press('F2')).toBe(false)],
      ['Tab', (p) => expect(p.press('Tab')).toBe(false)],
      // Escape says that they have seen it, and does nothing else.
      ['Escape', (p) => expect(p.press('Escape')).toBe(true)],
      ['another field', (p) => void p.into()],
    ];
    for (const [name, way] of ways) {
      const p = page();
      const title = p.into('TEXTAREA', 'This title was removed.');
      p.type('A');
      p.take(title);
      expect(p.press('b'), name).toBe(true);
      way(p);
      expect(p.guard.holding, name).toBe(false);
      expect(none(p.type('jkl ')), name).toBe(true);
      await vi.waitFor(() => expect(p.said[0].over).toBe(true));
      expect(p.said).toHaveLength(1);
    }
  });

  it('are the shortcuts at once for someone who closed the field themselves', () => {
    const ways: [string, (p: ReturnType<typeof page>) => void, 'TEXTAREA' | 'INPUT'][] = [
      ['Escape', (p) => p.press('Escape'), 'TEXTAREA'],
      ['Ctrl+Enter', (p) => p.press('Enter', { ctrlKey: true }), 'TEXTAREA'],
      ['Enter in a field of one line', (p) => p.press('Enter'), 'INPUT'],
      ['Enter that sends', (p) => p.press('Enter', { defaultPrevented: true }), 'TEXTAREA'],
      ['Tab', (p) => p.press('Tab'), 'INPUT'],
      ['a press elsewhere', (p) => p.guard.pointerDown({} as EventTarget), 'TEXTAREA'],
      // The palette, a workspace: what the key does is done by the time its event is over.
      ['a command', (p) => p.press('3', { altKey: true }), 'INPUT'],
    ];
    for (const [name, way, tag] of ways) {
      const p = page();
      const field = p.into(tag, 'Never said.');
      p.type('name');
      way(p);
      p.take(field);
      expect(p.guard.holding, name).toBe(false);
      expect(p.press('c'), name).toBe(false);
      expect(p.said, name).toEqual([]);
    }
  });

  it('are kept when the last press was one that goes with typing', () => {
    const ways: [string, (p: ReturnType<typeof page>, field: FakeField) => void][] = [
      ['a new line', (p) => p.press('Enter')],
      ['a word taken back', (p) => (p.press('Backspace', { ctrlKey: true }), p.settle())],
      ['the caret put somewhere', (p, field) => p.guard.pointerDown(at(field))],
      ['nothing typed yet', () => {}],
      // What Enter and Escape do to a word that is being composed is not done to the field.
      ['a word taken from an input method', (p) => p.press('Enter', { isComposing: true, ctrlKey: true })],
      ['a word given up in an input method', (p) => p.press('Escape', { isComposing: true })],
      ['a letter after a press', (p) => (p.guard.pointerDown({} as EventTarget), p.type('x'))],
    ];
    for (const [name, way] of ways) {
      const p = page();
      const field = p.into('TEXTAREA', 'This title was removed.');
      way(p, field);
      p.take(field);
      expect(p.guard.holding, name).toBe(true);
      expect(p.press('c'), name).toBe(true);
    }
    // Enter was taken for what the field said until then, and the caret put back into it.
    const again = page();
    const name = again.into('INPUT', null);
    again.press('Enter');
    again.guard.pointerDown(at(name));
    again.take(name);
    expect(again.press('c')).toBe(true);
    // Enter began the typing here and did not end it.
    const p = page();
    p.press('Enter', { defaultPrevented: true });
    const field = p.into('TEXTAREA', 'This title was removed.');
    p.take(field);
    expect(p.press('c')).toBe(true);
  });

  it('are the shortcuts after a field that was left and went later', () => {
    const p = page();
    const field = p.into('INPUT', 'Never said.');
    p.type('name');
    p.out({ tagName: 'BUTTON' });
    p.take(field);
    expect(none(p.type('jkl'))).toBe(true);
    expect(p.said).toEqual([]);
    expect(p.guard.idle).toBe(true);
  });

  it('are found astray at the key itself where the browser says nothing of the field', () => {
    const p = page();
    const field = p.into('TEXTAREA', 'This title was removed.');
    p.type('A');
    field.there = false;
    expect(p.press('b')).toBe(true);
    expect(p.said).toHaveLength(1);
  });

  it('are explained by the first of them where nothing says more about the field', () => {
    for (const words of [undefined, null]) {
      const p = page();
      const field = p.into('INPUT', words);
      p.type('12');
      p.take(field);
      // Nobody has to be told of a field they had done with.
      expect(p.said).toEqual([]);
      expect(all(p.type('34'))).toBe(true);
      expect(p.texts()).toEqual([`You can no longer type in that field. ${GO_ON}`]);
    }
  });

  it('go to a dialog that is open, and are kept again once it has closed', () => {
    const p = page();
    p.take(p.into('TEXTAREA', 'This title was removed.'));
    p.cover(true);
    expect(none(p.type('ab'))).toBe(true);
    expect(p.press('Escape')).toBe(false);
    p.cover(false);
    expect(p.press('c')).toBe(true);
  });
});
