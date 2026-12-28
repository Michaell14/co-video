import { DEFAULT_TEXT, type Clip } from '@tandem/core';
import { describe, expect, it } from 'vitest';
import { dockTab, dockTabs, tabName } from '../src/features/editor/dockTabs';
import { rowAt, topsOf } from '../src/features/captionList/rows';
import { beginsStep } from '../src/features/captionList/typingSteps';
import { carried, type TextState } from '../src/features/viewer/typingHistory';
import { captionsOf, captionTracks, listsCaptions } from '../src/state/captionList';
import { clip, stage, track } from './watch-stage';

const line = (id: string, on: string, start: number): Clip =>
  clip(id, on, start, start + 30, { type: 'text', text: { ...DEFAULT_TEXT, content: id } });

describe('the captions there are to list', () => {
  const s = stage(
    [
      track('v1', 0),
      track('words', 1, { name: 'Captions' }),
      track('more', 2, { name: 'Subtitles 2' }),
      track('empty', 3, { name: 'Captions 3' }),
      track('titles', 4),
    ],
    [
      line('two', 'words', 40),
      line('one', 'words', 0),
      clip('picture', 'words', 80, 90, { type: 'solid' }),
      line('other', 'more', 10),
      line('title', 'titles', 0),
    ],
  );

  it('are those of the tracks that are called so, as far as they have any', () => {
    expect(captionTracks(s.p).map((t) => t.id)).toEqual(['more', 'words']);
    expect(captionsOf(s.p, 'words').map((c) => c.id)).toEqual(['one', 'two']);
  });

  it('are listed where films are cut, and only while there are any', () => {
    expect(listsCaptions(s.p, 'edit')).toBe(true);
    expect([listsCaptions(s.p, 'color'), listsCaptions(s.p, 'audio')]).toEqual([false, false]);
    const none = stage([track('v1', 0), track('words', 1, { name: 'Captions' })], [line('title', 'v1', 0)]);
    expect(listsCaptions(none.p, 'edit')).toBe(false);
  });
});

describe('the tab of the list', () => {
  it('stands between the inspector and the comments, for as long as there are captions', () => {
    expect(dockTabs('three', true)).toEqual(['main', 'captions', 'comments']);
    expect(dockTabs('two', true)).toEqual(['library', 'main', 'captions', 'comments']);
    expect(dockTabs('three')).toEqual(['main', 'comments']);
    expect(tabName('captions', 'edit')).toBe('Captions');
  });

  it('is none in a small window, where the list lies over the inspector', () => {
    for (const form of ['one', 'beside'] as const) {
      expect(dockTabs(form, true)).toEqual(['timeline', 'library', 'main', 'comments']);
      expect(dockTab(form, 'captions', true, true)).toBe('captions');
    }
  });

  it('gives way to the inspector when the last caption has gone', () => {
    expect(dockTab('three', 'captions', true, true)).toBe('captions');
    expect(dockTab('three', 'captions', true, false)).toBe('main');
    expect(dockTab('one', 'captions', true, false)).toBe('main');
  });
});

describe('the cursor in a text that something else has changed', () => {
  it('stays in the words it was in', () => {
    // What comes before it moves it, and what comes behind it does not.
    expect(carried('one two', 'one and two', 7)).toBe(11);
    expect(carried('one two', 'one two three', 3)).toBe(3);
    // The second half of a line is joined to it, or taken from it again.
    expect(carried('one', 'one two', 3)).toBe(3);
    expect(carried('one two', 'one', 3)).toBe(3);
    // Of two spaces the one that was typed with the word goes with it again.
    expect(carried('slowly on up', 'slowly up', 9)).toBe(6);
    // In the middle of what is no longer there it goes to where that was.
    expect(carried('one fat cat', 'one cat', 6)).toBe(4);
  });
});

describe('what is typed into a line', () => {
  const at = (text: string): TextState => ({ text, start: text.length, end: text.length });
  /** Type one letter after the other, and answer with what each step added. */
  function steps(from: string, letters: string): string[] {
    const out: string[] = [];
    let last = null;
    let now = at(from);
    for (const letter of letters) {
      const after = at(now.text + letter);
      if (beginsStep(last, now, after, 'insertText')) out.push('');
      out[out.length - 1] += letter;
      last = { after, kind: 'insertText' };
      now = after;
    }
    return out;
  }

  it('is a step for each word, with the space before it', () => {
    expect(steps('we walk', ' slowly  on')).toEqual([' slowly', '  on']);
    expect(steps('', 'And so')).toEqual(['And', ' so']);
  });

  it('is one step for a run of erasing, and a new one where the cursor was moved or something was pasted', () => {
    const erased = { after: at('we wal'), kind: 'deleteContentBackward' };
    expect(beginsStep(erased, at('we wal'), at('we wa'), 'deleteContentBackward')).toBe(false);
    expect(beginsStep(erased, at('we wal'), at('we walk'), 'insertText')).toBe(true);
    const typed = { after: at('we'), kind: 'insertText' };
    expect(
      beginsStep(typed, { text: 'we', start: 0, end: 0 }, { text: 'awe', start: 1, end: 1 }, 'insertText'),
    ).toBe(true);
    expect(beginsStep(typed, at('we'), at('we walk'), 'insertFromPaste')).toBe(true);
  });
});

describe('rows of different heights', () => {
  it('are found by where they are, and beyond the ends it is the last one there', () => {
    const tops = topsOf([34, 51, 34]);
    expect(tops).toEqual([0, 34, 85, 119]);
    expect([0, 33.9, 34, 84, 85, 118].map((y) => rowAt(tops, y))).toEqual([0, 0, 1, 1, 2, 2]);
    expect([rowAt(tops, -20), rowAt(tops, 900), rowAt([0], 10)]).toEqual([0, 2, 0]);
  });
});
