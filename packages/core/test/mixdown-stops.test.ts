/**
 * Which sounds of a project break off: the ones that are cut off in the middle of themselves with
 * nothing behind them, which whoever mixes the plan takes down for a moment so that they do not
 * click. All the others are left alone, and the clips in the plan are the same objects either way.
 */
import { describe, expect, it } from 'vitest';
import { applyEdits, audioPlan, clipEnd } from '../src';
import type { Clip, ID, Project } from '../src';
import { clip, make, put, stage } from './compound-helpers';

/** A clip of the sound track `a1` that plays another part of the file than those beside it. */
const sound = (id: ID, start: number, duration: number, init: Partial<Clip> = {}): Clip =>
  clip(id, 'audio', 'a1', start, duration, { sourceIn: 20 + start / 5, ...init });
const patch = (p: Project, id: ID, change: Partial<Clip>): Project =>
  applyEdits(p, [{ op: 'updateClip', id, patch: change }]);
/** The clips that break off, by id: those inside compound clips as well. */
const breaking = (p: Project): string[] =>
  [...audioPlan(p).stops].map((key) => key.split('/').at(-1)!).sort();

describe('a sound breaks off', () => {
  it('where its clip ends without a fade and nothing follows', () => {
    const p = put(stage(), sound('a', 0, 60), sound('b', 61, 60), sound('c', 200, 60));
    expect(breaking(p)).toEqual(['a', 'b', 'c']);
    expect(breaking(patch(p, 'b', { fadeOut: 5 }))).toEqual(['a', 'c']);
  });

  it('and not where another sound begins on the very frame, or lies over the end', () => {
    const p = put(stage(), sound('a', 0, 60), sound('b', 60, 60));
    expect(breaking(p)).toEqual(['b']);
    // Clips that lie over one another, which no operation makes.
    expect(breaking(patch(p, 'b', { start: 50 }))).toEqual(['b']);
    expect(breaking(patch(p, 'b', { start: 10, duration: 20 }))).toEqual(['a']);
  });

  it('where what follows is switched off, muted or on another track', () => {
    const p = put(stage(), sound('a', 0, 60), sound('b', 60, 60));
    expect(breaking(patch(p, 'b', { enabled: false }))).toEqual(['a']);
    expect(breaking(patch(p, 'b', { audioMuted: true }))).toEqual(['a']);
    expect(breaking(patch(p, 'b', { trackId: 'a2' }))).toEqual(['a', 'b']);
  });

  it('and not where a crossfade takes it out', () => {
    const p = put(
      stage(),
      sound('a', 0, 60),
      sound('b', 60, 60, { transIn: { type: 'crossfade', duration: 12, params: {} } }),
    );
    expect(breaking(p)).toEqual(['b']);
  });

  it('leaves the clips of the plan as the document has them', () => {
    const p = put(stage(), sound('a', 0, 60), sound('b', 100, 60));
    for (const voice of audioPlan(p).voices) expect(voice.clip).toBe(p.clips[voice.key]);
  });
});

describe('a sound inside a compound clip breaks off', () => {
  /** `x` and `y` with a gap between them, and `z` to the end, on another track: made into one clip. */
  const made = () => {
    const p = put(
      stage(),
      sound('x', 0, 40),
      sound('y', 60, 60),
      clip('z', 'audio', 'a2', 30, 90, { sourceIn: 300 }),
    );
    const { q, snd } = make(p, ['x', 'y', 'z']);
    return { q, C: snd!.id };
  };

  it('as it did outside of it', () => {
    const { q } = made();
    expect(breaking(q)).toEqual(['x', 'y', 'z']);
  });

  it('where the compound clip is cut short, and not where that has a fade', () => {
    const { q, C } = made();
    const short = patch(q, C, { duration: 100 });
    expect(audioPlan(short).voices.every((v) => v.to <= 100)).toBe(true);
    expect(breaking(short)).toEqual(['x', 'y', 'z']);
    // `x` still ends in the middle, where the fade of the compound clip has not begun.
    expect(breaking(patch(short, C, { fadeOut: 10 }))).toEqual(['x']);
  });

  it('and not at a cut through the compound clip, or where another sound follows it', () => {
    const { q, C } = made();
    const half = q.clips[C];
    const cut = put(patch(q, C, { duration: 80 }), {
      ...half,
      id: 'rest',
      start: 80,
      duration: 40,
      sourceIn: 80 / 30,
    });
    expect(audioPlan(cut).sends).toHaveLength(2);
    expect(breaking(cut)).toEqual(['x', 'y', 'z']);
    // Heard to the end of the last piece, not to the cut.
    for (const v of audioPlan(cut).voices) if (!v.key.endsWith('x')) expect(v.to).toBe(120);
    const other = put(patch(q, C, { duration: 80 }), {
      ...sound('n', 80, 40),
      trackId: half.trackId,
    });
    expect(breaking(other)).toEqual(['n', 'x']);
  });

  it('where the outermost of several is over', () => {
    const { q, C } = made();
    const outer = make(q, [C]);
    const D = outer.snd!.id;
    expect(breaking(outer.q)).toEqual(['x', 'y', 'z']);
    const short = patch(outer.q, D, { duration: 90 });
    expect(breaking(short)).toEqual(['x', 'y', 'z']);
    expect(audioPlan(short).voices.filter((v) => v.to === 90)).toHaveLength(2);
    expect(breaking(patch(short, D, { fadeOut: 4 }))).toEqual(['x']);
    expect(clipEnd(short.clips[D])).toBe(90);
  });
});
