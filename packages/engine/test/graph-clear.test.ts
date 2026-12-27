/**
 * Clear voice in the mixer: whatever is done with a clip, its sound is that of a file from which the
 * noise is gone, sample by sample, in a preview from any place and in an export in any chunks. On the
 * stand-in context of `fake-audio.ts`, with a made-up recording (`recording.ts`).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyEdits, splitClips } from '@tandem/core';
import type { Clip, ID, Project } from '@tandem/core';
import { MEDIA, clip, make, put, stage } from '../../core/test/compound-helpers';
import { Cleaner } from '../src/audio/clean';
import { AudioGraph, AudioRuns, type Session } from '../src/audio/graph';
import { type NoisePrint, noisesIn, quietOf } from '../src/audio/noise';
import { Sound } from '../src/audio/sound';
import type { Listener } from '../src/audio/speech';
import { BLOCK, FakeBuffer, FakeContext, fakeLibrary, heardOn } from './fake-audio';
import { add, hum, noise, talk } from './recording';

const RATE = 48000;
const SECONDS = 12;
const STRENGTH = 60;

let recorded: Float32Array;
let cleaned: Float32Array;
let print: NoisePrint;
beforeAll(() => {
  const own = talk(SECONDS, 5, RATE);
  recorded = add(own.sound, hum(own.sound.length, RATE, 50, 0.02), noise(own.sound.length, 3, 0.01));
  const { places } = quietOf(own.spans, 0, SECONDS);
  const all = places.flatMap((quiet) =>
    noisesIn(
      quiet,
      quiet.map(([a, b]) => [recorded.subarray(a * RATE, b * RATE)]),
      RATE,
    ),
  );
  print = { rate: RATE, channels: 1, places: all, guessed: false };
  cleaned = new Float32Array(recorded.length);
  const cleaner = new Cleaner(print, STRENGTH, 0, recorded.length);
  cleaner.push(0, [recorded]);
  cleaner.finish();
  for (let got = cleaner.take(); got; got = cleaner.take())
    cleaned.set(got.data[0].subarray(0, recorded.length - got.first), got.first);
});

/** What the file sounds like. */
let file: Float32Array;
/** Every read of it, in seconds. */
let asked: [from: number, to: number][] = [];
beforeEach(() => {
  asked = [];
  file = recorded;
  vi.spyOn(Sound.prototype, 'buffers').mockImplementation(async function* (from = 0, to = SECONDS) {
    asked.push([from, to]);
    for (let i = Math.max(0, Math.floor(from * RATE) - (Math.floor(from * RATE) % BLOCK)); ; i += BLOCK) {
      if (i >= file.length || i / RATE >= to) return;
      const buffer = new FakeBuffer(1, Math.min(BLOCK, file.length - i), RATE);
      buffer.data[0].set(file.subarray(i, i + BLOCK));
      yield {
        buffer: buffer as unknown as AudioBuffer,
        timestamp: i / RATE,
        duration: buffer.duration,
      };
    }
  });
  vi.stubGlobal(
    'AudioBuffer',
    class {
      constructor(o: { numberOfChannels: number; length: number; sampleRate: number }) {
        return new FakeBuffer(o.numberOfChannels, o.length, o.sampleRate);
      }
    },
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const session = (from: number, to = 30): Session => ({ startSec: from, t0: 0, rate: 1, endSec: to });
const knows = (known: NoisePrint | null): Listener & { print: ReturnType<typeof vi.fn> } => ({
  version: 1,
  of: () => [],
  print: vi.fn(() => known),
});

type Heard = Map<number, number>;

/** What an export hears of `project`, in chunks of so many seconds that begin at `from`. */
async function exported(project: Project, { from = 0, to = 12, chunk = 60 } = {}): Promise<Heard> {
  const runs = new AudioRuns(to);
  runs.lookBack = 0.5;
  const out: Heard = new Map();
  for (let at = from; at < to; at += chunk) {
    const ctx = new FakeContext(RATE);
    const graph = new AudioGraph(ctx.real, fakeLibrary([MEDIA.id], RATE), false, runs);
    graph.hearing = knows(print);
    const pre = Math.min(at, 0.5);
    graph.start(project, session(at - pre, Math.min(to, at + chunk)));
    await graph.pump();
    // What lies before the chunk is only there for filters to settle.
    for (const [n, s] of heardOn(ctx)) if (n >= pre * RATE) out.set(n + Math.round((at - pre) * RATE), s);
  }
  runs.dispose();
  return out;
}

/** A preview that plays `project` from `from` seconds on, with all of it scheduled. */
async function previewed(project: Project, from: number, hearing: Listener = knows(print)) {
  const ctx = new FakeContext(RATE);
  const graph = new AudioGraph(ctx.real, fakeLibrary([MEDIA.id], RATE), true);
  graph.hearing = hearing;
  graph.start(project, session(from));
  void graph.pump(1000);
  await settled(graph);
  const heard: Heard = new Map();
  for (const [n, s] of heardOn(ctx)) heard.set(n + Math.round(from * RATE), s);
  return { graph, heard, ctx };
}

const settled = (graph: AudioGraph): Promise<void> =>
  vi.waitFor(
    () => {
      const { voices } = graph as unknown as { voices: Map<string, { done: boolean; feeding: boolean }> };
      expect(voices.size).toBeGreaterThan(0);
      expect([...voices.values()].every((v) => v.done && !v.feeding)).toBe(true);
    },
    { timeout: 20000 },
  );

/** Eight seconds of the file from a second into it, on the timeline from second 1 on, with `change`. */
const film = (change: Partial<Clip> = {}): Project =>
  put(stage({}), clip('x', 'audio', 'a1', 30, 240, { sourceIn: 1, clearVoice: STRENGTH, ...change }));

/** The same project without Clear voice, for a file that has no noise to begin with. */
const plain = (p: Project): Project => {
  const without = (clips: Record<ID, Clip>): Record<ID, Clip> =>
    Object.fromEntries(Object.entries(clips).map(([id, c]) => [id, { ...c, clearVoice: 0 }]));
  const sequences = Object.fromEntries(
    Object.entries(p.sequences ?? {}).map(([id, s]) => [id, { ...s, clips: without(s.clips) }]),
  );
  return { ...p, clips: without(p.clips), sequences };
};

/**
 * How many samples two sounds have in common, all of which have to be the same ones. Where the mixer
 * converts a clip's speed, two chunks of an export differ in the last digit, with Clear voice or without.
 */
function same(a: Heard, b: Heard, from = -Infinity, to = Infinity): number {
  let count = 0;
  for (const [n, s] of b) {
    if (n < from || n >= to) continue;
    if (!(Math.abs(a.get(n)! - s) < 1e-7)) expect(`sample ${n}: ${a.get(n)}`).toBe(`sample ${n}: ${s}`);
    count++;
  }
  return count;
}

const RAMP = [
  { m: 2, v: 0.5 },
  { m: 6, v: 2 },
];

describe('Clear voice in the mixer', () => {
  it('plays a clip as if its file had no noise, wherever it begins to play', async () => {
    const p = film();
    const { heard } = await previewed(p, 0);
    expect(heard.size).toBe(8 * RATE);
    for (let n = 0; n < heard.size; n += 777) expect(heard.get(RATE + n)).toBe(cleaned[RATE + n]);
    for (const from of [1.4, 5.0333, 8.7]) {
      const late = await previewed(p, from);
      expect(same(heard, late.heard)).toBeGreaterThan((9 - from) * RATE - 2);
    }
    // It is read from a little before the place on, and not from the beginning of the file.
    expect(asked.at(-1)![0]).toBeGreaterThan(8.7 - 1);
  });

  for (const [what, change] of [
    ['at normal speed', {}],
    ['at another speed', { speed: 1.25, sourceIn: 0.5 }],
    ['at another speed with its pitch kept', { speed: 1.25, keepPitch: true, sourceIn: 0.5 }],
    ['on a ramp', { ramp: RAMP }],
    ['backwards', { reverse: true }],
    ['backwards with its pitch kept', { reverse: true, speed: 0.8, keepPitch: true }],
  ] as [string, Partial<Clip>][])
    it(`is the same in a preview and in an export in chunks, ${what}`, async () => {
      const p = film(change);
      const whole = await exported(p);
      file = cleaned;
      const should = await exported(plain(p));
      file = recorded;
      expect(whole.size).toBeGreaterThan(7 * RATE);
      expect(same(whole, should)).toBe(whole.size);
      expect(same(whole, await exported(p, { chunk: 4 }))).toBe(whole.size);
      // At another speed alone a preview leaves the reading between the samples to the context.
      if (change.speed && !change.keepPitch) return;
      const { heard } = await previewed(p, 3.1);
      expect(same(whole, heard)).toBeGreaterThan(5.8 * RATE);
    });

  it('goes on over a cut, and into a compound clip', async () => {
    const p = film();
    const whole = await exported(p);
    const cut = applyEdits(p, splitClips(p, ['x'], 121).edits);
    expect(Object.keys(cut.clips)).toHaveLength(2);
    expect(same(whole, await exported(cut))).toBe(whole.size);
    expect(same(whole, (await previewed(cut, 0)).heard)).toBe(whole.size);
    const inside = make(p, ['x']).q;
    expect(same(whole, await exported(inside))).toBe(whole.size);
    expect(same(whole, (await previewed(inside, 2)).heard)).toBeGreaterThan(6.9 * RATE);
  });

  it('plays the file as it is until the noise is known, and says when to begin again', async () => {
    const p = film();
    let known: NoisePrint | null = null;
    const hearing: Listener = { version: 0, of: () => [], print: () => known };
    const { graph, heard } = await previewed(p, 0, hearing);
    expect(heard.get(RATE + 5000)).toBe(recorded[RATE + 5000]);
    expect(graph.listened()).toBe(false);
    known = print;
    expect(graph.listened()).toBe(true);
    graph.start(p, session(0));
    void graph.pump(1000);
    await settled(graph);
    expect(graph.listened()).toBe(false);
  });

  it('asks again for the noise of a file that was not there yet, and begins again when it is known', async () => {
    const none: NoisePrint = { rate: 0, channels: 0, places: [], guessed: false };
    let known: NoisePrint | null = null;
    const hearing = { ...knows(null), print: vi.fn(() => known ?? none), noiseUnheard: () => !known };
    const { graph, heard } = await previewed(film(), 0, hearing);
    expect(heard.get(RATE + 5000)).toBe(recorded[RATE + 5000]);
    expect(graph.listened()).toBe(false);
    hearing.print.mockClear();
    await graph.pump();
    expect(hearing.print).toHaveBeenCalledWith(MEDIA.id);
    known = print;
    expect(graph.listened()).toBe(true);
  });

  it('plays a file without a noise to be found as it is, and does not wait for one', async () => {
    const none: NoisePrint = { rate: 0, channels: 0, places: [], guessed: false };
    const { graph, heard } = await previewed(film(), 0, knows(none));
    expect(heard.get(RATE + 5000)).toBe(recorded[RATE + 5000]);
    expect(graph.listened()).toBe(false);
  });

  it('asks for the noise of what comes later when it begins, and of nothing without Clear voice', async () => {
    const late = put(film(), clip('y', 'audio', 'a1', 20000, 60, { assetId: 'other', clearVoice: 20 }));
    const p = { ...late, assets: { ...late.assets, other: { ...late.assets[MEDIA.id], id: 'other' } } };
    const hearing = knows(null);
    const graph = new AudioGraph(new FakeContext(RATE).real, fakeLibrary([MEDIA.id], RATE), true);
    graph.hearing = hearing;
    graph.start(p, session(0));
    expect(hearing.print.mock.calls.map(([id]) => id).sort()).toEqual([MEDIA.id, 'other'].sort());
    hearing.print.mockClear();
    graph.start(plain(p), session(0));
    expect(hearing.print).not.toHaveBeenCalled();
  });

  it('is begun anew for another strength, and not for another volume', async () => {
    const p = film();
    const { graph } = await previewed(p, 0);
    const patch = (change: Partial<Clip>): Project =>
      applyEdits(p, [{ op: 'updateClip', id: 'x', patch: change }]);
    expect(graph.update(patch({ volume: -6 }))).toBe(false);
    expect(graph.update(patch({ clearVoice: 20 }))).toBe(true);
  });
});
