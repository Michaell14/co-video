import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Clip } from '@tandem/core';
import { setCurrentSession } from '../src/session/hooks';
import { setScale } from '../src/state/props';
import { plain, storeOf } from './compound-stage';
import { open } from './session-stage';

vi.mock('../src/ui/core', () => ({ toast: vi.fn() }));
afterEach(() => setCurrentSession(null));

describe('the scale of several clips', () => {
  it('is written as one change of the document, and a mirrored clip stays mirrored', () => {
    const store = storeOf(plain());
    open(store, 110);
    const keys: Clip['keyframes'] = {
      scaleX: [
        { t: 0, v: 1, e: 'linear' },
        { t: 40, v: 2, e: 'linear' },
      ],
    };
    store.commit([
      { op: 'updateClip', id: 'b', patch: { scaleX: -1.5, scaleY: 1.5 } },
      { op: 'updateClip', id: 'a', patch: { keyframes: keys } },
    ]);
    const changed = vi.fn();
    const told = vi.fn();
    store.doc.on('update', changed);
    store.subscribe(told);

    store.beginGesture();
    setScale(['a', 'b', 'c'], 0.5);

    expect(changed).toHaveBeenCalledOnce();
    expect(told).toHaveBeenCalledOnce();
    const { a, b, c } = store.get().clips;
    expect([b.scaleX, b.scaleY]).toEqual([-0.5, 0.5]);
    expect([c.scaleX, c.scaleY]).toEqual([0.5, 0.5]);
    // The one that moves gets a keyframe under the playhead and keeps the others.
    expect(a.keyframes.scaleX).toEqual([
      { t: 0, v: 1, e: 'linear' },
      expect.objectContaining({ t: 10, v: 0.5 }),
      { t: 40, v: 2, e: 'linear' },
    ]);
    expect(a.scaleY).toBe(0.5);

    store.undo();
    expect(store.get().clips.b.scaleX).toBe(-1.5);
    expect(store.get().clips.c.scaleX).toBe(1);
  });
});
