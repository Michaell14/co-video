/** What is remembered of the marks on this device, and how it is put back and kept up to date. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  changeFrameRate,
  ProjectStore,
  type MarkedRange,
  type Project,
  type ProjectStore as Store,
} from '@tandem/core';
import { removalEdits } from '../src/features/library/pool';
import type { Session } from '../src/session/session';
import { keepMarks, mark, markedInThisVisit, marksOfKnown } from '../src/state/keepMarks';
import { forgetMarks, marksToStore, readMarks, storedMarks } from '../src/state/marks';
import { useUI } from '../src/state/ui';
import { plain, storeOf } from './compound-stage';

const KEY = 'tandem.marks.v1';
const read = (stored: unknown): unknown => readMarks(JSON.stringify(stored));
const line = (from: number | null, to: number | null) => ({ in: from, out: to, fps: 30 });

let data: Map<string, string>;
let page: EventTarget;

beforeEach(() => {
  data = new Map();
  page = new EventTarget();
  vi.useFakeTimers();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
  });
  vi.stubGlobal('window', page);
  useUI.getState().set({ sourceMarks: {}, seqPath: [] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('what is stored of the marks', () => {
  it('is read back as it was written', () => {
    const kept = {
      line: line(10, null),
      files: { a: { in: 1.5, out: 3, at: 2 }, b: { in: null, out: null, at: 4.25 } },
    };
    expect(readMarks(marksToStore(null, 'p1', kept))).toEqual({ p1: kept });
  });

  it('leaves out what is damaged, each part for itself', () => {
    for (const junk of [null, 'nonsense', '[]', '{"p1":7}', '{"p1":{"line":[],"files":"x"}}'])
      expect(readMarks(junk)).toEqual({});
    expect(
      read({
        p1: { line: line(-4, 20), files: { a: { in: 'x', out: 3, at: null }, '../b': { in: 1 } } },
        p2: { line: line(20, 20) },
        p3: { line: line(null, null), files: { a: { in: null, out: null, at: null } } },
        p4: { line: { ...line(1, 2), fps: 0 } },
        p5: { line: line(1.5, 9) },
        p6: { files: { a: { in: 5, out: 2, at: -1 } } },
        'not an id': { line: line(1, 2) },
      }),
    ).toEqual({
      p1: { line: line(null, 20), files: { a: { in: null, out: 3, at: null } } },
      p2: { line: line(20, null) },
      p5: { line: line(null, 9) },
      p6: { files: { a: { in: 5, out: null, at: null } } },
    });
  });

  it('makes room by letting go of the project used longest ago', () => {
    let stored: string | null = null;
    for (let i = 0; i < 20; i++) stored = marksToStore(stored, `p${i}`, { line: line(i, null) });
    // The first one is used again, so it is the second that is the oldest now.
    stored = marksToStore(stored, 'p0', { line: line(100, null) });
    stored = marksToStore(stored, 'p20', { line: line(20, null) });
    const left = readMarks(stored);
    expect(Object.keys(left)).toHaveLength(20);
    expect(left.p1).toBeUndefined();
    expect(left.p0).toEqual({ line: line(100, null) });
    expect(Object.keys(left).at(-1)).toBe('p20');
  });

  it('goes with a project that is deleted, and leaves the others', () => {
    data.set(KEY, marksToStore(marksToStore(null, 'p1', { line: line(1, 2) }), 'p2', { line: line(3, 4) }));
    forgetMarks('p1');
    expect(readMarks(data.get(KEY)!)).toEqual({ p2: { line: line(3, 4) } });
    expect(storedMarks('p1')).toEqual({});
  });

  it('is nothing where storage is shut', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new DOMException('The operation is insecure.', 'SecurityError');
      },
    });
    expect(storedMarks('p1')).toEqual({});
    expect(() => forgetMarks('p1')).not.toThrow();
  });
});

describe('the marks of files', () => {
  const assets = (...ids: string[]) =>
    Object.fromEntries(ids.map((id) => [id, { ...plain().assets.outer, id }])) as Project['assets'];

  it('go with a file that leaves the project, and wait for one that has not come yet', () => {
    const marks = { a: { in: 1, out: 2, at: 3 }, b: { in: 0, out: null, at: 7 } };
    expect(marksOfKnown(marks, assets('a', 'b'), assets('a'))).toEqual({ a: marks.a });
    // Nothing gone: the very same object, so that nobody is told of a change.
    expect(marksOfKnown(marks, assets('a'), assets('a'))).toBe(marks);
    expect(marksOfKnown(marks, {}, assets('a'))).toBe(marks);
  });
});

/** An open project: a store and a player that tells of its range. */
function opened(store: Store, id = 'p1') {
  let range: MarkedRange | null = null;
  const listeners = new Set<() => void>();
  const metaListeners = new Set<() => void>();
  const player = {
    getState: () => ({ range }),
    setRange: (r: MarkedRange | null) => {
      range = r;
      for (const fn of listeners) fn();
    },
    subscribe: (fn: () => void) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
  let meta: { player: typeof player | null } = { player };
  const session = {
    id,
    store,
    getMeta: () => meta,
    get player() {
      return meta.player;
    },
    subscribe: (fn: () => void) => {
      metaListeners.add(fn);
      return () => metaListeners.delete(fn);
    },
  } as unknown as Session;
  const setPlayer = (on: boolean) => {
    meta = { player: on ? player : null };
    for (const fn of metaListeners) fn();
  };
  return { session, player, range: () => range, setPlayer, listeners, metaListeners };
}
const film = () => storeOf(plain());

describe('the marks of the project that is open', () => {
  it('are put back, and written once they have come to rest', () => {
    data.set(
      KEY,
      marksToStore(null, 'p1', { line: line(200, 320), files: { inner: { in: 1, out: 2, at: 0 } } }),
    );
    const o = opened(film());
    const end = keepMarks(o.session);
    expect(o.range()).toEqual({ in: 200, out: 320 });
    expect(useUI.getState().sourceMarks).toEqual({ inner: { in: 1, out: 2, at: 0 } });
    o.player.setRange({ in: 210, out: 320 });
    vi.advanceTimersByTime(300);
    o.player.setRange({ in: 220, out: 320 });
    vi.advanceTimersByTime(399);
    expect(storedMarks('p1').line).toEqual(line(200, 320));
    vi.advanceTimersByTime(1);
    expect(storedMarks('p1').line).toEqual(line(220, 320));
    end();
    expect(useUI.getState().sourceMarks).toEqual({});
    // And nothing listens any more.
    expect([o.listeners.size, o.metaListeners.size]).toEqual([0, 0]);
  });

  it('are written when the page goes, and when the project is left after its player', () => {
    const o = opened(film());
    const end = keepMarks(o.session);
    o.player.setRange({ in: 5, out: null });
    page.dispatchEvent(new Event('pagehide'));
    expect(storedMarks('p1').line).toEqual(line(5, null));
    o.player.setRange({ in: 6, out: null });
    o.setPlayer(false);
    end();
    expect(storedMarks('p1').line).toEqual(line(6, null));
  });

  it('are left as another tab has written them while nothing changes here', () => {
    data.set(KEY, marksToStore(null, 'p1', { line: line(200, 320) }));
    const o = opened(film());
    const end = keepMarks(o.session);
    vi.advanceTimersByTime(1000);
    data.set(KEY, marksToStore(null, 'p1', { line: line(1, 2) }));
    // The player tells of every frame it goes to, with the marks as they were.
    o.player.setRange(o.range());
    page.dispatchEvent(new Event('pagehide'));
    end();
    expect(storedMarks('p1').line).toEqual(line(1, 2));
  });

  it('wait for a project that is still coming in', () => {
    data.set(KEY, marksToStore(null, 'p1', { line: line(200, null) }));
    const store = new ProjectStore();
    const o = opened(store);
    const end = keepMarks(o.session);
    expect(o.range()).toBeNull();
    store.initIfEmpty(plain().settings);
    expect(o.range()).toEqual({ in: 200, out: null });
    end();
  });

  it('do not come over what somebody has marked in the meantime', () => {
    data.set(KEY, marksToStore(null, 'p1', { line: line(200, null) }));
    const store = new ProjectStore();
    const o = opened(store);
    const end = keepMarks(o.session);
    mark(o.session, { in: 3, out: 9 }, 'in', 'out');
    store.initIfEmpty(plain().settings);
    expect(o.range()).toEqual({ in: 3, out: 9 });
    end();
  });

  it('stay as they were remembered when the project is left before it has come in', () => {
    const kept = { line: line(200, null), files: { inner: { in: 1, out: 2, at: 0 } } };
    data.set(KEY, marksToStore(null, 'p1', kept));
    const o = opened(new ProjectStore());
    const end = keepMarks(o.session);
    o.player.setRange({ in: 0, out: 1 });
    vi.advanceTimersByTime(1000);
    page.dispatchEvent(new Event('pagehide'));
    end();
    expect(storedMarks('p1')).toEqual(kept);
  });

  it('go with a file that leaves the project, and come back with it', () => {
    const store = film();
    const o = opened(store);
    const end = keepMarks(o.session);
    const files = () => useUI.getState().sourceMarks;
    const { inner, outer } = store.get().assets;
    const marks = { inner: { in: 1, out: 2, at: 0 }, outer: { in: null, out: 3, at: 1 } };
    useUI.getState().set({ sourceMarks: marks });
    store.commit(removalEdits(store.get(), [inner.id]));
    expect(files()).toEqual({ outer: marks.outer });
    vi.advanceTimersByTime(400);
    expect(storedMarks('p1').files).toEqual({ outer: marks.outer });
    // What the monitor still says of it as it closes is not what was marked in it.
    useUI.getState().set({ sourceMarks: { ...files(), inner: { in: null, out: null, at: 1 } } });
    store.undo();
    expect(files()).toEqual(marks);
    // Marked anew since, it keeps those when a file changes, and goes and comes back with them.
    useUI.getState().set({ sourceMarks: { ...marks, inner: { in: 0, out: 1, at: 0 } } });
    store.commit([{ op: 'updateAsset', id: outer.id, patch: { name: 'other' } }]);
    expect(files().inner).toEqual({ in: 0, out: 1, at: 0 });
    store.commit(removalEdits(store.get(), [inner.id, outer.id]));
    expect(files()).toEqual({});
    store.undo();
    expect(files()).toEqual({ ...marks, inner: { in: 0, out: 1, at: 0 } });
    vi.advanceTimersByTime(400);
    expect(storedMarks('p1').files).toEqual(files());
    end();
  });

  it('are counted at the rate the project has by now', () => {
    data.set(KEY, marksToStore(null, 'p1', { line: line(200, 320) }));
    const store = film();
    store.commit(changeFrameRate(store.get(), 60, 1));
    const o = opened(store);
    const end = keepMarks(o.session);
    expect(o.range()).toEqual({ in: 400, out: 640 });
    end();
  });

  it('are those of the main timeline, whichever is open', () => {
    const o = opened(film());
    const end = keepMarks(o.session);
    o.player.setRange({ in: 10, out: 20 });
    const level = { seq: 's', via: null, frame: 0, range: { in: 10, out: 20 }, scrollX: 0, ppf: 1 };
    useUI.getState().set({ seqPath: [level] });
    o.player.setRange({ in: 70, out: 80 });
    vi.advanceTimersByTime(400);
    expect(storedMarks('p1').line).toEqual(line(10, 20));
    end();
  });
});

describe('a range that was marked in this visit', () => {
  it('is one with both ends marked since the project was opened', () => {
    data.set(KEY, marksToStore(null, 'p1', { line: line(200, 320) }));
    const o = opened(film());
    const end = keepMarks(o.session);
    expect(markedInThisVisit(o.session)).toBe(false);
    mark(o.session, { in: 210, out: 320 }, 'in');
    expect(markedInThisVisit(o.session)).toBe(false);
    mark(o.session, { in: 210, out: 300 }, 'out');
    expect(markedInThisVisit(o.session)).toBe(true);
    mark(o.session, null);
    expect(markedInThisVisit(o.session)).toBe(false);
    end();
    // The next project has not been marked by this one.
    const next = opened(film(), 'p2');
    next.player.setRange({ in: 1, out: 2 });
    expect(markedInThisVisit(next.session)).toBe(false);
  });
});
