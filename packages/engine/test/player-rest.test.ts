/**
 * What a player does while nothing happens, which is nothing: it asks for no frame of the display.
 * And that it is all there again the moment something does happen.
 * The picture is stood in for, and so is the browser's context (see `fake-audio.ts`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Project } from '@tandem/core';
import { MEDIA, clip, put, stage } from '../../core/test/compound-helpers';
import { Player } from '../src/player';
import { Sound } from '../src/audio/sound';
import { MediaLibrary } from '../src/media/library';
import { FakeContext, FakeWorklet, countingSound, withWorklets, type FakeNode } from './fake-audio';

/** Whether there are decoders that nothing needs, and how often somebody came to let them go. */
const decoders = vi.hoisted(() => ({ idle: false, swept: 0 }));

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
    get idle(): boolean {
      return decoders.idle;
    }
    releaseIdle(): void {
      decoders.swept++;
    }
    resetAsset(): void {}
    prewarm(): void {}
    dispose(): void {}
  },
}));

/** The browser's context, made when something is played for the first time. */
let ctx: FakeContext & { state: string };
/** How long the device takes to wake, and to go to sleep, in milliseconds. */
let wakes = 0;
let sleeps = 0;
let ticks: ((t: number) => void)[] = [];
/** Frames of the display that were asked for. */
let asked = 0;

beforeEach(() => {
  decoders.idle = false;
  decoders.swept = 0;
  wakes = 0;
  sleeps = 0;
  ticks = [];
  asked = 0;
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] });
  vi.stubGlobal('requestAnimationFrame', (fn: (t: number) => void) => {
    asked++;
    return ticks.push(fn);
  });
  vi.stubGlobal('cancelAnimationFrame', () => {});
  vi.stubGlobal('AudioWorkletNode', FakeWorklet);
  vi.stubGlobal(
    'AudioContext',
    class extends FakeContext {
      state = 'suspended';
      baseLatency = 0;
      outputLatency = 0;
      constructor() {
        super(48000);
        withWorklets(this);
        // eslint-disable-next-line @typescript-eslint/no-this-alias
        ctx = this;
      }
      /** What it is asked for it does in turn, as a browser does. */
      private last = Promise.resolve();
      private becomes(state: string, ms: number): Promise<void> {
        return (this.last = this.last.then(async () => {
          if (this.state !== state && ms) await new Promise((resolve) => setTimeout(resolve, ms));
          this.state = state;
        }));
      }
      resume = (): Promise<void> => this.becomes('running', wakes);
      suspend = (): Promise<void> => this.becomes('suspended', sleeps);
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
const insides = (p: Player) =>
  p as unknown as {
    frame: number;
    refresh: number;
    graph: { monitor: FakeNode; session: { startSec: number } | null; start(): void };
    pieces: { until: number };
  };
/**
 * Time passes for the page, and for the sound while its device is awake, a sixtieth of a second and
 * a frame of the display at a time. A tab that is not `seen` gets no frames.
 */
async function on(sec: number, seen = true): Promise<void> {
  for (let done = 0; done < sec - 1e-9; done += 1 / 60) {
    if (ctx?.state === 'running') ctx.currentTime += 1 / 60;
    await vi.advanceTimersByTimeAsync(1000 / 60);
    if (seen) for (const tick of ticks.splice(0)) tick(performance.now());
  }
}
/** The frames of the display that are asked for in so many seconds `after` something. */
async function askedIn(sec: number, after = (): void => {}): Promise<number> {
  const before = asked;
  after();
  await on(sec);
  return asked - before;
}
/** A player whose first three seconds are over. */
async function rested(): Promise<Player> {
  const p = player();
  await on(3.5);
  return p;
}

describe('a player at rest', () => {
  it('asks for no frame of the display, once it knows how often there is one', async () => {
    const p = player();
    await on(3.5);
    // A second that is counted from one frame to another has one more in it.
    expect(Math.abs(insides(p).refresh - 60)).toBeLessThan(1.5);
    expect(await askedIn(3)).toBe(0);
    p.dispose();
  });

  it('draws what is changed, once, and rests again', async () => {
    const p = await rested();
    const drawn = p.drawnFrames;
    expect(await askedIn(1, () => p.setProject({ ...film() }))).toBe(1);
    expect(p.drawnFrames).toBe(drawn + 1);
    const twice = (): void => {
      p.seek(12);
      p.seek(13);
    };
    expect(await askedIn(1, twice)).toBe(1);
    expect(p.drawnFrames).toBe(drawn + 2);
    p.dispose();
  });

  it('rests after it has played, whether it was stopped or came to the end', async () => {
    const p = await rested();
    p.play();
    expect(await askedIn(1)).toBeGreaterThan(50);
    p.pause();
    await on(0.1);
    expect(await askedIn(2)).toBe(0);
    p.seek(2985);
    p.play();
    await on(1.5);
    expect(p.getState().playing).toBe(false);
    expect(p.getFrame()).toBe(3000);
    expect(await askedIn(2)).toBe(0);
    p.dispose();
  });

  it('tells whoever asked of every picture that is drawn, and of nothing else', async () => {
    const p = await rested();
    let told = 0;
    const off = p.onDraw(() => told++);
    await on(1);
    expect(told).toBe(0);
    p.invalidate();
    await on(0.1);
    expect(told).toBe(1);
    off();
    p.invalidate();
    await on(0.1);
    expect(told).toBe(1);
    p.dispose();
  });

  it('lets go of the decoders of its last moves, and then leaves it at that', async () => {
    const p = await rested();
    expect(decoders.swept).toBe(0);
    decoders.idle = true;
    p.seek(5);
    await on(2.5);
    expect(decoders.swept).toBe(2);
    decoders.idle = false;
    await on(1);
    const { swept } = decoders;
    expect(await askedIn(3)).toBe(0);
    expect(decoders.swept).toBe(swept);
    expect(vi.getTimerCount()).toBe(0);
    p.dispose();
  });

  it('takes a display for as fast as it is though it misses many of its frames', async () => {
    const p = player();
    // Busy with opening something large: most frames take far longer than the display does.
    for (let i = 0; i < 60; i++) {
      const long = i % 10 ? 50 : 1000 / 60;
      await vi.advanceTimersByTimeAsync(long);
      for (const tick of ticks.splice(0)) tick(performance.now());
    }
    expect(insides(p).refresh).toBeCloseTo(60, 0);
    p.dispose();
  });
});
