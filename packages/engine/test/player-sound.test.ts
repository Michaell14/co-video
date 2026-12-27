/**
 * The sound of a player: which clock it goes by, what the volume of whoever listens is written to,
 * what of it is measured, and who listens to files for it. The picture is stood in for, and so is
 * the browser's context (see `fake-audio.ts`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MasterReading, Project } from '@tandem/core';
import { MEDIA, clip, put, stage } from '../../core/test/compound-helpers';
import { Player } from '../src/player';
import { Sound } from '../src/audio/sound';
import { SpeechFinder } from '../src/audio/speech';
import { MediaLibrary } from '../src/media/library';
import { FakeContext, FakeWorklet, countingSound, withWorklets, type FakeNode } from './fake-audio';

vi.mock('../src/gl/compositor', () => ({
  Compositor: class {
    canvas = { width: 0, height: 0 };
    glx = { caps: { maxTextureSize: 8192 }, contextLost: false };
    setSize(): void {}
    render = () => ({ passes: 0 });
    dispose(): void {}
  },
}));
vi.mock('../src/gl/effectRunner', async (original) => ({
  ...(await original<object>()),
  warmNext: () => false,
}));
vi.mock('../src/media/sources', () => ({
  SourceManager: class {
    prepare = async () => [];
    collect(): void {}
    releaseIdle(): void {}
    resetAsset(): void {}
    prewarm(): void {}
    dispose(): void {}
  },
}));

/** The browser's context: one for the player, made when it first plays. */
let ctx: FakeContext & { state: string };
/** What comes of asking for the worklet. */
let load: () => Promise<void>;
let ticks: ((t: number) => void)[] = [];

beforeEach(() => {
  load = async () => {};
  ticks = [];
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] });
  vi.stubGlobal('requestAnimationFrame', (fn: (t: number) => void) => ticks.push(fn));
  vi.stubGlobal('cancelAnimationFrame', () => {});
  vi.stubGlobal('AudioWorkletNode', FakeWorklet);
  vi.stubGlobal(
    'AudioContext',
    class extends FakeContext {
      state = 'running';
      baseLatency = 0.01;
      outputLatency = 0.02;
      constructor() {
        super(48000);
        withWorklets(this, () => load());
        // eslint-disable-next-line @typescript-eslint/no-this-alias
        ctx = this;
      }
      resume = async (): Promise<void> => {};
      close = async (): Promise<void> => {};
    },
  );
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(Sound.prototype, 'buffers').mockImplementation(countingSound(48000, MEDIA.duration));
  vi.spyOn(MediaLibrary.prototype, 'open').mockResolvedValue('missing');
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const film = (): Project => put(stage(), clip('m', 'audio', 'a1', 0, 3000));

function player(project = film()) {
  const canvas = { addEventListener() {}, removeEventListener() {} } as unknown as HTMLCanvasElement;
  return new Player(canvas, project, async () => null);
}
/** The next animation frame, `sec` seconds later for the page and for the sound. */
async function on(sec: number): Promise<void> {
  if (ctx) ctx.currentTime += sec;
  await vi.advanceTimersByTimeAsync(sec * 1000);
  for (const tick of ticks.splice(0)) tick(performance.now());
}
const worklet = (): FakeWorklet => ctx.made.find((n): n is FakeWorklet => n instanceof FakeWorklet)!;
const settled = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
const frameOf = (p: Player): number => (p as unknown as { frame: number }).frame;
const graphOf = (p: Player) =>
  (p as unknown as { graph: { master: FakeNode; monitor: FakeNode; session: { t0: number } | null } }).graph;

describe('the sound of a player', () => {
  it('begins once it is known whether there is a limiter, and the picture waits 0.3 s for it at the most', async () => {
    let answer = (): void => {};
    load = () => new Promise((resolve) => (answer = resolve));
    const p = player();
    expect(p.limits).toBeNull();
    p.play();
    await on(0.25);
    expect(frameOf(p)).toBe(0);
    await on(0.1);
    await on(0.5);
    // The playhead goes by the clock of the page until then.
    expect(frameOf(p)).toBeCloseTo(15, 0);
    expect(graphOf(p).session).toBeNull();
    expect(p.limits).toBeNull();
    answer();
    await settled();
    expect(p.limits).toBe(true);
    // From here on by that of the sound, less all that it is late by: the limiter is part of that.
    expect(graphOf(p).session!.t0).toBeCloseTo(ctx.currentTime - 0.03 - 253 / 48000, 9);
    const at = frameOf(p);
    await on(1);
    expect(frameOf(p)).toBeCloseTo(at + 30, 6);
    p.dispose();
  });

  it('says when there is no limiter to be had', async () => {
    load = async () => {
      throw new Error('404');
    };
    const p = player();
    p.play();
    expect(graphOf(p).session).toBeNull();
    await settled();
    expect(p.limits).toBe(false);
    expect(graphOf(p).session!.t0).toBeCloseTo(ctx.currentTime - 0.03, 9);
    p.dispose();
  });

  it('has the volume of whoever listens behind the meters, and the project’s fader before them', async () => {
    const p = player();
    p.play();
    await settled();
    await on(0.1);
    p.setVolume(0.3);
    const { master, monitor } = graphOf(p);
    expect(monitor.gain.events.at(-1)!.slice(0, 2)).toEqual(['target', 0.3]);
    p.setMuted(true);
    expect(monitor.gain.events.at(-1)!.slice(0, 2)).toEqual(['target', 0]);
    expect(master.gain.events).toEqual([]);
    expect(master.gain.value).toBe(1);
    p.dispose();
  });

  it('measures what plays forwards at normal speed, and nothing else', async () => {
    const p = player();
    p.play();
    await settled();
    await on(0.1);
    const told = (): unknown[] => worklet().told.filter((t) => 'counting' in (t as object));
    expect(told()).toEqual([{ counting: true }]);
    const reading: MasterReading = { energies: [0.05, 0.05, 0.05, 0.05], peaks: [0.5, 0.2], least: 0.5 };
    worklet().port.onmessage!({ data: reading });
    expect(p.loudness().reduction).toBeCloseTo(6.02, 2);
    expect(p.loudness().seconds).toBeCloseTo(0.4, 9);
    expect(p.loudness().integrated).toBeCloseTo(-0.691 + 10 * Math.log10(0.05), 6);
    p.pause();
    expect(told()).toHaveLength(2);
    expect(told().at(-1)).toEqual({ counting: false });
    expect(p.loudness()).toMatchObject({ momentary: -Infinity, reduction: 0 });
    p.play();
    expect(told().at(-1)).toEqual({ counting: true });
    p.shuttle(1);
    expect(p.getState().rate).toBe(2);
    expect(told().at(-1)).toEqual({ counting: false });
    p.shuttle(-1);
    expect(told().at(-1)).toEqual({ counting: false });
    // What was measured stays until somebody wants it gone.
    expect(p.loudness().seconds).toBeCloseTo(0.4, 9);
    p.resetLoudness();
    expect(p.loudness().integrated).toBeNull();
    p.dispose();
  });

  it('asks the one it was given where somebody speaks, and follows when that knows more', async () => {
    const p = player();
    const finder = new SpeechFinder(p.library);
    p.play();
    await settled();
    await on(0.1);
    const graph = graphOf(p) as unknown as { hearing: unknown; listened: () => void };
    expect(graph.hearing).toBeInstanceOf(SpeechFinder);
    const own = p.speech;
    expect(graph.hearing).toBe(own);
    // So do the pieces that are heard of a step, a drag and backwards: a bed goes down in them too.
    const { pieces } = p as unknown as { pieces: { hearing: unknown; listened: () => void } };
    expect(pieces.hearing).toBe(own);
    const listened = vi.spyOn(graph, 'listened');
    const looked = vi.spyOn(pieces, 'listened');
    p.speech = finder;
    expect(p.speech).toBe(finder);
    expect(graph.hearing).toBe(finder);
    expect(pieces.hearing).toBe(finder);
    expect(listened).toHaveBeenCalledTimes(1);
    expect(looked).toHaveBeenCalledTimes(1);
    finder.of('a');
    await finder.ready(['a']);
    expect(listened.mock.calls.length).toBeGreaterThan(1);
    expect(looked.mock.calls.length).toBeGreaterThan(1);
    // The one it had is not asked any more, and a file that has changed is listened to anew.
    expect(own.of('a')).toBeNull();
    const { version } = finder;
    p.refreshAsset('a');
    expect(finder.version).toBe(version + 1);
    p.pause();
    const calls = listened.mock.calls.length;
    await finder.ready(['a']);
    expect(listened).toHaveBeenCalledTimes(calls);
    p.dispose();
  });

  it('asks one that it was given before it first played', async () => {
    const p = player();
    const finder = new SpeechFinder(p.library);
    p.speech = finder;
    p.play();
    await settled();
    await on(0.1);
    expect((graphOf(p) as unknown as { hearing: unknown }).hearing).toBe(finder);
    expect((p as unknown as { pieces: { hearing: unknown } }).pieces.hearing).toBe(finder);
    p.dispose();
  });
});
