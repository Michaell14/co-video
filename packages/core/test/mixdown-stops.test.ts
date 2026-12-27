/**
 * Which sounds of a project break off: the ones that are cut off in the middle of themselves with
 * nothing behind them, which whoever mixes the plan takes down for a moment so that they do not
 * click. And which are eased at a cut as well: those in which somebody speaks. All the others are left
 * alone, and the clips in the plan are the same objects either way.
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

/** The voices that come up out of a cut and those that go down into one, by id. */
const eased = (p: Project): { up: string[]; down: string[] } => {
  const names = (keys: ReadonlySet<string>): string[] =>
    [...keys].map((key) => key.split('/').at(-1)!).sort();
  const { softIn, softOut, stops } = audioPlan(p);
  // What breaks off does so by itself, and is not cut as well.
  for (const key of softOut) expect(stops.has(key)).toBe(false);
  return { up: names(softIn), down: names(softOut) };
};

describe('a cut is eased', () => {
  /** Three pieces of one take after one another, the middle one from another place of it, and one that goes on. */
  const said = (init: Partial<Clip> = {}): Clip[] => [
    clip('p', 'audio', 'a1', 30, 60, { sourceIn: 10, ...init }),
    clip('q', 'audio', 'a1', 90, 60, { sourceIn: 13, ...init }),
    clip('r', 'audio', 'a1', 150, 60, { sourceIn: 15, ...init }),
  ];
  const film = (id: ID, linkId: string, start: number): Clip =>
    clip(id, 'video', 'v1', start, 60, { sourceIn: start, linkId });

  it('for sound that is linked to a picture', () => {
    const [p, q, r] = said();
    const take = put(
      stage(),
      film('P', 'p', 30),
      film('Q', 'q', 90),
      film('R', 'r', 150),
      { ...p, linkId: 'p' },
      { ...q, linkId: 'q' },
      { ...r, linkId: 'r' },
    );
    // `r` goes on where `q` ends in the file: nothing is cut there. Nothing comes after `r`, so it
    // breaks off as any sound does.
    expect(eased(take)).toEqual({ up: ['p', 'q'], down: ['p'] });
    expect(breaking(take)).toEqual(['r']);
    // Another sound on the track, that belongs to no picture, is cut as it was.
    expect(eased(patch(take, 'q', { linkId: null }))).toEqual({ up: ['p'], down: ['p'] });
    // Two sounds that are linked to one another have no picture.
    expect(eased(applyEdits(take, [{ op: 'removeClip', id: 'P' }]))).toEqual({ up: ['q'], down: [] });
  });

  it('for all that is on a track marked as one somebody speaks on, and for nothing else', () => {
    expect(eased(put(stage({ a1: { speech: true } }), ...said()))).toEqual({ up: ['p', 'q'], down: ['p'] });
    expect(eased(put(stage({ a2: { speech: true } }), ...said()))).toEqual({ up: [], down: [] });
  });

  it('where it comes after nothing, or after what is not heard', () => {
    const voice = put(stage({ a1: { speech: true } }), ...said());
    expect(eased(patch(voice, 'q', { enabled: false }))).toEqual({ up: ['p', 'r'], down: [] });
    expect(eased(patch(voice, 'q', { audioMuted: true }))).toEqual({ up: ['p', 'r'], down: [] });
    expect(breaking(patch(voice, 'q', { audioMuted: true }))).toEqual(['p', 'r']);
  });

  it('and not where a fade or a crossfade does it', () => {
    const voice = put(stage({ a1: { speech: true } }), ...said());
    expect(eased(patch(voice, 'q', { fadeIn: 3 }))).toEqual({ up: ['p'], down: ['p'] });
    expect(eased(patch(voice, 'p', { fadeOut: 3 }))).toEqual({ up: ['p', 'q'], down: [] });
    const faded = patch(voice, 'q', { transIn: { type: 'crossfade', duration: 12, params: {} } });
    expect(eased(faded)).toEqual({ up: ['p'], down: [] });
    // On a cut that the take goes over, a crossfade does nothing, and nothing is to be eased either.
    const over = patch(voice, 'r', { transIn: { type: 'crossfade', duration: 12, params: {} } });
    expect(eased(over)).toEqual({ up: ['p', 'q'], down: ['p'] });
  });

  it('at another frame rate by where the pieces lie then', () => {
    const p = put(stage({ a1: { speech: true } }), ...said());
    expect(eased(p).up).toEqual(['p', 'q']);
    // The same frames are other seconds: `r` no longer begins where `q` ends.
    const slower = applyEdits(p, [{ op: 'settings', patch: { fpsNum: 25 } }]);
    expect(Object.values(slower.clips)[0]).toBe(Object.values(p.clips)[0]);
    expect(eased(slower).up).toEqual(['p', 'q', 'r']);
  });

  it('inside a compound clip as outside of it, and at the edges that one has', () => {
    const p = put(stage({ a1: { speech: true } }), ...said());
    const { q, snd } = make(p, ['p', 'q', 'r']);
    const C = snd!.id;
    expect(eased(q)).toEqual({ up: ['p', 'q'], down: ['p'] });
    expect(breaking(q)).toEqual(['r']);
    // Cut through `q`, on whose track somebody speaks: the voice inside ends and begins there.
    const { trackId } = q.clips[C];
    const next = clip('n', 'audio', trackId, 120, 60, { sourceIn: 300 });
    const short = put(patch(q, C, { duration: 90 }), next);
    expect(
      audioPlan(short)
        .voices.map((v) => v.key.split('/').at(-1))
        .sort(),
    ).toEqual(['n', 'p', 'q']);
    expect(eased(short)).toEqual({ up: ['n', 'p', 'q'], down: ['p', 'q'] });
    expect(breaking(short)).toEqual(['n']);
    const late = patch(q, C, { start: 60, duration: 150, sourceIn: 1 });
    expect(eased(late)).toEqual({ up: ['p', 'q'], down: ['p'] });
    expect(eased(patch(late, C, { fadeIn: 4 }))).toEqual({ up: ['q'], down: ['p'] });
    // A cut through the compound clip that goes on is none.
    const half = q.clips[C];
    const cut = put(patch(q, C, { duration: 90 }), {
      ...half,
      id: 'rest',
      start: 120,
      duration: 90,
      sourceIn: half.sourceIn + 3,
    });
    expect(audioPlan(cut).sends).toHaveLength(2);
    expect(eased(cut)).toEqual({ up: ['p', 'q'], down: ['p'] });
  });

  it('inside a compound clip on a track somebody speaks on, unless a track inside is marked', () => {
    const { q, snd } = make(put(stage(), ...said(), clip('m', 'audio', 'a2', 30, 60)), ['p', 'q', 'r', 'm']);
    expect(eased(q)).toEqual({ up: [], down: [] });
    const spoken = applyEdits(q, [{ op: 'updateTrack', id: snd!.trackId, patch: { speech: true } }]);
    expect(eased(spoken)).toEqual({ up: ['m', 'p', 'q'], down: ['p'] });
    // Music in it that is cut on its own is as it was once the voice inside has its mark.
    const inside = audioPlan(q).buses.find(
      (b) => b.into !== null && audioPlan(q).voices.some((v) => v.bus === b.key && v.key.endsWith('/p')),
    )!;
    const marked = applyEdits(spoken, [{ op: 'updateTrack', id: inside.track.id, patch: { speech: true } }]);
    expect(eased(marked)).toEqual({ up: ['p', 'q'], down: ['p'] });
  });
});
