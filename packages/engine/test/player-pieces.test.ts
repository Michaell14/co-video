/**
 * What a player lets be heard while the playhead is stepped, dragged, crept with or sent backwards.
 * What the pieces are made of is in `pieces.test.ts`; here the mix is silence that is counted.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyEdits, dbToGain, type Edit, type Project } from '@tandem/core';
import { MEDIA, clip, put, stage } from '../../core/test/compound-helpers';
import { Player, type PlayerOptions } from '../src/player';
import type { AudioGraph } from '../src/audio/graph';
import { Sound } from '../src/audio/sound';
import type { SoundPieces } from '../src/audio/pieces';
import { MediaLibrary } from '../src/media/library';
import {
  FakeBuffer,
  FakeContext,
  FakeWorklet,
  countingSound,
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
/** The seconds of the timeline from which blocks of the mix were drawn. */
let drawn: number[] = [];
vi.mock('../src/audio/graph', async (original) => ({
  ...(await original<object>()),
  renderAudioChunk: async (_p: Project, _l: unknown, from: number, seconds: number, rate: number) => {
    drawn.push(from);
    const block = new FakeBuffer(2, Math.round(seconds * rate), rate);
    // Every sample is its own time in the timeline.
    block.data[0].forEach((_, i, data) => (data[i] = from + i / rate));
    block.data[1].fill(1);
    return block;
  },
}));

let ctx: FakeContext & { state: string };
let ticks: ((t: number) => void)[] = [];

beforeEach(() => {
  drawn = [];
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
  vi.spyOn(MediaLibrary.prototype, 'open').mockResolvedValue('missing');
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const film = (): Project => put(stage(), clip('m', 'audio', 'a1', 0, 3000));

function player(project = film(), options?: PlayerOptions) {
  const canvas = { addEventListener() {}, removeEventListener() {} } as unknown as HTMLCanvasElement;
  return new Player(canvas, project, async () => null, undefined, options);
}
const insides = (p: Player) => p as unknown as { graph: AudioGraph; pieces: SoundPieces };
/** Time passes for the page and for the sound, a sixtieth of a second and an animation frame at a time. */
async function on(sec: number): Promise<void> {
  for (let done = 0; done < sec - 1e-9; done += 1 / 60) {
    if (ctx) ctx.currentTime += 1 / 60;
    await vi.advanceTimersByTimeAsync(1000 / 60);
    for (const tick of ticks.splice(0)) tick(performance.now());
  }
}
const settled = async (): Promise<void> => {
  for (let i = 0; i < 40; i++) await Promise.resolve();
};
/** The sources that play a piece of the mix, and not a clip of the graph. */
const heard = (): FakeNode[] =>
  ctx.made.filter((n) => n.kind === 'source' && n.started && n.buffer!.data[1]?.some((v) => v === 1));
/** Where in the timeline a piece is from, in frames, by the sample in its middle. */
const frameOf = (n: FakeNode): number => n.buffer!.data[0][n.buffer!.length >> 1] * 30;
const backwards = (n: FakeNode): boolean => {
  const data = n.buffer!.data[0];
  const m = data.length >> 1;
  return data[m + 100] < data[m];
};

describe('a step', () => {
  it('is heard, the frame arrived at and no other, also the first of all', async () => {
    const p = player();
    p.step(1);
    // It is not known yet what lies behind the mix.
    await settled();
    await on(0.05);
    expect(heard().map((n) => Math.floor(frameOf(n)))).toEqual([1]);
    for (let i = 0; i < 59; i++) {
      p.step(i < 40 ? 1 : -1);
      await settled();
      await on(1 / 30);
    }
    expect(heard()).toHaveLength(60);
    // Forwards in both directions, and out of a block for every quarter of a second.
    expect(heard().some(backwards)).toBe(false);
    expect(Math.floor(frameOf(heard().at(-1)!))).toBe(p.getFrame());
    expect(drawn.length).toBeLessThanOrEqual(6);
    expect(p.levels().master).toEqual([0, 0]);
    p.dispose();
  });

  it('is heard where a key goes, and not where a gesture, an undo or somebody else goes', async () => {
    const p = player();
    p.step(1);
    await on(0.1);
    const before = heard().length;
    p.seek(400);
    await on(0.1);
    expect(heard()).toHaveLength(before);
    p.seek(300, { heard: true });
    await on(0.1);
    expect(
      heard()
        .map((n) => Math.floor(frameOf(n)))
        .at(-1),
    ).toBe(300);
    // Behind the last frame that one is still seen, and is what is heard.
    p.seek(3000, { heard: true });
    await on(0.1);
    expect(Math.floor(frameOf(heard().at(-1)!))).toBe(2999);
    p.dispose();
  });

  it('is not heard at an end, where it goes nowhere', async () => {
    const p = player(put(stage(), clip('m', 'audio', 'a1', 0, 90)));
    p.step(1);
    await on(0.1);
    p.seek(0);
    const before = heard().length;
    expect(before).toBe(1);
    for (let i = 0; i < 5; i++) {
      p.step(-1);
      await on(1 / 30);
    }
    expect(heard()).toHaveLength(before);
    p.dispose();
  });

  it('wakes the sound of a page on which nothing has been played yet, and so does a drag', async () => {
    const p = player();
    p.step(1);
    await settled();
    const woken = vi.spyOn(ctx as unknown as { resume: () => Promise<void> }, 'resume');
    p.step(1);
    expect(woken).toHaveBeenCalledTimes(1);
    p.scrub(100);
    expect(woken).toHaveBeenCalledTimes(2);
    p.dispose();
  });

  it('is not made up for later, when the mix was not ready yet and something plays by then', async () => {
    const p = player();
    p.step(1);
    p.play();
    await settled();
    await on(0.3);
    expect(insides(p).graph.isReady).toBe(true);
    expect(heard()).toHaveLength(0);
    p.dispose();
    // Of several steps before it is ready the last one is where the playhead is.
    const q = player();
    for (let i = 0; i < 4; i++) q.step(1);
    await settled();
    await on(0.2);
    expect(heard().map((n) => Math.floor(frameOf(n)))).toEqual([4]);
    q.dispose();
  });

  it('is of the file as it is by now, when that has only just come', async () => {
    const p = player();
    p.step(1);
    await on(0.2);
    p.step(1);
    await on(0.2);
    const before = drawn.length;
    // What has been drawn holds for the frames beside it as well.
    p.step(-1);
    await on(0.2);
    expect(drawn).toHaveLength(before);
    p.refreshAsset(MEDIA.id);
    p.step(1);
    await on(0.2);
    expect(drawn.length).toBeGreaterThan(before);
    p.dispose();
  });

  it('draws nothing when nobody is to hear it', async () => {
    const p = player();
    const quiet = async (): Promise<void> => {
      for (let i = 0; i < 5; i++) {
        p.step(10);
        await on(0.05);
      }
      p.scrub(20);
      await on(0.1);
      p.scrub(40);
      await on(0.1);
      p.scrub(null);
      expect(drawn).toEqual([]);
    };
    p.setStepSound(false);
    await quiet();
    p.setStepSound(true);
    p.setMuted(true);
    await quiet();
    p.shuttle(-1);
    await on(0.3);
    p.shuttle(-1);
    p.shuttle(-1);
    await on(0.3);
    expect(drawn).toEqual([]);
    p.pause();
    p.setMuted(false);
    p.setVolume(0);
    await quiet();
    // The switch is for steps and drags. Playing is heard, in whatever direction.
    p.setVolume(1);
    p.setStepSound(false);
    p.seek(600);
    p.shuttle(-1);
    await on(0.2);
    expect(drawn.length).toBeGreaterThan(0);
    p.dispose();
  });
});

describe('backwards, slowly and fast', () => {
  it('goes without a gap at -1 and -2, in pieces beyond that, and not on after a stop', async () => {
    const p = player();
    p.seek(1500);
    p.play();
    await on(0.2);
    const counted = vi.spyOn(insides(p).graph, 'count');
    const run = vi.spyOn(insides(p).pieces, 'run');
    const chase = vi.spyOn(insides(p).pieces, 'chase');
    p.shuttle(-1);
    const from = p.getFrame();
    await on(0.5);
    expect(run.mock.calls.at(-1)![2]).toBe(-1);
    expect(heard().length).toBeGreaterThan(1);
    expect(heard().every(backwards)).toBe(true);
    // What is heard now is what is seen now.
    const now = heard().find((n) => {
      const { when } = n.started!;
      return when <= ctx.currentTime && when + n.buffer!.duration > ctx.currentTime + 0.02;
    })!;
    const at = Math.round((ctx.currentTime - now.started!.when) * 48000);
    expect(now.buffer!.data[0][at] * 30).toBeCloseTo(p.getFrame(), 0);
    expect(p.getFrame()).toBeCloseTo(from - 15, 0);
    p.shuttle(-1);
    await on(0.2);
    expect(run.mock.calls.at(-1)![2]).toBe(-2);
    expect(heard().at(-1)!.playbackRate.value).toBe(2);
    expect(chase).not.toHaveBeenCalled();
    p.shuttle(-1);
    await on(0.3);
    expect(chase).toHaveBeenCalledTimes(1);
    expect(heard().at(-1)!.playbackRate.value).toBe(1);
    expect(backwards(heard().at(-1)!)).toBe(true);
    p.pause();
    const [before, blocks] = [heard().length, drawn.length];
    await on(1);
    expect([heard().length, drawn.length]).toEqual([before, blocks]);
    expect(p.soundUntil()).toBeLessThan(ctx.currentTime);
    // None of it is measured for how loud the film is.
    expect(counted.mock.calls.filter(([yes]) => yes)).toEqual([]);
    p.dispose();
  });

  it('stops at the start, and lets nothing sound past it', async () => {
    const p = player();
    p.seek(12);
    p.shuttle(-1);
    await on(1);
    expect(p.getState().playing).toBe(false);
    expect(p.getFrame()).toBe(0);
    const before = heard().length;
    await on(0.5);
    expect(heard()).toHaveLength(before);
    p.dispose();
  });

  it('begins anew when the mix is another one, and is given back when it can be heard again', async () => {
    const p = player();
    p.seek(1500);
    p.shuttle(-1);
    await on(0.4);
    const before = heard();
    const quiet = put(stage(), clip('m', 'audio', 'a1', 0, 3000, { volume: -20 }));
    p.setProject(quiet);
    await settled();
    // What had been handed over of the old mix is taken back.
    expect(before.filter((n) => n.started!.when > ctx.currentTime).every((n) => n.stopped)).toBe(true);
    expect(heard().length).toBeGreaterThan(before.length);
    p.setMuted(true);
    await on(0.1);
    const muted = drawn.length;
    await on(1);
    expect(drawn).toHaveLength(muted);
    p.setMuted(false);
    await on(0.1);
    expect(drawn.length).toBeGreaterThan(muted);
    p.dispose();
  });
});

describe('what plays forwards', () => {
  it('is the mix itself up to twice the speed, and pieces of it at their own pitch beyond that', async () => {
    const p = player();
    p.shuttle(1);
    await on(0.3);
    p.shuttle(1);
    await on(0.3);
    expect(p.getState().rate).toBe(2);
    expect(heard()).toHaveLength(0);
    const counted = vi.spyOn(insides(p).graph, 'count');
    p.shuttle(1);
    await on(0.3);
    expect(p.getState().rate).toBe(4);
    expect(heard().length).toBeGreaterThan(0);
    expect(heard().every((n) => n.playbackRate.value === 1 && !backwards(n))).toBe(true);
    expect(counted.mock.calls.every(([yes]) => !yes)).toBe(true);
    // What is played at its own speed counts for how loud the film is, and nothing else does.
    p.play(1);
    expect(counted).toHaveBeenLastCalledWith(true);
    p.play(4);
    expect(counted).toHaveBeenLastCalledWith(false);
    p.dispose();
  });

  it('does not begin its pieces anew because it is made louder or softer', async () => {
    const p = player();
    p.seek(1500);
    p.shuttle(-1);
    await on(0.3);
    const run = vi.spyOn(insides(p).pieces, 'run');
    p.setVolume(0.4);
    p.setVolume(1.2);
    expect(run).not.toHaveBeenCalled();
    p.setMuted(true);
    p.setMuted(false);
    expect(run).toHaveBeenCalledTimes(1);
    p.dispose();
  });

  it('is as loud as it was set before there was anything to be heard', async () => {
    const p = player();
    p.setVolume(0.3);
    p.step(1);
    await settled();
    const { monitor } = insides(p).graph as unknown as { monitor: FakeNode };
    expect(monitor.gain.events.map((e) => [e[0], e[1]])).toContainEqual(['target', 0.3]);
    p.dispose();
  });

  it('goes through the fader and the limiter as the project has them, with nothing played before', async () => {
    const mastered = (patch: Partial<Project['settings']>): Edit => ({ op: 'settings', patch });
    const quiet = applyEdits(film(), [mastered({ masterVolume: -12, ceiling: -3 })]);
    const p = player(quiet);
    p.step(1);
    await settled();
    const { graph } = insides(p);
    const fader = (graph.master as unknown as FakeNode).gain;
    const limiter = ctx.made.find((n) => n.kind === 'worklet') as FakeWorklet;
    expect(fader.value).toBeCloseTo(dbToGain(-12), 6);
    expect(limiter.options.processorOptions).toEqual({ limiter: true, ceilingDb: -3 });
    // At rest a change is there at once, for the next step.
    const louder = applyEdits(quiet, [mastered({ masterVolume: -6, limiter: false })]);
    p.setProject(louder);
    expect(fader.value).toBeCloseTo(dbToGain(-6), 6);
    expect(limiter.told.at(-1)).toEqual({ limiter: false, ceilingDb: -3 });
    // In the middle of what goes backwards or is dragged through it glides there.
    p.seek(1500);
    p.shuttle(-1);
    await on(0.3);
    p.setProject(applyEdits(louder, [mastered({ masterVolume: -3 })]));
    expect(fader.events.at(-1)!.slice(0, 2)).toEqual(['target', Math.fround(dbToGain(-3))]);
    p.pause();
    p.scrub(1000);
    p.setProject(applyEdits(louder, [mastered({ masterVolume: 2 })]));
    expect(fader.events.at(-1)!.slice(0, 2)).toEqual(['target', Math.fround(dbToGain(2))]);
    p.dispose();
  });

  it('is on the meter while it plays or is dragged through, and the meter is empty at rest', async () => {
    const p = player();
    p.step(1);
    await settled();
    vi.spyOn(insides(p).graph, 'masterLevels').mockReturnValue([0.5, 0.4]);
    expect(p.levels().master).toEqual([0, 0]);
    p.scrub(100);
    expect(p.levels().master).toEqual([0.5, 0.4]);
    p.scrub(null);
    expect(p.levels().master).toEqual([0, 0]);
    p.play();
    expect(p.levels().master).toEqual([0.5, 0.4]);
    p.dispose();
  });
});

describe('the playhead that is dragged', () => {
  it('holds what plays, is heard while it moves, and lets go on from where it is', async () => {
    const p = player();
    p.play();
    await on(0.2);
    const start = vi.spyOn(insides(p).graph, 'start');
    const frames: number[] = [];
    for (let i = 0; i < 20; i++) {
      frames.push(300 + i * 5);
      p.scrub(300 + i * 5);
      await on(1 / 30);
    }
    expect(start).not.toHaveBeenCalled();
    expect(p.getState()).toMatchObject({ playing: false, scrubbing: true });
    // Two thirds of a second of pieces of 80 ms, each from where the hand was.
    const pieces = heard();
    expect(pieces.length).toBeGreaterThanOrEqual(6);
    expect(pieces.length).toBeLessThanOrEqual(10);
    for (const n of pieces) expect(frames).toContain(Math.round(n.buffer!.data[0][2000] * 30 - 1.25));
    // It rests: nothing.
    await on(0.2);
    const rested = heard().length;
    await on(0.5);
    expect(heard()).toHaveLength(rested);
    p.scrub(null);
    expect(p.getState()).toMatchObject({ playing: true, scrubbing: false, rate: 1 });
    expect(start).toHaveBeenCalledTimes(1);
    p.dispose();
  });

  it('is not heard while it is only pressed, and holds what plays from the press on', async () => {
    const p = player();
    p.play();
    await on(0.2);
    p.scrub(300, { pressed: true });
    await on(0.3);
    expect(p.getState()).toMatchObject({ playing: false, scrubbing: true });
    expect(p.getFrame()).toBe(300);
    expect(heard()).toHaveLength(0);
    p.scrub(null);
    expect(p.getState().playing).toBe(true);
    p.pause();
    // The same once more, and then it moves.
    p.scrub(400, { pressed: true });
    await on(0.1);
    expect(heard()).toHaveLength(0);
    p.scrub(420);
    await on(0.1);
    expect(heard().length).toBeGreaterThan(0);
    p.dispose();
  });

  it('is over when what is marked is played, or what is around it', async () => {
    const p = player();
    p.setRange({ in: 90, out: 200 });
    for (const play of [() => p.playRange(), () => p.playAround(), () => p.shuttle(1)]) {
      p.scrub(100);
      p.scrub(130);
      await on(0.1);
      play();
      expect(p.getState()).toMatchObject({ playing: true, scrubbing: false });
      await on(0.1);
      const before = heard().length;
      p.scrub(260);
      await on(0.2);
      expect(heard()).toHaveLength(before);
      p.scrub(null);
      p.pause();
    }
    p.dispose();
  });

  it('does not begin to play when it is let go of, once playing was stopped meanwhile', async () => {
    const p = player();
    p.play();
    await on(0.1);
    p.scrub(300);
    p.toggle();
    expect(p.getState()).toMatchObject({ playing: true, scrubbing: false });
    p.toggle();
    p.scrub(null);
    expect(p.getState().playing).toBe(false);
    // Stopped with K, while it is only waiting for the drag to end.
    p.play();
    p.scrub(400);
    p.scrub(420);
    p.pause();
    expect(p.getState()).toMatchObject({ playing: false, scrubbing: true });
    p.scrub(null);
    expect(p.getState()).toMatchObject({ playing: false, scrubbing: false });
    expect(p.getFrame()).toBe(420);
    p.dispose();
  });

  it('is left at rest where it was at rest', async () => {
    const p = player();
    p.scrub(100);
    await on(0.1);
    p.scrub(null);
    expect(p.getState()).toMatchObject({ playing: false, scrubbing: false });
    expect(p.getFrame()).toBe(100);
    p.scrub(null);
    expect(p.getState().playing).toBe(false);
    // Nobody listens to where the playhead is put after that.
    const before = heard().length;
    for (const frame of [200, 230, 260]) {
      p.seek(frame);
      await on(0.1);
    }
    expect(heard()).toHaveLength(before);
    p.dispose();
  });

  it('is not heard beside what is played while it is held, nor after that', async () => {
    const p = player();
    p.scrub(100);
    p.scrub(130);
    await on(0.1);
    p.toggle();
    expect(p.getState()).toMatchObject({ playing: true, scrubbing: false });
    await on(0.1);
    const before = heard().length;
    p.scrub(200);
    await on(0.1);
    p.scrub(260);
    await on(0.3);
    expect(heard()).toHaveLength(before);
    expect(p.getState()).toMatchObject({ playing: true, scrubbing: false });
    p.scrub(null);
    expect(p.getState().playing).toBe(true);
    p.pause();
    // The next drag is one of its own.
    p.scrub(300);
    expect(p.getState().scrubbing).toBe(true);
    await on(0.1);
    expect(heard().length).toBeGreaterThan(before);
    p.dispose();
  });
});

describe('a key that is held to creep', () => {
  it('goes one frame when it is tapped', async () => {
    const p = player();
    p.seek(100);
    p.creep(1);
    await on(0.15);
    p.creep(0);
    await on(0.5);
    expect(p.getFrame()).toBe(101);
    p.creep(-1);
    p.creep(0);
    await on(0.5);
    expect(p.getFrame()).toBe(100);
    expect(p.getState().playing).toBe(false);
    p.dispose();
  });

  it('goes on at a quarter of the speed, and stops on the frame that is seen', async () => {
    const p = player();
    for (const dir of [1, -1] as const) {
      p.seek(100);
      let seen = -1;
      const off = p.onFrame((f) => (seen = Math.floor(f + 1e-6)));
      p.creep(dir);
      await on(1.25);
      expect(p.getState()).toMatchObject({ playing: true, rate: dir * 0.25 });
      expect(heard().at(-1)!.playbackRate.value).toBe(0.25);
      // The clock has gone on since the picture was drawn: the stop does not go on to a frame nobody saw.
      ctx.currentTime += 0.12;
      const last = seen;
      p.creep(0);
      expect(p.getState().playing).toBe(false);
      expect(p.getFrame()).toBe(last);
      // One second at 30 frames a second, a quarter as fast, and the one step.
      expect(Math.abs(p.getFrame() - (100 + dir * 8.5))).toBeLessThanOrEqual(1);
      off();
    }
    p.dispose();
  });

  it('stays where it is when it is stopped before anything of it was drawn', () => {
    const p = player();
    p.seek(100);
    p.play(0.25);
    p.pause();
    expect(p.getFrame()).toBe(100);
    p.dispose();
  });

  it('does not come round from the other end, and gives way to what is played', async () => {
    const p = player();
    p.seek(1);
    p.creep(-1);
    await on(0.6);
    expect(p.getState().playing).toBe(false);
    expect(p.getFrame()).toBe(0);
    p.creep(0);
    p.seek(100);
    p.creep(1);
    p.play();
    await on(0.6);
    expect(p.getState().rate).toBe(1);
    // Not what is stopped by letting go of the key.
    p.creep(0);
    expect(p.getState().playing).toBe(true);
    p.dispose();
  });

  it('ends on the last frame of a file, and does not begin it again', async () => {
    const p = player(put(stage(), clip('m', 'audio', 'a1', 0, 30)), { stays: true });
    p.seek(28);
    p.creep(1);
    await on(1);
    expect(p.getFrame()).toBe(29);
    expect(p.getState().playing).toBe(false);
    p.dispose();
  });
});

describe('the files that are held open', () => {
  it('are let go of, picture and sound, but for the one that is looked at', () => {
    const p = player();
    p.play();
    p.pause();
    vi.spyOn(p.library, 'held').mockReturnValue(['a', 'b', 'c']);
    const gone: string[] = [];
    vi.spyOn(insides(p).graph, 'forget').mockImplementation((id) => void gone.push(`sound of ${id}`));
    (p as unknown as { sources: { release: (id: string) => void } }).sources.release = (id) =>
      void gone.push(`picture of ${id}`);
    p.releaseFiles('b');
    expect(gone).toEqual(['sound of a', 'picture of a', 'sound of c', 'picture of c']);
    gone.length = 0;
    p.releaseFiles();
    expect(gone).toHaveLength(6);
    p.dispose();
  });
});
