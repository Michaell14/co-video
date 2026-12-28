import { describe, expect, it } from 'vitest';
import {
  ASSET_DEFAULTS,
  MOVE_PATHS,
  applyEdits,
  arrange,
  clipEnd,
  emptyProject,
  enlargedAt,
  fillsFilm,
  makeClip,
  makeTrack,
  pictureBox,
  placeWithin,
  resolveFrame,
  slowMoves,
  zoomBack,
  zoomTo,
} from '@tandem/core';
import type { Asset, Clip, ClipLayer, Project, SlowMove } from '@tandem/core';
import { layerPoint, layoutLayer, measureClip } from '../src/gl/layout';

let seed = 1;
const random = (lo = 0, hi = 1): number => {
  seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
  return lo + (hi - lo) * (seed / 0x7fffffff);
};
const one = <T>(list: readonly T[]): T => list[Math.min(list.length - 1, Math.floor(random() * list.length))];

const FILMS: [number, number][] = [
  [1920, 1080],
  [1080, 1920],
  [1080, 1080],
  [2560, 1080],
];
const PICTURES: [number, number][] = [
  [1920, 1080],
  [1080, 1920],
  [4000, 3000],
  [3000, 4000],
  [6000, 1200],
  [640, 640],
];

function film(
  [W, H]: [number, number],
  pictures: [Partial<Clip>, [number, number]][],
): { p: Project; ids: string[] } {
  const track = makeTrack('video', 0);
  let p = applyEdits(emptyProject(), [
    { op: 'settings', patch: { width: W, height: H } },
    { op: 'addTrack', track },
  ]);
  const ids: string[] = [];
  pictures.forEach(([init, [width, height]], i) => {
    const asset: Asset = { ...ASSET_DEFAULTS, id: `a${i}`, name: 'p.png', kind: 'image', width, height };
    const clip = makeClip('image', track.id, { assetId: asset.id, start: i * 150, duration: 150, ...init });
    ids.push(clip.id);
    p = applyEdits(p, [
      { op: 'addAsset', asset },
      { op: 'addClip', clip },
    ]);
  });
  return { p, ids };
}

const layerAt = (p: Project, id: string, frame: number): ClipLayer => {
  for (const l of resolveFrame(p, frame).layers) {
    if (l.kind === 'clip' && l.layer.clip.id === id) return l.layer;
    if (l.kind === 'transition') for (const side of [l.a, l.b]) if (side?.clip.id === id) return side;
  }
  throw new Error(`${id} is not seen at ${frame}`);
};

/** A point of the picture in the film, as the compositor lays it out. */
function drawnAt(p: Project, id: string, frame: number, u: number, v: number): [number, number] {
  const L = layerAt(p, id, frame);
  const size = measureClip(L.clip, p) as { w: number; h: number };
  const { width: W, height: H } = p.settings;
  return layerPoint(layoutLayer(L, size.w, size.h, W, H, 1), u, v);
}

/** Whether what is seen of a picture covers all four corners of the film, by its four corners as they are drawn. */
function drawnOverAll(p: Project, id: string, frame: number): boolean {
  const { v } = layerAt(p, id, frame);
  const { width: W, height: H } = p.settings;
  const [l, t, r, b] = [v.cropL, v.cropT, 1 - v.cropR, 1 - v.cropB];
  const quad = [
    [l, t],
    [r, t],
    [r, b],
    [l, b],
  ].map(([x, y]) => drawnAt(p, id, frame, x, y));
  return [
    [0, 0],
    [W, 0],
    [W, H],
    [0, H],
  ].every(([x, y]) =>
    quad.every(([ax, ay], i) => {
      const [bx, by] = quad[(i + 1) % 4];
      const away = ((bx - ax) * (y - ay) - (by - ay) * (x - ax)) / Math.hypot(bx - ax, by - ay);
      return away >= -0.01;
    }),
  );
}

/** A picture as somebody may have left it. */
const anyClip = (): Partial<Clip> => ({
  fit: one(['contain', 'cover', 'stretch', 'none'] as const),
  rotation: one([0, 0, 0, 90, -90, 180, 4, -12]),
  anchorX: one([0.5, 0.5, 0, 1, 0.3]),
  anchorY: one([0.5, 0.5, 0, 1, 0.8]),
  flipH: random() < 0.3,
  flipV: random() < 0.2,
  cropL: one([0, 0, 0.1, 0.25]),
  cropT: one([0, 0, 0.05]),
  cropR: one([0, 0, 0.2]),
  cropB: one([0, 0, 0.12]),
  x: one([0, 0, 0.05, -0.1]),
  y: one([0, 0, -0.07]),
  scaleX: one([1, 1, 1.4, 0.8]),
  scaleY: one([1, 1, 1.4, 0.8]),
});

describe('where a move puts a picture, by the layout the compositor draws with', () => {
  it('reckons with the same box for every way of filling the film', () => {
    for (const fit of ['contain', 'cover', 'stretch', 'none', 'blur'] as const)
      for (const size of PICTURES) {
        const { p, ids } = film([1920, 1080], [[{ fit }, size]]);
        const L = layerAt(p, ids[0], 0);
        const box = layoutLayer(L, size[0], size[1], 1920, 1080, 1);
        const mine = pictureBox(p, p.clips[ids[0]]);
        expect([mine.w, mine.h], fit).toEqual([expect.closeTo(box.boxW, 6), expect.closeTo(box.boxH, 6)]);
      }
  });

  it('shows the place that was chosen over the whole film, whatever was done to the clip', () => {
    for (let i = 0; i < 400; i++) {
      const { p, ids } = film(one(FILMS), [[anyClip(), one(PICTURES)]]);
      const [id] = ids;
      const { width: W, height: H } = p.settings;
      const frame = Math.round(random(0, 100));
      const wanted = { x: random(), y: random(), size: random(0.1, 0.9) };
      const place = placeWithin(p, id, frame, wanted);
      const r = zoomTo(p, id, frame, wanted);
      expect(r.changed).toEqual([id]);
      const q = applyEdits(p, r.edits);
      const arrived = frame + 18;
      // What lay at the two corners of the place lies at the corners of the film.
      for (const [sx, sy] of [
        [-0.5, -0.5],
        [0.5, 0.5],
      ]) {
        const at: [number, number] = [(place.x + sx * place.size) * W, (place.y + sy * place.size) * H];
        const L = layerAt(p, id, frame);
        const size = measureClip(L.clip, p) as { w: number; h: number };
        const box = layoutLayer(L, size.w, size.h, W, H, 1);
        const c = Math.cos(box.rotation);
        const s = Math.sin(box.rotation);
        const [dx, dy] = [at[0] - box.px, at[1] - box.py];
        const u = (c * dx + s * dy) / (box.boxW * box.sx) + box.anchorX;
        const v = (-s * dx + c * dy) / (box.boxH * box.sy) + box.anchorY;
        const [x, y] = drawnAt(q, id, arrived, u, v);
        expect(Math.abs(x - (0.5 + sx) * W), `${i} across`).toBeLessThan(0.01);
        expect(Math.abs(y - (0.5 + sy) * H), `${i} down`).toBeLessThan(0.01);
      }
      // A picture that filled the film goes on filling it, at every frame of the way.
      if (drawnOverAll(p, id, frame)) {
        for (let f = frame; f <= arrived; f++) expect(drawnOverAll(q, id, f), `${i} at ${f}`).toBe(true);
        expect(r.edges).toEqual([]);
      }
      expect(fillsFilm(q, q.clips[id], arrived), `${i}`).toBe(drawnOverAll(q, id, arrived));
      expect(r.edges.length > 0, `${i}`).toBe(!everyFrame(q, id, frame));
      // And back: as it was.
      const back = applyEdits(q, zoomBack(q, id, arrived + 5).edits);
      for (const [u, v] of [
        [0, 0],
        [1, 1],
      ]) {
        const [ax, ay] = drawnAt(p, id, 0, u, v);
        const [bx, by] = drawnAt(back, id, 149, u, v);
        expect(Math.hypot(ax - bx, ay - by), `${i} back`).toBeLessThan(0.01);
      }
    }
  });

  it('keeps the edges out when one zoom takes over from another at full speed, or the clip turns', () => {
    for (let i = 0; i < 200; i++) {
      const init = { ...anyClip(), rotation: 0, fit: 'cover' as const, x: 0, y: 0, scaleX: 1.1, scaleY: 1.1 };
      const crop = { cropL: 0, cropR: 0, cropT: 0, cropB: 0 };
      const { p, ids } = film(one(FILMS), [[{ ...init, ...crop }, one(PICTURES)]]);
      const [id] = ids;
      const at = (): { x: number; y: number; size: number } => ({
        x: one([0, 1, random()]),
        y: one([0, 1, random()]),
        size: random(0.1, 1),
      });
      const first = applyEdits(p, zoomTo(p, id, 20, at()).edits);
      const r = zoomTo(first, id, 26 + (i % 8), at());
      expect(r.edges, `${i}`).toEqual([]);
      expect(everyFrame(applyEdits(first, r.edits), id, 0), `${i}`).toBe(true);
    }
    const rotation = [
      { t: 0, v: 0, e: 'linear' as const },
      { t: 20, v: 0, e: 'linear' as const },
      { t: 30, v: 12, e: 'linear' as const },
    ];
    const { p, ids } = film([1920, 1080], [[{ keyframes: { rotation } }, [1920, 1080]]]);
    const q = applyEdits(p, zoomTo(p, ids[0], 20, { x: 0, y: 0, size: 0.4 }).edits);
    expect(drawnOverAll(q, ids[0], 38)).toBe(true);
  });

  it('never lets an edge into the film while a picture that is part of it moves slowly', () => {
    const kinds: SlowMove[] = ['in', 'out', 'left', 'right', 'up', 'down'];
    for (let i = 0; i < 400; i++) {
      const init = { ...anyClip(), x: 0, y: 0, scaleX: 1, scaleY: 1 };
      if (init.fit === 'none') init.fit = 'contain';
      const { p, ids } = film(one(FILMS), [[{ ...init, duration: one([2, 30, 150]) }, one(PICTURES)]]);
      const kind = one(kinds);
      const r = slowMoves(p, ids, kind, { towards: { x: random(), y: random() } });
      const q = applyEdits(p, r.edits);
      const cropped = !!(init.cropL || init.cropR || init.cropT || init.cropB);
      const odd = init.rotation !== 0;
      // A picture that was cropped or turned may lie clear of every side: then it is small on purpose.
      if (r.edges.length) {
        expect(cropped || odd, `${i}`).toBe(true);
        continue;
      }
      expect(everyFrame(q, ids[0], 0), `${i} ${kind}`).toBe(true);
      const c = q.clips[ids[0]];
      const [a, b] = [0, c.duration - 1].map((f) => drawnAt(q, ids[0], f, 0.5, 0.5));
      if (kind === 'left') expect(b[0]).toBeLessThan(a[0]);
      if (kind === 'right') expect(b[0]).toBeGreaterThan(a[0]);
      if (kind === 'up') expect(b[1]).toBeLessThan(a[1]);
      if (kind === 'down') expect(b[1]).toBeGreaterThan(a[1]);
      const size = (f: number): number => enlargedAt(q, c, f);
      if (kind === 'in') expect(size(c.duration - 1)).toBeGreaterThan(size(0));
      if (kind === 'out') expect(size(c.duration - 1)).toBeLessThan(size(0));
    }
  });

  it('keeps the edges out while the clip turns by keyframes of its own', () => {
    for (const kind of ['in', 'out', 'left', 'up'] as const) {
      const rotation = [
        { t: 0, v: 0, e: 'easeInOut' as const },
        { t: 70, v: 14, e: 'easeInOut' as const },
        { t: 149, v: -9, e: 'linear' as const },
      ];
      const { p, ids } = film([1920, 1080], [[{ keyframes: { rotation } }, [4000, 3000]]]);
      const r = slowMoves(p, ids, kind);
      const q = applyEdits(p, r.edits);
      expect(q.clips[ids[0]].keyframes.rotation).toEqual(rotation);
      expect(r.edges, kind).toEqual([]);
      expect(everyFrame(q, ids[0], 0), kind).toBe(true);
    }
  });

  it('goes on moving under a transition, without an edge there either', () => {
    const { p, ids } = film(
      [1920, 1080],
      [
        [{}, [1080, 1920]],
        [{ transIn: { type: 'dissolve', duration: 31, params: {} } }, [4000, 3000]],
      ],
    );
    const q = applyEdits(p, slowMoves(p, ids, 'in').edits);
    // The dissolve runs from 15 frames before the cut to 16 after it.
    const steps = (id: string, from: number, to: number): number[] => {
      const out: number[] = [];
      for (let f = from; f < to; f++) out.push(drawnAt(q, id, f + 1, 0, 0)[0] - drawnAt(q, id, f, 0, 0)[0]);
      return out;
    };
    for (const s of steps(ids[0], 0, 165)) expect(s).toBeLessThan(-0.05);
    for (const s of steps(ids[1], 135, 299)) expect(s).toBeGreaterThan(0.05);
    for (let f = 0; f < 166; f++) expect(drawnOverAll(q, ids[0], f), `${f}`).toBe(true);
    for (let f = 135; f < 300; f++) expect(drawnOverAll(q, ids[1], f), `${f}`).toBe(true);
  });

  function everyFrame(p: Project, id: string, from: number): boolean {
    for (let f = from; f < clipEnd(p.clips[id]); f++) if (!drawnOverAll(p, id, f)) return false;
    return true;
  }
});

/** The stretch of the film in which something of a picture is seen, as it is drawn. */
function drawnIn(p: Project, id: string, frame: number): [number, number, number, number] {
  const { v } = layerAt(p, id, frame);
  const [ax, ay] = drawnAt(p, id, frame, v.cropL, v.cropT);
  const [bx, by] = drawnAt(p, id, frame, 1 - v.cropR, 1 - v.cropB);
  return [Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)];
}

const near = (got: number[], want: number[], what: string): void =>
  got.forEach((v, i) => expect(Math.abs(v - want[i]), `${what} ${got} ${want}`).toBeLessThan(0.01));

describe('several pictures on one screen, by the layout the compositor draws with', () => {
  it('fills each place to the pixel, whatever the shape of the film and of the picture', () => {
    for (let i = 0; i < 200; i++) {
      const size = one(FILMS);
      const [W, H] = size;
      const { p, ids } = film(size, [
        [anyClip(), one(PICTURES)],
        [anyClip(), one(PICTURES)],
      ]);
      const beside = applyEdits(p, arrange(p, ids, 'beside').edits);
      near(drawnIn(beside, ids[0], 10), [0, 0, W / 2, H], `${i} left`);
      near(drawnIn(beside, ids[1], 10), [W / 2, 0, W, H], `${i} right`);
      const above = applyEdits(p, arrange(p, ids, 'above').edits);
      near(drawnIn(above, ids[0], 10), [0, 0, W, H / 2], `${i} top`);
      near(drawnIn(above, ids[1], 10), [0, H / 2, W, H], `${i} below`);
      const four = applyEdits(p, arrange(p, ids, 'four', { first: 2 }).edits);
      near(drawnIn(four, ids[0], 10), [0, H / 2, W / 2, H], `${i} third`);
      near(drawnIn(four, ids[1], 10), [W / 2, H / 2, W, H], `${i} fourth`);
    }
  });

  it('comes to the same whether another arrangement was tried before or not', () => {
    for (const pull of [1, 1.3])
      for (const rotation of [0, 90, 270])
        for (const size of PICTURES) {
          const made = film(
            [1920, 1080],
            [
              [{ rotation, scaleY: pull, flipH: true }, size],
              [{ rotation, scaleY: pull }, size],
            ],
          );
          const straight = applyEdits(made.p, arrange(made.p, made.ids, 'four').edits);
          let p = made.p;
          for (const how of ['beside', 'above', 'corner', 'whole', 'beside', 'four'] as const)
            p = applyEdits(p, arrange(p, made.ids, how).edits);
          for (const id of made.ids) {
            const [a, b] = [straight.clips[id], p.clips[id]];
            for (const key of [...MOVE_PATHS, 'cropL', 'cropT', 'cropR', 'cropB'] as const)
              expect(b[key], `${rotation} ${size} ${key}`).toBeCloseTo(a[key], 9);
            expect(b.flipH).toBe(a.flipH);
          }
        }
  });

  it('keeps what somebody cut away out of the picture', () => {
    for (const cropT of [0, 0.1]) {
      const { p, ids } = film([1920, 1080], [[{ cropL: 0.3, cropT }, [4000, 3000]]]);
      for (const how of ['beside', 'above', 'four', 'corner', 'whole'] as const) {
        const c = applyEdits(p, arrange(p, ids, how).edits).clips[ids[0]];
        expect(c.cropL, how).toBeGreaterThanOrEqual(0.3 - 1e-9);
        expect(c.cropT, how).toBeGreaterThanOrEqual(cropT - 1e-9);
      }
    }
  });

  it('puts a small picture into a corner, whole and as far from both edges', () => {
    for (const film_ of FILMS)
      for (const size of PICTURES)
        for (const corner of ['bottom-right', 'top-left'] as const) {
          const { p, ids } = film(film_, [[{ fit: 'blur' }, size]]);
          const q = applyEdits(p, arrange(p, ids, 'corner', { corner }).edits);
          const [W, H] = film_;
          const [l, t, r, b] = drawnIn(q, ids[0], 0);
          const away = 0.035 * Math.min(W, H);
          near(corner === 'top-left' ? [l, t] : [W - r, H - b], [away, away], corner);
          expect((r - l) / (b - t)).toBeCloseTo(size[0] / size[1], 6);
          expect(r - l).toBeLessThanOrEqual(W / 2 + 0.01);
          expect(b - t).toBeLessThanOrEqual(H / 2 + 0.01);
          expect(((r - l) * (b - t)) / (W * H)).toBeLessThanOrEqual(0.1 + 1e-9);
          expect(q.clips[ids[0]].fit).toBe('contain');
        }
  });
});
