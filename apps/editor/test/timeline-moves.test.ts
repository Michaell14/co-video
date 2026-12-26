import { describe, expect, it } from 'vitest';
import {
  applyEdits,
  ASSET_DEFAULTS,
  emptyProject,
  makeClip,
  makeTrack,
  overlappingClips,
  sequenceEnd,
  splitClips,
  type Clip,
  type Placement,
  type Project,
  type Track,
} from '@tandem/core';
import { markerEdits } from '../src/state/edits';
import { closesUp, insertMove, laneShift } from '../src/features/timeline/moves';

interface Cut {
  p: Project;
  v1: Track;
  v2: Track;
  a1: Track;
  a2: Track;
  /** Three shots on V1 with their sound on A1: 0-120, 120-240 and 240-390. */
  shots: { picture: Clip; sound: Clip }[];
}

function cut(): Cut {
  const v1 = makeTrack('video', 0);
  const v2 = makeTrack('video', 1);
  const a1 = makeTrack('audio', 0);
  const a2 = makeTrack('audio', 1);
  let p = applyEdits(emptyProject(), [
    ...[v1, v2, a1, a2].map((track) => ({ op: 'addTrack', track }) as const),
    {
      op: 'addAsset',
      asset: { ...ASSET_DEFAULTS, id: 'asset1', name: 'clip.mp4', kind: 'video', duration: 60 },
    },
  ]);
  const shots = [
    [0, 120],
    [120, 120],
    [240, 150],
  ].map(([start, duration], i) => {
    const linkId = `link${i}`;
    const picture = makeClip('video', v1.id, { assetId: 'asset1', start, duration, linkId });
    const sound = makeClip('audio', a1.id, { assetId: 'asset1', start, duration, linkId });
    p = applyEdits(p, [
      { op: 'addClip', clip: picture },
      { op: 'addClip', clip: sound },
    ]);
    return { picture, sound };
  });
  return { p, v1, v2, a1, a2, shots };
}

const on = (p: Project, t: Track): string[] =>
  Object.values(p.clips)
    .filter((c) => c.trackId === t.id)
    .sort((a, b) => a.start - b.start)
    .map((c) => `${c.start}+${c.duration}`);

/** The placements a drag of `clips` by `delta` frames asks for, each clip staying on its track. */
const dragged = (clips: Clip[], delta: number): Placement[] =>
  clips.map((c) => ({ id: c.id, start: c.start + delta, trackId: c.trackId }));

describe('a move that inserts', () => {
  it('puts the third shot before the first and pushes the others along, sound with picture', () => {
    const f = cut();
    const third = f.shots[2];
    const r = insertMove(f.p, dragged([third.picture, third.sound], -235));
    expect(r.refused).toBeNull();
    expect(r.at).toBe(0);
    const after = applyEdits(f.p, r.edits);
    expect(on(after, f.v1)).toEqual(['0+150', '150+120', '270+120']);
    expect(on(after, f.a1)).toEqual(['0+150', '150+120', '270+120']);
    expect(after.clips[third.picture.id].start).toBe(0);
    expect(after.clips[f.shots[0].picture.id].start).toBe(150);
    // Nothing is cut, nothing lies on anything else, and the sequence is as long as it was.
    expect(Object.keys(after.clips)).toHaveLength(6);
    expect(overlappingClips(after).size).toBe(0);
    expect(sequenceEnd(after)).toBe(sequenceEnd(f.p));
    expect(r.edits.every((e) => e.op === 'updateClip')).toBe(true);
  });

  it('goes to the cut nearest to where the clips were dragged, also later in the sequence', () => {
    const f = cut();
    const first = f.shots[0];
    const clips = [first.picture, first.sound];
    // Dragged a little: the nearest cut is the one the shot already stands at, and nothing moves.
    expect(insertMove(f.p, dragged(clips, 50)).edits).toEqual([]);
    // Dragged past the middle of the second shot: it lands after that shot.
    const r = insertMove(f.p, dragged(clips, 70));
    expect(r.at).toBe(120);
    const after = applyEdits(f.p, r.edits);
    expect(after.clips[f.shots[1].picture.id].start).toBe(0);
    expect(after.clips[first.picture.id].start).toBe(120);
    expect(after.clips[f.shots[2].picture.id].start).toBe(240);
    expect(on(after, f.a1)).toEqual(on(after, f.v1));
    // Dragged far past the end: it becomes the last shot, right after the others.
    const last = applyEdits(f.p, insertMove(f.p, dragged(clips, 900)).edits);
    expect(on(last, f.v1)).toEqual(['0+120', '120+150', '270+120']);
    expect(last.clips[first.picture.id].start).toBe(270);
  });

  it('leaves a title above and a music bed below where they are', () => {
    const f = cut();
    const title = makeClip('text', f.v2.id, { start: 250, duration: 60 });
    const bed = makeClip('audio', f.a2.id, { assetId: 'asset1', start: 0, duration: 390 });
    const p = applyEdits(f.p, [
      { op: 'addClip', clip: title },
      { op: 'addClip', clip: bed },
    ]);
    const third = f.shots[2];
    const r = insertMove(p, dragged([third.picture, third.sound], -240));
    const after = applyEdits(p, r.edits);
    expect(on(after, f.v1)).toEqual(['0+150', '150+120', '270+120']);
    expect(after.clips[title.id]).toEqual(title);
    expect(after.clips[bed.id]).toEqual(bed);
  });

  it('takes a clip to another track and keeps both tracks in step', () => {
    const f = cut();
    const third = f.shots[2];
    const placements: Placement[] = [
      { id: third.picture.id, start: 0, trackId: f.v2.id },
      { id: third.sound.id, start: 0, trackId: f.a1.id },
    ];
    const after = applyEdits(f.p, insertMove(f.p, placements).edits);
    expect(on(after, f.v2)).toEqual(['0+150']);
    expect(on(after, f.v1)).toEqual(['150+120', '270+120']);
    expect(on(after, f.a1)).toEqual(['0+150', '150+120', '270+120']);
  });

  it('goes in at the cut that is named, and cuts what lies across it on a linked track', () => {
    const f = cut();
    const first = f.shots[0];
    const last = insertMove(f.p, dragged([first.picture, first.sound], 240), 240);
    expect(last.at).toBe(120);
    const after = applyEdits(f.p, last.edits);
    expect(after.clips[f.shots[1].picture.id].start).toBe(0);
    expect(after.clips[first.picture.id].start).toBe(120);
    expect(on(after, f.a1)).toEqual(['0+120', '120+120', '240+150']);
    // A split edit: the sound of the second shot begins 20 frames before its picture, at 100.
    const split = applyEdits(f.p, [
      { op: 'updateClip', id: first.sound.id, patch: { duration: 100 } },
      { op: 'updateClip', id: f.shots[1].sound.id, patch: { start: 100, duration: 140 } },
    ]);
    const third = f.shots[2];
    const between = insertMove(split, dragged([third.picture, third.sound], -120), 120);
    expect(between.at).toBe(120);
    const apart = applyEdits(split, between.edits);
    expect(on(apart, f.v1)).toEqual(['0+120', '120+150', '270+120']);
    expect(on(apart, f.a1)).toEqual(['0+100', '100+20', '120+150', '270+120']);
    expect(overlappingClips(apart).size).toBe(0);
  });

  it('leaves music whole that lies across the place on a track that takes part', () => {
    const f = cut();
    const [first, second, third] = f.shots;
    // Under the second shot and into the third, whose own sound comes in where the music ends.
    const music = makeClip('audio', f.a1.id, { assetId: 'asset1', start: 130, duration: 170 });
    const p = applyEdits(f.p, [
      { op: 'removeClip', id: second.sound.id },
      { op: 'updateClip', id: third.sound.id, patch: { start: 300, duration: 90 } },
      { op: 'updateClip', id: first.sound.id, patch: { trackId: f.a2.id } },
      { op: 'addClip', clip: music },
    ]);
    const clips = [p.clips[first.picture.id], p.clips[first.sound.id]];
    const after = applyEdits(p, insertMove(p, dragged(clips, 240), 240).edits);
    expect(on(after, f.v1)).toEqual(['0+120', '120+120', '240+150']);
    expect(on(after, f.a1)).toEqual(['130+170', '300+90']);
    expect(on(after, f.a2)).toEqual(['120+120']);
    expect(after.clips[music.id]).toBe(p.clips[music.id]);
    // Where the sound is laid down on that track the music is in the way, and is cut.
    const [picture, sound] = dragged(clips, 240);
    const over = insertMove(p, [picture, { ...sound, trackId: f.a1.id }], 240);
    const parted = applyEdits(p, over.edits);
    expect(on(parted, f.a1)).toEqual(['10+110', '120+120', '240+60', '300+90']);
    expect(overlappingClips(parted).size).toBe(0);
  });

  it('leaves music together that is cut at the place, or anywhere else', () => {
    const f = cut();
    const [first, second, third] = f.shots;
    const music = makeClip('audio', f.a1.id, { assetId: 'song', start: 130, duration: 170 });
    const song = { ...ASSET_DEFAULTS, id: 'song', name: 'song.mp3', duration: 60, hasAudio: true };
    const whole = applyEdits(f.p, [
      { op: 'addAsset', asset: { ...song, kind: 'audio' } },
      { op: 'removeClip', id: second.sound.id },
      { op: 'updateClip', id: third.sound.id, patch: { start: 300, duration: 90 } },
      { op: 'updateClip', id: first.sound.id, patch: { trackId: f.a2.id } },
      { op: 'addClip', clip: music },
    ]);
    for (const [at, pieces] of [
      [240, ['130+110', '240+60']],
      [200, ['130+70', '200+100']],
      [270, ['130+140', '270+30']],
    ] as const) {
      const p = applyEdits(whole, splitClips(whole, [music.id], at).edits);
      const clips = [p.clips[first.picture.id], p.clips[first.sound.id]];
      const after = applyEdits(p, insertMove(p, dragged(clips, 240), 240).edits);
      expect(on(after, f.v1)).toEqual(['0+120', '120+120', '240+150']);
      expect(on(after, f.a1)).toEqual([...pieces, '300+90']);
      expect(on(after, f.a2)).toEqual(['120+120']);
    }
  });

  it('keeps a pair in sync whose sound ends at the place while its picture goes on above', () => {
    const f = cut();
    const [first, second, third] = f.shots;
    // A cutaway on V2 from 200 to 300, whose sound stops where the third shot begins.
    const picture = makeClip('video', f.v2.id, { start: 200, duration: 100, linkId: 'away' });
    const sound = makeClip('audio', f.a1.id, { start: 200, duration: 40, linkId: 'away' });
    const p = applyEdits(f.p, [
      { op: 'updateClip', id: second.sound.id, patch: { duration: 80 } },
      { op: 'addClip', clip: picture },
      { op: 'addClip', clip: sound },
    ]);
    const r = insertMove(p, dragged([first.picture, first.sound], 240), 240);
    const after = applyEdits(p, r.edits);
    expect(on(after, f.v1)).toEqual(['0+120', '120+120', '240+150']);
    expect(after.clips[third.picture.id].start).toBe(240);
    // Both come earlier with the second shot, and the picture is not cut.
    expect(on(after, f.v2)).toEqual(['80+100']);
    expect(after.clips[sound.id].start).toBe(80);
    expect(overlappingClips(after).size).toBe(0);
  });

  it('leaves the place open that clips came from when something else lies alongside', () => {
    const f = cut();
    const third = f.shots[2];
    // The picture alone: its own sound stands where the others would have to close up.
    const r = insertMove(f.p, dragged([third.picture], -240));
    expect(r.refused).toBeNull();
    expect(r.spans).toEqual([{ from: 0, by: 150 }]);
    const after = applyEdits(f.p, r.edits);
    expect(on(after, f.v1)).toEqual(['0+150', '150+120', '270+120']);
    expect(on(after, f.a1)).toEqual(['150+120', '270+120', '390+150']);
  });

  it('is refused when a track that would have to move is locked', () => {
    const f = cut();
    const third = f.shots[2];
    const locked = applyEdits(f.p, [{ op: 'updateTrack', id: f.a1.id, patch: { locked: true } }]);
    const unlinked = applyEdits(locked, [
      { op: 'updateClip', id: third.picture.id, patch: { linkId: null } },
      { op: 'updateClip', id: third.sound.id, patch: { linkId: null } },
    ]);
    // Also where nothing lies alongside, and the others would only have to close up.
    const alone = applyEdits(unlinked, [{ op: 'removeClip', id: third.sound.id }]);
    expect(insertMove(alone, dragged([third.picture], -240))).toMatchObject({
      edits: [],
      refused: 'Unlock A1 to insert here: its clips have to move too.',
    });
    // The other shots are linked to sound on the locked track, which would have to shift with them.
    const r = insertMove(unlinked, dragged([third.picture], -240));
    expect(r.edits).toEqual([]);
    expect(r.refused).toBe('Unlock A1 to insert here: its clips have to move too.');
  });

  it('does not put the clips in the middle of a clip on a linked track', () => {
    const f = cut();
    // A split edit: the sound of the second shot begins 20 frames before its picture.
    const p = applyEdits(f.p, [
      { op: 'updateClip', id: f.shots[0].sound.id, patch: { duration: 100 } },
      { op: 'updateClip', id: f.shots[1].sound.id, patch: { start: 100, duration: 140 } },
    ]);
    const third = f.shots[2];
    const r = insertMove(p, dragged([third.picture, third.sound], -130));
    // Frames 100 and 120 are each a cut on one track and inside a clip on the other.
    expect(r.at).toBe(0);
    const after = applyEdits(p, r.edits);
    expect(overlappingClips(after).size).toBe(0);
    expect(on(after, f.a1)).toEqual(['0+150', '150+100', '250+140']);
  });

  it('says what it did to time, so that markers stay on their shots', () => {
    const f = cut();
    const p = applyEdits(f.p, [
      { op: 'setMarker', marker: { id: 'm1', frame: 30, name: 'On the first', color: '#fff', note: '' } },
      { op: 'setMarker', marker: { id: 'm3', frame: 300, name: 'On the third', color: '#fff', note: '' } },
    ]);
    const third = f.shots[2];
    const r = insertMove(p, dragged([third.picture, third.sound], -240));
    expect(r.spans).toEqual([
      { from: 240, by: -150 },
      { from: 0, by: 150 },
    ]);
    const after = applyEdits(p, [...r.edits, ...markerEdits(p, r.edits, r.spans)]);
    expect(after.markers.m1.frame).toBe(180);
    expect(after.markers.m3.frame).toBe(60);
  });
});

describe('the place that moved clips came from', () => {
  it('closes when they stood in a row, and not when nothing follows them there', () => {
    const f = cut();
    const [first, , third] = f.shots;
    const away = (clips: Clip[], delta: number) => closesUp(f.p, dragged(clips, delta));
    expect(away([first.picture, first.sound], 600)).toBe(true);
    // The last of the row: there is nothing behind it that could move up.
    expect(away([third.picture, third.sound], 600)).toBe(false);
    // Nudged a little it has not left its place, and a picture that leaves its sound there cannot.
    expect(away([first.picture, first.sound], 40)).toBe(false);
    expect(away([first.picture], 600)).toBe(false);
    expect(closesUp(f.p, [])).toBe(false);
  });

  it('stays open under a title, and on a locked track', () => {
    const f = cut();
    const title = makeClip('text', f.v2.id, { start: 10, duration: 60 });
    const next = makeClip('text', f.v2.id, { start: 200, duration: 60 });
    const p = applyEdits(f.p, [
      { op: 'addClip', clip: title },
      { op: 'addClip', clip: next },
    ]);
    expect(closesUp(p, dragged([title], 300))).toBe(false);
    const locked = applyEdits(f.p, [{ op: 'updateTrack', id: f.a1.id, patch: { locked: true } }]);
    expect(closesUp(locked, dragged([f.shots[0].picture], 600))).toBe(false);
    // Also when its own sound is not there: that of the others would have to move up with them.
    const alone = applyEdits(f.p, [{ op: 'removeClip', id: f.shots[0].sound.id }]);
    const away = dragged([f.shots[0].picture], 600);
    expect(closesUp(alone, away)).toBe(true);
    const held = applyEdits(alone, [{ op: 'updateTrack', id: f.a1.id, patch: { locked: true } }]);
    expect(closesUp(held, away)).toBe(false);
  });
});

describe('clips dragged to other lanes', () => {
  const lanes = (locked: number | null = null): Track[] =>
    [0, 1, 2].map((i) => ({ ...makeTrack('video', i), id: `v${i}`, locked: i === locked }));
  const on = (i: number): Clip => makeClip('video', `v${i}`, { start: 0, duration: 30 });

  it('go together, as far as the outermost of them can', () => {
    expect(laneShift(lanes(), [on(0), on(1)], 1)).toBe(1);
    expect(laneShift(lanes(), [on(0), on(1)], 2)).toBe(1);
    expect(laneShift(lanes(), [on(1), on(2)], -5)).toBe(-1);
  });

  it('stay where they are when one of them would come onto a locked track', () => {
    // The lower one alone would come to lie on the one that has to stay behind.
    expect(laneShift(lanes(2), [on(0), on(1)], 1)).toBe(0);
    expect(laneShift(lanes(2), [on(0)], 1)).toBe(1);
  });

  it('are not asked where they are of another kind', () => {
    const sound = makeClip('audio', 'a0', { start: 0, duration: 30 });
    expect(laneShift(lanes(), [on(0), sound], 1)).toBe(1);
    expect(laneShift(lanes(), [sound], 1)).toBe(0);
  });
});
