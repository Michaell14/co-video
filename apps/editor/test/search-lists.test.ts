import { describe, expect, it } from 'vitest';
import { TRANSITIONS } from '@tandem/core';
import { find, holds } from '../src/features/search/find';
import { asTransition, countIn, noMatch, SEARCHED, TRANSITION_TILES } from '../src/features/search/things';
import { shortcutsFor } from '../src/features/palette/shortcutList';
import { COMMANDS } from '../src/state/shortcuts';

describe('the search of the media pool', () => {
  it('finds a file by a part of its name, as typed or in the other spelling', () => {
    expect(holds('Beach_01.mp4', 'beach')).toBe(true);
    expect(holds('Beach_01.mp4', '_01.mp4')).toBe(true);
    expect(holds('Beach_01.mp4', 'beach 01')).toBe(true);
    expect(holds('Café.mov', 'cafe')).toBe(true);
    expect(holds('Colour test.mov', 'color')).toBe(true);
    expect(holds('Colour test.mov', 'colou')).toBe(true);
    expect(holds('Beach_01.mp4', 'sea')).toBe(false);
  });

  it('shows all for nothing typed, and nothing for signs no name has', () => {
    expect(holds('Beach_01.mp4', '  ')).toBe(true);
    expect(holds('Beach_01.mp4', '???')).toBe(false);
  });
});

describe('the way on to the other tabs of the library', () => {
  it('counts what each has for the words', () => {
    expect(countIn('effects', 'vintage')).toBeGreaterThan(4);
    expect(countIn('transitions', 'vintage')).toBe(1);
    expect(countIn('text', 'circle')).toBe(1);
    expect(countIn('text', 'background')).toBe(1);
    for (const tab of SEARCHED) expect(countIn(tab, 'qqqq'), tab).toBe(0);
  });

  it('has the crossfade between sounds among the transitions, by the words of its command', () => {
    expect(countIn('transitions', 'constant power')).toBe(1);
    expect(find(TRANSITION_TILES, 'crossfade', asTransition).map((t) => t.name)[0]).toBe('Crossfade');
    expect(TRANSITION_TILES).toHaveLength(TRANSITIONS.length + 1);
  });

  it('says what was not found', () => {
    expect(noMatch('effects', ' zzz ')).toBe('No effects match “zzz”.');
  });
});

describe('the search of the shortcuts', () => {
  const rows = (query: string): string[] => shortcutsFor(query).flatMap((s) => s.rows.map((r) => r.title));

  it('lists every command that has a key when nothing is typed', () => {
    const titles = rows('');
    for (const c of COMMANDS) if (c.keys?.length) expect(titles, c.id).toContain(c.title);
    expect(shortcutsFor('').map((s) => s.title)).toEqual(
      expect.arrayContaining(['Playback', 'Source monitor', 'Mouse', 'Sliders']),
    );
  });

  it('finds a command by other words for it, and leaves out sections without any', () => {
    expect(rows('razor')).toContain('Blade tool');
    expect(shortcutsFor('razor').map((s) => s.title)).toEqual(['Timeline', 'Tools']);
  });

  it('has the keys that are the source monitor’s own, and says of all others what they do there', () => {
    const monitor = (query: string) => shortcutsFor(query).find((s) => s.title === 'Source monitor');
    const { rows: own, note } = monitor('')!;
    expect(own.map((r) => [r.title, r.keys])).toEqual([
      ['Insert', ['comma']],
      ['Overwrite', ['period']],
      ['Add on top', ['shift+period']],
      ['Close', ['escape']],
    ]);
    expect(note).toBe('Playing, stepping and marking work on the file while it is open.');
    // By the words of the command that does it, which are nowhere in the row.
    expect(monitor('back to the timeline')!.rows.map((r) => r.title)).toEqual(['Close']);
    expect(monitor('back to the timeline')!.note).toBe(note);
    expect(rows('add on top')).toContain('Add on top');
  });

  it('has what is done with keys and the pointer that is no command', () => {
    expect(rows('creep')).toEqual(['Creep at a quarter of the speed']);
    expect(shortcutsFor('hold k').map((s) => s.title)).toContain('Playback');
    expect(rows('slip')).toEqual(expect.arrayContaining(['Slip a clip']));
    expect(rows('slide')).toEqual(expect.arrayContaining(['Slide a clip between its neighbours']));
  });

  it('has what is done with sounds by hand', () => {
    expect(rows('crossfade')).toEqual([
      'Add default transition',
      'Add crossfade between sounds',
      'Crossfade two sounds',
    ]);
    expect(rows('volume point')).toEqual(
      expect.arrayContaining(['Volume point of a track', 'Remove a volume point']),
    );
  });

  it('finds what is done with the pointer by how it is done', () => {
    expect(rows('double-click')).toEqual(expect.arrayContaining(['Type into a title', 'Reset a control']));
    // In the section about titles it only says "the same".
    expect(rows('titles')).toContain('The same, wherever the keyboard is');
  });

  it('keeps the order of the list', () => {
    const all = rows('');
    const some = rows('clip');
    expect(some.length).toBeGreaterThan(5);
    expect(some.map((t) => all.indexOf(t))).toEqual(
      [...some.map((t) => all.indexOf(t))].sort((a, b) => a - b),
    );
  });

  it('has nothing for what is no word', () => {
    expect(shortcutsFor('qqqq')).toEqual([]);
  });
});
