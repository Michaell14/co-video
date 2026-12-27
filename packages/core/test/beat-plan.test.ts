import { describe, expect, it } from 'vitest';
import {
  ASSET_DEFAULTS,
  type Asset,
  type BeatRequest,
  type Clip,
  type ID,
  type Project,
  applyEdits,
  clipBeats,
  clipEnd,
  emptyProject,
  makeClip,
  makeTrack,
  planToBeat,
  songsUnder,
  sourceTimeAt,
} from '../src';
import { overlaps, random } from './helpers';

const FPS = 30;
const file = (id: ID, kind: Asset['kind'], duration: number, more: Partial<Asset> = {}): Asset => ({
  ...ASSET_DEFAULTS,
  id,
  name: id,
  kind,
  duration,
  hasVideo: kind !== 'audio',
  hasAudio: kind !== 'image',
  ...more,
});
/** 120 beats a minute from 0.4 s on: one every 15 frames, the first on frame 12. A bar begins on the third. */
const beats = {
  at: Array.from({ length: 200 }, (_, k) => 400 + 500 * k),
  ones: Array.from({ length: 50 }, (_, k) => 2 + 4 * k).filter((k) => k < 200),
};
const EMPTY = applyEdits(emptyProject(), [
  { op: 'settings', patch: { fpsNum: FPS, fpsDen: 1 } },
  ...(['v1', 'v2', 'a1', 'a2'] as const).map((id) => ({
    op: 'addTrack' as const,
    track: { ...makeTrack(id[0] === 'v' ? 'video' : 'audio', Number(id[1])), id },
  })),
  { op: 'addAsset', asset: file('photo', 'image', 0) },
  { op: 'addAsset', asset: file('film', 'video', 20) },
  { op: 'addAsset', asset: file('song', 'audio', 101, { beats }) },
]);

type Init = Partial<Clip> & { id: ID };
const clip = ({ id, type = 'image', trackId = 'v1', assetId, ...rest }: Init): Clip => ({
  ...makeClip(type, trackId, {
    assetId: assetId ?? { image: 'photo', video: 'film', audio: 'song' }[type as 'image'],
    ...rest,
  }),
  id,
});
const film = (...clips: Init[]): Project =>
  applyEdits(
    EMPTY,
    clips.map((init) => ({ op: 'addClip', clip: clip(init) })),
  );
const music: Init = { id: 'music', type: 'audio', trackId: 'a2', start: 0, duration: 3000 };
/** Pictures one after the other, so many frames each. */
const photos = (...lengths: number[]): Init[] => {
  let start = 0;
  return lengths.map((duration, i) => ({ id: `p${i + 1}`, start: (start += duration) - duration, duration }));
};
const cut = (
  p: Project,
  every: BeatRequest['every'],
  clips = Object.keys(p.clips).filter((id) => id !== 'music'),
) => {
  const made = planToBeat(p, { clips, every });
  const after = applyEdits(p, made.edits);
  const ends = (ids: ID[]): number[] => ids.map((id) => clipEnd(after.clips[id]));
  return { ...made, after, ends };
};
const lock = (p: Project, id: ID): Project =>
  applyEdits(p, [{ op: 'updateTrack', id, patch: { locked: true } }]);

describe('the beats on the timeline', () => {
  it('are where the song is heard, at every speed, along a ramp and backwards', () => {
    const at = (more: Partial<Clip>): number[] =>
      clipBeats(EMPTY, clip({ ...music, start: 100, duration: 60, ...more })).map((b) => b.frame);
    expect(at({})).toEqual([112, 127, 142, 157]);
    expect(at({ sourceIn: 0.4 })).toEqual([100, 115, 130, 145]);
    expect(at({ speed: 2 })).toEqual([106, 114, 121, 129, 136, 144, 151, 159]);
    expect(clipBeats(EMPTY, clip({ ...music, duration: 60 })).map((b) => b.one)).toEqual([
      false,
      false,
      true,
      false,
    ]);
    const ways: Partial<Clip>[] = [
      { reverse: true, sourceIn: 3 },
      {
        ramp: [
          { m: 0, v: 1 },
          { m: 2, v: 3 },
        ],
      },
    ];
    for (const way of ways) {
      const c = clip({ ...music, start: 100, duration: 60, ...way });
      const found = clipBeats(EMPTY, c);
      expect(found.length).toBeGreaterThan(3);
      for (const { frame } of found) {
        const [a, b] = [-1, 1].map((d) => 1000 * sourceTimeAt(c, frame - c.start + d, EMPTY));
        expect(beats.at.some((ms) => ms >= Math.min(a, b) && ms <= Math.max(a, b))).toBe(true);
      }
    }
    expect(at({ freeze: true })).toEqual([]);
  });

  it('are those of the songs that are heard, and of two at once those of the longer', () => {
    const p = film(music, { ...music, id: 'second', trackId: 'a1', start: 2000, duration: 2000 });
    expect(songsUnder(p, 0, 1000).map((c) => c.id)).toEqual(['music']);
    expect(songsUnder(p, 0, 3500).map((c) => c.id)).toEqual(['music']);
    expect(songsUnder(p, 3100, 3500).map((c) => c.id)).toEqual(['second']);
    const muted = applyEdits(p, [{ op: 'updateTrack', id: 'a2', patch: { muted: true } }]);
    expect(songsUnder(muted, 0, 3500).map((c) => c.id)).toEqual(['second']);
  });
});

describe('cutting to the beat', () => {
  it('has pictures last as many beats as asked for, one after the other, and leaves the music', () => {
    const p = film(music, ...photos(100, 100, 100, 100));
    const two = cut(p, 2);
    // The bars begin on frame 42, so every second beat is 12, 42, 72 and so on.
    expect(two.ends(['p1', 'p2', 'p3', 'p4'])).toEqual([42, 72, 102, 132]);
    expect(two.after.clips.p2.start).toBe(42);
    expect(two.after.clips.music).toEqual(p.clips.music);
    expect(two.cut).toEqual(['p1', 'p2', 'p3', 'p4']);
    expect(cut(p, 1).ends(['p1', 'p2', 'p3', 'p4'])).toEqual([12, 27, 42, 57]);
    expect(cut(p, 4).ends(['p1', 'p2', 'p3', 'p4'])).toEqual([42, 102, 162, 222]);
    expect(cut(p, 8).ends(['p1', 'p2', 'p3', 'p4'])).toEqual([162, 282, 402, 522]);
  });

  it('moves every cut as little as it can', () => {
    const { ends, after } = cut(film(music, ...photos(101, 60, 14, 5, 90)), 'nearest');
    // 101, 161, 175, 180 and 270. Two cuts beside one beat take one each.
    expect(ends(['p1', 'p2', 'p3', 'p4', 'p5'])).toEqual([102, 162, 177, 192, 267]);
    expect(overlaps(after)).toEqual([]);
  });

  it('gives a film no more than its file has, and says so', () => {
    const p = film(
      music,
      // 40 frames are left behind the first, none behind the second.
      { id: 'p1', type: 'video', start: 0, duration: 90, sourceIn: 20 - 130 / FPS },
      { id: 'p2', type: 'video', start: 90, duration: 25, sourceIn: 20 - 25 / FPS },
      { id: 'p3', type: 'video', start: 115, duration: 10, sourceIn: 20 - 10 / FPS },
      { id: 'p4', start: 125, duration: 100 },
    );
    const { ends, early, left, after, cut: done } = cut(p, 4);
    expect(ends(['p1', 'p2', 'p3', 'p4'])).toEqual([42, 57, 67, 102]);
    expect([done, early, left]).toEqual([['p1', 'p4'], ['p2'], ['p3']]);
    expect(after.clips.p2.sourceIn).toBe(p.clips.p2.sourceIn);
  });

  it('takes along what follows on the track, what is linked, and the title that lies over it', () => {
    const p = film(
      music,
      { id: 'p1', type: 'video', start: 0, duration: 100, linkId: 'one' },
      { id: 's1', type: 'audio', assetId: 'film', trackId: 'a1', start: 0, duration: 106, linkId: 'one' },
      { id: 'p2', type: 'video', start: 100, duration: 100, linkId: 'two' },
      { id: 's2', type: 'audio', assetId: 'film', trackId: 'a1', start: 106, duration: 94, linkId: 'two' },
      { id: 'title', type: 'text', trackId: 'v2', start: 120, duration: 40 },
      { id: 'after', start: 230, duration: 50 },
      { id: 'late', type: 'text', trackId: 'v2', start: 240, duration: 20 },
      { id: 'bang', type: 'audio', assetId: 'film', trackId: 'a2', start: 3100, duration: 20 },
    );
    const { after, spans } = cut(p, 4, ['p1', 'p2']);
    const at = (id: ID): number[] => [after.clips[id].start, clipEnd(after.clips[id])];
    expect([at('p1'), at('p2')]).toEqual([
      [0, 42],
      [42, 102],
    ]);
    // The sound still goes on for six frames under the next picture.
    expect([at('s1'), at('s2')]).toEqual([
      [0, 48],
      [48, 102],
    ]);
    expect(after.clips.s2.sourceIn).toBe(p.clips.s2.sourceIn);
    expect(at('title')).toEqual([62, 102]);
    expect([at('after'), at('late')]).toEqual([
      [132, 182],
      [142, 162],
    ]);
    expect(at('bang')).toEqual([3100, 3120]);
    expect(overlaps(after)).toEqual([]);
    expect(spans).toEqual([
      { from: 42, by: -58 },
      { from: 102, by: -40 },
    ]);
  });

  it('leaves clips alone where the song has no beats, and goes on where it has', () => {
    const p = film({ ...music, start: 300, duration: 2700 }, ...photos(100, 100, 100, 100));
    const { left, cut: done, ends } = cut(p, 4);
    expect(left).toEqual(['p1', 'p2', 'p3']);
    expect(done).toEqual(['p4']);
    expect(ends(['p3', 'p4'])).toEqual([300, 342]);
  });

  it('says why it does nothing', () => {
    const p = film(music, ...photos(100, 100), { id: 'over', trackId: 'v2', start: 0, duration: 50 });
    expect(cut(p, 2, ['music']).refused).toMatch(/without the music/);
    expect(cut(p, 2).refused).toMatch(/several tracks/);
    expect(cut(lock(p, 'v1'), 2, ['p1']).refused).toMatch(/locked/);
    expect(cut(film(...photos(100, 100)), 2).refused).toMatch(/Mark the beats/);
    const linked = film(
      music,
      { id: 'p1', type: 'video', duration: 100, linkId: 'one' },
      { id: 's1', type: 'audio', assetId: 'film', trackId: 'a1', duration: 100, linkId: 'one' },
    );
    expect(cut(lock(linked, 'a1'), 2).refused).toMatch(/linked/);
    const over = cut(lock(p, 'v2'), 2, ['p1', 'p2']);
    expect(over.after.clips.over).toEqual(p.clips.over);
    // What is on the beat already is not touched.
    expect(cut(film(music, ...photos(42, 30, 30)), 2).edits).toEqual([]);
  });

  it('never lays one clip over another or asks a file for what it has not, whatever is asked', () => {
    const next = random(11);
    const some = (n: number): number => Math.floor(next() * n);
    for (let round = 0; round < 150; round++) {
      const clips: Init[] = [{ ...music, start: some(200), speed: 0.5 + next() * 2 }];
      let start = some(100);
      for (let i = 0; i < 8; i++) {
        const [duration, linkId, video] = [3 + some(150), `l${i}`, next() < 0.6];
        clips.push(
          video
            ? {
                id: `p${i}`,
                type: 'video',
                start,
                duration,
                linkId,
                sourceIn: next() * (20 - duration / FPS),
              }
            : { id: `p${i}`, start, duration },
        );
        if (video && next() < 0.7)
          clips.push({
            ...clips[clips.length - 1],
            id: `s${i}`,
            type: 'audio',
            trackId: 'a1',
            assetId: 'film',
          });
        if (next() < 0.4)
          clips.push({
            id: `t${i}`,
            type: 'text',
            trackId: 'v2',
            start,
            duration: Math.min(duration, 5 + some(60)),
          });
        start += duration + (next() < 0.3 ? some(40) : 0);
      }
      const p = film(...clips);
      const chosen = clips.filter((c) => c.id[0] === 'p' && next() < 0.8).map((c) => c.id);
      if (!chosen.length) continue;
      const { after, cut: done, refused } = cut(p, ([1, 2, 4, 8, 'nearest'] as const)[some(5)], chosen);
      expect(refused).toBeNull();
      expect(overlaps(after), `round ${round}`).toEqual([]);
      const heard = new Set(clipBeats(after, after.clips.music).map((b) => b.frame));
      for (const id of done) expect(heard.has(clipEnd(after.clips[id]))).toBe(true);
      for (const c of Object.values(after.clips)) {
        if (c.assetId !== 'film') continue;
        expect(c.sourceIn + (c.duration / FPS) * c.speed).toBeLessThanOrEqual(20 + 1e-6);
        const lead = c.id[0] === 's' && after.clips[`p${c.id.slice(1)}`];
        if (lead) expect([c.start, c.duration]).toEqual([lead.start, lead.duration]);
      }
    }
  });
});
