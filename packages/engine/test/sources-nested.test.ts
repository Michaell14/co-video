/**
 * The decoders of clips inside compound clips. A clip inside a compound clip is in the picture once
 * for every clip that shows the compound, at a frame of its own each time, and each of those
 * showings has to have its own decoder: one decoder asked for two places in its file serves neither.
 *
 * The decoder here is a stand-in: a file of twenty seconds at thirty frames a second whose frames
 * know only their time. What is tested is which decoders the source manager starts, where, which
 * frame it puts up for which layer, and what it reports; the frames themselves are resolved by
 * the real `resolveFrame` from real projects.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyEdits,
  ASSET_DEFAULTS,
  DEFAULT_GRADE,
  emptyProject,
  framesToSeconds,
  makeClip,
  makeTrack,
  makeTransition,
  resolveFrame,
  upcomingVideo,
  viewOf,
  type Asset,
  type Clip,
  type ClipLayer,
  type Edit,
  type FrameDesc,
  type Project,
} from '@tandem/core';

const FPS = 30;

/**
 * What the stand-in decoders did: every start with the stretch it was asked for, and frames not yet
 * closed. With `rounds` the file has its times in whole milliseconds, as a WebM has, the frames in
 * front of number `lacks` do not decode, and each frame takes `takes` milliseconds.
 */
const decoder = vi.hoisted(() => ({
  starts: [] as { from: number; until: number }[],
  live: 0,
  rounds: false,
  lacks: 0,
  takes: 0,
}));

vi.mock('mediabunny', () => {
  const fps = 30;
  const seconds = 20;
  class VideoSample {
    duration = 1 / fps;
    format: string | null = null;
    squarePixelWidth = 320;
    squarePixelHeight = 180;
    codedWidth = 320;
    codedHeight = 180;
    private closed = false;
    constructor(public timestamp: number) {
      if (decoder.rounds) this.timestamp = Math.round(timestamp * 1000) / 1000;
      decoder.live++;
    }
    setTimestamp(t: number): void {
      this.timestamp = t;
    }
    close(): void {
      if (!this.closed) decoder.live--;
      this.closed = true;
    }
    toCanvasImageSource(): { ts: number } {
      return { ts: this.timestamp };
    }
  }
  class VideoSampleSink {
    constructor(readonly track: unknown) {}
    /** The frames from the one on screen at `from` on, each a moment after the one before. */
    async *samples(from = 0, until = Infinity): AsyncGenerator<VideoSample, void> {
      decoder.starts.push({ from, until });
      await new Promise((r) => setTimeout(r, 3));
      for (let i = Math.max(0, Math.floor(from * fps + 1e-6)); i < seconds * fps; i++) {
        if (i / fps >= until) return;
        if (i < decoder.lacks) continue;
        await new Promise((r) => setTimeout(r, decoder.takes));
        yield new VideoSample(i / fps);
      }
    }
  }
  /** A key frame at every second. */
  class EncodedPacketSink {
    async getKeyPacket(at: number) {
      return { timestamp: Math.floor(at) };
    }
  }
  return { VideoSample, VideoSampleSink, EncodedPacketSink };
});

import { SourceManager, type SourceProblem } from '../src/media/sources';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * A source manager on a graphics context that only remembers which frame was last written into
 * which texture, and a library in which the assets named in `absent` are not to be had.
 */
function rig(absent: string[] = []) {
  const written = new Map<unknown, number>();
  const reads: string[] = [];
  let bound: unknown = null;
  let textures = 0;
  const real: Record<string, unknown> = {
    bindTexture: (_target: number, tex: unknown) => {
      bound = tex;
    },
    texImage2D: (...args: unknown[]) => {
      const src = args[args.length - 1] as { ts?: number } | null;
      if (src && typeof src.ts === 'number') written.set(bound, src.ts);
    },
  };
  const gl = new Proxy(real, {
    get: (t, k) =>
      typeof k === 'string' && k in t ? t[k] : typeof k === 'string' && /^[A-Z0-9_]+$/.test(k) ? 0 : () => {},
  });
  const glx = { gl, createTexture: () => ({ id: textures++ }), caps: { maxTextureSize: 8192 } };
  const library = {
    open: async (assetId: string) =>
      absent.includes(assetId)
        ? 'missing'
        : { video: {}, videoDecodable: true, videoStart: 0, videoEnds: null, rotation: 0, videoScale: 1 },
    read: async (assetId: string) => {
      reads.push(assetId);
      return 'missing';
    },
    invalidate: () => {},
  };
  const sm = new SourceManager(glx as never, library as never);
  /** The frame of the file that is up for `layer` once it has been asked for the way the compositor asks. */
  const shown = (project: Project, layer: ClipLayer): number | null => {
    const tex = sm.getTexture(layer, project, 320, 180);
    return tex ? Math.round(written.get(tex.tex)! * FPS) : null;
  };
  const keys = (): string[] =>
    Array.from((sm as unknown as { cursors: Map<string, unknown> }).cursors.keys()).sort();
  return { sm, shown, keys, reads };
}

/** Every layer of `desc` that shows a video file, those inside compound clips too. */
function videoLayers(desc: FrameDesc | null | undefined, out: ClipLayer[] = []): ClipLayer[] {
  for (const layer of desc?.layers ?? []) {
    for (const l of layer.kind === 'clip' ? [layer.layer] : [layer.a, layer.b]) {
      if (!l) continue;
      if (l.inner !== undefined) videoLayers(l.inner, out);
      else if (l.clip.type === 'video' && l.clip.assetId) out.push(l);
    }
  }
  return out;
}

/** The frame of its file a layer should show. */
const wanted = (l: ClipLayer): number => Math.floor(l.sourceTime * FPS + 1e-6);

const asset = (id: string, kind: Asset['kind'] = 'video'): Asset => ({
  ...ASSET_DEFAULTS,
  id,
  name: `${id}.bin`,
  kind,
  duration: kind === 'video' ? 20 : 0,
  width: 320,
  height: 180,
  hasVideo: kind === 'video',
});

const settings = { width: 320, height: 180, fpsNum: FPS, fpsDen: 1 };
const sequence = (id: string): Edit => ({ op: 'addSequence', sequence: { id, name: id, createdAt: 0 } });
const video = (id: string, trackId: string, init: Partial<Clip>): Clip =>
  makeClip('video', trackId, { id, assetId: 'a', ...init });
/** A clip that shows the sequence `seq` from its frame `from` on. */
const instance = (id: string, trackId: string, seq: string, from: number, init: Partial<Clip>): Clip =>
  makeClip('video', trackId, {
    id,
    seqId: seq,
    assetId: null,
    sourceIn: framesToSeconds(from, { ...emptyProject(settings).settings }),
    ...init,
  });

/**
 * A project whose sequence X holds one long video clip `c`, which starts ten frames into its file.
 * `main` puts clips on the main timeline: it is given the ids of two of its video tracks.
 */
function withX(main: (v1: string, v2: string) => Clip[], inner: Partial<Clip> = {}): Project {
  const [v1, v2] = [makeTrack('video', 0), makeTrack('video', 1)];
  const x1 = makeTrack('video', 0, undefined, 'X');
  return applyEdits(emptyProject(settings), [
    { op: 'addAsset', asset: asset('a') },
    { op: 'addTrack', track: v1 },
    { op: 'addTrack', track: v2 },
    sequence('X'),
    { op: 'addTrack', track: x1 },
    {
      op: 'addClip',
      clip: video('c', x1.id, { start: 0, duration: 400, sourceIn: framesToSeconds(10, settings), ...inner }),
    },
    ...main(v1.id, v2.id).map((clip): Edit => ({ op: 'addClip', clip })),
  ]);
}

/** X shown twice at once: from its start on the lower track, and from frame 200 on the upper. */
const twice = (): Project =>
  withX((v1, v2) => [
    instance('lower', v1, 'X', 0, { start: 0, duration: 90 }),
    instance('upper', v2, 'X', 200, { start: 0, duration: 90 }),
  ]);

beforeEach(() => {
  decoder.starts.length = 0;
  decoder.rounds = false;
  decoder.lacks = 0;
  decoder.takes = 0;
});

describe('a clip on the timeline being drawn, as before there were compound clips', () => {
  it('has one decoder, kept under its own id, and reports under it', async () => {
    const t = makeTrack('video', 0);
    const p = applyEdits(emptyProject(settings), [
      { op: 'addAsset', asset: asset('a') },
      { op: 'addTrack', track: t },
      { op: 'addClip', clip: video('c1', t.id, { start: 0, duration: 60 }) },
      { op: 'addClip', clip: video('c2', t.id, { start: 60, duration: 60, assetId: 'gone' }) },
    ]);
    const { sm, shown, keys } = rig(['gone']);
    sm.sequential = true;
    for (let f = 0; f < 12; f++) {
      const desc = resolveFrame(p, f);
      expect(await sm.prepare(p, desc, true)).toEqual([]);
      expect(shown(p, videoLayers(desc)[0])).toBe(f);
    }
    expect(keys()).toEqual(['c1']);
    expect(decoder.starts).toHaveLength(1);
    expect(await sm.prepare(p, resolveFrame(p, 70), true)).toEqual<SourceProblem[]>([
      { clipId: 'c2', key: 'c2', assetId: 'gone', part: 'video', reason: 'missing' },
    ]);
    sm.dispose();
    expect(decoder.live).toBe(0);
  });
});

describe('one clip inside a compound clip that two clips show at once, at different frames', () => {
  it('has a decoder for each showing, and frame after frame both show the right frame without a new start', async () => {
    const p = twice();
    const { sm, shown, keys } = rig();
    sm.sequential = true;
    let slowest = 0;
    for (let f = 0; f < 40; f++) {
      const desc = resolveFrame(p, f);
      const layers = videoLayers(desc);
      expect(layers.map((l) => l.key)).toEqual(['lower/c', 'upper/c']);
      expect(layers.map(wanted)).toEqual([10 + f, 210 + f]);
      const t0 = performance.now();
      expect(await sm.prepare(p, desc, true)).toEqual([]);
      slowest = Math.max(slowest, performance.now() - t0);
      expect(layers.map((l) => shown(p, l))).toEqual([10 + f, 210 + f]);
      sm.releaseUnused();
      sm.collect();
    }
    expect(keys()).toEqual(['lower/c', 'upper/c']);
    expect(sm.stats().decoders).toBe(2);
    // One seek each, and neither ever waits for the other: nothing like the eight seconds a frame
    // is given before it counts as lost.
    expect(decoder.starts.map((s) => Math.round(s.from * FPS))).toEqual([10, 210]);
    expect(slowest).toBeLessThan(2000);
    sm.dispose();
    expect(decoder.live).toBe(0);
  });

  it('plays: each tick both showings are up to date, on the two decoders they started with', async () => {
    const p = twice();
    const { sm, shown } = rig();
    sm.sequential = true;
    let exact = 0;
    let judged = 0;
    for (let f = 0; f < 60; f++) {
      const desc = resolveFrame(p, f);
      void sm.prepare(p, desc, false);
      const layers = videoLayers(desc);
      const up = layers.map((l) => shown(p, l));
      sm.collect();
      if (f >= 20) {
        judged += 2;
        exact += up.filter((frame, i) => frame === wanted(layers[i])).length;
      }
      await sleep(12);
    }
    expect(judged).toBe(80);
    expect(exact).toBe(80);
    expect(decoder.starts).toHaveLength(2);
    sm.dispose();
  });

  it('at rest: the viewer settles after a few redraws, with two decoders started once each', async () => {
    const p = twice();
    const { sm, shown } = rig();
    let dirty = true;
    let draws = 0;
    sm.onInvalidate = () => {
      dirty = true;
    };
    const desc = resolveFrame(p, 30);
    const layers = videoLayers(desc);
    let up: (number | null)[] = [];
    const until = performance.now() + 1500;
    while (performance.now() < until) {
      if (dirty) {
        dirty = false;
        void sm.prepare(p, desc, false);
        up = layers.map((l) => shown(p, l));
        sm.collect();
        draws++;
      }
      await sleep(5);
    }
    expect(up).toEqual([40, 240]);
    expect(decoder.starts).toHaveLength(2);
    // One to ask for them, and one for each of the two pictures that then come.
    expect(draws).toBeLessThanOrEqual(3);
    sm.dispose();
  });

  it('has the frame that is wanted up at rest, also in a file that rounds its times', async () => {
    decoder.rounds = true;
    const p = twice();
    const { sm, shown } = rig();
    // A viewer at rest draws again only when it is told to.
    let desc: FrameDesc;
    let up: (number | null)[] = [];
    const draw = () => {
      void sm.prepare(p, desc, false);
      up = videoLayers(desc).map((l) => shown(p, l));
    };
    sm.onInvalidate = draw;
    for (const f of [3, 70, 4, 71, 5, 72]) {
      desc = resolveFrame(p, f);
      draw();
      await sleep(80);
      expect(up).toEqual([f + 10, f + 210]);
    }
    sm.dispose();
  });

  it('shows on a long way to the wanted frame that something moves', async () => {
    const p = twice();
    const { sm, shown } = rig();
    await sm.prepare(p, resolveFrame(p, 5), true);
    decoder.takes = 8;
    const desc = resolveFrame(p, 45);
    const lower = videoLayers(desc)[0];
    const seen: (number | null)[] = [];
    sm.onInvalidate = () => seen.push(shown(p, lower));
    await sm.prepare(p, desc, true);
    expect(seen.at(-1)).toBe(55);
    expect(seen.filter((frame) => frame! > 20 && frame! < 55).length).toBeGreaterThan(0);
    sm.dispose();
  });

  it('tells of the frames that are wanted, and not of each that is decoded behind them or on the way', async () => {
    const p = twice();
    const { sm, shown } = rig();
    let told = 0;
    sm.onInvalidate = () => told++;
    await sm.prepare(p, resolveFrame(p, 5), true);
    await sleep(60);
    expect(told).toBe(2);
    const starts = decoder.starts.length;
    told = 0;
    const desc = resolveFrame(p, 45);
    await sm.prepare(p, desc, true);
    expect(videoLayers(desc).map((l) => shown(p, l))).toEqual([55, 255]);
    // No new start: both decoders went on through forty frames.
    expect(decoder.starts).toHaveLength(starts);
    expect(told).toBeGreaterThanOrEqual(2);
    expect(told).toBeLessThan(12);
    sm.dispose();
  });

  it('moved far away while at rest, each showing seeks once and neither disturbs the other', async () => {
    const p = twice();
    const { sm, shown } = rig();
    for (const f of [5, 80, 6]) {
      const desc = resolveFrame(p, f);
      expect(await sm.prepare(p, desc, true)).toEqual([]);
      expect(videoLayers(desc).map((l) => shown(p, l))).toEqual([10 + f, 210 + f]);
    }
    // Frame 5, then 80 (out of reach of what is decoded ahead), then back: two seeks a move.
    expect(decoder.starts).toHaveLength(6);
    sm.dispose();
  });
});

describe('which way a file runs', () => {
  /** Frames 0…39 of `p` asked for in order as an export asks, each layer checked; the decoder starts it took. */
  async function run(p: Project, expectBackwards: boolean): Promise<number> {
    const { sm, shown } = rig();
    sm.sequential = true;
    for (let f = 0; f < 40; f++) {
      const desc = resolveFrame(p, f);
      const [l] = videoLayers(desc);
      expect(l.backwards).toBe(expectBackwards);
      expect(await sm.prepare(p, desc, true)).toEqual([]);
      expect(shown(p, l)).toBe(wanted(l));
      sm.releaseUnused();
    }
    sm.dispose();
    return decoder.starts.length;
  }

  it('is read off the layer: a compound clip played backwards runs the files in it backwards', async () => {
    const p = withX((v1) => [instance('rev', v1, 'X', 0, { start: 0, duration: 60, reverse: true })]);
    const first = videoLayers(resolveFrame(p, 0))[0];
    expect(first.clip.reverse).toBe(false);
    expect(wanted(first)).toBe(10 + 59);
    // Runs decoded behind the playhead. A decoder told that its file runs forwards would be sent
    // back by a seek for every one of the forty frames.
    expect(await run(p, true)).toBeLessThanOrEqual(6);
  });

  it('a reversed clip inside a compound clip played backwards runs forwards again', async () => {
    const p = withX((v1) => [instance('rev', v1, 'X', 0, { start: 0, duration: 60, reverse: true })], {
      duration: 60,
      reverse: true,
    });
    const first = videoLayers(resolveFrame(p, 0))[0];
    expect(first.clip.reverse).toBe(true);
    expect(wanted(first)).toBe(10);
    expect(await run(p, false)).toBe(1);
  });

  it('a compound clip at double speed moves through its files two frames at a time, on one decoder', async () => {
    const p = withX((v1) => [instance('fast', v1, 'X', 0, { start: 0, duration: 60, speed: 2 })]);
    expect([0, 1, 7].map((f) => wanted(videoLayers(resolveFrame(p, f))[0]))).toEqual([10, 12, 24]);
    expect(await run(p, false)).toBe(1);
  });
});

describe('what is wrong inside a compound clip', () => {
  /** Main shows X through `outer`; X holds a video clip, a still with a look, and Y; Y holds a video clip. */
  function nested(): Project {
    const v = [0, 1, 2].map((i) => makeTrack('video', i));
    const x = [0, 1, 2].map((i) => makeTrack('video', i, undefined, 'X'));
    const y = makeTrack('video', 0, undefined, 'Y');
    return applyEdits(emptyProject(settings), [
      ...['a', 'gone'].map((id): Edit => ({ op: 'addAsset', asset: asset(id) })),
      { op: 'addAsset', asset: asset('still', 'image') },
      { op: 'addAsset', asset: asset('look', 'lut') },
      ...v.map((track): Edit => ({ op: 'addTrack', track })),
      sequence('X'),
      sequence('Y'),
      ...x.map((track): Edit => ({ op: 'addTrack', track })),
      { op: 'addTrack', track: y },
      { op: 'addClip', clip: video('deep', y.id, { start: 0, duration: 100, assetId: 'gone' }) },
      { op: 'addClip', clip: video('vid', x[0].id, { start: 0, duration: 100, assetId: 'gone' }) },
      {
        op: 'addClip',
        clip: makeClip('image', x[1].id, {
          id: 'pic',
          start: 0,
          duration: 100,
          assetId: 'still',
          grade: { ...DEFAULT_GRADE, lutId: 'look' },
        }),
      },
      { op: 'addClip', clip: instance('mid', x[2].id, 'Y', 0, { start: 0, duration: 100 }) },
      { op: 'addClip', clip: instance('outer', v[0].id, 'X', 0, { start: 0, duration: 100 }) },
      { op: 'addClip', clip: video('plain', v[1].id, { start: 0, duration: 100, assetId: 'gone' }) },
    ]);
  }

  it('is told under the clip of the timeline drawn that shows it, with the showing it is about', async () => {
    const p = nested();
    const { sm, reads } = rig(['gone']);
    const problems = await sm.prepare(p, resolveFrame(p, 5), true);
    const brief = problems.map((q) => `${q.clipId} ${q.key} ${q.part}:${q.reason} ${q.assetId}`).sort();
    expect(brief).toEqual([
      'outer outer/mid/deep video:missing gone',
      'outer outer/pic image:missing still',
      'outer outer/pic lut:missing look',
      'outer outer/vid video:missing gone',
      'plain plain video:missing gone',
    ]);
    // The still and the look inside the compound clip were asked for, in that one go.
    expect(reads.sort()).toEqual(['look', 'still']);
    // Every clip named is one of the timeline that was drawn.
    for (const q of problems) expect(p.clips[q.clipId]).toBeDefined();
    sm.dispose();
  });

  it('is told under the clip itself when the compound clip is the timeline being drawn', async () => {
    const p = nested();
    const open = viewOf(p, 'X');
    const { sm } = rig(['gone']);
    const problems = await sm.prepare(open, resolveFrame(open, 5), true);
    expect(problems.map((q) => `${q.clipId} ${q.key} ${q.part}`).sort()).toEqual([
      'mid mid/deep video',
      'pic pic image',
      'pic pic lut',
      'vid vid video',
    ]);
    for (const q of problems) expect(open.clips[q.clipId]).toBeDefined();
    sm.dispose();
  });

  it('both sides of a transition between compound clips are got ready, each under its own clip', async () => {
    const fade = makeTransition('crossDissolve', 10);
    const p = withX(
      (v1) => [
        instance('left', v1, 'X', 0, { start: 0, duration: 30 }),
        instance('right', v1, 'X', 100, { start: 30, duration: 30, transIn: fade }),
      ],
      { assetId: 'gone' },
    );
    const desc = resolveFrame(p, 30);
    expect(desc.layers[0].kind).toBe('transition');
    const { sm } = rig(['gone']);
    const problems = await sm.prepare(p, desc, true);
    expect(problems.map((q) => `${q.clipId} ${q.key}`).sort()).toEqual(['left left/c', 'right right/c']);
    sm.dispose();
  });
});

describe('a place in a file that has no picture', () => {
  it('is told of as soon as that is known, and not left with the picture from before', async () => {
    decoder.lacks = 30;
    const t = makeTrack('video', 0);
    const p = applyEdits(emptyProject(settings), [
      { op: 'addAsset', asset: asset('a') },
      { op: 'addTrack', track: t },
      { op: 'addClip', clip: video('c1', t.id, { start: 0, duration: 300 }) },
    ]);
    const { sm, shown } = rig();
    let desc = resolveFrame(p, 200);
    let up: number | null = null;
    const draw = () => {
      void sm.prepare(p, desc, false);
      up = shown(p, videoLayers(desc)[0]);
    };
    // Looked at right after the other, when a picture on the way would not be shown yet.
    const there = new Promise<void>((resolve) => {
      sm.onInvalidate = () => {
        draw();
        if (up === 200) resolve();
      };
    });
    draw();
    await there;
    desc = resolveFrame(p, 15);
    draw();
    await sleep(300);
    expect(up).toBeNull();
    sm.dispose();
  });
});

describe('decoders changing hands and being let go', () => {
  it('a compound clip cut in two carries on with the decoders of its first piece', async () => {
    const p = withX((v1) => [
      instance('one', v1, 'X', 0, { start: 0, duration: 30 }),
      instance('two', v1, 'X', 30, { start: 30, duration: 30 }),
    ]);
    const { sm, shown, keys } = rig();
    sm.sequential = true;
    const seen: string[] = [];
    for (let f = 20; f < 40; f++) {
      const desc = resolveFrame(p, f);
      const [l] = videoLayers(desc);
      expect(await sm.prepare(p, desc, true)).toEqual([]);
      expect(shown(p, l)).toBe(10 + f);
      seen.push(keys().join());
      sm.releaseUnused();
    }
    expect(seen[9]).toBe('one/c');
    expect(seen[10]).toBe('two/c');
    expect(decoder.starts).toHaveLength(1);
    sm.dispose();
  });

  it('a decoder started ahead for a showing is the one that showing then uses', async () => {
    const p = withX((v1) => [instance('late', v1, 'X', 50, { start: 30, duration: 60 })]);
    const { sm, shown, keys } = rig();
    sm.sequential = true;
    const coming = upcomingVideo(p, 10, 40);
    expect(coming.map((l) => `${l.key} ${wanted(l)}`)).toEqual(['late/c 60']);
    sm.prewarm(
      coming.map((l) => ({
        key: l.key,
        assetId: l.clip.assetId!,
        backwards: l.backwards,
        sourceTime: l.sourceTime,
      })),
    );
    // Frames without it in the picture do not cost it its decoder.
    for (let f = 10; f < 30; f++) {
      await sm.prepare(p, resolveFrame(p, f), false);
      sm.collect();
    }
    expect(keys()).toEqual(['late/c']);
    await sleep(60);
    const desc = resolveFrame(p, 30);
    const t0 = performance.now();
    expect(await sm.prepare(p, desc, true)).toEqual([]);
    expect(performance.now() - t0).toBeLessThan(50);
    expect(shown(p, videoLayers(desc)[0])).toBe(60);
    expect(decoder.starts).toHaveLength(1);
    sm.dispose();
  });

  it('what a frame shows inside its compound clips counts as used by that frame', async () => {
    const p = twice();
    const { sm } = rig();
    sm.sequential = true;
    await sm.prepare(p, resolveFrame(p, 0), true);
    sm.releaseUnused();
    expect(sm.stats().decoders).toBe(2);
    // Past the end of both compound clips nothing is shown, and nothing is kept.
    await sm.prepare(p, resolveFrame(p, 95), true);
    sm.releaseUnused();
    expect(sm.stats().decoders).toBe(0);
    expect(decoder.live).toBe(0);
    sm.dispose();
  });

  it('a file that changes takes the decoders of every showing with it', async () => {
    const p = twice();
    const { sm, keys } = rig();
    await sm.prepare(p, resolveFrame(p, 0), true);
    expect(keys()).toEqual(['lower/c', 'upper/c']);
    sm.resetAsset('a');
    expect(keys()).toEqual([]);
    sm.dispose();
  });
});
