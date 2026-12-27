/** How a finger takes hold of a clip. What it does with it is in `e2e/phone.spec.ts`. */
import { describe, expect, it } from 'vitest';
import { endUnder } from '../src/features/timeline/touch';

describe('a finger on a clip', () => {
  it('has one of its ends near that end, and else all of it', () => {
    expect([100, 122, 123, 200, 277, 278, 300].map((x) => endUnder(x, 100, 300))).toEqual([
      'start',
      'start',
      null,
      null,
      null,
      'end',
      'end',
    ]);
  });

  it('can still take a narrow one by its middle', () => {
    expect([10, 19, 20, 25, 30, 31, 40].map((x) => endUnder(x, 10, 40))).toEqual([
      'start',
      'start',
      'start',
      null,
      'end',
      'end',
      'end',
    ]);
  });
});
