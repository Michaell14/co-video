/** Which piece of a file goes where, on which track, and what is said about it. */
import { describe, expect, it } from 'vitest';
import {
  addAssetToTimeline,
  addGenerator,
  applyEdits,
  ASSET_DEFAULTS,
  clipEnd,
  emptyProject,
  makeClip,
  makeTrack,
  resolveFrame,
  type Asset,
  type Clip,
  type Fps,
  type MarkedRange,
  type Project,
} from '@tandem/core';
import {
  beginsPicture,
  freeOnTop,
  insertHint,
  overwriteHint,
  pictureTarget,
  pointsOf,
  soundTarget,
  threePoints,
  type FilePoints,
} from '../src/state/threePoints';

const FPS = { fpsNum: 30, fpsDen: 1 };
const asset = (id: string, more: Partial<Asset> = {}): Asset => ({
  ...ASSET_DEFAULTS,
  id,
  name: `${id}.mp4`,
  kind: 'video',
  duration: 10,
  hasVideo: true,
  hasAudio: true,
  ...more,
});

/** What is marked of a file of ten seconds. */
const marked = (from: number | null, to: number | null): FilePoints => ({
  in: from,
  out: to,
  length: 10,
  still: false,
});
const line = (from: number | null, to: number | null): MarkedRange => ({ in: from, out: to });

/** `frame: from-to`, with what is to be said and how many frames that is about. The playhead stands on 77. */
function told(src: FilePoints, range: MarkedRange | null, insert = false, start = 0): string {
  const { frame, sourceIn, sourceOut, said, rest } = threePoints(src, range, 77, start, FPS, insert);
  const piece = `${+sourceIn.toFixed(4)}-${+sourceOut.toFixed(4)}`;
  return `${frame}: ${piece}${said ? `, ${said} ${rest}` : ''}`;
}

describe('which piece goes where', () => {
  it('goes from the playhead, as long as what is marked, with nothing marked on the timeline', () => {
    expect(told(marked(null, null), null)).toBe('77: 0-10');
    expect(told(marked(2, null), null)).toBe('77: 2-10');
    expect(told(marked(null, 3), null)).toBe('77: 0-3');
    expect(told(marked(2, 5), null)).toBe('77: 2-5');
  });

  it('goes from the in point, as long as what is marked in the file', () => {
    expect(told(marked(2, 5), line(30, null))).toBe('30: 2-5');
    expect(told(marked(null, null), line(30, null))).toBe('30: 0-10');
  });

  it('ends at the out point, and says what is cut off where the timeline begins', () => {
    expect(told(marked(2, 5), line(null, 120))).toBe('30: 2-5');
    expect(told(marked(null, null), line(null, 400))).toBe('100: 0-10');
    expect(told(marked(2, 5), line(null, 60))).toBe('0: 3-5, late 30');
    // Inside a compound clip the timeline begins where its contents do.
    expect(told(marked(2, 5), line(null, 120), false, 60)).toBe('60: 3-5, late 30');
    // An end before that beginning is none, and neither is one that lies on it.
    expect(told(marked(2, 5), line(null, 40), false, 60)).toBe('77: 2-5');
    expect(told(marked(2, 5), line(null, 60), false, 60)).toBe('77: 2-5');
  });

  it('is exactly as long as what is marked on the timeline', () => {
    expect(told(marked(2, null), line(30, 90))).toBe('30: 2-4');
    expect(told(marked(null, null), line(30, 90))).toBe('30: 0-2');
    // With the out point alone marked in the file, the two out points are one.
    expect(told(marked(null, 5), line(30, 90))).toBe('30: 3-5');
    // Four marks: the timeline decides, and what is too long is cut off at its end.
    expect(told(marked(2, 5), line(30, 90))).toBe('30: 2-4, cut 30');
    expect(told(marked(2, 4), line(30, 90))).toBe('30: 2-4');
  });

  it('leaves open what it does not fill, and says so', () => {
    expect(told(marked(2, 3), line(30, 90))).toBe('30: 2-3, short 30');
    expect(told(marked(9, null), line(30, 90))).toBe('30: 9-10, short 30');
    expect(told(marked(null, 1), line(30, 90))).toBe('60: 0-1, short 30');
  });

  it('makes a still as long as it is wanted', () => {
    const still = { ...marked(null, null), length: 0, still: true };
    expect(told(still, null)).toBe('77: 0-5');
    expect(told(still, line(30, 90))).toBe('30: 0-2');
    expect(told(still, line(30, 930))).toBe('30: 0-30');
    expect(told(still, line(null, 200))).toBe('50: 0-5');
    expect(told(still, line(null, 60))).toBe('0: 0-2, late 90');
  });

  it('knows whether a mark of the timeline had a part in it: those are used up then', () => {
    const still = { ...marked(null, null), length: 0, still: true };
    const used = (src: FilePoints, range: MarkedRange | null, insert = false) =>
      threePoints(src, range, 77, 0, FPS, insert).marked;
    for (const src of [still, marked(2, 5)]) {
      expect(used(src, null)).toBe(false);
      expect(used(src, line(30, null))).toBe(true);
      expect(used(src, line(null, 120))).toBe(true);
      expect(used(src, line(30, 90))).toBe(true);
      expect(used(src, line(null, 120), true)).toBe(false);
    }
  });

  it('needs a place to make room, and no end', () => {
    expect(told(marked(2, 5), line(null, 120), true)).toBe('77: 2-5');
    expect(told(marked(2, 5), line(30, null), true)).toBe('30: 2-5');
    expect(told(marked(2, 5), line(30, 90), true)).toBe('30: 2-4, cut 30');
  });

  it('does not go by marks that are older than the file is long', () => {
    const file = asset('a');
    expect(pointsOf(file, { in: 12, out: 14, at: null })).toEqual(marked(null, 10));
    expect(pointsOf(file, { in: 2, out: 14, at: null })).toEqual(marked(2, 10));
    expect(pointsOf(file, undefined)).toEqual(marked(null, null));
    // One that lies on the end of the file has nothing behind it, and an out point at the in point nothing in front.
    expect(pointsOf(file, { in: 10, out: null, at: null })).toEqual(marked(null, null));
    expect(pointsOf(file, { in: 3, out: 3, at: null })).toEqual(marked(3, null));
    expect(pointsOf(file, { in: null, out: 4, at: null })).toEqual(marked(null, 4));
    expect(pointsOf(asset('s', { kind: 'image', duration: 0 }), { in: 1, out: 2, at: null })).toEqual({
      in: null,
      out: null,
      length: 0,
      still: true,
    });
  });

  it('never shows a frame that was not marked, at any rate of the file and of the project', () => {
    let state = 5;
    const next = () => (state = (state * 16807) % 2147483647) / 2147483647;
    const int = (from: number, to: number) => from + Math.floor(next() * (to - from + 1));
    const FILES = [
      [24000, 1001],
      [24, 1],
      [25, 1],
      [30000, 1001],
      [48, 1],
      [60000, 1001],
      [120, 1],
      [12, 1],
    ];
    const PROJECTS: Fps[] = [
      { fpsNum: 24000, fpsDen: 1001 },
      { fpsNum: 25, fpsDen: 1 },
      { fpsNum: 30, fpsDen: 1 },
      { fpsNum: 60000, fpsDen: 1001 },
    ];
    const wrong: string[] = [];
    for (const [num, den] of FILES)
      for (const rate of PROJECTS)
        for (let i = 0; i < 60; i++) {
          const f = num / den;
          const frames = int(20, 4000);
          const file = asset('a', {
            duration: frames / f,
            fps: Math.round(f * 1000) / 1000,
            hasAudio: false,
          });
          const a = int(0, frames - 2);
          const b = int(a, frames - 1);
          const ends = int(1, 3);
          const src = pointsOf(file, {
            in: ends & 1 ? a / f : null,
            out: ends & 2 ? (b + 1) / f : null,
            at: null,
          });
          const at = int(100, 600);
          const on = int(0, 3);
          const range = on ? line(on & 1 ? at : null, on & 2 ? at + int(1, 200) : null) : null;
          const piece = threePoints(src, range, 50, 0, rate, false);
          const p = applyEdits(emptyProject(rate), [{ op: 'addAsset', asset: file }]);
          const made = addAssetToTimeline(p, file, piece);
          const q = applyEdits(p, made.edits);
          const clip = q.clips[made.created[0]];
          const shown = (frame: number): number => {
            const item = resolveFrame(q, frame).layers.find((l) => l.kind === 'clip');
            const time = item?.kind === 'clip' ? item.layer.sourceTime : -1;
            return Math.floor((time + Math.min(0.002, 0.33 / f)) * f + 1e-6);
          };
          const [first, last] = [shown(clip.start), shown(clipEnd(clip) - 1)];
          const ok =
            first >= (src.in === null ? 0 : a) &&
            last <= (src.out === null ? frames - 1 : b) &&
            (range?.out == null || clipEnd(clip) <= range.out) &&
            (range?.in == null || clip.start >= range.in);
          if (!ok) wrong.push(`${f} in ${rate.fpsNum}/${rate.fpsDen}: ${a}-${b} shows ${first}-${last}`);
        }
    expect(wrong).toEqual([]);
  });
});

/** Shots on V1 and V2 with their sound, a title on V3 and music on A3. */
function stage() {
  const [v1, v2, v3] = [0, 1, 2].map((order) => makeTrack('video', order));
  const [a1, a2, a3] = [0, 1, 2].map((order) => makeTrack('audio', order));
  const clip = (type: Clip['type'], track: { id: string }, start: number, end: number, linkId?: string) =>
    makeClip(type, track.id, { assetId: 'a', start, duration: end - start, linkId: linkId ?? null });
  const low = clip('video', v1, 0, 120, 'low');
  const high = clip('video', v2, 120, 180, 'high');
  const lowSound = clip('audio', a1, 0, 120, 'low');
  const highSound = clip('audio', a2, 120, 180, 'high');
  const music = clip('audio', a3, 0, 600);
  let p = applyEdits(emptyProject(), [
    { op: 'addAsset', asset: asset('a') },
    ...[v1, v2, v3, a1, a2, a3].map((track) => ({ op: 'addTrack', track }) as const),
    ...[low, high, lowSound, highSound, music].map((c) => ({ op: 'addClip', clip: c }) as const),
  ]);
  const title = addGenerator(p, 'text', { frame: 0, trackId: v3.id, duration: 600 });
  p = applyEdits(p, title.edits);
  return { p, v1, v2, v3, a1, a2, a3, low, high, lowSound, highSound, music, title: title.created[0] };
}
const set = (p: Project, id: string, patch: { locked?: boolean; hidden?: boolean }): Project =>
  applyEdits(p, [{ op: 'updateTrack', id, patch }]);

describe('which track is meant', () => {
  it('is that of the selected shot, the topmost of several', () => {
    const { p, v1, v2, low, high, lowSound } = stage();
    expect(pictureTarget(p, [high.id])).toBe(v2.id);
    expect(pictureTarget(p, [low.id, lowSound.id])).toBe(v1.id);
    expect(pictureTarget(p, [low.id, high.id])).toBe(v2.id);
  });

  it('is that of a shot which fills the marked range, with none selected', () => {
    const { p, v1, v2, low, title } = stage();
    expect(pictureTarget(p, [], line(120, 180))).toBe(v2.id);
    expect(pictureTarget(p, [], line(120, 170))).toBe(v1.id);
    expect(pictureTarget(p, [], line(120, null))).toBe(v1.id);
    // Marked around the title, it is the film that is meant.
    expect(pictureTarget(p, [], line(0, 600))).toBe(v1.id);
    // What is selected says more than what is marked.
    expect(pictureTarget(p, [low.id], line(120, 180))).toBe(v1.id);
    expect(pictureTarget(p, [title], line(120, 180))).toBe(v2.id);
  });

  it('is never that of a title, of a locked track or of one that nobody sees', () => {
    const { p, v1, v2, v3, high, title } = stage();
    expect(pictureTarget(p, [title])).toBe(v1.id);
    expect(pictureTarget(set(p, v1.id, { locked: true }), [])).toBe(v2.id);
    expect(pictureTarget(set(p, v1.id, { hidden: true }), [])).toBe(v2.id);
    expect(pictureTarget(set(p, v2.id, { hidden: true }), [high.id])).toBe(v1.id);
    const none = [v1, v2, v3].reduce((q, t) => set(q, t.id, { locked: true }), p);
    expect(pictureTarget(none, [])).toBeUndefined();
  });

  it('is that of a sound that is selected for itself, and none otherwise', () => {
    const { p, a1, a3, low, lowSound, music } = stage();
    expect(soundTarget(p, [music.id])).toBe(a3.id);
    expect(soundTarget(p, [])).toBeUndefined();
    // Selected along with its picture, a voice is not what a song is to replace.
    expect(soundTarget(p, [low.id, lowSound.id])).toBeUndefined();
    expect(soundTarget(p, [lowSound.id])).toBe(a1.id);
    expect(soundTarget(set(p, a3.id, { locked: true }), [music.id])).toBeUndefined();
  });

  it('is a free one above the film for what goes on top', () => {
    const { p, v1, v2, v3, title } = stage();
    expect(freeOnTop(p, 0, 60)).toBe(v2.id);
    // Right in front of the shot on V2 and right behind it that shot covers nothing.
    expect(freeOnTop(p, 60, 120)).toBe(v2.id);
    expect(freeOnTop(p, 180, 240)).toBe(v1.id);
    // V1 has room there, and the shot above would cover it.
    expect(freeOnTop(p, 130, 170)).toBeNull();
    const untitled = applyEdits(p, [{ op: 'removeClip', id: title }]);
    expect(freeOnTop(untitled, 130, 170)).toBe(v3.id);
    expect(freeOnTop(set(untitled, v3.id, { hidden: true }), 130, 170)).toBeNull();
    expect(freeOnTop(untitled, 300, 400)).toBe(tracks(untitled)[0]);
  });
});
const tracks = (p: Project): string[] =>
  Object.values(p.tracks)
    .filter((t) => t.kind === 'video')
    .sort((a, b) => a.order - b.order)
    .map((t) => t.id);

describe('what the buttons say', () => {
  it('is where the piece goes now', () => {
    const { p, v1, high, music } = stage();
    const file = asset('a');
    const over = (selection: string[], range: MarkedRange | null, q = p) =>
      overwriteHint(q, file, selection, range);
    expect(over([], null)).toBe('Overwrite on V1 from the playhead.');
    expect(over([high.id], line(30, null))).toBe('Overwrite on V2 from the in point.');
    expect(over([], line(null, 90))).toBe('Overwrite on V1 up to the out point.');
    expect(over([], line(30, 90))).toBe('Overwrite on V1 between in and out.');
    // An out point where the timeline begins ends nothing.
    expect(over([], line(null, 0))).toBe('Overwrite on V1 from the playhead.');
    const named = applyEdits(p, [{ op: 'updateTrack', id: v1.id, patch: { name: 'Interview' } }]);
    expect(over([], null, named)).toBe('Overwrite on Interview from the playhead.');
    const song = asset('song', { kind: 'audio', hasVideo: false });
    expect(overwriteHint(p, song, [], null)).toBe('Add on a free audio track.');
    // A file that ought to have a picture and has none is a sound.
    expect(overwriteHint(p, asset('voice', { hasVideo: false }), [], null)).toBe(
      'Add on a free audio track.',
    );
    expect(overwriteHint(p, song, [music.id], null)).toBe('Overwrite on A3 from the playhead.');
    expect(insertHint(line(null, 90))).toBe('Insert at the playhead. What follows moves along.');
    expect(insertHint(line(30, 90))).toBe('Insert at the in point. What follows moves along.');
    const first = 'Put it over the sound, from the start. Nothing is replaced.';
    expect([insertHint(null, true), overwriteHint(p, file, [], null, true)]).toEqual([first, first]);
  });

  it('is asked of the first picture where the playhead stands and nothing is marked', () => {
    const { p } = stage();
    const heard = applyEdits(
      p,
      Object.values(p.clips).flatMap((c) => (c.type === 'audio' ? [] : [{ op: 'removeClip', id: c.id }])),
    );
    const end = Math.max(...Object.values(heard.clips).map(clipEnd));
    expect([0, 1, end - 1, end, end + 1].map((at) => beginsPicture(heard, at))).toEqual([
      true,
      false,
      false,
      true,
      false,
    ]);
    expect(beginsPicture(heard, 0, line(null, 90))).toBe(false);
    expect(beginsPicture(heard, 0, line(null, null))).toBe(true);
    expect(beginsPicture(p, 0)).toBe(false);
    expect(
      beginsPicture(
        applyEdits(
          p,
          Object.keys(p.clips).map((id) => ({ op: 'removeClip', id })),
        ),
        0,
      ),
    ).toBe(false);
  });
});
