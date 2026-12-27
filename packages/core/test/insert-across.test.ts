/** What becomes of the clips that lie across the frame something is put in at. */
import { describe, expect, it } from 'vitest';
import {
  applyEdits,
  clipEnd,
  clipsOnTrack,
  freezeFrame,
  insertedInto,
  makeClip,
  makeTrack,
  openGap,
  rippleTrim,
  setTransition,
  sourceTimeAt,
  splitClips,
} from '../src';
import type { Clip, ClipType, Edit, ID, Project } from '../src';
import { fixture, overlaps } from './helpers';

/** A clip as `name, track, start, end`, and what it is linked by. */
type Row = [name: string, trackId: ID, start: number, end: number, link?: string];

const TRACKS = { v1: 'video', v2: 'video', v3: 'video', a1: 'audio', a2: 'audio', a3: 'audio' } as const;
const typeOf = (name: string, trackId: ID): ClipType => {
  if (name === 'title') return 'text';
  if (name === 'still') return 'image';
  if (name === 'layer') return 'adjustment';
  return trackId[0] === 'a' ? 'audio' : 'video';
};

function film(...rows: Row[]): Project {
  const orders = { video: 0, audio: 0 };
  return applyEdits(fixture().p, [
    ...Object.entries(TRACKS).map(([id, kind]): Edit => ({
      op: 'addTrack',
      track: { ...makeTrack(kind, 10 + orders[kind]++), id },
    })),
    ...rows.map(([id, trackId, start, end, link]): Edit => {
      const init = { id, name: id, assetId: 'asset1', start, duration: end - start, sourceIn: start / 30 };
      return {
        op: 'addClip',
        clip: makeClip(typeOf(id, trackId), trackId, { ...init, linkId: link ?? null }),
      };
    }),
  ]);
}

const row = (p: Project, trackId: ID): string[] =>
  clipsOnTrack(p, trackId).map((c) => `${c.name} ${c.start}-${clipEnd(c)}`);

/** Room for 60 frames at `frame`, for something on `onto`, on all of the tracks but those `without`. */
function open(p: Project, frame: number, onto: ID[], without: ID[] = []): Project {
  const tracks = Object.keys(TRACKS).filter((id) => !without.includes(id));
  const after = applyEdits(p, openGap(p, tracks, frame, 60, onto));
  expect(overlaps(after)).toEqual([]);
  const frames = (q: Project) => Object.values(q.clips).reduce((sum, c) => sum + c.duration, 0);
  expect(frames(after)).toBe(frames(p));
  return after;
}

/** Two shots with their sound, cut at frame 120. */
const shots: Row[] = [
  ['one', 'v1', 0, 120, '1'],
  ['one-s', 'a1', 0, 120, '1'],
  ['two', 'v1', 120, 240, '2'],
  ['two-s', 'a1', 120, 240, '2'],
];

describe('room for something that is put in', () => {
  it('leaves everything whole that lies across a cut and is linked to nothing that is cut or moves', () => {
    const p = film(
      ...shots,
      ['title', 'v2', 100, 160],
      ['layer', 'v3', 0, 240],
      ['music', 'a2', 0, 240],
      ['noise', 'a3', 110, 130],
    );
    const after = open(p, 120, ['v1']);
    for (const id of ['title', 'layer', 'music', 'noise']) expect(after.clips[id]).toBe(p.clips[id]);
    expect(row(after, 'v1')).toEqual(['one 0-120', 'two 180-300']);
    expect(row(after, 'a1')).toEqual(['one-s 0-120', 'two-s 180-300']);
  });

  it('moves what comes after a clip that stayed, which can only get further away from it', () => {
    const p = film(...shots, ['music', 'a2', 0, 200], ['next', 'a2', 200, 300], ['still', 'v2', 200, 300]);
    const after = open(p, 60, ['v1']);
    expect(row(after, 'a2')).toEqual(['music 0-200', 'next 260-360']);
    expect(row(after, 'v2')).toEqual(['still 260-360']);
  });

  it('cuts a pair that is in the way, both halves at the same frame and in sync', () => {
    const p = film(...shots, ['music', 'a2', 0, 240]);
    const after = open(p, 60, ['v1']);
    expect(row(after, 'v1')).toEqual(['one 0-60', 'one 120-180', 'two 180-300']);
    expect(row(after, 'a1')).toEqual(['one-s 0-60', 'one-s 120-180', 'two-s 180-300']);
    expect(row(after, 'a2')).toEqual(['music 0-240']);
    const [, picture] = clipsOnTrack(after, 'v1');
    const [, sound] = clipsOnTrack(after, 'a1');
    expect(picture.linkId).toBe(sound.linkId);
    expect(picture.linkId).not.toBe('1');
    expect(sourceTimeAt(picture, 0, after)).toBeCloseTo(sourceTimeAt(sound, 0, after), 6);
  });

  it('cuts what lies on the track that is laid down on, whatever it is', () => {
    const p = film(...shots, ['title', 'v2', 100, 160], ['music', 'a2', 0, 240]);
    const after = open(p, 120, ['v2', 'a2']);
    expect(row(after, 'v2')).toEqual(['title 100-120', 'title 180-220']);
    expect(row(after, 'a2')).toEqual(['music 0-120', 'music 180-300']);
  });

  it('leaves a pair whole that lies across with both halves on other tracks', () => {
    const p = film(...shots, ['over', 'v2', 90, 150, '3'], ['over-s', 'a2', 90, 150, '3']);
    const after = open(p, 120, ['v1']);
    expect(after.clips.over).toBe(p.clips.over);
    expect(after.clips['over-s']).toBe(p.clips['over-s']);
    // One half of it is in the way: then both are cut.
    const parted = open(p, 120, ['v2']);
    expect(row(parted, 'v2')).toEqual(['over 90-120', 'over 180-210']);
    expect(row(parted, 'a2')).toEqual(['over-s 90-120', 'over-s 180-210']);
  });

  it('takes a sound along that begins before its picture, and leaves one that runs on after its own', () => {
    const [one, , two] = shots;
    const early = open(film(one, ['one-s', 'a1', 0, 100, '1'], two, ['two-s', 'a1', 100, 240, '2']), 120, [
      'v1',
    ]);
    expect(row(early, 'a1')).toEqual(['one-s 0-100', 'two-s 100-120', 'two-s 180-300']);
    expect(early.clips['two-s'].linkId).toBeNull();
    const late = open(film(one, ['one-s', 'a1', 0, 140, '1'], two, ['two-s', 'a1', 140, 240, '2']), 120, [
      'v1',
    ]);
    // Its picture is before the cut and does not move, so neither does the sound.
    expect(row(late, 'a1')).toEqual(['one-s 0-140', 'two-s 200-300']);
    expect(late.clips['one-s'].linkId).toBe('1');
  });

  it('cuts nothing on account of a partner on a track that does not take part', () => {
    const p = film(...shots, ['over', 'v2', 90, 150, '3'], ['over-s', 'a2', 130, 180, '3']);
    // The sound would move on, so the picture that lies across goes along with it.
    expect(row(open(p, 120, ['v1']), 'v2')).toEqual(['over 90-120', 'over 180-210']);
    // On a track that is left out it stays, and the picture with it.
    const after = open(p, 120, ['v1'], ['a2']);
    expect(after.clips.over).toBe(p.clips.over);
    expect(after.clips['over-s']).toBe(p.clips['over-s']);
  });

  /** Everything is cut at `frame`, as by S with nothing selected. */
  const cutAt = (p: Project, frame: number): Project =>
    applyEdits(p, splitClips(p, Object.keys(p.clips), frame).edits);
  /** The song is a file of nothing but sound, and the overlay one without any. */
  const songs = (...rows: Row[]): Project => {
    const p = film(...rows);
    const files = (['song', 'mute'] as const).map((id): Edit => {
      const [hasVideo, hasAudio] = [id === 'mute', id === 'song'];
      const kind = hasVideo ? 'video' : 'audio';
      return { op: 'addAsset', asset: { ...p.assets.asset1, id, kind, hasVideo, hasAudio } };
    });
    const uses = Object.values(p.clips).flatMap((c): Edit[] =>
      c.name === 'music' || c.name === 'mute'
        ? [{ op: 'updateClip', id: c.id, patch: { assetId: c.name === 'music' ? 'song' : 'mute' } }]
        : [],
    );
    return applyEdits(p, [...files, ...uses]);
  };

  describe('of what lies across in pieces', () => {
    it('leaves the pieces together, also when one of their cuts is at the place', () => {
      const p = songs(
        ...shots,
        ['music', 'a2', 0, 240],
        ['title', 'v2', 30, 200],
        ['still', 'v3', 10, 100],
        ['mute', 'v3', 100, 240],
      );
      const inPieces = cutAt(cutAt(p, 60), 180);
      const over = ['a2', 'v2', 'v3'].map((id) => row(inPieces, id));
      expect(over).toEqual([
        ['music 0-60', 'music 60-180', 'music 180-240'],
        ['title 30-60', 'title 60-180', 'title 180-200'],
        ['still 10-60', 'still 60-100', 'mute 100-180', 'mute 180-240'],
      ]);
      for (const frame of [60, 50, 70]) {
        const after = open(inPieces, frame, ['v1']);
        expect(row(after, 'v1').at(-1)).toBe('two 240-300');
        expect(['a2', 'v2'].map((id) => row(after, id))).toEqual(over.slice(0, 2));
        // The still and the film after it are two things, and the second began behind the place.
        expect(row(after, 'v3')).toEqual(['still 10-60', 'still 60-100', 'mute 160-240', 'mute 240-300']);
      }
      // On the track that something is laid down on they make room like any other.
      expect(row(open(inPieces, 60, ['a2']), 'a2')).toEqual(['music 0-60', 'music 120-240', 'music 240-300']);
    });

    it('leaves two pieces of a song together that have a crossfade between them, and the crossfade', () => {
      const p = cutAt(songs(...shots, ['music', 'a2', 0, 240]), 60);
      const [, second] = clipsOnTrack(p, 'a2');
      const crossed = applyEdits(
        p,
        setTransition(p, second.id, 'in', { type: 'crossfade', duration: 12, params: {} }),
      );
      for (const frame of [60, 50, 70]) {
        const after = open(crossed, frame, ['v1']);
        expect(row(after, 'a2')).toEqual(['music 0-60', 'music 60-240']);
        expect(after.clips[second.id]).toBe(crossed.clips[second.id]);
        expect(after.clips[second.id].transIn?.duration).toBe(12);
      }
    });

    /** Two songs that touch at frame 60, with a crossfade between them unless there is `none`. */
    const medley = (fade: 'none' | 'crossfade', ...more: Edit[]): Project => {
      const p = songs(...shots, ['music', 'a2', 0, 60], ['next', 'a2', 60, 240]);
      const files = ['next', 'film'].map((id): Edit => ({
        op: 'addAsset',
        asset: { ...p.assets.song, id, ...(id === 'film' ? { kind: 'video', hasVideo: true } : {}) },
      }));
      const other = applyEdits(p, [
        ...files,
        { op: 'updateClip', id: 'next', patch: { assetId: 'next', sourceIn: 5 } },
        ...more,
      ]);
      if (fade === 'none') return other;
      return applyEdits(
        other,
        setTransition(other, 'next', 'in', { type: 'crossfade', duration: 12, params: {} }),
      );
    };

    it('leaves two songs together that have a crossfade between them, and parts two that only touch', () => {
      const p = medley('crossfade');
      expect(p.clips.next.transIn?.duration).toBe(12);
      for (const frame of [60, 50, 70]) {
        const after = open(p, frame, ['v1']);
        expect(row(after, 'a2')).toEqual(['music 0-60', 'next 60-240']);
        expect(after.clips.next).toBe(p.clips.next);
      }
      const { behind, whole } = insertedInto(p, Object.keys(TRACKS), 60, ['v1']);
      expect(whole.map((c) => c.id)).toEqual(['music', 'next']);
      expect(behind.map((c) => c.id)).not.toContain('next');
      expect(row(open(medley('none'), 60, ['v1']), 'a2')).toEqual(['music 0-60', 'next 120-300']);
      // Something laid down on their own track goes in between all the same.
      expect(row(open(p, 60, ['a2']), 'a2')).toEqual(['music 0-60', 'next 120-300']);
    });

    it('parts two sounds with a crossfade that a picture belongs to, or of which one is switched off', () => {
      const moved = ['music 0-60', 'next 120-300'];
      const change = (patch: Partial<Clip>): Edit => ({ op: 'updateClip', id: 'next', patch });
      for (const patch of [{ assetId: 'film' }, { linkId: '2' }, { enabled: false }])
        expect(row(open(medley('crossfade', change(patch)), 60, ['v1']), 'a2')).toEqual(moved);
    });

    it('keeps the crossfade between two songs when a shot over them is made longer', () => {
      const at60 = (id: ID): Edit => ({ op: 'updateClip', id, patch: { start: 60 } });
      const p = medley(
        'crossfade',
        { op: 'removeClip', id: 'one-s' },
        { op: 'updateClip', id: 'one', patch: { duration: 60 } },
        at60('two'),
        at60('two-s'),
      );
      const after = applyEdits(p, rippleTrim(p, ['one'], 'end', 20).edits);
      expect(row(after, 'v1')).toEqual(['one 0-80', 'two 80-200']);
      expect(row(after, 'a2')).toEqual(['music 0-60', 'next 60-240']);
    });

    it('takes a piece for another clip when it does not go on where the one before it ends', () => {
      const p = cutAt(songs(...shots, ['music', 'a2', 0, 240]), 60);
      const [, second] = clipsOnTrack(p, 'a2');
      const moved = ['music 0-60', 'music 120-300'];
      const other = (patch: Partial<Clip>) => applyEdits(p, [{ op: 'updateClip', id: second.id, patch }]);
      // Another place in the song, another speed, or a pause of one frame between the two.
      expect(row(open(other({ sourceIn: 9 }), 60, ['v1']), 'a2')).toEqual(moved);
      expect(row(open(other({ speed: 2 }), 60, ['v1']), 'a2')).toEqual(moved);
      expect(row(open(other({ start: 61 }), 60, ['v1']), 'a2')).toEqual(['music 0-60', 'music 121-301']);
      // How loud it is does not make it another one: that is what a song is cut for.
      expect(row(open(other({ volume: -12, fadeIn: 5 }), 60, ['v1']), 'a2')).toEqual([
        'music 0-60',
        'music 60-240',
      ]);
    });

    it('moves the second half of a title on that says or looks like something else', () => {
      const p = cutAt(songs(...shots, ['title', 'v2', 0, 240]), 60);
      const [, second] = clipsOnTrack(p, 'v2');
      const other = applyEdits(p, [{ op: 'updateClip', id: second.id, patch: { y: 0.3 } }]);
      expect(row(open(p, 60, ['v1']), 'v2')).toEqual(['title 0-60', 'title 60-240']);
      expect(row(open(other, 60, ['v1']), 'v2')).toEqual(['title 0-60', 'title 120-300']);
    });

    it('moves the second half of a shot on with its sound, linked or not', () => {
      const p = cutAt(songs(...shots), 60);
      const after = ['one-s 0-60', 'one-s 120-180', 'two-s 180-300'];
      expect(row(open(p, 60, ['v1']), 'a1')).toEqual(after);
      const loose = applyEdits(
        p,
        Object.keys(p.clips).map((id): Edit => ({ op: 'updateClip', id, patch: { linkId: null } })),
      );
      expect(row(open(loose, 60, ['v1']), 'a1')).toEqual(after);
    });
  });

  describe('before the first shot', () => {
    it('leaves a row of songs with crossfades that begins with the film at its start', () => {
      const p = songs(...shots, ['music', 'a2', 0, 60], ['other', 'a2', 60, 240]);
      const next: Edit[] = [
        { op: 'addAsset', asset: { ...p.assets.song, id: 'next' } },
        {
          op: 'updateClip',
          id: 'other',
          patch: { assetId: 'next', transIn: { type: 'crossfade', duration: 12, params: {} } },
        },
      ];
      expect(row(open(applyEdits(p, next), 0, ['v1']), 'a2')).toEqual(['music 0-60', 'other 60-240']);
    });

    it('leaves the music that begins with the film at its start, whole or in pieces', () => {
      const p = songs(...shots, ['music', 'a2', 0, 240]);
      const after = open(p, 0, ['v1']);
      expect(row(after, 'v1')).toEqual(['one 60-180', 'two 180-300']);
      expect(row(after, 'a2')).toEqual(['music 0-240']);
      expect(row(open(cutAt(p, 60), 0, ['v1']), 'a2')).toEqual(['music 0-60', 'music 60-240']);
    });

    it('moves on what belongs to the first shot, and all of it where something is laid down', () => {
      // As long as the shot, longer but with the picture of a film, and linked to something.
      const noise = songs(...shots, ['music', 'a2', 0, 120]);
      expect(row(open(noise, 0, ['v1']), 'a2')).toEqual(['music 60-180']);
      const loose = film(...shots, ['voice', 'a2', 0, 200]);
      expect(row(open(loose, 0, ['v1']), 'a2')).toEqual(['voice 60-260']);
      const linked = songs(
        ['one', 'v1', 0, 120, 'p1'],
        ['two', 'v1', 120, 240],
        ['music', 'a2', 0, 240, 'p1'],
      );
      expect(row(open(linked, 0, ['v1']), 'a2')).toEqual(['music 60-300']);
      const p = songs(...shots, ['music', 'a2', 0, 240]);
      expect(row(open(p, 0, ['v1', 'a2']), 'a2')).toEqual(['music 60-300']);
      // Music that comes in later than the film does, and where there is no shot at the start.
      const later = songs(...shots, ['music', 'a2', 10, 240]);
      expect(row(open(later, 0, ['v1']), 'a2')).toEqual(['music 70-300']);
      const alone = songs(['two', 'v1', 120, 240], ['music', 'a2', 0, 240]);
      expect(row(open(alone, 0, ['v1']), 'a2')).toEqual(['music 60-300']);
    });

    it('moves on music that begins with a later shot', () => {
      const p = songs(...shots, ['music', 'a2', 120, 400]);
      expect(row(open(p, 120, ['v1']), 'a2')).toEqual(['music 180-460']);
    });
  });

  it('says what it would cut and what moves on', () => {
    const p = film(...shots, ['music', 'a2', 0, 240]);
    const names = (list: Clip[]) => list.map((c) => c.name).sort();
    const { cut, behind } = insertedInto(p, Object.keys(TRACKS), 60, ['v1']);
    expect([names(cut), names(behind)]).toEqual([
      ['one', 'one-s'],
      ['two', 'two-s'],
    ]);
  });

  it('is made the same way for a frame that is held', () => {
    const p = film(...shots, ['title', 'v2', 0, 240], ['music', 'a2', 0, 240]);
    const r = freezeFrame(p, 'one', 60, 30);
    const after = applyEdits(p, r.edits);
    expect(row(after, 'v1')).toEqual(['one 0-60', 'one 60-90', 'one 90-150', 'two 150-270']);
    expect(row(after, 'a1')).toEqual(['one-s 0-60', 'one-s 90-150', 'two-s 150-270']);
    expect(after.clips.title).toBe(p.clips.title);
    expect(after.clips.music).toBe(p.clips.music);
  });
});
