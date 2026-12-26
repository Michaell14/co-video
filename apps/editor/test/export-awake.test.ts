import { describe, expect, it, vi } from 'vitest';
import { keepAwake, type Waker } from '../src/features/export/awake';

/** A page that can be put away and brought back, and a screen that says when it is held. */
function screen() {
  const listeners = new Set<() => void>();
  const page = {
    visibilityState: 'visible' as DocumentVisibilityState,
    addEventListener: (_: string, then: any) => void listeners.add(then),
    removeEventListener: (_: string, then: any) => void listeners.delete(then),
  };
  let holding = 0;
  const locks: { taken: () => void }[] = [];
  const waker: Waker & { refuse: boolean } = {
    refuse: false,
    request: vi.fn(async () => {
      if (waker.refuse || page.visibilityState !== 'visible') throw new DOMException('no', 'NotAllowedError');
      const gone: (() => void)[] = [];
      let on = true;
      holding++;
      const end = () => {
        if (!on) return;
        on = false;
        holding--;
        for (const then of gone) then();
      };
      locks.push({ taken: end });
      return {
        release: async () => end(),
        addEventListener: (_: 'release', then: () => void) => void gone.push(then),
      };
    }),
  };
  const turn = (to: DocumentVisibilityState) => {
    page.visibilityState = to;
    // The browser lets go of it with the page.
    if (to === 'hidden') for (const lock of locks) lock.taken();
    for (const then of [...listeners]) then();
  };
  return { page: page as unknown as Document, waker, turn, locks, held: () => holding, listeners };
}
const settled = () => new Promise((go) => setTimeout(go));

describe('keeping the screen awake', () => {
  it('holds it until it is let go of', async () => {
    const s = screen();
    const told = vi.fn();
    const off = keepAwake(told, s.waker, s.page);
    await settled();
    expect(s.held()).toBe(1);
    expect(told.mock.calls).toEqual([[true]]);
    off();
    await settled();
    expect(s.held()).toBe(0);
    expect(s.listeners.size).toBe(0);
    // Nobody is told of what they did themselves.
    expect(told).toHaveBeenCalledTimes(1);
  });

  it('asks again when the page is back, as the browser lets go when it is hidden', async () => {
    const s = screen();
    const told = vi.fn();
    const off = keepAwake(told, s.waker, s.page);
    await settled();
    s.turn('hidden');
    await settled();
    expect(s.held()).toBe(0);
    s.turn('visible');
    await settled();
    expect(s.held()).toBe(1);
    expect(told.mock.calls).toEqual([[true], [false], [true]]);
    // And not twice while it is held.
    s.turn('visible');
    await settled();
    expect(s.held()).toBe(1);
    off();
    s.turn('hidden');
    s.turn('visible');
    await settled();
    expect(s.held()).toBe(0);
    expect(s.waker.request).toHaveBeenCalledTimes(2);
  });

  it('says when the browser refuses, or has no such thing, and throws nothing', async () => {
    const s = screen();
    s.waker.refuse = true;
    const told = vi.fn();
    keepAwake(told, s.waker, s.page)();
    const off = keepAwake(told, s.waker, s.page);
    await settled();
    expect(told.mock.calls).toEqual([[false]]);
    off();
    keepAwake(told, undefined, s.page)();
    expect(told.mock.calls).toEqual([[false], [false]]);
  });

  it('lets go of one that comes after the export is over', async () => {
    const s = screen();
    const told = vi.fn();
    keepAwake(told, s.waker, s.page)();
    await settled();
    expect(s.waker.request).toHaveBeenCalledTimes(1);
    expect(s.held()).toBe(0);
    expect(told).not.toHaveBeenCalled();
  });
});
