/**
 * Two pictures side by side in place of the timeline: when the canvas is made wide for them, how often
 * they are drawn, and what of the files is named meanwhile. What is on the canvas is looked at in the
 * browser (`e2e/engine.spec.ts`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FrameDesc, Project } from '@tandem/core';
import { clip, put, stage } from '../../core/test/compound-helpers';
import { Player, type PicturePair } from '../src/player';

/** What the player has asked its compositor and its files for. */
const seen = vi.hoisted(() => ({
  /** The widest canvas the graphics card has. */
  widest: 8192,
  drawn: [] as { frame: number; half: 0 | 1 | undefined }[],
  blank: [] as number[],
  named: [] as string[][],
  /** The pictures of the pair are there. */
  settled: true,
  lost: false,
}));

vi.mock('../src/gl/compositor', () => ({
  Compositor: class {
    canvas = { width: 0, height: 0 };
    glx = {
      get caps() {
        return { maxTextureSize: seen.widest };
      },
      get contextLost() {
        return seen.lost;
      },
    };
    width = 0;
    height = 0;
    setSize(w: number, h: number, cw: number, ch: number): void {
      [this.width, this.height] = [w, h];
      this.canvas = { width: cw, height: ch };
    }
    render = (_: Project, desc: FrameDesc, __: unknown, { half }: { half?: 0 | 1 }) => {
      seen.drawn.push({ frame: desc.frame, half });
      return { passes: 0 };
    };
    blank = (half: number) => void seen.blank.push(half);
    dispose(): void {}
  },
}));
vi.mock('../src/gl/effectRunner', async (original) => ({
  ...(await original<object>()),
  warmNext: () => false,
}));
vi.mock('../src/media/sources', () => ({
  SourceManager: class {
    prepare = async (_: Project, desc: FrameDesc) => {
      seen.named.push(desc.layers.map((l) => (l.kind === 'clip' ? l.layer.clip.id : 'transition')));
      return [];
    };
    settled = () => seen.settled;
    collect(): void {}
    releaseIdle(): void {}
    resetAsset(): void {}
    prewarm(): void {}
    dispose(): void {}
  },
}));

let ticks: ((t: number) => void)[] = [];
let made: Player[] = [];

beforeEach(() => {
  Object.assign(seen, { widest: 8192, drawn: [], blank: [], named: [], settled: true, lost: false });
  ticks = [];
  made = [];
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] });
  vi.stubGlobal('requestAnimationFrame', (fn: (t: number) => void) => ticks.push(fn));
  vi.stubGlobal('cancelAnimationFrame', () => {});
  vi.stubGlobal('AudioContext', undefined);
});
afterEach(() => {
  for (const p of made) p.dispose();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const film = put(stage(), clip('a', 'video', 'v1', 0, 100), clip('b', 'video', 'v1', 100, 100));

function player(): Player {
  const canvas = { addEventListener() {}, removeEventListener() {} } as unknown as HTMLCanvasElement;
  const p = new Player(canvas, film, async () => null);
  p.setViewport(960, 540, 1, { w: 480, h: 270 });
  made.push(p);
  return p;
}
/** So many animation frames, a thirtieth of a second apart. */
function pass(frames = 1): void {
  for (let i = 0; i < frames; i++) {
    vi.advanceTimersByTime(1000 / 30);
    for (const tick of ticks.splice(0)) tick(performance.now());
  }
}
const alone = (id: string): Project => put(stage(), clip(id, 'video', 'v1', 0, 100));
const pairAt = (left: number, right: number): PicturePair => [
  { project: alone('left'), frame: left },
  { project: alone('right'), frame: right },
];
const canvas = (p: Player) => [p.compositor.canvas.width, p.compositor.canvas.height];
const drawn = () => seen.drawn.splice(0).map((d) => [d.frame, d.half]);

describe('two pictures in place of the timeline', () => {
  it('stand side by side on a canvas that is as wide as both, and the timeline comes back', () => {
    const p = player();
    p.seek(30);
    pass();
    expect(canvas(p)).toEqual([960, 540]);
    const told: boolean[] = [];
    p.subscribe(() => told.push(p.getState().paired));
    drawn();
    p.showPair(pairAt(99, 0));
    pass();
    expect(drawn()).toEqual([
      [99, 0],
      [0, 1],
    ]);
    // Each is drawn as large as it is shown, which is half of what one alone had.
    expect(canvas(p)).toEqual([960, 270]);
    expect([p.compositor.width, p.compositor.height]).toEqual([480, 270]);
    p.showPair(null);
    pass();
    expect(drawn()).toEqual([[30, undefined]]);
    expect(canvas(p)).toEqual([960, 540]);
    expect(p.getFrame()).toBe(30);
    expect(told).toEqual([true, false]);
  });

  it('have room on the canvas also where the graphics card has none as wide as both', () => {
    seen.widest = 1000;
    const p = player();
    p.setViewport(1920, 1080, 1, { w: 960, h: 540 });
    p.setQuality(1);
    const { width, height } = film.settings;
    p.showPair(pairAt(99, 0));
    pass();
    const [w, h] = canvas(p);
    expect(w).toBeLessThanOrEqual(1000);
    expect(w / 2 / h).toBeCloseTo(width / height, 1);
  });

  it('are drawn once each for every change, and not for the time that passes', () => {
    const p = player();
    pass();
    drawn();
    // Two changes between two frames of the screen are one.
    p.showPair(pairAt(10, 20));
    p.showPair(pairAt(11, 21));
    pass(10);
    expect(drawn()).toEqual([
      [11, 0],
      [21, 1],
    ]);
    p.showPair(pairAt(12, 22));
    pass(10);
    expect(drawn()).toHaveLength(2);
    // What is read out of the picture of the timeline (scopes) goes by this count.
    const count = p.drawnFrames;
    p.showPair(pairAt(13, 23));
    pass();
    expect(p.drawnFrames).toBe(count);
  });

  it('wait until there is something to be seen of both, and the picture that was there stays', () => {
    const p = player();
    pass();
    drawn();
    seen.settled = false;
    p.showPair(pairAt(10, 20));
    pass(3);
    expect(drawn()).toEqual([]);
    expect(canvas(p)).toEqual([960, 540]);
    expect(p.getState().paired).toBe(false);
    seen.settled = true;
    p.sources.onInvalidate();
    pass();
    expect(drawn()).toHaveLength(2);
    expect(p.getState().paired).toBe(true);
    // Once they are up, a file that is behind does not take them away again.
    seen.settled = false;
    p.showPair(pairAt(11, 21));
    pass();
    expect(drawn()).toHaveLength(2);
    expect(p.getState().paired).toBe(true);
  });

  it('take nothing away that the timeline needs afterwards', () => {
    const p = player();
    p.seek(30);
    pass();
    seen.named = [];
    p.showPair(pairAt(10, 20));
    pass();
    expect(seen.named).toEqual([['left', 'right', 'a']]);
  });

  it('leave a side black where there is nothing, and one alone is drawn once', () => {
    const p = player();
    pass();
    drawn();
    p.showPair([null, pairAt(10, 20)[1]]);
    pass();
    expect(drawn()).toEqual([[20, 1]]);
    expect(seen.blank).toEqual([0]);
  });

  it('stay while the film plays on, and give way to where it is by then', () => {
    const p = player();
    pass(2);
    p.play();
    pass(5);
    p.showPair(pairAt(10, 20));
    pass();
    drawn();
    const frames: number[] = [];
    p.onFrame((f) => frames.push(Math.floor(f)));
    pass(10);
    expect(drawn()).toEqual([]);
    expect(frames.length).toBeGreaterThan(5);
    p.showPair(null);
    pass();
    expect(drawn()).toEqual([[Math.floor(p.getFrame() + 1e-6), undefined]]);
  });

  it('are nothing to take away when there are none', () => {
    const p = player();
    pass();
    drawn();
    p.showPair(null);
    pass(3);
    expect(drawn()).toEqual([]);
  });

  it('keep the canvas as wide when the panel or the quality changes meanwhile', () => {
    const p = player();
    p.showPair(pairAt(10, 20));
    pass();
    p.setViewport(480, 270, 1, { w: 240, h: 135 });
    expect(canvas(p)).toEqual([480, 136]);
    p.setQuality(1);
    expect(canvas(p)).toEqual([3840, 1080]);
    p.showPair(null);
    pass();
    expect(canvas(p)).toEqual([1920, 1080]);
  });

  it('leave no moment in which the canvas is blank, whoever takes them away and when', () => {
    const p = player();
    pass(2);
    p.play();
    pass(5);
    p.showPair(pairAt(10, 20));
    pass();
    drawn();
    // The playhead is told of within the frame of the screen, after everything has been drawn.
    const off = p.onFrame(() => p.showPair(null));
    pass();
    off();
    expect([drawn(), canvas(p), p.getState().paired]).toEqual([[], [960, 270], true]);
    pass();
    expect(drawn()).toHaveLength(1);
    expect([canvas(p), p.getState().paired]).toEqual([[960, 540], false]);
  });

  it('are gone when the graphics card is, so that what is said about it can be seen', () => {
    const p = player();
    p.showPair(pairAt(10, 20));
    pass();
    seen.lost = true;
    p.showPair(null);
    pass();
    expect(p.getState().paired).toBe(false);
    drawn();
    seen.lost = false;
    p.seek(3);
    pass();
    expect(drawn()).toEqual([[3, undefined]]);
  });
});
