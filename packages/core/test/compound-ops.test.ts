import { describe, expect, it } from 'vitest';
import {
  CLIP_TYPE_COLORS,
  COMPOUND_COLOR,
  MAIN,
  LOOSE_SOUND_AT_NORMAL_SPEED,
  ONLY_SOUND_AT_NORMAL_SPEED,
  SOUND_AT_NORMAL_SPEED,
  addAssetToTimeline,
  addCompoundToTimeline,
  addGenerator,
  addTrack,
  applyEdits,
  changeFrameRate,
  clipAtRate,
  clipColor,
  clipEnd,
  closeGap,
  deleteClips,
  deleteRange,
  edlLeftOut,
  edlNotice,
  everySequence,
  fpsOf,
  framesToSeconds,
  freezeFrame,
  innerFrameAt,
  insertClips,
  linkClips,
  makeClip,
  makeTransition,
  moveTrack,
  openGap,
  pasteClips,
  placeClips,
  removeTrack,
  rippleCloseGap,
  rippleDelete,
  rippleTrim,
  rollEdit,
  rootOf,
  secondsToFrame,
  sequenceSpan,
  setRamp,
  setSpeed,
  setTransition,
  slipClips,
  speedRefusal,
  splitClips,
  srtNotice,
  titlesInCompounds,
  toEdl,
  trimClips,
  trimRange,
  unlinkClips,
  viewOf,
} from '../src';
import type { Clip, Edit, ID, Marker, Project } from '../src';
import { DEFAULT_TEXT } from '../src';
import { MEDIA, RATES, clip, done, make, put, stage, wellFormed } from './compound-helpers';

interface Nested {
  /** The project, with the compound clip on V1 and A1. */
  q: Project;
  seq: ID;
  pic: Clip;
  snd: Clip;
  /** Picture and sound, as an operation on the whole compound clip names them. */
  ids: ID[];
}

/**
 * A compound clip of a shot with its sound, frames 7 to 37, and a title, frames 20 to 60: it shows
 * frames 7 to 60 of its sequence. `at` moves it to begin somewhere else on the timeline.
 */
function nested(rate: readonly [number, number] = [30, 1], at?: number): Nested {
  const p = put(
    stage({}, { fpsNum: rate[0], fpsDen: rate[1] }),
    clip('shot', 'video', 'v1', 7, 30, { linkId: 'take' }),
    clip('sound', 'audio', 'a1', 7, 30, { linkId: 'take' }),
    clip('title', 'text', 'v2', 20, 40, { text: DEFAULT_TEXT }),
  );
  const m = make(p, ['shot', 'title'], 'Scene');
  const q =
    at === undefined
      ? m.q
      : applyEdits(
          m.q,
          m.created.map((id): Edit => ({ op: 'updateClip', id, patch: { start: at } })),
        );
  return {
    q,
    seq: m.seq,
    pic: q.clips[m.pic?.id as string],
    snd: q.clips[m.snd?.id as string],
    ids: m.created,
  };
}

/** The same, showing only frames `from` up to `to` of its sequence. */
function narrowed(from: number, to: number, rate: readonly [number, number] = [30, 1], at = 100): Nested {
  const n = nested(rate);
  const q = applyEdits(
    n.q,
    n.ids.map((id): Edit => ({
      op: 'updateClip',
      id,
      patch: { start: at, duration: to - from, sourceIn: framesToSeconds(from, n.q.settings) },
    })),
  );
  return { ...n, q, pic: q.clips[n.pic.id], snd: q.clips[n.snd.id] };
}

/** The frame of its sequence that a compound clip shows on each of its frames. */
const shown = (p: Project, c: Clip): number[] =>
  Array.from({ length: c.duration }, (_, i) => innerFrameAt(c, i, p));

/** The numbers from `from` up to `to`. */
const run = (from: number, to: number): number[] => Array.from({ length: to - from }, (_, i) => from + i);

const rateName = ([num, den]: readonly [number, number]): string => (num / den).toFixed(2);

describe('cutting a compound clip', () => {
  for (const rate of RATES) {
    for (const at of [undefined, 113]) {
      const where = at === undefined ? 'where it was made' : 'moved';
      it(`${rateName(rate)} fps, ${where}: a split at any frame leaves every frame showing what it showed`, () => {
        const { q, pic, snd, ids, seq } = nested(rate, at);
        const before = shown(q, pic);
        expect(before).toEqual(run(7, 60));
        expect(shown(q, snd)).toEqual(before);
        for (let f = pic.start + 1; f < clipEnd(pic); f++) {
          const r = splitClips(q, ids, f);
          const after = applyEdits(q, r.edits);
          expect(r.created).toHaveLength(2);
          const cut = f - pic.start;
          for (const half of [pic, snd]) {
            const left = after.clips[half.id];
            const right = r.created.map((id) => after.clips[id]).find((c) => c.type === half.type) as Clip;
            // Another clip that shows the same sequence.
            expect(right.seqId).toBe(seq);
            expect(left.seqId).toBe(seq);
            expect([left.start, clipEnd(left), right.start, clipEnd(right)]).toEqual([
              half.start,
              f,
              f,
              clipEnd(half),
            ]);
            const [a, b] = [shown(after, left), shown(after, right)];
            expect(a, `left of ${f}`).toEqual(before.slice(0, cut));
            expect(b, `right of ${f}`).toEqual(before.slice(cut));
            // Across the cut the next frame follows.
            expect(b[0]).toBe((a.at(-1) as number) + 1);
          }
          // The two right halves belong together, the two left ones still do.
          const [x, y] = r.created.map((id) => after.clips[id]);
          expect(x.linkId).toBeTruthy();
          expect(x.linkId).toBe(y.linkId);
          expect(x.linkId).not.toBe(pic.linkId);
          expect(after.clips[pic.id].linkId).toBe(pic.linkId);
        }
      });

      it(`${rateName(rate)} fps, ${where}: a trim of the head by any amount leaves the rest showing what it showed`, () => {
        const { q, pic, snd, ids } = nested(rate, at);
        const before = shown(q, pic);
        for (let d = 1; d < pic.duration; d++) {
          const after = applyEdits(q, trimClips(q, ids, 'start', d));
          for (const half of [pic, snd]) {
            const c = after.clips[half.id];
            expect([c.start, c.duration]).toEqual([half.start + d, half.duration - d]);
            expect(shown(after, c), `head by ${d}`).toEqual(before.slice(d));
          }
          // Pulled out again as far as it goes, it is back on the first frame of its contents.
          expect(trimRange(after, ids, 'start', false).min).toBe(-d);
          const back = applyEdits(after, trimClips(after, ids, 'start', -d - 9));
          expect(shown(back, back.clips[pic.id])).toEqual(before);
        }
      });

      it(`${rateName(rate)} fps, ${where}: a trim of the tail by any amount leaves the rest showing what it showed`, () => {
        const { q, pic, snd, ids } = nested(rate, at);
        const before = shown(q, pic);
        for (let d = 1; d < pic.duration; d++) {
          const after = applyEdits(q, trimClips(q, ids, 'end', -d));
          for (const half of [pic, snd]) {
            const c = after.clips[half.id];
            expect([c.start, c.duration]).toEqual([half.start, half.duration - d]);
            expect(shown(after, c), `tail by ${d}`).toEqual(before.slice(0, -d));
          }
          expect(trimRange(after, ids, 'end', false).max).toBe(d);
          const back = applyEdits(after, trimClips(after, ids, 'end', d + 9));
          expect(shown(back, back.clips[pic.id])).toEqual(before);
        }
      });
    }
  }

  it('gives pieces that show the same sequence when another clip is laid over the middle', () => {
    const { q, pic, seq } = nested();
    const before = shown(q, pic);
    const over = insertClips(q, [clip('over', 'video', 'v1', 20, 10)]);
    const after = applyEdits(q, over.edits);
    const pieces = Object.values(after.clips)
      .filter((c) => c.seqId === seq && c.type === 'video')
      .sort((a, b) => a.start - b.start);
    expect(pieces.map((c) => [c.start, clipEnd(c)])).toEqual([
      [7, 20],
      [30, 60],
    ]);
    expect(shown(after, pieces[0])).toEqual(before.slice(0, 13));
    expect(shown(after, pieces[1])).toEqual(before.slice(23));
    // The sound was not overwritten and is whole.
    expect(Object.values(after.clips).filter((c) => c.seqId === seq && c.type === 'audio')).toHaveLength(1);
  });
});

describe('the ends of a compound clip stop at its contents', () => {
  it('cannot be pulled out past the first or the last frame of the sequence', () => {
    const { q, pic, ids } = nested();
    expect(trimRange(q, ids, 'start', false).min).toBe(-0);
    expect(trimRange(q, ids, 'end', false).max).toBe(0);
    expect(trimRange(q, ids, 'start', true).min).toBe(-0);
    expect(trimRange(q, ids, 'end', true).max).toBe(0);
    expect(trimClips(q, ids, 'start', -10)).toEqual([]);
    expect(trimClips(q, ids, 'end', 10)).toEqual([]);
    expect(trimClips(q, [pic.id], 'end', 10)).toEqual([]);
    expect(rippleTrim(q, ids, 'end', 10).edits).toEqual([]);
    expect(rippleTrim(q, ids, 'start', -10).edits).toEqual([]);
    expect(slipClips(q, ids, 5)).toEqual([]);
    expect(slipClips(q, ids, -5)).toEqual([]);
  });

  for (const rate of RATES) {
    it(`${rateName(rate)} fps: a narrowed one opens up to exactly its contents, by trim, ripple trim, roll and slip`, () => {
      // It shows frames 17 to 45 of the 7 to 60 its sequence covers.
      const { q, pic, snd, ids } = narrowed(17, 45, rate);
      expect(shown(q, pic)).toEqual(run(17, 45));
      expect(trimRange(q, ids, 'start', false)).toMatchObject({ min: -10 });
      expect(trimRange(q, ids, 'end', false)).toMatchObject({ max: 15 });

      const head = applyEdits(q, trimClips(q, ids, 'start', -1000));
      expect(shown(head, head.clips[pic.id])).toEqual(run(7, 45));
      expect(shown(head, head.clips[snd.id])).toEqual(run(7, 45));
      const tail = applyEdits(head, trimClips(head, ids, 'end', 1000));
      expect(shown(tail, tail.clips[pic.id])).toEqual(run(7, 60));
      expect(shown(tail, tail.clips[snd.id])).toEqual(run(7, 60));

      // With a ripple: the same limits.
      expect(trimRange(q, ids, 'start', true).min).toBe(-10);
      expect(trimRange(q, ids, 'end', true).max).toBe(15);
      const rippled = applyEdits(q, rippleTrim(q, ids, 'end', 1000).edits);
      expect(shown(rippled, rippled.clips[pic.id])).toEqual(run(17, 60));
      const rippledHead = applyEdits(q, rippleTrim(q, ids, 'start', -1000).edits);
      expect(shown(rippledHead, rippledHead.clips[pic.id])).toEqual(run(7, 45));

      // Slipped as far as it goes either way, it ends on the last frame or begins on the first.
      const late = applyEdits(q, slipClips(q, ids, 1000));
      expect(shown(late, late.clips[pic.id])).toEqual(run(32, 60));
      expect(shown(late, late.clips[snd.id])).toEqual(run(32, 60));
      const early = applyEdits(q, slipClips(q, ids, -1000));
      expect(shown(early, early.clips[pic.id])).toEqual(run(7, 35));
      const some = applyEdits(q, slipClips(q, ids, 4));
      expect(shown(some, some.clips[pic.id])).toEqual(run(21, 49));

      // A roll of the cut to the clip after it, and of the cut from the clip before it.
      const between = put(
        q,
        clip('prev', 'video', 'v1', 40, 60, { sourceIn: 10 }),
        clip('next', 'video', 'v1', 128, 60, { sourceIn: 10 }),
      );
      const rolledOut = applyEdits(between, rollEdit(between, pic.id, 'next', 1000));
      expect(shown(rolledOut, rolledOut.clips[pic.id])).toEqual(run(17, 60));
      expect(rolledOut.clips.next.start).toBe(143);
      const rolledIn = applyEdits(between, rollEdit(between, 'prev', pic.id, -1000));
      expect(shown(rolledIn, rolledIn.clips[pic.id])).toEqual(run(7, 45));
      expect(clipEnd(rolledIn.clips.prev)).toBe(90);
    });
  }

  it('lets a compound clip of an empty or a missing sequence be trimmed freely: there is nothing to stop at', () => {
    const p = put(stage(), clip('ghost', 'video', 'v1', 50, 50, { assetId: null, seqId: 'gone' }));
    expect(trimRange(p, ['ghost'], 'end', false).max).toBe(1e9);
    expect(trimClips(p, ['ghost'], 'end', 25)).toHaveLength(1);
  });
});

describe('the speed of a compound clip', () => {
  const sentence =
    "A compound clip's sound plays at normal speed only. Unlink or delete its sound clip to change the speed of the picture.";

  it('is not changed while its sound is among the clips: the sentence says what to do', () => {
    const { q, pic, snd, ids } = nested();
    expect(SOUND_AT_NORMAL_SPEED).toBe(sentence);
    expect(setSpeed(q, ids, 2)).toEqual([]);
    expect(speedRefusal(q, ids, { speed: 2 })).toBe(sentence);
    expect(setSpeed(q, [snd.id], 0.5)).toEqual([]);
    expect(speedRefusal(q, [snd.id], { speed: 0.5 })).toBe(sentence);
    // The other direction.
    expect(setSpeed(q, ids, 1, true)).toEqual([]);
    expect(speedRefusal(q, ids, { reverse: true })).toBe(sentence);
    // A ramp reaches every clip linked to the one it is set on.
    const ramp = [
      { m: 0.3, v: 1 },
      { m: 0.8, v: 3 },
    ];
    expect(setRamp(q, [pic.id], { ramps: { [pic.id]: ramp } })).toEqual([]);
    expect(speedRefusal(q, [pic.id], { ramps: { [pic.id]: ramp } })).toBe(sentence);
    expect(setRamp(q, ids, { ramps: { [pic.id]: ramp, [snd.id]: ramp } })).toEqual([]);
    // Nothing of a change is made when a part of it is refused.
    const mixed = put(q, clip('plain', 'video', 'v3', 0, 30));
    expect(setSpeed(mixed, ['plain', snd.id], 2)).toEqual([]);
    expect(speedRefusal(mixed, ['plain', snd.id], { speed: 2 })).toBe(sentence);
    expect(setSpeed(mixed, ['plain'], 2)).toHaveLength(1);
  });

  it('is not said to need unlinking where nothing is linked: the sound is only selected as well', () => {
    const { q, pic, snd, ids } = nested();
    const ramp = [
      { m: 0.3, v: 1 },
      { m: 0.8, v: 3 },
    ];
    const asks = [
      { speed: 2 },
      { reverse: true },
      { ramps: { [pic.id]: ramp, [snd.id]: ramp } },
    ] satisfies Parameters<typeof speedRefusal>[2][];
    const leaveOut =
      "A compound clip's sound plays at normal speed only. Leave its sound clip out of the selection to change the speed of the others.";
    expect(LOOSE_SOUND_AT_NORMAL_SPEED).toBe(leaveOut);
    expect(ONLY_SOUND_AT_NORMAL_SPEED).toBe("A compound clip's sound plays at normal speed only.");
    const loose = applyEdits(q, unlinkClips(q, ids));
    // Unlinked by one half alone, or with its picture deleted, the sound keeps a link to nothing.
    const half = applyEdits(q, [{ op: 'updateClip', id: pic.id, patch: { linkId: null } }]);
    for (const p of [loose, half]) {
      for (const ask of asks) {
        expect(speedRefusal(p, ids, ask)).toBe(LOOSE_SOUND_AT_NORMAL_SPEED);
        expect(speedRefusal(p, [snd.id], ask)).toBe(ONLY_SOUND_AT_NORMAL_SPEED);
        // Doing as it says is enough.
        expect(speedRefusal(p, [pic.id], ask)).toBeNull();
      }
    }
    // Leaving it out is no way on when nothing else that is selected has a speed.
    const more = put(
      loose,
      clip('title', 'text', 'v3', 0, 30),
      { ...loose.clips[snd.id], id: 'again', start: 400 },
      clip('held', 'video', 'v3', 40, 30, { freeze: true }),
    );
    for (const id of ['title', 'again', 'held'])
      expect(speedRefusal(more, [snd.id, id], { speed: 2 })).toBe(ONLY_SOUND_AT_NORMAL_SPEED);
  });

  it('can always be set back to normal, forwards, and off a ramp', () => {
    const { q, pic, snd, ids } = nested();
    expect(speedRefusal(q, ids, { speed: 1 })).toBeNull();
    expect(speedRefusal(q, ids, { reverse: false })).toBeNull();
    expect(speedRefusal(q, ids, { speed: 1, reverse: false })).toBeNull();
    expect(speedRefusal(q, ids, { ramps: { [pic.id]: null, [snd.id]: null } })).toBeNull();
    // A sound that has another speed all the same (written by hand here) goes back to normal,
    // and is not told to keep its pitch: it has no other speed to keep it at.
    const off = applyEdits(q, [{ op: 'updateClip', id: snd.id, patch: { speed: 2 } }]);
    const edits = setSpeed(off, [snd.id], 1);
    expect(edits).toHaveLength(1);
    expect(edits[0]).toMatchObject({ op: 'updateClip', id: snd.id, patch: { speed: 1 } });
    expect((edits[0] as Extract<Edit, { op: 'updateClip' }>).patch).not.toHaveProperty('keepPitch');
  });

  it('is changed for the picture alone: faster, slower, backwards, on a ramp', () => {
    const { q, pic, snd } = nested();
    expect(speedRefusal(q, [pic.id], { speed: 2 })).toBeNull();
    const fast = applyEdits(q, setSpeed(q, [pic.id], 2));
    expect(fast.clips[pic.id]).toMatchObject({ speed: 2, duration: 27, keepPitch: null });
    expect(fast.clips[snd.id]).toBe(q.clips[snd.id]);
    // Every second frame of the sequence.
    expect(shown(fast, fast.clips[pic.id])).toEqual(run(0, 27).map((i) => 7 + 2 * i));

    const back = applyEdits(q, setSpeed(q, [pic.id], 1, true));
    expect(back.clips[pic.id]).toMatchObject({ reverse: true, duration: 53 });
    expect(shown(back, back.clips[pic.id])).toEqual(run(7, 60).reverse());

    // Unlinked, the picture takes a ramp, and the sound is not reached.
    const loose = applyEdits(q, unlinkClips(q, [pic.id, snd.id]));
    const ramp = [
      { m: 0.5, v: 1 },
      { m: 1, v: 2 },
    ];
    expect(speedRefusal(loose, [pic.id], { ramps: { [pic.id]: ramp } })).toBeNull();
    const ramped = applyEdits(loose, setRamp(loose, [pic.id], { ramps: { [pic.id]: ramp } }));
    expect(ramped.clips[pic.id].ramp).toEqual(ramp);
    expect(ramped.clips[snd.id]).toBe(loose.clips[snd.id]);
    const frames = shown(ramped, ramped.clips[pic.id]);
    expect(frames[0]).toBe(7);
    for (let i = 1; i < frames.length; i++) expect(frames[i]).toBeGreaterThanOrEqual(frames[i - 1]);
    expect(frames.at(-1)).toBeLessThan(60);
  });
});

describe('a freeze frame of a compound clip', () => {
  it('holds the frame of the sequence that was showing, as a picture of the compound clip that is silent and linked to nothing', () => {
    const { q, pic, snd, seq } = nested([30, 1], 100);
    // Frame 120 of the timeline shows frame 27 of the sequence.
    expect(innerFrameAt(pic, 20, q)).toBe(27);
    const r = freezeFrame(q, pic.id, 120, 45);
    const after = applyEdits(q, r.edits);
    wellFormed(after);
    expect(r.created).toHaveLength(1);
    const still = after.clips[r.created[0]];
    expect(still).toMatchObject({
      type: 'video',
      seqId: seq,
      assetId: null,
      trackId: pic.trackId,
      start: 120,
      duration: 45,
      freeze: true,
      speed: 1,
      reverse: false,
      ramp: null,
      linkId: null,
    });
    expect(new Set(shown(after, still))).toEqual(new Set([27]));
    // Around it the compound clip goes on, picture and sound, from the frame it stopped at.
    const pieces = (type: string) =>
      Object.values(after.clips)
        .filter((c) => c.seqId === seq && c.type === type && !c.freeze)
        .sort((a, b) => a.start - b.start);
    for (const type of ['video', 'audio']) {
      const [left, right] = pieces(type);
      expect([left.start, clipEnd(left), right.start, clipEnd(right)]).toEqual([100, 120, 165, 198]);
      expect(shown(after, left)).toEqual(run(7, 27));
      expect(shown(after, right)).toEqual(run(27, 60));
    }
    // No sound is made for the hold.
    expect(Object.values(after.clips).filter((c) => c.freeze)).toHaveLength(1);
    expect(after.sequences[seq]).toBe(q.sequences[seq]);
    expect(after.clips[snd.id].seqId).toBe(seq);
  });

  it('holds the frame that was showing when the picture plays at another speed or backwards', () => {
    const { q, pic } = nested([30, 1], 100);
    for (const set of [
      (p: Project) => setSpeed(p, [pic.id], 0.5),
      (p: Project) => setSpeed(p, [pic.id], 2),
      (p: Project) => setSpeed(p, [pic.id], 1, true),
    ]) {
      const loose = applyEdits(q, unlinkClips(q, [pic.id]));
      const changed = applyEdits(loose, set(loose));
      const c = changed.clips[pic.id];
      for (const f of [c.start, c.start + 11, clipEnd(c) - 1]) {
        const showing = innerFrameAt(c, f - c.start, changed);
        const r = freezeFrame(changed, pic.id, f, 10);
        const after = applyEdits(changed, r.edits);
        const still = after.clips[r.created[0]];
        expect(still).toMatchObject({ freeze: true, speed: 1, reverse: false });
        expect(new Set(shown(after, still)), `frame ${f}`).toEqual(new Set([showing]));
      }
    }
  });

  it('is not made of the sound of a compound clip, nor outside the clip', () => {
    const { q, pic, snd } = nested([30, 1], 100);
    expect(freezeFrame(q, snd.id, 120, 45)).toEqual({ edits: [], created: [] });
    expect(freezeFrame(q, pic.id, 99, 45)).toEqual({ edits: [], created: [] });
    expect(freezeFrame(q, pic.id, clipEnd(pic), 45)).toEqual({ edits: [], created: [] });
  });
});

/** Every compound clip of every sequence of `p` shows, on each of its frames, a frame its sequence covers. */
function onContents(p: Project, label: string): number {
  let checked = 0;
  for (const s of Object.values(everySequence(p))) {
    const view = viewOf(p, s.id);
    for (const c of Object.values(s.clips)) {
      if (c.seqId == null) continue;
      const span = sequenceSpan(p, c.seqId) as { start: number; end: number };
      const frames = shown(view, c);
      expect(Math.min(...frames), `${label}: ${c.id} begins`).toBeGreaterThanOrEqual(span.start);
      expect(Math.max(...frames), `${label}: ${c.id} ends`).toBeLessThan(span.end);
      // Frame after frame, apart from a last one that is held.
      for (let i = 1; i < frames.length; i++) {
        const step = frames[i] - frames[i - 1];
        expect(step === 1 || (step === 0 && i === frames.length - 1), `${label}: ${c.id} at ${i}`).toBe(true);
      }
      checked++;
    }
  }
  return checked;
}

describe('a change of frame rate', () => {
  /**
   * A project with compound clips in every state: where it was made, moved, trimmed at the head,
   * at the tail and at both, and one inside another sequence. `shift` moves the contents so that
   * they begin on different frames.
   */
  function world(rate: readonly [number, number], shift: number): Project {
    const p = put(
      stage({}, { fpsNum: rate[0], fpsDen: rate[1] }),
      clip('shot', 'video', 'v1', 7 + shift, 30, { linkId: 'take' }),
      clip('sound', 'audio', 'a1', 7 + shift, 30, { linkId: 'take' }),
      clip('title', 'text', 'v2', 20 + shift, 41, { text: DEFAULT_TEXT, fadeIn: 5 }),
    );
    const m = make(p, ['shot', 'title'], 'Scene');
    let q = m.q;
    const add = (frame: number, head: number, tail: number): void => {
      const r = done(addCompoundToTimeline(q, m.seq, { frame }));
      q = applyEdits(q, r.edits);
      if (head) q = applyEdits(q, trimClips(q, r.created, 'start', head));
      if (tail) q = applyEdits(q, trimClips(q, r.created, 'end', -tail));
    };
    let at = 100;
    for (const [head, tail] of [
      [0, 0],
      [2, 0],
      [0, 3],
      [3, 2],
      [1, 1],
      [7, 11],
      [0, 0],
      [4, 0],
    ]) {
      add(at, head, tail);
      at += 61 + (at % 3);
    }
    // And one inside another compound clip, trimmed, beside a clip of that sequence.
    const outer = make(put(q, clip('lone', 'video', 'v3', 900 + shift, 33)), ['lone'], 'Outer');
    const inside = viewOf(outer.q, outer.seq);
    const placed = done(addCompoundToTimeline(inside, m.seq, { frame: 941 + shift }));
    const trimmed = applyEdits(inside, placed.edits);
    return rootOf(applyEdits(trimmed, trimClips(trimmed, placed.created, 'start', 2)));
  }

  const to = (p: Project, rate: readonly [number, number]): Project =>
    applyEdits(p, changeFrameRate(p, rate[0], rate[1]));

  it('30 to 24 and back to 30: no compound clip shows a frame outside its contents, at either end', () => {
    let checked = 0;
    for (let shift = 0; shift < 10; shift++) {
      const p = world([30, 1], shift);
      checked += onContents(p, `shift ${shift} at 30`);
      const slow = to(p, [24, 1]);
      wellFormed(slow);
      onContents(slow, `shift ${shift} at 24`);
      const again = to(slow, [30, 1]);
      wellFormed(again);
      onContents(again, `shift ${shift} back at 30`);
    }
    // Ten compound clips with sound, and the one that holds the last of them, in each of ten projects.
    expect(checked).toBe(10 * 21);
  });

  it('25 to 29.97: no compound clip shows a frame outside its contents, at either end', () => {
    for (let shift = 0; shift < 10; shift++) {
      const p = world([25, 1], shift);
      onContents(to(p, [30000, 1001]), `shift ${shift} at 29.97`);
    }
  });

  it('through many rates: still none', () => {
    for (let shift = 0; shift < 10; shift++) {
      let p = world([30, 1], shift);
      for (const rate of [
        [24, 1],
        [25, 1],
        [30000, 1001],
        [60, 1],
        [24, 1],
        [30, 1],
        [24, 1],
        [30, 1],
      ] as const) {
        p = to(p, rate);
        onContents(p, `shift ${shift} at ${rateName(rate)}`);
      }
    }
  });

  it('re-times the clips inside every sequence as it does those of the main timeline', () => {
    const p = world([30, 1], 3);
    const k = fpsOf({ fpsNum: 24, fpsDen: 1 }) / fpsOf(p.settings);
    const edits = changeFrameRate(p, 24, 1);
    const patches = new Map(edits.flatMap((e) => (e.op === 'updateClip' ? [[e.id, e.patch] as const] : [])));
    let inner = 0;
    for (const s of Object.values(everySequence(p))) {
      for (const c of Object.values(s.clips)) {
        const patch = patches.get(c.id);
        expect(patch, c.id).toBeDefined();
        // Everything counted in frames, for every clip of every sequence. A compound clip can
        // also get the place it begins at in its sequence, and nothing else.
        const { sourceIn: _sourceIn, ...rest } = patch as Partial<Clip>;
        expect(rest).toEqual(clipAtRate(c, k));
        if (c.seqId == null) expect(patch).not.toHaveProperty('sourceIn');
        if (s.id !== MAIN) inner++;
      }
    }
    expect(inner).toBe(6);
    expect(patches.size).toBe(
      Object.values(everySequence(p)).reduce((n, s) => n + Object.keys(s.clips).length, 0),
    );
    const q = applyEdits(p, edits);
    const scene = Object.values(everySequence(q)).find((s) => s.name === 'Scene') as { id: ID };
    // 10 to 40 and 23 to 64 at 30 frames a second are 8 to 32 and 18 to 51 at 24.
    expect(sequenceSpan(q, scene.id)).toEqual({ start: 8, end: 51 });
  });

  it('is the same edit whichever sequence is being looked at, and re-times the markers of the main timeline', () => {
    const base = world([30, 1], 0);
    const marker: Marker = { id: 'm1', frame: 100, name: 'Beat', color: '#fff' } as Marker;
    const p = applyEdits(base, [{ op: 'setMarker', marker }]);
    const edits = changeFrameRate(p, 24, 1);
    expect(edits).toContainEqual({ op: 'setMarker', marker: { ...marker, frame: 80 } });
    for (const s of Object.values(everySequence(p))) {
      const from = changeFrameRate(viewOf(p, s.id), 24, 1);
      expect(from).toEqual(edits);
      expect(rootOf(applyEdits(viewOf(p, s.id), from)).sequences).toEqual(applyEdits(p, edits).sequences);
    }
  });

  it('leaves a compound clip that was showing more than its contents as far outside them as it was', () => {
    // Put there by hand: it begins five frames before its contents do.
    const { q, pic } = nested();
    const early = applyEdits(q, [
      { op: 'updateClip', id: pic.id, patch: { sourceIn: framesToSeconds(2, q.settings) } },
    ]);
    const after = to(early, [60, 1]);
    expect(secondsToFrame(after.clips[pic.id].sourceIn, after.settings)).toBe(4);
    expect(after.clips[pic.id].duration).toBe(106);
  });
});

describe('inside a compound clip', () => {
  /**
   * The inside of a compound clip of five clips on two picture tracks and one of sound. On the
   * main timeline lie the compound clip, two other clips and a marker.
   */
  function inner(): { p: Project; v: Project; seq: ID } {
    const base = put(
      stage(),
      clip('a', 'video', 'v1', 0, 50, { linkId: 'la' }),
      clip('as', 'audio', 'a1', 0, 50, { linkId: 'la' }),
      clip('b', 'video', 'v1', 50, 50),
      clip('c', 'video', 'v1', 120, 50),
      clip('t', 'text', 'v2', 10, 100, { text: DEFAULT_TEXT }),
      clip('outside', 'video', 'v3', 0, 400),
      clip('outsideS', 'audio', 'a2', 300, 100),
    );
    const m = make(base, ['a', 'b', 'c', 't'], 'Scene');
    const marker = { id: 'm1', frame: 150, name: 'Beat', color: '#fff' } as Marker;
    const p = applyEdits(m.q, [{ op: 'setMarker', marker }]);
    return { p, v: viewOf(p, m.seq), seq: m.seq };
  }

  /** Apply `edits` inside and see that nothing outside the sequence was touched, and that something inside was. */
  function insideOnly(p: Project, v: Project, seq: ID, edits: Edit[], label: string): Project {
    expect(edits.length, `${label}: does something`).toBeGreaterThan(0);
    // Every edit names a clip or a track of this sequence, or one that an edit before it added.
    const clips = new Set(Object.keys(v.clips));
    const tracks = new Set(Object.keys(v.tracks));
    for (const e of edits) {
      expect(['setMarker', 'removeMarker', 'settings', 'addSequence', 'removeSequence'], label).not.toContain(
        e.op,
      );
      if (e.op === 'updateClip' || e.op === 'removeClip')
        expect(clips.has(e.id), `${label}: ${e.id}`).toBe(true);
      if (e.op === 'updateTrack' || e.op === 'removeTrack')
        expect(tracks.has(e.id), `${label}: ${e.id}`).toBe(true);
      if (e.op === 'addTrack') {
        expect(e.track.seq, label).toBe(seq);
        tracks.add(e.track.id);
      }
      if (e.op === 'addClip') {
        expect(tracks.has(e.clip.trackId), `${label}: ${e.clip.id}`).toBe(true);
        clips.add(e.clip.id);
      }
    }
    const after = applyEdits(v, edits);
    wellFormed(after);
    expect(after.seq).toBe(seq);
    const root = rootOf(after);
    // The main timeline is the very object it was: its clips, its tracks, its markers.
    expect(root.sequences[MAIN], label).toBe(p.sequences[MAIN]);
    expect(root.clips, label).toBe(p.clips);
    expect(root.tracks, label).toBe(p.tracks);
    expect(root.markers, label).toBe(p.markers);
    expect(after.sequences[seq], label).not.toBe(p.sequences[seq]);
    // Every clip that was added is on a track of this sequence.
    for (const e of edits) if (e.op === 'addClip') expect(after.clips[e.clip.id], label).toBeDefined();
    return after;
  }

  it('every operation changes that sequence and nothing else', () => {
    const { p, v, seq } = inner();
    const [vt1, vt2] = [v.clips.a.trackId, v.clips.t.trackId];
    const at1 = v.clips.as.trackId;
    const check = (label: string, edits: Edit[]): Project => insideOnly(p, v, seq, edits, label);

    check('split', splitClips(v, ['a', 'as'], 25).edits);
    check('trim', trimClips(v, ['c'], 'start', 10));
    check('trim tail', trimClips(v, ['a', 'as'], 'end', -10));
    check('roll', rollEdit(v, 'a', 'b', 5));
    check('slip', slipClips(v, ['b'], 12));
    check('delete', deleteClips(v, ['b']));
    check('delete with ripple', deleteClips(v, ['b'], true));
    check('ripple delete', rippleDelete(v, ['a', 'as']).edits);
    check('close gap', closeGap(v, vt1, 110));
    check('ripple close gap', rippleCloseGap(v, vt1, 110).edits);
    check('ripple trim', rippleTrim(v, ['a', 'as'], 'end', -20).edits);
    check('delete range', deleteRange(v, [vt1, vt2, at1], 30, 70, false));
    check('delete range with ripple', deleteRange(v, [vt1, vt2, at1], 30, 70, true));
    check('open gap', openGap(v, [vt1, vt2, at1], 60, 30, [vt1]));
    check('insert', insertClips(v, [clip('new', 'video', vt1, 40, 30)]).edits);
    check('move', placeClips(v, [{ id: 'c', start: 20, trackId: vt2 }]));
    check('paste', pasteClips(v, [v.clips.a, v.clips.as], 500).edits);
    check('paste from the main timeline', pasteClips(v, [p.clips.outside, p.clips.outsideS], 30).edits);
    check('add media', addAssetToTimeline(v, MEDIA, { frame: 0, sourceOut: 2 }).edits);
    check(
      'add media on a track',
      addAssetToTimeline(v, MEDIA, { frame: 0, sourceOut: 2, videoTrackId: vt1 }).edits,
    );
    check('add a title', addGenerator(v, 'text', { frame: 0 }).edits);
    check('speed', setSpeed(v, ['c'], 2));
    check(
      'ramp',
      setRamp(v, ['c'], {
        ramps: {
          c: [
            { m: 1, v: 1 },
            { m: 2, v: 3 },
          ],
        },
      }),
    );
    check('freeze', freezeFrame(v, 'c', 130, 20).edits);
    check('add track', addTrack(v, 'video').edits);
    check('add sound track', addTrack(v, 'audio').edits);
    check('remove track', removeTrack(v, vt2));
    check('move track', moveTrack(v, vt1, 1));
    check('link', linkClips(v, ['b', 'c']));
    check('unlink', unlinkClips(v, ['a']));
    check('transition', setTransition(v, 'b', 'in', makeTransition('dissolve', 10)));
  });

  it('a new track made in there belongs to that sequence', () => {
    const { p, v, seq } = inner();
    const full = put(
      v,
      clip('x1', 'video', v.clips.a.trackId, 300, 500),
      clip('x2', 'text', v.clips.t.trackId, 300, 500),
    );
    const r = addAssetToTimeline(full, MEDIA, { frame: 350, sourceOut: 2, only: 'video' });
    const made = r.edits.flatMap((e) => (e.op === 'addTrack' ? [e.track] : []));
    expect(made).toHaveLength(1);
    expect(made[0].seq).toBe(seq);
    const after = applyEdits(full, r.edits);
    expect(rootOf(after).tracks).toBe(p.tracks);
    expect(after.tracks[made[0].id]).toBe(made[0]);
    expect(addTrack(v, 'video').edits).toMatchObject([{ op: 'addTrack', track: { seq, kind: 'video' } }]);
  });

  it('a ripple delete in there moves no clip of the main timeline and no marker', () => {
    const { p, v, seq } = inner();
    const r = rippleDelete(v, ['a', 'as']);
    expect(r.refused).toBeNull();
    const after = insideOnly(p, v, seq, r.edits, 'ripple delete');
    // Inside, what came after moved up by the fifty frames that went.
    expect(after.clips.b.start).toBe(0);
    expect(after.clips.c.start).toBe(70);
    expect(after.clips.a).toBeUndefined();
    // Outside: the clips are where they were, the compound clip too, and so is the marker.
    const root = rootOf(after);
    expect(root.clips.outside.start).toBe(0);
    expect(root.clips.outsideS.start).toBe(300);
    expect(Object.values(root.markers).map((m) => m.frame)).toEqual([150]);
    expect(r.edits.every((e) => e.op === 'updateClip' || e.op === 'removeClip')).toBe(true);
  });

  it('an operation on the compound clip outside leaves what is inside as it is', () => {
    const { p, seq } = inner();
    const halves = Object.values(p.clips).filter((c) => c.seqId === seq);
    const ids = halves.map((c) => c.id);
    const pic = halves.find((c) => c.type === 'video') as Clip;
    const all: [string, Edit[]][] = [
      ['split', splitClips(p, ids, 60).edits],
      ['trim', trimClips(p, ids, 'start', 15)],
      ['slip', slipClips(applyEdits(p, trimClips(p, ids, 'start', 15)), ids, -5)],
      [
        'move',
        placeClips(
          p,
          ids.map((id) => ({ id, start: 600, trackId: p.clips[id].trackId })),
        ),
      ],
      ['delete', deleteClips(p, ids)],
      ['ripple delete', rippleDelete(p, ids).edits],
      ['paste', pasteClips(p, halves, 700).edits],
      ['speed', setSpeed(p, [pic.id], 2)],
      ['freeze', freezeFrame(p, pic.id, 40, 20).edits],
      ['transition', setTransition(p, pic.id, 'in', makeTransition('dissolve', 10))],
      ['open gap', openGap(p, Object.keys(p.tracks), 30, 40, [pic.trackId])],
    ];
    for (const [label, edits] of all) {
      expect(edits.length, label).toBeGreaterThan(0);
      const base = label === 'slip' ? applyEdits(p, trimClips(p, ids, 'start', 15)) : p;
      const after = applyEdits(base, edits);
      wellFormed(after);
      expect(after.sequences[seq], label).toBe(p.sequences[seq]);
    }
  });
});

describe('the colour of a compound clip', () => {
  it('is its own for the picture and the sound, unless the clip has a label colour', () => {
    const { pic, snd } = nested();
    expect(COMPOUND_COLOR).toBe('#84cc16');
    expect(clipColor(pic)).toBe(COMPOUND_COLOR);
    expect(clipColor(snd)).toBe(COMPOUND_COLOR);
    expect(clipColor({ ...pic, label: '#123456' })).toBe('#123456');
    expect(clipColor({ ...snd, label: '#abcdef' })).toBe('#abcdef');
    // Every other clip keeps the colour of its kind.
    expect(clipColor(clip('v', 'video', 'v1', 0, 10))).toBe(CLIP_TYPE_COLORS.video);
    expect(clipColor(clip('a', 'audio', 'a1', 0, 10))).toBe(CLIP_TYPE_COLORS.audio);
    expect(clipColor(makeClip('text', 'v1', { seqId: undefined }))).toBe(CLIP_TYPE_COLORS.text);
  });
});

describe('exports that cannot show a compound clip', () => {
  it('an EDL leaves them out and says how many', () => {
    const { q, seq, ids } = nested();
    const plain = put(q, clip('plain', 'video', 'v3', 0, 30, { name: 'Plain' }));
    // One compound clip: its picture and its sound count once.
    expect(edlLeftOut(plain)).toBe(1);
    expect(edlNotice(plain)).toBe('1 compound clip is left out of the EDL.');
    const edl = toEdl(plain);
    expect(edl).toContain('take.mp4');
    expect(edl.split('\n').filter((line) => /^\d{3}\s/.test(line))).toHaveLength(1);
    expect(
      toEdl(q)
        .split('\n')
        .filter((line) => /^\d{3}\s/.test(line)),
    ).toHaveLength(0);

    const more = applyEdits(plain, done(addCompoundToTimeline(plain, seq, { frame: 300 })).edits);
    const cut = applyEdits(more, splitClips(more, ids, 30).edits);
    expect(edlLeftOut(cut)).toBe(3);
    expect(edlNotice(cut)).toBe('3 compound clips are left out of the EDL.');
    // Unlinked, picture and sound are two clips; a disabled one is not exported anyway.
    const loose = applyEdits(plain, unlinkClips(plain, ids));
    expect(edlLeftOut(loose)).toBe(2);
    const off = applyEdits(loose, [{ op: 'updateClip', id: ids[0], patch: { enabled: false } }]);
    expect(edlLeftOut(off)).toBe(1);
    // Nor is a picture on a hidden track; the sound that was linked to it is still heard.
    const track = loose.clips[ids[0]].trackId;
    const hidden = applyEdits(loose, [{ op: 'updateTrack', id: track, patch: { hidden: true } }]);
    expect(edlLeftOut(hidden)).toBe(1);
    expect(edlNotice(put(stage(), clip('plain', 'video', 'v1', 0, 30)))).toBeNull();
  });

  it('subtitles come from the main timeline, and the titles inside compound clips are counted', () => {
    const { q, seq } = nested();
    expect(titlesInCompounds(q)).toBe(1);
    expect(srtNotice(q)).toBe('1 title inside a compound clip is left out of the subtitles.');
    const inside = viewOf(q, seq);
    const two = rootOf(
      put(inside, clip('more', 'text', inside.clips.title.trackId, 70, 20, { text: DEFAULT_TEXT })),
    );
    expect(srtNotice(two)).toBe('2 titles inside compound clips are left out of the subtitles.');
    // The count is of the whole project, whichever sequence is being looked at.
    expect(titlesInCompounds(viewOf(two, seq))).toBe(2);
    // Titles on the main timeline are written and not counted; neither are disabled ones, nor
    // those of a sequence nothing shows.
    const main = put(two, clip('caption', 'text', 'v3', 0, 30, { text: DEFAULT_TEXT }));
    expect(titlesInCompounds(main)).toBe(2);
    const off = rootOf(
      applyEdits(viewOf(two, seq), [{ op: 'updateClip', id: 'more', patch: { enabled: false } }]),
    );
    expect(titlesInCompounds(off)).toBe(1);
    const unused = applyEdits(
      two,
      Object.values(two.clips)
        .filter((c) => c.seqId === seq)
        .map((c): Edit => ({ op: 'removeClip', id: c.id })),
    );
    expect(titlesInCompounds(unused)).toBe(0);
    expect(srtNotice(unused)).toBeNull();
  });
});
