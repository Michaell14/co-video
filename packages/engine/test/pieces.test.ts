import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_COMPRESSOR, applyEdits, type Hearing, type Project } from '@tandem/core';
import { SoundPieces } from '../src/audio/pieces';
import type { MediaLibrary } from '../src/media/library';
import { clip, put, stage } from '../../core/test/compound-helpers';
import { FakeBuffer, FakeContext, FakeNode, curveOf } from './fake-audio';

/** Samples a second: few enough for every one of them to be a whole number, exactly. */
const RATE = 8000;
/** A block, and what is drawn on either side of it, in samples. */
const N = 2000;
const M = 40;

/** What was asked of the mixer: from which sample, how many, and what ends it. */
interface Asked {
  project: Project;
  from: number;
  length: number;
  preRoll: number | undefined;
  library: MediaLibrary;
  runs: unknown;
  hearing: Hearing | undefined;
  signal: AbortSignal;
}
let asked: Asked[] = [];
/** How many are being drawn at this moment, and how many at most were. */
let now = 0;
let most = 0;
/** What the mixer waits for before it hands over a block. */
let work: (a: Asked) => Promise<unknown> = async () => {};

// The mix is a ramp: every sample is its own place in the timeline. The right channel is all ones, so
// what it is by the time it is played is how loud it is there.
vi.mock('../src/audio/graph', () => ({
  renderAudioChunk: async (
    project: Project,
    library: MediaLibrary,
    start: number,
    duration: number,
    rate: number,
    preRoll?: number,
    _problem?: unknown,
    runs?: unknown,
    signal?: AbortSignal,
    hearing?: Hearing,
  ) => {
    const from = Math.round(start * rate);
    const length = Math.round(duration * rate);
    const one = { project, from, length, preRoll, library, runs, hearing, signal: signal! };
    asked.push(one);
    most = Math.max(most, ++now);
    const ended = new Promise((_, end) => one.signal.addEventListener('abort', () => end(one.signal.reason)));
    try {
      await Promise.race([work(one), ended]);
    } finally {
      now--;
    }
    const buffer = new FakeBuffer(2, length, rate);
    for (let i = 0; i < length; i++) {
      buffer.data[0][i] = from + i;
      buffer.data[1][i] = 1;
    }
    return buffer;
  },
}));

beforeEach(() => {
  asked = [];
  now = most = 0;
  work = async () => {};
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const film = (volume = 0): Project => put(stage(), clip('m', 'audio', 'a1', 0, 3000, { volume }));

function rig(project = film(), library = {} as MediaLibrary) {
  const ctx = new FakeContext(RATE);
  const out = new FakeNode('gain', ctx);
  const pieces = new SoundPieces(ctx.real, library, out as unknown as AudioNode);
  pieces.setProject(project);
  const sources = () => ctx.made.filter((n) => n.kind === 'source' && n.started);
  return { ctx, out, pieces, sources };
}
/** Everything that can go on without time passing does. */
const settled = async (): Promise<void> => {
  for (let i = 0; i < 60; i++) await Promise.resolve();
};
/** Time passes, for the page and for the sound, in small steps as it does. */
async function pass(ctx: FakeContext, sec: number): Promise<void> {
  for (let done = 0; done < sec - 1e-9; done += 0.005) {
    ctx.currentTime += 0.005;
    await vi.advanceTimersByTimeAsync(5);
  }
}
/** The place in the timeline of the sample a source plays first, or last, by one that is not faded. */
function place(n: FakeNode, i: number): number {
  const [left, right] = n.buffer!.data;
  const j = right.findIndex((loud) => loud === 1);
  return left[j] + (i - j) * Math.sign(left[j + 1] - left[j]);
}
const first = (n: FakeNode): number => place(n, 0);
const end = (n: FakeNode): number => place(n, n.buffer!.length - 1);
/** How loud a source is at a time, by its samples and by the gain behind it. */
const loud = (n: FakeNode, t: number): number => {
  const i = Math.round((t - n.started!.when) * RATE * n.playbackRate.value);
  return (n.buffer!.data[1][i] ?? 0) * curveOf([...n.outs][0].gain)(t);
};

describe('a step', () => {
  it('is the frame arrived at, to the sample, out of a block that is drawn once', async () => {
    const { ctx, out, pieces, sources } = rig();
    ctx.currentTime = 1;
    pieces.once(10 / 30, 1 / 30);
    await settled();
    // The block that holds it, with its margins, a tenth of a second of run-up and no `AudioRuns`.
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ from: N - M, length: N + 2 * M, preRoll: 0.1, runs: undefined });
    const [one] = sources();
    expect(one.buffer!.length).toBe(Math.round(RATE / 30));
    expect(first(one)).toBe(Math.round((10 * RATE) / 30));
    expect(one.playbackRate.value).toBe(1);
    expect(one.started).toEqual({ when: 1.003, offset: 0, duration: undefined });
    // It fades in from nothing and out to nothing, over three milliseconds each.
    const at = (t: number) => loud(one, 1.003 + t);
    expect([at(0), at(0.0015), at(0.003), at(0.02), at(0.03)]).toEqual([0, 0.5, 1, 1, 1]);
    expect(at((one.buffer!.length - 12) / RATE)).toBe(0.5);
    expect(at((one.buffer!.length - 1) / RATE)).toBeLessThan(0.05);
    expect([...[...one.outs][0].outs]).toEqual([out]);

    // The next ones are in the same block.
    for (const f of [11, 12, 13, 14]) pieces.once(f / 30, 1 / 30);
    await settled();
    expect(pieces.renders).toBe(1);
    // Those that were overtaken before they could sound do not.
    expect(sources()).toHaveLength(2);
    expect(first(sources()[1])).toBe(Math.round((14 * RATE) / 30));
  });

  it('is put together from two blocks where it lies in both', async () => {
    const { pieces, sources } = rig();
    pieces.once(0.24, 0.02);
    await settled();
    expect(asked.map((a) => a.from)).toEqual([0, N - M]);
    const { data } = sources()[0].buffer!;
    expect(data[0]).toHaveLength(160);
    for (let i = 24; i <= 160 - 24; i++) expect([data[0][i], data[1][i]]).toEqual([1920 + i, 1]);
  });

  it('draws one block at a time, and none that nobody waits for any more', async () => {
    const { pieces, sources } = rig();
    let go = (): void => {};
    work = () => new Promise<void>((done) => (go = done));
    pieces.once(0, 0.03);
    await settled();
    for (const at of [1, 2, 3, 4, 5]) pieces.once(at, 0.03);
    await settled();
    // Without waiting for the one that was being drawn, and for the last one alone.
    expect(asked.map((a) => a.from)).toEqual([0, 5 * RATE - M]);
    expect(asked.map((a) => a.signal.aborted)).toEqual([true, false]);
    go();
    await settled();
    expect(most).toBe(1);
    expect(sources().map(first)).toEqual([5 * RATE]);
    // What was given up was not kept, half drawn as it was.
    pieces.once(0, 0.03);
    await settled();
    go();
    await settled();
    expect(pieces.renders).toBe(3);
    expect(sources().map(first)).toEqual([5 * RATE, 0]);
  });

  it('goes on with the one being drawn while it is waited for, by whomever', async () => {
    const { ctx, pieces, sources } = rig();
    let go = (): void => {};
    work = () => new Promise<void>((done) => (go = done));
    pieces.once(0.3, 0.03);
    await settled();
    // Of the two blocks that this one lies in, it is the second.
    pieces.once(0.24, 0.02);
    await settled();
    expect(asked.map((a) => a.from)).toEqual([N - M]);
    go();
    await settled();
    go();
    await settled();
    expect(asked.map((a) => a.from)).toEqual([N - M, 0]);
    expect(sources()).toHaveLength(1);
    // Backwards, and then faster, while the second block is on its way: it is the next one again.
    ctx.currentTime = 1;
    pieces.run(5.3, 1, -1);
    await settled();
    go();
    await settled();
    expect(asked.slice(2).map((a) => a.from)).toEqual([21 * N - M, 20 * N - M]);
    pieces.run(5.3, 1, -2);
    await settled();
    expect(asked).toHaveLength(4);
    // Nobody waits for it now, but nothing else is waited for either.
    pieces.stop();
    await settled();
    expect(asked.some((a) => a.signal.aborted)).toBe(false);
    pieces.dispose();
    expect(asked.map((a) => a.signal.aborted)).toEqual([false, false, false, true]);
  });

  it('goes back to a block that was given up on while it waited', async () => {
    const { pieces, sources } = rig();
    let go = (): void => {};
    work = () => new Promise<void>((done) => (go = done));
    pieces.once(0, 0.03);
    await settled();
    // Asked for, overtaken before it was its turn, and asked for again.
    pieces.once(2, 0.03);
    pieces.once(4, 0.03);
    pieces.once(2, 0.03);
    await settled();
    go();
    await settled();
    expect(asked.map((a) => a.from)).toEqual([0, 2 * RATE - M]);
    expect(sources().map(first)).toEqual([2 * RATE]);
  });

  it('gives a compressor longer to settle', async () => {
    const compressor = { ...DEFAULT_COMPRESSOR, enabled: true };
    const { pieces } = rig(applyEdits(film(), [{ op: 'updateTrack', id: 'a1', patch: { compressor } }]));
    pieces.once(1, 0.03);
    await settled();
    expect(asked[0].preRoll).toBe(0.2);
  });

  it('keeps twelve blocks, the ones used last', async () => {
    const { pieces } = rig();
    const at = async (k: number) => {
      pieces.once(k / 4 + 0.1, 0.03);
      await settled();
    };
    for (let k = 0; k < 12; k++) await at(k);
    await at(0);
    expect(pieces.renders).toBe(12);
    await at(12);
    await at(0);
    expect(pieces.renders).toBe(13);
    await at(1);
    expect(pieces.renders).toBe(14);
  });

  it('takes over from the last one without a click, however little of that is left', async () => {
    const { ctx, pieces, sources } = rig();
    const frame = Math.round(RATE / 30) / RATE;
    const step = async (after: number) => {
      ctx.currentTime += after;
      pieces.once(0.1, frame);
      await settled();
      return sources().at(-1)!;
    };
    const a = await step(1);
    // In the middle of it: gone within five milliseconds.
    const b = await step(0.015);
    expect(loud(a, ctx.currentTime)).toBe(1);
    expect(loud(a, ctx.currentTime + 0.0025)).toBeCloseTo(0.5, 6);
    expect(loud(a, ctx.currentTime + 0.005)).toBeCloseTo(0, 6);
    expect(a.stopsAt).toBeCloseTo(ctx.currentTime + 0.005, 9);
    // Two milliseconds before its end it is on its way out by itself, and is left to it.
    const c = await step(0.003 + frame - 0.002);
    expect([...b.outs][0].gain.events).toEqual([]);
    expect(b.stopped).toBe(false);
    // Four before its end the fade is only as long as what is left of it.
    const d = await step(0.003 + frame - 0.004);
    expect(loud(c, ctx.currentTime)).toBe(1);
    expect(loud(c, ctx.currentTime + 0.0038)).toBeLessThan(0.05);
    expect(c.stopsAt).toBeCloseTo(ctx.currentTime + 0.004, 9);
    // One that has not begun is taken back.
    pieces.stop();
    expect(d.stopped).toBe(true);
    expect([...d.outs][0].outs.size).toBe(0);
  });
});

describe('without a gap', () => {
  it('goes forwards from the sample asked for, each block faded into the next', async () => {
    const { ctx, pieces, sources } = rig();
    ctx.currentTime = 1;
    // At a quarter of the speed. The first sample is heard at 1.05.
    pieces.run(0.2, 1.05, 0.25);
    await settled();
    const [a, b] = sources();
    expect([first(a), end(a)]).toEqual([1600, N + M - 1]);
    expect([first(b), end(b)]).toEqual([N - M, 2 * N + M - 1]);
    expect(a.playbackRate.value).toBe(0.25);
    expect(a.started!.when).toBeCloseTo(1.05, 9);
    // Wherever two lie over each other, they are at the same place in the film, and add up to one.
    const under = (n: FakeNode, t: number) => first(n) + (t - n.started!.when) * RATE * 0.25;
    const joint = b.started!.when;
    for (const t of [joint, joint + 0.01, joint + 0.02, joint + 0.0395]) {
      expect(under(a, t)).toBeCloseTo(under(b, t), 6);
      expect(loud(a, t) + loud(b, t)).toBeCloseTo(1, 6);
    }
    expect([loud(b, joint), loud(b, joint + 0.02), loud(b, joint + 0.041)]).toEqual([0, 0.5, 1]);
    // As far as the one that begins more than a second from now, and no further until time has passed.
    expect(sources()).toHaveLength(3);
    await pass(ctx, 1.2);
    expect(sources()).toHaveLength(4);
    pieces.stop();
    await pass(ctx, 3);
    expect(sources()).toHaveLength(4);
  });

  it('goes backwards, the samples back to front', async () => {
    const { ctx, pieces, sources } = rig();
    ctx.currentTime = 1;
    pieces.ahead = 9;
    pieces.run(0.6, 1.05, -2);
    await settled();
    const [a, b, c, ...more] = sources();
    expect(more).toEqual([]);
    expect([first(a), end(a)]).toEqual([4799, 2 * N - M]);
    expect([first(b), end(b)]).toEqual([2 * N + M - 1, N - M]);
    // The film begins there, and has nothing in front of that.
    expect([first(c), end(c)]).toEqual([N + M - 1, 0]);
    expect(c.playbackRate.value).toBe(2);
    for (const n of [a, b, c])
      expect(n.started!.when).toBeCloseTo(1.05 + (4800 - 1 - first(n)) / RATE / 2, 9);
    expect(pieces.until).toBeCloseTo(1.05 + 0.3, 9);
  });

  it('ends where it is told to', async () => {
    const { ctx, pieces, sources } = rig();
    ctx.currentTime = 1;
    pieces.ahead = 9;
    pieces.run(0.1, 1.01, 1, 0.3);
    await settled();
    expect(sources().map((n) => [first(n), end(n)])).toEqual([
      [800, N + M - 1],
      [N - M, 2399],
    ]);
    pieces.run(0.6, 1.01, -1, 0.55);
    await settled();
    expect(
      sources()
        .slice(2)
        .map((n) => [first(n), end(n)]),
    ).toEqual([[4799, 4400]]);
  });

  it('leaves out what has gone by before it was there', async () => {
    const { ctx, pieces, sources } = rig();
    let go = (): void => {};
    work = () => new Promise<void>((done) => (go = done));
    ctx.currentTime = 1;
    // Late by 40 ms already, as the sound is by what the speakers are behind.
    pieces.run(0, 0.96, 1);
    await settled();
    ctx.currentTime = 1.02;
    go();
    await settled();
    const [a] = sources();
    const { when } = a.started!;
    expect(when).toBeCloseTo(1.023, 9);
    // What is heard at that time is what belongs there.
    expect(first(a) / RATE).toBeCloseTo(when - 0.96, 6);
    expect([loud(a, when), loud(a, when + 0.0025), loud(a, when + 0.005)]).toEqual([0, 0.5, 1]);
  });

  it('begins with the block that has enough left to begin with', async () => {
    const { ctx, pieces, sources } = rig();
    ctx.currentTime = 1;
    pieces.ahead = 9;
    // Ten samples before the end of the first block, and ten after the beginning of the third.
    pieces.run((N - 10) / RATE, 1.01, 1, 0.4);
    await settled();
    expect(sources().map((n) => [first(n), n.started!.when])).toEqual([[N - 10, 1.01]]);
    pieces.run((2 * N + 10) / RATE, 1.01, -1, 0.3);
    await settled();
    expect(
      sources()
        .slice(1)
        .map((n) => [first(n), n.started!.when]),
    ).toEqual([[2 * N + 9, 1.01]]);
  });

  it('goes on in single pieces where the blocks take too long', async () => {
    const { ctx, pieces, sources } = rig();
    pieces.setProject(film());
    // Twice as fast, a block lasts an eighth of a second. This one takes longer.
    work = () => later(ctx, 0.15);
    pieces.run(20, 0.05, -2);
    await pass(ctx, 3);
    const starts = sources()
      .filter((n) => n.started!.when > 1.5)
      .map((n) => ({
        at: n.started!.when,
        from: first(n),
        length: n.buffer!.length,
        speed: n.playbackRate.value,
      }));
    expect(starts.length).toBeGreaterThan(3);
    for (const { at, from, length, speed } of starts) {
      expect([length, speed]).toEqual([640, 1]);
      // Each from where the playhead is when it is heard, or was a moment before.
      expect(Math.abs((from + 1) / RATE - (20 - 2 * (at - 0.05)))).toBeLessThan(0.25);
    }
  });
});

/** Resolves when the clock of the context has gone on by `sec`. */
async function later(ctx: FakeContext, sec: number): Promise<void> {
  const until = ctx.currentTime + sec;
  while (ctx.currentTime < until - 1e-9) await new Promise((r) => setTimeout(r, 1));
}

describe('pieces from under the playhead', () => {
  it('follow a hand, and are silent while it rests', async () => {
    const { ctx, pieces, sources } = rig();
    let hand: number | null = 1;
    pieces.chase(() => hand, false);
    await pass(ctx, 0.5);
    expect(sources().map(first)).toEqual([RATE]);
    for (let i = 0; i < 50; i++) {
      hand += 0.02;
      await pass(ctx, 0.01);
    }
    const moved = sources().length;
    // Eighty milliseconds each, one after the other: half a second has room for six and a half.
    expect(moved - 1).toBeGreaterThanOrEqual(6);
    expect(moved - 1).toBeLessThanOrEqual(8);
    await pass(ctx, 0.5);
    expect(sources().length - moved).toBeLessThanOrEqual(1);
    const last = sources().length;
    hand = null;
    await pass(ctx, 0.5);
    expect(sources()).toHaveLength(last);
    hand = 9;
    await pass(ctx, 0.05);
    expect(first(sources().at(-1)!)).toBe(9 * RATE);
    pieces.stop();
    hand = 3;
    await pass(ctx, 0.5);
    expect(sources()).toHaveLength(last + 1);
  });

  it('play backwards what lies before the playhead', async () => {
    const { ctx, pieces, sources } = rig();
    pieces.chase((t) => 10 - 4 * t, true);
    await pass(ctx, 0.5);
    const [, b, c] = sources();
    for (const n of [b, c]) {
      expect(first(n) - end(n)).toBe(639);
      expect((first(n) + 1) / RATE).toBeCloseTo(10 - 4 * n.started!.when, 3);
    }
    expect(c.started!.when - b.started!.when).toBeCloseTo(0.075, 3);
  });

  it('draw nothing while there is nothing to be heard', async () => {
    const { ctx, pieces } = rig();
    pieces.chase(() => null, false);
    await pass(ctx, 0.5);
    expect(pieces.renders).toBe(0);
  });
});

describe('one after the other', () => {
  it('whatever is asked for ends what was before it', async () => {
    const { ctx, pieces, sources } = rig();
    ctx.currentTime = 1;
    pieces.run(5, 1.01, -1);
    await settled();
    ctx.currentTime = 1.1;
    const before = sources().length;
    pieces.once(2, 0.03);
    await pass(ctx, 2);
    expect(sources().slice(before).map(first)).toEqual([2 * RATE]);
    // And what had not begun yet was taken back.
    for (const n of sources().slice(0, before))
      expect(n.stopped || n.started!.when + n.buffer!.duration < 1.12).toBe(true);
    pieces.run(5, ctx.currentTime, -1);
    pieces.chase(() => null, false);
    const after = sources().length;
    await pass(ctx, 1);
    expect(sources()).toHaveLength(after);
  });

  it('is never two at once, also where it goes over to a hand that rests or moves', async () => {
    for (const rests of [true, false]) {
      const { ctx, pieces, sources } = rig();
      ctx.currentTime = 1;
      pieces.run(5, 1.01, 1);
      await pass(ctx, 0.2);
      const was = sources();
      expect(was.some((n) => loud(n, 1.19) === 1)).toBe(true);
      pieces.chase((t) => (rests ? null : t), false);
      await pass(ctx, 0.3);
      const then = sources().slice(was.length);
      expect(then.length > 0).toBe(!rests);
      // Whatever of it still fades has gone by the time that the first piece is there in full.
      const still = (t: number) => was.filter((n) => t < n.stopsAt && loud(n, t) > 0);
      for (let t = 1.24; t < 1.5; t += 0.001) expect(still(t)).toEqual([]);
    }
  });

  it('is nothing any more of a hand that was let go of while it was being drawn', async () => {
    const { ctx, pieces, sources } = rig();
    work = () => new Promise((resolve) => setTimeout(resolve, 50));
    pieces.chase((t) => t, false);
    await pass(ctx, 0.03);
    expect(pieces.renders).toBe(1);
    pieces.stop();
    await pass(ctx, 0.5);
    expect(sources()).toHaveLength(0);
  });

  it('is nothing of a stretch that was over before it was drawn', async () => {
    const { ctx, pieces, sources } = rig();
    work = () => new Promise((resolve) => setTimeout(resolve, 100));
    pieces.run(1, 0, 1, 1.05);
    await pass(ctx, 0.5);
    expect(pieces.renders).toBe(1);
    expect(sources()).toHaveLength(0);
  });

  it('begins anew when the mix has changed, and only then', async () => {
    const { ctx, pieces, sources } = rig();
    ctx.currentTime = 1;
    pieces.run(5.1, 1.01, -1);
    await settled();
    ctx.currentTime = 1.5;
    // Not to be heard: what is drawn over the picture.
    const p = film();
    pieces.setProject({ ...p, settings: { ...p.settings, background: '#123456' } });
    await settled();
    const [renders, before] = [pieces.renders, sources().length];
    const quiet = film(-20);
    pieces.setProject(quiet);
    await settled();
    expect(pieces.renders).toBeGreaterThan(renders);
    expect(asked.at(-1)!.project).toBe(quiet);
    const [next] = sources().slice(before);
    // It goes on at the place where it was.
    expect(next.started!.when).toBeCloseTo(1.503, 6);
    expect((first(next) + 1) / RATE).toBeCloseTo(5.1 - (1.503 - 1.01), 3);
    pieces.stop();
    // At rest nothing is drawn for a change.
    const at = pieces.renders;
    pieces.setProject(film(-3));
    await pass(ctx, 0.5);
    expect(pieces.renders).toBe(at);
  });

  it('is not heard again of a step that is over, whatever becomes of the mix', async () => {
    const { ctx, pieces, sources } = rig();
    pieces.once(1, 0.03);
    await pass(ctx, 0.5);
    expect([pieces.renders, sources().length]).toEqual([1, 1]);
    pieces.setProject(film(-20));
    await pass(ctx, 0.5);
    expect([pieces.renders, sources().length]).toEqual([1, 1]);
  });

  it('does not keep what was being drawn of the mix as it was', async () => {
    const { pieces } = rig();
    let go = (): void => {};
    work = () => new Promise<void>((done) => (go = done));
    pieces.once(1, 0.03);
    await settled();
    const other = film(-20);
    pieces.setProject(other);
    go();
    await settled();
    go();
    await settled();
    expect(asked.map((a) => a.project === other)).toEqual([false, true]);
    pieces.once(1, 0.03);
    await settled();
    expect(pieces.renders).toBe(2);
  });

  it('draws afresh when somebody was found to speak', async () => {
    const { pieces } = rig();
    const hearing = { of: () => null, version: 1 };
    pieces.hearing = hearing;
    pieces.listened();
    pieces.once(1, 0.03);
    await settled();
    expect(asked[0].hearing).toBe(hearing);
    // How far the listening is says nothing about the mix.
    pieces.listened();
    pieces.once(1.1, 0.03);
    await settled();
    expect(pieces.renders).toBe(1);
    hearing.version++;
    pieces.listened();
    pieces.once(1, 0.03);
    await settled();
    expect(pieces.renders).toBe(2);
  });
});

describe('a file that does not come', () => {
  it('is not waited for, and is heard as soon as it is there', async () => {
    let come = (_: unknown): void => {};
    const coming = new Promise((resolve) => (come = resolve));
    const library = {
      patience: null,
      open: (id: string) =>
        id === 'far' ? coming : id === 'lost' ? new Promise(() => {}) : Promise.resolve('here'),
    } as unknown as MediaLibrary;
    const { ctx, pieces, sources } = rig(film(), library);
    const opened: unknown[] = [];
    work = async ({ library: view }) => {
      opened.push(await view.open('near'), await view.open('far'));
    };
    pieces.once(1, 0.03);
    await pass(ctx, 0.29);
    expect(sources()).toHaveLength(0);
    await pass(ctx, 0.03);
    expect(sources()).toHaveLength(1);
    expect(opened).toEqual(['here', 'unreachable']);
    // What was drawn without it does for now, and the next block hardly waits.
    pieces.once(1.05, 0.03);
    await settled();
    expect([pieces.renders, sources().length]).toEqual([1, 2]);
    pieces.once(2, 0.03);
    await pass(ctx, 0.07);
    expect([pieces.renders, sources().length]).toEqual([2, 3]);
    come('there');
    await settled();
    pieces.once(1.05, 0.03);
    await settled();
    expect(pieces.renders).toBe(3);
    expect(opened.slice(-2)).toEqual(['here', 'there']);
    pieces.once(1, 0.03);
    await settled();
    expect(pieces.renders).toBe(3);
    // With all of them there again, the next one is given its time as the first one was.
    work = ({ library: view }) => view.open('lost');
    const heard = sources().length;
    pieces.once(3, 0.03);
    await pass(ctx, 0.29);
    expect(sources()).toHaveLength(heard);
    await pass(ctx, 0.03);
    expect(sources()).toHaveLength(heard + 1);
  });

  it('is not waited for either where it is open and being read', async () => {
    const { ctx, pieces, sources } = rig(film(), { patience: null } as unknown as MediaLibrary);
    const lost: unknown[] = [];
    work = async ({ library: view }) => {
      await view.patience!.during(new Promise(() => {})).catch((e: Error) => lost.push(e.name));
    };
    pieces.once(1, 0.03);
    await pass(ctx, 0.32);
    expect(lost).toEqual(['ConnectionLost']);
    expect(sources()).toHaveLength(1);
  });

  it('does not end it all when a block cannot be drawn', async () => {
    const { pieces, sources } = rig();
    let fails = true;
    work = async () => {
      if (fails) throw new Error('no memory');
    };
    pieces.once(1, 0.03);
    await settled();
    expect(sources()).toHaveLength(0);
    fails = false;
    pieces.once(1, 0.03);
    await settled();
    expect(sources()).toHaveLength(1);
  });
});
