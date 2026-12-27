import { describe, expect, it } from 'vitest';
import {
  addGenerator,
  applyEdits,
  ASSET_DEFAULTS,
  clipEnd,
  emptyProject,
  makeClip,
  makeTrack,
  overlappingClips,
  type Asset,
  type Clip,
  type ID,
  type Placement,
  type Project,
  type Span,
  type Track,
} from '@tandem/core';
import { filesLoad } from '../src/features/library/pool';
import {
  cutToSnapTo,
  filesGoBetween,
  goesBetween,
  landFiles,
  landMove,
  landNew,
  underIds,
  type DropRules,
  type Landing,
  type Load,
  type NewOptions,
  type Spot,
} from '../src/features/timeline/landing';
import { cutsOn } from '../src/state/edits';
import { makeWay, replacedNotice, soundTrackUnder } from '../src/state/makeWay';

const film = (id: string, seconds: number, hasAudio = true): Asset => ({
  ...ASSET_DEFAULTS,
  id,
  name: `${id}.mp4`,
  kind: 'video',
  duration: seconds,
  hasVideo: true,
  hasAudio,
});

interface Cut {
  p: Project;
  v1: Track;
  v2: Track;
  a1: Track;
  a2: Track;
  /** Three shots on V1 with their sound on A1, called one, two and three: 0-120, 120-240, 240-390. */
  shots: { picture: Clip; sound: Clip }[];
}

function cut(): Cut {
  const v1 = makeTrack('video', 0);
  const v2 = makeTrack('video', 1);
  const a1 = makeTrack('audio', 0);
  const a2 = makeTrack('audio', 1);
  let p = applyEdits(emptyProject(), [
    ...[v1, v2, a1, a2].map((track) => ({ op: 'addTrack', track }) as const),
    ...[film('new', 2), film('mute', 1, false), film('long', 60)].map(
      (asset) => ({ op: 'addAsset', asset }) as const,
    ),
  ]);
  const shots = [['one', 0, 120] as const, ['two', 120, 120] as const, ['three', 240, 150] as const].map(
    ([name, start, duration]) => {
      const init = { name, assetId: 'long', start, duration, linkId: `link-${name}` };
      const picture = makeClip('video', v1.id, init);
      const sound = makeClip('audio', a1.id, init);
      p = applyEdits(p, [
        { op: 'addClip', clip: picture },
        { op: 'addClip', clip: sound },
      ]);
      return { picture, sound };
    },
  );
  return { p, v1, v2, a1, a2, shots };
}

const on = (p: Project, t: Track): string[] =>
  Object.values(p.clips)
    .filter((c) => c.trackId === t.id)
    .sort((a, b) => a.start - b.start)
    .map((c) => `${c.name}@${c.start}-${clipEnd(c)}`);

/** Every sound that is linked to no picture any more, though it was. */
const orphans = (p: Project): string[] =>
  Object.values(p.clips)
    .filter((c) => c.type === 'audio' && c.assetId === 'long')
    .filter((c) => !Object.values(p.clips).some((x) => x.type === 'video' && x.linkId === c.linkId))
    .map((c) => c.name);

/** One more sound track below the others. */
function makeTrackOn(f: Cut): Track {
  const track = makeTrack('audio', 9);
  f.p = applyEdits(f.p, [{ op: 'addTrack', track }]);
  return track;
}

const plain: DropRules = { ripple: false, other: false, linked: true };
const dragged = (clips: Clip[], delta: number, onto?: ID): Placement[] =>
  clips.map((c) => ({
    id: c.id,
    start: c.start + delta,
    trackId: onto && c.type !== 'audio' ? onto : c.trackId,
  }));

describe('whether a drop goes in between', () => {
  it('does on a cut and not elsewhere, and the key turns it round', () => {
    const asked = (ripple: boolean, other: boolean, onCut: boolean, free: boolean) =>
      goesBetween({ ripple, other }, onCut, free);
    expect(asked(false, false, true, false)).toBe(true);
    expect(asked(false, false, false, false)).toBe(false);
    expect(asked(false, true, true, false)).toBe(false);
    expect(asked(false, true, false, false)).toBe(true);
    // Ripple editing makes room wherever something is in the way, and the key replaces.
    expect(asked(true, false, false, false)).toBe(true);
    expect(asked(true, false, true, true)).toBe(true);
    expect(asked(true, false, false, true)).toBe(false);
    expect(asked(true, true, true, false)).toBe(false);
    expect(asked(true, true, false, false)).toBe(false);
  });
});

describe('something new on the timeline', () => {
  const drop = (f: Cut, o: Partial<NewOptions>, load?: Load): { after: Project; r: Landing } => {
    const r = landNew(f.p, load ?? filesLoad(f.p, f.p.assets.new, []), {
      ...plain,
      frame: 0,
      videoTrackId: f.v1.id,
      ...o,
    });
    return { after: applyEdits(f.p, r.edits), r };
  };

  it('makes room on a cut between two clips, for picture and sound', () => {
    const f = cut();
    const { after, r } = drop(f, { frame: 120 });
    const row = ['one@0-120', 'new.mp4@120-180', 'two@180-300', 'three@300-450'];
    expect(on(after, f.v1)).toEqual(row);
    expect(on(after, f.a1)).toEqual(row);
    expect(r).toMatchObject({ mode: 'Insert', lost: [], spans: [{ from: 120, by: 60 }] });
    expect(r.created).toHaveLength(2);
  });

  it('replaces what is under it elsewhere, the sound with the picture', () => {
    const f = cut();
    const { after, r } = drop(f, { frame: 130 });
    const row = ['one@0-120', 'two@120-130', 'new.mp4@130-190', 'two@190-240', 'three@240-390'];
    expect(on(after, f.v1)).toEqual(row);
    expect(on(after, f.a1)).toEqual(row);
    expect(on(after, f.a2)).toEqual([]);
    expect(r).toMatchObject({ mode: 'Overwrite', spans: [] });
    // Half of the shot is still there.
    expect(r.lost).toEqual([]);
  });

  it('replaces on a cut with the key, and says so', () => {
    const f = cut();
    const { after, r } = drop(f, { frame: 120, other: true });
    expect(on(after, f.v1)).toEqual(['one@0-120', 'new.mp4@120-180', 'two@180-240', 'three@240-390']);
    expect(on(after, f.a1)).toEqual(on(after, f.v1));
    expect(r.mode).toBe('Overwrite');
  });

  it('does what it is asked for by name, whatever the place is', () => {
    const f = cut();
    const over = drop(f, { frame: 120, between: false });
    expect(on(over.after, f.v1)).toEqual(['one@0-120', 'new.mp4@120-180', 'two@180-240', 'three@240-390']);
    const into = drop(f, { frame: 60, between: true });
    expect(on(into.after, f.v1).slice(0, 3)).toEqual(['one@0-60', 'new.mp4@60-120', 'one@120-180']);
    // Clips that lose a piece, but not most of it, are told apart from those that are lost.
    expect(over.r.lost).toEqual([]);
    expect(over.r.shortened.map(({ clip, frames }) => `${clip.type} ${clip.name} ${frames}`).sort()).toEqual([
      'audio two 60',
      'video two 60',
    ]);
  });

  it('goes before the first shot at the very start, and behind the last one at the end', () => {
    const f = cut();
    const { after, r } = drop(f, { frame: 0 });
    expect(r).toMatchObject({ mode: 'Insert', orReplaces: true, lost: [], spans: [{ from: 0, by: 60 }] });
    expect(on(after, f.v1)).toEqual(['new.mp4@0-60', 'one@60-180', 'two@180-300', 'three@300-450']);
    expect(on(after, f.a1)).toEqual(on(after, f.v1));
    const over = drop(f, { frame: 0, other: true });
    expect(over.r).toMatchObject({ mode: 'Overwrite', orReplaces: false });
    expect(on(over.after, f.v1)[1]).toBe('one@60-120');
    // Behind the last one nothing is in its way.
    const last = drop(f, { frame: 390 });
    expect(last.r).toMatchObject({ mode: null, orReplaces: false, spans: [] });
    expect(on(last.after, f.v1).at(-1)).toBe('new.mp4@390-450');
    // Where the film begins with nothing, what begins at the start fills that.
    const p = applyEdits(f.p, [
      { op: 'removeClip', id: f.shots[0].picture.id },
      { op: 'removeClip', id: f.shots[0].sound.id },
    ]);
    expect(drop({ ...f, p }, { frame: 0 }).r.mode).toBeNull();
  });

  it('does not push the film along when it is music that begins at the start', () => {
    const f = cut();
    const song = { ...film('song', 20), kind: 'audio' as const, hasVideo: false };
    const p = applyEdits(f.p, [{ op: 'addAsset', asset: song }]);
    const on1 = { frame: 0, videoTrackId: undefined, audioTrackId: f.a1.id };
    const { after, r } = drop({ ...f, p }, on1, filesLoad(p, song, []));
    expect(r.mode).toBe('Add on a free track');
    expect(on(after, f.v1)).toEqual(on(f.p, f.v1));
    expect(on(after, f.a2)).toEqual(['song.mp4@0-600']);
  });

  it('inserts wherever something is in the way with ripple editing on', () => {
    const f = cut();
    const { after, r } = drop(f, { frame: 60, ripple: true });
    expect(on(after, f.v1)).toEqual([
      'one@0-60',
      'new.mp4@60-120',
      'one@120-180',
      'two@180-300',
      'three@300-450',
    ]);
    expect(on(after, f.a1)).toEqual(on(after, f.v1));
    expect(r.mode).toBe('Insert');
    // A title on a track of its own is in nobody's way, and pushes nothing apart.
    const title: Load = {
      length: 90,
      first: 90,
      picture: true,
      sound: false,
      alone: false,
      place: (p, at) => addGenerator(p, 'text', { frame: at.frame, trackId: at.videoTrackId, duration: 90 }),
    };
    const above = drop(f, { frame: 60, ripple: true, videoTrackId: f.v2.id }, title);
    expect(on(above.after, f.v2)).toEqual(['Title@60-150']);
    expect(on(above.after, f.v1)).toEqual(on(f.p, f.v1));
    expect(above.r.mode).toBeNull();
  });

  it('is refused where a linked clip on a locked track would be left behind', () => {
    const f = cut();
    const p = applyEdits(f.p, [{ op: 'updateTrack', id: f.a1.id, patch: { locked: true } }]);
    const { r } = drop({ ...f, p }, { frame: 120 });
    expect(r).toMatchObject({
      edits: [],
      created: [],
      mode: 'No room to insert',
      refused: 'Unlock A1 to insert here: its clips have to move too.',
    });
  });

  it('takes the whole sound of a picture that is covered entirely, wherever it lies', () => {
    const f = cut();
    // The second shot is a split edit: its sound begins 20 frames early and ends 30 frames late.
    const p = applyEdits(f.p, [
      { op: 'updateClip', id: f.shots[0].sound.id, patch: { duration: 100 } },
      { op: 'updateClip', id: f.shots[1].sound.id, patch: { start: 100, duration: 170 } },
      { op: 'updateClip', id: f.shots[2].sound.id, patch: { start: 270, duration: 120 } },
    ]);
    const { after, r } = drop({ ...f, p }, { frame: 120, other: true }, filesLoad(p, film('b', 4), []));
    expect(on(after, f.v1)).toEqual(['one@0-120', 'b.mp4@120-240', 'three@240-390']);
    expect(on(after, f.a1)).toEqual(['one@0-100', 'b.mp4@120-240', 'three@270-390']);
    expect(orphans(after)).toEqual([]);
    expect(replacedNotice(p, r.lost)).toBe('“two” was replaced.');
  });

  it('leaves the sound alone with linked selection off', () => {
    const f = cut();
    const { after, r } = drop(f, { frame: 125, linked: false }, filesLoad(f.p, film('b', 3), []));
    expect(on(after, f.a1)).toEqual(on(f.p, f.a1));
    expect(on(after, f.a2)).toEqual(['b.mp4@125-215']);
    expect(replacedNotice(f.p, r.lost)).toBe('Most of “two” was replaced.');
  });

  it('puts the sound on a free track when something else is where it would go', () => {
    const f = cut();
    // Music on the track of the sound, where the new sound would reach.
    const p = applyEdits(f.p, [
      { op: 'removeClip', id: f.shots[1].sound.id },
      { op: 'removeClip', id: f.shots[1].picture.id },
      { op: 'addClip', clip: makeClip('audio', f.a1.id, { name: 'music', start: 130, duration: 100 }) },
    ]);
    const { after } = drop({ ...f, p }, { frame: 90 });
    expect(on(after, f.v1)).toEqual(['one@0-90', 'new.mp4@90-150', 'three@240-390']);
    expect(on(after, f.a1)).toEqual(['one@0-90', 'music@130-230', 'three@240-390']);
    expect(on(after, f.a2)).toEqual(['new.mp4@90-150']);
  });

  it('puts the sound where the sound of the shot it covers is, also when a track above is free', () => {
    const f = cut();
    const p = applyEdits(f.p, [{ op: 'updateClip', id: f.shots[1].sound.id, patch: { trackId: f.a2.id } }]);
    const { after } = drop({ ...f, p }, { frame: 130 });
    expect(on(after, f.a2)).toEqual(['two@120-130', 'new.mp4@130-190', 'two@190-240']);
    expect(on(after, f.a1)).toEqual(['one@0-120', 'three@240-390']);
  });

  it('changes nothing where it cannot be put down after all', () => {
    const f = cut();
    const none: Load = {
      length: 60,
      first: 60,
      picture: true,
      sound: true,
      alone: false,
      place: () => ({ edits: [], created: [] }),
    };
    for (const frame of [120, 130]) {
      expect(drop(f, { frame }, none).r).toMatchObject({ edits: [], created: [], lost: [], spans: [] });
    }
  });

  it('goes over a part of a shot in the middle of it, and says so beside the pointer', () => {
    const f = cut();
    const { after, r } = drop(f, { frame: 30 });
    expect(on(after, f.v1)).toEqual([
      'one@0-30',
      'new.mp4@30-90',
      'one@90-120',
      'two@120-240',
      'three@240-390',
    ]);
    expect(on(after, f.a1)).toEqual(on(after, f.v1));
    expect(r).toMatchObject({ mode: 'Overwrite', orInserts: true, orReplaces: false });
    // Where nothing is in its way there is nothing to say.
    expect(drop(f, { frame: 400 }).r).toMatchObject({ mode: null, orInserts: false });
    // The key is held already, and with ripple editing on the key is not what makes room.
    expect(drop(f, { frame: 120, other: true }).r).toMatchObject({ mode: 'Overwrite', orInserts: false });
    expect(drop(f, { frame: 30, ripple: true, other: true }).r).toMatchObject({ orInserts: false });
  });

  it('leaves the voice of the shot alone that a picture without sound is dropped on', () => {
    const f = cut();
    const mute = filesLoad(f.p, f.p.assets.mute, []);
    const { after } = drop(f, { frame: 30 }, mute);
    expect(on(after, f.v1).slice(0, 3)).toEqual(['one@0-30', 'mute.mp4@30-60', 'one@60-120']);
    // Cut where the second picture begins, which is not heard: each of them has its own then.
    expect(on(after, f.a1).slice(0, 2)).toEqual(['one@0-60', 'one@60-120']);
    // Over the end of one shot and the beginning of the next both voices stay whole.
    const across = drop(f, { frame: 105 }, mute).after;
    expect(on(across, f.v1).slice(0, 3)).toEqual(['one@0-105', 'mute.mp4@105-135', 'two@135-240']);
    expect(on(across, f.a1)).toEqual(on(f.p, f.a1));
  });

  it('makes room for all the files that are dropped together', () => {
    const f = cut();
    const load = filesLoad(f.p, f.p.assets.new, [f.p.assets.mute, f.p.assets.new]);
    const { after, r } = drop(f, { frame: 120 }, load);
    expect(r.spans).toEqual([{ from: 120, by: 150 }]);
    expect(on(after, f.v1)).toEqual([
      'one@0-120',
      'new.mp4@120-180',
      'mute.mp4@180-210',
      'new.mp4@210-270',
      'two@270-390',
      'three@390-540',
    ]);
    expect(overlappingClips(after).size).toBe(0);
    expect(r.created).toHaveLength(5);
  });
});

describe('clips that are moved', () => {
  const move = (
    f: Cut,
    placements: Placement[],
    o: Partial<Parameters<typeof landMove>[2]> = {},
  ): { after: Project; r: Landing } => {
    const r = landMove(f.p, placements, {
      ...plain,
      onto: placements[0].trackId,
      begins: placements[0].start,
      copy: false,
      byPicture: true,
      ...o,
    });
    return { after: applyEdits(f.p, r.edits), r };
  };

  it('go in at a cut between two others, and the place they came from closes', () => {
    const f = cut();
    const third = f.shots[2];
    const { after, r } = move(f, dragged([third.picture, third.sound], -120));
    expect(on(after, f.v1)).toEqual(['one@0-120', 'three@120-270', 'two@270-390']);
    expect(on(after, f.a1)).toEqual(on(after, f.v1));
    expect(r).toMatchObject({ mode: 'Insert', at: 120, lost: [], refused: null });
  });

  it('go before the shot whose beginning they are taken to, which for the one before it is where it was', () => {
    const f = cut();
    const first = f.shots[0];
    const clips = [first.picture, first.sound];
    // It comes before the second shot as it is, and that is not to go for it.
    const { r } = move(f, dragged(clips, 120));
    expect(r).toMatchObject({ edits: [], mode: null, lost: [] });
    // The key asks for the other thing.
    const over = move(f, dragged(clips, 120), { other: true });
    expect(on(over.after, f.v1)).toEqual(['one@120-240', 'three@240-390']);
    expect(on(over.after, f.a1)).toEqual(on(over.after, f.v1));
    expect(replacedNotice(f.p, over.r.lost)).toBe('“two” was replaced.');
    // Back where it was it does nothing, and nothing is said about it.
    const back = move(f, dragged(clips, 0));
    expect(back.r).toMatchObject({ edits: [], mode: null, lost: [] });
  });

  it('leave the voice alone that a picture without sound is laid over, whatever else is in the hand', () => {
    const f = cut();
    const init = { assetId: 'mute', name: 'mute', start: 400, duration: 30 };
    const mute = makeClip('video', f.v2.id, init);
    const song = makeClip('audio', f.a2.id, { ...init, name: 'song' });
    for (const clip of [mute, song]) f.p = applyEdits(f.p, [{ op: 'addClip', clip }]);
    for (const clips of [[mute], [mute, song]]) {
      const { after, r } = move(f, dragged(clips, -370, f.v1.id));
      expect(on(after, f.v1).slice(0, 3)).toEqual(['one@0-30', 'mute@30-60', 'one@60-120']);
      expect(on(after, f.a1).slice(0, 2)).toEqual(['one@0-60', 'one@60-120']);
      expect(r).toMatchObject({ mode: 'Overwrite', orInserts: true });
    }
  });

  it('go before the first shot at the very start, whichever half is held', () => {
    const f = cut();
    const third = f.shots[2];
    const row = ['three@0-150', 'one@150-270', 'two@270-390'];
    for (const clips of [
      [third.picture, third.sound],
      [third.sound, third.picture],
    ]) {
      const { after, r } = move(f, dragged(clips, -240), { byPicture: clips[0] === third.picture });
      expect(on(after, f.v1)).toEqual(row);
      expect(on(after, f.a1)).toEqual(row);
      expect(r).toMatchObject({ mode: 'Insert', orReplaces: true, at: 0, lost: [] });
    }
    // A sound that is held alone is laid over the one there: the shots do not change places for it.
    const alone = move(f, dragged([third.sound], -240), { linked: false, byPicture: false });
    expect(alone.r.mode).toBe('Overwrite');
    expect(on(alone.after, f.v1)).toEqual(on(f.p, f.v1));
    // A copy goes before the shot it is of as well.
    const first = f.shots[0];
    const copied = move(f, dragged([first.picture, first.sound], 0), { copy: true });
    expect(copied.r).toMatchObject({ mode: 'Insert a copy', at: 0 });
    expect(on(copied.after, f.v1)).toEqual(['one@0-120', 'one@120-240', 'two@240-360', 'three@360-510']);
  });

  it('go before the first shot too where the sound leads and keeps the picture from the start', () => {
    const f = cut();
    const third = f.shots[2];
    // The sound of the third shot begins 12 frames before its picture, over the end of the second.
    const p = applyEdits(f.p, [
      { op: 'updateClip', id: f.shots[1].sound.id, patch: { duration: 108 } },
      { op: 'updateClip', id: third.sound.id, patch: { start: 228, duration: 162 } },
    ]);
    const clips = [p.clips[third.picture.id], p.clips[third.sound.id]];
    const { after, r } = move({ ...f, p }, dragged(clips, -228));
    expect(r).toMatchObject({ mode: 'Insert', at: 0, lost: [] });
    expect(on(after, f.v1)).toEqual(['three@12-162', 'one@162-282', 'two@282-402']);
    expect(on(after, f.a1)).toEqual(['three@0-162', 'one@162-282', 'two@282-390']);
  });

  it('replace a pair as a pair, also from another track', () => {
    const f = cut();
    const pair = {
      name: 'cutaway',
      assetId: 'long',
      start: 500,
      duration: 120,
      linkId: 'link-cutaway',
    };
    const picture = makeClip('video', f.v2.id, pair);
    const sound = makeClip('audio', f.a2.id, pair);
    const p = applyEdits(f.p, [
      { op: 'addClip', clip: picture },
      { op: 'addClip', clip: sound },
    ]);
    const placements = dragged([picture, sound], -380, f.v1.id);
    const { after, r } = move({ ...f, p }, placements, { other: true });
    expect(on(after, f.v1)).toEqual(['one@0-120', 'cutaway@120-240', 'three@240-390']);
    expect(on(after, f.a1)).toEqual(['one@0-120', 'cutaway@120-240', 'three@240-390']);
    expect(on(after, f.a2)).toEqual([]);
    expect(orphans(after)).toEqual([]);
    expect(r.mode).toBe('Overwrite');
    // A copy of the pair does the same.
    const copied = move({ ...f, p }, placements, { other: false, begins: 121, copy: true });
    expect(on(copied.after, f.a1)).toEqual(['one@0-120', 'cutaway@120-240', 'three@240-390']);
    expect(on(copied.after, f.a2)).toEqual(['cutaway@500-620']);
    // With linked selection off, picture and sound are two, and each goes where it was taken.
    const apart = move({ ...f, p }, placements, { other: true, linked: false });
    expect(on(apart.after, f.a1)).toEqual(on(p, f.a1));
    expect(on(apart.after, f.a2)).toEqual(['cutaway@120-240']);
  });

  it('take their sound to no track where something else goes that is moved with them', () => {
    const f = cut();
    const pair = { name: 'cutaway', assetId: 'long', start: 500, duration: 120, linkId: 'link-cutaway' };
    const picture = makeClip('video', f.v2.id, pair);
    const sound = makeClip('audio', f.a2.id, pair);
    const music = makeClip('audio', f.a1.id, { name: 'music', start: 520, duration: 50 });
    const p = applyEdits(
      f.p,
      [picture, sound, music].map((clip) => ({ op: 'addClip', clip })),
    );
    const all = dragged([picture, sound, music], -380, f.v1.id);
    const { after } = move({ ...f, p }, all, { other: true });
    expect(on(after, f.v1)).toEqual(['one@0-120', 'cutaway@120-240', 'three@240-390']);
    expect(on(after, f.a1)).toEqual(['one@0-120', 'music@140-190', 'three@240-390']);
    expect(on(after, f.a2)).toEqual(['cutaway@120-240']);
    // Held by its sound, it is that which says where it goes.
    const held = move({ ...f, p }, all.slice(0, 2), { other: true, byPicture: false });
    expect(on(held.after, f.a2)).toEqual(['cutaway@120-240']);
  });

  it('leave their sound on its track when they stay on theirs', () => {
    const f = cut();
    // The sound of the second shot is on a track of its own.
    const p = applyEdits(f.p, [{ op: 'updateClip', id: f.shots[1].sound.id, patch: { trackId: f.a2.id } }]);
    const third = f.shots[2];
    const { after } = move({ ...f, p }, dragged([third.picture, third.sound], -20));
    expect(on(after, f.v1)).toEqual(['one@0-120', 'two@120-220', 'three@220-370']);
    expect(on(after, f.a1)).toEqual(['one@0-120', 'three@220-370']);
    expect(on(after, f.a2)).toEqual(['two@120-220']);
  });

  it('keep to their tracks when it is a sound that is held', () => {
    const f = cut();
    const music = makeClip('audio', f.a2.id, { name: 'music', start: 400, duration: 50 });
    const p = applyEdits(f.p, [{ op: 'addClip', clip: music }]);
    const { after } = move({ ...f, p }, dragged([music], -300), { byPicture: false });
    expect(on(after, f.a2)).toEqual(['music@100-150']);
    expect(on(after, f.a1)).toEqual(on(f.p, f.a1));
  });

  it('close up behind them with ripple editing on, and leave the place open without', () => {
    const f = cut();
    const first = f.shots[0];
    const away = dragged([first.picture, first.sound], 390);
    expect(on(move(f, away).after, f.v1)).toEqual(['two@120-240', 'three@240-390', 'one@390-510']);
    const { after } = move(f, away, { ripple: true });
    expect(on(after, f.v1)).toEqual(['two@0-120', 'three@120-270', 'one@270-390']);
    expect(on(after, f.a1)).toEqual(on(after, f.v1));
    // With the key they are only laid down there.
    const only = move(f, away, { ripple: true, other: true }).after;
    expect(on(only, f.v1)).toEqual(['two@120-240', 'three@240-390', 'one@390-510']);
  });

  it('close nothing behind them that stood by themselves', () => {
    const f = cut();
    const title = makeClip('text', f.v2.id, { name: 'title', start: 10, duration: 60 });
    const next = makeClip('text', f.v2.id, { name: 'next', start: 200, duration: 60 });
    const p = applyEdits(f.p, [
      { op: 'addClip', clip: title },
      { op: 'addClip', clip: next },
    ]);
    const { after, r } = move({ ...f, p }, dragged([title], 300), { ripple: true });
    expect(on(after, f.v2)).toEqual(['next@200-260', 'title@310-370']);
    expect(r.spans).toEqual([]);
  });

  it('stay where they are, with the reason, where what is there cannot make room', () => {
    const f = cut();
    const third = f.shots[2];
    const p = applyEdits(f.p, [
      { op: 'updateTrack', id: f.a1.id, patch: { locked: true } },
      { op: 'updateClip', id: third.picture.id, patch: { linkId: null } },
    ]);
    const { r } = move({ ...f, p }, dragged([third.picture], -120));
    expect(r).toMatchObject({
      edits: [],
      mode: 'No room to insert',
      refused: 'Unlock A1 to insert here: its clips have to move too.',
    });
  });

  it('go in as copies on a cut, and over what is there elsewhere', () => {
    const f = cut();
    const first = f.shots[0];
    // The cut at its own end is one: the clip it is a copy of stays.
    const clips = [first.picture, first.sound];
    const { after, r } = move(f, dragged(clips, 120), { copy: true });
    expect(on(after, f.v1)).toEqual(['one@0-120', 'one@120-240', 'two@240-360', 'three@360-510']);
    expect(on(after, f.a1)).toEqual(on(after, f.v1));
    expect(r).toMatchObject({ mode: 'Insert a copy', at: 120, spans: [{ from: 120, by: 120 }] });
    expect(r.created).toHaveLength(2);
    const over = move(f, dragged(clips, 130), { copy: true });
    expect(on(over.after, f.v1)).toEqual(['one@0-120', 'two@120-130', 'one@130-250', 'three@250-390']);
    expect(on(over.after, f.a1)).toEqual(on(over.after, f.v1));
    expect(over.r).toMatchObject({ mode: 'Duplicate', at: null });
    expect(replacedNotice(f.p, over.r.lost)).toBe('Most of “two” was replaced.');
  });

  it('make room with ripple editing on wherever another clip is in the way', () => {
    const f = cut();
    const third = f.shots[2];
    // Into the middle of the first shot: it goes to the nearest cut, and nothing is lost.
    const { after, r } = move(f, dragged([third.picture, third.sound], -170), { ripple: true });
    expect(r).toMatchObject({ mode: 'Insert', at: 120, lost: [] });
    expect(on(after, f.v1)).toEqual(['one@0-120', 'three@120-270', 'two@270-390']);
    // It is a clip on any of the tracks that is in the way, and not only on the one that is held.
    const title = makeClip('text', f.v2.id, { name: 'title', start: 400, duration: 60 });
    const p = applyEdits(f.p, [{ op: 'addClip', clip: title }]);
    const both = move({ ...f, p }, dragged([title, third.picture], -20), { ripple: true });
    expect(both.r.mode).toBe('Insert');
    expect(both.r.lost).toEqual([]);
  });

  it('have the same copies from one step of the pointer to the next', () => {
    const f = cut();
    const clips = [f.shots[0].picture, f.shots[0].sound];
    const ids: ID[] = [];
    const first = underIds(move(f, dragged(clips, 130), { copy: true }).r, ids, []);
    const next = underIds(move(f, dragged(clips, 140), { copy: true }).r, ids, []);
    expect(next.created).toEqual(first.created);
    expect(next.created).toEqual(ids);
    const after = applyEdits(f.p, next.edits);
    expect(next.created.map((id) => after.clips[id].start)).toEqual([140, 140]);
  });
});

describe('the beginning of a shot with a gap in front of it', () => {
  /** The shots of `cut` with 200 frames of nothing between the first and the second. */
  function apart(): Cut {
    const f = cut();
    const later = f.shots
      .slice(1)
      .flatMap(({ picture, sound }) => [picture, sound])
      .map((c) => ({ op: 'updateClip', id: c.id, patch: { start: c.start + 200 } }) as const);
    return { ...f, p: applyEdits(f.p, later) };
  }
  const drop = (f: Cut, frame: number, o: Partial<NewOptions> = {}) => {
    const load = filesLoad(f.p, f.p.assets.new, []);
    const r = landNew(f.p, load, { ...plain, frame, videoTrackId: f.v1.id, ...o });
    return { r, after: applyEdits(f.p, r.edits) };
  };

  it('is where something new makes room, and the key overwrites there', () => {
    const f = apart();
    const { r, after } = drop(f, 320);
    const row = ['one@0-120', 'new.mp4@320-380', 'two@380-500', 'three@500-650'];
    expect(on(after, f.v1)).toEqual(row);
    expect(on(after, f.a1)).toEqual(row);
    expect(r).toMatchObject({ mode: 'Insert', orReplaces: true, lost: [] });
    const over = drop(f, 320, { other: true });
    expect(on(over.after, f.v1)).toEqual(['one@0-120', 'new.mp4@320-380', 'two@380-440', 'three@440-590']);
    expect(over.r.mode).toBe('Overwrite');
    // In the gap itself it lies there, and nothing moves.
    const inside = drop(f, 260);
    expect(on(inside.after, f.v1)).toEqual(['one@0-120', 'new.mp4@260-320', 'two@320-440', 'three@440-590']);
    expect(inside.r).toMatchObject({ mode: null, spans: [] });
  });

  it('is where a shot that is moved makes room, whichever half is held', () => {
    const f = apart();
    const { picture, sound } = f.shots[2];
    const clips = [f.p.clips[picture.id], f.p.clips[sound.id]];
    for (const onto of [f.v1.id, f.a1.id]) {
      const r = landMove(f.p, dragged(clips, -120), {
        ...plain,
        onto,
        begins: 320,
        copy: false,
        byPicture: onto === f.v1.id,
      });
      const after = applyEdits(f.p, r.edits);
      expect(on(after, f.v1)).toEqual(['one@0-120', 'three@320-470', 'two@470-590']);
      expect(on(after, f.a1)).toEqual(on(after, f.v1));
      expect(r).toMatchObject({ mode: 'Insert', lost: [] });
    }
  });

  it('is where files from the computer go in between too', () => {
    const f = apart();
    const spot = { ...plain, seq: f.p.seq, frame: 320, trackId: f.v1.id };
    expect(filesGoBetween(f.p, spot)).toBe(true);
    const after = applyEdits(f.p, landFiles(f.p, [film('b', 2)], spot).edits);
    expect(on(after, f.v1)).toEqual(['one@0-120', 'b.mp4@320-380', 'two@380-500', 'three@500-650']);
  });

  it('is no place to go in between on a track above, nor for sound, which would open the film', () => {
    const f = apart();
    const title = makeClip('text', f.v2.id, { name: 'title', start: 200, duration: 60 });
    const noise = makeClip('audio', f.a2.id, { name: 'noise', assetId: 'long', start: 200, duration: 60 });
    const p = applyEdits(f.p, [
      { op: 'addClip', clip: title },
      { op: 'addClip', clip: noise },
    ]);
    expect(cutsOn(p, f.v1.id)).toEqual([0, 320, 440]);
    expect(cutsOn(p, f.v2.id)).toEqual([]);
    expect(cutsOn(p, f.a2.id)).toEqual([]);
    expect(cutsOn(p, f.a1.id)).toEqual([440]);
  });

  it('draws something that is held near it by its beginning, unless its end is nearer and it fits', () => {
    const f = apart();
    const held = (frame: number, length: number, leaving?: ReadonlySet<ID>) =>
      cutToSnapTo(f.p, { frame, until: frame + length, onto: f.v1.id, leaving }, 40);
    expect(held(310, 100)).toBe(320);
    expect(held(335, 100)).toBe(320);
    expect(held(270, 100)).toBeNull();
    // Twenty frames long: the edge that is nearer says which side of the cut it goes to.
    expect(held(295, 20)).toBeNull();
    expect(held(312, 20)).toBe(320);
    // Between two shots that touch there is nothing to fill.
    expect(held(428, 20)).toBe(440);
    // With the second in the hand, what is in front of the third is a gap.
    const second = new Set([f.shots[1].picture.id]);
    expect(held(425, 20, second)).toBeNull();
    // Before it is known how long it is, its beginning is all there is to go by.
    expect(cutToSnapTo(f.p, { frame: 295, onto: f.v1.id }, 40)).toBe(320);
    expect(cutToSnapTo(f.p, { frame: 295, onto: undefined }, 40)).toBeNull();
  });
});

describe('music under the film', () => {
  it('is not cut by a drop on a cut above it, wherever that comes from', () => {
    const f = cut();
    const music = makeClip('audio', f.a2.id, { name: 'music', assetId: 'long', start: 0, duration: 390 });
    const title = makeClip('text', f.v2.id, { name: 'title', start: 60, duration: 120 });
    const p = applyEdits(f.p, [
      { op: 'addClip', clip: music },
      { op: 'addClip', clip: title },
    ]);
    const third = [f.shots[2].picture, f.shots[2].sound];
    const move = { ...plain, onto: f.v1.id, begins: 120, byPicture: true };
    const landings: Record<string, Landing> = {
      file: landNew(p, filesLoad(p, p.assets.new, []), { ...plain, frame: 120, videoTrackId: f.v1.id }),
      moved: landMove(p, dragged(third, -120), { ...move, copy: false }),
      copied: landMove(p, dragged(third, -120), { ...move, copy: true }),
      computer: landFiles(p, [film('b', 2)], { ...plain, seq: p.seq, frame: 120, trackId: f.v1.id }),
    };
    for (const [what, r] of Object.entries(landings)) {
      const after = applyEdits(p, r.edits);
      expect(r.mode, what).toMatch(/^Insert/);
      expect(after.clips[music.id], what).toBe(p.clips[music.id]);
      expect(after.clips[title.id], what).toBe(p.clips[title.id]);
      expect(on(after, f.v1), what).toHaveLength(what === 'moved' ? 3 : 4);
      expect(on(after, f.a2), what).toHaveLength(1);
      expect(overlappingClips(after).size, what).toBe(0);
    }
  });

  it('is where the sound of what goes in is not laid down', () => {
    const f = cut();
    // The film without sound of its own, and the music on the track that sound would go to.
    const p = applyEdits(f.p, [
      ...f.shots.map(({ sound }) => ({ op: 'removeClip', id: sound.id }) as const),
      { op: 'addClip', clip: makeClip('audio', f.a1.id, { name: 'music', start: 0, duration: 390 }) },
    ]);
    const r = landNew(p, filesLoad(p, p.assets.new, []), { ...plain, frame: 120, videoTrackId: f.v1.id });
    const after = applyEdits(p, r.edits);
    expect(on(after, f.a1)).toEqual(['music@0-390']);
    expect(on(after, f.a2)).toEqual(['new.mp4@120-180']);
  });
});

describe('a sound alone', () => {
  const file = (id: string, seconds: number): Asset => ({
    ...film(id, seconds),
    name: id,
    kind: 'audio',
    hasVideo: false,
  });
  const lanes = (p: Project): string[][] =>
    Object.values(p.tracks)
      .filter((t) => t.kind === 'audio')
      .sort((a, b) => a.order - b.order)
      .map((t) => on(p, t));
  const FILM = ['one@0-120', 'two@120-240', 'three@240-390'];
  const drop = (f: Cut, frame: number, o: Partial<NewOptions> = {}, files = [file('song', 4)]) => {
    const load = filesLoad(f.p, files[0], files.slice(1));
    const r = landNew(f.p, load, { ...plain, frame, audioTrackId: f.a1.id, ...o });
    const after = applyEdits(f.p, r.edits);
    expect(overlappingClips(after).size).toBe(0);
    return { r, after };
  };
  const put = (f: Cut, t: Track, ...clips: [name: string, start: number, end: number][]): Clip[] => {
    const made = clips.map(([name, start, end]) =>
      makeClip('audio', t.id, { name, assetId: 'long', start, duration: end - start }),
    );
    f.p = applyEdits(
      f.p,
      made.map((clip) => ({ op: 'addClip', clip }) as const),
    );
    return made;
  };
  const move = (f: Cut, clips: Clip[], delta: number, o: Partial<Parameters<typeof landMove>[2]> = {}) => {
    const shift = o.onto ? { trackId: o.onto } : {};
    const placements = dragged(clips, delta).map((m) => ({ ...m, ...shift }));
    const r = landMove(f.p, placements, {
      ...plain,
      onto: placements[0].trackId,
      begins: Math.min(...placements.map((m) => m.start)),
      copy: false,
      byPicture: false,
      ...o,
    });
    const after = applyEdits(f.p, r.edits);
    expect(overlappingClips(after).size).toBe(0);
    expect(on(after, f.v1)).toEqual(FILM);
    return { r, after };
  };

  it('goes to a track that is free, on a cut of the film and in the middle of a shot', () => {
    for (const frame of [0, 120, 60]) {
      const f = cut();
      const { r, after } = drop(f, frame);
      expect(on(after, f.v1)).toEqual(FILM);
      expect(lanes(after)).toEqual([FILM, [`song@${frame}-${frame + 120}`]]);
      expect(r).toMatchObject({
        mode: 'Add on a free track',
        orReplaces: true,
        lost: [],
        spans: [],
        at: null,
      });
      expect(r.created).toHaveLength(1);
    }
  });

  it('stays where it is dropped when there is room, also on the track of the film', () => {
    const f = cut();
    const { r, after } = drop(f, 390);
    expect(lanes(after)[0]).toEqual([...FILM, 'song@390-510']);
    expect(r).toMatchObject({ mode: null, orReplaces: false });
  });

  it('passes over a track that is locked, muted, taken or the film’s own, and makes one when none is left', () => {
    const f = cut();
    const a3 = makeTrack('audio', 2);
    f.p = applyEdits(f.p, [{ op: 'addTrack', track: a3 }]);
    const set = (id: ID, patch: Partial<Track>): Cut => ({
      ...f,
      p: applyEdits(f.p, [{ op: 'updateTrack', id, patch }]),
    });
    expect(lanes(drop(f, 120).after)).toEqual([FILM, ['song@120-240'], []]);
    for (const patch of [{ locked: true }, { muted: true }])
      expect(lanes(drop(set(f.a2.id, patch), 120).after)).toEqual([FILM, [], ['song@120-240']]);
    put(f, f.a2, ['noise', 230, 250]);
    expect(lanes(drop(f, 120).after)).toEqual([FILM, ['noise@230-250'], ['song@120-240']]);
    // The next one down comes first, and what is above it before a new one.
    expect(lanes(drop(f, 130, { audioTrackId: f.a2.id }).after)[2]).toEqual(['song@130-250']);
    put(f, a3, ['other', 0, 390]);
    const { r, after } = drop(f, 120);
    expect(lanes(after)).toEqual([FILM, ['noise@230-250'], ['other@0-390'], ['song@120-240']]);
    expect(r).toMatchObject({ mode: 'Add on a new track', orReplaces: true });
    // The film has no sound behind its end, and a song is not laid there by itself.
    expect(lanes(drop(f, 390, { audioTrackId: undefined }).after)[1]).toEqual([
      'noise@230-250',
      'song@390-510',
    ]);
  });

  it('replaces what is under the pointer with the key, on a cut and elsewhere', () => {
    for (const frame of [120, 130]) {
      const f = cut();
      const { r, after } = drop(f, frame, { other: true });
      expect(on(after, f.v1)).toEqual(FILM);
      expect(lanes(after)[0]).toContain(`song@${frame}-${frame + 120}`);
      expect(lanes(after)[1]).toEqual([]);
      expect(r).toMatchObject({ mode: 'Overwrite', orReplaces: false });
    }
  });

  it('makes room with ripple editing on, and when that is asked for by name', () => {
    for (const o of [{ ripple: true }, { between: true }]) {
      const f = cut();
      const { r, after } = drop(f, 120, o);
      expect(r).toMatchObject({ mode: 'Insert', spans: [{ from: 120, by: 120 }] });
      expect(on(after, f.v1)).toEqual(['one@0-120', 'two@240-360', 'three@360-510']);
    }
  });

  it('is several files as well, which go to one track that has room for them all', () => {
    const f = cut();
    put(f, f.a2, ['noise', 250, 260]);
    const { r, after } = drop(f, 120, {}, [file('song', 4), file('voice', 1)]);
    expect(lanes(after)).toEqual([FILM, ['noise@250-260'], ['song@120-240', 'voice@240-270']]);
    expect(r.mode).toBe('Add on a new track');
    // With a picture among them they make room, as any picture does.
    expect(drop(f, 120, {}, [file('song', 4), f.p.assets.new]).r.mode).toBe('Insert');
  });

  it('is what comes from the computer too', () => {
    const f = cut();
    const spot = { ...plain, seq: f.p.seq, frame: 120, trackId: f.a1.id };
    expect(filesGoBetween(f.p, spot, true)).toBe(false);
    expect(filesGoBetween(f.p, { ...spot, other: true }, true)).toBe(false);
    expect(filesGoBetween(f.p, { ...spot, ripple: true }, true)).toBe(true);
    const r = landFiles(f.p, [file('song', 4), file('voice', 1)], spot);
    const after = applyEdits(f.p, r.edits);
    expect(r.mode).toBeNull();
    expect(on(after, f.v1)).toEqual(FILM);
    expect(lanes(after)).toEqual([FILM, ['song@120-240', 'voice@240-270']]);
  });

  it('changes places with those it is taken between, and nothing else moves', () => {
    const f = cut();
    const [a, b, c, d] = put(f, f.a2, ['a', 0, 40], ['b', 40, 100], ['c', 110, 140], ['d', 140, 200]);
    const music = put(f, makeTrackOn(f), ['music', 100, 300]);
    const rows = (clips: Clip[], to: number) => {
      const { r, after } = move(f, clips, to - Math.min(...clips.map((x) => x.start)));
      expect(after.clips[music[0].id]).toBe(f.p.clips[music[0].id]);
      expect(r).toMatchObject({ mode: 'Insert', orReplaces: true, spans: [], lost: [] });
      const places = new Map(Object.values(after.clips).map((x) => [x.id, x.start]));
      expect(r.placed!.map((m) => [m.id, m.start])).toEqual(clips.map((x) => [x.id, places.get(x.id)]));
      expect(r.at).toBe(Math.min(...r.placed!.map((m) => m.start)));
      return on(after, f.a2);
    };
    // Towards the front, and what it leaves closes as far as it was closed: the gap before c stays.
    expect(rows([d], 40)).toEqual(['a@0-40', 'd@40-100', 'b@100-160', 'c@170-200']);
    expect(rows([b], 0)).toEqual(['b@0-60', 'a@60-100', 'c@110-140', 'd@140-200']);
    // Towards the end, where the cut moves up with the pieces that come forward.
    expect(rows([a], 140)).toEqual(['b@0-60', 'c@70-100', 'a@100-140', 'd@140-200']);
    // Several at once keep their distance.
    expect(rows([b, c], 0)).toEqual(['b@0-60', 'c@70-100', 'a@100-140', 'd@140-200']);
  });

  it('goes elsewhere where it is no cut, or a sound would come apart from its picture', () => {
    const f = cut();
    const [a, b] = put(f, f.a2, ['a', 0, 40], ['b', 200, 260]);
    const free = (r: Landing) => expect(r).toMatchObject({ mode: 'Move to a new track', orReplaces: true });
    // In front of a sound with nothing before it, and in the middle of one.
    for (const delta of [200, 210]) {
      const { r, after } = move(f, [a], delta);
      free(r);
      expect(lanes(after)).toEqual([FILM, ['b@200-260'], [`a@${delta}-${delta + 40}`]]);
      expect(r.placed).toEqual([{ id: a.id, start: delta, trackId: after.clips[a.id].trackId }]);
    }
    // To a cut on the track of the film: another track, and nothing of the film moves.
    const onto = move(f, [b], -80, { onto: f.a1.id });
    expect(onto.r.mode).toBe('Move to a free track');
    expect(lanes(onto.after)).toEqual([FILM, ['a@0-40', 'b@120-180']]);
    const g = cut();
    const [last] = put(g, g.a1, ['last', 390, 400]);
    const back = move(g, [last], -150);
    expect(back.r.mode).toBe('Move to a free track');
    expect(lanes(back.after)).toEqual([FILM, ['last@240-250']]);
  });

  it('is replaced by one that is moved onto it with the key, and by none without', () => {
    const f = cut();
    const [, b] = put(f, f.a2, ['a', 0, 40], ['b', 40, 100]);
    const { r, after } = move(f, [b], -40, { other: true });
    expect(on(after, f.a2)).toEqual(['b@0-60']);
    expect(r).toMatchObject({ mode: 'Overwrite', orReplaces: false });
    expect(replacedNotice(f.p, r.lost)).toBe('“a” was replaced.');
  });

  it('is copied to a track that is free, and the original stays', () => {
    const f = cut();
    const [a] = put(f, f.a2, ['a', 0, 40], ['b', 40, 100]);
    const { r, after } = move(f, [a], 40, { copy: true });
    expect(lanes(after)).toEqual([FILM, ['a@0-40', 'b@40-100'], ['a@40-80']]);
    expect(r).toMatchObject({ mode: 'Duplicate on a new track', orReplaces: true });
    // On itself as well, and where there is room it goes there.
    expect(lanes(move(f, [a], 10, { copy: true }).after)[2]).toEqual(['a@10-50']);
    const behind = move(f, [a], 100, { copy: true });
    expect(behind.r.mode).toBe('Duplicate');
    expect(on(behind.after, f.a2)).toEqual(['a@0-40', 'b@40-100', 'a@100-140']);
    // The copy of the sound of a shot is linked to nothing, so it is a sound alone.
    const sound = move(f, [f.shots[0].sound], 120, { copy: true });
    expect(lanes(sound.after)).toEqual([FILM, ['a@0-40', 'b@40-100', 'one@120-240']]);
  });

  it('takes the others in the hand along, each row to a track of its own', () => {
    const f = cut();
    const a3 = makeTrackOn(f);
    const [a, c] = put(f, f.a2, ['a', 0, 40], ['c', 100, 140]);
    const [b] = put(f, a3, ['b', 0, 40]);
    const { r, after } = move(f, [a, b], 100);
    // Theirs is free for b, and a goes past it.
    expect(lanes(after)).toEqual([FILM, ['c@100-140'], ['b@100-140'], ['a@100-140']]);
    expect(r.mode).toBe('Move to a new track');
    expect(after.clips[c.id]).toBe(f.p.clips[c.id]);
  });

  it('has the same new track from one step of the pointer to the next', () => {
    const f = cut();
    const [a] = put(f, f.a2, ['a', 0, 40], ['b', 40, 100]);
    const [ids, tracks]: ID[][] = [[], []];
    for (const [delta, copy] of [
      [50, true],
      [60, true],
      [60, false],
    ] as const) {
      const r = underIds(move(f, [a], delta, { copy }).r, ids, tracks);
      expect(tracks).toHaveLength(1);
      expect(r.placed).toEqual([{ id: a.id, start: delta, trackId: tracks[0] }]);
      const after = applyEdits(f.p, r.edits);
      expect(on(after, after.tracks[tracks[0]])).toEqual([`a@${delta}-${delta + 40}`]);
    }
  });
});

describe('files from the computer', () => {
  const files = [film('b', 2), film('c', 1, false)];
  const drop = (f: Cut, o: Partial<Spot>) => {
    const spot = { ...plain, seq: f.p.seq, frame: 0, trackId: f.v1.id, ...o };
    const r = landFiles(f.p, files, spot);
    return { after: applyEdits(f.p, r.edits), r, between: filesGoBetween(f.p, spot) };
  };

  it('go in between on a cut, one after another', () => {
    const f = cut();
    const { after, r, between } = drop(f, { frame: 120 });
    expect(between).toBe(true);
    expect(on(after, f.v1)).toEqual([
      'one@0-120',
      'b.mp4@120-180',
      'c.mp4@180-210',
      'two@210-330',
      'three@330-480',
    ]);
    expect(on(after, f.a1)).toEqual(['one@0-120', 'b.mp4@120-180', 'two@210-330', 'three@330-480']);
    expect(r).toMatchObject({ mode: 'Insert', spans: [{ from: 120, by: 90 }] });
    expect(r.created).toHaveLength(3);
  });

  it('replace nothing: where there is no room for all of them they go to a free track', () => {
    const f = cut();
    const { after, r, between } = drop(f, { frame: 60 });
    expect(between).toBe(false);
    expect(on(after, f.v1)).toEqual(on(f.p, f.v1));
    expect(on(after, f.v2)).toEqual(['b.mp4@60-120', 'c.mp4@120-150']);
    expect(on(after, f.a2)).toEqual(['b.mp4@60-120']);
    expect(r).toMatchObject({ mode: null, lost: [], spans: [] });
    // Behind the last clip the track they were dropped on has that room.
    expect(on(drop(f, { frame: 400 }).after, f.v1).slice(3)).toEqual(['b.mp4@400-460', 'c.mp4@460-490']);
  });

  it('go by ripple editing and the key like everything else that is dropped', () => {
    const f = cut();
    expect(drop(f, { frame: 60, ripple: true }).between).toBe(true);
    expect(drop(f, { frame: 60, other: true }).between).toBe(true);
    expect(drop(f, { frame: 120, other: true }).between).toBe(false);
    expect(drop(f, { frame: 400, ripple: true }).between).toBe(false);
    expect(drop(f, { frame: 60, ripple: true, trackId: undefined }).between).toBe(false);
  });

  it('look again at where they were dropped once they are there', () => {
    const f = cut();
    // The cut was closed by somebody, the track was locked, or it is gone.
    const moved = applyEdits(f.p, [
      { op: 'updateClip', id: f.shots[1].picture.id, patch: { start: 100 } },
      { op: 'updateClip', id: f.shots[0].picture.id, patch: { duration: 100 } },
    ]);
    const spot = { ...plain, seq: f.p.seq, frame: 120, trackId: f.v1.id };
    expect(on(applyEdits(moved, landFiles(moved, files, spot).edits), f.v2)).toHaveLength(2);
    const locked = applyEdits(f.p, [{ op: 'updateTrack', id: f.v1.id, patch: { locked: true } }]);
    expect(on(applyEdits(locked, landFiles(locked, files, spot).edits), f.v2)).toHaveLength(2);
    const gone = landFiles(f.p, files, { ...spot, trackId: 'gone' });
    expect(on(applyEdits(f.p, gone.edits), f.v2)).toHaveLength(2);
    const held = applyEdits(f.p, [{ op: 'updateTrack', id: f.a1.id, patch: { locked: true } }]);
    expect(landFiles(held, files, spot)).toMatchObject({
      edits: [],
      refused: 'Unlock A1 to insert here: its clips have to move too.',
    });
  });
});

describe('making way', () => {
  it('leaves what is on a locked track', () => {
    const f = cut();
    const p = applyEdits(f.p, [{ op: 'updateTrack', id: f.a1.id, patch: { locked: true } }]);
    const way = makeWay(p, [{ trackId: f.v1.id, start: 120, end: 240 }], { linked: true });
    const after = applyEdits(p, way.edits);
    expect(on(after, f.v1)).toEqual(['one@0-120', 'three@240-390']);
    expect(on(after, f.a1)).toEqual(on(p, f.a1));
  });

  it('leaves the sound of a picture that is moved itself, over the place it came from', () => {
    const f = cut();
    const { picture } = f.shots[1];
    const moving = new Set([picture.id]);
    const way = makeWay(f.p, [{ trackId: f.v1.id, start: 140, end: 260 }], { linked: true, moving });
    expect(on(applyEdits(f.p, way.edits), f.a1)).toEqual(['one@0-120', 'two@120-240', 'three@260-390']);
  });

  it('takes stretches in any order, also where they meet or share frames', () => {
    const f = cut();
    const way = (stretches: Span[]) => {
      const onto = stretches.map(([start, end]) => ({ trackId: f.v1.id, start, end }));
      return makeWay(f.p, onto, { linked: true });
    };
    const { edits, lost } = way([
      [200, 260],
      [100, 130],
      [130, 160],
      [150, 210],
      [120, 140],
    ]);
    const after = applyEdits(f.p, edits);
    expect(on(after, f.v1)).toEqual(['one@0-100', 'three@260-390']);
    expect(on(after, f.a1)).toEqual(on(after, f.v1));
    expect(replacedNotice(f.p, lost)).toBe('“two” was replaced.');
    // One inside another takes nothing back of what the longer one takes.
    const most = way([
      [140, 150],
      [130, 230],
    ]);
    expect(on(applyEdits(f.p, most.edits), f.v1)[1]).toBe('two@120-130');
    expect(replacedNotice(f.p, most.lost)).toBe('Most of “two” was replaced.');
  });

  it('names a shot once, two by their names, and counts more', () => {
    const f = cut();
    const lost = (start: number, end: number) =>
      replacedNotice(f.p, makeWay(f.p, [{ trackId: f.v1.id, start, end }], { linked: true }).lost);
    expect(lost(0, 50)).toBeNull();
    expect(lost(0, 90)).toBe('Most of “one” was replaced.');
    expect(lost(0, 240)).toBe('“one” and “two” were replaced.');
    expect(lost(0, 390)).toBe('“one” and 2 other clips were replaced.');
    // The picture is still there, so it is not said to be gone.
    const sound = (start: number, end: number) =>
      replacedNotice(f.p, makeWay(f.p, [{ trackId: f.a1.id, start, end }], { linked: true }).lost);
    expect(sound(120, 240)).toBe('The sound of “two” was replaced.');
    expect(sound(0, 90)).toBe('Most of the sound of “one” was replaced.');
  });

  it('finds the track of the sound under a picture, unless something else is there', () => {
    const f = cut();
    const over = { trackId: f.v1.id, start: 120, end: 200 };
    expect(soundTrackUnder(f.p, over)).toBe(f.a1.id);
    expect(soundTrackUnder(f.p, { ...over, trackId: f.v2.id })).toBeNull();
    // The sound that goes with the picture reaches into that of the next shot.
    expect(soundTrackUnder(f.p, over, [120, 260])).toBeNull();
  });
});
