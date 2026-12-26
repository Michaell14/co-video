/**
 * Crossfades between a sound that goes into a compound clip or comes out of one and a sound beside
 * it: which clip has the crossfade afterwards, what is heard, and what the person is told. And the
 * settings a track of sound has, on the way in and out.
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DUCK,
  DEFAULT_EQ,
  NOTE_EDGES,
  NOTE_EDGE_CROSSFADE,
  NOTE_EDGE_CUT,
  applyEdits,
  clipsOnTrack,
  crossfadeInto,
  splitClips,
  trackVolumeAt,
  tracksOf,
  viewOf,
} from '../src';
import type { Clip, ID, Project, Track, TrackKey, Transition } from '../src';
import { apart, clip, make, put, stage } from './compound-helpers';
import { differsAt, heardAt } from './mix-oracle';

const fade = (duration: number): Transition => ({ type: 'crossfade', duration, params: {} });
const patch = (p: Project, id: ID, change: Partial<Clip>): Project =>
  applyEdits(p, [{ op: 'updateClip', id, patch: change }]);
const setTrack = (p: Project, id: ID, change: Partial<Track>): Project =>
  applyEdits(p, [{ op: 'updateTrack', id, patch: change }]);

/** Three sounds on `a1`, over 0 to 60, 60 to 120 and 120 to 180, with a crossfade of 18 on each cut. */
const row = (tracks: Record<ID, Partial<Track>> = {}): Project =>
  put(
    stage(tracks),
    clip('a', 'audio', 'a1', 0, 60, { sourceIn: 20, fadeOut: 3 }),
    clip('b', 'audio', 'a1', 60, 60, { sourceIn: 100, transIn: fade(18), fadeIn: 3, fadeOut: 3 }),
    clip('c', 'audio', 'a1', 120, 60, { sourceIn: 200, transIn: fade(18), fadeIn: 3 }),
  );

/** One sound over 0 to 180 on `a1`, cut at 60 and 120, with a crossfade on each cut. */
function take(): { p: Project; ids: [ID, ID, ID] } {
  const whole = put(stage(), clip('a', 'audio', 'a1', 0, 180, { sourceIn: 20 }));
  const one = splitClips(whole, ['a'], 60);
  const p = applyEdits(whole, one.edits);
  const two = splitClips(p, one.created, 120);
  const q = applyEdits(p, two.edits);
  const ids: [ID, ID, ID] = ['a', one.created[0], two.created[0]];
  const faded = ids.slice(1).reduce((r, id) => patch(r, id, { transIn: fade(18), fadeIn: 3 }), q);
  return { p: patch(faded, 'a', { fadeOut: 3 }), ids };
}

describe('a compound clip made of a sound that crossfades with one beside it', () => {
  it('crossfades in its place on the track the sound was on', () => {
    const p = row();
    const { q, snd, notes, seq } = make(p, ['b']);
    expect(snd).toMatchObject({ trackId: 'a1', transIn: fade(18) });
    const inside = viewOf(q, seq);
    // What was under the crossfades is not heard twice.
    expect(inside.clips.b).toMatchObject({ transIn: null, fadeIn: 0, fadeOut: 0 });
    expect(q.clips.c.transIn).toEqual(fade(18));
    // It has no sound before its first frame or after its last one, and the notice says so once.
    expect(crossfadeInto(q, snd!)!.fade).toMatchObject({
      before: 0,
      after: 9,
      wanted: { before: 9, after: 9 },
    });
    expect(crossfadeInto(q, q.clips.c)!.fade).toMatchObject({ before: 9, after: 0 });
    expect(notes).toEqual([NOTE_EDGE_CROSSFADE]);
    // The power is the same all the way, and away from the cuts nothing has changed.
    for (let frame = 1; frame < 180; frame++) {
      const power = heardAt(q, frame).reduce((sum, h) => sum + h.gain ** 2, 0);
      expect(power, `${frame}`).toBeCloseTo(1, 4);
      if (Math.min(Math.abs(frame - 60), Math.abs(frame - 120)) > 9)
        expect(heardAt(q, frame)).toEqual(heardAt(p, frame));
    }
  });

  it('is cut hard where its sound comes to lie on another track, and says so', () => {
    // `a1` shapes the sound, so the sound of the compound clip goes onto `a2`.
    const p = put(row({ a1: { volume: -3 } }), clip('d', 'audio', 'a2', 70, 20, { sourceIn: 400 }));
    const { q, snd, notes } = make(p, ['b', 'd']);
    expect(snd).toMatchObject({ trackId: 'a2', transIn: null });
    expect(notes).toEqual([NOTE_EDGE_CUT]);
    // The one that stays has its crossfade still, and it is not heard until something touches it.
    expect(q.clips.c.transIn).toEqual(fade(18));
    expect(crossfadeInto(q, q.clips.c)).toBeNull();
  });

  it('goes on as it was in the middle of one take, with nothing to say', () => {
    const { p, ids } = take();
    const plain = put(stage(), clip('a', 'audio', 'a1', 0, 180, { sourceIn: 20 }));
    expect(differsAt(p, plain)).toBeNull();
    for (const chosen of [[ids[1]], [ids[0]], [ids[2]], [ids[0], ids[1]]]) {
      const { q, notes } = make(p, chosen);
      expect(notes).toEqual([]);
      expect(differsAt(q, plain), chosen.join()).toBeNull();
    }
    // On another track too.
    const beside = put(p, clip('d', 'audio', 'a2', 70, 20, { sourceIn: 400 }));
    const { q, notes } = make(beside, [ids[1], 'd']);
    expect(notes).toEqual([]);
    expect(differsAt(q, put(plain, clip('d', 'audio', 'a2', 70, 20, { sourceIn: 400 })))).toBeNull();
    // Where the pieces were not equally loud, the level jumps now instead of gliding.
    expect(make(patch(p, ids[1], { volume: -6 }), [ids[1]]).notes).toEqual([NOTE_EDGE_CUT]);
  });

  it('does not wake a crossfade that nobody heard, of a clip that follows it', () => {
    // `x` begins where the picture of the compound clip ends, and touches nothing before it.
    const p = put(
      stage(),
      clip('v', 'video', 'v1', 0, 120),
      clip('a', 'audio', 'a1', 0, 60, { sourceIn: 20 }),
      clip('x', 'audio', 'a1', 120, 60, { sourceIn: 200, transIn: fade(18) }),
    );
    const { q, snd, notes } = make(p, ['v', 'a']);
    expect(snd!.trackId).not.toBe('a1');
    expect(notes).toEqual([]);
    expect(differsAt(p, q)).toBeNull();
    // Without the crossfade there is no reason to leave the track.
    expect(make(patch(p, 'x', { transIn: null }), ['v', 'a']).snd!.trackId).toBe('a1');
  });

  it('keeps the crossfades between the sounds that go inside together', () => {
    const p = row();
    const { q, notes } = make(p, ['a', 'b', 'c']);
    expect(notes).toEqual([]);
    expect(differsAt(p, q)).toBeNull();
    const back = apart(q, Object.values(q.clips)[0].id);
    expect(back.notes).toEqual([]);
    expect(differsAt(p, back.q)).toBeNull();
  });
});

describe('a compound clip taken apart that has a crossfade at its edge', () => {
  it('leaves the clip after it crossfading, and names its own crossfade as lost', () => {
    const { q, snd } = make(row(), ['b']);
    const r = apart(q, snd!.id);
    expect(r.dropped).toEqual(['crossfades']);
    const [copy] = r.created.map((id) => r.q.clips[id]);
    expect(copy).toMatchObject({ trackId: 'a1', transIn: null });
    expect(crossfadeInto(r.q, r.q.clips.c)).toMatchObject({
      from: { id: copy.id },
      fade: { before: 9, after: 9 },
    });
    expect(r.notes).toEqual([]);
  });

  it('says it where its edge runs through a crossfade inside, and not for a fade that was under one', () => {
    const { q, snd } = make(row(), ['a', 'b', 'c']);
    const cut = (from: number, to: number): string[] =>
      apart(patch(q, snd!.id, { start: from, duration: to - from, sourceIn: from / 30 }), snd!.id).notes;
    expect(cut(64, 180)).toEqual([NOTE_EDGES]);
    expect(cut(60, 180)).toEqual([NOTE_EDGES]);
    expect(cut(0, 114)).toEqual([NOTE_EDGES]);
    expect(cut(69, 111)).toEqual([]);
    expect(cut(0, 111)).toEqual([]);
    // What comes out at the edge does not bring the fade that nobody had heard.
    const edge = patch(q, snd!.id, { start: 60, duration: 60, sourceIn: 2 });
    const r = apart(edge, snd!.id);
    expect(r.created.map((id) => r.q.clips[id])).toMatchObject([{ transIn: null, fadeIn: 0, fadeOut: 0 }]);
  });

  it('names the clips that begin to crossfade by it, and the one that has nobody to crossfade with', () => {
    const p = put(
      stage(),
      clip('a', 'audio', 'a1', 0, 60, { sourceIn: 20 }),
      clip('b', 'audio', 'a1', 60, 60, { sourceIn: 100 }),
      clip('c', 'audio', 'a1', 120, 60, { sourceIn: 200, transIn: fade(18) }),
    );
    const m = make(p, ['b']);
    // Somebody opens it, gives the clip inside a crossfade and cuts its last second off.
    const inner = Object.keys(viewOf(m.q, m.seq).clips)[0];
    const q = applyEdits(m.q, [
      { op: 'updateClip', id: inner, patch: { transIn: fade(10), duration: 30, name: 'Talk' } },
    ]);
    const r = apart(q, m.snd!.id);
    expect(r.notes).toEqual([
      '“Talk” now crossfades from “audio”.',
      'Nothing touches “audio” now, so its crossfade is not heard.',
    ]);
    // Nothing is said of what the track of the compound clip kept silent.
    expect(apart(setTrack(q, 'a1', { muted: true }), m.snd!.id).notes).toEqual([]);
  });
});

describe('the settings of tracks that go into a compound clip', () => {
  const points: TrackKey[] = [
    { t: 1, v: -12, e: 'linear' },
    { t: 4, v: 0, e: 'easeInOut' },
  ];
  /** Sound on two tracks, `a1` with volume points. */
  const two = (change: Partial<Track> = {}): Project =>
    put(
      stage({ a1: { volumeKeys: points, ...change } }),
      clip('a', 'audio', 'a1', 30, 120, { sourceIn: 20 }),
      clip('b', 'audio', 'a2', 30, 120, { sourceIn: 100 }),
    );

  it('go along to the tracks inside, the points at the same frames, and it sounds the same', () => {
    const p = two({ eq: { ...DEFAULT_EQ, enabled: true } });
    const { q, seq } = make(p, ['a', 'b']);
    const [first, second] = tracksOf(viewOf(q, seq)).audio;
    expect(first.volumeKeys).toEqual(points);
    expect(second.volumeKeys).toBeNull();
    expect(differsAt(p, q)).toBeNull();
    // Where the track goes on carrying the sound, it keeps them, and the one inside has none.
    const alone = make(two(), ['a']);
    expect(alone.snd!.trackId).toBe('a1');
    expect(tracksOf(viewOf(alone.q, alone.seq)).audio[0].volumeKeys).toBeNull();
    expect(differsAt(two(), alone.q)).toBeNull();
  });

  it('come out with their points where the compound clip lies by then, cut off at the start of the timeline', () => {
    const { q, snd } = make(two(), ['a', 'b']);
    for (const start of [30, 300, 0]) {
      // From its frame 45 on: with the first point half a second before it.
      const moved = patch(q, snd!.id, { start, duration: 100, sourceIn: 1.5 });
      const r = apart(moved, snd!.id);
      expect(differsAt(moved, r.q), `${start}`).toBeNull();
      const track = Object.values(r.q.tracks).find((t) => t.volumeKeys && t.id !== 'a1')!;
      expect(track.volumeKeys!.every((k) => k.t >= 0)).toBe(true);
      expect(trackVolumeAt(track, start / 30 + 2.5)).toBeCloseTo(0, 9);
    }
  });

  it('do not let the sound go onto a track that would change it', () => {
    // `a3` is empty and stands first among the plain ones, unless it has points, ducks or is for speech.
    for (const change of [
      { volumeKeys: points },
      { duck: { ...DEFAULT_DUCK, enabled: true } },
      { speech: true },
    ]) {
      const p = put(
        stage({ a1: { volume: -3 }, a2: { volume: -6 }, a3: { kind: 'audio', order: 2, ...change } }),
        clip('a', 'audio', 'a1', 30, 120, { sourceIn: 20 }),
        clip('b', 'audio', 'a2', 30, 120, { sourceIn: 100 }),
      );
      const { q, snd } = make(p, ['a', 'b']);
      expect(snd!.trackId, JSON.stringify(change)).not.toBe('a3');
      expect(q.tracks[snd!.trackId]).toMatchObject({ speech: false, duck: null, volumeKeys: null });
      expect(
        make(setTrack(p, 'a3', { volumeKeys: null, duck: null, speech: false }), ['a', 'b']).snd!.trackId,
      ).toBe('a3');
    }
  });

  it('leave the clips of other tracks alone', () => {
    const p = put(two(), clip('else', 'audio', 'a2', 300, 30));
    const { q } = make(p, ['a', 'b']);
    expect(q.clips.else).toBe(p.clips.else);
    expect(clipsOnTrack(q, 'a2').map((c) => c.id)).toContain('else');
  });
});
