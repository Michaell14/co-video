import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ASSET_DEFAULTS,
  clipEnd,
  makeClip,
  makeTrack,
  ProjectStore,
  ReviewStore,
  type Beats,
  type Clip,
  type Edit,
  type ID,
} from '@tandem/core';
import type { Tapped } from '@tandem/engine';
import type { Session } from '../src/session/session';
import {
  beatChoices,
  beatFrames,
  beatsOfFile,
  changeBeats,
  cutToBeat,
  lastsFor,
  markBeats,
  songToMark,
  songUnder,
  theMusic,
  type BeatHost,
} from '../src/state/beats';
import { CAPTION_TRACK } from '../src/state/edits';

let found: (signal?: AbortSignal) => Promise<Tapped>;
vi.mock('@tandem/engine', () => ({
  findBeats: (
    _: unknown,
    id: ID,
    { onProgress, signal }: { onProgress?: (part: number) => void; signal?: AbortSignal },
  ) => {
    listened.push(id);
    onProgress?.(1);
    return found(signal);
  },
}));
const listened: ID[] = [];
afterEach(() => listened.splice(0));

/** What a session has is what is asked for. */
const ofSession: (s: Session) => BeatHost = (s) => s;
void ofSession;

/** One every half second, the first after 0.4 s, and a bar from the first on. */
const BEATS: Beats = {
  at: Array.from({ length: 100 }, (_, k) => 400 + 500 * k),
  ones: Array.from({ length: 25 }, (_, k) => 4 * k),
};
const track = (id: ID, order: number, name = '') => ({
  ...makeTrack(id[0] === 'a' ? ('audio' as const) : ('video' as const), order, name),
  id,
});
const clip = (id: ID, trackId: ID, start: number, duration: number, init: Partial<Clip> = {}) =>
  makeClip(init.type ?? (trackId[0] === 'a' ? 'audio' : 'image'), trackId, {
    id,
    assetId: trackId[0] === 'a' ? 'song' : 'photo',
    start,
    duration,
    ...init,
  });

function seat(
  role: 'editor' | 'viewer' = 'editor',
  beats: Beats | null = BEATS,
): BeatHost & { role: string } {
  const s = {
    role,
    store: new ProjectStore(),
    review: new ReviewStore(),
    getMeta: () => ({ role: s.role }),
    thumbs: { library: {} },
  };
  const file = {
    ...ASSET_DEFAULTS,
    name: 'song.mp3',
    duration: 60,
    hasAudio: true,
    ...(beats ? { beats } : {}),
  };
  const edits: Edit[] = [
    { op: 'settings', patch: { fpsNum: 30, fpsDen: 1 } },
    ...[track('v1', 0), track('captions', 1, CAPTION_TRACK), track('a1', 0)].map((t): Edit => ({
      op: 'addTrack',
      track: t,
    })),
    { op: 'addAsset', asset: { ...file, id: 'song', kind: 'audio' } },
    {
      op: 'addAsset',
      asset: { ...ASSET_DEFAULTS, id: 'photo', name: 'photo.jpg', kind: 'image', hasVideo: true },
    },
    ...[
      clip('one', 'v1', 0, 100),
      clip('two', 'v1', 100, 100),
      clip('three', 'v1', 200, 100),
      clip('said', 'captions', 110, 40, { type: 'text', assetId: null }),
      clip('music', 'a1', 0, 1500),
    ].map((c): Edit => ({ op: 'addClip', clip: c })),
    { op: 'setMarker', marker: { id: 'here', frame: 205, name: '', color: '#ffffff', note: '' } },
  ];
  s.store.commit(edits);
  return s as unknown as BeatHost & { role: string };
}
const at = (s: BeatHost, id: ID): number[] => {
  const c = s.store.get().clips[id];
  return [c.start, clipEnd(c)];
};

describe('marking the beats of a song', () => {
  it('does not listen a second time to a song it knows', async () => {
    const s = seat('editor', null);
    found = async () => ({ beats: BEATS });
    await markBeats(s, 'music');
    s.store.undo();
    expect((await markBeats(s, 'music')).said).toBe('Marked 100 beats: 120 beats a minute.');
    expect(listened).toHaveLength(1);
  });

  it('listens once, keeps them with the file for everybody, and one undo takes them away', async () => {
    const s = seat('editor', null);
    found = async () => ({ beats: BEATS });
    const parts: number[] = [];
    expect(await markBeats(s, 'music', { onProgress: (part) => parts.push(part) })).toEqual({
      done: true,
      said: 'Marked 100 beats: 120 beats a minute.',
    });
    expect(parts).toEqual([1]);
    expect(beatsOfFile(s, 'music')).toEqual(BEATS);
    expect(await markBeats(s, 'music')).toEqual({
      done: false,
      said: 'The beats are marked already: 120 beats a minute.',
    });
    expect(listened).toEqual(['song']);
    s.store.undo();
    expect(beatsOfFile(s, 'music')).toBeNull();
  });

  it('says why there are none', async () => {
    const s = seat('editor', null);
    const said = async (tapped: Tapped): Promise<string> => {
      found = async () => tapped;
      return (await markBeats(s, 'music')).said;
    };
    expect(await said({ beats: null, why: 'none' })).toBe('No steady beat was found in “song.mp3”.');
    expect(await said({ beats: null, why: 'missing' })).toBe(
      '“song.mp3” is not here. Try again when the file is here.',
    );
    expect(await said({ beats: null, why: 'unreadable' })).toBe(
      '“song.mp3” cannot be read, so its beats are not known.',
    );
    expect(await said({ beats: null, why: 'silent' })).toMatch(/cannot be played/);
    expect((await markBeats(s, 'one')).said).toBe('Select a clip with music.');
    expect((await markBeats(seat('viewer', null), 'music')).said).toMatch(/view-only/);
  });

  it('leaves what others did while it listened', async () => {
    const s = seat('editor', null);
    const mine = { at: [0, 500, 1000], ones: [] };
    found = async () => {
      s.store.commit([{ op: 'updateAsset', id: 'song', patch: { beats: mine } }]);
      return { beats: BEATS };
    };
    expect((await markBeats(s, 'music')).done).toBe(false);
    expect(beatsOfFile(s, 'music')).toEqual(mine);
    const other = seat('editor', null);
    found = async () => {
      other.role = 'viewer';
      return { beats: BEATS };
    };
    expect((await markBeats(other, 'music')).said).toMatch(/view-only/);
    expect(beatsOfFile(other, 'music')).toBeNull();
  });

  it('changes nothing when it is given up, however late', async () => {
    const s = seat('editor', null);
    const giving = new AbortController();
    found = async () => {
      giving.abort('enough');
      return { beats: BEATS };
    };
    await expect(markBeats(s, 'music', { signal: giving.signal })).rejects.toBe('enough');
    expect(beatsOfFile(s, 'music')).toBeNull();
  });

  it('can be put right by hand', () => {
    const s = seat();
    expect(changeBeats(s, 'music', { to: 'double' }).said).toBe('Twice as many beats: 240 beats a minute.');
    expect(beatsOfFile(s, 'music')!.at.slice(0, 3)).toEqual([400, 650, 900]);
    expect(changeBeats(s, 'music', { to: 'half' }).said).toBe('Half as many beats: 120 beats a minute.');
    expect(beatsOfFile(s, 'music')).toEqual(BEATS);
    expect(changeBeats(s, 'music', { to: 'other' }).done).toBe(true);
    expect(beatsOfFile(s, 'music')!.at.slice(0, 2)).toEqual([650, 1150]);
    s.store.undo();
    // 1.5 s is where the third beat but a tenth of a second is.
    expect(changeBeats(s, 'music', { to: 'bar', frame: 45 }).done).toBe(true);
    expect(beatsOfFile(s, 'music')!.ones.slice(0, 3)).toEqual([2, 6, 10]);
    expect(changeBeats(s, 'music', { to: 'none' })).toEqual({ done: true, said: 'Removed the beat marks.' });
    expect(beatsOfFile(s, 'music')).toBeNull();
    expect(changeBeats(s, 'music', { to: 'half' }).said).toBe('Mark the beats of the song first.');
  });
});

describe('cutting to the beat', () => {
  it('moves the cuts in one step, and the caption and the marker go with their picture', () => {
    const s = seat();
    const made = cutToBeat(s, { clips: ['one', 'two', 'three', 'music'], every: 4 });
    expect(made).toEqual({ done: true, said: 'Cut 3 clips to the beat.' });
    // The bars are on frame 12, 72, 132 and 192.
    expect([at(s, 'one'), at(s, 'two'), at(s, 'three')]).toEqual([
      [0, 72],
      [72, 132],
      [132, 192],
    ]);
    expect(at(s, 'music')).toEqual([0, 1500]);
    expect(at(s, 'said')).toEqual([82, 122]);
    expect(s.store.get().markers.here.frame).toBe(137);
    s.store.undo();
    expect([at(s, 'one'), at(s, 'said'), s.store.get().markers.here.frame]).toEqual([
      [0, 100],
      [110, 150],
      205,
    ]);
  });

  it('takes a caption along that lies over a gap in the pictures, though the music under it stays', () => {
    const s = seat();
    s.store.commit([
      { op: 'updateClip', id: 'one', patch: { duration: 70 } },
      { op: 'updateClip', id: 'said', patch: { start: 80, duration: 15 } },
      { op: 'addClip', clip: clip('next', 'captions', 100, 40, { type: 'text', assetId: null }) },
    ]);
    // The first shot lasts twelve frames less, or thirteen, and all that comes after it is that much earlier.
    expect(cutToBeat(s, { clips: ['one'], every: 'nearest' }).done).toBe(true);
    const by = at(s, 'one')[1] - 70;
    expect(by).not.toBe(0);
    expect(at(s, 'two')).toEqual([100 + by, 200 + by]);
    expect(at(s, 'said')).toEqual([80 + by, 95 + by]);
    expect(at(s, 'next')).toEqual([100 + by, 140 + by]);
  });

  it('says so when a caption goes with the end of a shot', () => {
    const s = seat();
    s.store.commit([{ op: 'updateClip', id: 'said', patch: { start: 90, duration: 10 } }]);
    // The beat before the end of the first shot is at frame 87.
    s.store.commit([{ op: 'updateClip', id: 'one', patch: { duration: 91 } }]);
    const { said } = cutToBeat(s, { clips: ['one'], every: 'nearest' });
    expect(at(s, 'one')).toEqual([0, 87]);
    expect(s.store.get().clips.said).toBeUndefined();
    expect(said).toBe('Cut 1 clip to the beat. 1 caption went with what was cut off.');
  });

  it('leaves how loud the music is where it is, along with the music', () => {
    const s = seat();
    const volumeKeys = [
      { t: 2, v: 0, e: 'linear' as const },
      { t: 5, v: -12, e: 'linear' as const },
    ];
    s.store.commit([{ op: 'updateTrack', id: 'a1', patch: { volumeKeys } }]);
    expect(cutToBeat(s, { clips: ['one', 'two', 'three'], every: 4 }).done).toBe(true);
    expect(s.store.get().tracks.a1.volumeKeys).toEqual(volumeKeys);
  });

  it('says so when there is nothing to do, or nothing to do it with', () => {
    const s = seat();
    cutToBeat(s, { clips: ['one', 'two', 'three'], every: 4 });
    expect(cutToBeat(s, { clips: ['one', 'two', 'three'], every: 4 })).toEqual({
      done: false,
      said: 'These clips end on the beat already.',
    });
    expect(cutToBeat(seat('editor', null), { clips: ['one'], every: 2 }).said).toMatch(
      /^No beats are marked/,
    );
    expect(cutToBeat(seat('viewer'), { clips: ['one'], every: 2 }).said).toMatch(/view-only/);
  });

  it('knows the song under the clips, with its beats and without', () => {
    const s = seat();
    expect(songUnder(s, ['one', 'two'])?.id).toBe('music');
    expect(lastsFor(s.store.get(), s.store.get().clips.music, 4)).toBeCloseTo(2, 5);
    expect(beatFrames(s.store.get()).slice(0, 3)).toEqual([12, 27, 42]);
    const bare = seat('editor', null);
    expect(songUnder(bare, ['one', 'two'])).toBeNull();
    expect(songToMark(bare, ['one', 'two'])?.id).toBe('music');
    bare.store.commit([{ op: 'updateTrack', id: 'a1', patch: { speech: true } }]);
    expect(songToMark(bare, ['one', 'two'])).toBeNull();
  });

  it('takes no voice for music, and nothing that is not heard', () => {
    const bare = seat('editor', null);
    const music = () => songToMark(bare, ['one', 'two'])?.id ?? null;
    expect(theMusic(bare.store.get())?.id).toBe('music');
    bare.store.commit([{ op: 'updateClip', id: 'music', patch: { linkId: 'shot' } }]);
    expect([music(), theMusic(bare.store.get())]).toEqual([null, null]);
    bare.store.commit([{ op: 'updateClip', id: 'music', patch: { linkId: null } }]);
    bare.store.commit([{ op: 'updateTrack', id: 'a1', patch: { muted: true } }]);
    expect(music()).toBeNull();
  });

  it('offers as many beats as the bars of the song have', () => {
    const p = seat().store.get();
    expect(beatChoices(p, p.clips.music)).toEqual([1, 2, 4, 8]);
    const waltz = { at: BEATS.at, ones: Array.from({ length: 33 }, (_, k) => 3 * k) };
    const three = seat('editor', waltz).store.get();
    expect(beatChoices(three, three.clips.music)).toEqual([1, 3, 6]);
    expect(beatChoices(p, null)).toEqual([1, 2, 4, 8]);
  });

  it('is one step with the beats that were marked for it', async () => {
    const s = seat('editor', null);
    found = async () => ({ beats: BEATS });
    await markBeats(s, 'music');
    expect(cutToBeat(s, { clips: ['one'], every: 4 }, { merge: true }).done).toBe(true);
    s.store.undo();
    expect(at(s, 'one')).toEqual([0, 100]);
    expect(beatsOfFile(s, 'music')).toBeNull();
  });
});
