/**
 * The sound of a project from before there were compound clips. The project is the one that the
 * code of that time wrote, with its sound clips faded, animated, reversed, sped up and ramped, and
 * its tracks set. What a mixer schedules for it is held against what the mixer of that time did,
 * which is stored beside this file: at one moment after the other which place of its file each clip
 * plays, how loud and where between left and right, the samples it begins and ends on, and all that
 * its sound goes through. None of it is a browser's: see `fake-audio.ts`.
 *
 * One thing has changed since, and is held against what is drawn instead: a pan that moves went on
 * from wherever playing began then, so that it was heard at other places than the clip's keyframes say.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  DEFAULT_COMPRESSOR,
  DEFAULT_EQ,
  animated,
  applyEdits,
  makeClip,
  parseProjectFile,
  type Clip,
  type Edit,
  type Project,
} from '@tandem/core';
import { AudioGraph } from '../src/audio/graph';
import { Sound } from '../src/audio/sound';
import {
  FakeBuffer,
  FakeContext,
  countingSound,
  curveOf,
  fakeLibrary,
  wayOut,
  type FakeNode,
} from './fake-audio';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');

const RATE = 48000;
/** How long the film of the project is, and how much of the timeline is played (seconds). */
const FILM = 12.5;
const PLAYED = 11;
/** From one moment that is looked at to the next: about a third of a second, and never on a frame. */
const STEP = 0.3217;

/** What one clip gives a mix. */
interface Heard {
  /** How its own gain takes sound of one channel, then the nodes after its own pan, each with what it is set to. */
  through: string[];
  /** The output samples between which it sounds, stretch by stretch: the first, and the first that is not. */
  stretches: [number, number][];
  /** At each moment at which it sounds: which one, the sample of the file that plays, the level, the pan. */
  moments: [moment: number, place: number, level: number, pan: number][];
}

/** The recorded project, its sound clips played in every way and its sound tracks set. */
function project(): Project {
  const p = parseProjectFile(
    (JSON.parse(read('../../core/test/fixtures/before-sequences.json')) as { file: string }).file,
  )!;
  const audio = Object.values(p.tracks)
    .filter((t) => t.kind === 'audio')
    .sort((a, b) => a.order - b.order);
  const on = (n: number): Clip[] =>
    Object.values(p.clips)
      .filter((c) => c.trackId === audio[n].id)
      .sort((a, b) => a.start - b.start);
  const clip = (c: Clip, patch: Partial<Clip>): Edit => ({ op: 'updateClip', id: c.id, patch });
  const linear = (t: number, v: number) => ({ t, v, e: 'linear' as const });
  // Two on the first track, which meet at a cut, and one on each of the next two.
  const [[one, two], [three], [four]] = [on(0), on(1), on(2)];
  return applyEdits(p, [
    clip(one, { fadeIn: 12, volume: -3 }),
    clip(two, { fadeOut: 20, keyframes: { volume: [linear(0, 0), linear(40, -18), linear(70, 3)] } }),
    clip(three, { reverse: true, pan: -0.4 }),
    clip(four, { speed: 2, keyframes: { pan: [linear(0, -1), linear(120, 1)] } }),
    // The fourth has none: a clip of its own on a speed ramp, and one that is switched off.
    {
      op: 'addClip',
      clip: makeClip('audio', audio[3].id, {
        id: 'ramp',
        assetId: 'take',
        start: 190,
        duration: 120,
        sourceIn: 2,
        ramp: [
          { m: 2, v: 0.5 },
          { m: 5, v: 2 },
        ] as Clip['ramp'],
      }),
    },
    {
      op: 'addClip',
      clip: makeClip('audio', audio[3].id, { id: 'off', assetId: 'take', start: 20, enabled: false }),
    },
    {
      op: 'updateTrack',
      id: audio[0].id,
      patch: { volume: -2, eq: { ...DEFAULT_EQ, enabled: true, low: 3, mid: -2, high: 1.5 } },
    },
    {
      op: 'updateTrack',
      id: audio[1].id,
      patch: {
        eq: { ...DEFAULT_EQ, enabled: true, low: -4, high: 2 },
        compressor: { ...DEFAULT_COMPRESSOR, enabled: true, makeup: 4 },
      },
    },
    { op: 'updateTrack', id: audio[2].id, patch: { volume: 1, pan: 0.25 } },
  ]);
}

/** What a node is set to, where that matters to the sound: of the numbers it holds, those of its kind. */
function described(n: FakeNode): string {
  const set = {
    gain: [n.gain],
    panner: [n.pan],
    biquad: [n.frequency, n.gain, n.Q],
    compressor: [n.threshold, n.ratio, n.attack, n.release, n.knee],
  }[n.kind as string];
  const kind = n.type ? `${n.type} ${n.kind}` : n.kind;
  return [kind, ...(set ?? []).map((param) => Number(param.value.toFixed(6)))].join(' ');
}

/** The sample of the file that `source` plays at `time`, as `countingSound` numbers them; null when it plays none. */
function placeAt(source: FakeNode, time: number): number | null {
  const { when, offset, duration } = source.started!;
  const { sampleRate, data } = source.buffer!;
  const into = (time - when) * source.playbackRate.value;
  if (into < 0 || into >= duration!) return null;
  const at = (offset + into) * sampleRate;
  const i = Math.floor(at);
  const [a, b] = [data[0][i], data[0][Math.min(i + 1, data[0].length - 1)]];
  return a + (b - a) * (at - i);
}

/**
 * All that `ctx` plays, clip by clip, in the order in which they begin. `ways` has, for what the
 * buffers of each play into, the way out from the clip's own gain on.
 */
function heard(ctx: FakeContext, ways: Map<FakeNode, FakeNode[]>): Heard[] {
  const sample = (time: number): number => Math.round(time * RATE);
  return [...ways]
    .map(([into, [gain, pan, ...rest]]) => {
      const sources = ctx.playing().filter((s) => s.outs.has(into));
      const stretches: Heard['stretches'] = [];
      for (const { started, playbackRate } of sources) {
        const { when, duration } = started!;
        // A preview has a few milliseconds more, in which it goes down (see `graph-soft.test.ts`).
        const end = Math.min(PLAYED, when + duration! / playbackRate.value);
        const [from, to] = [sample(when), sample(end)];
        const last = stretches.at(-1);
        // What a stretched buffer ends on and the next begins on may be one sample apart.
        if (last && from - last[1] <= 1) last[1] = to;
        else stretches.push([from, to]);
      }
      const [own, side] = [curveOf(gain.gain), curveOf(pan.pan)];
      // The door in front of it, in a preview, is open for as long as it plays.
      const door = into === gain ? () => 1 : curveOf(into.gain);
      const level = (time: number): number => own(time) * door(time);
      const moments: Heard['moments'] = [];
      for (let k = 0; k * STEP < PLAYED; k++) {
        const place = sources.map((s) => placeAt(s, k * STEP)).find((at) => at !== null);
        if (place != null)
          moments.push([k, place, level(k * STEP), side(k * STEP)].map((v) => Number(v.toFixed(4))) as never);
      }
      const mixed = `${gain.channelCount} ${gain.channelCountMode} ${gain.channelInterpretation}`;
      return { through: [mixed, ...rest.map(described)], stretches, moments };
    })
    .sort((a, b) => a.stretches[0][0] - b.stretches[0][0] || (a.through.join() < b.through.join() ? -1 : 1));
}

beforeEach(() => {
  vi.stubGlobal(
    'AudioBuffer',
    class extends FakeBuffer {
      constructor(o: AudioBufferOptions) {
        super(o.numberOfChannels!, o.length, o.sampleRate);
      }
    },
  );
  vi.spyOn(Sound.prototype, 'buffers').mockImplementation(countingSound(RATE, FILM));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The project as a render plays it, in one go, or as a preview does, look after look. */
async function played(realtime: boolean): Promise<Heard[]> {
  if (realtime) vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  const ctx = new FakeContext(RATE);
  // Played from the first frame at the context's time 0.
  ctx.currentTime = 0;
  const graph = new AudioGraph(ctx.real, fakeLibrary(['take'], RATE), realtime);
  const problems: unknown[] = [];
  graph.onProblem = (id, problem) => problems.push([id, problem]);
  graph.start(project(), { startSec: 0, t0: 0, rate: 1, endSec: PLAYED });
  const ways = new Map<FakeNode, FakeNode[]>();
  for (let look = 0; look === 0 || (realtime && ctx.currentTime < PLAYED); look++) {
    const looked = graph.pump();
    // A preview's voices go on by themselves, as the time of the page and of the context goes on.
    if (realtime) await vi.advanceTimersByTimeAsync(100);
    else await looked;
    // Taken while it plays: a preview takes apart what is over.
    for (const { outs } of ctx.playing())
      for (const into of outs)
        if (!ways.has(into))
          // Without the volume at which somebody listens to a preview: the master did that then.
          ways.set(
            into,
            wayOut(into)
              .slice(realtime ? 1 : 0)
              .filter((n) => (n as unknown) !== graph.monitor),
          );
    ctx.currentTime += 0.1;
  }
  expect(problems).toEqual([]);
  const out = heard(ctx, ways);
  graph.dispose();
  return out;
}

it.each([
  ['a render', false],
  ['a preview', true],
])('a project from before there were compound clips sounds in %s as it did', async (_name, realtime) => {
  const now = await played(realtime);
  const then = JSON.parse(read('./fixtures/before-sequences-sound.json')) as Heard[];
  const { clips, settings } = project();
  const moving = Object.values(clips).find((c) => c.keyframes.pan)!;
  const frame = (sec: number): number => (sec * settings.fpsNum) / settings.fpsDen - moving.start;
  expect(now.map((h) => h.through)).toEqual(then.map((h) => h.through));
  for (const [i, { stretches, moments }] of now.entries()) {
    expect(stretches.length, `clip ${i}`).toBe(then[i].stretches.length);
    for (const [j, ends] of stretches.entries())
      for (const k of [0, 1])
        expect(Math.abs(ends[k] - then[i].stretches[j][k]), `clip ${i}`).toBeLessThan(2);
    expect(moments.map(([k]) => k)).toEqual(then[i].moments.map(([k]) => k));
    const moves = new Set(then[i].moments.map(([, , , pan]) => pan)).size > 1;
    for (const [n, [k, place, level, pan]] of moments.entries()) {
      const [, wasPlace, wasLevel, wasPan] = then[i].moments[n];
      expect(place, `clip ${i} at ${k}`).toBeCloseTo(wasPlace, 0);
      expect(level, `clip ${i} at ${k}`).toBeCloseTo(wasLevel, 3);
      const drawn = moves ? animated(moving, 'pan', frame(k * STEP), moving.pan) : wasPan;
      expect(pan, `clip ${i} at ${k}`).toBeCloseTo(drawn, 3);
    }
  }
});
