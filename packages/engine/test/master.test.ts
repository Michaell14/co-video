/**
 * The end of a preview's mix: the project's fader, the limiter in its worklet, the meters and the
 * volume somebody listens at; what a player does with it; and the loudness that is read there.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyEdits, dbToGain, type MasterReading, type Project } from '@tandem/core';
import { MEDIA, clip, put, stage } from '../../core/test/compound-helpers';
import { AudioGraph } from '../src/audio/graph';
import { LoudnessLog } from '../src/audio/loudnessLog';
import { Sound } from '../src/audio/sound';
import {
  FakeContext,
  FakeWorklet,
  countingSound,
  fakeLibrary,
  kinds,
  wayOut,
  withWorklets,
  type FakeNode,
} from './fake-audio';

const RATE = 48000;

beforeEach(() => {
  vi.stubGlobal('AudioWorkletNode', FakeWorklet);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(Sound.prototype, 'buffers').mockImplementation(countingSound(RATE, MEDIA.duration));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const song = (settings: Partial<Project['settings']> = {}): Project =>
  put(stage({}, settings), clip('m', 'audio', 'a1', 0, 3000));
const session = { startSec: 0, t0: 0, rate: 1, endSec: 100 };

function preview(load?: (url: string) => Promise<void>, worklets = true) {
  const ctx = new FakeContext(RATE);
  if (worklets) withWorklets(ctx, load);
  return { ctx, graph: new AudioGraph(ctx.real, fakeLibrary([MEDIA.id], RATE), true) };
}
const node = (n: unknown): FakeNode => n as FakeNode;
const worklet = (ctx: FakeContext): FakeWorklet | undefined =>
  ctx.made.find((n): n is FakeWorklet => n instanceof FakeWorklet);

describe('the master of a preview', () => {
  it('has the limiter between the fader of the project and the meters, and the viewer’s volume behind them', async () => {
    const { ctx, graph } = preview();
    expect(graph.isReady).toBe(false);
    await graph.ready;
    expect(graph.isReady).toBe(true);
    expect(graph.limits).toBe(true);
    expect(graph.latency).toBeCloseTo(253 / RATE, 9);
    const limiter = worklet(ctx)!;
    expect(ctx.modules[0]).toContain('master.worklet');
    expect(limiter.options).toMatchObject({
      channelCount: 2,
      channelCountMode: 'explicit',
      outputChannelCount: [2],
    });
    expect([...node(graph.master).outs]).toEqual([limiter]);
    expect(
      kinds([...limiter.outs])
        .split(' > ')
        .sort(),
    ).toEqual(['gain', 'splitter']);
    expect(kinds(wayOut(node(graph.master)))).toBe('gain > worklet > gain > destination');
    graph.dispose();
  });

  it('is told how the project has it when it is started, and whenever that changes', async () => {
    const { ctx, graph } = preview();
    await graph.ready;
    const p = song({ masterVolume: 6, ceiling: -2 });
    graph.start(p, session);
    const limiter = worklet(ctx)!;
    expect(limiter.told).toEqual([{ limiter: true, ceilingDb: -2 }]);
    expect(node(graph.master).gain.value).toBe(Math.fround(dbToGain(6)));
    const off = applyEdits(p, [{ op: 'settings', patch: { limiter: false, masterVolume: -3 } }]);
    // Neither has anything begin anew.
    expect(graph.update(off)).toBe(false);
    expect(limiter.told.at(-1)).toEqual({ limiter: false, ceilingDb: -2 });
    expect(node(graph.master).gain.events.at(-1)!.slice(0, 2)).toEqual(['target', Math.fround(dbToGain(-3))]);
    graph.update(applyEdits(off, [{ op: 'updateTrack', id: 'a1', patch: { volume: -1 } }]));
    expect(limiter.told).toHaveLength(2);
    graph.dispose();
  });

  it('lets the sound go past where there are no worklets, and where the file does not load', async () => {
    const old = preview(undefined, false);
    await old.graph.ready;
    const torn = preview(async () => {
      throw new Error('404');
    });
    await torn.graph.ready;
    for (const { ctx, graph } of [old, torn]) {
      expect(graph.limits).toBe(false);
      expect(graph.latency).toBe(0);
      expect(worklet(ctx)).toBeUndefined();
      expect(kinds(wayOut(node(graph.master)))).toBe('gain > gain > destination');
      // The fader of the project does its work all the same.
      graph.start(song({ masterVolume: -6 }), session);
      expect(node(graph.master).gain.value).toBe(Math.fround(dbToGain(-6)));
      graph.dispose();
    }
  });

  it('waits a moment and no longer for a server that does not answer, and limits from the next start on', async () => {
    vi.useFakeTimers();
    let answer = (): void => {};
    const { ctx, graph } = preview(() => new Promise((resolve) => (answer = resolve)));
    await vi.advanceTimersByTimeAsync(1400);
    expect(graph.isReady).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(graph.isReady).toBe(true);
    expect(graph.limits).toBe(false);
    graph.start(song({ limiter: false, ceiling: -2 }), session);
    answer();
    await vi.advanceTimersByTimeAsync(10);
    // Not in the middle of what plays: that would be heard.
    graph.update(song({ masterVolume: -1, limiter: false, ceiling: -2 }));
    expect(worklet(ctx)).toBeUndefined();
    graph.start(song({ masterVolume: -1, ceiling: -4 }), session);
    // It begins as the project last had it, and is told what has changed since.
    expect(worklet(ctx)!.options!.processorOptions).toEqual({ limiter: false, ceilingDb: -2 });
    expect(worklet(ctx)!.told).toEqual([{ limiter: true, ceilingDb: -4 }]);
    expect(graph.limits).toBe(true);
    expect(kinds(wayOut(node(graph.master)))).toBe('gain > worklet > gain > destination');
    graph.dispose();
  });

  it('makes no limiter for a player that has gone by the time its file comes', async () => {
    let answer = (): void => {};
    const { ctx, graph } = preview(() => new Promise((resolve) => (answer = resolve)));
    graph.dispose();
    answer();
    await graph.ready;
    expect(worklet(ctx)).toBeUndefined();
  });

  it('takes a limiter out that has broken, for it would give silence from then on', async () => {
    const { ctx, graph } = preview();
    await graph.ready;
    worklet(ctx)!.onprocessorerror!();
    expect(graph.limits).toBe(false);
    expect(kinds(wayOut(node(graph.master)))).toBe('gain > gain > destination');
    graph.start(song(), session);
    expect(graph.limits).toBe(false);
    graph.dispose();
  });

  it('counts when it is told to, also when that was before the limiter was there', async () => {
    const { ctx, graph } = preview();
    const readings: MasterReading[] = [];
    graph.onReading = (r) => readings.push(r);
    graph.count(true);
    await graph.ready;
    const limiter = worklet(ctx)!;
    expect(limiter.told).toEqual([{ counting: true }]);
    graph.count(true);
    graph.count(false);
    expect(limiter.told).toEqual([{ counting: true }, { counting: false }]);
    const reading: MasterReading = { energies: [0.1], peaks: [0.5, 0.4], least: 1 };
    limiter.port.onmessage!({ data: reading });
    expect(readings).toEqual([reading]);
    graph.dispose();
  });

  it('is no part of an export’s mix', () => {
    const ctx = new FakeContext(RATE);
    const graph = new AudioGraph(ctx.real, fakeLibrary([MEDIA.id], RATE), false);
    graph.start(song({ masterVolume: 6 }), session);
    expect(node(graph.master).gain.value).toBe(1);
    expect(node(graph.master).gain.events).toEqual([]);
    expect(kinds(wayOut(node(graph.master)))).toBe('gain > destination');
    expect(graph.monitor).toBeNull();
    expect(graph.isReady).toBe(true);
  });
});

describe('the loudness of what has been played', () => {
  /** The energy of a tenth of a second at `lufs`, as the standard has it. */
  const energyOf = (lufs: number): number => 10 ** ((lufs + 0.691) / 10);
  /** `n` tenths of a second at `lufs`. */
  const steps = (n: number, lufs: number): MasterReading => ({
    energies: Array.from({ length: n }, () => energyOf(lufs)),
    peaks: [0.25, 0.5],
    least: 1,
  });

  it('is nothing before anything has played', () => {
    expect(new LoudnessLog().now()).toEqual({
      momentary: -Infinity,
      shortTerm: -Infinity,
      integrated: null,
      seconds: 0,
      reduction: 0,
      peak: -Infinity,
    });
  });

  it('is told for the last moment, the last seconds and all of it', () => {
    const log = new LoudnessLog();
    log.measuring = true;
    log.push(steps(100, -14));
    log.push(steps(20, -20));
    const now = log.now();
    expect(now.seconds).toBe(12);
    expect(now.momentary).toBeCloseTo(-20, 6);
    expect(now.shortTerm).toBeGreaterThan(-20);
    expect(now.shortTerm).toBeLessThan(-14);
    expect(now.integrated).toBeLessThan(-14);
    expect(now.integrated).toBeGreaterThan(-15);
    expect(now.peak).toBeCloseTo(-6.02, 2);
    log.push({ energies: [energyOf(-20)], peaks: [0.1, 0.1], least: 0.5 });
    expect(log.now().reduction).toBeCloseTo(6.02, 2);
    // The highest of all of it, and not of the last reading.
    expect(log.now().peak).toBeCloseTo(-6.02, 2);
    log.reset();
    expect(log.now().peak).toBe(-Infinity);
    expect(log.now().integrated).toBeNull();
    expect(log.now().seconds).toBe(0);
  });

  it('says nothing of this moment while nothing is measured', () => {
    const log = new LoudnessLog();
    log.measuring = true;
    const loud: MasterReading = { ...steps(40, -10), least: 0.5 };
    log.push(loud);
    log.measuring = false;
    // One that was on its way when the sound stopped counts, but is not of now.
    log.push(loud);
    expect(log.now()).toMatchObject({ momentary: -Infinity, reduction: 0, seconds: 8 });
    expect(log.now().shortTerm).toBeCloseTo(-10, 6);
    log.measuring = true;
    expect(log.now().momentary).toBe(-Infinity);
    // What was played before the pause is no part of the last 0.4 seconds.
    log.push(steps(1, -30));
    expect(log.now().momentary).toBeCloseTo(-30, 6);
    log.reset();
    log.push(steps(4, -20));
    expect(log.now().momentary).toBeCloseTo(-20, 6);
  });

  it('is worked out anew once a second at the most, over all of it', () => {
    const log = new LoudnessLog();
    log.push(steps(10, -14));
    const first = log.now().integrated;
    log.push(steps(9, -10));
    expect(log.now().integrated).toBe(first);
    log.push(steps(1, -10));
    expect(log.now().integrated).toBeGreaterThan(first! + 1);
    // Of two minutes, the first is still in it.
    const long = new LoudnessLog();
    for (let i = 0; i < 120; i++) long.push(steps(10, i < 60 ? -14 : -20));
    expect(long.now().integrated).toBeCloseTo(
      -0.691 + 10 * Math.log10((energyOf(-14) + energyOf(-20)) / 2),
      1,
    );
    // An hour of it.
    log.push(steps(36_000, -10));
    expect(log.now().integrated).toBeCloseTo(-10, 1);
    expect(log.now().seconds).toBe(3602);
  });
});
