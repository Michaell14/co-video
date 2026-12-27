import { describe, expect, it } from 'vitest';
import {
  ASSET_DEFAULTS,
  type AlignRequest,
  type Asset,
  type Clip,
  type ID,
  type Lined,
  type Project,
  applyEdits,
  clipEnd,
  emptyProject,
  makeClip,
  makeTrack,
  planAlign,
} from '../src';
import { overlaps, random } from './helpers';

const FPS = 30;
/** Files of one event: where each lies on the clock of the recorder. */
const line = (id: ID, at: number, rate = 1, to = 600): Lined => ({
  id,
  runs: [{ from: 0, to, at, rate }],
  uneven: 0,
  rough: false,
});
const file = (id: ID, duration: number, kind: Asset['kind'] = 'video'): Asset => ({
  ...ASSET_DEFAULTS,
  id,
  name: `${id}.${kind === 'video' ? 'mp4' : 'wav'}`,
  kind,
  duration,
  hasVideo: kind === 'video',
  hasAudio: true,
});

const tracks = [
  { ...makeTrack('video', 0), id: 'v1' },
  { ...makeTrack('video', 1), id: 'v2' },
  { ...makeTrack('audio', 0), id: 'a1' },
  { ...makeTrack('audio', 1), id: 'a2' },
];
const EMPTY = applyEdits(emptyProject(), [
  { op: 'settings', patch: { fpsNum: FPS, fpsDen: 1 } },
  ...tracks.map((track) => ({ op: 'addTrack' as const, track })),
  { op: 'addAsset', asset: file('cam', 100) },
  { op: 'addAsset', asset: file('cam2', 100) },
  { op: 'addAsset', asset: file('recorder', 600, 'audio') },
]);

type Init = Partial<Clip> & { id: ID; trackId: ID; assetId: ID };
const clip = (init: Init): Clip => ({
  ...makeClip(init.trackId.startsWith('v') ? 'video' : 'audio', init.trackId, {
    duration: 300,
    ...init,
  }),
  id: init.id,
});
const film = (...clips: Init[]): Project =>
  applyEdits(
    EMPTY,
    clips.map((init) => ({ op: 'addClip', clip: clip(init) })),
  );
const lock = (p: Project, id: ID): Project =>
  applyEdits(p, [{ op: 'updateTrack', id, patch: { locked: true } }]);

/** The second of the event that a clip plays at a frame. */
const event = (c: Clip, { runs }: Lined, frame: number): number =>
  runs[0].at + runs[0].rate * (c.sourceIn + ((frame - c.start) / FPS) * c.speed);

const CAMERA = line('cam', 20.0104, 1, 100);
const RECORDER = line('recorder', 0);
const plan = (p: Project, more: Partial<AlignRequest> = {}) => {
  const made = planAlign(p, { clips: Object.keys(p.clips), groups: [[RECORDER, CAMERA]], ...more });
  return { ...made, after: applyEdits(p, made.edits) };
};

describe('lining clips up by their sound', () => {
  it('moves the sound to the picture, to the part of a frame, in one step', () => {
    const p = film(
      { id: 'shot', trackId: 'v1', assetId: 'cam', start: 900, sourceIn: 2 },
      { id: 'sound', trackId: 'a1', assetId: 'recorder', start: 10, duration: 1800 },
    );
    const { after, ...made } = plan(p);
    expect(made).toMatchObject({ anchors: ['shot'], moved: ['sound'], there: [], stay: [], before: 0 });
    expect(after.clips.shot).toEqual({ ...p.clips.shot, linkId: after.clips.sound.linkId });
    // 22.0104 s of the recorder are to be heard at frame 900: it begins 660.312 frames before that.
    const { sound } = after.clips;
    expect(sound.start).toBe(240);
    expect(sound.sourceIn).toBeCloseTo(0.0104, 6);
    expect(event(sound, RECORDER, 950)).toBeCloseTo(event(after.clips.shot, CAMERA, 950), 6);
    expect(sound.linkId).not.toBeNull();
    // Asked again nothing is left to do.
    expect(planAlign(after, { clips: ['shot', 'sound'], groups: [[RECORDER, CAMERA]] })).toMatchObject({
      edits: [],
      there: ['sound'],
      moved: [],
    });
  });

  it('takes along what a clip is linked with, and asks each group once', () => {
    const p = film(
      { id: 'long', trackId: 'a2', assetId: 'recorder', start: 0, duration: 9000 },
      { id: 'shot', trackId: 'v1', assetId: 'cam', start: 30, linkId: 'x' },
      { id: 'own', trackId: 'a1', assetId: 'cam', start: 30, linkId: 'x' },
    );
    const { after, ...made } = plan(lock(p, 'a2'), { clips: ['long', 'own'], link: false });
    expect(made).toMatchObject({ anchors: ['long'], moved: ['shot'] });
    const { shot, own } = after.clips;
    expect(own.start).toBe(601);
    expect([shot.start, shot.sourceIn]).toEqual([own.start, own.sourceIn]);
    expect(event(own, CAMERA, 700)).toBeCloseTo(event(after.clips.long, RECORDER, 700), 6);
    // Nothing is linked that was not, when that is not wanted.
    expect([after.clips.long.linkId, own.linkId]).toEqual([null, 'x']);
  });

  it('goes by the files and not by the links, so that what was lined up once can be again', () => {
    const p = film(
      { id: 'shot', trackId: 'v1', assetId: 'cam', start: 900, linkId: 'x' },
      { id: 'own', trackId: 'a1', assetId: 'cam', start: 900, linkId: 'x' },
      { id: 'sound', trackId: 'a2', assetId: 'recorder', start: 0, duration: 1000, linkId: 'x' },
      // The rest of it, as it lies when it is cut and nothing is moved.
      {
        id: 'rest',
        trackId: 'a2',
        assetId: 'recorder',
        start: 1000,
        duration: 800,
        linkId: 'x',
        sourceIn: 1000 / FPS,
      },
    );
    const { after, ...made } = plan(p, { clips: ['own'] });
    expect(made).toMatchObject({ anchors: ['shot'], moved: ['sound'], stay: [] });
    const { shot, own, sound, rest } = after.clips;
    expect([shot, own]).toEqual([p.clips.shot, p.clips.own]);
    expect(event(sound, RECORDER, 950)).toBeCloseTo(event(shot, CAMERA, 950), 6);
    // Both pieces lie as they did beside one another, on their track, and all are still one link.
    expect(rest).toMatchObject({ trackId: 'a2', start: clipEnd(sound), linkId: 'x' });
  });

  it('lays nothing over anything: what finds its track taken goes to another', () => {
    const p = film(
      { id: 'sound', trackId: 'a1', assetId: 'recorder', start: 0, duration: 3000 },
      { id: 'one', trackId: 'v1', assetId: 'cam', start: 0 },
      { id: 'two', trackId: 'v1', assetId: 'cam2', start: 300 },
      { id: 'title', trackId: 'v2', assetId: 'cam', start: 600, duration: 1000 },
    );
    const groups = [[RECORDER, CAMERA, line('cam2', 22, 1, 100)]];
    const { after, ...made } = plan(p, { clips: ['sound', 'one', 'two'], groups });
    expect(made.anchors).toEqual(['one']);
    expect(overlaps(after)).toEqual([]);
    const { two } = after.clips;
    expect(event(two, groups[0][2], 100)).toBeCloseTo(event(after.clips.one, CAMERA, 100), 6);
    // It would lie over the first shot now, so it lies above it.
    expect(two.trackId).toBe('v2');
    expect(after.clips.title).toEqual(p.clips.title);
  });

  it('says how much room it takes in front, and cuts off only what finds none', () => {
    const p = film(
      { id: 'shot', trackId: 'v1', assetId: 'cam', start: 30 },
      { id: 'sound', trackId: 'a1', assetId: 'recorder', start: 0, duration: 1800 },
    );
    const { after, ...made } = plan(p);
    expect(made.before).toBe(570);
    const { sound } = after.clips;
    expect(sound.start).toBe(0);
    expect(clipEnd(sound)).toBe(1230);
    expect(event(sound, RECORDER, 40)).toBeCloseTo(event(after.clips.shot, CAMERA, 40), 6);
    // All of it before the beginning: it stays, and that is said.
    const short = applyEdits(p, [{ op: 'updateClip', id: 'sound', patch: { duration: 200 } }]);
    expect(plan(short)).toMatchObject({ stay: [{ id: 'sound', why: 'before' }], before: 570, moved: [] });
  });

  it('leaves alone what is locked, and goes by it', () => {
    const p = film(
      { id: 'shot', trackId: 'v1', assetId: 'cam', start: 900 },
      { id: 'two', trackId: 'v2', assetId: 'cam2', start: 900 },
      { id: 'sound', trackId: 'a1', assetId: 'recorder', start: 10, duration: 1800 },
    );
    const groups = [[RECORDER, CAMERA, line('cam2', 22, 1, 100)]];
    const { after, ...made } = plan(lock(lock(p, 'a1'), 'v2'), { groups });
    expect(made).toMatchObject({ anchors: ['two'], stay: [{ id: 'sound', why: 'locked' }], moved: ['shot'] });
    expect(after.clips.sound).toEqual(p.clips.sound);
    expect(after.clips.two).toEqual(p.clips.two);
  });

  it('leaves alone what plays at another speed or in no usual way, and says so', () => {
    const p = film(
      { id: 'shot', trackId: 'v1', assetId: 'cam', start: 900 },
      { id: 'slow', trackId: 'v2', assetId: 'cam2', start: 0, speed: 0.5 },
      { id: 'held', trackId: 'v2', assetId: 'cam2', start: 600, freeze: true },
      { id: 'sound', trackId: 'a1', assetId: 'recorder', start: 10, duration: 1800 },
    );
    const { after, ...made } = plan(p, { groups: [[RECORDER, CAMERA, line('cam2', 22, 1, 100)]] });
    expect(made.moved).toEqual(['sound']);
    expect(made.stay).toEqual([
      { id: 'held', why: 'speed' },
      { id: 'slow', why: 'speed' },
    ]);
    expect(after.clips.slow).toEqual(p.clips.slow);
  });
});

describe('clocks that run apart', () => {
  const FAST = line('cam', 20, 1 / (1 + 200e-6), 100);
  const p = film(
    { id: 'shot', trackId: 'v1', assetId: 'cam', start: 900, duration: 3000 },
    { id: 'sound', trackId: 'a1', assetId: 'recorder', start: 0, duration: 9000 },
  );

  it('are off by the least at both ends, and it is said by how much', () => {
    const { after, ...made } = plan(p, { groups: [[RECORDER, FAST]] });
    const { shot, sound } = after.clips;
    const off = [0, 1500, 3000].map((k) => event(sound, RECORDER, 900 + k) - event(shot, FAST, 900 + k));
    expect(off[0]).toBeCloseTo(-0.01, 4);
    expect(off[1]).toBeCloseTo(0, 6);
    expect(off[2]).toBeCloseTo(0.01, 4);
    expect(made.drift).toEqual([{ id: 'sound', seconds: expect.closeTo(0.01, 4) }]);
    expect(sound.speed).toBe(1);
  });

  it('go together to the end once they have a speed, and the picture keeps its own', () => {
    const { after, ...made } = plan(p, { groups: [[RECORDER, FAST]], speeds: true });
    const { shot, sound } = after.clips;
    expect(made.drift).toEqual([]);
    expect(shot.speed).toBe(1);
    expect(sound.speed).toBeCloseTo(1 / (1 + 200e-6), 9);
    // Resampled and not stretched: nobody hears a pitch that is off by so little.
    expect(sound.keepPitch).toBeNull();
    for (const k of [0, 1500, 3000])
      expect(event(sound, RECORDER, 900 + k)).toBeCloseTo(event(shot, FAST, 900 + k), 6);
    // The same length of it as before, which takes a frame or two more.
    expect(sound.duration).toBe(9002);
  });

  it('are measured by the one that ran all the time, whichever clip stays', () => {
    const late = film(
      { id: 'first', trackId: 'v1', assetId: 'cam', start: 0 },
      { id: 'second', trackId: 'v1', assetId: 'cam2', start: 5000 },
      { id: 'sound', trackId: 'a1', assetId: 'recorder', start: 0, duration: 18000 },
    );
    const groups = [[RECORDER, line('cam', 1, 1 - 200e-6, 100), line('cam2', 500, 1, 100)]];
    const { after } = plan(late, { groups });
    const { second, sound } = after.clips;
    // By the clock of the first camera it would be a tenth of a second off.
    expect(event(second, groups[0][2], 15100)).toBeCloseTo(event(sound, RECORDER, 15100), 6);
  });

  it('that jump are told with the part that is off', () => {
    const stopped: Lined = {
      ...RECORDER,
      runs: [
        { from: 0, to: 60, at: 0, rate: 1 },
        { from: 64, to: 300, at: 6.5, rate: 1 },
      ],
    };
    const q = film(
      { id: 'shot', trackId: 'v1', assetId: 'cam', start: 900, sourceIn: 60, duration: 1200 },
      { id: 'sound', trackId: 'a1', assetId: 'recorder', start: 900, sourceIn: 50, duration: 1800 },
    );
    const { after, ...made } = plan(q, { groups: [[stopped, line('cam', 0, 1, 100)]] });
    const { sound } = after.clips;
    // The longer part of it is where it belongs.
    expect(sound.start).toBe(900 + (56.5 - 60) * FPS);
    expect(made.broken).toEqual([
      { id: 'sound', from: sound.start, to: sound.start + 300, seconds: expect.closeTo(-6.5, 6) },
    ]);
    // Cut there, both halves find their place.
    const cut = applyEdits(after, [
      { op: 'updateClip', id: 'sound', patch: { start: sound.start + 300, sourceIn: 60, duration: 1500 } },
      { op: 'addClip', clip: { ...sound, id: 'before', duration: 300 } },
    ]);
    const again = plan(cut, { groups: [[stopped, line('cam', 0, 1, 100)]] });
    expect(again).toMatchObject({ anchors: ['shot'], moved: ['before'], there: ['sound'], broken: [] });
    expect(again.after.clips.before.start).toBe(sound.start + 300 - 300 - 6.5 * FPS);
  });
});

it('puts everything where the same is heard, wherever it was, and touches nothing else', () => {
  const rnd = random(11);
  for (let round = 0; round < 200; round++) {
    const at = [0, 5 + rnd() * 100, 5 + rnd() * 300];
    const groups = [[RECORDER, line('cam', at[1], 1, 100), line('cam2', at[2], 1, 100)]];
    const p = film(
      { id: 'sound', trackId: 'a1', assetId: 'recorder', start: Math.floor(rnd() * 900), duration: 18000 },
      { id: 'one', trackId: 'v1', assetId: 'cam', start: 20000 + Math.floor(rnd() * 900), linkId: 'x' },
      { id: 'own', trackId: 'a2', assetId: 'cam', start: 0, linkId: 'x' },
      { id: 'two', trackId: 'v1', assetId: 'cam2', start: 40000, sourceIn: rnd() * 50 },
      { id: 'other', trackId: 'v2', assetId: 'cam', start: 5000, duration: 9000 },
    );
    const q = applyEdits(p, [{ op: 'updateClip', id: 'own', patch: { start: p.clips.one.start } }]);
    const { after, ...made } = plan(q, { clips: ['sound', 'one', 'two'], groups });
    expect(made.stay).toEqual([]);
    expect(overlaps(after)).toEqual([]);
    expect(after.clips.other).toEqual(q.clips.other);
    const { sound, one, own, two } = after.clips;
    for (const [c, lined] of [
      [one, groups[0][1]],
      [own, groups[0][1]],
      [two, groups[0][2]],
    ] as const) {
      expect(event(c, lined, c.start)).toBeCloseTo(event(sound, RECORDER, c.start), 6);
      expect(c.sourceIn).toBeGreaterThanOrEqual(0);
      expect(Number.isInteger(c.start) && Number.isInteger(c.duration)).toBe(true);
    }
  }
});
