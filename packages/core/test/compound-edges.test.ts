import { describe, expect, it } from 'vitest';
import {
  SOUND_AT_NORMAL_SPEED,
  addCompoundToTimeline,
  applyEdits,
  changeFrameRate,
  clipAtFps,
  clipEnd,
  framesToSeconds,
  innerFrameAt,
  linkClips,
  resolveFrame,
  secondsToFrame,
  sequenceSpan,
  setRamp,
  setSpeed,
  slipClips,
  speedRefusal,
  splitClips,
  takeApart,
  trimClips,
  unlinkClips,
} from '../src';
import type { Clip, Edit, ID, Project } from '../src';
import { RATES, apart, clip, done, make, put, stage } from './compound-helpers';

const ramp = [
  { m: 0.5, v: 1 },
  { m: 1.5, v: 2 },
];

/** A shot with its sound, frames 10 to 70, made into a compound clip with a picture and a sound. */
function shotAndSound(): { q: Project; pic: Clip; snd: Clip } {
  const p = put(
    stage(),
    clip('shot', 'video', 'v1', 10, 60, { linkId: 'take' }),
    clip('sound', 'audio', 'a1', 10, 60, { linkId: 'take' }),
  );
  const m = make(p, ['shot']);
  return { q: m.q, pic: m.pic as Clip, snd: m.snd as Clip };
}

const update = (p: Project, id: ID, patch: Partial<Clip>): Project =>
  applyEdits(p, [{ op: 'updateClip', id, patch }]);

describe('a ramp on the picture of a compound clip', () => {
  it('is refused while the sound is in step with it, even when the sound is asked to stay as it is', () => {
    const { q, pic, snd } = shotAndSound();
    const ramps = { [pic.id]: ramp, [snd.id]: null };
    // An ordinary picture and its sound show why: the sound in step goes on the ramp of the
    // picture whatever is asked for the sound itself.
    const plain = put(
      stage(),
      clip('shot', 'video', 'v1', 10, 60, { linkId: 'take' }),
      clip('sound', 'audio', 'a1', 10, 60, { linkId: 'take' }),
    );
    const both = applyEdits(plain, setRamp(plain, ['shot', 'sound'], { ramps: { shot: ramp, sound: null } }));
    expect(both.clips.sound.ramp).not.toBeNull();

    expect(speedRefusal(q, [pic.id, snd.id], { ramps })).toBe(SOUND_AT_NORMAL_SPEED);
    expect(setRamp(q, [pic.id, snd.id], { ramps })).toEqual([]);
    expect(setRamp(q, [snd.id, pic.id], { ramps })).toEqual([]);
  });

  it('is made when the sound lies elsewhere and is asked to stay as it is', () => {
    const { q, pic, snd } = shotAndSound();
    // Still linked, but sharing no frame with the picture: nothing keeps the two in step.
    const far = update(q, snd.id, { start: 500 });
    // Asked for the picture alone, the ramp is the sound's as well.
    expect(speedRefusal(far, [pic.id], { ramps: { [pic.id]: ramp } })).toBe(SOUND_AT_NORMAL_SPEED);
    const ramps = { [pic.id]: ramp, [snd.id]: null };
    expect(speedRefusal(far, [pic.id, snd.id], { ramps })).toBeNull();
    const after = applyEdits(far, setRamp(far, [pic.id, snd.id], { ramps }));
    expect(after.clips[pic.id].ramp).not.toBeNull();
    expect(after.clips[snd.id]).toMatchObject({ ramp: null, speed: 1, reverse: false });
  });

  it('keeps its picture from being set to one speed once the sound is linked to it again', () => {
    const { q, pic, snd } = shotAndSound();
    const loose = applyEdits(q, unlinkClips(q, [pic.id, snd.id]));
    const ramped = applyEdits(loose, setRamp(loose, [pic.id], { ramps: { [pic.id]: ramp } }));
    expect(ramped.clips[pic.id].ramp).not.toBeNull();
    // A clip that comes off a ramp takes every clip linked to it to the new speed.
    const linked = applyEdits(ramped, linkClips(ramped, [pic.id, snd.id]));
    expect(speedRefusal(linked, [pic.id], { speed: 2 })).toBe(SOUND_AT_NORMAL_SPEED);
    expect(setSpeed(linked, [pic.id], 2)).toEqual([]);
    // Back to normal speed is always made.
    expect(speedRefusal(linked, [pic.id], { speed: 1 })).toBeNull();
  });
});

describe('taking apart a compound clip that showed or sounded nothing', () => {
  it('on a hidden track: every clip that comes out is on a hidden track', () => {
    const p = put(
      stage(),
      clip('shot', 'video', 'v1', 10, 60),
      clip('title', 'text', 'v2', 20, 30),
      clip('badge', 'shape', 'v3', 30, 10),
    );
    const m = make(p, ['shot', 'title', 'badge']);
    const pic = m.pic as Clip;
    expect(pic.trackId).toBe('v1');
    const dark = applyEdits(m.q, [{ op: 'updateTrack', id: 'v1', patch: { hidden: true } }]);
    for (let f = 0; f < 80; f++) expect(resolveFrame(dark, f).layers).toEqual([]);

    const r = apart(dark, pic.id);
    expect(r.created).toHaveLength(3);
    for (const id of r.created) expect(r.q.tracks[r.q.clips[id].trackId].hidden, id).toBe(true);
    for (let f = 0; f < 80; f++) expect(resolveFrame(r.q, f).layers).toEqual([]);
    // The tracks that were showing are left as they were, with nothing new on them.
    expect(r.q.tracks.v2).toBe(dark.tracks.v2);
    expect(r.q.tracks.v3).toBe(dark.tracks.v3);
    expect(Object.values(r.q.clips).filter((c) => c.trackId === 'v2' || c.trackId === 'v3')).toEqual([]);
    // Shown, the same compound clip puts its upper clips on the tracks above.
    const lit = apart(m.q, pic.id);
    for (const id of lit.created) expect(lit.q.tracks[lit.q.clips[id].trackId].hidden, id).toBe(false);
  });

  it('with its sound on a muted track: every track that is made for the sound is muted', () => {
    const p = put(
      stage({ a2: { volume: -6 } }),
      clip('voice', 'audio', 'a1', 10, 60),
      clip('music', 'audio', 'a2', 10, 60),
    );
    const m = make(p, ['voice', 'music']);
    const snd = m.snd as Clip;
    // Two tracks of sound went in, so the compound clip's sound is on a track of its own.
    expect(['a1', 'a2']).not.toContain(snd.trackId);

    const loud = apart(m.q, snd.id);
    const quiet = apart(
      applyEdits(m.q, [{ op: 'updateTrack', id: snd.trackId, patch: { muted: true } }]),
      snd.id,
    );
    for (const [r, muted] of [
      [loud, false],
      [quiet, true],
    ] as const) {
      const made = r.edits.filter((e): e is Extract<Edit, { op: 'addTrack' }> => e.op === 'addTrack');
      expect(made).toHaveLength(1);
      expect(made[0].track).toMatchObject({ kind: 'audio', volume: -6, muted });
      // The track without settings of its own comes out on the track of the compound clip's sound.
      const on = r.created.map((id) => r.q.clips[id].trackId).sort();
      expect(on).toEqual([snd.trackId, made[0].track.id].sort());
      for (const id of on) expect(r.q.tracks[id].muted, id).toBe(muted);
    }
  });
});

describe('taking apart a compound clip that is switched off', () => {
  it('puts out its clips switched off, each half for itself', () => {
    const p = put(
      stage(),
      clip('shot', 'video', 'v1', 10, 60, { linkId: 'take' }),
      clip('sound', 'audio', 'a1', 10, 60, { linkId: 'take' }),
      clip('title', 'text', 'v2', 20, 30, { enabled: false }),
    );
    const m = make(p, ['shot', 'title']);
    const pic = m.pic as Clip;
    const snd = m.snd as Clip;
    const flags = (q: Project, ids: ID[]): Record<string, boolean> =>
      Object.fromEntries(ids.map((id) => [q.clips[id].type, q.clips[id].enabled]));

    // Switched on, each clip comes out as it is inside.
    const on = apart(m.q, pic.id);
    expect(flags(on.q, on.created)).toEqual({ video: true, text: false, audio: true });

    const dark = update(m.q, pic.id, { enabled: false });
    for (let f = 0; f < 80; f++) expect(resolveFrame(dark, f).layers).toEqual([]);
    const off = apart(dark, pic.id);
    expect(flags(off.q, off.created)).toEqual({ video: false, text: false, audio: true });
    for (let f = 0; f < 80; f++) expect(resolveFrame(off.q, f).layers).toEqual([]);

    const silent = apart(update(m.q, snd.id, { enabled: false }), snd.id);
    expect(flags(silent.q, silent.created)).toEqual({ video: true, text: false, audio: false });
  });
});

describe('taking apart a compound clip that is linked to another one', () => {
  it('takes apart the clips that show its sequence and leaves the other as it is', () => {
    const p = put(
      stage(),
      clip('shot', 'video', 'v1', 10, 60, { linkId: 'take' }),
      clip('sound', 'audio', 'a1', 10, 60, { linkId: 'take' }),
      clip('title', 'text', 'v2', 100, 40),
    );
    const first = make(p, ['shot']);
    const second = make(first.q, ['title']);
    const other = second.pic as Clip;
    const ids = [(first.pic as Clip).id, (first.snd as Clip).id];
    const linked = applyEdits(second.q, linkClips(second.q, [...ids, other.id]));

    for (const id of ids) {
      const r = apart(linked, id);
      expect(r.q.clips[other.id]).toBe(linked.clips[other.id]);
      expect(r.q.clips.title).toBeUndefined();
      expect(r.created).toHaveLength(2);
      for (const gone of ids) expect(r.q.clips[gone]).toBeUndefined();
    }
    // And the other way round.
    const r = apart(linked, other.id);
    for (const id of ids) expect(r.q.clips[id]).toBe(linked.clips[id]);
    expect(r.created).toHaveLength(1);
  });
});

describe('placing a compound clip on a track that is asked for', () => {
  it('goes elsewhere when that track is locked', () => {
    const p = put(stage(), clip('shot', 'video', 'v1', 10, 60));
    const m = make(p, ['shot']);
    const locked = applyEdits(m.q, [{ op: 'updateTrack', id: 'v2', patch: { locked: true } }]);
    const open = done(addCompoundToTimeline(m.q, m.seq, { frame: 200, videoTrackId: 'v2' }));
    expect(applyEdits(m.q, open.edits).clips[open.created[0]].trackId).toBe('v2');
    const r = done(addCompoundToTimeline(locked, m.seq, { frame: 200, videoTrackId: 'v2' }));
    expect(applyEdits(locked, r.edits).clips[r.created[0]].trackId).toBe('v1');
  });
});

describe('a compound clip at another speed, through changes of frame rate', () => {
  it('still begins on the frame its contents begin on', () => {
    // A clip that begins on frame 2 at 30 frames a second begins on frame 2 at 24, and on frame 3
    // back at 30. The second it began at reads as frame 2 all along.
    let p = put(stage(), clip('shot', 'video', 'v1', 2, 60));
    const m = make(p, ['shot']);
    const pic = m.pic as Clip;
    p = applyEdits(m.q, setSpeed(m.q, [pic.id], 2));
    expect(p.clips[pic.id].speed).toBe(2);
    for (const [n, d] of [
      [24, 1],
      [30, 1],
    ]) {
      p = applyEdits(p, changeFrameRate(p, n, d));
      const span = sequenceSpan(p, m.seq);
      expect(innerFrameAt(p.clips[pic.id], 0, p), `at ${n}`).toBe(span?.start);
    }
    expect(sequenceSpan(p, m.seq)?.start).toBe(3);
    expect(secondsToFrame(p.clips[pic.id].sourceIn, p.settings)).toBe(3);
  });

  it('is rounded as a clip that begins on the same frame is, one clip at a time', () => {
    const at30 = { fpsNum: 30, fpsDen: 1 };
    const at24 = { fpsNum: 24, fpsDen: 1 };
    // Frame 2 at 24 frames a second, written as the second that frame 2 at 30 began at.
    const c = clip('c', 'video', 'v1', 0, 10, { assetId: null, seqId: 's', sourceIn: 2 / 30 });
    expect(secondsToFrame(c.sourceIn, at24)).toBe(2);
    expect(clipAtFps(c, at24, at30).sourceIn).toBeCloseTo(framesToSeconds(3, at30), 9);
    // Media is not counted in frames: an ordinary clip keeps its second.
    expect(clipAtFps({ ...c, seqId: null, assetId: 'asset1' }, at24, at30)).not.toHaveProperty('sourceIn');
  });
});

describe('slipping the picture of a compound clip at half speed', () => {
  it('lands it on a whole frame of its sequence', () => {
    const p = put(stage(), clip('shot', 'video', 'v1', 0, 200));
    const m = make(p, ['shot']);
    const pic = m.pic as Clip;
    // The middle of the sequence, at half speed: 40 frames show 20.
    let q = update(m.q, pic.id, {
      start: 300,
      duration: 40,
      sourceIn: framesToSeconds(80, m.q.settings),
      speed: 0.5,
    });
    for (const delta of [3, 5, -7, 1, 11]) {
      const edits = slipClips(q, [pic.id], delta);
      q = applyEdits(q, edits);
      const c = q.clips[pic.id];
      const frame = secondsToFrame(c.sourceIn, q.settings);
      expect(c.sourceIn, `after ${delta}`).toBe(framesToSeconds(frame, q.settings));
    }
    // Three frames of the timeline are a frame and a half of the sequence at this speed.
    expect(secondsToFrame(q.clips[pic.id].sourceIn, q.settings)).not.toBe(80);
  });
});

describe('cutting and trimming a compound clip after the frame rate has changed', () => {
  /** The frames of its sequence a compound clip shows, one for each of its own. */
  const shown = (p: Project, c: Clip): number[] =>
    Array.from({ length: c.duration }, (_, f) => innerFrameAt(c, f, p));

  for (const [from, to] of [
    [RATES[0], RATES[3]],
    [RATES[0], RATES[4]],
    [RATES[4], RATES[1]],
    [RATES[0], RATES[1]],
    [RATES[3], RATES[2]],
    [RATES[2], RATES[1]],
  ]) {
    const name = `${(from[0] / from[1]).toFixed(2)} to ${(to[0] / to[1]).toFixed(2)}`;
    it(`${name}: the pieces of a cut show the frames the whole showed, wherever it is cut`, () => {
      const start = put(
        stage({}, { fpsNum: from[0], fpsDen: from[1] }),
        clip('shot', 'video', 'v1', 7, 53, { linkId: 'take' }),
        clip('sound', 'audio', 'a1', 7, 53, { linkId: 'take' }),
        clip('title', 'text', 'v2', 21, 30),
      );
      const m = make(start, ['shot', 'title']);
      // Narrowed and moved before the change, so that it begins inside its contents.
      let p = applyEdits(m.q, trimClips(m.q, m.created, 'start', 5));
      p = applyEdits(p, trimClips(p, m.created, 'end', -4));
      p = applyEdits(p, changeFrameRate(p, to[0], to[1]));
      const pic = p.clips[(m.pic as Clip).id];
      const snd = p.clips[(m.snd as Clip).id];
      const whole = shown(p, pic);
      expect(shown(p, snd)).toEqual(whole);
      // One frame after another, as far as the clip goes.
      expect(whole).toEqual(whole.map((_, i) => whole[0] + i));

      for (let f = pic.start + 1; f < clipEnd(pic); f++) {
        const r = splitClips(p, [pic.id, snd.id], f);
        const q = applyEdits(p, r.edits);
        for (const half of [pic, snd]) {
          const pieces = Object.values(q.clips)
            .filter((c) => c.trackId === half.trackId)
            .sort((a, b) => a.start - b.start);
          expect(
            pieces.map((c) => [c.start, clipEnd(c)]),
            `cut at ${f}`,
          ).toEqual([
            [pic.start, f],
            [f, clipEnd(pic)],
          ]);
          expect(
            pieces.flatMap((c) => shown(q, c)),
            `cut at ${f}`,
          ).toEqual(whole);
        }
      }
      // Trimmed at the head by any number of frames, it shows what is left of them.
      for (let d = 1; d < pic.duration; d++) {
        const q = applyEdits(p, trimClips(p, [pic.id, snd.id], 'start', d));
        expect(shown(q, q.clips[pic.id]), `head in by ${d}`).toEqual(whole.slice(d));
        expect(shown(q, q.clips[snd.id]), `head in by ${d}`).toEqual(whole.slice(d));
      }
      // And taken apart, the clips that come out begin where it showed them.
      const r = done(takeApart(p, pic.id));
      const q = applyEdits(p, r.edits);
      const inner = p.sequences[m.seq].clips;
      for (const id of r.created) {
        const copy = q.clips[id];
        const was = Object.values(inner).find((c) => c.type === copy.type && c.name === copy.name) as Clip;
        const first = Math.max(was.start, whole[0]);
        expect(copy.start, id).toBe(pic.start + first - whole[0]);
        expect(clipEnd(copy), id).toBe(
          pic.start + Math.min(clipEnd(was), whole[0] + pic.duration) - whole[0],
        );
      }
    });
  }
});
