import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MASK,
  animated,
  applyEdits,
  boxInPicture,
  boxOfGoal,
  canFollowIn,
  followPath,
  followedUntil,
  followStretch,
  hiddenAt,
  hideArea,
  intoLayer,
  maskAt,
  mayFollow,
  outOfPicture,
  poseAt,
  setSpeed,
  sourceTimeAt,
  splitClips,
  thinned,
} from '../src';
import type { Clip, FollowGoal, ID, PathStep, Project } from '../src';
import { addClip, fixture } from './helpers';

const FPS = 30;

/** Where the thing is in the file at `t` seconds: it swings, comes closer and turns. */
const thing = (t: number): PathStep => ({
  t,
  x: 0.5 + 0.2 * Math.sin(t * 1.7),
  y: 0.45 + 0.1 * Math.cos(t * 1.1),
  size: 1 + 0.4 * Math.sin(t * 0.9),
  turn: 40 * Math.sin(t * 1.3),
  sure: true,
});
/** The path as the engine gives it: one step for each frame of the file. */
const looked = (from: number, to: number, fps = FPS): PathStep[] => {
  const out: PathStep[] = [];
  for (let n = Math.ceil(from * fps); n <= to * fps; n++) out.push(thing(n / fps));
  return out;
};

/** A video with a title over it. */
function stage(init: Partial<Clip> = {}, over: Partial<Clip> = {}): { p: Project; v: ID; t: ID } {
  const f = fixture();
  const a = addClip(f.p, f.v1.id, 0, 120, { sourceIn: 2, ...init });
  const b = addClip(a.p, f.v2.id, 0, 120, { type: 'text', assetId: undefined, x: 0.1, y: -0.2, ...over });
  return { p: b.p, v: a.clip.id, t: b.clip.id };
}
/** Where the thing is seen in the film at `frame`, by the frame of the file that is seen there. */
function seen(p: Project, id: ID, frame: number): [number, number] {
  const c = p.clips[id];
  const t = Math.floor(sourceTimeAt(c, frame - c.start, p) * FPS + 0.06) / FPS;
  const s = thing(t);
  return outOfPicture(p, c, frame, [s.x, s.y]);
}
const after = (p: Project, v: ID, goal: FollowGoal, frame: number, steps = looked(0, 40), opts = {}) => {
  const r = followPath(p, v, steps, goal, frame, opts);
  expect(r.why).toBeNull();
  return { q: applyEdits(p, r.edits), r };
};

describe('following a thing in a video', () => {
  const ways: [string, Partial<Clip>, ((p: Project, id: ID) => Project)?][] = [
    ['as it is', {}],
    [
      'small, turned, mirrored and off the middle',
      { scaleX: 0.5, scaleY: 0.5, x: 0.2, y: -0.1, rotation: 30, flipH: true },
    ],
    [
      'cropped and round another point',
      { cropL: 0.2, cropT: 0.1, anchorX: 0.2, anchorY: 0.9, scaleX: 1.3, scaleY: 1.3 },
    ],
    ['backwards', { reverse: true }],
    ['fast', {}, (p, id) => applyEdits(p, setSpeed(p, [id], 2))],
    [
      'with a ramp',
      {
        ramp: [
          { m: 2, v: 0.8 },
          { m: 4, v: 2 },
          { m: 7, v: 0.8 },
        ],
      },
    ],
    [
      'while it moves itself',
      {
        keyframes: {
          x: [
            { t: 0, v: -0.2, e: 'linear' },
            { t: 119, v: 0.3, e: 'linear' },
          ],
          scaleX: [
            { t: 0, v: 1, e: 'linear' },
            { t: 119, v: 2, e: 'linear' },
          ],
          scaleY: [
            { t: 0, v: 1, e: 'linear' },
            { t: 119, v: 2, e: 'linear' },
          ],
        },
      },
    ],
  ];
  for (const [how, init, then] of ways)
    it(`keeps a title beside it at every frame, with a video that is ${how}`, () => {
      const s = stage(init);
      const p = then ? then(s.p, s.v) : s.p;
      const { q, r } = after(p, s.v, { kind: 'clip', id: s.t }, 30);
      const [x0, y0] = seen(p, s.v, 30);
      const end = Math.min(120, p.clips[s.v].duration);
      expect([r.from, r.to]).toEqual([0, end]);
      let worst = 0;
      for (let f = 0; f < end; f++) {
        const [x, y] = seen(p, s.v, f);
        const at = poseAt(q.clips[s.t], f);
        worst = Math.max(worst, Math.hypot(at.x - 0.1 - (x - x0), ((at.y + 0.2 - (y - y0)) * 9) / 16));
      }
      expect(worst).toBeLessThan(0.003);
      // It is where it was put at the frame the box was drawn in, and is as large as it was.
      expect(poseAt(q.clips[s.t], 30).x).toBeCloseTo(0.1, 2);
      expect(q.clips[s.t].keyframes.scaleX).toBeUndefined();
      // Few enough to be taken hold of: far fewer than one for each frame.
      expect(r.keyframes).toBeLessThan(end * 0.55);
    });

  it('has a title grow and turn round the thing when asked to', () => {
    const s = stage();
    const { q } = after(s.p, s.v, { kind: 'clip', id: s.t }, 0, looked(0, 40), { size: true, turn: true });
    const clip = q.clips[s.t];
    const [a, b] = [thing(2), thing(2 + 70 / FPS)];
    expect(animated(clip, 'scaleX', 70, 1) / (b.size / a.size)).toBeCloseTo(1, 1);
    expect(animated(clip, 'rotation', 70, 0)).toBeCloseTo(b.turn - a.turn, 0);
    // What is beside a thing that turns goes round it, in pixels of the film.
    const k = b.size / a.size;
    const turn = ((b.turn - a.turn) * Math.PI) / 180;
    const [dx, dy] = [(0.6 - a.x) * 1920, (0.3 - a.y) * 1080];
    const at = poseAt(clip, 70);
    expect(at.x + 0.5).toBeCloseTo(b.x + (k * (dx * Math.cos(turn) - dy * Math.sin(turn))) / 1920, 2);
    expect(at.y + 0.5).toBeCloseTo(b.y + (k * (dx * Math.sin(turn) + dy * Math.cos(turn))) / 1080, 2);
  });

  it('keeps a hidden area on it, in the picture itself, whatever the clip is put through', () => {
    const s = stage({ flipH: true, rotation: 20, scaleX: 0.8, scaleY: 0.8, reverse: true });
    const [x, y] = seen(s.p, s.v, 60);
    const made = hideArea(s.p, s.v, 60, { area: { x, y, w: 0.1, h: 0.2 } });
    const p = applyEdits(s.p, made.edits);
    const goal: FollowGoal = { kind: 'area', id: s.v, effectId: made.effectId! };
    const { q } = after(p, s.v, goal, 60);
    const size = (f: number): number => thing(Math.round(sourceTimeAt(p.clips[s.v], f, p) * FPS) / FPS).size;
    for (let f = 0; f < 120; f += 7) {
      const area = hiddenAt(q, q.clips[s.v], made.effectId!, f)!;
      const [tx, ty] = seen(p, s.v, f);
      expect(Math.hypot(area.x - tx, area.y - ty)).toBeLessThan(0.004);
      // Whoever comes closer is larger, and has to be hidden all the same.
      expect(area.w / 0.1).toBeCloseTo(size(f) / size(60), 1);
    }
  });

  it('keeps the mask of the clip itself on it, and that of a layer over it', () => {
    const s = stage({
      flipH: true,
      scaleX: 1.4,
      scaleY: 1.4,
      x: 0.1,
      mask: { ...DEFAULT_MASK, w: 0.2, h: 0.2 },
    });
    const own = after(s.p, s.v, { kind: 'mask', id: s.v }, 10).q;
    const f = fixture();
    const a = addClip(f.p, f.v1.id, 0, 120, { sourceIn: 2, flipH: true, scaleX: 1.4, scaleY: 1.4, x: 0.1 });
    const b = addClip(a.p, f.v2.id, 0, 120, {
      type: 'adjustment',
      assetId: undefined,
      mask: { ...DEFAULT_MASK, w: 0.2, h: 0.2 },
    });
    const over = after(b.p, a.clip.id, { kind: 'mask', id: b.clip.id }, 10).q;
    for (let n = 0; n < 120; n += 11) {
      const now = seen(s.p, s.v, n);
      const at = seen(s.p, s.v, 10);
      const [u, v] = intoLayer(s.p, s.p.clips[s.v], n, now);
      const [u0, v0] = intoLayer(s.p, s.p.clips[s.v], 10, at);
      const mask = maskAt(own.clips[s.v], n)!;
      const layer = maskAt(over.clips[b.clip.id], n)!;
      const k = mask.w / 0.2;
      const { size } = thing(2 + n / FPS);
      expect(k).toBeCloseTo(size / thing(2 + 10 / FPS).size, 1);
      expect(Math.hypot(mask.x - (u + k * (0.5 - u0)), mask.y - (v + k * (0.5 - v0)))).toBeLessThan(0.006);
      expect(
        Math.hypot(layer.x - (now[0] + k * (0.5 - at[0])), layer.y - (now[1] + k * (0.5 - at[1]))),
      ).toBeLessThan(0.006);
    }
  });

  it('goes straight over what was guessed, and leaves out what was guessed at the end', () => {
    const s = stage();
    const steps = looked(2, 6).map((q, i): PathStep =>
      // Hidden for a second, and guessed to be far off by then. Lost for good after three seconds.
      (i >= 30 && i < 60) || i > 90 ? { ...q, x: q.x + 0.4, sure: false } : q,
    );
    const { q, r } = after(s.p, s.v, { kind: 'clip', id: s.t }, 0, steps);
    expect(r.to).toBeLessThan(94);
    const x = (f: number): number => poseAt(q.clips[s.t], f).x;
    const [a, b] = [x(29), x(60)];
    for (let f = 29; f <= 60; f++)
      expect(Math.abs(x(f) - (a + ((b - a) * (f - 29)) / 31))).toBeLessThan(0.003);
    // It stays where the thing was seen last.
    expect(x(119)).toBe(x(r.to - 1));
  });

  it('is gone on with from another frame, and what there was before that stays', () => {
    const s = stage();
    const goal: FollowGoal = { kind: 'clip', id: s.t };
    const first = after(s.p, s.v, goal, 0, looked(2, 4)).q;
    // The title is put elsewhere by hand at frame 80, and followed from there on.
    const moved = applyEdits(first, [
      {
        op: 'updateClip',
        id: s.t,
        patch: {
          keyframes: {
            ...first.clips[s.t].keyframes,
            x: [...first.clips[s.t].keyframes.x, { t: 80, v: 0.3, e: 'linear' }],
          },
        },
      },
    ]);
    expect(followedUntil(first, goal, 80)).toBe(60);
    expect(followedUntil(s.p, goal, 80)).toBeNull();
    const { q } = after(moved, s.v, goal, 80, looked(2 + 80 / FPS, 6));
    for (let f = 0; f < 60; f += 5) expect(poseAt(q.clips[s.t], f).x).toBe(poseAt(first.clips[s.t], f).x);
    const [x0] = seen(s.p, s.v, 80);
    for (let f = 80; f < 120; f += 5)
      expect(poseAt(q.clips[s.t], f).x).toBeCloseTo(0.3 + seen(s.p, s.v, f)[0] - x0, 2);
  });

  it('goes on evenly in slow motion, where the video stands still for some frames', () => {
    const s = stage();
    const p = applyEdits(s.p, setSpeed(s.p, [s.v], 0.2));
    const { q } = after(p, s.v, { kind: 'clip', id: s.t }, 0, looked(0, 40), { error: 1e-6 });
    const step = (f: number): number => poseAt(q.clips[s.t], f + 1).x - poseAt(q.clips[s.t], f).x;
    let stood = 0;
    for (let f = 5; f < 60; f++) if (Math.abs(step(f)) < 1e-5) stood++;
    expect(stood).toBeLessThan(4);
  });

  it('says why nothing can follow', () => {
    const s = stage();
    const goal: FollowGoal = { kind: 'clip', id: s.t };
    expect(mayFollow(s.p, s.v, goal)).toBeNull();
    expect(mayFollow(s.p, s.t, goal)).toBe('no picture');
    expect(mayFollow(s.p, s.v, { kind: 'clip', id: s.v })).toBe('itself');
    expect(mayFollow(s.p, s.v, { kind: 'mask', id: s.v })).toBe('no goal');
    expect(mayFollow(s.p, s.v, { kind: 'area', id: s.v, effectId: 'nobody' })).toBe('no goal');
    const track = s.p.clips[s.t].trackId;
    const locked = { ...s.p, tracks: { ...s.p.tracks, [track]: { ...s.p.tracks[track], locked: true } } };
    expect(mayFollow(locked, s.v, goal)).toBe('locked');
    expect(followPath(locked, s.v, looked(0, 9), goal, 0)).toMatchObject({ why: 'locked', edits: [] });
    const later = { ...s.p, clips: { ...s.p.clips, [s.t]: { ...s.p.clips[s.t], start: 500 } } };
    expect(mayFollow(later, s.v, goal)).toBe('apart');
    expect(followPath(s.p, s.v, looked(30, 31), goal, 0).why).toBe('nothing seen');
    expect(followPath(s.p, s.v, [], goal, 0).why).toBe('nothing seen');
    expect(canFollowIn(s.p, s.p.clips[s.v])).toBe(true);
    expect(canFollowIn(s.p, { ...s.p.clips[s.v], type: 'image' })).toBe(false);
  });

  it('asks for the part of the file that is seen while the goal is there', () => {
    const s = stage({}, { start: 30, duration: 60 });
    const goal: FollowGoal = { kind: 'clip', id: s.t };
    expect(followStretch(s.p, s.v, goal, 45)).toEqual({ at: 2 + 45 / 30, from: 3, to: 2 + 89 / 30 });
    // Nobody can draw a box where the clip is not seen: the nearest frame is taken.
    expect(followStretch(s.p, s.v, goal, 0)!.at).toBe(3);
    const back = stage({ reverse: true });
    const all = followStretch(back.p, back.v, null, 0)!;
    expect(all.at).toBe(all.to);
    // Gone on with from frame 60, with a path that is there up to frame 50.
    expect(followStretch(s.p, s.v, goal, 60, 50)).toEqual({ at: 4, from: 2 + 50 / 30, to: 2 + 89 / 30 });
    expect(followStretch(back.p, back.v, null, 60, 50)).toEqual({
      at: 2 + 59 / 30,
      from: 2,
      to: 2 + 69 / 30,
    });
    // A piece of a clip that was cut asks for no more than it shows.
    const cut = applyEdits(s.p, splitClips(s.p, [s.v], 60).edits);
    expect(followStretch(cut, s.v, null, 0)!.to).toBeCloseTo(2 + 59 / 30);
  });

  it('finds the box in the picture of the file, turned as the clip is not', () => {
    const s = stage({ rotation: 90, scaleX: 0.5, scaleY: 0.5, flipV: true });
    const box = { x: 0.55, y: 0.4, w: 0.1, h: 0.2 };
    const in90 = boxInPicture(s.p, s.v, 0, box)!;
    expect(Math.abs(in90.turn)).toBeCloseTo(90);
    const [x, y] = outOfPicture(s.p, s.p.clips[s.v], 0, [in90.x, in90.y]);
    expect(x).toBeCloseTo(0.55);
    expect(y).toBeCloseTo(0.4);
    // In a clip of half the size what is seen as 192 pixels is 384 of them.
    expect(in90.w * 1920).toBeCloseTo(384);
    expect(in90.h * 1080).toBeCloseTo(432);
    const made = hideArea(s.p, s.v, 0, { area: { x: 0.5, y: 0.5, w: 0.1, h: 0.1 } });
    const p = applyEdits(s.p, made.edits);
    const own = boxOfGoal(p, { kind: 'area', id: s.v, effectId: made.effectId! }, 0)!;
    const drawn = hiddenAt(p, p.clips[s.v], made.effectId!, 0)!;
    expect(own.x).toBeCloseTo(drawn.x);
    expect(own.w * 1920).toBeCloseTo(boxInPicture(p, s.v, 0, own)!.w * 1920 * 0.5, 0);
    expect(boxOfGoal(p, { kind: 'clip', id: s.t }, 0)).toBeNull();
  });
});

describe('thinning a path', () => {
  const rows = (n: number, at: (t: number) => number[]) =>
    Array.from({ length: n }, (_, t) => ({ t, v: at(t) }));
  it('takes two keyframes for a straight way and three for one bend', () => {
    expect(
      thinned(
        rows(300, (t) => [t * 0.01, 1]),
        [1, 1],
        1e-3,
      ).map((r) => r.t),
    ).toEqual([0, 299]);
    expect(
      thinned(
        rows(200, (t) => [Math.abs(t - 80) * 0.01]),
        [1],
        1e-3,
      ).map((r) => r.t),
    ).toEqual([0, 80, 199]);
  });
  it('is nowhere off by more than it may be, for any value by what it counts', () => {
    let seed = 7;
    const dice = (): number => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
    let [x, y] = [0, 0];
    const wild = rows(700, () => [(x += dice() * 0.01), (y += dice() * 0.01)]);
    const kept = thinned(wild, [1, 0.5], 0.01);
    expect(kept.length).toBeLessThan(500);
    for (const { t, v } of wild) {
      const j = kept.findIndex((r) => r.t >= t);
      const [a, b] = [kept[Math.max(0, j - 1)], kept[j]];
      const u = b.t === a.t ? 0 : (t - a.t) / (b.t - a.t);
      expect(Math.abs(a.v[0] + (b.v[0] - a.v[0]) * u - v[0])).toBeLessThanOrEqual(0.01 + 1e-12);
      expect(Math.abs(a.v[1] + (b.v[1] - a.v[1]) * u - v[1])).toBeLessThanOrEqual(0.02 + 1e-12);
    }
  });
});
