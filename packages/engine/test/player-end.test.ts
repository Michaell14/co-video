/**
 * What plays is still heard when the place it was to play to is moved meanwhile. The sound is
 * scheduled ahead, and only as far as playing went when it began; the picture asks at every frame.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MarkedRange, Project } from '@tandem/core';
import { MEDIA, clip, put, stage } from '../../core/test/compound-helpers';
import { Player } from '../src/player';
import type { AudioGraph } from '../src/audio/graph';
import { Sound } from '../src/audio/sound';
import { MediaLibrary } from '../src/media/library';
import {
  FakeBuffer,
  FakeContext,
  FakeWorklet,
  countingSound,
  fakeLibrary,
  withWorklets,
  type FakeNode,
} from './fake-audio';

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
vi.mock('../src/audio/graph', async (original) => ({
  ...(await original<object>()),
  renderAudioChunk: async (_p: Project, _l: unknown, _from: number, seconds: number, rate: number) =>
    new FakeBuffer(2, Math.round(seconds * rate), rate),
}));

let ctx: FakeContext & { state: string };
let ticks: ((t: number) => void)[] = [];

beforeEach(() => {
  ticks = [];
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] });
  vi.stubGlobal('requestAnimationFrame', (fn: (t: number) => void) => ticks.push(fn));
  vi.stubGlobal('cancelAnimationFrame', () => {});
  vi.stubGlobal('AudioWorkletNode', FakeWorklet);
  vi.stubGlobal(
    'AudioContext',
    class extends FakeContext {
      state = 'running';
      baseLatency = 0;
      outputLatency = 0;
      constructor() {
        super(48000);
        withWorklets(this);
        // eslint-disable-next-line @typescript-eslint/no-this-alias
        ctx = this;
      }
      resume = async (): Promise<void> => {};
      close = async (): Promise<void> => {};
    },
  );
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(Sound.prototype, 'buffers').mockImplementation(countingSound(48000, MEDIA.duration));
  const files = fakeLibrary([MEDIA.id]);
  vi.spyOn(MediaLibrary.prototype, 'open').mockImplementation((id) => files.open(id));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const film = (length = 3000): Project => put(stage(), clip('m', 'audio', 'a1', 0, length));

/** A player with Loop on that plays between these marks from its first one, at `rate`. */
async function round(range: MarkedRange, rate = 1): Promise<Player> {
  const canvas = { addEventListener() {}, removeEventListener() {} } as unknown as HTMLCanvasElement;
  const p = new Player(canvas, film(), async () => null);
  p.setRange(range);
  p.setLoop(true);
  p.seek(rate > 0 ? range.in! : range.out! - 1);
  p.play(rate);
  // The playhead waits for the audio device, which is there at once.
  for (let i = 0; i < 40; i++) await Promise.resolve();
  await on(0.5);
  return p;
}
async function on(sec: number): Promise<void> {
  for (let done = 0; done < sec - 1e-9; done += 1 / 60) {
    if (ctx) ctx.currentTime += 1 / 60;
    await vi.advanceTimersByTimeAsync(1000 / 60);
    for (const tick of ticks.splice(0)) tick(performance.now());
  }
}
/** Whether something sounds at this moment: a source that has begun, has not been stopped and is not over. */
const sounds = (): boolean =>
  ctx.made.some((n: FakeNode) => {
    if (n.kind !== 'source' || !n.started || !n.buffer) return false;
    const { when } = n.started;
    const ends = Math.min(when + n.buffer.duration, n.stopsAt);
    return when <= ctx.currentTime && ends > ctx.currentTime;
  });
/** How often the sound was begun anew. */
const begun = (p: Player) => vi.spyOn((p as unknown as { graph: AudioGraph }).graph, 'start');

describe('the end that is played to is moved while it plays', () => {
  it('goes on being heard past the marks when Loop is switched off', async () => {
    const p = await round({ in: 0, out: 60 });
    p.setLoop(false);
    await on(3);
    expect(p.getFrame()).toBeCloseTo(105, 0);
    expect(sounds()).toBe(true);
    p.dispose();
  });

  it('is heard as far as the marks go now', async () => {
    const p = await round({ in: 0, out: 60 });
    p.setRange({ in: 0, out: 150 });
    await on(3);
    expect(p.getFrame()).toBeCloseTo(105, 0);
    expect(sounds()).toBe(true);
    p.dispose();
  });

  it('is heard where a clip has been put at the end', async () => {
    const p = await round({ in: null, out: null });
    p.setLoop(false);
    p.setProject(film(60));
    p.seek(0);
    await on(0.5);
    p.setProject(put(film(60), clip('n', 'audio', 'a1', 60, 300)));
    await on(3);
    expect(p.getFrame()).toBeCloseTo(105, 0);
    expect(sounds()).toBe(true);
    p.dispose();
  });

  it('is not begun anew where nothing that plays hangs on the end: a clip far behind it goes, and comes back', async () => {
    const p = await round({ in: null, out: null });
    p.setLoop(false);
    const short = film(100);
    const long = put(short, clip('n', 'audio', 'a1', 200, 300));
    p.setProject(long);
    p.seek(0);
    await on(0.5);
    const start = begun(p);
    p.setProject(short);
    await on(0.5);
    expect(sounds()).toBe(true);
    // Another clip follows close behind, and is heard when it is its turn.
    p.setProject(put(short, clip('o', 'audio', 'a1', 100, 300)));
    await on(3);
    expect(p.getFrame()).toBeCloseTo(120, 0);
    expect(sounds()).toBe(true);
    expect(start).not.toHaveBeenCalled();
    // Now the end comes to lie in the middle of what plays.
    p.setProject(put(short, clip('o', 'audio', 'a1', 100, 60)));
    expect(start).toHaveBeenCalledTimes(1);
    p.dispose();
  });

  it('is heard backwards past the in point that has been taken away', async () => {
    const p = await round({ in: 200, out: 260 }, -1);
    p.setRange(null);
    await on(3);
    expect(p.getFrame()).toBeCloseTo(154, 0);
    expect(sounds()).toBe(true);
    p.dispose();
  });

  it('is not begun anew by marks and edits that leave the end where it was', async () => {
    const p = await round({ in: 0, out: 60 });
    const start = begun(p);
    p.setRange({ in: 10, out: 60 });
    p.setProject(put(film(), clip('n', 'video', 'v1', 0, 90)));
    expect(start).not.toHaveBeenCalled();
    p.setLoop(false);
    expect(start).toHaveBeenCalledTimes(1);
    // The marks count for nothing while Loop is off.
    p.setRange({ in: 10, out: 40 });
    expect(start).toHaveBeenCalledTimes(1);
    p.dispose();
  });
});

describe('what plays the mix and what plays pieces of it', () => {
  /** What is scheduled at this moment, or sounds, and nobody has stopped. */
  const under = (): FakeNode[] =>
    ctx.made.filter(
      (n: FakeNode) =>
        n.kind === 'source' &&
        !!n.started &&
        !!n.buffer &&
        n.started.when + n.buffer.duration > ctx.currentTime &&
        n.stopsAt === Infinity,
    );

  it('are never heard together, whichever of them follows the other', async () => {
    const p = await round({ in: 0, out: 2000 });
    for (const go of [
      () => p.play(4),
      () => p.play(1),
      () => p.play(-1),
      () => p.play(2),
      () => p.play(0.25),
      () => p.play(1),
      () => p.scrub(900),
    ]) {
      await on(0.3);
      const before = under();
      expect(before.length).toBeGreaterThan(0);
      go();
      expect(before.every((n) => n.stopsAt <= ctx.currentTime + 0.05)).toBe(true);
    }
    p.dispose();
  });
});
