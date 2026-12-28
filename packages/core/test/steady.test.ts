import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  DEFAULT_STEADY,
  STEADY_SPARE,
  applyEdits,
  canSteady,
  freezeFrame,
  hiddenAt,
  hideArea,
  intoPicture,
  intoSteady,
  layoutOfProject,
  missingSteady,
  outOfPicture,
  outOfSteady,
  packSteady,
  parseProjectFile,
  ProjectStore,
  serializeProject,
  setSpeed,
  sourceTimeAt,
  splitClips,
  steadyAt,
  steadyClip,
  steadyLookup,
  steadyMark,
  unpackSteady,
  zoomFor,
  zoomOver,
} from '../src';
import type { Clip, Edit, ID, Project, SteadyFrame, SteadyPath } from '../src';
import { addClip, fixture } from './helpers';

const FPS = 30;
const ASPECT = 1920 / 1080;
/** What the engine finds out: a frame of the file every thirtieth of a second. */
const frame = (n: number): SteadyFrame => ({
  t: n / FPS,
  x: 0.02 * Math.sin(n),
  y: 0.015 * Math.cos(n * 1.3),
  turn: 0.01 * Math.sin(n * 0.7),
  size: 1 + 0.004 * Math.cos(n),
  leanX: 0.003 * Math.sin(n * 2),
  leanY: -0.002 * Math.sin(n * 3),
});
const found = (from: number, to: number): SteadyPath => {
  const frames: SteadyFrame[] = [];
  for (let n = Math.floor(from * FPS + 0.06); n / FPS <= to; n++) frames.push(frame(n));
  return { from, to, rows: 0.021, frames };
};
/** A video clip that shows the seconds 5 to 9 of its file, and is steady. */
function stage(init: Partial<Clip> = {}): { p: Project; v: ID } {
  const f = fixture();
  const a = addClip(f.p, f.v1.id, 0, 120, { sourceIn: 5, ...init });
  const [stretch] = missingSteady(a.p, a.p.clips[a.clip.id]);
  return { p: applyEdits(a.p, steadyClip(a.p, a.clip.id, [found(stretch.from, stretch.to)])), v: a.clip.id };
}
const close = (a: object, b: object, digits = 3): void => {
  for (const [key, v] of Object.entries(b))
    expect((a as Record<string, number>)[key], key).toBeCloseTo(v, digits);
};
const plain = ({ t: _, ...rest }: SteadyFrame): Omit<SteadyFrame, 't'> => rest;

describe('the path of a steady picture', () => {
  it('is a short text, and comes back as it went in', () => {
    const path = found(3, 23);
    const text = packSteady(path);
    expect(text).toMatch(/^[A-Za-z0-9+/]+$/);
    // These shake far more, and lean every which way, than any camera does.
    expect(text.length / path.frames.length).toBeLessThan(16);
    const back = unpackSteady(text)!;
    expect([back.from, back.to, back.rows, back.frames.length]).toEqual([3, 23, 0.021, path.frames.length]);
    back.frames.forEach((f, i) => {
      expect(f.t).toBeCloseTo(path.frames[i].t, 5);
      close(f, plain(path.frames[i]));
      expect(Math.abs(f.x - path.frames[i].x) * 1920).toBeLessThan(0.13);
    });
    expect(packSteady(back)).toBe(text);
  });

  it('is none when it is not written as it should be, whoever wrote it', () => {
    const text = packSteady(found(3, 5));
    const bad = [
      '',
      '?',
      'AAAA',
      'AgAA',
      text.slice(0, -4),
      `${text}AAAA`,
      text.slice(4),
      '////////////////',
    ];
    for (const wrong of bad) expect(unpackSteady(wrong), wrong.slice(0, 20)).toBeNull();
    const { p, v } = stage();
    const clip = p.clips[v];
    for (const path of bad) {
      expect(steadyAt(p, { ...clip, steady: { ...clip.steady!, path } }, 5)).toBeNull();
      expect(missingSteady(p, { ...clip, steady: { ...clip.steady!, path } })).toHaveLength(1);
    }
  });

  it('belongs to the frames of the file, as the engine picks them', () => {
    const { p, v } = stage();
    const at = (t: number) => steadyAt(p, p.clips[v], t)!;
    for (const n of [150, 177, 268]) {
      close(at(n / FPS), plain(frame(n)));
      // All along the frame, and also where its time was rounded upwards a trace.
      close(at((n + 0.9) / FPS), plain(frame(n)));
      close(at(n / FPS - 0.001), plain(frame(n)));
      close(at(n / FPS - 0.003), plain(frame(n - 1)));
    }
    // Beyond what is known it stays as it was, and does not jump back.
    close(at(100), plain(frame(330)));
    close(at(0), plain(frame(90)));
  });

  it('takes out as much as it is told to, and nothing when it is off or of another file', () => {
    const { p, v } = stage();
    const clip = p.clips[v];
    const { zoom } = clip.steady!;
    const part = steadyAt(p, { ...clip, steady: { ...clip.steady!, strength: 0.25 } }, 5.5)!;
    const whole = frame(165);
    close(part, { x: whole.x / 4, y: whole.y / 4, turn: whole.turn / 4, size: whole.size ** 0.25 }, 4);
    expect(part.zoom).toBeCloseTo(1 + (zoom - 1) / 4);
    expect(steadyAt(p, { ...clip, steady: { ...clip.steady!, strength: 0 } }, 5.5)).toBeNull();
    expect(steadyAt(p, { ...clip, steady: { ...clip.steady!, enabled: false } }, 5.5)).toBeNull();
    expect(steadyAt(p, { ...clip, steady: null }, 5.5)).toBeNull();
    // The clip shows another file by now.
    const asset = { ...p.assets[clip.assetId!], id: 'other', size: 77 };
    const q = applyEdits(p, [
      { op: 'addAsset', asset },
      { op: 'updateClip', id: v, patch: { assetId: 'other' } },
    ]);
    expect(steadyAt(q, q.clips[v], 5.5)).toBeNull();
    expect(missingSteady(q, q.clips[v])).toHaveLength(1);
    // Of a copy of the same file it is as good.
    const copy = applyEdits(p, [
      { op: 'addAsset', asset: { ...p.assets[clip.assetId!], id: 'copy' } },
      { op: 'updateClip', id: v, patch: { assetId: 'copy' } },
    ]);
    expect(steadyAt(copy, copy.clips[v], 5.5)).toEqual(steadyAt(p, clip, 5.5));
  });

  it('is enlarged by no less than hides every edge, at every strength, and by not much more', () => {
    const { p, v } = stage();
    const clip = p.clips[v];
    for (const strength of [0.1, 0.3, 0.5, 0.8, 1]) {
      let nearest = 1;
      for (let n = 90; n <= 330; n++) {
        const move = steadyAt(p, { ...clip, steady: { ...clip.steady!, strength } }, n / FPS)!;
        for (const corner of [
          [0, 0],
          [1, 0],
          [0, 1],
          [1, 1],
        ] as [number, number][])
          for (const x of intoSteady(move, ASPECT, corner)) {
            expect(x).toBeGreaterThanOrEqual(0);
            expect(x).toBeLessThanOrEqual(1);
            nearest = Math.min(nearest, x, 1 - x);
          }
      }
      expect(nearest).toBeLessThan(0.008);
    }
    expect(zoomFor({ x: 0.05, y: 0, turn: 0, size: 1, leanX: 0, leanY: 0 }, ASPECT)).toBeCloseTo(1 / 0.9);
    expect(zoomFor({ x: 0, y: 0, turn: 0, size: 1.2, leanX: 0, leanY: 0 }, ASPECT)).toBe(1);
    expect(zoomFor({ x: 0.6, y: 0, turn: 0, size: 1, leanX: 0, leanY: 0 }, ASPECT)).toBe(Infinity);
    expect(zoomOver([], ASPECT)).toBeLessThan(1.004);
  });

  it('says to a shader the same as to everybody else, and there and back is where one was', () => {
    const { p, v } = stage();
    const move = steadyAt(p, p.clips[v], 6)!;
    const m = steadyLookup(move, ASPECT);
    for (const at of [
      [0.2, 0.7],
      [0.9, 0.1],
    ] as [number, number][]) {
      const [x, y] = intoSteady(move, ASPECT, at);
      expect(m[0] * at[0] + m[3] * at[1] + m[6]).toBeCloseTo(x, 9);
      expect(m[1] * at[0] + m[4] * at[1] + m[7]).toBeCloseTo(y, 9);
      const back = outOfSteady(move, ASPECT, [x, y]);
      expect(Math.hypot(back[0] - at[0], back[1] - at[1])).toBeLessThan(1e-9);
    }
    // A shift to the right shows what lies further left. A turn is a turn of the picture and not of its shares.
    const still = { x: 0, y: 0, turn: 0, size: 1, leanX: 0, leanY: 0, zoom: 1 };
    expect(outOfSteady({ ...still, x: 0.1 }, ASPECT, [0.5, 0.5])[0]).toBeCloseTo(0.6);
    expect(outOfSteady({ ...still, y: 0.1 }, ASPECT, [0.5, 0.5])[1]).toBeCloseTo(0.5 + 0.1 * ASPECT);
    const [u, w] = outOfSteady({ ...still, turn: Math.PI / 2 }, ASPECT, [0.6, 0.5]);
    expect([u, w]).toEqual([expect.closeTo(0.5), expect.closeTo(0.5 + 0.1 * ASPECT)]);
  });
});

describe('a clip that is steady', () => {
  it('asks for what it shows and a little more, and for nothing once it has that', () => {
    const f = fixture();
    const { p, clip } = addClip(f.p, f.v1.id, 0, 120, { sourceIn: 1 });
    expect(missingSteady(p, clip)).toEqual([{ from: 0, to: 5 + STEADY_SPARE }]);
    const near = { ...clip, sourceIn: p.assets[clip.assetId!].duration - 4 };
    expect(missingSteady(p, near)[0].to).toBe(p.assets[clip.assetId!].duration);
    const s = stage();
    expect(missingSteady(s.p, s.p.clips[s.v])).toEqual([]);
    expect(canSteady(s.p.clips[s.v])).toBe(true);
    for (const other of [
      { freeze: true },
      { type: 'image' },
      { seqId: 'x', assetId: null },
    ] as Partial<Clip>[]) {
      expect(canSteady({ ...clip, ...other })).toBe(false);
      expect(missingSteady(p, { ...clip, ...other })).toEqual([]);
    }
  });

  it('is the same picture on both sides of a cut, and each side keeps what is its own', () => {
    const { p, v } = stage({ duration: 600, sourceIn: 10 });
    const { edits, created } = splitClips(p, [v], 300);
    const q = applyEdits(p, edits);
    const [a, b] = [q.clips[v], q.clips[created[0]]];
    for (const n of [0, 150, 299]) {
      const at = sourceTimeAt(p.clips[v], n, p);
      expect(steadyAt(q, a, at)).toEqual(steadyAt(p, p.clips[v], at));
    }
    for (const n of [300, 420, 599]) {
      const at = sourceTimeAt(p.clips[v], n, p);
      expect(sourceTimeAt(b, n - 300, q)).toBeCloseTo(at);
      expect(steadyAt(q, b, at)).toEqual(steadyAt(p, p.clips[v], at));
    }
    expect(a.steady!.zoom).toBe(b.steady!.zoom);
    const [one, two] = [unpackSteady(a.steady!.path)!, unpackSteady(b.steady!.path)!];
    expect([one.from, one.to, two.from, two.to]).toEqual([8, 22, expect.closeTo(18), 32]);
    expect(missingSteady(q, a)).toEqual([]);
    // The end of one can be pulled out by a bit without anything being looked at again.
    expect(missingSteady(q, { ...a, duration: 300 + 59 })).toEqual([]);
    expect(missingSteady(q, { ...a, duration: 400 })).toEqual([
      { from: 22, to: expect.closeTo(10 + 400 / 30 + STEADY_SPARE), rows: 0.021 },
    ]);
  });

  it('is joined on where it was pulled out, and what was there stays as it is', () => {
    const { p, v } = stage();
    const longer = applyEdits(p, [{ op: 'updateClip', id: v, patch: { sourceIn: 1, duration: 480 } }]);
    const missing = missingSteady(longer, longer.clips[v]);
    expect(missing).toEqual([
      { from: 0, to: 3, rows: 0.021 },
      { from: 11, to: 19, rows: 0.021 },
    ]);
    // What is found out now is a trace beside what was found out then.
    const now = missing.map(({ from, to }) => {
      const more = found(from, to);
      return { ...more, frames: more.frames.map((f) => ({ ...f, x: f.x + 0.0002 })) };
    });
    const q = applyEdits(longer, steadyClip(longer, v, now));
    expect(missingSteady(q, q.clips[v])).toEqual([]);
    const { frames } = unpackSteady(q.clips[v].steady!.path)!;
    expect(frames.map((f) => Math.round(f.t * FPS))).toEqual(Array.from({ length: 571 }, (_, n) => n));
    for (const n of [95, 200, 329]) expect(frames[n].x).toBeCloseTo(frame(n).x, 4);
    expect(frames[20].x).toBeCloseTo(frame(20).x + 0.0002, 4);
  });

  it('keeps its strength when it is worked out again, and gets one zoom with what follows it', () => {
    const s = stage();
    const next = addClip(s.p, s.p.clips[s.v].trackId, 120, 60, { sourceIn: 20 });
    const far = addClip(next.p, s.p.clips[s.v].trackId, 400, 60, { sourceIn: 20 });
    const p = applyEdits(far.p, [
      { op: 'updateClip', id: s.v, patch: { steady: { ...s.p.clips[s.v].steady!, strength: 0.5 } } },
    ]);
    const wild = found(18, 24);
    for (const f of wild.frames) f.x *= 3;
    const q = applyEdits(p, [
      ...steadyClip(p, next.clip.id, [wild]),
      ...steadyClip(p, far.clip.id, [found(18, 24)]),
    ]);
    const { zoom } = q.clips[next.clip.id].steady!;
    expect(zoom).toBeGreaterThan(s.p.clips[s.v].steady!.zoom + 0.05);
    expect(q.clips[s.v].steady).toEqual({ ...p.clips[s.v].steady!, zoom });
    expect(q.clips[far.clip.id].steady!.zoom).toBeLessThan(zoom);
    const again = applyEdits(q, steadyClip(q, s.v, [found(3, 11)]));
    expect(again.clips[s.v].steady).toEqual(q.clips[s.v].steady);
    expect(steadyClip(q, s.v, [])).toHaveLength(0);
    expect(steadyClip(q, 'nobody', [found(3, 11)])).toEqual([]);
  });

  it('stays steady backwards, faster and held', () => {
    const { p, v } = stage({ reverse: true });
    const back = p.clips[v];
    close(steadyAt(p, back, sourceTimeAt(back, 0, p))!, plain(frame(150 + 119)));
    const fast = applyEdits(p, setSpeed(p, [v], 2));
    expect(missingSteady(fast, fast.clips[v])).toEqual([]);
    const { edits, created } = freezeFrame(p, v, 40, 30);
    const held = applyEdits(p, edits);
    const still = held.clips[created[0]];
    expect(steadyAt(held, still, sourceTimeAt(still, 0, held))).toEqual(
      steadyAt(p, back, sourceTimeAt(back, 40, p)),
    );
    expect(still.steady!.path.length).toBeLessThanOrEqual(back.steady!.path.length);
  });

  it('takes along what lies in its picture: a hidden area is seen where the picture of it is', () => {
    const { p, v } = stage({ flipH: true, rotation: 10, scaleX: 0.7, scaleY: 0.7 });
    const bare = applyEdits(p, [{ op: 'updateClip', id: v, patch: { steady: null } }]);
    for (const n of [3, 60, 100]) {
      const at: [number, number] = [0.3, 0.6];
      const seen = outOfPicture(p, p.clips[v], n, at);
      const back = intoPicture(p, p.clips[v], n, seen);
      expect(Math.hypot(back[0] - at[0], back[1] - at[1])).toBeLessThan(1e-9);
      const move = steadyAt(p, p.clips[v], sourceTimeAt(p.clips[v], n, p))!;
      const moved = outOfPicture(bare, bare.clips[v], n, outOfSteady(move, ASPECT, at));
      expect(seen[0]).toBeCloseTo(moved[0], 9);
      expect(seen[1]).toBeCloseTo(moved[1], 9);
    }
    const made = hideArea(p, v, 60, { area: { x: 0.45, y: 0.55, w: 0.1, h: 0.1 } });
    const q = applyEdits(p, made.edits);
    const area = hiddenAt(q, q.clips[v], made.effectId!, 60)!;
    expect([area.x, area.y]).toEqual([expect.closeTo(0.45, 4), expect.closeTo(0.55, 4)]);
  });

  it('is kept in the document and in a file, and a clip without it is written as it always was', () => {
    const { p, v } = stage();
    const s = new ProjectStore(new Y.Doc());
    s.replaceAll(p);
    expect(s.get().clips[v].steady).toEqual(p.clips[v].steady);
    expect(layoutOfProject(s.get())).toBe(5);
    expect(parseProjectFile(serializeProject(p))!.clips[v].steady).toEqual(p.clips[v].steady);
    const strength: Edit = {
      op: 'updateClip',
      id: v,
      patch: { steady: { ...p.clips[v].steady!, strength: 0.4 } },
    };
    s.commit([strength]);
    const map = s.doc.getMap('clips').get(v) as Y.Map<unknown>;
    // The slider does not write the whole path again.
    expect(map.get('steady.strength')).toBe(0.4);
    expect(map.get('steady')).toEqual(p.clips[v].steady);
    s.commit([{ op: 'updateClip', id: v, patch: { steady: null } }]);
    expect(s.get().clips[v].steady).toBeNull();
    expect(serializeProject(s.get())).not.toContain('steady');
    expect(DEFAULT_STEADY.path).toBe('');
    expect(steadyMark({ ...p.assets[p.clips[v].assetId!], name: 'renamed' })).toBe(p.clips[v].steady!.of);
  });
});
