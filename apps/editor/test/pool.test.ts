import { describe, expect, it } from 'vitest';
import {
  addAssetToTimeline,
  applyEdits,
  ASSET_DEFAULTS,
  clipEnd,
  DEFAULT_GRADE,
  emptyProject,
  makeClip,
  makeTrack,
  type Asset,
  type Project,
  type Track,
} from '@tandem/core';
import { decodeNotice, faultChip, type DecoderGaps } from '../src/features/library/fault';
import {
  asTheyCame,
  filesLoad,
  picked,
  placeAssets,
  replaceTarget,
  sorted,
  unusedAssets,
} from '../src/features/library/pool';
import { importedAt, madeAt } from '../src/session/imported';
import { foldSpelling, search } from '../src/features/library/search';
import { tabToward } from '../src/features/editor/tabs';

const film = (id: string, seconds: number, sound = true): Asset => ({
  ...ASSET_DEFAULTS,
  id,
  name: `${id}.mp4`,
  kind: 'video',
  duration: seconds,
  hasVideo: true,
  hasAudio: sound,
});
const music: Asset = { ...ASSET_DEFAULTS, id: 'song', name: 'song.ogg', kind: 'audio', duration: 3 };
const still: Asset = { ...ASSET_DEFAULTS, id: 'still', name: 'still.png', kind: 'image' };
const lut: Asset = { ...ASSET_DEFAULTS, id: 'look', name: 'look.cube', kind: 'lut' };

interface Fixture {
  p: Project;
  v1: Track;
  a1: Track;
}

/** A 30 fps project with one video and one audio track and the files above in its pool. */
function fixture(): Fixture {
  const v1 = makeTrack('video', 0);
  const a1 = makeTrack('audio', 0);
  const p = applyEdits(emptyProject(), [
    { op: 'addTrack', track: v1 },
    { op: 'addTrack', track: a1 },
    ...[film('one', 2), film('two', 1), film('mute', 4, false), music, still, lut].map(
      (asset) => ({ op: 'addAsset', asset }) as const,
    ),
  ]);
  return { p, v1, a1 };
}

/** `name@start-end` of every clip on a track, in order. */
const lane = (p: Project, t: Track): string[] =>
  Object.values(p.clips)
    .filter((c) => c.trackId === t.id)
    .sort((a, b) => a.start - b.start)
    .map((c) => `${c.name}@${c.start}-${clipEnd(c)}`);

describe('selecting files in the media pool', () => {
  const shown = ['a', 'b', 'c', 'd', 'e'];

  it('selects the pressed file alone', () => {
    expect(picked(shown, ['a', 'b'], 'a', 'd', 'only')).toEqual(['d']);
  });

  it('adds a file with Ctrl and takes it out again', () => {
    expect(picked(shown, ['d'], 'd', 'a', 'toggle')).toEqual(['d', 'a']);
    expect(picked(shown, ['d', 'a', 'c'], 'c', 'a', 'toggle')).toEqual(['d', 'c']);
  });

  it('takes every shown file between the anchor and the pressed one with Shift, whichever comes first', () => {
    expect(picked(shown, ['b'], 'b', 'd', 'range')).toEqual(['b', 'c', 'd']);
    expect(picked(shown, ['d'], 'd', 'b', 'range')).toEqual(['b', 'c', 'd']);
    // A second Shift press measures from the same anchor: the run is replaced, not added to.
    expect(picked(shown, ['b', 'c', 'd'], 'b', 'a', 'range')).toEqual(['a', 'b']);
  });

  it('starts a run at the pressed file when the anchor is not shown', () => {
    expect(picked(shown, [], null, 'c', 'range')).toEqual(['c']);
    expect(picked(shown, ['x'], 'x', 'c', 'range')).toEqual(['c']);
  });
});

describe('the order of the media pool', () => {
  const file = (name: string, createdAt: number, more: Partial<Asset> = {}): Asset => ({
    ...film(name, 1),
    name,
    createdAt,
    ...more,
  });
  /** What an import of these files makes of them, at `now`. */
  const imported = (there: Asset[], names: string[], now: number): Asset[] => {
    const at = importedAt(there, names.length, now);
    return [...there, ...names.map((name, i) => file(name, at - i))];
  };
  const names = (list: Asset[]) => list.map((a) => a.name);

  it('has the newest import on top, and each in the order its files were chosen in', () => {
    const first = imported([], ['c', 'a', 'b'], 1000);
    // At once after it, and on a computer whose clock is behind.
    const second = imported(first, ['z', 'y'], 1000);
    const third = imported(second, ['m', 'n', 'o'], 10);
    expect(names(sorted(third))).toEqual(['m', 'n', 'o', 'z', 'y', 'c', 'a', 'b']);
    // Going through them as they came turns the imports round, and not the files of one.
    expect(names(asTheyCame(third))).toEqual(['c', 'a', 'b', 'z', 'y', 'm', 'n', 'o']);
  });

  it('knows the files of earlier versions, where a later file of an import came later', () => {
    const older = [file('a', 100), file('b', 340), file('c', 910)];
    expect(names(asTheyCame(older))).toEqual(['a', 'b', 'c']);
    expect(names(sorted(older))).toEqual(['c', 'b', 'a']);
  });

  it('sorts by name as people do, by length and by the date of the file', () => {
    const files = [
      file('Shot 10', 4, { duration: 5, recordedAt: 300 }),
      file('shot 2', 3, { duration: 9, recordedAt: 200 }),
      file('Beach', 2, { duration: 1 }),
      file('Shot 1', 1, { duration: 5, recordedAt: 100 }),
    ];
    expect(names(sorted(files, 'name'))).toEqual(['Beach', 'Shot 1', 'shot 2', 'Shot 10']);
    // Equally long files stay as they were imported.
    expect(names(sorted(files, 'length'))).toEqual(['shot 2', 'Shot 10', 'Shot 1', 'Beach']);
    // One that does not say when it was made comes last.
    expect(names(sorted(files, 'date'))).toEqual(['Shot 1', 'shot 2', 'Shot 10', 'Beach']);
  });

  it('takes the date from a file that has one', () => {
    expect(madeAt(new File([], 'a.mp4', { lastModified: 1234 }))).toEqual({ recordedAt: 1234 });
    expect(madeAt(new File([], 'a.mp4', { lastModified: 0 }))).toEqual({});
  });
});

describe('placing several files on the timeline', () => {
  it('lays them end to end from the frame, picture and sound on the tracks of the first', () => {
    const { p, v1, a1 } = fixture();
    const { one, two, mute } = p.assets;
    const r = placeAssets(p, [one, two, mute, p.assets.look], { frame: 10 });
    const after = applyEdits(p, r.edits);
    expect(lane(after, v1)).toEqual(['one.mp4@10-70', 'two.mp4@70-100', 'mute.mp4@100-220']);
    expect(lane(after, a1)).toEqual(['one.mp4@10-70', 'two.mp4@70-100']);
    expect(Object.keys(after.tracks)).toHaveLength(2);
    expect(r.created).toHaveLength(5);
    expect(r.spans).toEqual([]);
  });

  it('uses one new track for each row where there is no room for it', () => {
    const { p, v1, a1 } = fixture();
    const busy = applyEdits(p, [
      { op: 'addClip', clip: makeClip('video', v1.id, { assetId: 'one', start: 0, duration: 300 }) },
      { op: 'addClip', clip: makeClip('audio', a1.id, { assetId: 'one', start: 0, duration: 300 }) },
    ]);
    const r = placeAssets(busy, [busy.assets.one, busy.assets.two, busy.assets.song], { frame: 0 });
    const after = applyEdits(busy, r.edits);
    const made = Object.values(after.tracks).filter((t) => !busy.tracks[t.id]);
    expect(made.map((t) => t.kind).sort()).toEqual(['audio', 'audio', 'video']);
    expect(made.map((t) => lane(after, t))).toEqual(
      expect.arrayContaining([
        ['one.mp4@0-60', 'two.mp4@60-90'],
        ['one.mp4@0-60', 'two.mp4@60-90'],
        ['song.ogg@0-90'],
      ]),
    );
    // What was there is untouched.
    expect(lane(after, v1)).toEqual(['@0-300']);
  });

  it('lays sound files under the pictures from the same start, one after another', () => {
    const { p, v1, a1 } = fixture();
    const { song, mute, still, one } = p.assets;
    const voice = { ...song, id: 'voice', name: 'voice.ogg', duration: 1 };
    const both = applyEdits(p, [{ op: 'addAsset', asset: voice }]);
    // Whatever is chosen first, and with pictures that have no sound of their own.
    const r = placeAssets(both, [song, mute, voice, still], { frame: 30 });
    const after = applyEdits(both, r.edits);
    expect(lane(after, v1)).toEqual(['mute.mp4@30-150', 'still.png@150-300']);
    expect(lane(after, a1)).toEqual(['song.ogg@30-120', 'voice.ogg@120-150']);
    // Beside the pictures' own sound they are on a track of their own.
    const mixed = applyEdits(both, placeAssets(both, [one, song], { frame: 0 }).edits);
    expect(lane(mixed, a1)).toEqual(['one.mp4@0-60']);
    const [made] = Object.values(mixed.tracks).filter((t) => !both.tracks[t.id]);
    expect(lane(mixed, made)).toEqual(['song.ogg@0-90']);
    // Alone they are a row as well.
    const alone = applyEdits(both, placeAssets(both, [song, voice], { frame: 10 }).edits);
    expect(lane(alone, a1)).toEqual(['song.ogg@10-100', 'voice.ogg@100-130']);
  });

  it('replaces nothing: a track with room for the first file alone is not taken', () => {
    const { p, v1, a1 } = fixture();
    // The playhead stands before a clip with its sound: the first file fits in front of it, the
    // three together do not.
    const cut = applyEdits(p, [
      {
        op: 'addClip',
        clip: makeClip('video', v1.id, { name: 'there', assetId: 'one', start: 90, duration: 300 }),
      },
      {
        op: 'addClip',
        clip: makeClip('audio', a1.id, { name: 'there', assetId: 'one', start: 90, duration: 300 }),
      },
    ]);
    const r = placeAssets(cut, [cut.assets.one, cut.assets.two, cut.assets.mute], { frame: 0 });
    const after = applyEdits(cut, r.edits);
    // The pictures run on to frame 210 and take a new track together. The sounds end at 90,
    // where the clip that is there begins, and fit in front of it.
    expect(lane(after, v1)).toEqual(['there@90-390']);
    expect(lane(after, a1)).toEqual(['one.mp4@0-60', 'two.mp4@60-90', 'there@90-390']);
    const made = Object.values(after.tracks).filter((t) => !cut.tracks[t.id]);
    expect(made.map((t) => t.kind)).toEqual(['video']);
    expect(lane(after, made[0])).toEqual(['one.mp4@0-60', 'two.mp4@60-90', 'mute.mp4@90-210']);
    expect(r.edits.filter((e) => e.op !== 'addTrack' && e.op !== 'addClip')).toEqual([]);
  });

  it('takes the pictures and the sounds each to a track that is free for all of theirs', () => {
    const { p, v1, a1 } = fixture();
    // Something stands on the sound track where the second file would come; the picture track is clear.
    const cut = applyEdits(p, [
      {
        op: 'addClip',
        clip: makeClip('audio', a1.id, { name: 'music', assetId: 'song', start: 70, duration: 90 }),
      },
    ]);
    const r = placeAssets(cut, [cut.assets.one, cut.assets.two], { frame: 0 });
    const after = applyEdits(cut, r.edits);
    expect(lane(after, v1)).toEqual(['one.mp4@0-60', 'two.mp4@60-90']);
    expect(lane(after, a1)).toEqual(['music@70-160']);
    const made = Object.values(after.tracks).filter((t) => !cut.tracks[t.id]);
    expect(made.map((t) => t.kind)).toEqual(['audio']);
    expect(lane(after, made[0])).toEqual(['one.mp4@0-60', 'two.mp4@60-90']);
  });

  it('keeps to a named track that has the room, and leaves one that has not', () => {
    const { p, v1, a1 } = fixture();
    const v2 = makeTrack('video', 1);
    const two = applyEdits(p, [{ op: 'addTrack', track: v2 }]);
    const named = placeAssets(two, [two.assets.mute, two.assets.still], { frame: 0, videoTrackId: v2.id });
    expect(lane(applyEdits(two, named.edits), v2)).toEqual(['mute.mp4@0-120', 'still.png@120-270']);
    const busy = applyEdits(two, [
      {
        op: 'addClip',
        clip: makeClip('video', v2.id, { name: 'there', assetId: 'one', start: 200, duration: 30 }),
      },
    ]);
    const moved = placeAssets(busy, [busy.assets.mute, busy.assets.still], { frame: 0, videoTrackId: v2.id });
    const after = applyEdits(busy, moved.edits);
    expect(lane(after, v2)).toEqual(['there@200-230']);
    expect(lane(after, v1)).toEqual(['mute.mp4@0-120', 'still.png@120-270']);
    expect(lane(after, a1)).toEqual([]);
  });

  it('makes room for all of them together when they are inserted', () => {
    const { p, v1, a1 } = fixture();
    const cut = applyEdits(p, [
      {
        op: 'addClip',
        clip: makeClip('video', v1.id, { name: 'a', assetId: 'one', start: 0, duration: 40 }),
      },
      {
        op: 'addClip',
        clip: makeClip('video', v1.id, { name: 'b', assetId: 'one', start: 40, duration: 40 }),
      },
    ]);
    const r = placeAssets(
      cut,
      [cut.assets.two, cut.assets.still],
      { frame: 40, videoTrackId: v1.id, audioTrackId: a1.id },
      true,
    );
    const after = applyEdits(cut, r.edits);
    // One second of film and a five-second still: 180 frames go in at frame 40.
    expect(lane(after, v1)).toEqual(['a@0-40', 'two.mp4@40-70', 'still.png@70-220', 'b@220-260']);
    expect(r.spans).toEqual([{ from: 40, by: 180 }]);
  });

  it('places nothing and makes no room when there is nothing to place', () => {
    const { p } = fixture();
    expect(placeAssets(p, [p.assets.look], { frame: 0 }, true)).toEqual({
      edits: [],
      created: [],
      spans: [],
    });
  });
});

describe('a selection dragged to the timeline', () => {
  it('lies one picture after another on the tracks of the first, and the sound files under them', () => {
    const { p, v1, a1 } = fixture();
    const load = filesLoad(p, p.assets.one, [p.assets.two, p.assets.song]);
    expect(load).toMatchObject({ first: 60, length: 90, picture: true, sound: true });
    const placed = load.place(p, { frame: 30, videoTrackId: v1.id, audioTrackId: a1.id });
    const after = applyEdits(p, placed.edits);
    expect(lane(after, v1)).toEqual(['one.mp4@30-90', 'two.mp4@90-120']);
    expect(lane(after, a1)).toEqual(['one.mp4@30-90', 'two.mp4@90-120']);
    const [made] = Object.values(after.tracks).filter((t) => !p.tracks[t.id]);
    expect(lane(after, made)).toEqual(['song.ogg@30-120']);
    expect(placed.created).toHaveLength(5);
  });

  it('lies the same way when a sound file is the first of them', () => {
    const { p, v1, a1 } = fixture();
    const voice = { ...p.assets.song, id: 'voice', name: 'voice.ogg', duration: 1 };
    const both = applyEdits(p, [{ op: 'addAsset', asset: voice }]);
    const load = filesLoad(both, both.assets.song, [both.assets.mute, voice]);
    expect(load).toMatchObject({ first: 90, length: 120, picture: false, sound: true });
    const after = applyEdits(both, load.place(both, { frame: 30, audioTrackId: a1.id }).edits);
    expect(lane(after, a1)).toEqual(['song.ogg@30-120', 'voice.ogg@120-150']);
    expect(lane(after, v1)).toEqual(['mute.mp4@30-150']);
  });

  it('replaces nothing with the files that follow the first', () => {
    const { p, v1, a1 } = fixture();
    // The sound of the first file goes to a track that is free for its length; further along that
    // track there is music, where the sound of the second would come.
    const cut = applyEdits(p, [
      {
        op: 'addClip',
        clip: makeClip('audio', a1.id, { name: 'music', assetId: 'song', start: 100, duration: 90 }),
      },
    ]);
    const load = filesLoad(cut, cut.assets.one, [cut.assets.two, cut.assets.mute]);
    const after = applyEdits(cut, load.place(cut, { frame: 30, videoTrackId: v1.id }).edits);
    expect(lane(after, v1)).toEqual(['one.mp4@30-90', 'two.mp4@90-120', 'mute.mp4@120-240']);
    expect(lane(after, a1)).toEqual(['one.mp4@30-90', 'music@100-190']);
    const made = Object.values(after.tracks).filter((t) => !cut.tracks[t.id]);
    expect(made.map((t) => t.kind)).toEqual(['audio']);
    expect(lane(after, made[0])).toEqual(['two.mp4@90-120']);
  });

  it('knows what the first file is made of, and takes only the stretch that is marked', () => {
    const { p, v1 } = fixture();
    expect(filesLoad(p, p.assets.song, [p.assets.one])).toMatchObject({ picture: false, sound: true });
    expect(filesLoad(p, p.assets.mute, [])).toMatchObject({ picture: true, sound: false });
    const still = filesLoad(p, p.assets.still, []);
    expect(still).toMatchObject({ first: 150, length: 150, picture: true, sound: false });
    const marked = filesLoad(p, p.assets.one, [], { sourceIn: 0.5, sourceOut: 1 });
    expect(marked).toMatchObject({ first: 15, length: 15 });
    const after = applyEdits(p, marked.place(p, { frame: 10, videoTrackId: v1.id }).edits);
    expect(lane(after, v1)).toEqual(['one.mp4@10-25']);
  });
});

describe('searching the library in either spelling', () => {
  const items = [
    { name: 'Colour Overlay', description: 'Tints the picture.' },
    { name: 'Posterise', description: 'Fewer levels per channel.' },
    { name: 'Vignette', description: 'Darkens away from the centre.' },
    { name: 'Black & White', description: 'Greyscale, with a tint.' },
  ];
  const names = (query: string): string[] => search(items, query).map((i) => i.name);

  it('finds British names by their American spelling, and the other way round', () => {
    expect(names('color')).toEqual(['Colour Overlay']);
    expect(names('colour')).toEqual(['Colour Overlay']);
    expect(names('posterize')).toEqual(['Posterise']);
    expect(names('Posterise')).toEqual(['Posterise']);
    expect(names('center')).toEqual(['Vignette']);
    expect(names('grayscale')).toEqual(['Black & White']);
  });

  it('keeps finding while a word is half typed', () => {
    expect(names('colou')).toEqual(['Colour Overlay']);
    expect(names('posteri')).toEqual(['Posterise']);
    expect(names('posteriz')).toEqual(['Posterise']);
    expect(names('cente')).toEqual(['Vignette']);
  });

  it('returns everything for an empty query and nothing for a stranger', () => {
    expect(names('  ')).toHaveLength(4);
    expect(names('sepia')).toEqual([]);
  });

  it('folds both spellings to one', () => {
    expect(foldSpelling('colourise the centre in grey')).toBe(foldSpelling('colorize the center in gray'));
  });
});

describe('the clip a file from the pool can replace', () => {
  /** A shot with its sound, linked, a second shot on its own and a pair of linked sounds. */
  function cut(): Project {
    const { p, v1, a1 } = fixture();
    const clip = (type: 'video' | 'audio', id: string, start: number, linkId: string | null) =>
      ({
        op: 'addClip',
        clip: makeClip(type, type === 'video' ? v1.id : a1.id, {
          id,
          assetId: 'one',
          start,
          duration: 30,
          linkId,
        }),
      }) as const;
    return applyEdits(p, [
      clip('video', 'shot', 0, 'sync'),
      clip('audio', 'shot-sound', 0, 'sync'),
      clip('video', 'other', 60, null),
      clip('audio', 'left', 120, 'stereo'),
      clip('audio', 'right', 160, 'stereo'),
    ]);
  }

  it('is the one clip that is selected', () => {
    expect(replaceTarget(cut(), ['other'])).toBe('other');
    expect(replaceTarget(cut(), ['shot-sound'])).toBe('shot-sound');
  });

  it('is the picture of a shot selected together with its linked sound, in either order', () => {
    expect(replaceTarget(cut(), ['shot', 'shot-sound'])).toBe('shot');
    expect(replaceTarget(cut(), ['shot-sound', 'shot'])).toBe('shot');
  });

  it('is none when nothing is selected, or more than one clip', () => {
    expect(replaceTarget(cut(), [])).toBeNull();
    expect(replaceTarget(cut(), ['shot', 'other'])).toBeNull();
    expect(replaceTarget(cut(), ['shot', 'shot-sound', 'other'])).toBeNull();
    // Linked sounds have no picture to stand for the two of them.
    expect(replaceTarget(cut(), ['left', 'right'])).toBeNull();
  });

  it('passes over a selected clip that is no longer in the project', () => {
    expect(replaceTarget(cut(), ['gone', 'other'])).toBe('other');
    expect(replaceTarget(cut(), ['gone'])).toBeNull();
  });
});

describe('the files of the pool that nothing uses', () => {
  const ids = (assets: Asset[]): string[] => assets.map((asset) => asset.id).sort();

  it('is every file while the timeline is empty', () => {
    expect(ids(unusedAssets(fixture().p))).toEqual(['look', 'mute', 'one', 'song', 'still', 'two']);
    expect(unusedAssets(emptyProject())).toEqual([]);
  });

  it('leaves out a file that a clip shows or plays, however many do', () => {
    const { p, v1, a1 } = fixture();
    const cut = applyEdits(p, [
      { op: 'addClip', clip: makeClip('video', v1.id, { assetId: 'one', start: 0, duration: 30 }) },
      { op: 'addClip', clip: makeClip('video', v1.id, { assetId: 'one', start: 30, duration: 30 }) },
      { op: 'addClip', clip: makeClip('image', v1.id, { assetId: 'still', start: 60, duration: 30 }) },
      { op: 'addClip', clip: makeClip('audio', a1.id, { assetId: 'song', start: 0, duration: 30 }) },
    ]);
    expect(ids(unusedAssets(cut))).toEqual(['look', 'mute', 'two']);
  });

  it('counts a clip on a track that is locked, hidden or muted like any other', () => {
    const { p, v1, a1 } = fixture();
    const cut = applyEdits(p, [
      { op: 'addClip', clip: makeClip('video', v1.id, { assetId: 'two', start: 0, duration: 30 }) },
      { op: 'addClip', clip: makeClip('audio', a1.id, { assetId: 'song', start: 0, duration: 30 }) },
      { op: 'updateTrack', id: v1.id, patch: { locked: true, hidden: true } },
      { op: 'updateTrack', id: a1.id, patch: { locked: true, muted: true } },
    ]);
    expect(ids(unusedAssets(cut))).toEqual(['look', 'mute', 'one', 'still']);
  });

  it('leaves out a LUT that the grade of a clip uses, whatever kind of clip that is', () => {
    const { p, v1 } = fixture();
    const graded = { ...DEFAULT_GRADE, lutId: 'look' };
    const onShot = applyEdits(p, [
      {
        op: 'addClip',
        clip: makeClip('video', v1.id, { assetId: 'one', start: 0, duration: 30, grade: graded }),
      },
    ]);
    expect(ids(unusedAssets(onShot))).toEqual(['mute', 'song', 'still', 'two']);
    // An adjustment layer has no file of its own, and a title neither: the LUT is all they use.
    for (const type of ['adjustment', 'text'] as const) {
      const cut = applyEdits(p, [
        { op: 'addClip', clip: makeClip(type, v1.id, { start: 0, duration: 30, grade: graded }) },
      ]);
      expect(ids(unusedAssets(cut))).toEqual(['mute', 'one', 'song', 'still', 'two']);
    }
    // A grade without a LUT uses none.
    const plain = applyEdits(p, [
      {
        op: 'addClip',
        clip: makeClip('adjustment', v1.id, { start: 0, duration: 30, grade: DEFAULT_GRADE }),
      },
    ]);
    expect(ids(unusedAssets(plain))).toContain('look');
  });

  it('leaves out what a clip uses whose track is gone for now, and comes back with an undo', () => {
    const { p } = fixture();
    const lost = [
      makeClip('video', 'removed-track', {
        assetId: 'mute',
        start: 0,
        duration: 30,
        grade: { ...DEFAULT_GRADE, lutId: 'look' },
      }),
    ];
    expect(ids(unusedAssets(p, lost))).toEqual(['one', 'song', 'still', 'two']);
  });

  it('lists the files in the order they came into the pool', () => {
    const p = applyEdits(emptyProject(), [
      { op: 'addAsset', asset: { ...film('late', 1), createdAt: 30 } },
      { op: 'addAsset', asset: { ...film('early', 1), createdAt: 10 } },
      { op: 'addAsset', asset: { ...film('b', 1), createdAt: 20 } },
      { op: 'addAsset', asset: { ...film('a', 1), createdAt: 20 } },
    ]);
    expect(unusedAssets(p).map((asset) => asset.id)).toEqual(['early', 'a', 'b', 'late']);
  });
});

describe('what is said of a file this browser cannot decode', () => {
  const file = { videoCodec: 'apch', audioCodec: 'pcm-s24' };
  /** A page with both decoders: what cannot be decoded there is refused for what it is. */
  const BOTH: DecoderGaps = { picture: null, sound: null };

  it('names the part that cannot be decoded, and its codec', () => {
    expect(decodeNotice(file, { picture: true, sound: false }, BOTH)).toBe(
      'This browser cannot decode the picture of this file (apch)',
    );
    expect(decodeNotice(file, { picture: false, sound: true }, BOTH)).toBe(
      'This browser cannot decode the sound of this file (pcm-s24)',
    );
    expect(decodeNotice(file, { picture: true, sound: true }, BOTH)).toBe(
      'This browser cannot decode the picture or the sound of this file (apch, pcm-s24)',
    );
  });

  it('says so without a codec where the file names none', () => {
    expect(decodeNotice({ videoCodec: null, audioCodec: null }, { picture: true, sound: false }, BOTH)).toBe(
      'This browser cannot decode the picture of this file',
    );
  });

  it('puts it down to the browser, not the codec, where the browser has no such decoder at all', () => {
    const none: DecoderGaps = { picture: 'absent', sound: 'absent' };
    expect(decodeNotice(file, { picture: true, sound: false }, none)).toBe(
      'This browser has no video decoder to play the picture of this file',
    );
    expect(decodeNotice(file, { picture: false, sound: true }, none)).toBe(
      'This browser has no audio decoder to play the sound of this file',
    );
    expect(decodeNotice(file, { picture: true, sound: true }, none)).toBe(
      'This browser has no video or audio decoder to play the picture and the sound of this file',
    );
  });

  it('puts it down to the page where the address is neither HTTPS nor localhost', () => {
    const off: DecoderGaps = { picture: 'insecure', sound: 'insecure' };
    expect(decodeNotice(file, { picture: true, sound: false }, off)).toBe(
      'This page needs HTTPS to play the picture of this file',
    );
    expect(decodeNotice(file, { picture: true, sound: true }, off)).toBe(
      'This page needs HTTPS to play the picture and the sound of this file',
    );
  });

  it('gives a picture and a sound that fail for different reasons a sentence each', () => {
    // A browser that decodes video and has no audio decoder, and a file whose picture it refuses.
    expect(decodeNotice(file, { picture: true, sound: true }, { picture: null, sound: 'absent' })).toBe(
      'This browser cannot decode the picture of this file (apch). ' +
        'This browser has no audio decoder to play the sound of this file',
    );
    // A part that is fine is not spoken of, whatever the page lacks for it.
    expect(decodeNotice(file, { picture: true, sound: false }, { picture: null, sound: 'absent' })).toBe(
      'This browser cannot decode the picture of this file (apch)',
    );
  });

  it('marks the clip in the timeline in a word or two for each of the three', () => {
    expect(faultChip(null)).toBe('Unsupported');
    expect(faultChip('absent')).toBe('No decoder');
    expect(faultChip('insecure')).toBe('Needs HTTPS');
  });
});

describe('arrow keys in a row of tabs', () => {
  it('steps round the ends and jumps to the first and last', () => {
    expect(tabToward(0, 4, 'ArrowRight')).toBe(1);
    expect(tabToward(3, 4, 'ArrowRight')).toBe(0);
    expect(tabToward(0, 4, 'ArrowLeft')).toBe(3);
    expect(tabToward(2, 4, 'Home')).toBe(0);
    expect(tabToward(2, 4, 'End')).toBe(3);
  });

  it('leaves every other key, and a key pressed outside the tabs, alone', () => {
    expect(tabToward(1, 4, 'ArrowDown')).toBeUndefined();
    expect(tabToward(1, 4, 'a')).toBeUndefined();
    expect(tabToward(-1, 4, 'ArrowRight')).toBeUndefined();
  });
});
