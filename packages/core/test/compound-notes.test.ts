import { describe, expect, it } from 'vitest';
import { DEFAULT_COMPRESSOR, DEFAULT_EQ, NOTE_SOLO, applyEdits, viewOf } from '../src';
import type { Clip, Project, Track } from '../src';
import { apart, clip, make, put, stage } from './compound-helpers';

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
   * Its sound is on a new plain track, which is then given `settings`. Taken apart, the music
   * comes out on that track and the voice on a new one with the minus six it had inside.
   */
  function taken(settings: Partial<Track>): { notes: string[]; q: Project; name: string; snd: Clip } {
    const m = make(scene({ a1: { volume: -6 } }), ['shot', 'music']);
    const snd = m.snd as Clip;
    const set = applyEdits(m.q, [{ op: 'updateTrack', id: snd.trackId, patch: settings }]);
    const r = apart(set, snd.id);
    return { notes: r.notes, q: r.q, name: 'A3', snd };
  }
  const sentence = 'The settings of track A3 no longer shape the sound that moved to new tracks.';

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
    expect(r.notes).toEqual([sentence]);
    // Whichever half is named.
    expect(apart(set, (m.pic as Clip).id).notes).toEqual([sentence]);
  });

  it('says nothing while the track is neutral: plain, muted, or with an EQ or a compressor that is off', () => {
    expect(taken({}).notes).toEqual([]);
    // What was silent stays silent: the new tracks are muted with it.
    expect(taken({ muted: true }).notes).toEqual([]);
    expect(taken({ solo: true }).notes).toEqual([]);
    expect(taken({ eq: { ...DEFAULT_EQ, enabled: false, low: 4 } }).notes).toEqual([]);
    expect(taken({ compressor: { ...DEFAULT_COMPRESSOR, enabled: false } }).notes).toEqual([]);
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
    expect(apart(set, (m.pic as Clip).id).notes).toEqual([]);
  });
});
