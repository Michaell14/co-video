import { describe, expect, it } from 'vitest';
import {
  COMPOUND_MISSING,
  DEFAULT_COMPRESSOR,
  MAIN,
  MAX_NEST,
  NOTE_SOLO,
  NOT_A_COMPOUND,
  addCompoundSound,
  applyEdits,
  audioPlan,
  clipEnd,
  clipLabel,
  looseSoundOf,
  makeClip,
  makeTrack,
  missesSound,
  soundInside,
  splitClips,
  viewOf,
} from '../src';
import type { AddedSound, Clip, Edit, ID, Project, ProjectStore, Refused, Sequence, Track } from '../src';
import {
  MEDIA,
  clip,
  done,
  editsOf,
  graph,
  make,
  put,
  random,
  refusal,
  stage,
  track,
} from './compound-helpers';
import { agree, fork, open, sync } from './store-sequences-helpers';

/** `p` with a sound put into the sequence `seq`, over `[start, start + duration)`, on a track of its own. */
function soundIn(p: Project, seq: ID, start: number, duration: number, init: Partial<Track> = {}): Project {
  const t = { ...makeTrack('audio', 0, undefined, seq), id: `sound:${seq}`, ...init };
  const c = makeClip('audio', t.id, { id: `heard:${seq}`, assetId: MEDIA.id, start, duration });
  return applyEdits(p, [
    { op: 'addTrack', track: t },
    { op: 'addClip', clip: c },
  ]);
}

/** A compound clip "Scene" of one title, frames 40 to 120 on v1, and in it a sound over frames 60 to 90. */
function silentScene(tracks: Record<ID, Partial<Track>> = {}): { p: Project; pic: Clip; seq: ID } {
  const m = make(put(stage(tracks), clip('title', 'text', 'v1', 40, 80)), ['title'], 'Scene');
  expect(m.snd).toBeUndefined();
  return { p: soundIn(m.q, m.seq, 60, 30), pic: m.pic as Clip, seq: m.seq };
}

/** The sound half of a compound clip that shows `seq` from its frame `at` on. */
const plays = (id: ID, seq: ID, start: number, duration: number, at = 0, init: Partial<Clip> = {}): Clip =>
  makeClip('audio', '', { id, seqId: seq, start, duration, sourceIn: at / 30, ...init });

/** A project of the sequences given by their clips, each with one track of sound; the main one is empty but for `main`. */
function built(contents: Record<ID, Clip[]>, main: Clip[] = []): Project {
  const sequences: Record<ID, Sequence> = {};
  for (const [id, clips] of Object.entries({ ...contents, [MAIN]: main })) {
    const lane = track(`t:${id}`, 'audio', 0, { seq: id });
    sequences[id] = {
      id,
      name: id,
      createdAt: 0,
      tracks: { [lane.id]: lane },
      clips: Object.fromEntries(clips.map((c) => [c.id, { ...c, trackId: lane.id }])),
      markers: {},
    };
  }
  const { tracks, clips, markers } = sequences[MAIN];
  return { ...graph({}), sequences, tracks, clips, markers };
}

/** The picture of a compound clip that shows the first `duration` frames of `seq`. */
const shows = (seq: ID, duration: number): Clip =>
  makeClip('video', 'x', { id: 'x', seqId: seq, start: 0, duration });

const change = (p: Project, id: ID, patch: Partial<Clip>): Project =>
  applyEdits(p, [{ op: 'updateClip', id, patch }]);

/** The project with the sound added, and that sound. */
function added(p: Project, id: ID): AddedSound & { q: Project; snd: Clip } {
  const r = done<AddedSound>(addCompoundSound(p, id));
  const q = applyEdits(p, r.edits);
  return { ...r, q, snd: q.clips[r.created[1]] };
}

describe('the sound of a compound clip that has a picture only', () => {
  it('goes under the picture: linked, over the same frames, from the same place', () => {
    const { p, pic, seq } = silentScene();
    const { q, snd, created, notes } = added(p, pic.id);
    expect(created).toEqual([pic.id, snd.id]);
    expect(snd).toMatchObject({
      type: 'audio',
      seqId: seq,
      assetId: null,
      start: pic.start,
      duration: pic.duration,
      sourceIn: pic.sourceIn,
      trackId: 'a1',
      volume: 0,
      enabled: true,
      name: '',
    });
    expect(snd.linkId).toBeTruthy();
    expect(q.clips[pic.id].linkId).toBe(snd.linkId);
    // Nothing else about the picture is written.
    expect({ ...q.clips[pic.id], linkId: null }).toEqual({ ...pic, linkId: null });
    expect(notes).toEqual([]);
    // It is what was missing: the sound inside is heard now, at the frames it lies at.
    expect(audioPlan(p).voices).toEqual([]);
    expect(audioPlan(q).voices.map((v) => [v.from, v.to])).toEqual([[60, 90]]);
    expect(missesSound(p, p.clips[pic.id])).toBe(true);
    expect(missesSound(q, q.clips[pic.id])).toBe(false);
  });

  it('keeps the link the picture has, and takes its colour', () => {
    const { p, pic } = silentScene();
    const q = change(put(p, clip('note', 'text', 'v2', 40, 80, { linkId: 'pair' })), pic.id, {
      linkId: 'pair',
      label: '#e5484d',
    });
    const r = added(q, pic.id);
    expect(r.snd).toMatchObject({ linkId: 'pair', label: '#e5484d' });
    expect(editsOf(r.edits, 'updateClip')).toEqual([]);
  });

  it('goes on the first track of sound that has room and is neither locked nor muted', () => {
    const { p, pic } = silentScene({
      a1: { locked: true },
      a2: { muted: true },
      a3: { kind: 'audio', order: 2 },
    });
    expect(added(p, pic.id).snd.trackId).toBe('a3');
    const busy = put(p, clip('music', 'audio', 'a3', 100, 200));
    const r = added(busy, pic.id);
    const [made] = editsOf(r.edits, 'addTrack');
    expect(made.track).toMatchObject({
      id: r.snd.trackId,
      kind: 'audio',
      seq: MAIN,
      muted: false,
      locked: false,
    });
    expect(made.track.order).toBeGreaterThan(2);
    // Nothing that was there has moved or been cut.
    for (const c of Object.values(busy.clips)) if (c.id !== pic.id) expect(r.q.clips[c.id]).toBe(c);
  });

  it('says so when a soloed track keeps it from being heard', () => {
    const { p, pic } = silentScene({ a2: { solo: true } });
    expect(added(p, pic.id).notes).toEqual([NOTE_SOLO]);
    const { p: q, pic: other } = silentScene({ a1: { solo: true } });
    expect(added(q, other.id).notes).toEqual([]);
  });

  it('is made once when two people ask for it at the same moment', () => {
    const { p, pic } = silentScene({ a1: { locked: true }, a2: { locked: true } });
    const r = added(p, pic.id);
    const other = done(addCompoundSound(p, pic.id)).edits;
    expect(other).toEqual(r.edits);
    // The other one's edits arrive at a document that has the first one's already.
    const both = applyEdits(r.q, other);
    expect(Object.keys(both.clips).sort()).toEqual(Object.keys(r.q.clips).sort());
    expect(Object.keys(both.tracks).sort()).toEqual(Object.keys(r.q.tracks).sort());
    expect(both.clips[r.snd.id].linkId).toBe(both.clips[pic.id].linkId);
  });

  it('is another clip when the one it once made is something else by now', () => {
    const { p, pic } = silentScene({ a1: { locked: true }, a2: { locked: true } });
    const first = added(p, pic.id);
    // The sound was unlinked and shows a stretch that the picture does not: it is nobody's sound now.
    const q = applyEdits(first.q, [
      { op: 'updateClip', id: pic.id, patch: { linkId: null } },
      { op: 'updateClip', id: first.snd.id, patch: { linkId: null, start: 400, sourceIn: 20 } },
    ]);
    const { snd, q: r } = added(q, pic.id);
    expect(snd.id).not.toBe(first.snd.id);
    expect(r.clips[first.snd.id]).toBe(q.clips[first.snd.id]);
    expect(snd).toMatchObject({ start: 40, duration: 80 });
  });

  it('takes no id that is in use, for the track and the link as well', () => {
    const { p, pic } = silentScene({ a1: { locked: true }, a2: { locked: true } });
    const first = added(p, pic.id);
    // The picture was unlinked and its sound, moved to where it is nobody's, linked to a title.
    const q = applyEdits(put(first.q, clip('note', 'text', 'v2', 400, 80, { linkId: first.snd.linkId })), [
      { op: 'updateClip', id: pic.id, patch: { linkId: null } },
      { op: 'updateClip', id: first.snd.id, patch: { start: 400, sourceIn: 20 } },
      { op: 'updateTrack', id: first.snd.trackId, patch: { locked: true } },
    ]);
    const { snd, q: r, edits } = added(q, pic.id);
    expect(editsOf(edits, 'addTrack')).toHaveLength(1);
    expect(q.tracks[snd.trackId]).toBeUndefined();
    expect(r.tracks[first.snd.trackId]).toBe(q.tracks[first.snd.trackId]);
    expect(snd.linkId).toBe(r.clips[pic.id].linkId);
    expect(r.clips[first.snd.id].linkId).toBe(first.snd.linkId);
    expect(snd.linkId).not.toBe(first.snd.linkId);
  });

  it('is off with a picture that is off', () => {
    const { p, pic } = silentScene();
    expect(added(change(p, pic.id, { enabled: false }), pic.id).snd.enabled).toBe(false);
  });

  it('can be added inside a compound clip as well', () => {
    const { p, pic, seq } = silentScene();
    const m = make(p, [pic.id], 'Outer');
    const inside = viewOf(m.q, m.seq);
    const r = added(inside, pic.id);
    expect(r.snd.seqId).toBe(seq);
    expect(r.q.tracks[r.snd.trackId].seq).toBe(m.seq);
    // The outer one had no sound either, and is missed only now that there is something to hear in it.
    expect(missesSound(m.q, m.q.clips[(m.pic as Clip).id])).toBe(false);
    const out = viewOf(r.q, MAIN);
    expect(missesSound(out, out.clips[(m.pic as Clip).id])).toBe(true);
  });
});

describe('two people who add the sound at the same moment', () => {
  const press = (s: ProjectStore, id: ID): void =>
    s.commit(done<AddedSound>(addCompoundSound(s.get(), id)).edits);

  it.each([
    ['on a track that is there', false, 1, 2],
    ['on a track that is there, the other way round', false, 2, 1],
    ['on a new track', true, 1, 2],
    ['on a new track, the other way round', true, 2, 1],
  ])('hear it once, and each can take it back: %s', (_, locked, one, two) => {
    const { p, pic } = silentScene(locked ? { a1: { locked }, a2: { locked } } : {});
    const a = open(one);
    a.replaceAll(p);
    a.undoManager.clear();
    const b = fork(a, two);
    const start = a.get();
    press(a, pic.id);
    press(b, pic.id);
    sync(a, b);
    agree(a, b);
    const both = a.get();
    expect(Object.values(both.clips).map((c) => c.type)).toEqual(['video', 'audio']);
    expect(Object.keys(both.tracks)).toHaveLength(Object.keys(start.tracks).length + (locked ? 1 : 0));
    // One pair, joined by one link, that is heard one time over.
    expect(new Set(Object.values(both.clips).map((c) => c.linkId)).size).toBe(1);
    expect(missesSound(both, both.clips[pic.id])).toBe(false);
    expect(audioPlan(both).voices).toHaveLength(1);
    b.undo();
    a.undo();
    sync(a, b);
    agree(a, b);
    expect(a.get()).toEqual(start);
  });
});

describe('what stands in the way of adding the sound', () => {
  const said = (p: Project, id: ID): string => refusal(addCompoundSound(p, id) as Refused);

  it('is said in a sentence', () => {
    const { p, pic, seq } = silentScene();
    expect(said(p, 'nothing')).toBe(NOT_A_COMPOUND);
    expect(said(put(p, clip('shot', 'video', 'v2', 0, 10)), 'shot')).toBe(NOT_A_COMPOUND);
    const locked = applyEdits(p, [{ op: 'updateTrack', id: 'v1', patch: { locked: true } }]);
    expect(said(locked, pic.id)).toBe('Unlock V1 first.');
    const { [seq]: _gone, ...sequences } = p.sequences;
    expect(said({ ...p, sequences }, pic.id)).toBe(COMPOUND_MISSING);
  });

  it('is the speed of the picture, whichever way it is off', () => {
    const { p, pic } = silentScene();
    const ramp = [
      { m: 1, v: 1 },
      { m: 2, v: 2 },
    ];
    const ways: Partial<Clip>[] = [
      { speed: 2 },
      { speed: 0.5 },
      { reverse: true },
      { freeze: true },
      { ramp },
    ];
    for (const patch of ways)
      expect(said(change(p, pic.id, patch), pic.id)).toBe(
        'Set “Scene” to normal speed first. The sound of a compound clip plays at no other.',
      );
  });

  it('is that nothing would be heard', () => {
    const { p, pic, seq } = silentScene();
    const nothing = 'There is nothing to hear in this part of “Scene”.';
    const muted = applyEdits(p, [{ op: 'updateTrack', id: `sound:${seq}`, patch: { muted: true } }]);
    expect(said(muted, pic.id)).toBe(nothing);
    // Its frames 40 to 60: the sound begins where it ends.
    expect(said(change(p, pic.id, { duration: 20 }), pic.id)).toBe(nothing);
    expect(refusal(addCompoundSound(change(p, pic.id, { duration: 20 }), pic.id))).toBe(nothing);
    expect(added(change(p, pic.id, { duration: 21 }), pic.id).snd.duration).toBe(21);
  });

  it('is that it has its sound, linked or lying about', () => {
    const { p, pic } = silentScene();
    const { q, snd } = added(p, pic.id);
    expect(said(q, pic.id)).toBe('“Scene” already has its sound.');
    expect(said(q, snd.id)).toBe('“Scene” already has its sound.');
    const parted = change(change(q, pic.id, { linkId: null }), snd.id, { linkId: null, start: 300 });
    expect(said(parted, pic.id)).toBe(
      'The sound of “Scene” is already on this timeline. Select both and link them.',
    );
  });
});

describe('whether the sound inside a compound clip is missed', () => {
  const misses = (p: Project, id: ID): boolean => missesSound(p, p.clips[id]);

  it('is not, while its sound lies somewhere without its link', () => {
    const { p, pic } = silentScene();
    const { q, snd } = added(p, pic.id);
    const parted = change(change(q, pic.id, { linkId: null }), snd.id, { linkId: null });
    expect(misses(parted, pic.id)).toBe(false);
    expect(looseSoundOf(parted, parted.clips[pic.id])?.id).toBe(snd.id);
    // Moved, muted or shortened it is still there to be seen.
    expect(misses(change(parted, snd.id, { start: 500 }), pic.id)).toBe(false);
    expect(misses(change(parted, snd.id, { audioMuted: true }), pic.id)).toBe(false);
    expect(misses(change(parted, snd.id, { duration: 25 }), pic.id)).toBe(false);
    // Deleted it is not.
    expect(misses(applyEdits(parted, [{ op: 'removeClip', id: snd.id }]), pic.id)).toBe(true);
  });

  it('is not, while its sound plays as a part of another compound clip, however far down', () => {
    const { p, pic } = silentScene();
    const { q, snd } = added(p, pic.id);
    const parted = put(
      change(change(q, pic.id, { linkId: null }), snd.id, { linkId: null }),
      clip('music', 'audio', 'a2', 40, 80),
    );
    const mix = make(parted, [snd.id, 'music'], 'Mix');
    expect(audioPlan(mix.q).voices).toHaveLength(2);
    expect(misses(mix.q, pic.id)).toBe(false);
    expect(refusal(addCompoundSound(mix.q, pic.id))).toBe(
      'The sound of “Scene” is already on this timeline, inside “Mix”. Delete it there first.',
    );
    const deeper = make(mix.q, [mix.snd?.id as ID], 'Reel');
    expect(misses(deeper.q, pic.id)).toBe(false);
    // Taken out of there it is missed again.
    const inside = viewOf(deeper.q, mix.seq);
    const without = viewOf(applyEdits(inside, [{ op: 'removeClip', id: snd.id }]), MAIN);
    expect(misses(without, pic.id)).toBe(true);
    // A whole one in there, picture and sound, is another use of it, unless it plays in step.
    const lane = Object.keys(inside.tracks)[0];
    const whole = (start: number): Project =>
      viewOf(
        put(
          viewOf(without, mix.seq),
          { ...snd, trackId: lane, start },
          { ...pic, id: 'other', trackId: lane, start },
        ),
        MAIN,
      );
    expect(misses(whole(snd.start), pic.id)).toBe(false);
    expect(misses(whole(snd.start + 1), pic.id)).toBe(true);
  });

  it('is not, while the sound of a compound clip inside it plays in step with it', () => {
    // The sound of “Scene” stays on the timeline, and its picture goes into “Reel” and gets it anew there.
    const { p, pic } = silentScene();
    const { q, snd } = added(p, pic.id);
    const parted = change(change(q, pic.id, { linkId: null }), snd.id, { linkId: null });
    const reel = make(parted, [pic.id], 'Reel');
    const out = reel.pic?.id as ID;
    expect(misses(reel.q, out)).toBe(false);
    const inside = added(viewOf(reel.q, reel.seq), pic.id);
    const both = viewOf(inside.q, MAIN);
    // With the sound of “Reel” the one voice there is would play twice over.
    expect(audioPlan(both).voices).toHaveLength(1);
    expect(misses(both, out)).toBe(false);
    expect(refusal(addCompoundSound(both, out))).toBe(
      'The sound of “Scene”, which is a part of “Reel”, is already on this timeline. Delete it there first.',
    );
    const mix = make(put(both, clip('music', 'audio', 'a2', 40, 80)), [snd.id, 'music'], 'Mix');
    expect(misses(mix.q, out)).toBe(false);
    expect(refusal(addCompoundSound(mix.q, out))).toBe(
      'The sound of “Scene”, which is a part of “Reel”, is already on this timeline, inside “Mix”. Delete it there first.',
    );
    // On a track that is muted in there it is not heard.
    const mixed = viewOf(mix.q, mix.seq);
    const hush: Edit = { op: 'updateTrack', id: mixed.clips[snd.id].trackId, patch: { muted: true } };
    expect(misses(viewOf(applyEdits(mixed, [hush]), MAIN), out)).toBe(true);
    // Out of step, muted, or gone it is not what the picture shows.
    expect(misses(change(both, snd.id, { start: snd.start + 1 }), out)).toBe(true);
    expect(misses(change(both, snd.id, { audioMuted: true }), out)).toBe(true);
    expect(misses(change(both, snd.id, { enabled: false }), out)).toBe(true);
    expect(misses(change(both, snd.id, { speed: 2 }), out)).toBe(true);
    const hushed: Edit = { op: 'updateTrack', id: snd.trackId, patch: { muted: true } };
    expect(misses(applyEdits(both, [hushed]), out)).toBe(true);
    expect(misses(applyEdits(both, [{ op: 'removeClip', id: snd.id }]), out)).toBe(true);
    // Solo on another track leaves it out only for as long as somebody listens that way.
    const other = Object.values(both.tracks).find((t) => t.kind === 'audio' && t.id !== snd.trackId)
      ?.id as ID;
    const alone = applyEdits(both, [{ op: 'updateTrack', id: other, patch: { solo: true } }]);
    expect(audioPlan(alone).voices).toHaveLength(0);
    expect(misses(alone, out)).toBe(false);
    // Nor is it, where that part of “Reel” is muted and something else in it is not heard.
    const lane = Object.values(viewOf(both, reel.seq).tracks).find((t) => t.kind === 'audio')?.id as ID;
    const muted = change(viewOf(both, reel.seq), inside.snd.id, { audioMuted: true });
    const more = viewOf(put(muted, clip('hum', 'audio', lane, 200, 20)), MAIN);
    expect(misses(more, out)).toBe(false);
    expect(misses(change(more, out, { duration: 200 }), out)).toBe(true);
  });

  it('is, when the part that plays outside has nothing to hear where the picture shows it', () => {
    // “scene” is silent for its first 50 frames. “reel” shows those, and has a voice of its own over them.
    const contents = {
      scene: [clip('late', 'audio', '', 50, 50)],
      reel: [plays('part', 'scene', 0, 40), clip('voice', 'audio', '', 40, 40)],
    };
    const outside = plays('own', 'scene', 0, 100);
    const p = built(contents, [outside]);
    const pic = (duration: number, from = 0): Clip => ({ ...shows('reel', duration), sourceIn: from / 30 });
    expect(audioPlan(p).voices.map((v) => [v.from, v.to])).toEqual([[50, 100]]);
    expect(missesSound(p, pic(80))).toBe(true);
    const lane = track('v', 'video', 0);
    const q = applyEdits(p, [
      { op: 'addTrack', track: lane },
      { op: 'addClip', clip: { ...pic(80), trackId: 'v' } },
    ]);
    expect(misses(added(q, 'x').q, 'x')).toBe(false);
    // Where it is heard as far as “reel” shows it, one frame of it will do.
    const longer = { ...contents, reel: [plays('part', 'scene', 0, 51), clip('voice', 'audio', '', 51, 29)] };
    expect(missesSound(built(longer, [outside]), pic(80))).toBe(false);
    // What lies inside itself out there is not heard either.
    const round = { ...contents, scene: [...contents.scene, plays('again', 'scene', 0, 40)] };
    expect(missesSound(built(round, [outside]), pic(80))).toBe(true);
  });

  it('is, when what the part has to hear lies too deep where it plays outside', () => {
    // “scene” has its sound one step further in, and plays outside through more and more of the others.
    const contents: Record<ID, Clip[]> = {
      reel: [plays('part', 'scene', 0, 40)],
      scene: [plays('deep', 'voice', 0, 40)],
      voice: [clip('it', 'audio', '', 0, 40)],
    };
    const seen: [number, boolean][] = [];
    let outer = 'scene';
    for (let steps = 1; steps <= MAX_NEST + 1; steps++) {
      const p = built(contents, [plays('own', outer, 0, 40)]);
      seen.push([audioPlan(p).voices.length, missesSound(p, shows('reel', 40))]);
      contents[`m${steps}`] = [plays(`c${steps}`, outer, 0, 40)];
      outer = `m${steps}`;
    }
    const heard = Array.from({ length: MAX_NEST - 1 }, () => [1, false]);
    expect(seen).toEqual([...heard, [0, true], [0, true]]);
  });

  it('is, when what plays outside lies too deep where the picture shows it', () => {
    // “scene” is heard outside, and the picture shows it through more and more of the others.
    const contents: Record<ID, Clip[]> = {
      scene: [plays('deep', 'voice', 0, 40)],
      voice: [clip('it', 'audio', '', 0, 40)],
    };
    const own = clip('own', 'audio', '', 40, 20);
    const outside = plays('outside', 'scene', 0, 40);
    const seen: boolean[] = [];
    let inner = 'scene';
    for (let steps = 1; steps <= MAX_NEST; steps++) {
      contents[`m${steps}`] = [plays(`c${steps}`, inner, 0, 40)];
      inner = `m${steps}`;
      const p = built({ ...contents, reel: [...contents[inner], own] }, [outside]);
      expect(audioPlan(p).voices).toHaveLength(1);
      seen.push(missesSound(p, shows('reel', 60)));
    }
    expect(seen).toEqual([...Array.from({ length: MAX_NEST - 2 }, () => false), true, true]);
  });

  it('is found out for each picture by the frames and the speed it shows a part at', () => {
    // “scene” begins to sound at its frame 50.
    const contents = {
      scene: [clip('late', 'audio', '', 50, 50)],
      reel: [plays('part', 'scene', 0, 60), clip('voice', 'audio', '', 0, 30)],
    };
    const p = built(contents, [plays('own', 'scene', 0, 100)]);
    const pic = shows('reel', 60);
    // Asked one after the other of the same project.
    expect(missesSound(p, pic)).toBe(false);
    expect(missesSound(p, { ...pic, id: 'y', duration: 40 })).toBe(true);
    expect(missesSound(p, { ...pic, id: 'z', duration: 51 })).toBe(false);
    // Backwards it is not in step with anything, though it shows the same frames.
    expect(missesSound(p, { ...pic, id: 'back', reverse: true })).toBe(true);
  });

  it('is not taken care of by a sound inside the timeline that is inside itself', () => {
    // The sound of “scene” has its picture; what plays the timeline again, 100 frames later, is silent.
    const own = plays('own', 'scene', 0, 40, 0, { linkId: 'pair' });
    const p = built({ scene: [clip('it', 'audio', '', 0, 40)] }, [own, plays('round', MAIN, 100, 100)]);
    const q = applyEdits(p, [
      { op: 'addTrack', track: track('v', 'video', 0) },
      { op: 'addClip', clip: { ...shows('scene', 40), trackId: 'v', linkId: 'pair' } },
      { op: 'addClip', clip: { ...shows('scene', 40), id: 'later', trackId: 'v', start: 100 } },
    ]);
    expect(audioPlan(q).voices.map((v) => [v.from, v.to])).toEqual([[0, 40]]);
    expect([misses(q, 'x'), misses(q, 'later')]).toEqual([false, true]);
  });

  it('is, when the other compound clip does not play its sound, or plays it for another use', () => {
    const { p, pic } = silentScene();
    const { q, snd } = added(p, pic.id);
    const parted = put(
      change(change(q, pic.id, { linkId: null }), snd.id, { linkId: null }),
      clip('music', 'audio', 'a2', 0, 120),
    );
    const mix = make(parted, [snd.id, 'music'], 'Mix');
    const half = mix.snd?.id as ID;
    expect(misses(mix.q, pic.id)).toBe(false);
    // Cut back to before the sound begins, and to where it has begun.
    expect(misses(change(mix.q, half, { duration: 40 }), pic.id)).toBe(true);
    expect(misses(change(mix.q, half, { duration: 41 }), pic.id)).toBe(false);
    // At another speed it plays nothing, and neither does the sound in there.
    expect(misses(change(mix.q, half, { speed: 2 }), pic.id)).toBe(true);
    const slowed = viewOf(change(viewOf(mix.q, mix.seq), snd.id, { speed: 2 }), MAIN);
    expect(misses(slowed, pic.id)).toBe(true);
    // A second use that never had a sound is not taken care of by the sound of the first.
    const twice = put(mix.q, { ...mix.q.clips[pic.id], id: 'second', start: 400 });
    expect([misses(twice, pic.id), misses(twice, 'second')]).toEqual([false, true]);
    expect(added(twice, 'second').snd).toMatchObject({ start: 400, duration: 80 });
    // It goes with the one it is in step with, wherever the clip that plays it was moved to.
    const moved = change(twice, half, { start: mix.q.clips[half].start + 360 });
    expect([misses(moved, pic.id), misses(moved, 'second')]).toEqual([true, false]);
  });

  it('is found out by the frames another compound clip plays of its sound, and where', () => {
    const scene = [clip('tone', 'audio', '', 0, 100)];
    const pictures = (...starts: number[]): Clip[] =>
      starts.map((start) => ({ ...shows('scene', 100), id: `at ${start}`, start }));
    const missed = (p: Project): ID[] =>
      Object.values(p.clips)
        .filter((c) => missesSound(p, c))
        .map((c) => c.id);
    // Its second half, in a part of the other one that is not shown.
    const mix = [plays('its', 'scene', 50, 50, 50)];
    const cut = (duration: number, at: number): ID[] =>
      missed(built({ scene, mix }, [plays('mix', 'mix', 0, duration, at), ...pictures(0)]));
    expect(cut(20, 0)).toEqual(['at 0']);
    expect(cut(51, 0)).toEqual([]);
    // Shown from its frame 60 on, it is not the sound of a picture that ends before that.
    const early = { ...shows('scene', 60), id: 'early' };
    const from = (at: number): ID[] =>
      missed(built({ scene, mix }, [plays('mix', 'mix', 200, 40, at), early]));
    expect([from(60), from(59)]).toEqual([['early'], []]);
    // Two down, 300 and 400 frames in: it is in step with the picture at 700, and the others miss theirs.
    const deep = built(
      { scene, mix: [plays('its', 'scene', 300, 100)], reel: [plays('m', 'mix', 400, 400)] },
      [plays('reel', 'reel', 0, 800), ...pictures(900, 300, 700, 0, 400)],
    );
    expect(missed(deep).sort()).toEqual(['at 0', 'at 300', 'at 400', 'at 900']);
    // By way of X, Y shows X again, which lies in itself there and plays nothing.
    const circle = built(
      {
        scene,
        x: [plays('x-y', 'y', 0, 10), plays('its', 'scene', 50, 100)],
        y: [plays('y-x', 'x', 0, 10, 50)],
      },
      [plays('x', 'x', 0, 10), ...pictures(0)],
    );
    expect(missed(circle)).toEqual(['at 0']);
    expect(missed(change(circle, 'x', { duration: 60 }))).toEqual([]);
  });

  it('is looked for in other compound clips only as far as any that was made by editing goes', () => {
    // Three levels, each of which shows the whole of the next one so many times, and after them the
    // sound of “Scene”: 30 times 30 times 30 ways are more than are gone down.
    const missed = (ways: number): boolean => {
      const row = (level: string, length: number): Clip[] =>
        Array.from({ length: ways }, (_, i) => plays(`${level}${i}`, level, i * length, length));
      const long = [100, 100 * ways, 100 * ways ** 2, 100 * ways ** 3];
      const p = built(
        {
          scene: [clip('tone', 'audio', '', 0, 100)],
          music: [clip('score', 'audio', '', 0, 100)],
          c: row('music', long[0]),
          b: row('c', long[1]),
          a: [...row('b', long[2]), plays('its', 'scene', long[3], 100)],
        },
        [plays('all', 'a', 0, long[3] + 100), { ...shows('scene', 100), id: 'pic' }],
      );
      return misses(p, 'pic');
    };
    expect([missed(5), missed(30)]).toEqual([false, true]);
  });

  it('is, of the one use whose sound is gone, whatever the others have', () => {
    const { p, pic } = silentScene();
    const one = added(p, pic.id);
    const second = { ...one.q.clips[pic.id], id: 'second', start: 400, linkId: 'two' };
    const sound = { ...one.snd, id: 'second-sound', start: 400, linkId: 'two' };
    const q = put(one.q, second, sound);
    expect([misses(q, pic.id), misses(q, 'second')]).toEqual([false, false]);
    const without = applyEdits(q, [{ op: 'removeClip', id: one.snd.id }]);
    expect([misses(without, pic.id), misses(without, 'second')]).toEqual([true, false]);
    // Unlinking the second one changes nothing for the first: that sound is the second one's.
    const parted = change(change(without, 'second', { linkId: null }), 'second-sound', { linkId: null });
    expect([misses(parted, pic.id), misses(parted, 'second')]).toEqual([true, false]);
  });

  it('is of the picture that has none, not of one with its own nearer to the loose sound', () => {
    const { p, pic } = silentScene();
    const one = added(p, pic.id);
    // The sound of the second one was unlinked and moved to where the first one is.
    const q = put(
      one.q,
      { ...one.q.clips[pic.id], id: 'second', start: 400, linkId: null },
      { ...one.snd, id: 'loose', trackId: 'a2', start: 41, linkId: null },
    );
    expect(looseSoundOf(q, q.clips.second)?.id).toBe('loose');
    expect([misses(q, pic.id), misses(q, 'second')]).toEqual([false, false]);
    // Linked to other clips, neither to the other, they belong together as before.
    const elsewhere = change(change(q, 'second', { linkId: 'title' }), 'loose', { linkId: 'music' });
    expect(looseSoundOf(elsewhere, elsewhere.clips.second)?.id).toBe('loose');
    expect(misses(elsewhere, 'second')).toBe(false);
  });

  it('is of a picture that is linked to the sound of another compound clip', () => {
    const { p, pic } = silentScene();
    const mix = make(put(p, clip('music', 'audio', 'a1', 40, 80)), ['music'], 'Mix');
    const link = { linkId: 'by hand' };
    const q = change(change(mix.q, pic.id, link), mix.snd?.id as ID, link);
    expect(misses(q, pic.id)).toBe(true);
    // Its own sound, by itself on the timeline, is its sound none the less.
    const { q: r, snd } = added(p, pic.id);
    const parted = change(change(r, pic.id, link), snd.id, { linkId: null, start: 41 });
    const mixed = put(parted, { ...(mix.snd as Clip), ...link, trackId: 'a2' });
    const sequences = { ...mixed.sequences, [mix.seq]: mix.q.sequences[mix.seq] };
    expect(misses({ ...mixed, sequences }, pic.id)).toBe(false);
    expect(added(q, pic.id).snd.linkId).toBe('by hand');
  });

  it('is not of a clip that shows nothing itself', () => {
    const { p, seq } = silentScene();
    // Inside the compound clip it shows: it lies in itself.
    const v = Object.values(p.sequences[seq].tracks).find((t) => t.kind === 'video') as Track;
    const looped = put(
      viewOf(p, seq),
      makeClip('video', v.id, { id: 'self', seqId: seq, start: 200, duration: 90 }),
    );
    expect(soundInside(looped, looped.clips.self)).toBe(false);
    expect(misses(looped, 'self')).toBe(false);
  });

  it('is not of any piece of a picture whose loose sound is whole', () => {
    const { p, pic } = silentScene();
    const { q, snd } = added(p, pic.id);
    const parted = change(change(q, pic.id, { linkId: null }), snd.id, { linkId: null });
    const cut = applyEdits(parted, splitClips(parted, [pic.id], 80).edits);
    const pieces = Object.values(cut.clips).filter((c) => c.type === 'video' && c.seqId);
    expect(pieces).toHaveLength(2);
    expect(pieces.map((c) => missesSound(cut, c))).toEqual([false, false]);
  });

  it('is not of a piece that was cut from a picture whose sound was left whole', () => {
    const { p, pic } = silentScene();
    const { q, snd } = added(p, pic.id);
    // As with the track of the sound locked: the piece behind the cut has a link of its own.
    const cut = applyEdits(
      q,
      splitClips(q, [pic.id], 80).edits.filter((e) => !('id' in e) || e.id !== snd.id),
    );
    const whole = { ...cut, clips: { ...cut.clips, [snd.id]: q.clips[snd.id] } };
    for (const c of Object.values(whole.clips))
      if (c.type === 'audio' && c.id !== snd.id) delete whole.clips[c.id];
    const behind = Object.values(whole.clips).find((c) => c.type === 'video' && c.start === 80) as Clip;
    expect(behind.linkId).not.toBe(snd.linkId);
    expect([misses(whole, pic.id), misses(whole, behind.id)]).toEqual([false, false]);
    expect(refusal(addCompoundSound(whole, behind.id))).toBe(
      'The sound of “Scene” is already on this timeline. Select both and link them.',
    );
    // A frame out of step, or past the end of that sound, it is a use without a sound.
    expect(misses(change(whole, behind.id, { start: 81 }), behind.id)).toBe(true);
    expect(misses(change(whole, snd.id, { duration: 41 }), behind.id)).toBe(false);
    expect(misses(change(whole, snd.id, { duration: 40 }), behind.id)).toBe(true);
    // At another speed only its first frame is in step.
    expect(misses(change(whole, behind.id, { speed: 0.5 }), behind.id)).toBe(true);
  });

  it('is not of a picture that is off or holds one frame, and is of one at another speed', () => {
    const { p, pic } = silentScene();
    expect(misses(change(p, pic.id, { enabled: false }), pic.id)).toBe(false);
    expect(misses(change(p, pic.id, { freeze: true, sourceIn: 70 / 30 }), pic.id)).toBe(false);
    expect(misses(change(p, pic.id, { speed: 2, duration: 40 }), pic.id)).toBe(true);
    // Twice as fast, eleven frames show frames 40 to 61, and ten end before the sound begins.
    expect(misses(change(p, pic.id, { speed: 2, duration: 11 }), pic.id)).toBe(true);
    expect(misses(change(p, pic.id, { speed: 2, duration: 10 }), pic.id)).toBe(false);
    expect(misses(change(p, pic.id, { reverse: true }), pic.id)).toBe(true);
  });

  it('agrees with what the plan of the sound has in it, for any arrangement', () => {
    const next = random(20260);
    const pick = (n: number): number => Math.floor(next() * n);
    let heard = 0;
    let silent = 0;
    for (let round = 0; round < 400; round++) {
      // Seven sequences that show each other at will, in circles as well, with tracks of all kinds.
      const ids = ['s0', 's1', 's2', 's3', 's4', 's5', 's6'];
      const sequences: Record<ID, Sequence> = {};
      for (const [k, id] of [MAIN, ...ids].entries()) {
        const tracks: Record<ID, Track> = {};
        const clips: Record<ID, Clip> = {};
        for (let t = 0; t < 1 + pick(3); t++) {
          const lane = track(`${id}-t${t}`, pick(5) ? 'audio' : 'video', t, {
            seq: id,
            muted: !pick(6),
            solo: !pick(10),
          });
          tracks[lane.id] = lane;
          for (let c = 0; c < pick(4); c++) {
            const nested = pick(5) > 1;
            // Mostly further down, now and then back up or to one that is not there.
            const shows = pick(8)
              ? ids[Math.min(ids.length - 1, k + pick(3))]
              : pick(3)
                ? ids[pick(ids.length)]
                : 'gone';
            const made = makeClip(lane.kind === 'audio' ? 'audio' : 'video', lane.id, {
              id: `${lane.id}-c${c}`,
              start: c * 60 + pick(30),
              duration: 1 + pick(60),
              enabled: pick(8) > 0,
              audioMuted: !pick(8),
              ...(nested
                ? { seqId: shows, sourceIn: pick(160) / 30, speed: pick(8) ? 1 : 2, reverse: !pick(12) }
                : { assetId: pick(6) ? MEDIA.id : null }),
            });
            clips[made.id] = made;
          }
        }
        sequences[id] = { id, name: id, createdAt: 0, tracks, clips, markers: {} };
      }
      const main = sequences[MAIN];
      const p: Project = { ...graph({}), sequences, tracks: main.tracks, clips: main.clips, markers: {} };
      const pic = makeClip('video', 'x', {
        id: 'x',
        seqId: 's0',
        start: 10,
        duration: 1 + pick(200),
        sourceIn: pick(100) / 30,
      });
      // The plan of a timeline with nothing on it but the sound of that clip.
      const lane = track('only', 'audio', 0);
      const alone: Project = {
        ...p,
        tracks: { only: lane },
        clips: { half: { ...pic, id: 'half', type: 'audio', trackId: 'only' } },
      };
      const plan = audioPlan(alone).voices.length > 0;
      expect(soundInside(p, pic), `round ${round}`).toBe(plan);
      if (plan) heard++;
      else silent++;
    }
    // Both answers have come up often enough for the comparison to mean something.
    expect(heard).toBeGreaterThan(60);
    expect(silent).toBeGreaterThan(60);
  });

  it('costs next to nothing to find out where a great deal is silent', () => {
    // A hundred sequences on four levels, each of which shows all of the next level's, with a
    // muted sound at the bottom: 25 to the power of 4 ways down, and nothing to hear on any.
    const sequences: Record<ID, Sequence> = {};
    const add = (id: ID, clips: Clip[], init: Partial<Track> = {}): void => {
      const lane = track(`t:${id}`, 'audio', 0, { seq: id, ...init });
      sequences[id] = {
        id,
        name: id,
        createdAt: 0,
        tracks: { [lane.id]: lane },
        clips: Object.fromEntries(clips.map((c) => [c.id, { ...c, trackId: lane.id }])),
        markers: {},
      };
    };
    for (let level = 0; level < MAX_NEST; level++)
      for (let k = 0; k < 25; k++)
        add(
          `l${level}-${k}`,
          level === MAX_NEST - 1
            ? [clip(`c${k}`, 'audio', '', 0, 2500)]
            : Array.from({ length: 25 }, (_, i) =>
                makeClip('audio', '', {
                  id: `l${level}-${k}-${i}`,
                  seqId: `l${level + 1}-${i}`,
                  start: i * 100,
                  duration: 100,
                }),
              ),
          { muted: level === MAX_NEST - 1 },
        );
    const pic = makeClip('video', 'x', { id: 'x', seqId: 'l0-0', start: 0, duration: 2500 });
    const lane = track('x', 'video', 0);
    const main: Sequence = {
      id: MAIN,
      name: MAIN,
      createdAt: 0,
      tracks: { x: lane },
      clips: { x: pic },
      markers: {},
    };
    const p: Project = {
      ...graph({}),
      sequences: { ...sequences, [MAIN]: main },
      tracks: main.tracks,
      clips: main.clips,
      markers: main.markers,
    };
    const began = performance.now();
    expect(soundInside(p, pic)).toBe(false);
    expect(performance.now() - began).toBeLessThan(400);
  });

  it('takes a compound clip inside for no longer than it is', () => {
    const inner = { inner: [clip('late', 'audio', '', 40, 20)] };
    const heard = (duration: number): boolean => {
      const p = built({
        ...inner,
        outer: [plays('i', 'inner', 0, duration), clip('end', 'text', '', 90, 10)],
      });
      return soundInside(p, shows('outer', 100));
    };
    expect([heard(40), heard(41)]).toEqual([false, true]);
  });

  it('finds a sound behind any number of ways to the same silence', () => {
    // Sixty times sixty times sixty ways to one silent clip, and a sound after all of them.
    const ways = (level: string, length: number): Clip[] =>
      Array.from({ length: 60 }, (_, i) => plays(`${level}${i}`, level, i * length, length));
    const p = built({
      silence: [clip('off', 'audio', '', 0, 10, { enabled: false })],
      c: ways('silence', 10),
      b: ways('c', 600),
      a: [...ways('b', 36_000), clip('tone', 'audio', '', 2_160_000, 10)],
    });
    expect(soundInside(p, shows('a', 2_160_010))).toBe(true);
    expect(soundInside(p, shows('a', 2_160_000))).toBe(false);
  });

  it('does not take one way to a sequence for another', () => {
    // By way of X, Y shows a stretch of X, which lies in itself there. By way of Z the same is heard.
    const circle = built({
      x: [plays('x-y', 'y', 0, 10), clip('tone', 'audio', '', 50, 10)],
      y: [plays('y-x', 'x', 0, 10, 50)],
      z: [plays('z-y', 'y', 0, 10)],
      top: [plays('top-x', 'x', 0, 10), plays('top-z', 'z', 20, 10)],
    });
    expect(soundInside(circle, shows('top', 20))).toBe(false);
    expect(soundInside(circle, shows('top', 30))).toBe(true);
    // By way of A and B, D lies too deep in C. C itself shows it.
    const deep = built({
      d: [clip('tone', 'audio', '', 0, 10)],
      c: [plays('c-d', 'd', 0, 10)],
      b: [plays('b-c', 'c', 0, 10)],
      a: [plays('a-b', 'b', 0, 10)],
      top: [plays('top-a', 'a', 0, 10), plays('top-c', 'c', 20, 10)],
    });
    expect(soundInside(deep, shows('top', 20))).toBe(false);
    expect(soundInside(deep, shows('top', 30))).toBe(true);
  });

  it('stops looking after more clips than any project has that was made by editing', () => {
    // Every way in shows another stretch of `long`, of as many clips as there are ways, and none of
    // those has its file in the project.
    const after = (ways: number): boolean => {
      const gone = { assetId: 'gone' };
      const p = built({
        long: Array.from({ length: 2 * ways }, (_, i) => clip(`c${i}`, 'audio', '', i, 1, gone)),
        top: [
          ...Array.from({ length: ways }, (_, i) => plays(`w${i}`, 'long', i * ways, ways, i)),
          clip('tone', 'audio', '', ways * ways, 1),
        ],
      });
      return soundInside(p, shows('top', ways * ways + 1));
    };
    expect([after(400), after(450)]).toEqual([true, false]);
  });

  it('looks for a piece of a long one at no more than lies in that piece', () => {
    let looks = 0;
    const p = built({
      long: Array.from({ length: 2000 }, (_, i) =>
        clip(`c${i}`, 'audio', '', i * 10, 10, { assetId: 'gone' }),
      ),
    });
    for (const c of Object.values(p.sequences.long.clips)) {
      const { start } = c;
      Object.defineProperty(c, 'start', { enumerable: true, get: () => (looks++, start) });
    }
    const piece = (i: number): Clip => ({ ...shows('long', 20), id: `x${i}`, sourceIn: (i * 20) / 30 });
    // The first look puts the clips of the track in order.
    expect(soundInside(p, piece(0))).toBe(false);
    looks = 0;
    for (let i = 1; i < 1000; i++) expect(soundInside(p, piece(i))).toBe(false);
    expect(looks).toBeLessThan(40_000);
  });

  it('goes through the parts of a compound clip once, however many pictures show it', () => {
    let looks = 0;
    const p = built(
      {
        scene: [clip('voice', 'audio', '', 0, 100)],
        reel: Array.from({ length: 200 }, (_, i) => plays(`r${i}`, 'scene', i * 10, 10)),
      },
      // One “scene” plays outside, in step with no picture.
      [plays('own', 'scene', 3, 100)],
    );
    for (const c of Object.values(p.sequences.reel.clips)) {
      const { sourceIn } = c;
      Object.defineProperty(c, 'sourceIn', { enumerable: true, get: () => (looks++, sourceIn) });
    }
    const use = (i: number): Clip => ({ ...shows('reel', 2000), id: `x${i}`, start: i * 2000 + 1 });
    const missed = (c: Clip): boolean => missesSound(p, c, () => true);
    expect(missed(use(0))).toBe(true);
    const once = looks;
    for (let i = 1; i < 100; i++) expect(missed(use(i))).toBe(true);
    expect(looks).toBeLessThan(2 * once + 200);
    // The one that is in step is found among them.
    expect(missed({ ...use(0), start: 3 })).toBe(false);
  });

  it('finds the owners of a thousand loose sounds in one pass', () => {
    const { p, pic, seq } = silentScene();
    const edits: Edit[] = [];
    for (let i = 0; i < 1000; i++) {
      edits.push({ op: 'addClip', clip: { ...pic, id: `p${i}`, start: 1000 + i * 100 } });
      edits.push({
        op: 'addClip',
        clip: makeClip('audio', 'a1', {
          id: `s${i}`,
          seqId: seq,
          start: 1003 + i * 100,
          duration: 80,
          sourceIn: pic.sourceIn,
        }),
      });
    }
    const q = applyEdits(p, edits);
    const began = performance.now();
    for (let i = 0; i < 1000; i++) expect(looseSoundOf(q, q.clips[`p${i}`])?.id).toBe(`s${i}`);
    expect(performance.now() - began).toBeLessThan(400);
    expect(missesSound(q, q.clips[pic.id])).toBe(true);
  });
});

describe('what a compound clip is called', () => {
  it('is the name of its sequence, whatever name the clip carries', () => {
    const { p, pic, seq } = silentScene();
    expect(clipLabel(p, p.clips[pic.id])).toBe('Scene');
    const named = change(p, pic.id, { name: 'Mine' });
    expect(clipLabel(named, named.clips[pic.id])).toBe('Scene');
    const renamed = applyEdits(named, [{ op: 'updateSequence', id: seq, patch: { name: 'Opening' } }]);
    expect(clipLabel(renamed, renamed.clips[pic.id])).toBe('Opening');
    // Its own name is what is left to call it by once the sequence is gone.
    const { [seq]: _gone, ...sequences } = named.sequences;
    expect(clipLabel({ ...named, sequences }, named.clips[pic.id])).toBe('Mine');
    expect(clipLabel({ ...p, sequences }, p.clips[pic.id])).toBe('Compound clip');
  });

  it('is its own name for any other clip, else its kind', () => {
    const p = put(
      stage(),
      clip('a', 'video', 'v1', 0, 10, { name: 'Take 1' }),
      clip('b', 'text', 'v2', 0, 10),
    );
    expect([clipLabel(p, p.clips.a), clipLabel(p, p.clips.b)]).toEqual(['Take 1', 'text']);
    expect(clipEnd(p.clips.a)).toBe(10);
  });
});
