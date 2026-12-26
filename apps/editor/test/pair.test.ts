import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyEdits,
  clipEnd,
  resolveFrame,
  slideClips,
  slipClips,
  type Edit,
  type Project,
} from '@tandem/core';
import type { PicturePair } from '@tandem/engine';
import { setCurrentSession } from '../src/session/hooks';
import { cmd } from '../src/state/commands';
import { cutPair, endsPair, glanceAtPair, neighboursPair, showPair, type Pair } from '../src/state/pair';
import { useUI } from '../src/state/ui';
import { compound, plain, storeOf } from './compound-stage';
import { open } from './session-stage';

/** `b` over 200–260 and `c` over 260–320 on V1, the title `t` over `b` on V2, and their sound `s`. */
const film = (...edits: Edit[]): Project => applyEdits(plain(), edits);
/** Which clips the two sides show, and at which frame of the timeline. */
const shows = (pair: Pair | null) =>
  pair?.pictures.map((side) => {
    if (!side) return null;
    const { layers } = resolveFrame(side.project, side.frame);
    return [layers.map((l) => (l.kind === 'clip' ? l.layer.clip.id : 'transition')).join(), side.frame];
  }) ?? null;

describe('what is shown on both sides', () => {
  it('of a cut that is rolled: the last frame before it and the first behind it', () => {
    const pair = cutPair(film(), [['b', 'c']]);
    // What lies above is not in the way, and each side has a clip of its own for its decoder.
    expect(shows(pair)).toEqual([
      ['b|1', 259],
      ['c|2', 260],
    ]);
    expect(pair?.titles).toEqual(['Before the cut', 'After the cut']);
    expect(cutPair(film(), [])).toBeNull();
    expect(cutPair(film(), [['s', 's']])).toBeNull();
  });

  it('of a clip that is slipped: where it begins and ends', () => {
    const p = film();
    expect(shows(endsPair(p, ['s', 'b']))).toEqual([
      ['b|1', 200],
      ['b|2', 259],
    ]);
    // The very pictures the timeline has there afterwards.
    const q = applyEdits(p, slipClips(p, ['b'], 12));
    const [left] = endsPair(q, ['b'])!.pictures;
    const at = (project: Project, frame: number) => {
      const layer = resolveFrame(project, frame).layers[0];
      return layer.kind === 'clip' ? layer.layer.sourceTime : null;
    };
    expect(at(left!.project, 200)).toBe(at(q, 200));
    expect(endsPair(p, ['s'])).toBeNull();
    expect(endsPair(p, ['cap'])).toBeNull();
  });

  it('of a clip that is slid: its neighbours, and nothing where there is a gap', () => {
    const p = film();
    expect(shows(neighboursPair(p, ['c']))).toEqual([['b|1', 259], null]);
    expect(shows(neighboursPair(p, ['b', 's']))).toEqual([null, ['c|2', 260]]);
    // Clips that go together are one: what is seen is outside both.
    expect(neighboursPair(p, ['b', 'c'])).toBeNull();
    expect(neighboursPair(p, ['c', 'b'])).toBeNull();
    const q = applyEdits(p, slideClips(p, ['c'], -10));
    expect(shows(neighboursPair(q, ['c']))).toEqual([['b|1', 249], null]);
    expect(neighboursPair(p, ['s'])).toBeNull();
  });

  it('is the clip as it is in itself, also a hidden one, and without what covers its edge', () => {
    const cover = { type: 'crossfade', duration: 20 };
    const p = film(
      { op: 'updateTrack', id: 'v1', patch: { hidden: true } },
      { op: 'updateClip', id: 'b', patch: { enabled: false, fadeOut: 30 } },
      { op: 'updateClip', id: 'c', patch: { transIn: cover as never } },
    );
    expect(shows(cutPair(p, [['b', 'c']]))).toEqual([
      ['b|1', 259],
      ['c|2', 260],
    ]);
    const { layers } = resolveFrame(cutPair(p, [['b', 'c']])!.pictures[0]!.project, 259);
    expect(layers[0].kind === 'clip' && layers[0].layer.anim.opacity).toBe(1);
  });

  it('is the picture of a compound clip too, inside and outside of one', () => {
    const store = storeOf(plain());
    const { seq } = compound(store, ['b', 'c'], 'Scene');
    const p = store.get();
    const scene = Object.values(p.clips).find((c) => c.seqId === seq && c.type === 'video')!;
    const [first, last] = endsPair(p, [scene.id])!.pictures;
    const inner = (one: typeof first) => {
      const layer = resolveFrame(one!.project, one!.frame).layers[0];
      const within = layer.kind === 'clip' ? (layer.layer.inner?.layers ?? []) : [];
      return within.map((l) => (l.kind === 'clip' ? [l.layer.clip.id, l.layer.key] : null));
    };
    // What is inside has a decoder of its own on each side as well.
    const [[b, one]] = inner(first) as [string, string][];
    const [[c, two]] = inner(last) as [string, string][];
    expect([b, c]).toEqual(['b', 'c']);
    expect(one.startsWith(`${scene.id}|1`)).toBe(true);
    expect(two.startsWith(`${scene.id}|2`)).toBe(true);
    expect(last!.frame).toBe(clipEnd(scene) - 1);
    store.look(seq);
    expect(cutPair(store.get(), [['b', 'c']])).not.toBeNull();
  });
});

describe('the two pictures in the viewer', () => {
  let shown: (PicturePair | null)[] = [];
  let player: ReturnType<typeof open>;
  let store: ReturnType<typeof storeOf>;
  const frames = new Set<(f: number) => void>();
  beforeEach(() => {
    vi.useFakeTimers();
    shown = [];
    store = storeOf(plain());
    player = open(store, 0);
    Object.assign(player, {
      showPair: (pair: PicturePair | null) => void shown.push(pair),
      onFrame: (fn: (f: number) => void) => {
        frames.add(fn);
        return () => frames.delete(fn);
      },
    });
    useUI.setState({ selection: ['b'], linkedSelection: false });
  });
  afterEach(() => {
    showPair(null);
    vi.useRealTimers();
    setCurrentSession(null);
    useUI.setState({ selection: [], sourceAsset: null, linkedSelection: true });
  });
  const titles = () => useUI.getState().pair;
  const pair = () => cutPair(store.get(), [['b', 'c']]);

  it('are named for as long as they are there', () => {
    showPair(pair());
    expect(titles()).toEqual(['Before the cut', 'After the cut']);
    const was = titles();
    showPair(pair());
    // The same names are not news to the viewer.
    expect(titles()).toBe(was);
    showPair(null);
    expect(titles()).toBeNull();
    expect(shown.at(-1)).toBeNull();
  });

  it('are not drawn behind the source monitor', () => {
    useUI.setState({ sourceAsset: 'inner' });
    showPair(pair());
    expect(shown).toEqual([null]);
    expect(titles()).toBeNull();
  });

  it('go by themselves after a key, and with the first sign that something else is wanted', async () => {
    glanceAtPair(pair());
    vi.advanceTimersByTime(1499);
    expect(titles()).not.toBeNull();
    vi.advanceTimersByTime(1);
    expect(titles()).toBeNull();
    expect(frames.size).toBe(0);

    glanceAtPair(pair());
    for (const fn of [...frames]) fn(12);
    expect(titles()).toBeNull();

    glanceAtPair(pair());
    store.commit([{ op: 'updateClip', id: 'a', patch: { name: 'x' } }]);
    await Promise.resolve();
    expect(titles()).toBeNull();
    // A drag that began meanwhile keeps its own.
    glanceAtPair(pair());
    showPair(pair());
    vi.advanceTimersByTime(5000);
    expect(titles()).not.toBeNull();
  });

  it('come with every press of a key that slips, and are not taken away in between', async () => {
    cmd.slip(-1);
    await Promise.resolve();
    expect(titles()).toEqual(['First frame', 'Last frame']);
    shown = [];
    vi.advanceTimersByTime(1000);
    cmd.slip(-1);
    await Promise.resolve();
    expect(shown.filter((one) => one === null)).toEqual([]);
    vi.advanceTimersByTime(1000);
    expect(titles()).not.toBeNull();
    vi.advanceTimersByTime(500);
    expect(titles()).toBeNull();
    useUI.setState({ selection: ['c'] });
    cmd.slide(-5);
    expect(titles()).toEqual(['Before the clip', 'After the clip']);
  });
});
