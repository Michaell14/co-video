/**
 * What a player plays: past the marks, round between them, once from in to out, and a moment around
 * the playhead. There is no sound here, so the playhead goes by the clock of the page.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MarkedRange, Project } from '@tandem/core';
import { clip, put, stage } from '../../core/test/compound-helpers';
import { Player, type PlayerOptions } from '../src/player';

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

let ticks: ((t: number) => void)[] = [];
let made: Player[] = [];

beforeEach(() => {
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

const film = (length = 300): Project => put(stage(), clip('a', 'video', 'v1', 0, length));

function player(
  project = film(),
  range: MarkedRange | null = { in: 120, out: 150 },
  options?: PlayerOptions,
): Player {
  const canvas = { addEventListener() {}, removeEventListener() {} } as unknown as HTMLCanvasElement;
  const p = new Player(canvas, project, async () => null, undefined, options);
  p.setRange(range);
  made.push(p);
  return p;
}
/** The animation frames of the next `frames` frames of the timeline, one for each. The frames shown. */
function on(p: Player, frames: number): number[] {
  const seen: number[] = [];
  for (let i = 0; i < frames; i++) {
    vi.advanceTimersByTime(1000 / 30);
    for (const tick of ticks.splice(0)) tick(performance.now());
    seen.push(Math.floor(p.getFrame() + 1e-6));
  }
  return seen;
}
const playing = (p: Player): boolean => p.getState().playing;

describe('playing with a marked range', () => {
  it('passes the marks while Loop is off', () => {
    const p = player();
    p.seek(100);
    p.play();
    expect(on(p, 60).at(-1)).toBe(160);
    expect(playing(p)).toBe(true);
    p.seek(200);
    p.play();
    expect(on(p, 5).at(-1)).toBe(205);
    expect(on(p, 100).at(-1)).toBe(300);
    expect(playing(p)).toBe(false);
  });

  it('goes round between them while Loop is on, whichever way it comes there', () => {
    const p = player();
    p.setLoop(true);
    // From in front of the range it plays into it, without a jump.
    p.seek(110);
    p.play();
    expect(on(p, 45)).toEqual([
      ...Array.from({ length: 39 }, (_, i) => 111 + i),
      ...[120, 121, 122, 123, 124, 125],
    ]);
    // From behind it there is nothing to go round in: it begins at the in point.
    p.pause();
    p.seek(200);
    p.play();
    expect(on(p, 1)).toEqual([121]);
    // Backwards it goes round the other way.
    p.seek(122);
    p.play(-1);
    const back = on(p, 6);
    expect(Math.max(...back)).toBeGreaterThan(140);
    expect(Math.min(...back)).toBeGreaterThanOrEqual(120);
  });

  it('takes an end that is not marked from the timeline as it is by now', () => {
    const p = player(film(130), { in: 120, out: null });
    p.setLoop(true);
    p.seek(120);
    p.play();
    const seen = on(p, 25);
    expect([Math.min(...seen), Math.max(...seen)]).toEqual([120, 129]);
    // More film behind the in point: it is in the range, and nobody has to mark it again.
    p.setProject(film(160));
    p.seek(125);
    p.play();
    expect(Math.max(...on(p, 30))).toBe(155);
  });

  it('has no range when neither end is marked', () => {
    const p = player();
    p.setRange({ in: null, out: null });
    expect(p.getState().range).toBeNull();
    expect(p.playRange()).toBe(false);
    expect(playing(p)).toBe(false);
  });
});

describe('playing in to out', () => {
  it('goes from the first frame to the last and stops on that', () => {
    const p = player();
    p.seek(30);
    expect(p.playRange()).toBe(true);
    expect(p.getState().within).toBe('range');
    expect(p.getFrame()).toBe(120);
    const seen = on(p, 40);
    expect(seen.slice(0, 29)).toEqual(Array.from({ length: 29 }, (_, i) => 121 + i));
    expect(seen.at(-1)).toBe(149);
    expect(p.getState()).toMatchObject({ playing: false, within: null });
    // And playing after it is playing as always.
    p.play();
    expect(on(p, 10).at(-1)).toBe(159);
  });

  it('stays where it is stopped, and never behind the last frame', () => {
    const p = player();
    p.playRange();
    on(p, 10);
    p.pause();
    expect(p.getFrame()).toBe(130);
    // Half a frame before its end, where the nearest frame would be the one behind the range.
    p.playRange();
    on(p, 29);
    vi.advanceTimersByTime(1000 / 50);
    for (const tick of ticks.splice(0)) tick(performance.now());
    p.pause();
    expect(p.getFrame()).toBe(149);
  });

  it('goes round when Loop is on', () => {
    const p = player();
    p.setLoop(true);
    p.playRange();
    const seen = on(p, 70);
    expect([Math.min(...seen), Math.max(...seen)]).toEqual([120, 149]);
    expect(playing(p)).toBe(true);
  });
});

describe('playing the way from one frame to another', () => {
  it('stops on the last frame of it, also while Loop is on', () => {
    for (const loop of [false, true]) {
      const p = player();
      p.setLoop(loop);
      p.seek(200);
      p.playWay(100, 118);
      expect(p.getState()).toMatchObject({ playing: true, within: 'way' });
      const seen = on(p, 40);
      expect([seen[0], Math.max(...seen), seen.at(-1)]).toEqual([101, 118, 118]);
      expect(p.getState()).toMatchObject({ playing: false, within: null });
    }
  });

  it('ends with the film, and is nothing where there is no way', () => {
    const p = player();
    p.playWay(290, 330);
    expect(on(p, 30).at(-1)).toBe(299);
    expect(playing(p)).toBe(false);
    p.playWay(120, 120);
    expect(playing(p)).toBe(false);
    expect(p.getFrame()).toBe(299);
  });
});

describe('playing around the playhead', () => {
  it('begins two seconds before it, ends two after it, and comes back', () => {
    const p = player();
    p.seek(100);
    p.playAround();
    expect(p.getState()).toMatchObject({ playing: true, within: 'around' });
    expect(p.getFrame()).toBe(40);
    const seen = on(p, 118);
    // The clock of the page counts in whole parts of a millisecond: a frame less or more is it.
    expect(Math.abs(Math.max(...seen) - 158)).toBeLessThanOrEqual(1);
    expect(playing(p)).toBe(true);
    on(p, 5);
    expect(playing(p)).toBe(false);
    expect(p.getFrame()).toBe(100);
  });

  it('comes back when it is stopped on the way, and begins around the same place when asked again', () => {
    const p = player();
    p.seek(100);
    p.playAround();
    on(p, 30);
    p.playAround();
    expect(p.getFrame()).toBe(40);
    on(p, 30);
    p.pause();
    expect(p.getFrame()).toBe(100);
  });

  it('goes round when Loop is on, as far behind the playhead as in front of it', () => {
    const p = player();
    p.setLoop(true);
    p.seek(100);
    p.playAround(0.5);
    const seen = on(p, 200);
    expect([Math.min(...seen), Math.max(...seen)]).toEqual([85, 115]);
    p.pause();
    expect(p.getFrame()).toBe(100);
  });

  it('stays within the timeline', () => {
    const p = player();
    p.seek(10);
    p.playAround();
    expect(p.getFrame()).toBe(0);
    p.pause();
    p.seek(290);
    p.playAround();
    expect(p.getFrame()).toBe(230);
    on(p, 80);
    expect(playing(p)).toBe(false);
    expect(p.getFrame()).toBe(290);
  });

  it('is over as soon as somebody goes somewhere else', () => {
    const p = player();
    for (const go of [
      () => p.seek(200),
      () => p.step(1),
      () => p.shuttle(1),
      () => p.setProject({ ...film(), seq: 'another' }),
    ]) {
      p.seek(100);
      p.playAround();
      on(p, 10);
      go();
      expect(p.getState().within).toBeNull();
      const at = p.getFrame();
      p.pause();
      expect(Math.abs(p.getFrame() - at)).toBeLessThanOrEqual(1);
    }
  });
});

describe('a player that stays in the picture, as that of one file does', () => {
  const one = (range: MarkedRange | null = null): Player => player(film(60), range, { stays: true });

  it('rests on the last frame, however it comes there', () => {
    const p = one();
    p.seek(500);
    expect(p.getFrame()).toBe(59);
    p.step(1);
    expect(p.getFrame()).toBe(59);
    p.seek(50);
    p.play();
    expect(on(p, 20).at(-1)).toBe(59);
    expect(playing(p)).toBe(false);
  });

  it('begins again from the start when it is played at its end, and goes back from there with J', () => {
    const p = one();
    p.seek(59);
    p.play();
    expect(on(p, 3)).toEqual([1, 2, 3]);
    p.seek(0);
    p.play(-1);
    expect(on(p, 3)).toEqual([58, 57, 56]);
  });

  it('goes round between its marks as the timeline does', () => {
    const p = one({ in: 10, out: 13 });
    p.setLoop(true);
    p.seek(10);
    p.play();
    expect(on(p, 5)).toEqual([11, 12, 10, 11, 12]);
  });

  it('is within the next film when that is shorter', () => {
    const p = one();
    p.seek(59);
    p.setProject(film(20));
    expect(p.getFrame()).toBe(19);
  });
});
