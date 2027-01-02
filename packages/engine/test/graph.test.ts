/**
 * The mixer's graph as it is built for a project, on a context that makes no sound and remembers
 * what was built (see `fake-audio.ts`): which nodes, connected how, with what written to their
 * parameters, and which samples of which file are played when.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_COMPRESSOR,
  DEFAULT_EQ,
  applyEdits,
  dbToGain,
  placeClips,
  sequenceOf,
  trimClips,
  viewOf,
} from '@tandem/core';
import type { Clip, Edit, ID, Project } from '@tandem/core';
import { MEDIA, clip, make, put, stage } from '../../core/test/compound-helpers';
import { AudioGraph, AudioRuns, hasAudibleAudio, type AudioProblem, type Session } from '../src/audio/graph';
import { Sound } from '../src/audio/sound';
import {
  BLOCK,
  FakeContext,
  countingSound,
  fakeLibrary,
  heardOn,
  kinds,
  wayOut,
  type FakeNode,
} from './fake-audio';

const RATE = 48000;
/** The output sample a frame begins on, at 30 frames a second in a mix that starts at frame 0. */
const at = (frame: number): number => (frame * RATE) / 30;
const NTSC = { fpsNum: 30000, fpsDen: 1001 };

/** Every read of the file's sound, as `[from, to]` in seconds of the file. */
let asked: [number, number][] = [];

beforeEach(() => {
  asked = [];
  vi.spyOn(Sound.prototype, 'buffers').mockImplementation(countingSound(RATE, MEDIA.duration, asked));
});
afterEach(() => {
  vi.restoreAllMocks();
});

interface Mix {
  ctx: FakeContext;
  graph: AudioGraph;
  problems: [AudioProblem, number][];
}

/** A mixer for an export, with `project` scheduled over `[from, to)` seconds of its timeline. */
async function mixed(
  project: Project,
  o: { from?: number; to?: number; have?: string[]; runs?: AudioRuns } = {},
): Promise<Mix> {
  const ctx = new FakeContext(RATE);
  const graph = new AudioGraph(ctx.real, fakeLibrary(o.have ?? [MEDIA.id], RATE), false, o.runs ?? null);
  const problems: [AudioProblem, number][] = [];
  graph.onProblem = (problem, until) => problems.push([problem, until]);
  graph.start(project, session(o.from, o.to));
  await graph.pump();
  return { ctx, graph, problems };
}
const session = (from = 0, to = 60): Session => ({ startSec: from, t0: 0, rate: 1, endSec: to });

const apply = (p: Project, edits: Edit[]): Project => applyEdits(p, edits);
const patch = (p: Project, id: ID, change: Partial<Clip>): Project =>
  apply(p, [{ op: 'updateClip', id, patch: change }]);

/**
 * `stage()` with two sound clips side by side on `a1`: `x` over frames 100 to 150 plays its file
 * from the start, `y` over 150 to 200 plays it from 100 seconds in. `q` has them made into one
 * compound clip `C`, whose sound lies on `a1` over frames 100 to 200; `inner` is the one track of
 * its sequence.
 */
function pair(init: { x?: Partial<Clip>; y?: Partial<Clip>; settings?: object } = {}) {
  const p = put(
    stage({}, init.settings),
    clip('x', 'audio', 'a1', 100, 50, init.x),
    clip('y', 'audio', 'a1', 150, 50, { sourceIn: 100, ...init.y }),
  );
  const m = make(p, ['x', 'y']);
  const C = (m.snd as Clip).id;
  const inner = Object.keys(sequenceOf(m.q, m.seq)!.tracks)[0];
  return { p, q: m.q, seq: m.seq, C, inner };
}

/** The source that is first to play at or after frame `frame`: the first buffer of the clip there. */
function sourceAt(ctx: FakeContext, frame: number): FakeNode {
  const from = frame / 30 - 1e-9;
  const found = ctx
    .playing()
    .filter((n) => n.started!.when >= from)
    .sort((a, b) => a.started!.when - b.started!.when)[0];
  if (!found) throw new Error(`nothing plays from frame ${frame}`);
  return found;
}

/** Where two mixes first differ in what they play; nothing when they play the same. */
function differ(a: Map<number, number>, b: Map<number, number>, within = 0): string {
  if (a.size !== b.size) return `${a.size} samples against ${b.size}`;
  for (const [n, v] of a) {
    const w = b.get(n);
    if (w === undefined || Math.abs(w - v) > within * Math.max(1, Math.abs(v)))
      return `sample ${n}: ${v} against ${w}`;
  }
  return '';
}

/** The samples of `[from, to)` out of what a mix plays, moved by `by`. */
const cut = (m: Map<number, number>, from: number, to: number, by = 0): Map<number, number> =>
  new Map([...m].filter(([n]) => n >= from && n < to).map(([n, v]): [number, number] => [n + by, v]));

const way = (...kindsOf: string[]): string => kindsOf.join(' > ');
/** A way out, in a preview: the door of the voice comes first, and the volume somebody listens at last. */
const listenedTo = (out: string): string =>
  out.replace(/^source/, 'source > gain').replace(/destination$/, 'gain > destination');
/** From a clip of the timeline to the speakers: its gain and pan, its track's input, fader and pan, the master. */
const FLAT = way('source', 'gain', 'panner', 'gain', 'gain', 'panner', 'gain', 'destination');
/** The same from inside a plain compound clip: its track's input and fader and its own gain come first. */
const INSIDE = way(
  'source',
  'gain',
  'panner',
  ...['gain', 'gain', 'gain'],
  'gain',
  'gain',
  'panner',
  'gain',
  'destination',
);

describe('the mix of a project without compound clips', () => {
  it('is a gain and a panner for each clip, eight nodes for each track and the master', async () => {
    const { p } = pair();
    const { ctx } = await mixed(p);
    const { source, ...rest } = ctx.count();
    expect(source).toBeGreaterThan(100);
    // Two tracks of sound: an input, three bands, a compressor, its make-up, a fader and a panner each.
    expect(rest).toEqual({ gain: 1 + 2 * 3 + 2, biquad: 6, compressor: 2, panner: 2 + 2 });
    for (const node of ctx.playing()) expect(kinds(wayOut(node))).toBe(FLAT);
    // `x` on the samples of its fifty frames, then `y`: each sample of the file at its place.
    const heard = heardOn(ctx);
    expect(heard.size).toBe(at(200) - at(100));
    expect(heard.get(at(100))).toBe(1);
    expect(heard.get(at(150) - 1)).toBe(at(50));
    expect(heard.get(at(150))).toBe(100 * RATE + 1);
    expect(heard.get(at(200) - 1)).toBe(100 * RATE + at(50));
  });

  it('leaves no sample out where a cut, or the end of a part of an export, falls close to the edge of a buffer', async () => {
    // One take over frames 100 to 200, cut in the middle: `k` samples behind the beginning of a buffer.
    for (const reverse of [false, true])
      for (const k of [-6, -5, -4, -1, -0.5, 0, 0.5, 1, 2, 4, 5, 6]) {
        const half = 50 / 30;
        const begin = (200 * BLOCK + k) / RATE - half;
        const p = put(
          stage(),
          clip('x', 'audio', 'a1', 100, 50, { sourceIn: reverse ? begin + half : begin, reverse }),
          clip('y', 'audio', 'a1', 150, 50, { sourceIn: reverse ? begin : begin + half, reverse }),
        );
        const heard = heardOn((await mixed(p)).ctx);
        expect(heard.size, `${k}`).toBe(at(100));
        const first = heard.get(at(100))!;
        for (const [n, v] of heard)
          if (v !== first + (reverse ? at(100) - n : n - at(100)))
            throw new Error(`${k}: sample ${n} is ${v}`);
        // Of an export that is made in parts, the first is whole.
        const part = heardOn((await mixed(p, { to: 150 / 30 })).ctx);
        expect(part.size, `${k}`).toBe(at(50));
      }
  });

  it('keeps everything on a track that remembers on two channels, whatever plays into it', async () => {
    // Else the filter would begin anew when the last sound ends, and cut off what it still rings.
    const { ctx } = await mixed(pair().p);
    const nodes = ctx.made.filter((n) => n.kind === 'biquad' || n.kind === 'compressor');
    // The input of a track is the fourth on the way (see `FLAT`). Both clips lie on one track.
    const inputs = new Set(ctx.playing().map((n) => wayOut(n)[3]));
    expect([nodes.length, inputs.size]).toEqual([8, 1]);
    for (const n of [...nodes, ...inputs])
      expect([n.channelCount, n.channelCountMode], n.kind).toEqual([2, 'explicit']);
  });

  it('has a meter on each track and on the master when it is a preview', async () => {
    const { p } = pair();
    const ctx = new FakeContext(RATE);
    const graph = new AudioGraph(ctx.real, fakeLibrary([MEDIA.id], RATE), true);
    graph.start(p, session(3, 60));
    void graph.pump();
    await vi.waitFor(() => expect(ctx.playing().length).toBeGreaterThan(0));
    expect(ctx.count().analyser).toBe(2 + 2);
    expect(ctx.count().splitter).toBe(1);
    expect(kinds(wayOut(ctx.playing()[0]))).toBe(listenedTo(FLAT));
    graph.dispose();
  });
});

describe('a compound clip in the mix', () => {
  it('plays the clips of its sequence through a track of its own and its own gain into its track', async () => {
    const { p, q } = pair();
    const flat = await mixed(p);
    const made = await mixed(q);
    for (const node of made.ctx.playing()) expect(kinds(wayOut(node))).toBe(INSIDE);
    // The track of the sequence and the compound clip's own gain and panner, and nothing else.
    const a = flat.ctx.count();
    const b = made.ctx.count();
    expect(b.source).toBe(a.source);
    expect([b.gain - a.gain, b.biquad - a.biquad, b.compressor - a.compressor, b.panner - a.panner]).toEqual([
      3 + 1,
      3,
      1,
      1 + 1,
    ]);
    // Every sample of the files where it was, and every gain on the way at one.
    expect(differ(heardOn(made.ctx), heardOn(flat.ctx))).toBe('');
    const path = wayOut(made.ctx.playing()[0]);
    expect(path.slice(3, 6).map((n) => n.gain.value)).toEqual([1, 1, 1]);
    // Its own envelope: at one from where it starts to where it ends.
    const own = path[5].gain.events.filter((e) => e[0] !== 'cancel');
    expect(own.slice(0, 2)).toEqual([
      ['set', 1, 0],
      ['set', 1, 100 / 30],
    ]);
    expect(own.at(-1)).toEqual(['ramp', 1, 200 / 30]);
    expect(own.every((e) => e[1] === 1)).toBe(true);
  });

  it('gives a track of a compound clip no meter', async () => {
    const { q } = pair();
    const ctx = new FakeContext(RATE);
    const graph = new AudioGraph(ctx.real, fakeLibrary([MEDIA.id], RATE), true);
    graph.start(q, session(3, 60));
    void graph.pump();
    await vi.waitFor(() => expect(ctx.playing().length).toBeGreaterThan(0));
    expect(kinds(wayOut(ctx.playing()[0]))).toBe(listenedTo(INSIDE));
    expect(ctx.count().analyser).toBe(2 + 2);
    graph.dispose();
  });

  it('has a panner in the way only where a pan is set, and the inserts of its tracks where they are on', async () => {
    const { q, C, inner } = pair();
    const panned = apply(q, [{ op: 'updateTrack', id: inner, patch: { pan: 0.25 } }]);
    let mix = await mixed(panned);
    let path = wayOut(mix.ctx.playing()[0]);
    expect(kinds(path)).toBe(INSIDE.replace('gain > gain > gain >', 'gain > gain > panner > gain >'));
    expect(path[5].pan.value).toBe(0.25);

    mix = await mixed(patch(q, C, { pan: -0.5 }));
    path = wayOut(mix.ctx.playing()[0]);
    expect(kinds(path)).toBe(INSIDE.replace('gain > gain > gain >', 'gain > gain > gain > panner >'));
    expect(path[6].pan.events).toContainEqual(['set', -0.5, 0]);

    // Pan keyframes that all sit in the middle are a pan all the same.
    const keyed = patch(q, C, { keyframes: { pan: [{ t: 0, v: 0, e: 'linear' }] } });
    expect(kinds(wayOut((await mixed(keyed)).ctx.playing()[0]))).toContain('gain > gain > gain > panner >');

    const shaped = apply(q, [
      {
        op: 'updateTrack',
        id: inner,
        patch: {
          volume: -6,
          eq: { ...DEFAULT_EQ, enabled: true, low: 3 },
          compressor: { ...DEFAULT_COMPRESSOR, enabled: true, makeup: 2 },
        },
      },
    ]);
    mix = await mixed(shaped);
    path = wayOut(mix.ctx.playing()[0]);
    expect(kinds(path)).toBe(
      way(
        ...['source', 'gain', 'panner'],
        ...['gain', 'biquad', 'biquad', 'biquad', 'compressor', 'gain', 'gain'],
        ...['gain', 'gain', 'gain', 'panner', 'gain', 'destination'],
      ),
    );
    expect(path[4].gain.value).toBe(3);
    expect(path[8].gain.value).toBe(dbToGain(2));
    expect(path[9].gain.value).toBe(dbToGain(-6));
  });

  it('plays of each clip the samples a trimmed compound clip shows, where they were', async () => {
    for (const reverse of [false, true]) {
      const { p, q, C } = pair({ x: { reverse }, y: { reverse } });
      const flat = heardOn((await mixed(p)).ctx);
      let t = apply(q, trimClips(q, [C], 'start', 10));
      t = apply(t, trimClips(t, [C], 'end', -15));
      expect([t.clips[C].start, t.clips[C].duration]).toEqual([110, 75]);
      const heard = heardOn((await mixed(t)).ctx);
      expect(heard.size).toBe(at(75));
      expect(differ(heard, cut(flat, at(110), at(185))), `reverse ${reverse}`).toBe('');
      // Moved, it plays the same samples that much later.
      const moved = apply(t, placeClips(t, [{ id: C, start: 400, trackId: 'a1' }]));
      const later = heardOn((await mixed(moved)).ctx);
      expect(differ(later, cut(flat, at(110), at(185), at(400 - 110))), `reverse ${reverse}`).toBe('');
    }
  });

  it('cuts sound that is converted to the same samples', async () => {
    // At twice the speed nothing passes as it is: every output sample is computed.
    const { p, q, C } = pair({ x: { speed: 2 }, y: { speed: 0.5 } });
    const flat = heardOn((await mixed(p)).ctx);
    expect(flat.size).toBe(at(100));
    let t = apply(q, trimClips(q, [C], 'start', 10));
    t = apply(t, trimClips(t, [C], 'end', -15));
    const heard = heardOn((await mixed(t)).ctx);
    expect(differ(heard, cut(flat, at(110), at(185)), 1e-5)).toBe('');
  });

  it('keeps each clip on its own samples at 29.97 frames a second, with the cut within a sample', async () => {
    const { p, q, C } = pair({ settings: NTSC });
    const flat = heardOn((await mixed(p)).ctx);
    let t = apply(q, trimClips(q, [C], 'start', 10));
    t = apply(t, trimClips(t, [C], 'end', -15));
    const heard = heardOn((await mixed(t)).ctx);
    for (const [n, v] of heard)
      if (flat.get(n) !== v) throw new Error(`sample ${n}: ${v}, not ${flat.get(n)}`);
    const frame = (RATE * 1001) / 30000;
    const played = [...heard.keys()].sort((a, b) => a - b);
    expect(Math.abs(played[0] - 110 * frame)).toBeLessThanOrEqual(1);
    expect(Math.abs(played[played.length - 1] + 1 - 185 * frame)).toBeLessThanOrEqual(1);
    expect(played.length).toBe(played[played.length - 1] - played[0] + 1);
  });

  it('writes the envelope of each of its clips whole, however it is trimmed', async () => {
    const init = {
      fadeIn: 20,
      volume: -3,
      keyframes: { volume: [{ t: 30, v: -12, e: 'linear' as const }] },
    };
    const { p, q, C } = pair({ x: init });
    const flat = await mixed(p);
    const t = apply(q, trimClips(q, [C], 'start', 10));
    const made = await mixed(t);
    const gainOf = (mix: Mix, frame: number) => [...sourceAt(mix.ctx, frame).outs][0].gain.events;
    expect(gainOf(flat, 100).length).toBeGreaterThan(12);
    expect(gainOf(made, 110)).toEqual(gainOf(flat, 100));
    // The compound clip's own envelope is over what is left of it.
    const own = wayOut(sourceAt(made.ctx, 110))[5].gain.events.filter((e) => e[0] !== 'cancel');
    expect(own.slice(0, 2)).toEqual([
      ['set', 1, 0],
      ['set', 1, 110 / 30],
    ]);
    expect(own.at(-1)!.slice(0, 2)).toEqual(['ramp', 1]);
    expect(own.at(-1)![2]).toBeCloseTo(200 / 30, 9);
  });

  it('plays a compound clip inside a compound clip through both', async () => {
    const { p, q, C } = pair();
    const outer = make(q, [C]);
    const D = (outer.snd as Clip).id;
    const made = await mixed(outer.q);
    expect(kinds(wayOut(made.ctx.playing()[0]))).toBe(
      INSIDE.replace('gain > gain > gain >', 'gain > gain > gain > gain > gain > gain >'),
    );
    expect(differ(heardOn(made.ctx), heardOn((await mixed(p)).ctx))).toBe('');
    // Trimmed outside and inside, it plays what both show.
    let t = apply(outer.q, trimClips(outer.q, [D], 'start', 10));
    const inside = viewOf(t, outer.seq);
    t = viewOf(apply(inside, trimClips(inside, [C], 'end', -15)), t.seq);
    const flat = heardOn((await mixed(p)).ctx);
    expect(differ(heardOn((await mixed(t)).ctx), cut(flat, at(110), at(185)))).toBe('');
  });

  it('decodes for each of two clips that show one sequence by itself', async () => {
    const { p, q, C } = pair();
    const twice = apply(q, [{ op: 'addClip', clip: { ...q.clips[C], id: 'D', start: 130, trackId: 'a2' } }]);
    const flat = heardOn((await mixed(p)).ctx);
    for (const runs of [undefined, new AudioRuns(60)]) {
      asked = [];
      vi.mocked(Sound.prototype.buffers).mockImplementation(countingSound(RATE, MEDIA.duration, asked));
      const mix = await mixed(twice, { runs });
      // Four voices, four decodes: `x` and `y` once for each of the two.
      expect(asked.length).toBe(4);
      const first = wayOut(sourceAt(mix.ctx, 100))[1];
      const second = wayOut(sourceAt(mix.ctx, 130))[1];
      expect(second).not.toBe(first);
      expect(differ(heardOn(mix.ctx, first), cut(flat, at(100), at(150)))).toBe('');
      expect(differ(heardOn(mix.ctx, second), cut(flat, at(100), at(150), at(30)))).toBe('');
      runs?.dispose();
    }
  });
});

describe('an edit while a compound clip plays', () => {
  /** The mix of `q` with its nodes by name, and a count of what an edit must leave alone. */
  async function playing(o: { to?: number } = {}) {
    const made = pair();
    const mix = await mixed(made.q, o);
    const path = wayOut(sourceAt(mix.ctx, 100));
    const [, xGain, , innerInput, innerFader, send, trackInput] = path;
    const still = () => ({
      nodes: mix.ctx.made.length,
      playing: mix.ctx.playing().length,
      stopped: mix.ctx.made.filter((n) => n.stopped).length,
    });
    return { ...made, ...mix, xGain, innerInput, innerFader, send, trackInput, still, before: still() };
  }

  it('follows the fader of a track inside without stopping a voice', async () => {
    const m = await playing();
    const next = apply(m.q, [{ op: 'updateTrack', id: m.inner, patch: { volume: -6 } }]);
    expect(m.graph.update(next)).toBe(false);
    expect(m.innerFader.gain.events.at(-1)).toEqual(['target', dbToGain(-6), 0, 0.015]);
    expect(m.still()).toEqual(m.before);
    expect([m.xGain.gain.written, m.send.gain.written]).toEqual([1, 1]);
  });

  it('writes the envelope of a clip inside again when its volume changes, and nothing else', async () => {
    const m = await playing();
    expect(m.graph.update(patch(m.q, 'x', { volume: -3 }))).toBe(false);
    expect(m.xGain.gain.written).toBe(2);
    expect(m.xGain.gain.events.at(-1)).toEqual(['ramp', dbToGain(-3), 150 / 30]);
    expect(m.send.gain.written).toBe(1);
    expect(m.still()).toEqual(m.before);
  });

  it('writes its own envelope again when its volume changes, and nothing else', async () => {
    const m = await playing();
    expect(m.graph.update(patch(m.q, m.C, { volume: -3, fadeOut: 10 }))).toBe(false);
    expect(m.send.gain.written).toBe(2);
    expect(m.send.gain.events).toContainEqual(['set', dbToGain(-3), 100 / 30]);
    expect(m.send.gain.events.at(-1)![0]).toBe('ramp');
    expect(m.send.gain.events.at(-1)![1]).toBeLessThan(1e-3);
    expect(m.xGain.gain.written).toBe(1);
    expect(m.still()).toEqual(m.before);
  });

  it('patches a panner in when a pan is set, and takes that of a track out only when the mix begins anew', async () => {
    const m = await playing();
    const source = sourceAt(m.ctx, 100);
    const panners = () => wayOut(source).filter((n) => n.kind === 'panner').length;
    expect(panners()).toBe(2);
    let next = patch(m.q, m.C, { pan: 0.5 });
    expect(m.graph.update(next)).toBe(false);
    expect(panners()).toBe(3);
    next = patch(next, m.C, { pan: 0 });
    expect(m.graph.update(next)).toBe(false);
    expect(panners()).toBe(2);

    next = apply(next, [{ op: 'updateTrack', id: m.inner, patch: { pan: 0.3 } }]);
    expect(m.graph.update(next)).toBe(false);
    expect(panners()).toBe(3);
    const pan = [...m.innerFader.outs][0];
    expect(pan.pan.events.at(-1)).toEqual(['target', 0.3, 0, 0.015]);
    // Back in the middle it glides there, and stays in the way while this mix plays.
    next = apply(next, [{ op: 'updateTrack', id: m.inner, patch: { pan: 0 } }]);
    expect(m.graph.update(next)).toBe(false);
    expect(panners()).toBe(3);
    expect(pan.pan.events.at(-1)).toEqual(['target', 0, 0, 0.015]);
    expect(m.still()).toEqual(m.before);
    m.graph.start(next, session());
    expect([...m.innerFader.outs]).toEqual([m.send]);
  });

  it('asks for the mix to begin anew when a voice is no longer what plays', async () => {
    const { q, C, inner } = pair();
    const changes: [string, (p: Project) => Project][] = [
      ['a clip inside plays another stretch', (p) => patch(p, 'x', { sourceIn: 1 })],
      ['a clip inside is muted', (p) => patch(p, 'y', { audioMuted: true })],
      [
        'a track inside is muted',
        (p) => apply(p, [{ op: 'updateTrack', id: inner, patch: { muted: true } }]),
      ],
      ['it shows less of a clip that plays', (p) => apply(p, trimClips(p, [C], 'start', 10))],
      ['it is moved', (p) => apply(p, placeClips(p, [{ id: C, start: 90, trackId: 'a1' }]))],
      ['it is no longer at normal speed', (p) => patch(p, C, { speed: 2 })],
      ['it is deleted', (p) => apply(p, [{ op: 'removeClip', id: C }])],
    ];
    for (const [what, change] of changes) {
      const mix = await mixed(q);
      expect(mix.graph.update(change(q)), what).toBe(true);
    }
  });

  it('leaves the voices alone when it is trimmed where none of them plays', async () => {
    // Scheduled up to 4.5 seconds, only `x` has a voice: `y` begins at 5.
    const m = await playing({ to: 4.5 });
    const next = apply(m.q, trimClips(m.q, [m.C], 'end', -15));
    expect(m.graph.update(next)).toBe(false);
    expect(m.still()).toEqual(m.before);
  });

  it('goes on playing into another track when it is moved there', async () => {
    const m = await playing();
    const next = apply(m.q, placeClips(m.q, [{ id: m.C, start: 100, trackId: 'a2' }]));
    expect(next.clips[m.C].trackId).toBe('a2');
    expect(m.graph.update(next)).toBe(false);
    const path = wayOut(sourceAt(m.ctx, 100));
    expect(kinds(path)).toBe(INSIDE);
    expect(path[5]).toBe(m.send);
    expect(path[6]).not.toBe(m.trackInput);
    expect(m.still()).toEqual(m.before);
  });

  it('keeps its nodes through edits elsewhere and from one play to the next, and lets them go with it', async () => {
    const m = await playing();
    const other = put(m.q, clip('z', 'audio', 'a2', 0, 30));
    expect(m.graph.update(other)).toBe(false);
    expect(m.graph.update(patch(other, 'z', { volume: -2 }))).toBe(false);
    expect(kinds(wayOut(sourceAt(m.ctx, 100)))).toBe(INSIDE);
    expect(m.still()).toEqual(m.before);

    // Played again, the voices are new and the rest is what it was, with its envelope written anew.
    const was = m.ctx.count();
    m.graph.start(other, session());
    await m.graph.pump();
    const now = m.ctx.count();
    expect([now.gain - was.gain, now.panner - was.panner, now.biquad - was.biquad]).toEqual([3, 3, 0]);
    expect(m.send.gain.written).toBe(2);
    expect(wayOut(sourceAt(m.ctx, 100))[5]).toBe(m.send);

    const gone = apply(other, [{ op: 'removeClip', id: m.C }]);
    expect(m.graph.update(gone)).toBe(true);
    expect([m.send.outs.size, m.innerInput.outs.size, m.innerFader.outs.size]).toEqual([0, 0, 0]);
    m.graph.start(gone, session());
    await m.graph.pump();
    expect(m.ctx.playing().every((n) => kinds(wayOut(n)) === FLAT)).toBe(true);
    // Back again, it is built anew.
    m.graph.start(other, session());
    await m.graph.pump();
    const again = wayOut(sourceAt(m.ctx, 100));
    expect(kinds(again)).toBe(INSIDE);
    expect(again[5]).not.toBe(m.send);
  });

  it('gives a compound clip that is added a voice at the next look, without beginning anew', async () => {
    const m = await playing();
    const next = apply(m.q, [{ op: 'addClip', clip: { ...m.q.clips[m.C], id: 'D', start: 400 } }]);
    expect(m.graph.update(next)).toBe(false);
    expect(m.still()).toEqual(m.before);
    await m.graph.pump();
    expect(kinds(wayOut(sourceAt(m.ctx, 400)))).toBe(INSIDE);
    expect(wayOut(sourceAt(m.ctx, 400))[5]).not.toBe(m.send);
  });
});

describe('sound that a compound clip is without', () => {
  it('is reported under the compound clip on the timeline, with which clip inside it is', async () => {
    const { p, q, C } = pair({ y: { assetId: 'gone' } });
    const flat = await mixed(p);
    expect(flat.problems).toStrictEqual([[{ clipId: 'y', assetId: 'gone', reason: 'missing' }, 200 / 30]]);

    const made = await mixed(q);
    expect(made.problems).toStrictEqual([
      [{ clipId: C, key: `${C}/y`, assetId: 'gone', reason: 'missing' }, 200 / 30],
    ]);
    // The rest of it sounds.
    expect(differ(heardOn(made.ctx), heardOn(flat.ctx))).toBe('');
    expect(heardOn(made.ctx).size).toBe(at(50));

    // Its sound ends where the compound clip stops showing it.
    const t = apply(q, trimClips(q, [C], 'end', -15));
    expect((await mixed(t)).problems.map(([, until]) => until)).toEqual([185 / 30]);

    // Two deep, it is still the clip of the timeline that is named.
    const outer = make(q, [C]);
    const D = (outer.snd as Clip).id;
    expect((await mixed(outer.q)).problems).toStrictEqual([
      [{ clipId: D, key: `${D}/${C}/y`, assetId: 'gone', reason: 'missing' }, 200 / 30],
    ]);
  });
});

describe('the decodes a render in chunks carries along', () => {
  it('are one for each voice of a clip, and the clip’s own as before', () => {
    const runs = new AudioRuns();
    const c = clip('x', 'audio', 'a1', 0, 10);
    expect(runs.of(c)).toBe(runs.of(c));
    expect(runs.of(c)).toBe(runs.of(c, 'x'));
    expect(runs.of(c, 'C/x')).toBe(runs.of({ ...c, start: 50 }, 'C/x'));
    expect(runs.of(c, 'C/x')).not.toBe(runs.of(c, 'D/x'));
    expect(runs.of(c, 'C/x')).not.toBe(runs.of(c));
    expect(runs.of({ ...c, assetId: 'other' })).not.toBe(runs.of(c));
  });
});

describe('whether a project makes sound', () => {
  it('goes by what plays, inside compound clips as well', () => {
    const { p, q, C, seq, inner } = pair();
    expect(hasAudibleAudio(stage())).toBe(false);
    expect(hasAudibleAudio(p)).toBe(true);
    expect(hasAudibleAudio(q)).toBe(true);
    expect(hasAudibleAudio(viewOf(q, seq))).toBe(true);
    const silent: [string, Project][] = [
      ['on a muted track', apply(q, [{ op: 'updateTrack', id: 'a1', patch: { muted: true } }])],
      ['muted', patch(q, C, { audioMuted: true })],
      ['off', patch(q, C, { enabled: false })],
      ['at another speed', patch(q, C, { speed: 2 })],
      ['with its track muted', apply(q, [{ op: 'updateTrack', id: inner, patch: { muted: true } }])],
      ['with its clips muted', patch(patch(q, 'x', { audioMuted: true }), 'y', { audioMuted: true })],
      ['showing a stretch with no clip', patch(q, C, { sourceIn: 300 / 30 })],
    ];
    for (const [what, project] of silent) expect(hasAudibleAudio(project), what).toBe(false);
    // A clip of the timeline that has lost its file is silent and counts, as it always has.
    expect(hasAudibleAudio(patch(p, 'y', { assetId: null }))).toBe(true);
    expect(hasAudibleAudio(patch(patch(p, 'x', { assetId: null }), 'y', { assetId: null }))).toBe(true);
  });

  it('is asked of some frames alone as well', () => {
    const { p, q } = pair();
    const lost = patch(patch(p, 'x', { assetId: null }), 'y', { assetId: null });
    for (const [what, project] of [
      ['plain', p],
      ['inside a compound clip', q],
      ['lost', lost],
    ] as const) {
      const heard = (from: number, to: number) => hasAudibleAudio(project, { in: from, out: to });
      expect([heard(0, 100), heard(0, 101), heard(120, 130), heard(199, 300), heard(200, 300)], what).toEqual(
        [false, true, true, true, false],
      );
    }
  });
});
