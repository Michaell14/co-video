import { describe, expect, it } from 'vitest';
import { Pace, PIECE_LEAST, PIECE_MOST } from '../src/session/pace';

/** What the requests of one upload carry, in MiB, over a line of so many bytes a millisecond. */
function pieces(line: (request: number) => number, count: number): number[] {
  const pace = new Pace();
  return Array.from({ length: count }, (_, i) => {
    const { size } = pace;
    pace.took(size / line(i));
    return size / PIECE_LEAST;
  });
}

describe('how much of a file goes with one request', () => {
  it('begins small, so that something is seen to happen, and grows on a quick line', () => {
    expect(pieces(() => 1e6, 6)).toEqual([1, 2, 4, 8, 8, 8]);
  });

  it('stays small on a slow one: five megabits a second are more than a second for a megabyte', () => {
    expect(pieces(() => 625, 4)).toEqual([1, 1, 1, 1]);
  });

  it('comes down again when the line gets slower, and never below the least', () => {
    expect(pieces((i) => (i < 4 ? 1e6 : 1000), 9)).toEqual([1, 2, 4, 8, 8, 4, 2, 1, 1]);
    expect(PIECE_MOST).toBe(8 * PIECE_LEAST);
  });
});
