import { describe, expect, it } from 'vitest';
import {
  applyEdits,
  changeFrameRate,
  clipEnd,
  framesToSeconds,
  heldTo,
  innerFrameAt,
  keepsTo,
  secondsToFrame,
  secondsToFrames,
  sequenceSpan,
  setRamp,
  setSpeed,
  slipClips,
  sourceInAtFps,
  sourceSpan,
  sourceTimeAt,
  splitClips,
  trimClips,
} from '../src';
import type { Clip, Edit, ID, Project, ProjectStore, RampPoint } from '../src';
import { MEDIA, clip, make, put, random, stage } from './compound-helpers';
import { agree, fork, open, sync } from './store-sequences-helpers';

/**
 * Cutting or trimming a compound clip, at any speed, on any ramp and in either direction, changes no
 * frame it goes on showing and leaves no empty frame, exactly as for a plain video clip.
 */

const TAKEN = { changed: true, dropped: 0 };

const SPEEDS = [0.1, 0.25, 0.3, 0.5, 0.8, 1, 1.25, 1.5, 2, 3, 8];
const RATES: readonly (readonly [number, number])[] = [
  [24000, 1001],
  [24, 1],
  [25, 1],
  [30000, 1001],
  [30, 1],
  [50, 1],
  [60000, 1001],
  [60, 1],
];

/** A picture of `length` frames from frame `start` on, made into a compound clip without sound. */
function picture(length: number, start = 0, rate: readonly [number, number] = [30, 1]) {
  const p = put(stage({}, { fpsNum: rate[0], fpsDen: rate[1] }), clip('shot', 'video', 'v1', start, length));
  const m = make(p, ['shot']);
  return { p: m.q, id: (m.pic as Clip).id };
}

/**
 * What a clip shows on each of its frames. For a compound clip that is the frame of its sequence,
 * or null where its sequence has nothing; for a plain one the second of its file.
 */
function shown(p: Project, c: Clip): (number | null)[] {
  const span = c.seqId === null ? null : sequenceSpan(p, c.seqId);
  return Array.from({ length: c.duration }, (_, f) => {
    if (!span) return sourceTimeAt(c, f, p);
    const n = innerFrameAt(c, f, p);
    return n >= span.start && n < span.end ? n : null;
  });
}

/** The clips on the track of `c`, one after another. */
const onTrackOf = (p: Project, c: Clip): Clip[] =>
  Object.values(p.clips)
    .filter((x) => x.trackId === c.trackId)
    .sort((a, b) => a.start - b.start);

/** `p` with the clip cut `at` frames after its start, and the pieces. */
function cutAt(p: Project, id: ID, at: number): { q: Project; pieces: Clip[] } {
  const c = p.clips[id];
  const r = splitClips(p, [id], c.start + at);
  const q = applyEdits(p, r.edits);
  return { q, pieces: [q.clips[id], ...r.created.map((made) => q.clips[made])] };
}

const RAMP: RampPoint[] = [
  { m: 0, v: 0.25 },
  { m: 3, v: 2 },
  { m: 6, v: 0.7 },
];

/** Every way a clip can play that is not frame for frame, as a change to one that does. */
const WAYS: [string, (p: Project, id: ID) => Project][] = [
  ...[0.1, 0.25, 0.5, 0.8, 1.25, 1.5, 2, 8].flatMap((speed): [string, (p: Project, id: ID) => Project][] => [
    [`at ${speed} times the speed`, (p, id) => applyEdits(p, setSpeed(p, [id], speed))],
    [`at ${speed} times the speed, backwards`, (p, id) => applyEdits(p, setSpeed(p, [id], speed, true))],
  ]),
  ['backwards', (p, id) => applyEdits(p, setSpeed(p, [id], 1, true))],
  ['on a ramp', (p, id) => applyEdits(p, setRamp(p, [id], { ramps: { [id]: RAMP } }))],
  [
    'on a ramp, backwards',
    (p, id) => {
      const back = applyEdits(p, setSpeed(p, [id], 1, true));
      return applyEdits(back, setRamp(back, [id], { ramps: { [id]: RAMP } }));
    },
  ],
];

describe('cutting a compound clip', () => {
  for (const [name, way] of WAYS) {
    it(`shows the frames it showed, ${name}, wherever it is cut`, () => {
      const { p: at1, id } = picture(200, 33);
      const p = way(at1, id);
      const whole = shown(p, p.clips[id]);
      expect(whole).not.toContain(null);
      expect(whole.length).not.toBe(0);
      for (let at = 1; at < whole.length; at++) {
        const { q, pieces } = cutAt(p, id, at);
        expect(pieces).toHaveLength(2);
        expect(
          pieces.flatMap((c) => shown(q, c)),
          `cut at ${at}`,
        ).toEqual(whole);
      }
    });

    it(`shows the frames it showed, ${name}, however it is trimmed`, () => {
      const { p: at1, id } = picture(200, 33);
      const p = way(at1, id);
      const c = p.clips[id];
      const whole = shown(p, c);
      for (let by = 1; by < Math.min(60, c.duration); by++) {
        const head = applyEdits(p, trimClips(p, [id], 'start', by));
        expect(head.clips[id].start).toBe(c.start + by);
        expect(shown(head, head.clips[id]), `head in by ${by}`).toEqual(whole.slice(by));
        const tail = applyEdits(p, trimClips(p, [id], 'end', -by));
        expect(clipEnd(tail.clips[id])).toBe(clipEnd(c) - by);
        expect(shown(tail, tail.clips[id]), `tail in by ${by}`).toEqual(whole.slice(0, -by));
        // And out again, as far as its contents go.
        const back = applyEdits(head, trimClips(head, [id], 'start', -by));
        const out = back.clips[id];
        expect(out.start - c.start, `head in and out by ${by}`).toBeLessThanOrEqual(1);
        expect(shown(back, out), `head in and out by ${by}`).toEqual(whole.slice(out.start - c.start));
      }
    });
  }

  it('lets the pieces of a cut be slipped together and still carry on from one another', () => {
    const { p: at1, id } = picture(300);
    const at = applyEdits(at1, setSpeed(at1, [id], 0.4));
    // Narrowed, so that there is room on both sides, and cut between two frames of the sequence.
    const trimmed = applyEdits(at, trimClips(at, [id], 'start', 201));
    const p = applyEdits(trimmed, trimClips(trimmed, [id], 'end', -201));
    const whole = shown(p, p.clips[id]) as number[];
    const { q, pieces } = cutAt(p, id, 101);
    for (const by of [5, 40, -5, -63]) {
      const slipped = applyEdits(
        q,
        slipClips(
          q,
          pieces.map((c) => c.id),
          by,
        ),
      );
      const now = pieces.flatMap((c) => shown(slipped, slipped.clips[c.id])) as number[];
      // By whole frames of the sequence.
      const moved = now[0] - whole[0];
      expect(Math.sign(moved)).toBe(Math.sign(by));
      expect(now, `slipped by ${by}`).toEqual(whole.map((n) => n + moved));
    }
  });
});

describe('a compound clip after a change of frame rate', () => {
  it('has no empty frame at either end, at any speed and in either direction', () => {
    for (const from of RATES) {
      for (const to of RATES) {
        for (const speed of [0.1, 0.5, 1, 1.5, 2, 8]) {
          for (const reverse of [false, true]) {
            for (const [start, length] of [
              [0, 33],
              [1, 5],
              [7, 61],
            ]) {
              const { p: made, id } = picture(length, start, from);
              const at = applyEdits(made, setSpeed(made, [id], speed, reverse));
              if (shown(at, at.clips[id]).includes(null)) continue;
              const p = applyEdits(at, changeFrameRate(at, to[0], to[1]));
              const back = applyEdits(p, changeFrameRate(p, from[0], from[1]));
              const what = `${from.join('/')} to ${to.join('/')}, x${speed}${reverse ? ' backwards' : ''}, ${start}+${length}`;
              expect(shown(p, p.clips[id]), what).not.toContain(null);
              expect(shown(back, back.clips[id]), `${what} and back`).not.toContain(null);
            }
          }
        }
      }
    }
  });

  it('has no empty frame at either end on a ramp, after one change or two', () => {
    // Where a ramp is slow, a part of a frame inside is several frames of the clip.
    const ramps: RampPoint[][] = [
      [
        { m: 0, v: 0.5 },
        { m: 0.15, v: 8 },
        { m: 0.42, v: 0.5 },
      ],
      [
        { m: 0, v: 4 },
        { m: 0.2, v: 1 },
      ],
      [
        { m: 0, v: 2 },
        { m: 0.3, v: 0.1 },
      ],
    ];
    let shorter = 0;
    /** `p` at another rate. The clip is there from end to end, and on the ramp it was on. */
    const changed = (p: Project, id: ID, to: readonly [number, number], what: string): Project => {
      const c = p.clips[id];
      const k = to[0] / to[1] / (p.settings.fpsNum / p.settings.fpsDen);
      const q = applyEdits(p, changeFrameRate(p, to[0], to[1]));
      const now = q.clips[id];
      expect(shown(q, now), what).not.toContain(null);
      expect(now.start, what).toBe(Math.round(c.start * k));
      expect(now.ramp, what).toEqual(c.ramp);
      const begun = Math.round(secondsToFrame(c.sourceIn, p.settings) * k);
      expect(secondsToFrames(now.sourceIn, q.settings), what).toBeCloseTo(begun, 4);
      const wide = Math.max(1, Math.round(clipEnd(c) * k) - Math.round(c.start * k));
      expect(now.duration, what).toBeLessThanOrEqual(wide);
      if (now.duration < wide) shorter++;
      return q;
    };
    for (const from of RATES) {
      for (const [n, ramp] of ramps.entries()) {
        for (const reverse of [false, true]) {
          for (const length of [3, 9, 27]) {
            const { p: made, id } = picture(length, 7, from);
            // Elsewhere than what it shows was, so that the two are rounded differently.
            const away: Edit = { op: 'updateClip', id, patch: { start: 9, reverse } };
            const at1 = applyEdits(made, [away]);
            const at = applyEdits(at1, setRamp(at1, [id], { ramps: { [id]: ramp } }));
            const what = `${from.join('/')}, ramp ${n}${reverse ? ' backwards' : ''}, ${length} frames`;
            expect(shown(at, at.clips[id]), what).not.toContain(null);
            for (const mid of RATES) {
              const p = changed(at, id, mid, `${what}, to ${mid.join('/')}`);
              for (const to of RATES) changed(p, id, to, `${what}, to ${mid.join('/')} and ${to.join('/')}`);
            }
          }
        }
      }
    }
    expect(shorter).toBeGreaterThan(20);
  });

  it('shows its last frame where backwards it would begin one past the end', () => {
    // 33 frames at half speed are 66, which are 53 at 24 frames a second; the 33 frames inside are
    // 26, and 53 frames at half speed begin with the frame after the last.
    const { p: made, id } = picture(33);
    const at = applyEdits(made, setSpeed(made, [id], 0.5, true));
    const p = applyEdits(at, changeFrameRate(at, 24, 1));
    const c = p.clips[id];
    expect(sequenceSpan(p, c.seqId as ID)).toEqual({ start: 0, end: 26 });
    expect(c.duration).toBe(53);
    expect(shown(p, c).slice(0, 4)).toEqual([25, 25, 25, 24]);
    expect(innerFrameAt(c, 52, p)).toBe(0);
  });

  it('takes a place between two frames of its sequence to between the two they come to', () => {
    const { p, id } = picture(100);
    const slow = { ...p.clips[id], speed: 0.3 };
    for (const [a, b] of RATES) {
      for (const [c, d] of RATES) {
        const from = { fpsNum: a, fpsDen: b };
        const to = { fpsNum: c, fpsDen: d };
        const k = c / d / (a / b);
        const at = (frame: number, clip: Clip): number =>
          secondsToFrames(sourceInAtFps({ ...clip, sourceIn: framesToSeconds(frame, from) }, from, to), to);
        const what = `${a}/${b} to ${c}/${d}`;
        for (let frame = 0; frame < 60; frame++) {
          // A frame goes where the clips inside are rounded to, at any speed.
          expect(at(frame, slow), what).toBeCloseTo(Math.round(frame * k), 5);
          const normal = { ...p.clips[id], sourceIn: framesToSeconds(frame, from) };
          expect(secondsToFrame(sourceInAtFps(normal, from, to), to), what).toBe(Math.round(frame * k));
          let last = at(frame, slow);
          for (const part of [0.1, 0.25, 0.5, 0.9, 0.99, 1]) {
            const now = at(frame + part, slow);
            const between = last + 1e-5 >= Math.round(frame * k) && now <= Math.round((frame + 1) * k) + 1e-5;
            expect(between && now + 1e-5 >= last, `${what}, ${frame + part}`).toBe(true);
            // As far along between the two as it was.
            const width = Math.round((frame + 1) * k) - Math.round(frame * k);
            expect(now, what).toBeCloseTo(Math.round(frame * k) + part * width, 4);
            last = now;
          }
        }
      }
    }
  });

  it('is no longer than what it shows when it is made fast and then slow again', () => {
    let rounded = 0;
    for (const length of [1, 2, 5, 14, 33, 50, 77]) {
      for (const fast of [1.5, 3, 4, 8, 20]) {
        for (const slow of [0.1, 0.25, 0.8, 1, 1.25, 2]) {
          for (const reverse of [false, true]) {
            const { p: made, id } = picture(length, 7);
            const quick = applyEdits(made, setSpeed(made, [id], fast, reverse));
            const what = `${length} frames at ${fast}, then ${slow}${reverse ? ' backwards' : ''}`;
            const before = shown(quick, quick.clips[id]);
            expect(before, what).not.toContain(null);
            const p = applyEdits(quick, setSpeed(quick, [id], slow, reverse));
            const ramp = [
              { m: 0, v: slow },
              { m: 9, v: slow },
            ];
            const q = applyEdits(quick, setRamp(quick, [id], { ramps: { [id]: ramp } }));
            for (const [c, at] of [
              [p.clips[id], p],
              [q.clips[id], q],
            ] as const) {
              const now = shown(at, c);
              expect(now, what).not.toContain(null);
              // It has the whole of the stretch it played, or all there is of it.
              const wide = Math.max(1, Math.round((quick.clips[id].duration * fast) / slow));
              expect(c.duration, what).toBeLessThanOrEqual(wide);
              if (c.duration < wide) {
                rounded++;
                expect(now[reverse ? 0 : now.length - 1], what).toBe(7 + length - 1);
              }
            }
          }
        }
      }
    }
    expect(rounded).toBeGreaterThan(50);
  });

  it('has the length its speed gives it when it already ran past what it shows', () => {
    // What it shows has been cut short since, inside: the clip is not cut with it.
    const { p: made, id } = picture(40);
    const seq = made.clips[id].seqId as ID;
    const [inner] = Object.keys(made.sequences[seq].clips);
    const p = applyEdits(made, [{ op: 'updateClip', id: inner, patch: { duration: 20 } }]);
    expect(shown(p, p.clips[id]).filter((n) => n === null)).toHaveLength(20);
    const quick = applyEdits(p, setSpeed(p, [id], 2));
    expect(quick.clips[id].duration).toBe(20);
    const ramp = [
      { m: 0, v: 2 },
      { m: 2, v: 2 },
    ];
    const ramped = applyEdits(p, setRamp(p, [id], { ramps: { [id]: ramp } }));
    expect(ramped.clips[id].duration).toBe(20);
  });

  it('is moved back as far as it runs past its contents, counted at its speed', () => {
    const { p, id } = picture(60);
    const contents = { start: 0, end: 60 };
    const c = { ...p.clips[id], speed: 2, sourceIn: 2 / 30, duration: 31 };
    // Its last frame would be the third past the end, and may be the first.
    expect(keepsTo(c, p.settings, contents)).toBe(false);
    expect(heldTo(c, p.settings, contents)).toEqual({ begins: 0, duration: 31 });
    // What is to stay as somebody set it stays, and the other gives way.
    const [length, begins] = [new Set(['duration']), new Set(['sourceIn'])];
    expect(heldTo({ ...c, duration: 90 }, p.settings, contents, length)).toEqual({ begins: 0, duration: 90 });
    expect(heldTo(c, p.settings, contents, begins)).toEqual({ begins: 2, duration: 30 });
  });

  it('is left as long as it is when it is held on a frame, and when it is sound that is not heard', () => {
    const { p, id } = picture(60);
    const long = { duration: 300 };
    const still = applyEdits(p, [{ op: 'updateClip', id, patch: { ...long, freeze: true } }]);
    const sound = clip('sound', 'audio', 'a1', 0, 30, { seqId: p.clips[id].seqId, assetId: null, speed: 2 });
    const q = put(still, sound);
    const r = applyEdits(q, changeFrameRate(q, 60, 1));
    expect(r.clips[id].duration).toBe(600);
    expect(r.clips.sound.duration).toBe(60);
    expect([keepsTo(q.clips[id], q.settings, { start: 0, end: 600 })]).toEqual([false]);
    expect([keepsTo(q.clips.sound, q.settings, { start: 0, end: 600 })]).toEqual([false]);
  });

  it('is slipped to an end by whole frames when it begins between two', () => {
    const { p, id } = picture(60);
    const from = (frame: number): Project =>
      applyEdits(p, [{ op: 'updateClip', id, patch: { speed: 0.5, sourceIn: frame / 30, duration: 10 } }]);
    // It shows five frames, so that it can begin on frame 55 at the latest.
    for (const [frame, by, to] of [
      [20.4, 100, 54.4],
      [20.6, 100, 54.6],
      [20.4, -100, 0.4],
      [20.6, -100, 0.6],
    ] as const) {
      const q = from(frame);
      const r = applyEdits(q, slipClips(q, [id], by));
      expect(secondsToFrames(r.clips[id].sourceIn, r.settings), `${frame} by ${by}`).toBeCloseTo(to, 6);
    }
  });

  it('backwards keeps its first frame when it is made slow and the clip after it is in the way', () => {
    const { p, id } = picture(60);
    // As a change of frame rate leaves it, a little beside the frame that it means.
    const patch = { reverse: true, sourceIn: 20.4 / 30, duration: 10 };
    const q = put(applyEdits(p, [{ op: 'updateClip', id, patch }]), clip('next', 'solid', 'v1', 10, 50));
    expect(shown(q, q.clips[id])[0]).toBe(29);
    const r = applyEdits(q, setSpeed(q, [id], 0.5));
    expect(r.clips[id].duration).toBe(10);
    expect(shown(r, r.clips[id])[0]).toBe(29);
    expect(secondsToFrames(r.clips[id].sourceIn, r.settings)).toBeCloseTo(25, 6);
  });

  it('stays between two frames of its sequence when it goes from one other speed to the next', () => {
    const { p, id } = picture(60);
    const between = applyEdits(p, [
      { op: 'updateClip', id, patch: { speed: 0.5, sourceIn: 20.5 / 30, duration: 10 } },
    ]);
    for (const speed of [0.25, 2, 3]) {
      const q = applyEdits(between, setSpeed(between, [id], speed));
      expect(secondsToFrames(q.clips[id].sourceIn, q.settings)).toBeCloseTo(20.5, 9);
    }
    const q = applyEdits(between, setSpeed(between, [id], 1));
    expect(secondsToFrames(q.clips[id].sourceIn, q.settings)).toBeCloseTo(20, 9);
  });

  it('begins on the frame it began on when its speed is changed', () => {
    // What begins on frame 2 at 30 begins on frame 2 at 24, and its second reads as a little less.
    const { p: made, id } = picture(60, 2);
    const p = applyEdits(made, changeFrameRate(made, 24, 1));
    const c = p.clips[id];
    expect(c.sourceIn).toBeLessThan(framesToSeconds(2, p.settings) - 0.01);
    expect(innerFrameAt(c, 0, p)).toBe(2);
    for (const speed of [0.25, 0.5, 2, 3]) {
      const q = applyEdits(p, setSpeed(p, [id], speed));
      expect(innerFrameAt(q.clips[id], 0, q), `at ${speed}`).toBe(2);
      const back = applyEdits(q, setSpeed(q, [id], 1));
      expect(shown(back, back.clips[id]).slice(0, 20)).toEqual(shown(p, c).slice(0, 20));
    }
    const ramp = [
      { m: 0, v: 0.5 },
      { m: 1, v: 2 },
    ];
    const q = applyEdits(p, setRamp(p, [id], { ramps: { [id]: ramp } }));
    expect(q.clips[id].ramp).not.toBeNull();
    expect(innerFrameAt(q.clips[id], 0, q)).toBe(2);
    const off = applyEdits(q, setRamp(q, [id], { ramps: { [id]: null } }));
    expect(innerFrameAt(off.clips[id], 0, off)).toBe(2);
  });

  it('goes on showing the last frame when it shows that past the end and its speed is changed', () => {
    // At eight times the speed the frame before the first one of the clip was inside: it holds the last.
    const { p, id } = picture(60);
    for (const reverse of [false, true]) {
      const patch = { sourceIn: 65 / 30, duration: 1, speed: 8, reverse };
      const q = applyEdits(p, [{ op: 'updateClip', id, patch }]);
      expect(shown(q, q.clips[id])).toEqual([59]);
      const speeds = [0.1, 0.5, 3, 20].map((speed) => applyEdits(q, setSpeed(q, [id], speed)));
      const ramp = [
        { m: 0, v: 1 },
        { m: 3, v: 2 },
      ];
      for (const r of [...speeds, applyEdits(q, setRamp(q, [id], { ramps: { [id]: ramp } }))]) {
        const now = shown(r, r.clips[id]);
        expect(now[reverse ? now.length - 1 : 0]).toBe(59);
        expect(now).not.toContain(null);
      }
      // Further past the end it showed nothing, and is left where it is.
      const past = applyEdits(q, [{ op: 'updateClip', id, patch: { sourceIn: 70 / 30 } }]);
      expect(shown(past, past.clips[id])).toEqual([null]);
      const r = applyEdits(past, setSpeed(past, [id], 3));
      expect(r.clips[id].sourceIn).toBe(70 / 30);
    }
  });

  it('shows the first frame there is when it begins a part of a frame before it, and nothing sooner', () => {
    const { p, id } = picture(60, 10);
    const first = (sourceIn: number, speed: number): number | null => {
      const patch = { sourceIn: sourceIn / 30, speed, duration: 5 };
      const q = applyEdits(p, [{ op: 'updateClip', id, patch }]);
      return shown(q, q.clips[id])[0];
    };
    expect([9.01, 9.5, 9.99, 10].map((at) => first(at, 0.5))).toEqual([10, 10, 10, 10]);
    expect([9, 8.99, 8.5, 5].map((at) => first(at, 0.5))).toEqual([null, null, null, null]);
    // Frame for frame it is on the frame nearest to where it begins, as its sound is.
    expect([9.4, 9.6].map((at) => first(at, 1))).toEqual([null, 10]);
  });

  it('is brought back to what it shows when it would begin past the end of it', () => {
    const { p, id } = picture(60);
    const contents = { start: 0, end: 60 };
    const at = (frame: number, patch: Partial<Clip>): Clip => ({
      ...p.clips[id],
      duration: 1,
      sourceIn: frame / 30,
      ...patch,
    });
    // On the frame past the end, or the first one that is, it shows the last; further out nothing.
    for (const [frame, speed, kept] of [
      [60, 1, true],
      [61, 1, false],
      [60.9, 0.5, true],
      [61, 0.5, false],
      [62.9, 3, true],
      [63, 3, false],
    ] as const) {
      const c = at(frame, { speed });
      const what = `frame ${frame} x${speed}`;
      expect(keepsTo(c, p.settings, contents), what).toBe(kept);
      expect(innerFrameAt(c, 0, applyEdits(p, [{ op: 'updateClip', id, patch: c }])) < 60, what).toBe(kept);
      const { begins, duration } = heldTo(c, p.settings, contents);
      expect(keepsTo(at(begins, { speed, duration }), p.settings, contents), what).toBe(true);
      expect(duration, what).toBe(1);
      if (kept) expect(begins, what).toBeCloseTo(frame, 6);
    }
  });

  it('goes from between two frames of its sequence to a whole one when it is put back to normal speed', () => {
    const { p: made, id } = picture(100);
    const slow = applyEdits(made, setSpeed(made, [id], 0.5));
    const { q, pieces } = cutAt(slow, id, 51);
    const second = pieces[1];
    // The cut lies half a frame into frame 25.
    expect(shown(q, second).slice(0, 3)).toEqual([25, 26, 26]);
    const p = applyEdits(q, setSpeed(q, [second.id], 1));
    expect(shown(p, p.clips[second.id]).slice(0, 3)).toEqual([25, 26, 27]);
    expect(p.clips[second.id].sourceIn).toBe(framesToSeconds(25, p.settings));
  });
});

describe('any compound clip, through any edits', () => {
  /** One walk of edits on one clip. Returns how often it was cut, and what went wrong. */
  function walk(seed: number, compound: boolean): { cuts: number; wrong: string[] } {
    const rnd = random(seed * 7919 + 17);
    for (let i = 0; i < 5; i++) rnd();
    const int = (from: number, to: number): number => from + Math.floor(rnd() * (to - from + 1));
    const pick = <T>(list: readonly T[]): T => list[Math.floor(rnd() * list.length)];
    const wrong: string[] = [];
    const rate = pick(RATES);
    let cuts = 0;
    let p: Project;
    let id: ID;
    if (compound) ({ p, id } = picture(int(2, 90), rnd() < 0.3 ? 0 : int(1, 300), rate));
    else {
      id = 'plain';
      p = put(
        stage({}, { fpsNum: rate[0], fpsDen: rate[1] }),
        clip(id, 'video', 'v1', int(0, 300), int(2, 90), { sourceIn: 20 }),
      );
    }
    /** Compare what is left of `before`, which `c` begins `by` frames into, with what it shows now. */
    const check = (
      before: readonly (number | null)[],
      after: readonly (number | null)[],
      by: number,
      what: string,
    ) => {
      after.forEach((now, i) => {
        const was = before[i + by];
        // A frame that had nothing to show may come to show the last one, when it is now the end.
        if (was === undefined || was === null) return;
        if (now !== null && Math.abs(now - was) < 1e-6) return;
        wrong.push(`seed ${seed}, ${what}: frame ${i + by} shows ${now}, showed ${was}`);
      });
    };
    for (let step = 0; step < 8; step++) {
      const c = p.clips[id];
      const before = shown(p, c);
      const kind = rnd();
      if (kind < 0.25) p = applyEdits(p, setSpeed(p, [id], pick(SPEEDS), pick([true, false, undefined])));
      else if (kind < 0.35) {
        const { in: from, out: to } = sourceSpan(c, p);
        const points = Array.from({ length: int(2, 4) }, (_, i) => ({
          m: from + ((to - from) * i) / 3,
          v: pick([0.1, 0.25, 0.5, 1, 2, 4, 8]),
        }));
        p = applyEdits(p, setRamp(p, [id], { ramps: { [id]: rnd() < 0.2 ? null : points } }));
      } else if (kind < 0.42) {
        p = applyEdits(p, [{ op: 'updateClip', id, patch: { freeze: !c.freeze } }]);
      } else if (kind < 0.57) p = applyEdits(p, changeFrameRate(p, ...pick(RATES)));
      else if (kind < 0.67) p = applyEdits(p, slipClips(p, [id], int(-20, 20)));
      else {
        const edge = pick(['start', 'end'] as const);
        const by = int(-30, 30);
        p = applyEdits(p, trimClips(p, [id], edge, by));
        const now = p.clips[id];
        check(before, shown(p, now), now.start - c.start, `trimmed at its ${edge} by ${by}`);
      }
      const whole = shown(p, p.clips[id]);
      const every = whole.length > 120 ? int(2, 11) : 1;
      for (let at = 1; at < whole.length; at += every) {
        const { q, pieces } = cutAt(p, id, at);
        cuts++;
        check(
          whole,
          pieces.flatMap((x) => shown(q, x)),
          0,
          `cut at ${at}`,
        );
      }
      // Go on with one of the pieces, so that pieces of pieces are cut as well.
      if (whole.length > 2 && rnd() < 0.5) {
        const { q, pieces } = cutAt(p, id, int(1, whole.length - 1));
        id = pick(pieces).id;
        const gone = onTrackOf(q, q.clips[id]).filter((x) => x.id !== id);
        p = applyEdits(
          q,
          gone.map((x) => ({ op: 'removeClip' as const, id: x.id })),
        );
      }
    }
    return { cuts, wrong };
  }

  for (const [what, compound] of [
    ['a compound clip', true],
    ['a plain video clip, which it is measured by', false],
  ] as const) {
    it(`cutting or trimming ${what} changes no frame it goes on showing`, () => {
      let cuts = 0;
      const wrong: string[] = [];
      for (let seed = 0; seed < 400; seed++) {
        const r = walk(seed, compound);
        cuts += r.cuts;
        wrong.push(...r.wrong);
      }
      expect(wrong).toEqual([]);
      expect(cuts).toBeGreaterThan(50_000);
    });
  }
});

describe('a cut compound clip while somebody else changes the frame rate', () => {
  /** Two people, and a compound clip at `speed` that both see. */
  function two(speed: number, reverse: boolean, start = 5, length = 47) {
    const a = open(10);
    a.commit([
      { op: 'settings', patch: { fpsNum: 30, fpsDen: 1 } },
      { op: 'addAsset', asset: MEDIA },
    ]);
    const { p, id } = picture(length, start);
    const seq = p.clips[id].seqId as ID;
    const inner = p.sequences[seq];
    a.commit([
      { op: 'addSequence', sequence: { id: seq, name: 'S', createdAt: 0 } },
      ...Object.values(inner.tracks).map((track) => ({ op: 'addTrack' as const, track })),
      ...Object.values(p.tracks).map((track) => ({ op: 'addTrack' as const, track })),
      ...Object.values(inner.clips).map((c) => ({ op: 'addClip' as const, clip: c })),
      { op: 'addClip', clip: p.clips[id] },
    ]);
    a.commit(setSpeed(a.get(), [id], speed, reverse));
    a.undoManager.clear();
    return { a, b: fork(a, 20), id };
  }

  for (const speed of [0.25, 0.5, 0.8, 1.5, 2]) {
    for (const reverse of [false, true]) {
      it(`keeps the pieces on the frames they were cut on, x${speed}${reverse ? ' backwards' : ''}`, () => {
        for (const at of [1, 7, 11, 16]) {
          const { a, b, id } = two(speed, reverse);
          const cut = (s: ProjectStore): ID[] => {
            const r = splitClips(s.get(), [id], s.get().clips[id].start + at);
            s.commit(r.edits);
            return [id, ...r.created];
          };
          const spot = `cut at ${at}`;
          a.commit(changeFrameRate(a.get(), 24, 1));
          sync(a, b);
          // Cut at the new rate by one, and the rate taken back by the other.
          const whole = shown(b.get(), b.get().clips[id]);
          const pieces = cut(b);
          expect(pieces).toHaveLength(2);
          const all = (s: ProjectStore): (number | null)[] =>
            pieces.flatMap((x) => shown(s.get(), s.get().clips[x]));
          expect(all(b), spot).toEqual(whole);
          sync(a, b);
          expect(a.undo()).toEqual(TAKEN);
          sync(a, b);
          agree(a, b);
          const now = all(a) as number[];
          expect(now, spot).not.toContain(null);
          // Where the second piece begins is where the frame the cut was made in is at this rate.
          const [first, second] = pieces.map((x) => a.get().clips[x]);
          expect(clipEnd(first), spot).toBe(second.start);
          const step = Math.max(1, Math.ceil(speed));
          for (let i = 1; i < now.length; i++)
            expect(Math.abs(now[i] - now[i - 1]), `${spot}, frame ${i}`).toBeLessThanOrEqual(step + 1);
          // Made again, both are as they were.
          expect(a.redo()).toEqual(TAKEN);
          sync(a, b);
          agree(a, b);
          expect(all(b), `${spot}, changed again`).toEqual(whole);
        }
      });
    }
  }

  it('begins a piece where the clips inside are rounded to when the rate is taken back', () => {
    for (const speed of [0.5, 2]) {
      const { a, b, id } = two(speed, false);
      a.commit(changeFrameRate(a.get(), 24, 1));
      a.undoManager.captureTimeout = 0;
      sync(a, b);
      // Pieces that each begin on a whole frame of the sequence.
      const pieces = new Map<ID, number>();
      const each = speed === 0.5 ? 6 : 1;
      let last = id;
      while (b.get().clips[last].duration > each) {
        const r = splitClips(b.get(), [last], b.get().clips[last].start + each);
        b.commit(r.edits);
        [last] = r.created;
        const c = b.get().clips[last];
        pieces.set(last, innerFrameAt(c, 0, b.get()));
        expect(secondsToFrames(c.sourceIn, b.get().settings)).toBeCloseTo(pieces.get(last) as number, 6);
      }
      expect(pieces.size).toBeGreaterThan(8);
      sync(a, b);
      expect(a.undo()).toEqual(TAKEN);
      sync(a, b);
      agree(a, b);
      for (const [piece, at24] of pieces) {
        const n = innerFrameAt(a.get().clips[piece], 0, a.get());
        expect(n, `x${speed}, frame ${at24}`).toBe(Math.round(at24 * 1.25));
      }
    }
  });

  it('begins on the first frame there is when its speed is changed at the same moment', () => {
    // The place the clip begins is written at the old rate, and at the new one that is a part of a
    // frame before the first clip inside, which is rounded to a whole one.
    let before = 0;
    for (const start of [2, 7, 48, 100]) {
      for (const [num, den] of [
        [24, 1],
        [25, 1],
        [30000, 1001],
      ]) {
        for (const reverse of [false, true]) {
          const { a, b, id } = two(1, reverse, start);
          a.commit(changeFrameRate(a.get(), num, den));
          b.commit(setSpeed(b.get(), [id], 0.5, reverse));
          sync(a, b);
          agree(a, b);
          const p = a.get();
          const c = p.clips[id];
          const span = sequenceSpan(p, c.seqId as ID)!;
          if (secondsToFrames(c.sourceIn, p.settings) < span.start - 1e-6) before++;
          const spot = `from ${start} at ${num}${reverse ? ', backwards' : ''}`;
          expect(shown(p, c)[reverse ? c.duration - 1 : 0], spot).toBe(span.start);
        }
      }
    }
    expect(before).toBeGreaterThan(5);
  });

  it('takes a clip on a ramp back to its length when the rate it was shortened at is taken back', () => {
    const ramp: RampPoint[] = [
      { m: 0, v: 4 },
      { m: 0.2, v: 1 },
    ];
    let shorter = 0;
    for (const length of [3, 6, 11, 12, 13, 26]) {
      const reverse = length % 2 === 0;
      for (const to of RATES) {
        const { a, b, id } = two(1, reverse, 7, length);
        a.commit([{ op: 'updateClip', id, patch: { start: 9 } }]);
        a.commit(setRamp(a.get(), [id], { ramps: { [id]: ramp } }));
        // From here on it can lie a part of a frame past the end of what it shows.
        a.commit(changeFrameRate(a.get(), 24, 1));
        a.undoManager.clear();
        sync(a, b);
        const was = a.get().clips[id];
        const whole = shown(a.get(), was);
        a.commit(changeFrameRate(a.get(), to[0], to[1]));
        const what = `${length} frames to ${to.join('/')}`;
        const there = shown(a.get(), a.get().clips[id]);
        expect(there, what).not.toContain(null);
        const k = to[0] / to[1] / 24;
        if (there.length < Math.round(clipEnd(was) * k) - Math.round(was.start * k)) shorter++;
        // Somebody else changes something of the clip that has nothing to do with its place.
        sync(a, b);
        b.commit([{ op: 'updateClip', id, patch: { opacity: 0.5 } }]);
        sync(a, b);
        if (to[0] === 24) continue;
        expect(a.undo(), what).toEqual(TAKEN);
        sync(a, b);
        agree(a, b);
        expect(shown(a.get(), a.get().clips[id]), what).toEqual(whole);
        expect(a.redo(), what).toEqual(TAKEN);
        sync(a, b);
        agree(a, b);
        expect(shown(b.get(), b.get().clips[id]), `${what}, changed again`).toEqual(there);
      }
    }
    expect(shorter).toBeGreaterThan(5);
  });

  it('takes a cut back across somebody else’s change of rate', () => {
    for (const speed of [0.5, 0.8, 1.5]) {
      for (const at of [1, 8, 13]) {
        const { a, b, id } = two(speed, false);
        const alone = fork(a, 30);
        const r = splitClips(a.get(), [id], a.get().clips[id].start + at);
        a.commit(r.edits);
        sync(a, b);
        b.commit(changeFrameRate(b.get(), 24, 1));
        alone.commit(changeFrameRate(alone.get(), 24, 1));
        sync(a, b);
        expect(a.undo()).toEqual(TAKEN);
        sync(a, b);
        agree(a, b);
        const c = a.get().clips[id];
        const plain = alone.get().clips[id];
        expect(shown(a.get(), c), `x${speed} cut at ${at}`).toEqual(shown(alone.get(), plain));
        expect(secondsToFrame(c.sourceIn, a.get().settings)).toBe(
          secondsToFrame(plain.sourceIn, alone.get().settings),
        );
      }
    }
  });
});
