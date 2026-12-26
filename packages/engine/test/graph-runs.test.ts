/**
 * The mixer's graph for compound clips that continue one another, the pieces of one that was cut:
 * one copy of the tracks inside and one voice for each clip for all of them, and each piece heard
 * over its own frames. On the stand-in context of `fake-audio.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_COMPRESSOR,
  DEFAULT_EQ,
  applyEdits,
  audioPlan,
  dbToGain,
  deleteClips,
  framesToSeconds,
  placeClips,
  rollEdit,
  slipClips,
  splitClips,
  viewOf,
} from '@tandem/core';
import type { Clip, Edit, ID, Project } from '@tandem/core';
import { MEDIA, clip, make, put, stage } from '../../core/test/compound-helpers';
import { AudioGraph, AudioRuns, type AudioProblem, type Session } from '../src/audio/graph';
import { Sound, type SoundTrouble } from '../src/audio/sound';
import {
  FakeBuffer,
  FakeContext,
  countingSound,
  curveOf,
  fakeLibrary,
  standing,
  valueAt,
  type FakeNode,
  type FakeParam,
} from './fake-audio';

const RATE = 48000;
const NTSC = { fpsNum: 30000, fpsDen: 1001 };

beforeEach(() => {
  vi.spyOn(Sound.prototype, 'buffers').mockImplementation(countingSound(RATE, MEDIA.duration));
  // What the mixer makes the buffers of a retimed voice's stream of.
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

const session = (from = 0, to = 60, rate = 1): Session => ({ startSec: from, t0: 0, rate, endSec: to });
const apply = (p: Project, edits: Edit[]): Project => applyEdits(p, edits);
const patch = (p: Project, id: ID, change: Partial<Clip>): Project =>
  apply(p, [{ op: 'updateClip', id, patch: change }]);

/** What the mixer keeps, by the keys of the plan: its own maps, read from outside for these tests. */
interface Kept {
  tracks: Map<string, Record<string, FakeNode | null | string | boolean>>;
  sends: Map<string, { gain: FakeNode; pan: FakeNode }>;
  voices: Map<
    string,
    { gain: FakeNode; pan: FakeNode; sources: Set<FakeNode>; done: boolean; feeding: boolean }
  >;
}
const kept = (graph: AudioGraph): Kept => graph as unknown as Kept;

interface Mix {
  ctx: FakeContext;
  graph: AudioGraph;
  problems: [AudioProblem, number][];
}

/**
 * A mixer for an export, with `project` scheduled over `[from, to)` seconds of its timeline, on a
 * context at `rate` with the file's sound at `file`.
 */
async function mixed(
  project: Project,
  o: { from?: number; to?: number; runs?: AudioRuns; rate?: number; file?: number; have?: string[] } = {},
): Promise<Mix> {
  const ctx = new FakeContext(o.rate ?? RATE);
  const library = fakeLibrary(o.have ?? [MEDIA.id], o.file ?? o.rate ?? RATE);
  const graph = new AudioGraph(ctx.real, library, false, o.runs ?? null);
  const problems: [AudioProblem, number][] = [];
  graph.onProblem = (problem, until) => problems.push([problem, until]);
  graph.start(project, session(o.from, o.to));
  await graph.pump();
  return { ctx, graph, problems };
}

/** A mixer for a preview that plays `project` from `from` seconds, with everything scheduled. */
async function previewed(project: Project, from: number): Promise<Mix> {
  const ctx = new FakeContext(RATE);
  const graph = new AudioGraph(ctx.real, fakeLibrary([MEDIA.id], RATE), true);
  const problems: [AudioProblem, number][] = [];
  graph.onProblem = (problem, until) => problems.push([problem, until]);
  graph.start(project, session(from));
  // So far ahead that no voice waits for the clock, which stands still here.
  void graph.pump(1000);
  await settled(graph);
  return { ctx, graph, problems };
}

/** Every voice of a preview has scheduled all it has. */
const settled = (graph: AudioGraph): Promise<void> =>
  vi.waitFor(() => {
    const voices = [...kept(graph).voices.values()];
    expect(voices.length).toBeGreaterThan(0);
    expect(voices.every((v) => v.done && !v.feeding)).toBe(true);
  });

/**
 * Three sound clips made into the compound clip `C`: `x` over frames 100 to 160 and `y` over 160
 * to 220 (from 100 seconds into the file) on one track, `z` over 100 to 220 (from 300 seconds in)
 * on another. Inside are the two tracks `t1`, with `x` and `y`, and `t2`, with `z`; `C` lies over
 * frames 100 to 220 on `home`.
 */
function scene(init: { x?: Partial<Clip>; y?: Partial<Clip>; z?: Partial<Clip>; settings?: object } = {}) {
  const p = put(
    stage({}, init.settings),
    clip('x', 'audio', 'a1', 100, 60, init.x),
    clip('y', 'audio', 'a1', 160, 60, { sourceIn: 100, ...init.y }),
    clip('z', 'audio', 'a2', 100, 120, { sourceIn: 300, ...init.z }),
  );
  const m = make(p, ['x', 'y', 'z']);
  const C = (m.snd as Clip).id;
  const inside = viewOf(m.q, m.seq);
  const t1 = inside.clips.x.trackId;
  const t2 = inside.clips.z.trackId;
  return { p, q: m.q, C, seq: m.seq, t1, t2, home: m.q.clips[C].trackId };
}

/**
 * `q` with the compound clip `id` cut at each of `frames`, by the operation an editor cuts with.
 * `ids` are the pieces from first to last: the first keeps the id, the others have new ones.
 */
function pieces(q: Project, id: ID, frames: number[]): { cut: Project; ids: ID[] } {
  let cut = q;
  const ids = [id];
  for (const frame of frames) {
    const r = splitClips(cut, [ids[ids.length - 1]], frame);
    expect(r.created.length).toBe(1);
    cut = apply(cut, r.edits);
    ids.push(r.created[0]);
  }
  return { cut, ids };
}

/** Everything a mix was told to play: for each source whose voice it is, when it plays which samples at what speed. */
function scheduled(m: Mix): string[] {
  const whose = new Map<FakeNode, string>();
  for (const [key, v] of kept(m.graph).voices) whose.set(v.gain, key);
  return m.ctx.made
    .filter((n) => n.kind === 'source' && n.started)
    .map((n) => {
      const { when, offset, duration } = n.started!;
      const data = n.buffer!.data[0];
      let sum = 0;
      for (let i = 0; i < data.length; i++) sum += data[i] * ((i % 7) + 1);
      const voice = whose.get([...n.outs][0]);
      return `${voice} at ${when} from ${offset} for ${duration} x${n.playbackRate.value} of ${data.length} at ${n.buffer!.sampleRate}: ${sum}`;
    })
    .sort();
}

const PARAMS = ['gain', 'pan', 'frequency', 'Q', 'threshold', 'ratio', 'attack', 'release', 'knee'] as const;

/**
 * Everything inside the compound clip `key` as the mixer built it: what was written to every
 * parameter of its voices and of the tracks inside, and what each of those nodes is.
 */
function insideOf(m: Mix, key: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of kept(m.graph).voices)
    if (k.startsWith(`${key}/`)) out[`voice ${k}`] = [v.gain.gain.events, v.pan.pan.events];
  for (const [k, n] of kept(m.graph).tracks) {
    if (!k.startsWith(`${key}/`)) continue;
    for (const [name, node] of Object.entries(n)) {
      if (!node || typeof node !== 'object') out[`track ${k} ${name}`] = node;
      else
        out[`track ${k} ${name}`] = [
          node.kind,
          node.type,
          ...PARAMS.map((p) => [node[p].value, node[p].events]),
        ];
    }
  }
  return out;
}

/** The node a track inside a compound clip gives its sound out of: its fader, or its panner while that is in the way. */
function tailOf(m: Mix, key: string): FakeNode {
  const n = kept(m.graph).tracks.get(key)!;
  return (n.panned ? n.pan : n.fader) as FakeNode;
}

/**
 * The first output sample at or after the time frame `frame` begins at, at `rate` samples a
 * second: counted in whole numbers, with no rounding in it.
 */
function sampleOf(frame: number, rate: number, settings: { fpsNum: number; fpsDen: number }): number {
  const num = frame * settings.fpsDen * rate;
  const rest = num % settings.fpsNum;
  return (num - rest) / settings.fpsNum + (rest ? 1 : 0);
}

/**
 * Holds the gains of the pieces `ids` of a run to what they have to be at every output sample of
 * a mix that begins at `from` seconds: the piece under the sample at its own level, every other
 * at nothing. Before the run and after it the first and the last piece are open, as a compound
 * clip by itself is. `levels` are the pieces' own gains. Returns how many samples it looked at.
 */
function heldApart(
  m: Mix,
  project: Project,
  ids: ID[],
  levels: number[],
  from: number,
  samples: [number, number],
): number {
  const rate = m.ctx.sampleRate;
  const first = Math.round(from * rate);
  const curves = ids.map((id) => curveOf(kept(m.graph).sends.get(id)!.gain.gain));
  // The sample of the mix on which each piece but the first takes over.
  const takes = ids.slice(1).map((id) => sampleOf(project.clips[id].start, rate, project.settings) - first);
  let looked = 0;
  for (let n = Math.max(0, samples[0] - first); n < samples[1] - first; n++) {
    let under = 0;
    while (under < takes.length && n >= takes[under]) under++;
    for (let i = 0; i < ids.length; i++) {
      const value = curves[i](n / rate);
      if (value !== (i === under ? levels[i] : 0))
        throw new Error(`sample ${n + first}: piece ${i} is at ${value}, and piece ${under} is under it`);
    }
    looked++;
  }
  return looked;
}

describe('compound clips that continue one another, in the mix', () => {
  it('play their sequence once, through one copy of its tracks into the gain of each of them', async () => {
    const { q, C, t1, t2, home } = scene();
    const whole = await mixed(q);
    for (const frames of [[150], [131, 160, 187]]) {
      const { cut, ids } = pieces(q, C, frames);
      const m = await mixed(cut);
      const k = kept(m.graph);
      // The tracks and the voices of the clip that was not cut, and no others: nothing has the key of a later piece.
      expect([...k.tracks.keys()].sort()).toEqual([...kept(whole.graph).tracks.keys()].sort());
      expect([...k.voices.keys()].sort()).toEqual([`${C}/x`, `${C}/y`, `${C}/z`]);
      expect([...k.sends.keys()].sort()).toEqual([...ids].sort());
      // A gain and a panner for each piece after the first is all that was made beyond that.
      const more = { ...whole.ctx.count() };
      more.gain += frames.length;
      more.panner += frames.length;
      expect(m.ctx.count()).toEqual(more);
      const own = new Set(ids.slice(1).flatMap((id) => [k.sends.get(id)!.gain, k.sends.get(id)!.pan]));
      expect(m.ctx.made.filter((n) => !own.has(n)).map((n) => n.kind)).toEqual(
        whole.ctx.made.map((n) => n.kind),
      );
      // Each track inside plays into the gain of every piece, and each of those into the track they lie on.
      const gains = new Set(ids.map((id) => k.sends.get(id)!.gain));
      for (const t of [t1, t2]) expect(tailOf(m, `${C}/${t}`).outs).toEqual(gains);
      for (const gain of gains) expect([...gain.outs]).toEqual([k.tracks.get(home)!.input]);
      // The clip that was not cut has one gain to play into, as ever.
      expect(tailOf(whole, `${C}/${t1}`).outs).toEqual(new Set([kept(whole.graph).sends.get(C)!.gain]));
    }
  });

  it('leave everything inside as it is for the clip that was not cut, event for event', async () => {
    const shaped = {
      x: { fadeIn: 10, volume: -3, keyframes: { volume: [{ t: 30, v: -9, e: 'linear' as const }] } },
      y: { pan: -0.5, fadeOut: 12 },
      z: {
        keyframes: {
          pan: [
            { t: 0, v: -1, e: 'linear' as const },
            { t: 100, v: 1, e: 'linear' as const },
          ],
        },
      },
    };
    const { q, C, seq, t1, t2 } = scene(shaped);
    // An EQ and a pan on one track inside, a compressor on the other.
    const view = viewOf(q, seq);
    const dressed = viewOf(
      apply(view, [
        {
          op: 'updateTrack',
          id: t1,
          patch: { pan: 0.3, volume: -4, eq: { ...DEFAULT_EQ, enabled: true, low: 6 } },
        },
        {
          op: 'updateTrack',
          id: t2,
          patch: { compressor: { ...DEFAULT_COMPRESSOR, enabled: true } },
        },
      ]),
      q.seq,
    );
    const whole = await mixed(dressed);
    expect(Object.keys(insideOf(whole, C)).length).toBeGreaterThan(15);
    for (const frames of [[150], [160], [131, 160, 187]]) {
      const { cut, ids } = pieces(dressed, C, frames);
      const m = await mixed(cut);
      expect(insideOf(m, C), `cut at ${frames}`).toEqual(insideOf(whole, C));
      expect(scheduled(m), `cut at ${frames}`).toEqual(scheduled(whole));
      // The track with a pan gives its sound out of its panner, to every piece.
      const tail = tailOf(m, `${C}/${t1}`);
      expect(tail.kind).toBe('panner');
      expect(tail.outs).toEqual(new Set(ids.map((id) => kept(m.graph).sends.get(id)!.gain)));
    }
  });

  it('are two clips with everything of their own where the one does not carry on the other', async () => {
    const { q, C, t1, home } = scene();
    const { cut, ids } = pieces(q, C, [150]);
    const D = ids[1];
    // The second piece a frame later, slipped by a frame, or on another track: no longer the next piece.
    const apartBy: [string, Project][] = [
      ['a gap of a frame', apply(cut, placeClips(cut, [{ id: D, start: 151, trackId: home }]))],
      ['another frame of the sequence', patch(cut, D, { sourceIn: cut.clips[D].sourceIn + 1 / 30 })],
      ['another track', apply(cut, placeClips(cut, [{ id: D, start: 150, trackId: 'a2' }]))],
    ];
    for (const [what, next] of apartBy) {
      const m = await mixed(next);
      const k = kept(m.graph);
      expect(
        audioPlan(next).sends.map((s) => [s.mix, s.prev, s.next]),
        what,
      ).toEqual([
        [undefined, undefined, undefined],
        [undefined, undefined, undefined],
      ]);
      expect(k.tracks.has(`${D}/${t1}`), what).toBe(true);
      expect([...tailOf(m, `${C}/${t1}`).outs], what).toEqual([k.sends.get(C)!.gain]);
      expect([...tailOf(m, `${D}/${t1}`).outs], what).toEqual([k.sends.get(D)!.gain]);
      // Each has the envelope a compound clip has: over its own frames, and cut off nowhere.
      for (const id of [C, D]) {
        const events = k.sends.get(id)!.gain.gain.events;
        expect(events.slice(0, 3), what).toEqual([
          ['cancel', 0],
          ['set', 1, 0],
          ['set', 1, framesToSeconds(next.clips[id].start, next.settings)],
        ]);
        expect(
          events.slice(3).every((e) => e[0] === 'ramp' && e[1] === 1),
          what,
        ).toBe(true);
        const ends = next.clips[id].start + next.clips[id].duration;
        expect(events.at(-1)![2], what).toBeCloseTo(framesToSeconds(ends, next.settings), 9);
      }
    }
  });
});

describe('where the pieces of a run are heard', () => {
  /** Chunks of a second and a half with half a second before each rendered again, as an export has them. */
  const CHUNK = 1.5;
  const BEFORE = 0.5;
  const WAYS: Record<string, { x?: Partial<Clip>; file?: (rate: number) => number }> = {
    'as it is': {},
    converted: { file: (rate) => (rate === 48000 ? 44100 : 48000) },
    retimed: { x: { speed: 1.5, keepPitch: true } },
    'backwards inside': { x: { reverse: true } },
  };

  for (const [fps, settings] of [
    ['30', { fpsNum: 30, fpsDen: 1 }],
    ['29.97', NTSC],
  ] as const)
    for (const rate of [48000, 44100])
      for (const [way, init] of Object.entries(WAYS)) {
        it(`is from the first sample at or after the cut on, at ${fps} frames a second and ${rate} Hz, with sound played ${way}`, async () => {
          const file = init.file?.(rate) ?? rate;
          vi.mocked(Sound.prototype.buffers).mockImplementation(countingSound(file, MEDIA.duration));
          const { q, C } = scene({ x: init.x, settings });
          const second = framesToSeconds(1, q.settings);
          const span: [number, number] = [0, Math.ceil(240 * second * rate)];
          for (const frames of [[150], [131, 160, 187]]) {
            const { cut, ids } = pieces(q, C, frames);
            // Levels of their own, so that it shows which piece a sample is heard through.
            let levelled = cut;
            const levels = ids.map((_, i) => dbToGain(-2 * i));
            ids.forEach((id, i) => (levelled = patch(levelled, id, { volume: -2 * i })));

            // In one go: the same sources as for the clip that was not cut, and each sample through one piece.
            const whole = await mixed(q, { rate, file });
            const m = await mixed(levelled, { rate, file });
            expect(scheduled(whole).length).toBeGreaterThan(2);
            expect(scheduled(m)).toEqual(scheduled(whole));
            expect(heldApart(m, levelled, ids, levels, 0, span)).toBe(span[1]);
            // The cut is where the frame begins, within a sample.
            for (const id of ids.slice(1)) {
              const takes = sampleOf(levelled.clips[id].start, rate, settings);
              const begins = levelled.clips[id].start * second * rate;
              expect(takes - begins).toBeGreaterThan(-1e-6);
              expect(takes - begins).toBeLessThan(1);
            }

            // In chunks that carry their decodes along: chunk for chunk the same again.
            const runs = [new AudioRuns(9), new AudioRuns(9)];
            for (const r of runs) r.lookBack = BEFORE;
            let looked = 0;
            for (let start = 0; start < 9; start += CHUNK) {
              const from = Math.max(0, start - BEFORE);
              const o = { from, to: start + CHUNK, rate, file };
              const uncut = await mixed(q, { ...o, runs: runs[0] });
              const chunk = await mixed(levelled, { ...o, runs: runs[1] });
              expect(scheduled(chunk), `chunk at ${start} s`).toEqual(scheduled(uncut));
              expect(chunk.problems).toEqual([]);
              if (!kept(chunk.graph).sends.size) continue;
              looked += heldApart(chunk, levelled, ids, levels, from, [
                Math.round(from * rate),
                Math.round((start + CHUNK) * rate),
              ]);
            }
            for (const r of runs) r.dispose();
            expect(looked).toBeGreaterThan(4 * rate);
          }
        });
      }

  it('is the same sample for the piece that stops and the piece that begins, wherever between two samples the cut falls', async () => {
    // At 29.97 frames a second and 44.1 kHz a frame begins on a sample once in a hundred frames.
    const { q, C } = scene({ settings: NTSC });
    const rate = 44100;
    let between = 0;
    for (let frame = 101; frame < 220; frame += 7) {
      const { cut, ids } = pieces(q, C, [frame]);
      const m = await mixed(cut, { rate });
      const [a, b] = ids.map((id) => standing(kept(m.graph).sends.get(id)!.gain.gain));
      // The first piece is set to nothing where the second is set to its level: one time for both.
      const closes = a[a.length - 1];
      expect(closes.slice(0, 2)).toEqual(['set', 0]);
      expect(b[0]).toEqual(['set', 0, 0]);
      expect(b[1]).toEqual(['set', 1, closes[2]]);
      // Half a sample before the first sample at or after the frame: no sample is near enough to
      // that time for rounding to put it on the wrong side.
      const takes = sampleOf(frame, rate, NTSC);
      expect(closes[2] * rate).toBeCloseTo(takes - 0.5, 6);
      if (Math.abs(framesToSeconds(frame, cut.settings) * rate - takes) > 0.01) between++;
    }
    expect(between).toBeGreaterThan(10);
  });

  it('is with the level, the fades and the keyframes each piece has, cut off where the next begins', async () => {
    const { q, C, home } = scene();
    const { cut, ids } = pieces(q, C, [140, 180]);
    const [A, B, D] = ids;
    let shaped = patch(cut, A, { fadeIn: 20, volume: -3 });
    shaped = patch(shaped, B, {
      pan: 0.5,
      keyframes: {
        volume: [
          { t: 0, v: 0, e: 'linear' },
          { t: 60, v: -12, e: 'linear' },
        ],
      },
    });
    shaped = patch(shaped, D, { fadeOut: 30 });
    const m = await mixed(shaped);
    const k = kept(m.graph);
    const at = (frame: number): number => frame / 30;
    const gain = (id: ID, frame: number): number => valueAt(k.sends.get(id)!.gain.gain, at(frame));
    // Its own fade in and level, then nothing from its end on.
    expect(gain(A, 100)).toBe(0);
    expect(gain(A, 110)).toBeGreaterThan(0);
    expect(gain(A, 130)).toBeCloseTo(dbToGain(-3), 9);
    expect(gain(A, 139.99)).toBeCloseTo(dbToGain(-3), 9);
    expect(gain(A, 140)).toBe(0);
    expect(gain(A, 219)).toBe(0);
    // Nothing before it, then its keyframes on their way down, cut off where it ends: the ramp
    // that was under way does not carry on after it.
    expect(gain(B, 139.99)).toBe(0);
    expect(gain(B, 140)).toBeCloseTo(1, 9);
    expect(gain(B, 160)).toBeCloseTo(dbToGain(-4), 2);
    expect(gain(B, 179.99)).toBeCloseTo(dbToGain(-8), 2);
    for (const frame of [180, 181, 200, 300]) expect(gain(B, frame)).toBe(0);
    // Every ramp of the middle piece ends before its own end.
    const closes = standing(k.sends.get(B)!.gain.gain).at(-1)!;
    expect(closes.slice(0, 2)).toEqual(['set', 0]);
    expect(standing(k.sends.get(B)!.gain.gain).every((e) => e[2] <= closes[2])).toBe(true);
    // The last has its fade out, and is left open after it as a compound clip by itself is.
    expect(gain(D, 179.99)).toBe(0);
    expect(gain(D, 180)).toBeCloseTo(1, 9);
    expect(gain(D, 205)).toBeLessThan(1);
    expect(gain(D, 219.99)).toBeLessThan(0.05);
    // Its pan is its own: only the piece that has one goes through its panner.
    expect([...k.sends.get(B)!.gain.outs]).toEqual([k.sends.get(B)!.pan]);
    expect([...k.sends.get(B)!.pan.outs]).toEqual([k.tracks.get(home)!.input]);
    expect(k.sends.get(B)!.pan.pan.events.at(-1)).toEqual(['set', 0.5, 0]);
    for (const id of [A, D]) expect([...k.sends.get(id)!.gain.outs]).toEqual([k.tracks.get(home)!.input]);
  });

  it('is from where a preview begins that starts inside a later piece', async () => {
    const { q, C } = scene();
    const { cut, ids } = pieces(q, C, [131, 160, 187]);
    // From frame 165, in the third piece: the two before it are over, the fourth is still to come.
    const m = await previewed(cut, 5.5);
    const gains = ids.map((id) => curveOf(kept(m.graph).sends.get(id)!.gain.gain));
    const at = (frame: number): number => frame / 30 - 5.5;
    expect(gains.map((g) => g(at(165)))).toEqual([0, 0, 1, 0]);
    expect(gains.map((g) => g(at(186.99)))).toEqual([0, 0, 1, 0]);
    expect(gains.map((g) => g(at(187)))).toEqual([0, 0, 0, 1]);
    expect(gains.map((g) => g(at(230)))).toEqual([0, 0, 0, 1]);
    m.graph.dispose();
  });
});

/** How many times each voice's and each compound clip's envelope has been written. */
function written(graph: AudioGraph): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [key, v] of kept(graph).voices) out[`voice ${key}`] = v.gain.gain.written;
  for (const [key, s] of kept(graph).sends) out[`send ${key}`] = s.gain.gain.written;
  return out;
}

/** The entries of `after` that are not what they were in `before`. */
const grown = (before: Record<string, number>, after: Record<string, number>): string[] =>
  Object.keys(after)
    .filter((key) => after[key] !== before[key])
    .sort();

describe('a cut while a compound clip plays', () => {
  /** A preview of the scene from frame 90, a second in: at frame 120, inside the compound clip. */
  async function playing() {
    const s = scene();
    const m = await previewed(s.q, 3);
    m.ctx.currentTime = 1;
    const k = kept(m.graph);
    const voices = new Map([...k.voices].map(([key, v]) => [key, v]));
    const tracks = new Map([...k.tracks].map(([key, n]) => [key, n]));
    const sources = m.ctx.playing().length;
    /** Everything that played goes on as it was: the same voices and tracks, and no source stopped or made. */
    const untouched = (what: string): void => {
      expect([...k.voices.keys()], what).toEqual([...voices.keys()]);
      for (const [key, v] of k.voices) expect(v, what).toBe(voices.get(key));
      for (const [key, n] of tracks) expect(k.tracks.get(key), what).toBe(n);
      expect(m.ctx.made.filter((n) => n.stopped).length, what).toBe(0);
      expect(m.ctx.playing().length, what).toBe(sources);
    };
    /** Make the edit, which must not ask for the mix to begin anew, and say what was made and written for it. */
    const after = async (next: Project): Promise<{ made: string[]; wrote: string[] }> => {
      const before = { made: m.ctx.made.length, written: written(m.graph) };
      expect(m.graph.update(next)).toBe(false);
      void m.graph.pump(1000);
      await settled(m.graph);
      return {
        made: m.ctx.made.slice(before.made).map((n) => n.kind),
        wrote: grown(before.written, written(m.graph)),
      };
    };
    return { ...s, m, k, untouched, after };
  }
  /** The context time a frame begins at in that preview. */
  const at = (frame: number): number => frame / 30 - 3;

  it('adds the gain of the new piece and nothing else, and stops nothing', async () => {
    const { q, C, t1, t2, home, m, k, untouched, after } = await playing();
    const inside = insideOf(m, C);
    const r = splitClips(q, [C], 150);
    const cut = apply(q, r.edits);
    const D = r.created[0];
    // A gain and a panner for the new piece. The envelopes written are its own and that of the
    // piece that now ends at the cut.
    expect(await after(cut)).toEqual({ made: ['gain', 'panner'], wrote: [`send ${C}`, `send ${D}`].sort() });
    untouched('cut in two');
    expect(insideOf(m, C)).toEqual(inside);
    const gains = (...ids: ID[]) => new Set(ids.map((id) => k.sends.get(id)!.gain));
    for (const t of [t1, t2]) expect(tailOf(m, `${C}/${t}`).outs).toEqual(gains(C, D));
    expect([...k.sends.get(D)!.gain.outs]).toEqual([k.tracks.get(home)!.input]);
    // The sound goes on through the first piece up to the cut, and through the new one from there.
    const heard = (ids: ID[], frame: number): number[] =>
      ids.map((id) => valueAt(k.sends.get(id)!.gain.gain, at(frame)));
    expect(heard([C, D], 120)).toEqual([1, 0]);
    expect(heard([C, D], 149.99)).toEqual([1, 0]);
    expect(heard([C, D], 150)).toEqual([0, 1]);
    // Nothing was written for the new piece that lies before now: it is silent from this moment on.
    expect(standing(k.sends.get(D)!.gain.gain)[0]).toEqual(['set', 0, 1]);

    // The second piece cut again, behind where it plays.
    const again = splitClips(cut, [D], 190);
    const three = apply(cut, again.edits);
    const E = again.created[0];
    expect(await after(three)).toEqual({
      made: ['gain', 'panner'],
      wrote: [`send ${D}`, `send ${E}`].sort(),
    });
    untouched('cut in three');
    expect(insideOf(m, C)).toEqual(inside);
    for (const t of [t1, t2]) expect(tailOf(m, `${C}/${t}`).outs).toEqual(gains(C, D, E));
    expect(heard([C, D, E], 189.99)).toEqual([0, 1, 0]);
    expect(heard([C, D, E], 190)).toEqual([0, 0, 1]);

    // And the piece that plays now, ahead of where it plays.
    const first = splitClips(three, [C], 135);
    const four = apply(three, first.edits);
    const B = first.created[0];
    expect(await after(four)).toEqual({ made: ['gain', 'panner'], wrote: [`send ${B}`, `send ${C}`].sort() });
    untouched('cut in four');
    expect(insideOf(m, C)).toEqual(inside);
    expect(heard([C, B, D, E], 120)).toEqual([1, 0, 0, 0]);
    expect(heard([C, B, D, E], 135)).toEqual([0, 1, 0, 0]);
    expect(heard([C, B, D, E], 150)).toEqual([0, 0, 1, 0]);
    m.graph.dispose();
  });

  it('begins nothing anew for a cut that is moved, and writes the two envelopes at it', async () => {
    const { q, C, m, k, untouched, after } = await playing();
    const { cut, ids } = pieces(q, C, [150, 190]);
    const [, D, E] = ids;
    await after(cut);
    const inside = insideOf(m, C);
    const heard = (frame: number): number[] =>
      ids.map((id) => valueAt(k.sends.get(id)!.gain.gain, at(frame)));
    // The first cut seven frames later, then the second twelve earlier.
    const rolled = apply(cut, rollEdit(cut, C, D, 7));
    expect([rolled.clips[C].duration, rolled.clips[D].start]).toEqual([57, 157]);
    expect(await after(rolled)).toEqual({ made: [], wrote: [`send ${C}`, `send ${D}`].sort() });
    untouched('the first cut moved');
    expect(heard(156.99)).toEqual([1, 0, 0]);
    expect(heard(157)).toEqual([0, 1, 0]);
    const back = apply(rolled, rollEdit(rolled, D, E, -12));
    expect(await after(back)).toEqual({ made: [], wrote: [`send ${D}`, `send ${E}`].sort() });
    untouched('the second cut moved');
    expect(heard(177.99)).toEqual([0, 1, 0]);
    expect(heard(178)).toEqual([0, 0, 1]);
    // To before where it plays: the piece that plays now is the second.
    const past = apply(back, rollEdit(back, C, D, -45));
    expect(past.clips[D].start).toBe(112);
    expect(await after(past)).toEqual({ made: [], wrote: [`send ${C}`, `send ${D}`].sort() });
    untouched('the first cut moved behind the playhead');
    expect(heard(120)).toEqual([0, 1, 0]);
    expect(insideOf(m, C)).toEqual(inside);
    m.graph.dispose();
  });

  it('writes only the envelope of the piece whose level, fades or pan change', async () => {
    const { q, C, home, m, k, untouched, after } = await playing();
    const { cut, ids } = pieces(q, C, [150, 190]);
    const [, D, E] = ids;
    await after(cut);
    const inside = insideOf(m, C);
    let now = cut;
    const edit = (id: ID, change: Partial<Clip>) => after((now = patch(now, id, change)));
    expect(await edit(D, { volume: -6 })).toEqual({ made: [], wrote: [`send ${D}`] });
    expect(valueAt(k.sends.get(D)!.gain.gain, at(160))).toBeCloseTo(dbToGain(-6), 9);
    expect(valueAt(k.sends.get(D)!.gain.gain, at(120))).toBe(0);
    expect(valueAt(k.sends.get(D)!.gain.gain, at(190))).toBe(0);
    // What is heard to the end of the last piece broke off there, and no longer does.
    const over = await edit(E, { fadeOut: 15 });
    expect(over).toEqual({ made: [], wrote: [`send ${E}`, `voice ${C}/y`, `voice ${C}/z`] });
    expect(await edit(C, { fadeIn: 10 })).toEqual({ made: [], wrote: [`send ${C}`] });
    // A pan: its panner comes into its own way out, and no other piece is touched.
    const before = ids.map((id) => k.sends.get(id)!.pan.pan.events.length);
    expect(await edit(D, { pan: -0.5 })).toEqual({ made: [], wrote: [`send ${D}`] });
    expect([...k.sends.get(D)!.gain.outs]).toEqual([k.sends.get(D)!.pan]);
    expect([...k.sends.get(D)!.pan.outs]).toEqual([k.tracks.get(home)!.input]);
    expect(ids.map((id) => k.sends.get(id)!.pan.pan.events.length > before[ids.indexOf(id)])).toEqual([
      false,
      true,
      false,
    ]);
    untouched('levels, fades and a pan');
    expect(insideOf(m, C)).toEqual(inside);
    m.graph.dispose();
  });

  it('begins anew when a piece no longer carries on the one before it, and only then', async () => {
    const { q, C, home } = scene();
    const { cut, ids } = pieces(q, C, [150]);
    const D = ids[1];
    const changes: [string, Project][] = [
      ['it is moved away', apply(cut, placeClips(cut, [{ id: D, start: 160, trackId: home }]))],
      [
        'it is slipped',
        apply(patch(cut, D, { duration: 40 }), slipClips(patch(cut, D, { duration: 40 }), [D], 5)),
      ],
      ['it plays at another speed', patch(cut, D, { speed: 2 })],
      ['it is switched off', patch(cut, D, { enabled: false })],
      ['it is muted', patch(cut, D, { audioMuted: true })],
      ['it is deleted', apply(cut, deleteClips(cut, [D]))],
      ['it goes to another track', apply(cut, placeClips(cut, [{ id: D, start: 150, trackId: 'a2' }]))],
      ['the one before it is switched off', patch(cut, C, { enabled: false })],
      ['the one before it is deleted', apply(cut, deleteClips(cut, [C]))],
    ];
    for (const [what, next] of changes) {
      const m = await mixed(cut);
      expect(m.graph.update(next), what).toBe(true);
      expect(audioPlan(next).voices, what).not.toEqual(audioPlan(cut).voices);
    }
    // A piece in whose frames nothing sounds can go without anything beginning anew.
    const quiet = scene({ y: { enabled: false }, z: { duration: 40 } });
    const tail = pieces(quiet.q, quiet.C, [170]);
    const m = await mixed(tail.cut);
    const k = kept(m.graph);
    expect(k.sends.size).toBe(2);
    const gone = apply(tail.cut, deleteClips(tail.cut, [tail.ids[1]]));
    expect(m.graph.update(gone)).toBe(false);
    expect([...k.sends.keys()]).toEqual([quiet.C]);
    expect([...tailOf(m, `${quiet.C}/${quiet.t1}`).outs]).toEqual([k.sends.get(quiet.C)!.gain]);
    // The piece that is left is a compound clip by itself again, and its envelope is cut off nowhere.
    const left = standing(k.sends.get(quiet.C)!.gain.gain);
    expect(left.every((e) => e[1] === 1)).toBe(true);
    expect(left.at(-1)![0]).toBe('ramp');
    expect(left.at(-1)![2]).toBeCloseTo(170 / 30, 9);
  });
});

describe('sound that a run is without', () => {
  /** The file's sound from a decoder that says `lost` at `where` seconds of the file when a read comes within a second of there. */
  const failingAt = (where: number, lost: SoundTrouble['lost']) => {
    const plain = countingSound(RATE, MEDIA.duration);
    return async function* (
      from: number | undefined,
      to: number | undefined,
      report: (trouble: SoundTrouble) => void,
    ) {
      yield* plain(from, to, report);
      if ((from ?? 0) <= where && where <= (to ?? Infinity) + 1)
        report({ lost, from: where, cause: 'broken' });
    };
  };
  const told = (m: Mix) => m.problems.map(([problem, until]) => ({ ...problem, until }));

  it('is reported under each piece it is missing from, as a clip of the timeline', async () => {
    // `y` plays a file that is not there: frames 160 to 220, in the second piece and the third.
    const { q, C } = scene({ y: { assetId: 'gone' } });
    const { cut, ids } = pieces(q, C, [140, 180]);
    const [, B, D] = ids;
    const m = await mixed(cut);
    const missing = { key: `${C}/y`, assetId: 'gone', reason: 'missing' };
    expect(told(m)).toEqual([
      { clipId: B, ...missing, until: 180 / 30 },
      { clipId: D, ...missing, until: 220 / 30 },
    ]);
    for (const problem of told(m)) expect(cut.clips[problem.clipId]).toBeDefined();
    // Not cut, it is one report under the one clip, as before.
    expect(told(await mixed(q))).toEqual([{ clipId: C, ...missing, until: 220 / 30 }]);
  });

  it('is reported from where it is lost on: the rest under every piece that follows, a stretch under the piece it begins in', async () => {
    const { q, C } = scene();
    const { cut, ids } = pieces(q, C, [140, 180, 200]);
    const [, B, D, E] = ids;
    // `z` plays the file from 300 seconds in over frames 100 to 220. Lost at frame 150, in the second piece.
    const where = 300 + 50 / 30;
    const lost = { key: `${C}/z`, assetId: MEDIA.id, reason: 'decode-error', cause: 'broken' };
    vi.mocked(Sound.prototype.buffers).mockImplementation(failingAt(where, 'rest'));
    const rest = told(await mixed(cut)).filter((p) => p.key === `${C}/z`);
    expect(rest.map((p) => [p.clipId, p.lost, p.until])).toEqual([
      [B, 'rest', 180 / 30],
      [D, 'rest', 200 / 30],
      [E, 'rest', 220 / 30],
    ]);
    expect(rest[0]).toMatchObject(lost);
    // Each from where that piece is first without it.
    expect(rest[0].at).toBeCloseTo(150 / 30, 6);
    expect(rest[1].at).toBeCloseTo(180 / 30, 9);
    expect(rest[2].at).toBeCloseTo(200 / 30, 9);

    vi.mocked(Sound.prototype.buffers).mockImplementation(failingAt(where, 'stretch'));
    const stretch = told(await mixed(cut)).filter((p) => p.key === `${C}/z`);
    expect(stretch.map((p) => [p.clipId, p.lost, p.until])).toEqual([[B, 'stretch', 180 / 30]]);
    expect(stretch[0].at).toBeCloseTo(150 / 30, 6);

    // In chunks that carry the decode along it is said once, when the decoder stops, and then
    // for every piece that is still to come: none of them is left out for lying in a later chunk.
    vi.mocked(Sound.prototype.buffers).mockImplementation(failingAt(where, 'rest'));
    const runs = new AudioRuns(9);
    runs.lookBack = 0.5;
    const all: string[] = [];
    for (let start = 0; start < 9; start += 1.5) {
      const from = Math.max(0, start - 0.5);
      const chunk = await mixed(cut, { from, to: start + 1.5, runs });
      // As a render hears of them: not of what ended before the chunk began.
      for (const p of told(chunk))
        if (p.key === `${C}/z` && (p.until - from) * RATE >= 0.5) all.push(p.clipId);
    }
    runs.dispose();
    expect([...new Set(all)]).toEqual([B, D, E]);
  });

  it('is reported under the clip of the timeline when the run lies inside a compound clip', async () => {
    const { q, C } = scene({ y: { assetId: 'gone' } });
    const { cut, ids } = pieces(q, C, [150]);
    const outer = make(cut, ids);
    const O = (outer.snd as Clip).id;
    const m = await mixed(outer.q);
    expect(told(m)).toEqual([
      { clipId: O, key: `${O}/${C}/y`, assetId: 'gone', reason: 'missing', until: 220 / 30 },
    ]);
    // And cut itself, with the run inside: under each piece of the outer clip it lies in.
    const twice = pieces(outer.q, O, [190]);
    const cutTwice = await mixed(twice.cut);
    expect(told(cutTwice).map((p) => [p.clipId, p.key, p.until])).toEqual([
      [O, `${O}/${C}/y`, 190 / 30],
      [twice.ids[1], `${O}/${C}/y`, 220 / 30],
    ]);
  });
});

describe('the pan of a clip that is edited while it plays', () => {
  const keys = (...points: [number, number][]): Clip['keyframes'] => ({
    pan: points.map(([t, v]) => ({ t, v, e: 'linear' as const })),
  });
  const panOf = (graph: AudioGraph, key: string): FakeParam => kept(graph).voices.get(key)!.pan.pan;

  it('is written over what was written for it before', async () => {
    // A clip of the timeline over frames 0 to 300 that goes from the left to the right.
    const p = put(stage(), clip('x', 'audio', 'a1', 0, 300, { keyframes: keys([0, -1], [240, 1]) }));
    const m = await previewed(p, 0);
    const pan = panOf(m.graph, 'x');
    expect(valueAt(pan, 8)).toBeCloseTo(1, 9);

    // Two seconds in, the way to the right is taken out: it is to stay where it is from frame 90 on.
    m.ctx.currentTime = 2;
    const stay = patch(p, 'x', { keyframes: keys([0, -1], [90, -0.25]) });
    expect(m.graph.update(stay)).toBe(false);
    // Nothing of the first way is left after now, and the pan is where the clip says it is.
    const second = framesToSeconds(1, p.settings);
    expect(standing(pan).filter((e) => e[2] > 2)).toEqual([['ramp', -0.25, 90 * second]]);
    for (const frame of [60, 75, 90, 120, 240, 299])
      expect(valueAt(pan, frame * second), `frame ${frame}`).toBeCloseTo(
        frame >= 90 ? -0.25 : -1 + (0.75 * frame) / 90,
        9,
      );
    m.graph.dispose();
  });

  it('is written once and taken back never where nothing is edited', async () => {
    // What a render writes for a clip is what it wrote before: no pan is taken back in it.
    const p = put(stage(), clip('x', 'audio', 'a1', 0, 300, { keyframes: keys([0, -1], [240, 1]) }));
    const m = await mixed(p);
    expect(panOf(m.graph, 'x').events).toEqual([
      ['set', -1, 0],
      ['ramp', 1, 8],
    ]);
  });
});
