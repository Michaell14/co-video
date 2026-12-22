import { describe, expect, it } from 'vitest';
import {
  DEFAULT_COMPRESSOR,
  DEFAULT_EQ,
  DEFAULT_TEXT,
  NOTE_ACTS_BELOW,
  NOTE_EDGES,
  NOTE_SOLO,
  NOTE_SOLO_INSIDE,
  NOTE_SOUND_LEFT,
  applyEdits,
  audioPlan,
  makeClip,
  makeTrack,
  makeTransition,
  resolveFrame,
  trimClips,
  viewOf,
} from '../src';
import type { Clip, Edit, ID, Project, Track } from '../src';
import { MEDIA, type Made, apart, clip, make, put, stage } from './compound-helpers';

/** A picture with its sound on A1, and music on A2, all over the same frames. */
const scene = (tracks: Parameters<typeof stage>[0] = {}): Project =>
  put(
    stage(tracks),
    clip('shot', 'video', 'v1', 0, 60, { linkId: 'take' }),
    clip('voice', 'audio', 'a1', 0, 60, { linkId: 'take' }),
    clip('music', 'audio', 'a2', 0, 60),
    clip('title', 'text', 'v2', 0, 60),
  );

describe('making a compound clip while a track is soloed', () => {
  const sentence = 'A track is soloed, so this may sound different until solo is off.';

  it('says so when sound goes into it, whichever sound track of the timeline is soloed', () => {
    expect(NOTE_SOLO).toBe(sentence);
    // The track the sound is on.
    expect(make(scene({ a1: { solo: true } }), ['shot']).notes).toEqual([sentence]);
    // Another one: the sound that goes inside was silenced by it, and inside nothing is soloed.
    expect(make(scene({ a2: { solo: true } }), ['shot']).notes).toEqual([sentence]);
    expect(make(scene({ a2: { solo: true } }), ['voice']).notes).toEqual([sentence]);
    // Once, however many are soloed and however many sound clips go in.
    expect(make(scene({ a1: { solo: true }, a2: { solo: true } }), ['shot', 'music']).notes).toEqual([
      sentence,
    ]);
  });

  it('says nothing when no sound goes into it, or when nothing is soloed', () => {
    expect(make(scene({ a1: { solo: true } }), ['title']).notes).toEqual([]);
    expect(make(scene(), ['shot', 'music']).notes).toEqual([]);
    // Solo of a picture track is not a way of listening.
    expect(make(scene({ v2: { solo: true } }), ['shot']).notes).toEqual([]);
    // A muted track is part of the mix, and is carried inside.
    expect(make(scene({ a2: { muted: true } }), ['shot', 'music']).notes).toEqual([]);
  });

  it('goes by the timeline the compound clip is made on', () => {
    // Made inside a compound clip: a solo on the main timeline is none of its business there.
    const outer = make(scene({ a1: { solo: true } }), ['shot', 'music']);
    expect(outer.notes).toEqual([sentence]);
    const inside = viewOf(outer.q, outer.seq);
    expect(Object.values(inside.tracks).some((t) => t.solo)).toBe(false);
    expect(make(inside, ['shot']).notes).toEqual([]);
    // And one that is soloed in there counts.
    const soloed = applyEdits(inside, [
      { op: 'updateTrack', id: inside.clips.music.trackId, patch: { solo: true } },
    ]);
    expect(make(soloed, ['shot']).notes).toEqual([sentence]);
  });
});

describe('taking a compound clip apart whose sound is on a track with settings', () => {
  /**
   * A compound clip of the voice, from a track at minus six, and the music, from a plain track.
   * Its sound is on the plain track, which is then given `settings`. Taken apart, the music comes
   * out on that track and the voice on a new one with the minus six it had inside.
   */
  function taken(settings: Partial<Track>): { notes: string[]; q: Project; name: string; snd: Clip } {
    const m = make(scene({ a1: { volume: -6 } }), ['shot', 'music']);
    const snd = m.snd as Clip;
    const set = applyEdits(m.q, [{ op: 'updateTrack', id: snd.trackId, patch: settings }]);
    const r = apart(set, snd.id);
    return { notes: r.notes, q: r.q, name: 'A2', snd };
  }
  /** Said of the track that the sound of the compound clip is on. */
  const said = (track: string): string =>
    `The settings of track ${track} no longer shape the sound that moved to new tracks.`;
  const sentence = said('A2');

  it('says that the track no longer shapes what went to new tracks: for a fader, a pan, an EQ, a compressor', () => {
    expect(taken({ volume: -3 }).notes).toEqual([sentence]);
    expect(taken({ pan: 0.5 }).notes).toEqual([sentence]);
    expect(taken({ eq: { ...DEFAULT_EQ, enabled: true, low: 4 } }).notes).toEqual([sentence]);
    expect(taken({ compressor: { ...DEFAULT_COMPRESSOR, enabled: true } }).notes).toEqual([sentence]);
    // The voice did go to a track of its own, and the music stayed on the track with the settings.
    const { q, snd } = taken({ volume: -3 });
    const voice = Object.values(q.clips).find((c) => c.type === 'audio' && c.trackId !== snd.trackId) as Clip;
    expect(q.tracks[voice.trackId]).toMatchObject({ kind: 'audio', volume: -6 });
    expect(q.tracks[snd.trackId].volume).toBe(-3);
    expect(Object.values(q.clips).filter((c) => c.trackId === snd.trackId)).toHaveLength(1);
  });

  it('names the track as the person named it', () => {
    expect(taken({ volume: -3, name: 'Scene mix' }).notes).toEqual([
      'The settings of track Scene mix no longer shape the sound that moved to new tracks.',
    ]);
  });

  it('says it once, however many tracks are made', () => {
    // Voice and music both from tracks with settings: neither comes out on the track of the sound.
    const m = make(scene({ a1: { volume: -6 }, a2: { pan: -1 } }), ['shot', 'music']);
    const snd = m.snd as Clip;
    const set = applyEdits(m.q, [{ op: 'updateTrack', id: snd.trackId, patch: { volume: -3 } }]);
    const r = apart(set, snd.id);
    expect(r.edits.filter((e) => e.op === 'addTrack' && e.track.kind === 'audio')).toHaveLength(2);
    // With no plain track among the two, the sound was on a new one.
    expect(r.notes).toEqual([said('A3')]);
    // Whichever half is named.
    expect(apart(set, (m.pic as Clip).id).notes).toEqual([said('A3')]);
  });

  it('says nothing while the track is neutral: plain, muted, or with an EQ or a compressor that is off', () => {
    expect(taken({}).notes).toEqual([]);
    // What was silent stays silent: the new tracks are muted with it.
    expect(taken({ muted: true }).notes).toEqual([]);
    expect(taken({ eq: { ...DEFAULT_EQ, enabled: false, low: 4 } }).notes).toEqual([]);
    expect(taken({ compressor: { ...DEFAULT_COMPRESSOR, enabled: false } }).notes).toEqual([]);
  });

  it('says that solo is not on the new tracks, when it was on the track of the sound', () => {
    const { notes, q, snd } = taken({ solo: true });
    expect(notes).toEqual([NOTE_SOLO]);
    // The music stays on the soloed track, and the voice is silent for as long as that is so.
    expect(audioPlan(q).voices.map((v) => v.bus)).toEqual([snd.trackId]);
    // With another track soloed both were silent already, and are still.
    const m = make(scene({ a1: { volume: -6 } }), ['shot', 'music']);
    const other = applyEdits(m.q, [{ op: 'updateTrack', id: 'a1', patch: { solo: true } }]);
    expect(apart(other, (m.snd as Clip).id).notes).toEqual([]);
    // What cannot be heard, muted here or by itself, is no reason to say it.
    expect(taken({ solo: true, muted: true }).notes).toEqual([]);
    const solo = applyEdits(m.q, [{ op: 'updateTrack', id: (m.snd as Clip).trackId, patch: { solo: true } }]);
    const off = applyEdits(solo, [{ op: 'updateClip', id: (m.snd as Clip).id, patch: { audioMuted: true } }]);
    expect(apart(solo, (m.snd as Clip).id).notes).toContain(NOTE_SOLO);
    expect(apart(off, (m.snd as Clip).id).notes).not.toContain(NOTE_SOLO);
  });

  it('says that sounds are heard which a solo inside had left out', () => {
    const sentence = 'A track inside was soloed, so sounds that were silent before are heard now.';
    expect(NOTE_SOLO_INSIDE).toBe(sentence);
    const m = make(scene({ a1: { volume: -6 } }), ['shot', 'music']);
    const lane = (id: ID): ID => viewOf(m.q, m.seq).clips[id].trackId;
    const heard = (p: Project): number => audioPlan(p).voices.length;
    // Whichever is soloed, the one that goes onto the track of the sound or the one that gets its own.
    for (const id of ['voice', 'music']) {
      const soloed = applyEdits(m.q, [{ op: 'updateTrack', id: lane(id), patch: { solo: true } }]);
      const r = apart(soloed, (m.snd as Clip).id);
      expect([heard(soloed), heard(r.q)]).toEqual([1, 2]);
      expect(r.notes).toEqual([sentence]);
    }
    // Nothing is, where what the solo left out makes no sound.
    const quiet = applyEdits(m.q, [
      { op: 'updateTrack', id: lane('voice'), patch: { solo: true } },
      { op: 'updateClip', id: 'music', patch: { audioMuted: true } },
    ]);
    expect(apart(quiet, (m.snd as Clip).id).notes).toEqual([]);
    const all = applyEdits(
      m.q,
      ['voice', 'music'].map((id): Edit => ({ op: 'updateTrack', id: lane(id), patch: { solo: true } })),
    );
    expect(apart(all, (m.snd as Clip).id).notes).toEqual([]);
  });

  it('says nothing when all of the sound stays on the track', () => {
    // Made from one track: the track inside is plain, and the outer one goes on shaping the sound.
    const m = make(scene({ a1: { volume: -6, pan: 0.3 } }), ['shot']);
    const r = apart(m.q, (m.snd as Clip).id);
    expect(r.edits.filter((e) => e.op === 'addTrack')).toEqual([]);
    expect(r.notes).toEqual([]);
  });

  it('says nothing for a compound clip without sound, or one whose sound was deleted', () => {
    const silent = make(scene({ v1: { name: 'Plates' } }), ['title']);
    expect(apart(silent.q, (silent.pic as Clip).id).notes).toEqual([]);
    const m = make(scene({ a1: { volume: -6 } }), ['shot', 'music']);
    const snd = m.snd as Clip;
    const set = applyEdits(m.q, [
      { op: 'updateTrack', id: snd.trackId, patch: { volume: -3 } },
      { op: 'removeClip', id: snd.id },
    ]);
    // The track it was on has nothing to do with it any more. What was silent already is said.
    expect(apart(set, (m.pic as Clip).id).notes).toEqual([NOTE_SOUND_LEFT]);
  });
});

describe('taking a compound clip apart that was cut through a fade inside it', () => {
  const sentence = 'Fades and transitions cut by the edge of the compound clip were removed.';
  const dissolve = makeTransition('dissolve', 40);
  /** A compound clip of `clips`, which cover the frames 0 to 200, cut at its ends by `head` and `tail`. */
  function taken(clips: Clip[], head: number, tail: number): { notes: string[]; q: Project; p: Project } {
    const m = make(
      put(stage(), ...clips),
      clips.map((c) => c.id),
    );
    let p = applyEdits(m.q, trimClips(m.q, m.created, 'start', head));
    p = applyEdits(p, trimClips(p, m.created, 'end', -tail));
    const { notes, q } = apart(p, m.created[0]);
    return { notes, q, p };
  }

  it('says so once for a fade, a transition or a title’s animation that an edge runs through', () => {
    expect(NOTE_EDGES).toBe(sentence);
    const sound = clip('sound', 'audio', 'a1', 0, 200, { fadeIn: 60, fadeOut: 60 });
    expect(taken([sound], 20, 0).notes).toEqual([sentence]);
    expect(taken([sound], 0, 20).notes).toEqual([sentence]);
    expect(taken([sound], 20, 20).notes).toEqual([sentence]);
    const shot = clip('shot', 'video', 'v1', 0, 200, { transIn: dissolve, transOut: dissolve });
    expect(taken([shot], 20, 0).notes).toEqual([sentence]);
    expect(taken([shot], 0, 20).notes).toEqual([sentence]);
    expect(taken([shot, sound], 20, 20).notes).toEqual([sentence]);
    const text = DEFAULT_TEXT;
    const title = clip('title', 'text', 'v2', 0, 200, {
      text: {
        ...text,
        animIn: { ...text.animIn, type: 'fade', duration: 30 },
        animOut: { ...text.animOut, type: 'fade', duration: 30 },
      },
    });
    expect(taken([title], 20, 0).notes).toEqual([sentence]);
    expect(taken([title], 0, 20).notes).toEqual([sentence]);
  });

  it('says so for a dissolve between two clips inside that comes out shorter or not at all', () => {
    // From frame 80 to 120, with the cut at 100. It takes 40 frames of either clip.
    const one = clip('one', 'video', 'v1', 0, 100);
    const two = clip('two', 'video', 'v1', 100, 100, { transIn: dissolve });
    for (const [head, tail, said] of [
      [0, 0, false],
      [60, 0, false],
      [61, 0, true],
      [99, 0, true],
      [100, 0, true],
      [101, 0, true],
      [119, 0, true],
      [120, 0, false],
      [0, 60, false],
      [0, 61, true],
      [0, 99, true],
      [0, 100, true],
      [0, 119, true],
      [0, 120, false],
    ] as const) {
      const what = `cut by ${head} and ${tail}`;
      const { notes, q, p } = taken([one, two], head, tail);
      expect(notes, what).toEqual(said ? [sentence] : []);
      // What the note speaks of is what is there no more: no dissolve is left that has one side.
      const kinds = (x: Project): string[] =>
        Array.from({ length: 200 - head - tail }, (_, i) => {
          const layer = resolveFrame(x, head + i).layers[0];
          const at = layer.kind === 'clip' && layer.layer.inner ? layer.layer.inner.layers[0] : layer;
          return at.kind === 'clip' ? 'clip' : at.a && at.b ? 'both' : 'one side';
        });
      expect(kinds(q), what).not.toContain('one side');
      if (!said) expect(kinds(q), what).toEqual(kinds(p));
    }
  });

  it('says so for a fade that is longer than what is left of its clip', () => {
    // Cut at the other end of the clip, inside the fade or past it: it would be over too soon.
    const long = clip('long', 'audio', 'a1', 0, 200, { fadeIn: 60 });
    expect(taken([long], 0, 140).notes).toEqual([]);
    expect(taken([long], 0, 141).notes).toEqual([sentence]);
    expect(taken([{ ...long, fadeIn: 0, fadeOut: 60 }], 140, 0).notes).toEqual([]);
    expect(taken([{ ...long, fadeIn: 0, fadeOut: 60 }], 141, 0).notes).toEqual([sentence]);
    const shot = clip('shot', 'video', 'v1', 0, 200, { transIn: dissolve });
    expect(taken([shot], 0, 160).notes).toEqual([]);
    expect(taken([shot], 0, 161).notes).toEqual([sentence]);
    expect(taken([{ ...shot, transIn: null, transOut: dissolve }], 160, 0).notes).toEqual([]);
    expect(taken([{ ...shot, transIn: null, transOut: dissolve }], 161, 0).notes).toEqual([sentence]);
  });

  it('does not let a fade come up that the clip after it had stood in for', () => {
    // The first clip is set to fade out, but the second comes in through a transition from it.
    const one = clip('one', 'video', 'v1', 0, 100, { transOut: dissolve });
    const two = clip('two', 'video', 'v1', 100, 100, { transIn: makeTransition('dissolve', 1) });
    const { q, p, notes } = taken([one, two], 0, 100);
    expect(notes).toEqual([]);
    for (const x of [p, q]) {
      for (const frame of [50, 70, 99]) {
        const layer = resolveFrame(x, frame).layers[0];
        const at = layer.kind === 'clip' && layer.layer.inner ? layer.layer.inner.layers[0] : layer;
        expect(at.kind, `frame ${frame}`).toBe('clip');
      }
    }
  });

  it('says nothing when nothing was cut, or an edge runs beside the fade', () => {
    const sound = clip('sound', 'audio', 'a1', 0, 200, { fadeIn: 60, fadeOut: 30 });
    const shot = clip('shot', 'video', 'v1', 0, 200, { transIn: dissolve });
    expect(taken([sound, shot], 0, 0).notes).toEqual([]);
    // Cut where the fade is over: nothing of it was heard.
    expect(taken([sound], 60, 30).notes).toEqual([]);
    expect(taken([sound], 0, 30).notes).toEqual([]);
    expect(taken([shot], 40, 50).notes).toEqual([]);
    // A picture has no use for the fades of sound, and a transition is no longer than its clip.
    expect(taken([{ ...shot, transIn: null, fadeIn: 60, fadeOut: 60 }], 20, 20).notes).toEqual([]);
    const brief = clip('brief', 'video', 'v1', 0, 30, { transIn: dissolve });
    expect(taken([brief], 0, 0).notes).toEqual([]);
    expect(taken([{ ...brief, transIn: null, transOut: dissolve }], 0, 0).notes).toEqual([]);
    // How a title comes in ends at its frame 30, and is cut nowhere when the clip loses its end.
    const comesIn = { ...DEFAULT_TEXT, animIn: { ...DEFAULT_TEXT.animIn, type: 'fade', duration: 30 } };
    const heading = clip('heading', 'text', 'v2', 0, 200, { text: comesIn });
    expect(taken([heading], 0, 0).notes).toEqual([]);
    expect(taken([heading], 0, 190).notes).toEqual([]);
    expect(taken([heading], 30, 0).notes).toEqual([]);
    expect(taken([heading], 29, 0).notes).toEqual([sentence]);
    // The last frame of a title that is shown is the one before its animation begins.
    const text = { ...DEFAULT_TEXT, animOut: { ...DEFAULT_TEXT.animOut, type: 'fade', duration: 30 } };
    const title = clip('title', 'text', 'v2', 0, 200, { text });
    expect(taken([title], 0, 29).notes).toEqual([]);
    expect(taken([title], 0, 28).notes).not.toEqual([]);
    // Nothing is seen of what is on a hidden track, or heard of what is on a muted one.
    const m = make(put(stage({ v1: { hidden: true }, a1: { muted: true } }), shot, sound), ['shot', 'sound']);
    const cut = applyEdits(m.q, trimClips(m.q, m.created, 'start', 20));
    expect(apart(cut, m.created[0]).notes).toEqual([]);
    // Nor is there when the compound clip is switched off, or on such a track itself.
    const seen = make(put(stage(), shot, sound), ['shot', 'sound']);
    const pic = seen.pic as Clip;
    const snd = seen.snd as Clip;
    const short = applyEdits(seen.q, trimClips(seen.q, seen.created, 'start', 20));
    const after = (...edits: Edit[]): string[] => apart(applyEdits(short, edits), pic.id).notes;
    const off = (id: ID): Edit => ({ op: 'updateClip', id, patch: { enabled: false } });
    const track = (id: ID, patch: Partial<Track>): Edit => ({ op: 'updateTrack', id, patch });
    const [hide, mute] = [track(pic.trackId, { hidden: true }), track(snd.trackId, { muted: true })];
    const inner = Object.values(seen.q.sequences[pic.seqId as ID].tracks);
    const muteInside = track((inner.find((t) => t.kind === 'audio') as Track).id, { muted: true });
    expect(after()).toEqual([sentence]);
    expect(after(off(pic.id), off(snd.id))).toEqual([]);
    expect(after(hide, mute)).toEqual([]);
    expect(after(hide, muteInside)).toEqual([]);
    for (const edits of [[hide], [mute], [muteInside], [off(pic.id)], [off(snd.id)]])
      expect(after(...edits)).toEqual([sentence]);
    // A clip that is switched off is not seen, and neither is its fade.
    expect(taken([{ ...shot, enabled: false }, sound], 0, 30).notes).toEqual([]);
    expect(taken([{ ...shot, enabled: false }], 20, 0).notes).toEqual([]);
    expect(taken([clip('plain', 'video', 'v1', 0, 200)], 20, 20).notes).toEqual([]);
  });
});

describe('taking a compound clip apart beside a clip that touches it', () => {
  const dissolve = makeTransition('dissolve', 12);
  /** `inner` made into a compound clip on V1 at the frames 100 to 160, with `others` beside it, and taken apart. */
  function taken(inner: Partial<Clip>, others: Clip[], tracks: Record<string, Partial<Track>> = {}) {
    const p = put(stage(), clip('a', 'image', 'v1', 100, 60, { name: 'A', ...inner }));
    const m = make(p, ['a']);
    const q = put(
      applyEdits(
        m.q,
        Object.entries(tracks).map(([id, patch]) => ({ op: 'updateTrack' as const, id, patch })),
      ),
      ...others,
    );
    const r = apart(q, m.created[0]);
    return { ...r, before: q };
  }
  const before = clip('b', 'image', 'v1', 50, 50, { name: 'B' });
  const after = clip('c', 'image', 'v1', 160, 50, { name: 'C', transIn: dissolve });

  it('says that a fade from nothing at its start now comes out of the clip before', () => {
    const { q, notes, created } = taken({ transIn: dissolve }, [before]);
    expect(notes).toEqual(['The fade at the start of “A” now dissolves from “B”.']);
    // It is where it was, and that is what it does.
    expect(q.clips[created[0]]).toMatchObject({ trackId: 'v1', start: 100, duration: 60 });
    expect(resolveFrame(q, 98).layers[0]).toMatchObject({ kind: 'transition' });
  });

  it('says that the clip after it now comes in from the last clip inside', () => {
    expect(taken({}, [after]).notes).toEqual(['The fade at the start of “C” now dissolves from “A”.']);
    expect(taken({ transIn: dissolve }, [before, after]).notes).toEqual([
      'The fade at the start of “A” now dissolves from “B”.',
      'The fade at the start of “C” now dissolves from “A”.',
    ]);
  });

  it('says that the clip after it has nothing to come in from when no clip inside reaches it', () => {
    const p = put(stage(), clip('a', 'image', 'v1', 100, 60), clip('top', 'image', 'v2', 100, 80));
    const m = make(p, ['a', 'top']);
    const q = put(m.q, { ...after, start: 180 });
    const r = apart(q, m.created[0]);
    expect(r.notes).toEqual(['“C” now fades in from nothing.']);
    // It came in from the compound clip, and what does so now has one side.
    expect(resolveFrame(q, 180).layers[0]).toMatchObject({ kind: 'transition', a: {} });
    expect(resolveFrame(r.q, 180).layers[0]).toMatchObject({ kind: 'transition', a: null });
    // One that did not fade in, or did not touch the compound clip, is as it was.
    expect(apart(put(m.q, { ...after, start: 180, transIn: null }), m.created[0]).notes).toEqual([]);
    expect(apart(put(m.q, { ...after, start: 181 }), m.created[0]).notes).toEqual([]);
    expect(apart(put(m.q, { ...after, start: 180, enabled: false }), m.created[0]).notes).toEqual([]);
  });

  it('calls titles by what they say, whichever of the two they are', () => {
    const says = (content: string): Partial<Clip> => ({
      type: 'text',
      name: 'Text',
      text: { ...DEFAULT_TEXT, content },
    });
    const [dusk, dawn, night] = ['Dusk', 'Dawn', 'Night'].map(says);
    expect(
      taken({ ...dawn, transIn: dissolve }, [
        { ...before, ...dusk },
        { ...after, ...night },
      ]).notes,
    ).toEqual([
      'The fade at the start of “Dawn” now dissolves from “Dusk”.',
      'The fade at the start of “Night” now dissolves from “Dawn”.',
    ]);
    const p = put(stage(), clip('a', 'image', 'v1', 100, 60), clip('top', 'image', 'v2', 100, 80));
    const m = make(p, ['a', 'top']);
    const q = put(m.q, { ...after, ...night, start: 180 });
    expect(apart(q, m.created[0]).notes).toEqual(['“Night” now fades in from nothing.']);
  });

  it('says so of two linked compound clips beside one another as well', () => {
    const p = put(stage(), clip('a', 'image', 'v1', 100, 60, { name: 'A', transIn: dissolve }));
    const m = make(p, ['a']);
    const [pic] = m.created;
    const link = { op: 'updateClip', id: pic, patch: { linkId: 'both' } } as const;
    const q = put(applyEdits(m.q, [link]), { ...m.q.clips[pic], id: 'again', start: 160, linkId: 'both' });
    const r = apart(q, pic);
    expect(r.created).toHaveLength(2);
    expect(r.notes).toEqual(['The fade at the start of “A” now dissolves from “A”.']);
  });

  it('says nothing where the clips do not touch, nothing fades, or nothing is seen', () => {
    expect(taken({ transIn: dissolve }, [{ ...before, duration: 49 }]).notes).toEqual([]);
    expect(taken({ transIn: dissolve }, []).notes).toEqual([]);
    expect(taken({}, [before]).notes).toEqual([]);
    expect(taken({ transIn: dissolve }, [{ ...before, enabled: false }]).notes).toEqual([]);
    expect(taken({ transIn: dissolve }, [{ ...before, trackId: 'v2' }]).notes).toEqual([]);
    expect(taken({ transIn: dissolve }, [before], { v1: { hidden: true } }).notes).toEqual([]);
  });
});

describe('taking a compound clip apart that has a layer in it that acts on what is under it', () => {
  const sentence = 'Adjustment layers and blend modes that were inside now act on everything below them.';
  /** A still, and `init` over it, made into a compound clip on V2 and taken apart over `under`. */
  function notes(init: Partial<Clip>, under: Clip[], track: Partial<Track> = {}): string[] {
    const { type = 'solid', ...rest } = init;
    const p = put(
      stage({ v1: track }),
      clip('still', 'image', 'v2', 100, 60),
      clip('over', type, 'v3', 120, 20, rest),
    );
    const m = make(p, ['still', 'over']);
    return apart(put(m.q, ...under), m.created[0]).notes;
  }
  const below = clip('below', 'image', 'v1', 110, 11);

  it('says so when something else is under it', () => {
    expect(NOTE_ACTS_BELOW).toBe(sentence);
    expect(notes({ blend: 'screen' }, [below])).toEqual([sentence]);
    expect(notes({ type: 'adjustment' }, [below])).toEqual([sentence]);
  });

  it('says so when that is only under the frames a transition draws it on for', () => {
    // The frames 120 to 140 are its own; a dissolve of ten frames into the next one takes it on to 145.
    const p = put(
      stage(),
      clip('over', 'solid', 'v2', 120, 20, { blend: 'screen' }),
      clip('next', 'solid', 'v2', 140, 20, { transIn: makeTransition('dissolve', 10) }),
    );
    const m = make(p, ['over', 'next']);
    const at = (start: number): string[] =>
      apart(put(m.q, clip('below', 'image', 'v1', start, 9)), m.created[0]).notes;
    expect([at(110), at(144)]).toEqual([[], [sentence]]);
    expect(at(145)).toEqual([]);
    // And at its start, where a dissolve from the one before begins as much earlier.
    const q = put(
      stage(),
      clip('first', 'solid', 'v2', 100, 20),
      clip('over', 'solid', 'v2', 120, 20, { blend: 'screen', transIn: makeTransition('dissolve', 10) }),
    );
    const n = make(q, ['first', 'over']);
    const before = (start: number): string[] =>
      apart(put(n.q, clip('below', 'image', 'v1', start, 9)), n.created[0]).notes;
    expect([before(106), before(107)]).toEqual([[], [sentence]]);
  });

  it('says nothing when all it acts on is what it was there with', () => {
    expect(notes({ blend: 'screen' }, [])).toEqual([]);
    expect(notes({ blend: 'screen' }, [{ ...below, duration: 10 }])).toEqual([]);
    expect(notes({ blend: 'screen' }, [{ ...below, start: 140 }])).toEqual([]);
    expect(notes({ blend: 'screen' }, [{ ...below, enabled: false }])).toEqual([]);
    expect(notes({ blend: 'screen' }, [below], { hidden: true })).toEqual([]);
    expect(notes({ blend: 'screen', enabled: false }, [below])).toEqual([]);
    expect(notes({ opacity: 0.5 }, [below])).toEqual([]);
    // Over it is not under it.
    expect(notes({ blend: 'screen' }, [{ ...below, trackId: 'v3' }])).toEqual([]);
  });
});

describe('taking the picture of a compound clip apart that has no sound with it', () => {
  const sentence = 'The sound inside was not heard and stays behind.';
  /** The scene as a compound clip on whose timeline only the picture is left, and `change` made inside. */
  function picture(change: (inside: Project) => Edit[] = () => []): { p: Project; id: ID; m: Made } {
    const m = make(scene(), ['shot', 'music', 'title']);
    const p = applyEdits(m.q, [{ op: 'removeClip', id: (m.snd as Clip).id }, ...change(viewOf(m.q, m.seq))]);
    return { p, id: (m.pic as Clip).id, m };
  }

  it('says that the sound inside stays behind', () => {
    expect(NOTE_SOUND_LEFT).toBe(sentence);
    const { p, id } = picture();
    const r = apart(p, id);
    expect(r.notes).toEqual([sentence]);
    expect(r.created.every((x) => r.q.clips[x].type !== 'audio')).toBe(true);
  });

  it('says nothing of sound that would not be heard either', () => {
    const of = (change: (inside: Project) => Edit[]): string[] => {
      const { p, id } = picture(change);
      return apart(p, id).notes;
    };
    const both = (patch: Partial<Clip>) => (): Edit[] =>
      ['voice', 'music'].map((id) => ({ op: 'updateClip', id, patch }));
    expect(of(both({ audioMuted: true }))).toEqual([]);
    expect(of(both({ enabled: false }))).toEqual([]);
    expect(of(both({ assetId: null }))).toEqual([]);
    expect(of(both({ assetId: 'a file that is gone' }))).toEqual([]);
    expect(
      of((v) =>
        Object.values(v.tracks).map((t) => ({ op: 'updateTrack', id: t.id, patch: { muted: true } })),
      ),
    ).toEqual([]);
    expect(of(() => ['voice', 'music'].map((id) => ({ op: 'removeClip', id })))).toEqual([]);
    // One of the two is enough.
    expect(of(() => [{ op: 'removeClip', id: 'voice' }])).toEqual([sentence]);
  });

  it('goes by the frames the picture shows', () => {
    const { p, id } = picture(() => [
      { op: 'removeClip', id: 'voice' },
      { op: 'updateClip', id: 'music', patch: { duration: 20 } },
    ]);
    expect(apart(p, id).notes).toEqual([sentence]);
    const later = applyEdits(p, trimClips(p, [id], 'start', 20));
    expect(apart(later, id).notes).toEqual([]);
    const reaching = applyEdits(p, trimClips(p, [id], 'start', 19));
    expect(apart(reaching, id).notes).toEqual([sentence]);
  });

  it('finds sound in a compound clip inside', () => {
    const m = make(scene(), ['shot', 'music', 'title']);
    const outer = make(m.q, [m.created[0]]);
    const q = applyEdits(outer.q, [{ op: 'removeClip', id: (outer.snd as Clip).id }]);
    expect(apart(q, (outer.pic as Clip).id).notes).toEqual([sentence]);
  });

  /**
   * A picture of S over its frames 0 to 100, and sequences of sound put together by hand: for each
   * what sounds at once over its first 100 frames, each on a track of its own, a sequence or the
   * file. `later` is the file after those frames.
   */
  function sounds(sequences: Record<ID, ID[]>): string[] {
    const edits: Edit[] = [];
    for (const [seq, shows] of Object.entries(sequences)) {
      edits.push({ op: 'addSequence', sequence: { id: seq, name: seq, createdAt: 1 } });
      for (const [i, what] of shows.entries()) {
        const init = what === 'file' || what === 'later' ? { assetId: MEDIA.id } : { seqId: what };
        const place = { id: `${seq}-${i}`, start: what === 'later' ? 100 : 0, duration: 100 };
        edits.push(
          { op: 'addTrack', track: { ...makeTrack('audio', i), id: `${seq}-t${i}`, seq } },
          { op: 'addClip', clip: makeClip('audio', `${seq}-t${i}`, { ...place, ...init }) },
        );
      }
    }
    const pic = makeClip('video', 'v1', { id: 'pic', seqId: 'S', start: 0, duration: 100 });
    return apart(applyEdits(stage(), [...edits, { op: 'addClip', clip: pic }]), 'pic').notes;
  }

  it('finds sound inside along each way that leads to it', () => {
    // Through A it lies too deep to be heard, and one step less deep it is heard.
    const deep = { T: ['U'], U: ['W'], W: ['file'] };
    expect(sounds({ ...deep, S: ['A'], A: ['T'] })).toEqual([]);
    expect(sounds({ ...deep, S: ['T'] })).toEqual([sentence]);
    expect(sounds({ ...deep, S: ['A'], A: ['T', 'U'] })).toEqual([sentence]);
    expect(sounds({ ...deep, S: ['B'], B: ['A', 'U'], A: ['U'] })).toEqual([sentence]);
    expect(sounds({ ...deep, S: ['B'], B: ['A', 'T'], A: ['U', 'T'] })).toEqual([]);
    // Coming round to itself it is silent.
    expect(sounds({ S: ['T'], T: ['S'] })).toEqual([]);
    expect(sounds({ S: ['T', 'file'], T: ['S'] })).toEqual([sentence]);
    // The file lies outside the frames shown, here and further in.
    expect(sounds({ S: ['later'] })).toEqual([]);
    expect(sounds({ S: ['T'], T: ['later'] })).toEqual([]);
  });

  it('looks through a sequence once, however many ways lead to it', () => {
    // Followed one by one, the ways down to the innermost sequence are a hundred and sixty million.
    const row = (seq: ID): ID[] => Array.from({ length: 400 }, () => seq);
    const p = { S: ['A'], A: row('B'), B: row('C'), C: row('D').concat(row('D')), D: [] };
    const began = performance.now();
    expect(sounds(p)).toEqual([]);
    expect(performance.now() - began).toBeLessThan(10_000);
  });

  it('says nothing when the sound is there and only not linked', () => {
    const m = make(scene(), ['shot', 'music', 'title']);
    const q = applyEdits(
      m.q,
      m.created.map((id) => ({ op: 'updateClip' as const, id, patch: { linkId: null } })),
    );
    const r = apart(q, (m.pic as Clip).id);
    expect(r.created.every((x) => r.q.clips[x].type !== 'audio')).toBe(true);
    expect(r.notes).toEqual([]);
  });

  it('says nothing when sound and picture come out together', () => {
    const m = make(scene(), ['shot', 'music', 'title']);
    expect(apart(m.q, (m.pic as Clip).id).notes).toEqual([]);
  });
});
