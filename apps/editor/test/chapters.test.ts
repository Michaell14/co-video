import { describe, expect, it } from 'vitest';
import { addGenerator, applyEdits, emptyProject, sequenceEnd, type Edit, type Project } from '@tandem/core';
import { chaptersOf } from '../src/features/export/chapters';

/** A film of so many seconds, with markers at these. */
function film(
  seconds: number,
  marks: [at: number, name: string][],
  fps = { fpsNum: 30, fpsDen: 1 },
): Project {
  const rate = fps.fpsNum / fps.fpsDen;
  const empty = applyEdits(emptyProject(), [{ op: 'settings', patch: fps }]);
  const { edits } = addGenerator(empty, 'solid', { frame: 0, duration: Math.round(seconds * rate) });
  const markers: Edit[] = marks.map(([at, name], i) => ({
    op: 'setMarker',
    marker: { id: `m${i}`, frame: Math.round(at * rate), name, color: '#fff', note: '' },
  }));
  return applyEdits(empty, [...edits, ...markers]);
}

describe('the markers as chapters', () => {
  it('are one line each, in the order of the film, as YouTube reads them', () => {
    // Put there in another order than they come in.
    const p = film(300, [
      [125.9, 'The harbour'],
      [0, 'Morning'],
      [40, 'On  the\nroad <again>'],
    ]);
    expect(chaptersOf(p)).toEqual({
      count: 3,
      text: '0:00 Morning\n0:40 On the road ‹again›\n2:05 The harbour',
      wrong: null,
    });
  });

  it('begin with the film, whatever the first marker does', () => {
    const later = film(120, [
      [30, 'One'],
      [60, 'Two'],
    ]);
    expect(chaptersOf(later)!.text).toBe('0:00 Start\n0:30 One\n1:00 Two');
    expect(chaptersOf(later)!.wrong).toBeNull();
    // What comes before it is too short to be a chapter: it is a part of this one.
    const soon = film(120, [
      [9.5, 'One'],
      [60, 'Two'],
      [90, 'Three'],
    ]);
    expect(chaptersOf(soon)!.text).toBe('0:00 One\n1:00 Two\n1:30 Three');
  });

  it('are numbered where nobody has given a name', () => {
    const p = film(120, [
      [20, 'Marker 1'],
      [50, 'Marker 3'],
      [80, '  '],
      [100, 'Marker of the river'],
    ]);
    expect(chaptersOf(p)!.text).toBe(
      '0:00 Start\n0:20 Chapter 2\n0:50 Chapter 3\n1:20 Chapter 4\n1:40 Marker of the river',
    );
  });

  it('say what YouTube has against them, and are there all the same', () => {
    const one = chaptersOf(film(60, [[0, 'Only']]))!;
    expect(one).toEqual({ count: 1, text: '0:00 Only', wrong: 'YouTube wants three at least.' });
    const quick = film(60, [
      [0, 'One'],
      [20, 'Two'],
      [26, 'Three'],
    ]);
    expect(chaptersOf(quick)!.wrong).toBe('YouTube wants ten seconds for each, and “Two” is shorter.');
    // The last one goes to the end of the film.
    const late = film(60, [
      [0, 'One'],
      [20, 'Two'],
      [55, 'Three'],
    ]);
    expect(chaptersOf(late)!.wrong).toContain('“Three”');
    expect(chaptersOf(late)!.count).toBe(3);
  });

  it('count from where the file begins, for a part of the film', () => {
    const p = film(200, [
      [10, 'Before'],
      [60, 'One'],
      [75, 'Two'],
      [90, 'Three'],
      [150, 'After'],
    ]);
    expect(chaptersOf(p, { in: 50 * 30, out: 110 * 30 })!.text).toBe(
      '0:00 Before\n0:10 One\n0:25 Two\n0:40 Three',
    );
    // Only where no chapter has begun yet is it the start, and a name that nobody has given stays none.
    expect(chaptersOf(p, { in: 0, out: 70 * 30 })!.text).toBe('0:00 Start\n0:10 Before\n1:00 One');
    const nameless = film(200, [
      [10, 'Marker 1'],
      [60, 'One'],
    ]);
    expect(chaptersOf(nameless, { in: 40 * 30, out: 110 * 30 })!.text).toBe('0:00 Chapter 1\n0:20 One');
    expect(chaptersOf(p, { in: 160 * 30, out: 170 * 30 })).toBeNull();
  });

  it('go by the clock where the frame rate is not a whole number, and past an hour', () => {
    const p = film(
      4000,
      [
        [0, 'One'],
        [60, 'Two'],
        [3661, 'Three'],
      ],
      { fpsNum: 30000, fpsDen: 1001 },
    );
    expect(chaptersOf(p)!.text).toBe('0:00 One\n1:00 Two\n1:01:01 Three');
  });

  it('are none without markers, and none after the end of the film', () => {
    expect(chaptersOf(film(60, []))).toBeNull();
    const p = film(60, [[70, 'Late']]);
    expect(sequenceEnd(p)).toBe(1800);
    expect(chaptersOf(p)).toBeNull();
  });
});
