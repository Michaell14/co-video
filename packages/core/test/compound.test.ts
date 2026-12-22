import { describe, expect, it } from 'vitest';
import {
  DEFAULT_COMPRESSOR,
  DEFAULT_EQ,
  DEFAULT_TEXT,
  MAIN,
  MAKE_NOTHING_SELECTED,
  MAX_NEST,
  NEST_DEEP,
  NOTE_EDGE_TRANSITION,
  NOTE_OWN_CONTENTS,
  above,
  applyEdits,
  below,
  findClip,
  framesToSeconds,
  innerFrameAt,
  instanceState,
  makeCompound,
  makeTrack,
  makeTransition,
  resolveFrame,
  rootOf,
  sequenceSpan,
  tracksOf,
  viewOf,
} from '../src';
import type { Clip, Edit, Project, Track } from '../src';
import {
  NOW,
  clip,
  done,
  editsOf,
  graph,
  ladder,
  make,
  put,
  refusal,
  stage,
  wellFormed,
} from './compound-helpers';

/** What shapes the sound of a track. */
const mix = (t: Track) => ({
  volume: t.volume,
  pan: t.pan,
  eq: t.eq,
  compressor: t.compressor,
  muted: t.muted,
});
const PLAIN = mix(makeTrack('audio', 0));

/** A shot with its sound on V1 and A1, frames 40 to 90, and a title over its second half on V2. */
function scene(
  tracks: Parameters<typeof stage>[0] = {},
  settings: Parameters<typeof stage>[1] = {},
): Project {
  return put(
    stage(tracks, settings),
    clip('shot', 'video', 'v1', 40, 50, { linkId: 'take', name: 'Shot' }),
    clip('sound', 'audio', 'a1', 40, 50, { linkId: 'take', name: 'Shot' }),
    clip('title', 'text', 'v2', 60, 60, { name: 'Title' }),
  );
}

describe('making a compound clip', () => {
  it('takes the clips that are linked to the chosen ones, over the frames they span together', () => {
    const p = scene();
    const m = make(p, ['shot', 'title']);
    wellFormed(m.q);
    // The sound came along with its picture. From the first start to the last end: 40 to 120.
    expect(Object.keys(m.q.sequences[m.seq].clips).sort()).toEqual(['shot', 'sound', 'title']);
    expect(Object.keys(m.q.clips).sort()).toEqual([...m.created].sort());
    for (const half of [m.pic, m.snd]) {
      expect(half).toMatchObject({ start: 40, duration: 80, seqId: m.seq });
    }
    expect(sequenceSpan(m.q, m.seq)).toEqual({ start: 40, end: 120 });
    expect(instanceState(m.q, m.pic as Clip)).toBe('ok');
  });

  it('is refused when nothing is chosen', () => {
    const p = scene();
    expect(refusal(makeCompound(p, [], { now: NOW }))).toBe('Select the clips to make a compound clip from.');
    expect(refusal(makeCompound(p, ['nowhere'], { now: NOW }))).toBe(MAKE_NOTHING_SELECTED);
  });

  it('is refused when a clip that has to go in is on a locked track, and names the track', () => {
    // Only the picture was chosen; its sound is on the locked track.
    const p = scene({ a1: { locked: true } });
    expect(refusal(makeCompound(p, ['shot'], { now: NOW }))).toBe(
      'Unlock A1 first: a clip that has to go into the compound clip is on it.',
    );
    const named = scene({ v2: { locked: true, name: 'Titles' } });
    expect(refusal(makeCompound(named, ['title'], { now: NOW }))).toBe(
      'Unlock Titles first: a clip that has to go into the compound clip is on it.',
    );
    // A lock elsewhere is in nobody's way.
    expect(make(scene({ v3: { locked: true }, a2: { locked: true } }), ['shot']).created).toHaveLength(2);
  });

  it('adds a sequence called after the highest "Compound N" there is, or as it is told', () => {
    const p = scene();
    const first = make(p, ['shot']);
    expect(editsOf(first.edits, 'addSequence')).toEqual([
      { op: 'addSequence', sequence: { id: first.seq, name: 'Compound 1', createdAt: NOW } },
    ]);
    expect(first.edits[0].op).toBe('addSequence');
    const second = make(first.q, ['title']);
    expect(second.q.sequences[second.seq].name).toBe('Compound 2');
    // Names that only look like it do not count, and a gap is not filled.
    const others = applyEdits(second.q, [
      { op: 'updateSequence', id: first.seq, patch: { name: 'Compound 7' } },
      { op: 'updateSequence', id: second.seq, patch: { name: 'Compound 12 final' } },
    ]);
    const third = make(put(others, clip('more', 'video', 'v3', 0, 10)), ['more']);
    expect(third.q.sequences[third.seq].name).toBe('Compound 8');
    const called = make(p, ['shot'], 'Opening');
    expect(called.q.sequences[called.seq]).toMatchObject({ name: 'Opening', createdAt: NOW });
  });

  it('gives the sequence one track for each track a chosen clip was on, like it but unlocked and not solo', () => {
    const p = scene({
      v1: { name: 'Shots', height: 90 },
      v2: { order: 5, height: 40 },
      a1: { name: 'Dialogue', height: 70, solo: true },
    });
    const m = make(p, ['shot', 'title']);
    const made = editsOf(m.edits, 'addTrack').map((e) => e.track);
    expect(made).toHaveLength(3);
    for (const t of made) expect(t).toMatchObject({ seq: m.seq, locked: false, solo: false });
    const inner = tracksOf(viewOf(m.q, m.seq));
    expect(inner.video).toMatchObject([
      { kind: 'video', name: 'Shots', height: 90, order: 0, hidden: false },
      { kind: 'video', name: '', height: 40, order: 5, hidden: false },
    ]);
    expect(inner.audio).toMatchObject([{ kind: 'audio', name: 'Dialogue', height: 70, order: 0 }]);
    // Each clip is on the track that stands for the one it was on.
    const within = m.q.sequences[m.seq];
    expect(within.clips.shot.trackId).toBe(inner.video[0].id);
    expect(within.clips.title.trackId).toBe(inner.video[1].id);
    expect(within.clips.sound.trackId).toBe(inner.audio[0].id);
    // The tracks outside are the ones there were, as they were.
    expect(m.q.tracks).toBe(p.tracks);
  });

  it('copies whether a picture track is hidden', () => {
    const p = scene({ v2: { hidden: true } });
    const m = make(p, ['shot', 'title']);
    expect(tracksOf(viewOf(m.q, m.seq)).video.map((t) => t.hidden)).toEqual([false, true]);
  });

  it('writes the new track on each chosen clip and nothing else, and no start anywhere', () => {
    const p = put(
      scene(),
      clip('late', 'video', 'v1', 300, 40, {
        fadeIn: 5,
        opacity: 0.5,
        keyframes: { opacity: [{ t: 3, v: 0.2, e: 'linear' }] },
        transOut: makeTransition('dissolve', 10),
      }),
    );
    const m = make(p, ['shot', 'title', 'late']);
    const updates = editsOf(m.edits, 'updateClip');
    expect(updates.map((e) => e.id).sort()).toEqual(['late', 'shot', 'sound', 'title']);
    for (const e of updates) expect(Object.keys(e.patch)).toEqual(['trackId']);
    for (const e of m.edits) {
      if (e.op === 'updateClip') expect(e.patch).not.toHaveProperty('start');
    }
    // Inside, every clip is what it was, at the frame it was at.
    for (const id of ['shot', 'sound', 'title', 'late']) {
      const now = m.q.sequences[m.seq].clips[id];
      expect({ ...now, trackId: p.clips[id].trackId }).toEqual(p.clips[id]);
    }
  });

  it('puts a picture and a sound in their place, linked, that begin in the sequence where they begin outside', () => {
    const p = scene({}, { fpsNum: 30000, fpsDen: 1001 });
    const m = make(p, ['shot', 'title']);
    const half = {
      seqId: m.seq,
      assetId: null,
      start: 40,
      duration: 80,
      sourceIn: framesToSeconds(40, p.settings),
      name: '',
    };
    expect(m.pic).toMatchObject({ ...half, type: 'video' });
    expect(m.snd).toMatchObject({ ...half, type: 'audio' });
    expect(m.pic?.linkId).toBeTruthy();
    expect(m.pic?.linkId).toBe(m.snd?.linkId);
    expect(m.pic?.linkId).not.toBe('take');
    expect(m.created).toEqual([m.pic?.id, m.snd?.id]);
    // Every frame of it shows the frame of the same number inside.
    for (let f = 0; f < 80; f++) expect(innerFrameAt(m.pic as Clip, f, m.q)).toBe(40 + f);
    // The halves are the last edits, after the tracks they go on and the clips they replace.
    expect(m.edits.slice(-2).map((e) => e.op)).toEqual(['addClip', 'addClip']);
  });

  it('has a picture only when a chosen clip draws, and a sound only when one sounds', () => {
    const p = scene();
    const silent = make(p, ['title']);
    expect(silent.created).toHaveLength(1);
    expect(silent.pic).toMatchObject({ type: 'video', linkId: null, start: 60, duration: 60 });
    expect(silent.snd).toBeUndefined();

    const unlinked = applyEdits(p, [{ op: 'updateClip', id: 'sound', patch: { linkId: null } }]);
    const blind = make(unlinked, ['sound']);
    expect(blind.created).toHaveLength(1);
    expect(blind.snd).toMatchObject({ type: 'audio', linkId: null, start: 40, duration: 50 });
    expect(blind.pic).toBeUndefined();
    expect(tracksOf(viewOf(blind.q, blind.seq)).video).toEqual([]);
  });

  describe('the track of the picture', () => {
    it('is the lowest track a chosen clip was on', () => {
      const m = make(scene(), ['shot', 'title']);
      expect(m.pic?.trackId).toBe('v1');
      expect(editsOf(m.edits, 'addTrack').every((e) => e.track.seq === m.seq)).toBe(true);
    });

    it('is the next one up when the lowest holds another clip over those frames', () => {
      // Frames 40 to 120 are spanned. A clip that is not chosen lies on V1 from 100.
      const p = put(scene(), clip('other', 'video', 'v1', 100, 50));
      const m = make(p, ['shot', 'title']);
      expect(m.pic?.trackId).toBe('v2');
      expect(m.q.clips.other).toBe(p.clips.other);
      // One that only touches the span is not in the way.
      const beside = put(
        scene(),
        clip('other', 'video', 'v1', 120, 50),
        clip('before', 'video', 'v1', 0, 40),
      );
      expect(make(beside, ['shot', 'title']).pic?.trackId).toBe('v1');
    });

    it('is not a hidden track', () => {
      const m = make(scene({ v1: { hidden: true } }), ['shot', 'title']);
      expect(m.pic?.trackId).toBe('v2');
    });

    it('is a new track directly above the highest one when none of them will do', () => {
      // V1 is hidden and V2 holds another clip in the span. V3 lies above with order 2.
      const p = put(scene({ v1: { hidden: true } }), clip('other', 'text', 'v2', 40, 10));
      const m = make(p, ['shot', 'title']);
      const outer = editsOf(m.edits, 'addTrack')
        .map((e) => e.track)
        .filter((t) => t.seq === MAIN);
      expect(outer).toHaveLength(1);
      expect(outer[0]).toMatchObject({ kind: 'video', order: 1.5, hidden: false, locked: false, name: '' });
      expect(m.pic?.trackId).toBe(outer[0].id);
      expect(tracksOf(m.q).video.map((t) => t.id)).toEqual(['v1', 'v2', outer[0].id, 'v3']);
      // The track comes before the clip that goes on it.
      const at = (e: Edit): number => m.edits.indexOf(e);
      expect(at(editsOf(m.edits, 'addTrack').find((e) => e.track.id === outer[0].id) as Edit)).toBeLessThan(
        at(editsOf(m.edits, 'addClip')[0]),
      );
    });

    it('is a new track on top when the highest one is the top track', () => {
      const p = put(
        stage(),
        clip('top', 'video', 'v3', 0, 50),
        clip('other', 'video', 'v3', 60, 10),
        clip('held', 'video', 'v3', 50, 10),
      );
      const m = make(p, ['top', 'other']);
      const outer = editsOf(m.edits, 'addTrack')
        .map((e) => e.track)
        .filter((t) => t.seq === MAIN);
      expect(outer).toMatchObject([{ kind: 'video', order: 3 }]);
      expect(m.pic?.trackId).toBe(outer[0].id);
    });
  });

  describe('the track of the sound', () => {
    const shaped: Partial<Track> = {
      volume: -6,
      pan: 0.3,
      muted: true,
      eq: { ...DEFAULT_EQ, enabled: true, low: 4 },
      compressor: { ...DEFAULT_COMPRESSOR, enabled: true },
    };

    it('is the track the sound was on, when that is one track with nothing else there', () => {
      const p = scene({ a1: shaped });
      const m = make(p, ['shot']);
      expect(m.snd?.trackId).toBe('a1');
      // The outer track goes on shaping the sound, so the one inside leaves it alone.
      const [inside] = tracksOf(viewOf(m.q, m.seq)).audio;
      expect(mix(inside)).toEqual(PLAIN);
      expect(mix(m.q.tracks.a1)).toEqual(mix(p.tracks.a1));
      expect(editsOf(m.edits, 'updateTrack')).toEqual([]);
      expect(editsOf(m.edits, 'addTrack').every((e) => e.track.seq === m.seq)).toBe(true);
    });

    it('is a new plain track when another clip lies on every track over those frames', () => {
      const p = put(
        scene({ a1: shaped }),
        clip('music', 'audio', 'a1', 0, 45),
        clip('birds', 'audio', 'a2', 89, 60),
      );
      const m = make(p, ['shot']);
      const [inside] = tracksOf(viewOf(m.q, m.seq)).audio;
      // The sound was shaped by A1 and still is: by the copy of its settings inside.
      expect(mix(inside)).toEqual(mix(p.tracks.a1));
      const outer = m.q.tracks[m.snd?.trackId as string];
      expect(outer.id).not.toBe('a1');
      expect(outer).toMatchObject({ kind: 'audio', seq: MAIN, order: 2, solo: false, locked: false });
      expect(mix(outer)).toEqual(PLAIN);
      expect(tracksOf(m.q).audio.map((t) => t.id)).toEqual(['a1', 'a2', outer.id]);
      expect(m.q.clips.music).toBe(p.clips.music);
    });

    it('is another plain track with room for it before a new one is made, which would be out of sight', () => {
      const home = (tracks: Parameters<typeof scene>[0], ...more: Clip[]): string => {
        // The film before it on the same track reaches into the frames of the compound clip.
        const p = put(scene({ a1: shaped, ...tracks }), clip('music', 'audio', 'a1', 0, 45), ...more);
        const m = make(p, ['shot']);
        const id = m.snd?.trackId as string;
        const added = editsOf(m.edits, 'addTrack').filter((e) => e.track.seq === MAIN);
        expect(added.map((e) => e.track.id)).toEqual(id in p.tracks ? [] : [id]);
        expect(mix(m.q.tracks[id])).toEqual(PLAIN);
        expect(tracksOf(viewOf(m.q, m.seq)).audio.map(mix)).toEqual([mix(p.tracks.a1)]);
        return id;
      };
      expect(home({})).toBe('a2');
      expect(home({}, clip('birds', 'audio', 'a2', 0, 40), clip('wind', 'audio', 'a2', 90, 60))).toBe('a2');
      // Not a track that would change the sound, one that nothing may be put on, or one that alone
      // is heard while the sound was not.
      for (const patch of [{ volume: 3 }, { muted: true }, { locked: true }, { solo: true }])
        expect(['a1', 'a2']).not.toContain(home({ a2: patch }));
    });

    it('is a new plain track when the sound was on several tracks, each of which keeps its settings inside', () => {
      const p = put(
        scene({ a1: shaped, a2: { volume: 3, pan: -1 } }),
        clip('music', 'audio', 'a2', 30, 100, { name: 'Music' }),
      );
      const m = make(p, ['shot', 'music']);
      const inside = tracksOf(viewOf(m.q, m.seq)).audio;
      expect(inside.map(mix)).toEqual([mix(p.tracks.a1), mix(p.tracks.a2)]);
      expect(m.q.sequences[m.seq].clips.sound.trackId).toBe(inside[0].id);
      expect(m.q.sequences[m.seq].clips.music.trackId).toBe(inside[1].id);
      const outer = m.q.tracks[m.snd?.trackId as string];
      expect(['a1', 'a2']).not.toContain(outer.id);
      expect(mix(outer)).toEqual(PLAIN);
      expect(m.snd).toMatchObject({ start: 30, duration: 100 });
    });

    it('is the first plain track the sound was on that has the room, when it was on several: no sound goes out of sight', () => {
      const two = (tracks: Parameters<typeof scene>[0] = {}, ...more: Clip[]): Project =>
        put(scene(tracks), clip('music', 'audio', 'a2', 30, 100, { name: 'Music' }), ...more);
      const home = (p: Project): string => {
        const m = make(p, ['shot', 'music']);
        const id = m.snd?.trackId as string;
        const added = editsOf(m.edits, 'addTrack').filter((e) => e.track.seq === MAIN);
        // A track is added for it only when it goes on neither of the two.
        expect(added.map((e) => e.track.id)).toEqual(id in p.tracks ? [] : [id]);
        expect(mix(m.q.tracks[id])).toEqual(PLAIN);
        // Inside, each sound keeps the settings of the track it was on.
        const inside = tracksOf(viewOf(m.q, m.seq)).audio;
        expect(inside.map(mix)).toEqual([mix(p.tracks.a1), mix(p.tracks.a2)]);
        return id;
      };
      expect(home(two())).toBe('a1');
      // Not where the sound would be shaped, or silenced, a second time.
      expect(home(two({ a1: { volume: -6 } }))).toBe('a2');
      expect(home(two({ a1: { muted: true } }))).toBe('a2');
      expect(['a1', 'a2']).not.toContain(home(two({ a1: { pan: 0.3 }, a2: { muted: true } })));
      // Nor where something else lies over any of the frames the compound clip spans.
      expect(home(two({}, clip('birds', 'audio', 'a1', 100, 60)))).toBe('a2');
      const both = [clip('birds', 'audio', 'a1', 0, 31), clip('wind', 'audio', 'a2', 0, 30)];
      expect(home(two({}, ...both))).toBe('a2');
      expect(['a1', 'a2']).not.toContain(home(two({ a2: { volume: 3 } }, ...both)));
    });

    it('leaves every sound going through the same settings as before, whichever way it went', () => {
      const cases: [Project, string[]][] = [
        [scene({ a1: shaped }), ['shot']],
        [put(scene({ a1: shaped }), clip('music', 'audio', 'a1', 0, 45)), ['shot']],
        [
          put(scene({ a1: shaped, a2: { volume: 3 } }), clip('music', 'audio', 'a2', 30, 100)),
          ['shot', 'music'],
        ],
        [put(scene({ a1: shaped }), clip('music', 'audio', 'a2', 30, 100)), ['shot', 'music']],
        [put(scene({ a2: { volume: 3 } }), clip('music', 'audio', 'a2', 30, 100)), ['shot', 'music']],
      ];
      for (const [p, ids] of cases) {
        const m = make(p, ids);
        const outer = mix(m.q.tracks[m.snd?.trackId as string]);
        for (const c of Object.values(m.q.sequences[m.seq].clips)) {
          if (c.type !== 'audio') continue;
          const inner = mix(m.q.sequences[m.seq].tracks[c.trackId]);
          const was = mix(p.tracks[p.clips[c.id].trackId]);
          // Of the two tracks it now passes, one is plain and the other is as its track was.
          expect([inner, outer]).toContainEqual(PLAIN);
          expect([inner, outer]).toContainEqual(was);
        }
      }
    });
  });

  it('leaves the clips that were not chosen where they are', () => {
    const p = put(
      scene(),
      clip('under', 'video', 'v1', 90, 30),
      clip('over', 'shape', 'v3', 50, 20),
      clip('music', 'audio', 'a2', 0, 200),
    );
    const m = make(p, ['shot', 'title']);
    for (const id of ['under', 'over', 'music']) expect(m.q.clips[id]).toBe(p.clips[id]);
    expect(Object.keys(m.q.clips).sort()).toEqual([...m.created, 'music', 'over', 'under'].sort());
  });

  describe('a transition across a cut between a chosen clip and one that is not', () => {
    const dissolve = makeTransition('dissolve', 12);
    /** Two shots that touch at frame 100 on V1 with a dissolve across the cut, and a title above. */
    const cutScene = (): Project =>
      put(
        stage(),
        clip('out', 'video', 'v1', 50, 50, { name: 'Leaving' }),
        clip('in', 'video', 'v1', 100, 50, { name: 'Arriving', transIn: dissolve }),
        clip('title', 'text', 'v2', 100, 30, { name: 'Title' }),
      );
    const cutIn =
      'Cannot make a compound clip: the transition between “Leaving” and “Arriving” would be cut in two. Select both clips or remove the transition.';

    it('moves to the compound clip when the clip coming in is the chosen one and the picture begins on that cut', () => {
      const p = cutScene();
      const m = make(p, ['in', 'title']);
      expect(m.pic).toMatchObject({ trackId: 'v1', start: 100, transIn: dissolve });
      // The clip gives it up: the one thing besides its track that is written on a chosen clip.
      const patches = Object.fromEntries(editsOf(m.edits, 'updateClip').map((e) => [e.id, e.patch]));
      expect(Object.keys(patches.in).sort()).toEqual(['trackId', 'transIn']);
      expect(patches.in.transIn).toBeNull();
      expect(Object.keys(patches.title)).toEqual(['trackId']);
      expect(m.q.sequences[m.seq].clips.in.transIn).toBeNull();
      expect(m.notes).toEqual([NOTE_EDGE_TRANSITION]);
      expect(m.notes).toEqual(['The transition at the edge of the compound clip holds its edge frame.']);
      // It still runs across the cut, now into the compound clip.
      const [layer] = resolveFrame(m.q, 99).layers;
      expect(layer).toMatchObject({ kind: 'transition', transition: dissolve });
      if (layer.kind !== 'transition') throw new Error('no transition');
      expect([layer.a?.clip.id, layer.b?.clip.id]).toEqual(['out', m.pic?.id]);
    });

    it('stays on the clip after the compound clip when the clip going out is the chosen one and the picture ends on that cut', () => {
      const p = cutScene();
      const m = make(p, ['out']);
      expect(m.pic).toMatchObject({ trackId: 'v1', start: 50, duration: 50, transIn: null, transOut: null });
      expect(editsOf(m.edits, 'updateClip')).toEqual([
        { op: 'updateClip', id: 'out', patch: { trackId: m.q.sequences[m.seq].clips.out.trackId } },
      ]);
      expect(m.q.clips.in).toBe(p.clips.in);
      expect(m.notes).toEqual([NOTE_EDGE_TRANSITION]);
      const [layer] = resolveFrame(m.q, 101).layers;
      if (layer.kind !== 'transition') throw new Error('no transition');
      expect([layer.a?.clip.id, layer.b?.clip.id]).toEqual([m.pic?.id, 'in']);
    });

    it('is a reason to refuse when the picture does not begin on that cut', () => {
      // A chosen clip on V2 begins earlier, so the compound clip begins before the cut.
      const p = put(cutScene(), clip('early', 'text', 'v2', 70, 20));
      expect(refusal(makeCompound(p, ['in', 'early'], { now: NOW }))).toBe(cutIn);
    });

    it('is a reason to refuse when the picture does not end on that cut', () => {
      const p = put(cutScene(), clip('long', 'text', 'v3', 60, 80));
      expect(refusal(makeCompound(p, ['out', 'long'], { now: NOW }))).toBe(cutIn);
    });

    it('is a reason to refuse when the picture goes on another track', () => {
      // V1 holds a clip that is not chosen later in the span, so the picture goes on V2.
      const p = put(cutScene(), clip('later', 'video', 'v1', 160, 20), clip('long', 'text', 'v2', 130, 60));
      expect(refusal(makeCompound(p, ['in', 'title', 'long'], { now: NOW }))).toBe(cutIn);
      // And a cut on a hidden track has no compound clip to hold on to.
      const hidden = applyEdits(cutScene(), [{ op: 'updateTrack', id: 'v1', patch: { hidden: true } }]);
      expect(refusal(makeCompound(hidden, ['in', 'title'], { now: NOW }))).toBe(cutIn);
    });

    it('names clips without a name by what they are, and compound clips by their sequence', () => {
      const p = put(
        stage(),
        clip('out', 'video', 'v1', 50, 50),
        clip('in', 'solid', 'v1', 100, 50, { transIn: dissolve }),
        clip('long', 'text', 'v2', 60, 80, { name: 'Long' }),
      );
      expect(refusal(makeCompound(p, ['out', 'long'], { now: NOW }))).toBe(
        'Cannot make a compound clip: the transition between “video” and “solid” would be cut in two. Select both clips or remove the transition.',
      );
      // The clip going out is a compound clip called "Opening".
      const m = make(put(p, clip('far', 'video', 'v3', 400, 10)), ['out'], 'Opening');
      const q = put(m.q, clip('wide', 'text', 'v3', 80, 40, { name: 'Wide' }));
      expect(refusal(makeCompound(q, [m.pic?.id as string, 'wide'], { now: NOW }))).toContain(
        'between “Opening” and “solid”',
      );
    });

    it('names titles by what they say: most have no name but “Text”', () => {
      const says = (content: string): Partial<Clip> => ({ name: 'Text', text: { ...DEFAULT_TEXT, content } });
      const cut = (from: string, into: string): string =>
        refusal(
          makeCompound(
            put(
              stage(),
              clip('out', 'text', 'v1', 50, 50, says(from)),
              clip('in', 'text', 'v1', 100, 50, { ...says(into), transIn: dissolve }),
              clip('long', 'solid', 'v2', 60, 80),
            ),
            ['out', 'long'],
            { now: NOW },
          ),
        );
      expect(cut('WINTER', ' by\n  hand ')).toContain('between “WINTER” and “by hand”');
      expect(cut('A title that goes on for longer than anyone reads', '😀'.repeat(33))).toContain(
        `between “A title that goes on for longer…” and “${'😀'.repeat(32)}…”`,
      );
      // One that just fits is said in full.
      expect(cut('Thirty-two letters, not one more', 'x')).toContain(
        'between “Thirty-two letters, not one more” and “x”',
      );
      // One that says nothing is called what it is called elsewhere.
      expect(cut(' ', 'x')).toContain('between “Text” and “x”');
    });

    it('goes inside as it is when both clips are chosen', () => {
      const p = cutScene();
      const m = make(p, ['out', 'in']);
      expect(m.notes).toEqual([]);
      expect(m.pic).toMatchObject({ transIn: null, transOut: null });
      expect(m.q.sequences[m.seq].clips.in.transIn).toEqual(dissolve);
      for (const e of editsOf(m.edits, 'updateClip')) expect(Object.keys(e.patch)).toEqual(['trackId']);
    });

    it('is no such thing when it runs from or to nothing, or is a fade: those go inside unchanged', () => {
      const p = put(
        stage(),
        clip('lone', 'video', 'v1', 50, 50, { transIn: dissolve, transOut: dissolve, fadeIn: 5 }),
        clip('sound', 'audio', 'a1', 50, 50, { fadeIn: 10, fadeOut: 10 }),
        // Not touching: ten frames of nothing between the two.
        clip('next', 'video', 'v1', 110, 50, { transIn: dissolve }),
      );
      const m = make(p, ['lone', 'sound']);
      expect(m.notes).toEqual([]);
      expect(m.q.sequences[m.seq].clips.lone).toMatchObject({ transIn: dissolve, transOut: dissolve });
      expect(m.q.sequences[m.seq].clips.sound).toMatchObject({ fadeIn: 10, fadeOut: 10 });
      expect(m.pic).toMatchObject({ transIn: null, transOut: null, fadeIn: 0 });
      // A disabled clip takes no part in a transition, so there is none to cut here either.
      const off = put(
        stage(),
        clip('out', 'video', 'v1', 50, 50, { enabled: false }),
        clip('in', 'video', 'v1', 100, 50, { transIn: dissolve }),
      );
      expect(make(off, ['in']).notes).toEqual([]);
    });

    it('keeps a clip that fades in from nothing fading in from nothing: the picture does not go before it', () => {
      // Chosen: a short shot on V1 and a longer title on V2, frames 50 to 100. On V1 a clip that is
      // not chosen begins at 100 with a dissolve from nothing. With the compound clip on V1 it
      // would dissolve out of the compound clip.
      const p = put(
        stage(),
        clip('short', 'video', 'v1', 50, 30),
        clip('long', 'text', 'v2', 50, 50),
        clip('after', 'video', 'v1', 100, 50, { transIn: dissolve }),
      );
      const before = resolveFrame(p, 100).layers[0];
      const m = make(p, ['short', 'long']);
      expect(m.pic?.trackId).toBe('v2');
      const after = resolveFrame(m.q, 100).layers[0];
      expect(after).toEqual(before);
      if (after.kind !== 'transition') throw new Error('no transition');
      expect(after.a).toBeNull();
    });
  });

  describe('what it says afterwards', () => {
    it('is nothing for plain clips', () => {
      expect(make(scene(), ['shot', 'title']).notes).toEqual([]);
    });

    it('is that adjustment layers and blend modes inside act on the contents only', () => {
      const sentence =
        'Adjustment layers and blend modes inside a compound clip act only on its own contents.';
      expect(NOTE_OWN_CONTENTS).toBe(sentence);
      const look = put(scene(), clip('look', 'adjustment', 'v3', 40, 80));
      expect(make(look, ['shot', 'title', 'look']).notes).toEqual([sentence]);
      const lit = put(scene(), clip('light', 'video', 'v3', 40, 80, { blend: 'screen' }));
      expect(make(lit, ['shot', 'title', 'light']).notes).toEqual([sentence]);
      // One that stays outside is no reason to say so.
      expect(make(look, ['shot']).notes).toEqual([]);
    });

    it('is that a clip lay between the chosen ones, when one that was not chosen did', () => {
      const p = put(scene(), clip('top', 'shape', 'v3', 40, 80, { name: 'Frame' }));
      // V1 and V3 are chosen. The title on V2 lies between them, over the same frames.
      const m = make(p, ['shot', 'top']);
      expect(m.notes).toEqual(['“Title” was between the selected clips; check the stacking order.']);
      // Outside the frames they span it is between nothing.
      const away = applyEdits(p, [{ op: 'updateClip', id: 'title', patch: { start: 500 } }]);
      expect(make(away, ['shot', 'top']).notes).toEqual([]);
      // Above all of them, or below, it stays where it was in the stack.
      expect(make(p, ['shot', 'title']).notes).toEqual([]);
      expect(make(p, ['title', 'top']).notes).toEqual([]);
      // A hidden track shows nothing to get between.
      const hidden = applyEdits(p, [{ op: 'updateTrack', id: 'v2', patch: { hidden: true } }]);
      expect(make(hidden, ['shot', 'top']).notes).toEqual([]);
    });

    it('is all of it at once', () => {
      const dissolve = makeTransition('dissolve', 12);
      const p = put(
        stage(),
        clip('out', 'video', 'v1', 50, 50),
        clip('in', 'video', 'v1', 100, 50, { transIn: dissolve }),
        clip('mid', 'text', 'v2', 100, 50, { name: 'Middle' }),
        clip('look', 'adjustment', 'v3', 100, 50),
      );
      expect(make(p, ['in', 'look']).notes).toEqual([
        NOTE_OWN_CONTENTS,
        '“Middle” was between the selected clips; check the stacking order.',
        NOTE_EDGE_TRANSITION,
      ]);
    });
  });

  it('is one list of edits that gives the same project from every view', () => {
    const p = scene();
    const r = done(makeCompound(p, ['shot', 'title'], { now: NOW }));
    // The sequence first, then its tracks, then the clips that go onto them.
    const ops = r.edits.map((e) => e.op);
    expect(ops).toEqual([
      'addSequence',
      'addTrack',
      'addTrack',
      'addTrack',
      'updateClip',
      'updateClip',
      'updateClip',
      'addClip',
      'addClip',
    ]);
    const q = applyEdits(p, r.edits);
    wellFormed(q);
    expect(rootOf(viewOf(q, r.seq))).toBe(q);
    // Applied from inside another compound clip, the main timeline comes out the same.
    const other = make(put(p, clip('far', 'video', 'v3', 900, 10)), ['far']);
    const from = applyEdits(viewOf(other.q, other.seq), r.edits);
    expect(rootOf(from).clips).toEqual(applyEdits(other.q, r.edits).clips);
    expect(from.sequences[r.seq]).toEqual(applyEdits(other.q, r.edits).sequences[r.seq]);
  });

  it('works inside a compound clip: the new one is made in the sequence being edited', () => {
    const p = put(scene(), clip('extra', 'video', 'v3', 40, 80));
    const first = make(p, ['shot', 'title', 'extra']);
    const inside = viewOf(first.q, first.seq);
    // In there the shot and the title are chosen again. Other clips lie on both their tracks
    // over those frames, so the picture needs a track of its own, under the extra clip's track.
    const within = first.q.sequences[first.seq].clips;
    const crowded = put(
      inside,
      clip('block', 'video', within.shot.trackId, 100, 10),
      clip('block2', 'text', within.title.trackId, 40, 10),
    );
    const second = make(crowded, ['shot', 'title']);
    wellFormed(second.q);
    expect(second.q.seq).toBe(first.seq);
    expect(second.q.sequences[second.seq].name).toBe('Compound 2');
    // Its halves are clips of the sequence that was open, on tracks of that sequence.
    for (const id of second.created) expect(findClip(second.q, id)?.seq).toBe(first.seq);
    const tracks = editsOf(second.edits, 'addTrack').map((e) => e.track);
    expect(tracks.map((t) => t.seq).sort()).toEqual([second.seq, second.seq, second.seq, first.seq].sort());
    for (const t of tracks) expect(second.q.sequences[t.seq].tracks[t.id]).toBe(t);
    expect(tracksOf(second.q).video.map((t) => t.id)).toEqual([
      within.shot.trackId,
      within.title.trackId,
      second.pic?.trackId,
      within.extra.trackId,
    ]);
    // The sound stays on its track in there, which is free.
    expect(second.snd?.trackId).toBe(within.sound.trackId);
    expect(Object.keys(second.q.sequences[second.seq].clips).sort()).toEqual(['shot', 'sound', 'title']);
    // The main timeline was not touched.
    expect(second.q.sequences[MAIN]).toBe(first.q.sequences[MAIN]);
    expect(above(second.q, second.seq)).toBe(2);
    expect(below(second.q, first.seq)).toBe(1);
  });

  describe('how deep it can go', () => {
    it('makes one in a sequence three deep, and refuses in one four deep', () => {
      // main > s1 > s2 > s3 > s4: the deepest that can be.
      const p = ladder(MAX_NEST);
      const three = viewOf(p, 's3');
      // Its own clip, not the one that shows s4: the new sequence is then the fourth level.
      const m = make(three, ['own:s3']);
      expect(above(m.q, m.seq)).toBe(MAX_NEST);
      const four = viewOf(p, 's4');
      expect(above(p, 's4')).toBe(MAX_NEST);
      expect(refusal(makeCompound(four, ['own:s4'], { now: NOW }))).toBe(
        'Compound clips can be nested 4 deep at most.',
      );
    });

    it('counts the compound clips that go into the new one', () => {
      // On the main timeline: a clip that shows `a`, which goes two further down.
      const p = graph({ [MAIN]: ['a'], a: ['b'], b: ['c'], c: [] });
      expect(below(p, 'a')).toBe(2);
      // The new sequence holds `a`: it goes three down, and lies one deep. Four in all.
      const m = make(p, ['main>a']);
      expect(below(m.q, m.seq)).toBe(3);
      expect(above(m.q, 'c')).toBe(MAX_NEST);
      // One more level under `c`, and it would be five.
      const deeper = graph({ [MAIN]: ['a'], a: ['b'], b: ['c'], c: ['d'], d: [] });
      expect(refusal(makeCompound(deeper, ['main>a'], { now: NOW }))).toBe(NEST_DEEP);
      // The same clip inside `x`, one level down: now it is one too many already.
      const lower = graph({ [MAIN]: ['x'], x: ['a'], a: ['b'], b: ['c'], c: [] });
      expect(refusal(makeCompound(viewOf(lower, 'x'), ['x>a'], { now: NOW }))).toBe(NEST_DEEP);
      // Ordinary clips beside it change nothing.
      expect(make(p, ['main>a', 'own:main']).created).toHaveLength(1);
    });
  });
});
