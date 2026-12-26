import { describe, expect, it, vi } from 'vitest';
import { PictureLosses } from '../src/media/losses';

describe('PictureLosses', () => {
  it('keeps what is missing for the file, in its order, and tells of every change', () => {
    const losses = new PictureLosses();
    const told = vi.fn();
    losses.onChange = told;
    expect(losses.of('a')).toEqual([]);
    losses.lose('a', { from: 8, to: 10, cause: 'second' });
    losses.lose('a', { from: 2, to: 4, cause: 'first' });
    expect(losses.of('a')).toEqual([
      { from: 2, to: 4, cause: 'first' },
      { from: 8, to: 10, cause: 'second' },
    ]);
    expect(losses.of('b')).toEqual([]);
    expect(told.mock.calls).toEqual([['a'], ['a']]);
    // What is known already is not news.
    losses.lose('a', { from: 8.5, to: 9 });
    losses.lose('a', { from: 2, to: 4 });
    expect(told).toHaveBeenCalledTimes(2);
  });

  it('joins what touches, in the words of the one in front', () => {
    const losses = new PictureLosses();
    losses.lose('a', { from: 4, to: 6, cause: 'behind' });
    losses.lose('a', { from: 2, to: 4, cause: 'in front' });
    expect(losses.of('a')).toEqual([{ from: 2, to: 6, cause: 'in front' }]);
    losses.lose('a', { from: 5, to: Infinity, cause: 'the rest' });
    expect(losses.of('a')).toEqual([{ from: 2, to: Infinity, cause: 'in front' }]);
  });

  it('takes back what decodes after all, from the front or from the middle on', () => {
    const losses = new PictureLosses();
    losses.lose('a', { from: 2, to: 6 });
    losses.shown('a', 0, 1.9);
    losses.shown('a', 6, 6.04);
    expect(losses.of('a')).toEqual([{ from: 2, to: 6 }]);
    // Running into it from in front, it gives way frame by frame.
    losses.shown('a', 2, 2.04);
    losses.shown('a', 2.04, 2.08);
    expect(losses.of('a')).toEqual([{ from: 2.08, to: 6 }]);
    // Started inside: what lies in front of that is as it was.
    losses.shown('a', 5, 5.04);
    expect(losses.of('a')).toEqual([{ from: 2.08, to: 5 }]);
    losses.lose('b', { from: 1, to: 1.04 });
    losses.shown('b', 1, 1.04);
    expect(losses.of('b')).toEqual([]);
  });

  it('forgets a file that has been replaced', () => {
    const losses = new PictureLosses();
    losses.lose('a', { from: 2, to: Infinity, cut: true });
    const told = vi.fn();
    losses.onChange = told;
    losses.forget('b');
    expect(told).not.toHaveBeenCalled();
    losses.forget('a');
    expect(told).toHaveBeenCalledExactlyOnceWith('a');
    expect(losses.of('a')).toEqual([]);
  });
});
