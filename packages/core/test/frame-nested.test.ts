import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  applyEdits,
  assetsInFrame,
  clamp,
  clipEnd,
  clipsOnTrack,
  cutTransitionWindow,
  DEFAULT_GRADE,
  DEFAULT_TEXT,
  easeProgress,
  emptyProject,
  findIndexAtOrBefore,
  FRAME_LIMIT,
  framesToSeconds,
  getTransitionDef,
  IDENTITY_ANIM,
  innerFrameAt,
  MAIN,
  makeClip,
  makeTrack,
  makeTransition,
  MAX_NEST,
  parseProjectFile,
  resolveFrame,
  seedOf,
  sourceTimeAt,
  textAnimAt,
  tracksOf,
  upcomingVideo,
  viewOf,
  visualStateAt,
} from '../src';
import type {
  AnimModifiers,
  Clip,
  ClipLayer,
  Edit,
  FrameDesc,
  ID,
  Layer,
  Project,
  Sequence,
  Track,
  Transition,
  VisualState,
} from '../src';
import { atRate, fixture, FRAME_RATES, random, randomRamp } from './helpers';

// ──────────────────────────────────────────────── the code as it was ──

/** A layer as frames were resolved before there were compound clips. */
interface LayerBefore {
  clip: Clip;
  track: Track;
  localFrame: number;
  sourceTime: number;
  v: VisualState;
  anim: AnimModifiers;
}
type TrackLayerBefore =
  | { kind: 'clip'; layer: LayerBefore }
  | {
      kind: 'transition';
      a: LayerBefore | null;
      b: LayerBefore | null;
      transition: Transition;
      progress: number;
      seed: number;
    };

/**
 * `resolveFrame` as it was before there were compound clips, kept here word for word: what every
 * project without one must still resolve to, field for field.
 */
function resolveFrameBefore(p: Project, frame: number): { frame: number; layers: TrackLayerBefore[] } {
  function layerFor(clip: Clip, track: Track): LayerBefore {
    const localFrame = frame - clip.start;
    let sourceTime = sourceTimeAt(clip, localFrame, p);
    const asset = clip.assetId ? p.assets[clip.assetId] : undefined;
    if (asset && asset.duration > 0) sourceTime = clamp(sourceTime, 0, Math.max(0, asset.duration - 1e-3));
    else if (sourceTime < 0) sourceTime = 0;
    return {
      clip,
      track,
      localFrame,
      sourceTime,
      v: visualStateAt(clip, localFrame),
      anim: clip.text ? textAnimAt(clip, clamp(localFrame, 0, clip.duration)) : IDENTITY_ANIM,
    };
  }
  function resolveTrack(track: Track): TrackLayerBefore | null {
    const all = clipsOnTrack(p, track.id);
    if (!all.length) return null;
    const idx = findIndexAtOrBefore(all, frame);
    let cur: Clip | null = null;
    let curIdx = -1;
    for (let i = idx; i >= 0; i--) {
      const c = all[i];
      if (c.enabled && frame < clipEnd(c)) {
        cur = c;
        curIdx = i;
        break;
      }
      if (frame - c.start > 100000) break;
    }
    const prevEnabled = (from: number): Clip | null => {
      for (let i = from - 1; i >= 0; i--) if (all[i].enabled) return all[i];
      return null;
    };
    const nextEnabled = (from: number): Clip | null => {
      for (let i = from + 1; i < all.length; i++) if (all[i].enabled) return all[i];
      return null;
    };
    if (!cur) return null;
    const mk = (a: Clip | null, b: Clip | null, t: Transition, raw: number, seedId: string) => {
      const def = getTransitionDef(t.type);
      return {
        kind: 'transition' as const,
        a: a ? layerFor(a, track) : null,
        b: b ? layerFor(b, track) : null,
        transition: t,
        progress: easeProgress(def?.ease ?? 'linear', raw),
        seed: seedOf(seedId),
      };
    };
    const prev = prevEnabled(curIdx);
    if (prev && cur.transIn) {
      const w = cutTransitionWindow(prev, cur);
      if (w && frame < cur.start + (w.duration - w.before)) {
        const winStart = cur.start - w.before;
        return mk(prev, cur, cur.transIn, (frame - winStart + 1) / (w.duration + 1), cur.id);
      }
    }
    const next = nextEnabled(curIdx);
    let outgoingCut = false;
    if (next && next.transIn) {
      const w = cutTransitionWindow(cur, next);
      if (w) {
        outgoingCut = true;
        const winStart = next.start - w.before;
        if (frame >= winStart)
          return mk(cur, next, next.transIn, (frame - winStart + 1) / (w.duration + 1), next.id);
      }
    }
    const local = frame - cur.start;
    if (cur.transIn && !(prev && clipEnd(prev) === cur.start)) {
      const d = clamp(Math.round(cur.transIn.duration), 1, cur.duration);
      if (local < d) return mk(null, cur, cur.transIn, (local + 1) / (d + 1), cur.id);
    }
    if (cur.transOut && !outgoingCut) {
      const d = clamp(Math.round(cur.transOut.duration), 1, cur.duration);
      const into = local - (cur.duration - d);
      if (into >= 0) return mk(cur, null, cur.transOut, (into + 1) / (d + 1), cur.id + 'o');
    }
    return { kind: 'clip', layer: layerFor(cur, track) };
  }
  const layers: TrackLayerBefore[] = [];
  for (const track of tracksOf(p).video) {
    if (track.hidden) continue;
    const layer = resolveTrack(track);
    if (layer) layers.push(layer);
  }
  return { frame, layers };
}

/**
 * The clips a player warmed up for before there were compound clips, as it worked them out for a
 * playhead at `frame` looking as far as `horizon`: kept word for word but for where it lived.
 */
function upcomingBefore(
  p: Project,
  frame: number,
  horizon: number,
): { clipId: string; assetId: string; reverse: boolean; sourceTime: number }[] {
  const fps = p.settings.fpsNum / p.settings.fpsDen;
  const continues = (prev: Clip | undefined, clip: Clip): boolean => {
    if (!prev || !prev.enabled || prev.type !== 'video' || prev.assetId !== clip.assetId) return false;
    if (prev.reverse !== clip.reverse || clipEnd(prev) !== clip.start || clip.transIn) return false;
    const next = sourceTimeAt(prev, clip.start - prev.start, p);
    return Math.abs(sourceTimeAt(clip, 0, p) - next) < 0.5 / fps;
  };
  const upcoming: { clipId: string; assetId: string; reverse: boolean; sourceTime: number }[] = [];
  for (const track of tracksOf(p).video) {
    if (track.hidden) continue;
    const clips = clipsOnTrack(p, track.id);
    for (let i = findIndexAtOrBefore(clips, frame) + 1; i < clips.length; i++) {
      const clip = clips[i];
      if (clip.start > horizon) break;
      if (clip.type !== 'video' || !clip.assetId || !clip.enabled) continue;
      if (continues(clips[i - 1], clip)) continue;
      const lead = clip.transIn ? Math.floor(clip.transIn.duration / 2) : 0;
      const first = clip.start - lead;
      if (first <= frame) continue;
      const desc = resolveFrameBefore(p, Math.max(first, 0));
      let found: LayerBefore | null = null;
      for (const l of desc.layers) {
        if (l.kind === 'clip' && l.layer.clip.id === clip.id) found = l.layer;
        else if (l.kind === 'transition') {
          if (l.b?.clip.id === clip.id) found = l.b;
          else if (l.a?.clip.id === clip.id) found = l.a;
        }
      }
      if (found)
        upcoming.push({
          clipId: clip.id,
          assetId: clip.assetId,
          reverse: clip.reverse,
          sourceTime: found.sourceTime,
        });
    }
  }
  return upcoming;
}

// ─────────────────────────────────────────────────────────── helpers ──

/** The clip layers of a frame's own layers, both sides of a transition among them. */
function clipLayers(desc: FrameDesc | { layers: Layer[] }): ClipLayer[] {
  const out: ClipLayer[] = [];
  for (const l of desc.layers) {
    if (l.kind === 'clip') out.push(l.layer);
    else {
      if (l.a) out.push(l.a);
      if (l.b) out.push(l.b);
    }
  }
  return out;
}

/** Every clip layer of a frame, those inside compound clips too, outermost first. */
function everyLayer(desc: FrameDesc | null | undefined): ClipLayer[] {
  if (!desc) return [];
  return clipLayers(desc).flatMap((l) => [l, ...everyLayer(l.inner)]);
}

/** The one layer of `desc` (not inside a compound clip) that draws the clip `id`. */
function layerOf(desc: FrameDesc | null | undefined, id: ID): ClipLayer {
  const found = desc ? clipLayers(desc).filter((l) => l.clip.id === id) : [];
  if (found.length !== 1) throw new Error(`${found.length} layers for clip ${id}`);
  return found[0];
}

/** A layer without what compound clips added to it. */
function bare(l: ClipLayer | null): LayerBefore | null {
  if (!l) return null;
  const { clip, track, localFrame, sourceTime, v, anim } = l;
  return { clip, track, localFrame, sourceTime, v, anim };
}

/** A frame without what compound clips added to its layers, and with nothing of what is inside them. */
function bareFrame(desc: FrameDesc): { frame: number; layers: TrackLayerBefore[] } {
  return {
    frame: desc.frame,
    layers: desc.layers.map((l) =>
      l.kind === 'clip'
        ? { kind: 'clip', layer: bare(l.layer) as LayerBefore }
        : { ...l, a: bare(l.a), b: bare(l.b) },
    ),
  };
}

/**
 * `inner`, a frame drawn inside compound clips, is the frame `open` of the same sequence drawn on
 * its own, but for the keys, which begin with `prefix`, and the direction, which is the other way
 * round when `flipped`. All the way down.
 */
function expectSameFrame(
  inner: FrameDesc | null | undefined,
  open: FrameDesc,
  prefix: string,
  flipped: boolean,
) {
  if (!inner) throw new Error('nothing is drawn where a frame was expected');
  expect(bareFrame(inner)).toEqual(bareFrame(open));
  const a = clipLayers(inner);
  const b = clipLayers(open);
  expect(a.length).toBe(b.length);
  a.forEach((l, i) => {
    expect(l.key).toBe(prefix + b[i].key);
    expect(l.backwards).toBe(flipped ? !b[i].backwards : b[i].backwards);
    expect('inner' in l).toBe('inner' in b[i]);
    if (b[i].inner) expectSameFrame(l.inner, b[i].inner as FrameDesc, prefix, flipped);
    else if ('inner' in b[i]) expect(l.inner).toBeNull();
  });
}

const sequence = (id: ID): Edit => ({ op: 'addSequence', sequence: { id, name: id, createdAt: 0 } });
const add = (clip: Clip): Edit => ({ op: 'addClip', clip });
const track = (t: Track): Edit => ({ op: 'addTrack', track: t });

/** The picture of a compound clip: a clip on `trackId` that shows `seqId` from its frame `from` on. */
function instance(
  p: Project,
  trackId: ID,
  seqId: ID,
  start: number,
  duration: number,
  from: number,
  init: Partial<Clip> = {},
): Clip {
  return makeClip('video', trackId, {
    seqId,
    assetId: null,
    start,
    duration,
    sourceIn: framesToSeconds(from, p.settings),
    ...init,
  });
}

/** A clip of the fixture's 60-second file. */
const take = (trackId: ID, start: number, duration: number, init: Partial<Clip> = {}): Clip =>
  makeClip('video', trackId, { assetId: 'asset1', start, duration, ...init });

/**
 * The fixture with a compound clip on V1: the sequence 'X' holds a take on its lower track over
 * frames 100…160 and a title on its upper one over 120…180, and the clip `inst` shows it from
 * frame 100 on, starting at frame 10 of the main timeline.
 */
function withCompound(rate: readonly [number, number] = [30, 1], init: Partial<Clip> = {}) {
  const f = atRate(rate);
  const xv1 = makeTrack('video', 0, undefined, 'X');
  const xv2 = makeTrack('video', 1, undefined, 'X');
  const xa = take(xv1.id, 100, 60, { sourceIn: 2 });
  const xb = makeClip('text', xv2.id, { start: 120, duration: 60, text: { ...DEFAULT_TEXT, content: 'Hi' } });
  const inst = instance(f.p, f.v1.id, 'X', 10, 60, 100, init);
  const p = applyEdits(f.p, [sequence('X'), track(xv1), track(xv2), add(xa), add(xb), add(inst)]);
  return { ...f, p, xv1, xv2, xa, xb, inst };
}

/**
 * Compound clips one inside the other, `depth` of them: 'X1' is shown by the clip 'i1' on the main
 * timeline, 'X2' by 'i2' in 'X1', and so on, and the last holds the take 'leaf'. Each clip starts
 * at frame 0 of its timeline and shows its sequence from that sequence's frame `step` on.
 */
function chain(depth: number, step = 10) {
  const f = fixture();
  const edits: Edit[] = [];
  let holder: Track = f.v1;
  for (let d = 1; d <= depth; d++) {
    const seq = `X${d}`;
    edits.push(sequence(seq));
    edits.push(add(instance(f.p, holder.id, seq, 0, 50, step, { id: `i${d}` })));
    holder = makeTrack('video', 0, undefined, seq);
    edits.push(track(holder));
  }
  edits.push(add(take(holder.id, 0, 400, { id: 'leaf', sourceIn: 1 })));
  return { ...f, p: applyEdits(f.p, edits) };
}

// ─────────────────────────────────────────────────────────────── tests ──

describe('a project without compound clips', () => {
  /** A timeline with something of everything frame resolution looks at. */
  function busy(rate: readonly [number, number]): Project {
    const f = atRate(rate);
    const rnd = random(11);
    const v3 = makeTrack('video', 2);
    const hidden = { ...makeTrack('video', 3), hidden: true };
    const zoom = [
      { t: 0, v: 0.5, e: 'linear' as const },
      { t: 40, v: 1.5, e: 'linear' as const },
    ];
    return applyEdits(f.p, [
      track(v3),
      track(hidden),
      // A cut with a dissolve, a clip that fades in from nothing and one that fades out to nothing.
      add(take(f.v1.id, 0, 60, { id: 'a', sourceIn: 3 })),
      add(take(f.v1.id, 60, 60, { id: 'b', sourceIn: 20, transIn: makeTransition('crossDissolve', 20) })),
      add(take(f.v1.id, 150, 40, { id: 'c', transIn: makeTransition('crossDissolve', 12) })),
      add(take(f.v1.id, 200, 40, { id: 'd', transOut: makeTransition('crossDissolve', 12) })),
      // Near the end of the file, where the source time is held back; two pieces of one take.
      add(take(f.v1.id, 260, 90, { id: 'e', sourceIn: 58.5 })),
      add(take(f.v1.id, 350, 30, { id: 'e2', sourceIn: 58.5 + framesToSeconds(90, f.p.settings) })),
      // Speed, backwards, a ramp, a freeze, keyframes, a clip that is switched off, clips that overlap.
      add(take(f.v2.id, 0, 50, { id: 'f', sourceIn: 5, speed: 2.5 })),
      add(take(f.v2.id, 50, 50, { id: 'g', sourceIn: 5, reverse: true })),
      add(take(f.v2.id, 100, 80, { id: 'h', sourceIn: 6, ramp: randomRamp(rnd) })),
      add(take(f.v2.id, 180, 30, { id: 'i', sourceIn: 6, ramp: randomRamp(rnd), reverse: true })),
      add(take(f.v2.id, 210, 30, { id: 'j', sourceIn: 9, freeze: true })),
      add(take(f.v2.id, 240, 60, { id: 'k', keyframes: { scaleX: zoom, opacity: zoom } })),
      add(take(f.v2.id, 300, 40, { id: 'l', enabled: false })),
      add(take(f.v2.id, 320, 60, { id: 'm' })),
      add(take(f.v2.id, 330, 10, { id: 'n' })),
      // Titles, one of them animated, a still without a file, sound on a picture track.
      add(makeClip('text', v3.id, { id: 'o', start: 10, duration: 80, text: { ...DEFAULT_TEXT } })),
      add(
        makeClip('text', v3.id, {
          id: 'q',
          start: 100,
          duration: 80,
          text: {
            ...DEFAULT_TEXT,
            animIn: { type: 'typewriter', duration: 20 },
            animOut: { type: 'slideUp', duration: 15 },
          },
          transIn: makeTransition('crossDissolve', 10),
        }),
      ),
      add(makeClip('image', v3.id, { id: 'r', start: 200, duration: 50, sourceIn: 0 })),
      add(makeClip('audio', v3.id, { id: 's', assetId: 'asset1', start: 260, duration: 50 })),
      add(take(hidden.id, 0, 400, { id: 't' })),
    ]);
  }

  /** The project file written by the code as it was, after a short piece of work on a new project. */
  function recorded(): Project {
    const fixtureFile = readFileSync(new URL('./fixtures/before-sequences.json', import.meta.url), 'utf8');
    const p = parseProjectFile((JSON.parse(fixtureFile) as { file: string }).file);
    if (!p) throw new Error('the recorded project file does not read');
    return p;
  }

  /** Each project, and whether it is one that has something of everything. */
  const projects: [string, () => Project, boolean][] = [
    ['a recorded project', recorded, false],
    ...FRAME_RATES.map((rate): [string, () => Project, boolean] => [
      `a busy timeline at ${rate[0]}/${rate[1]}`,
      () => busy(rate),
      true,
    ]),
  ];

  it.each(projects)(
    '%s resolves to what it did, with a key and a direction on every layer',
    (_, make, full) => {
      const p = make();
      let layers = 0;
      let transitions = 0;
      for (let frame = -5; frame < 420; frame++) {
        const now = resolveFrame(p, frame);
        expect(bareFrame(now)).toEqual(resolveFrameBefore(p, frame));
        for (const l of now.layers) if (l.kind === 'transition') transitions++;
        for (const l of clipLayers(now)) {
          layers++;
          // Nothing of the layer is another object than it was: the clip and its track are the
          // project's own, and the animation of a clip without one is the one shared object.
          expect(l.clip).toBe(p.clips[l.clip.id]);
          expect(l.track).toBe(p.tracks[l.track.id]);
          expect(Object.keys(l)).toEqual([
            'clip',
            'track',
            'localFrame',
            'sourceTime',
            'v',
            'mask',
            'anim',
            'word',
            'key',
            'backwards',
          ]);
          expect(l.key).toBe(l.clip.id);
          // A mask without keyframes is the clip's own, and a title that is shown whole has no word.
          expect(l.mask).toBe(l.clip.mask);
          expect(l.word).toBeNull();
          expect(l.backwards).toBe(l.clip.reverse);
        }
      }
      expect(layers).toBeGreaterThan(full ? 800 : 50);
      if (full) expect(transitions).toBeGreaterThan(40);
    },
  );

  it.each(projects)('%s warms up for the clips it did', (_, make, full) => {
    const p = make();
    let named = 0;
    for (const reach of [1, 30, 75]) {
      for (let frame = -5; frame < 420; frame++) {
        const now = upcomingVideo(p, frame, frame + reach);
        expect(
          now.map((l) => ({
            clipId: l.key,
            assetId: l.clip.assetId,
            reverse: l.backwards,
            sourceTime: l.sourceTime,
          })),
        ).toEqual(upcomingBefore(p, frame, frame + reach));
        named += now.length;
      }
    }
    expect(named).toBeGreaterThan(full ? 300 : 0);
  });
});

describe('the picture of a compound clip', () => {
  it('is one layer that carries the frame of its sequence it shows', () => {
    const { p, inst, xa, xb, v1 } = withCompound();
    const open = viewOf(p, 'X');
    expect(resolveFrame(p, 9).layers).toEqual([]);
    expect(resolveFrame(p, 70).layers).toEqual([]);
    for (let frame = 10; frame < 70; frame++) {
      const desc = resolveFrame(p, frame);
      expect(desc.layers).toHaveLength(1);
      const l = layerOf(desc, inst.id);
      expect(l.clip).toBe(p.clips[inst.id]);
      expect(l.track).toBe(p.tracks[v1.id]);
      expect(l.key).toBe(inst.id);
      expect(l.backwards).toBe(false);
      expect(l.localFrame).toBe(frame - 10);
      // No file holds its source time back, and none is looked for.
      expect(l.sourceTime).toBeCloseTo((100 + frame - 10) / 30, 9);
      expect(l.inner?.frame).toBe(100 + frame - 10);
      expectSameFrame(l.inner, resolveFrame(open, 100 + frame - 10), `${inst.id}/`, false);
    }
    // Inside: the take from the first frame on, the title above it twenty frames later.
    const early = layerOf(resolveFrame(p, 15), inst.id).inner as FrameDesc;
    expect(clipLayers(early).map((l) => l.key)).toEqual([`${inst.id}/${xa.id}`]);
    expect(layerOf(early, xa.id).localFrame).toBe(5);
    expect(layerOf(early, xa.id).sourceTime).toBeCloseTo(2 + 5 / 30, 9);
    const late = layerOf(resolveFrame(p, 40), inst.id).inner as FrameDesc;
    expect(clipLayers(late).map((l) => l.key)).toEqual([`${inst.id}/${xa.id}`, `${inst.id}/${xb.id}`]);
    // The clips inside are the sequence's own objects, on its own tracks.
    expect(layerOf(late, xb.id).clip).toBe(open.clips[xb.id]);
    expect(layerOf(late, xb.id).track).toBe(open.tracks[xb.trackId]);
  });

  it('keeps a source time that lies beyond any file, and never looks for a file', () => {
    // The clip shows its sequence from the 70th second on, past the end of the 60-second file, and
    // was given the file's id by hand: a clip with that file would be held at its last frame.
    const { p, inst } = withCompound([30, 1], { sourceIn: 70, assetId: 'asset1' });
    const l = layerOf(resolveFrame(p, 20), inst.id);
    expect(l.sourceTime).toBeCloseTo(70 + 10 / 30, 9);
    expect(l.inner?.frame).toBe(2100 + 10);
    expect(l.inner?.layers).toEqual([]);
  });

  it('shows nothing where its sequence has nothing, never a held frame', () => {
    // From frame 150 of the sequence on: ten frames of the take, twenty more of the title, then nothing.
    const { p, inst, xa, xb } = withCompound([30, 1], { sourceIn: 5 });
    const inner = (frame: number) => layerOf(resolveFrame(p, frame), inst.id).inner as FrameDesc;
    expect(clipLayers(inner(19)).map((l) => l.clip.id)).toEqual([xa.id, xb.id]);
    expect(clipLayers(inner(20)).map((l) => l.clip.id)).toEqual([xb.id]);
    expect(inner(40)).toEqual({ frame: 180, layers: [] });
    expect(inner(69)).toEqual({ frame: 209, layers: [] });
    // And before the sequence's first clip likewise.
    const before = withCompound([30, 1], { sourceIn: 3 });
    expect(layerOf(resolveFrame(before.p, 10), before.inst.id).inner).toEqual({ frame: 90, layers: [] });
  });

  it('is drawn only as a clip of type video: the sound of a compound clip is never a picture', () => {
    const f = withCompound();
    const sound = makeClip('audio', f.a1.id, { seqId: 'X', assetId: null, start: 10, duration: 60 });
    const stray = makeClip('audio', f.v2.id, { seqId: 'X', assetId: null, start: 10, duration: 60 });
    const p = applyEdits(f.p, [add(sound), add(stray)]);
    const layers = clipLayers(resolveFrame(p, 20));
    // On its sound track it is no layer at all. Put on a picture track by hand it is what any
    // sound clip there has always been: a layer that names no picture.
    expect(layers.map((l) => l.clip.id)).toEqual([f.inst.id, stray.id]);
    expect('inner' in layers[1]).toBe(false);
    expect(layers[0].inner).toBeTruthy();
  });

  it('goes two deep, and as deep as compound clips may be nested', () => {
    for (const depth of [2, MAX_NEST]) {
      const { p } = chain(depth);
      const desc = resolveFrame(p, 3);
      let at: FrameDesc | null | undefined = desc;
      let key = '';
      for (let d = 1; d <= depth; d++) {
        const l: ClipLayer = layerOf(at, `i${d}`);
        key += `i${d}`;
        expect(l.key).toBe(key);
        key += '/';
        // Each clip shows its sequence ten frames on from its own frame.
        expect(l.inner?.frame).toBe(3 + 10 * d);
        at = l.inner;
      }
      const leaf = layerOf(at, 'leaf');
      expect(leaf.key).toBe(`${key}leaf`);
      expect(leaf.localFrame).toBe(3 + 10 * depth);
      expect(leaf.sourceTime).toBeCloseTo(1 + (3 + 10 * depth) / 30, 9);
      expect(everyLayer(desc)).toHaveLength(depth + 1);
      // Opened anywhere on the way down, a sequence is what the clip that shows it draws.
      for (let d = 1; d <= depth; d++) {
        const prefix = Array.from({ length: d }, (_, i) => `i${i + 1}/`).join('');
        const shown = everyLayer(desc).find((l) => l.key === prefix.slice(0, -1)) as ClipLayer;
        expectSameFrame(shown.inner, resolveFrame(viewOf(p, `X${d}`), 3 + 10 * d), prefix, false);
      }
    }
  });

  it('shows one sequence twice in one frame, each clip at its own place in it', () => {
    const f = withCompound();
    const second = instance(f.p, f.v2.id, 'X', 20, 60, 130);
    const p = applyEdits(f.p, [add(second)]);
    const desc = resolveFrame(p, 25);
    const one = layerOf(desc, f.inst.id);
    const two = layerOf(desc, second.id);
    expect(one.inner?.frame).toBe(115);
    expect(two.inner?.frame).toBe(135);
    const a = layerOf(one.inner, f.xa.id);
    const b = layerOf(two.inner, f.xa.id);
    // The same clip, drawn twice: told apart by its key, and each at its own second of the file.
    expect(a.clip).toBe(b.clip);
    expect(a.key).toBe(`${f.inst.id}/${f.xa.id}`);
    expect(b.key).toBe(`${second.id}/${f.xa.id}`);
    expect(a.sourceTime).toBeCloseTo(2 + 15 / 30, 9);
    expect(b.sourceTime).toBeCloseTo(2 + 35 / 30, 9);
    const keys = everyLayer(desc).map((l) => l.key);
    expect(new Set(keys).size).toBe(keys.length);
    // The second one is far enough in to show the title as well.
    expect(clipLayers(two.inner as FrameDesc).map((l) => l.key)).toEqual([
      `${second.id}/${f.xa.id}`,
      `${second.id}/${f.xb.id}`,
    ]);
  });
});

describe('the clock of a compound clip', () => {
  const innerAt = (p: Project, id: ID, frame: number): number =>
    (layerOf(resolveFrame(p, frame), id).inner as FrameDesc).frame;

  it('plays its sequence faster, slower, backwards and held', () => {
    const fast = withCompound([30, 1], { speed: 2 });
    const slow = withCompound([30, 1], { speed: 0.5 });
    const back = withCompound([30, 1], { reverse: true });
    const held = withCompound([30, 1], { freeze: true });
    for (let local = 0; local < 60; local++) {
      expect(innerAt(fast.p, fast.inst.id, 10 + local)).toBe(100 + 2 * local);
      expect(innerAt(slow.p, slow.inst.id, 10 + local)).toBe(100 + Math.floor(local / 2));
      expect(innerAt(back.p, back.inst.id, 10 + local)).toBe(100 + 59 - local);
      expect(innerAt(held.p, held.inst.id, 10 + local)).toBe(100);
    }
    expect(layerOf(resolveFrame(back.p, 20), back.inst.id).backwards).toBe(true);
    expect(layerOf(resolveFrame(fast.p, 20), fast.inst.id).backwards).toBe(false);
  });

  it('follows a speed ramp, forwards and backwards, by the one mapping sound goes by too', () => {
    const rnd = random(5);
    for (let round = 0; round < 20; round++) {
      const reverse = round % 2 === 1;
      const f = withCompound(FRAME_RATES[round % FRAME_RATES.length], { ramp: randomRamp(rnd), reverse });
      const clip = f.p.clips[f.inst.id];
      let last = reverse ? Infinity : -Infinity;
      for (let local = 0; local < 60; local++) {
        const n = innerAt(f.p, f.inst.id, 10 + local);
        expect(n).toBe(innerFrameAt(clip, local, f.p));
        // A ramp never turns round: the sequence only ever moves on, or back when reversed. (The
        // clip's very last frame is left out: it may step back one, onto the sequence's last.)
        if (local < 59) {
          if (reverse) expect(n).toBeLessThanOrEqual(last);
          else expect(n).toBeGreaterThanOrEqual(last);
        }
        last = n;
      }
    }
  });

  it('counts whole frames at 29.97 and at every other rate, however far in', () => {
    for (const rate of FRAME_RATES) {
      const f = atRate(rate);
      const xv = makeTrack('video', 0, undefined, 'X');
      const edits: Edit[] = [sequence('X'), track(xv), add(take(xv.id, 0, 200000, { id: 'long' }))];
      // Clips that begin at awkward places of the sequence, a long way down the main timeline.
      const starts = [1, 1001, 29970, 53947, 107893];
      starts.forEach((from, i) => {
        edits.push(add(instance(f.p, f.v1.id, 'X', i * 3000, 3000, from, { id: `c${i}` })));
      });
      const p = applyEdits(f.p, edits);
      starts.forEach((from, i) => {
        for (const local of [0, 1, 2, 499, 1000, 1001, 2997, 2998, 2999]) {
          const l = layerOf(resolveFrame(p, i * 3000 + local), `c${i}`);
          expect(l.inner?.frame, `${rate[0]}/${rate[1]} from ${from} at ${local}`).toBe(from + local);
          expect(layerOf(l.inner, 'long').localFrame).toBe(from + local);
        }
      });
    }
  });

  it('shows the last frame of its sequence when its own last frame lands one past it', () => {
    const f = fixture();
    const xv = makeTrack('video', 0, undefined, 'X');
    const edits = [sequence('X'), track(xv), add(take(xv.id, 0, 50, { id: 'inside' }))];
    // One frame late, as a change of frame rate can leave a clip: its 50 frames reach frame 50,
    // where the sequence has ended.
    const late = instance(f.p, f.v1.id, 'X', 0, 50, 1, { id: 'late' });
    // Two frames late: its last two frames are past the end, and only the very last gets the rule.
    const later = instance(f.p, f.v2.id, 'X', 0, 50, 2, { id: 'later' });
    const p = applyEdits(f.p, [...edits, add(late), add(later)]);
    const shown = (id: ID, frame: number) => layerOf(resolveFrame(p, frame), id).inner as FrameDesc;
    expect(shown('late', 47).frame).toBe(48);
    expect(shown('late', 48).frame).toBe(49);
    expect(shown('late', 49).frame).toBe(49);
    expect(shown('late', 49).layers).toHaveLength(1);
    expect(layerOf(shown('late', 49), 'inside').localFrame).toBe(49);
    expect(shown('later', 47).frame).toBe(49);
    expect(shown('later', 48)).toEqual({ frame: 50, layers: [] });
    expect(shown('later', 49)).toEqual({ frame: 51, layers: [] });
  });

  it('runs a clip inside backwards when it is reversed an odd number of times on the way', () => {
    // 'outer' on the main timeline shows 'X1'; in it 'mid' shows 'X2', which holds a take played
    // forwards and one played backwards.
    function nest(outerReversed: boolean, midReversed: boolean) {
      const f = fixture();
      const x1 = makeTrack('video', 0, undefined, 'X1');
      const x2a = makeTrack('video', 0, undefined, 'X2');
      const x2b = makeTrack('video', 1, undefined, 'X2');
      return applyEdits(f.p, [
        sequence('X1'),
        sequence('X2'),
        track(x1),
        track(x2a),
        track(x2b),
        add(instance(f.p, f.v1.id, 'X1', 0, 40, 0, { id: 'outer', reverse: outerReversed })),
        add(instance(f.p, x1.id, 'X2', 0, 40, 0, { id: 'mid', reverse: midReversed })),
        add(take(x2a.id, 0, 40, { id: 'fwd', sourceIn: 4 })),
        add(take(x2b.id, 0, 40, { id: 'bwd', sourceIn: 4, reverse: true })),
      ]);
    }
    for (const outer of [false, true]) {
      for (const mid of [false, true]) {
        const p = nest(outer, mid);
        const at = (frame: number) => {
          const o = layerOf(resolveFrame(p, frame), 'outer');
          const m = layerOf(o.inner, 'mid');
          return { o, m, fwd: layerOf(m.inner, 'fwd'), bwd: layerOf(m.inner, 'bwd') };
        };
        const a = at(10);
        const b = at(11);
        expect(a.o.backwards).toBe(outer);
        expect(a.m.backwards).toBe(outer !== mid);
        expect(a.fwd.backwards).toBe(outer !== mid);
        expect(a.bwd.backwards).toBe(!(outer !== mid));
        expect(a.fwd.key).toBe('outer/mid/fwd');
        // The direction a layer names is the way its file really runs from one frame to the next.
        for (const which of ['fwd', 'bwd'] as const) {
          const moved = b[which].sourceTime - a[which].sourceTime;
          expect(moved).toBeCloseTo((a[which].backwards ? -1 : 1) / 30, 9);
        }
        // Reversed twice over, the sequences run forwards again: frame 10 shows frame 10.
        expect(a.o.inner?.frame).toBe(outer ? 29 : 10);
        expect(a.m.inner?.frame).toBe(outer !== mid ? 29 : 10);
      }
    }
  });
});

describe('transitions and compound clips', () => {
  it('lets a compound clip be either side of a dissolve, holding its first or last frame beyond its ends', () => {
    const f = withCompound();
    // A take that ends where the compound clip begins, and one that begins where it ends.
    const before = take(f.v1.id, 0, 10, { id: 'before' });
    const after = take(f.v1.id, 70, 30, { id: 'after', transIn: makeTransition('crossDissolve', 8) });
    const p = applyEdits(f.p, [
      add(before),
      add(after),
      { op: 'updateClip', id: f.inst.id, patch: { transIn: makeTransition('crossDissolve', 6) } },
    ]);
    // Coming in: three frames before its start it is the second side, at its first frame.
    for (const frame of [7, 8, 9, 10, 11, 12]) {
      const l = resolveFrame(p, frame).layers[0];
      if (l.kind !== 'transition') throw new Error(`no transition at ${frame}`);
      expect(l.a?.clip.id).toBe('before');
      expect(l.b?.clip.id).toBe(f.inst.id);
      expect(l.b?.key).toBe(f.inst.id);
      expect(l.b?.localFrame).toBe(frame - 10);
      expect(l.b?.inner?.frame).toBe(100 + Math.max(0, frame - 10));
      expect(clipLayers(l.b?.inner as FrameDesc).map((x) => x.key)).toEqual([`${f.inst.id}/${f.xa.id}`]);
    }
    expect(resolveFrame(p, 13).layers[0].kind).toBe('clip');
    // Going out: past its end it is the first side, at its last frame.
    for (const frame of [66, 67, 68, 69, 70, 71, 72, 73]) {
      const l = resolveFrame(p, frame).layers[0];
      if (l.kind !== 'transition') throw new Error(`no transition at ${frame}`);
      expect(l.a?.clip.id).toBe(f.inst.id);
      expect(l.b?.clip.id).toBe('after');
      expect(l.a?.localFrame).toBe(frame - 10);
      expect(l.a?.inner?.frame).toBe(100 + Math.min(59, frame - 10));
    }
    expect(resolveFrame(p, 74).layers[0].kind).toBe('clip');
  });

  it('dissolves from one compound clip to another, and resolves a dissolve inside one', () => {
    const f = withCompound();
    const next = instance(f.p, f.v1.id, 'X', 70, 30, 110, {
      id: 'next',
      transIn: makeTransition('crossDissolve', 10),
    });
    // Inside the sequence, the take dissolves into another one on the same track.
    const xc = take(f.xv1.id, 160, 40, { id: 'xc', transIn: makeTransition('crossDissolve', 10) });
    const p = applyEdits(f.p, [add(next), add(xc)]);
    const cut = resolveFrame(p, 70).layers[0];
    if (cut.kind !== 'transition') throw new Error('no transition at the cut');
    expect(cut.a?.inner?.frame).toBe(159);
    expect(cut.b?.inner?.frame).toBe(110);
    // The outgoing clip holds frame 159 of the sequence, where the dissolve inside is under way.
    const inside = (cut.a?.inner as FrameDesc).layers[0];
    if (inside.kind !== 'transition') throw new Error('no transition inside');
    expect(inside.a?.key).toBe(`${f.inst.id}/${f.xa.id}`);
    expect(inside.b?.key).toBe(`${f.inst.id}/xc`);
    expect(inside.seed).toBe(seedOf('xc'));
    expect(everyLayer(resolveFrame(p, 70)).map((l) => l.key)).toEqual([
      f.inst.id,
      `${f.inst.id}/${f.xa.id}`,
      `${f.inst.id}/xc`,
      `${f.inst.id}/${f.xb.id}`,
      'next',
      `next/${f.xa.id}`,
    ]);
  });
});

describe('hidden and solo tracks', () => {
  it('draws no compound clip on a hidden track, and nothing of a hidden track inside one', () => {
    const f = withCompound();
    const outside = applyEdits(f.p, [{ op: 'updateTrack', id: f.v1.id, patch: { hidden: true } }]);
    expect(resolveFrame(outside, 40).layers).toEqual([]);
    // Hidden inside, the title is gone from every clip that shows the sequence and from the
    // sequence when it is opened: a track is hidden in its timeline, not in one place it is shown.
    const second = instance(f.p, f.v2.id, 'X', 0, 80, 100);
    const inside = applyEdits(f.p, [
      add(second),
      { op: 'updateTrack', id: f.xv2.id, patch: { hidden: true } },
    ]);
    const desc = resolveFrame(inside, 40);
    expect(everyLayer(desc).map((l) => l.key)).toEqual([
      f.inst.id,
      `${f.inst.id}/${f.xa.id}`,
      second.id,
      `${second.id}/${f.xa.id}`,
    ]);
    expect(clipLayers(resolveFrame(viewOf(inside, 'X'), 130)).map((l) => l.key)).toEqual([f.xa.id]);
    // The main timeline's tracks are not looked at for it: hiding V2 hides the second clip only.
    const v2Hidden = applyEdits(inside, [
      { op: 'updateTrack', id: f.v2.id, patch: { hidden: true } },
      { op: 'updateTrack', id: f.xv2.id, patch: { hidden: false } },
    ]);
    expect(everyLayer(resolveFrame(v2Hidden, 40)).map((l) => l.key)).toEqual([
      f.inst.id,
      `${f.inst.id}/${f.xa.id}`,
      `${f.inst.id}/${f.xb.id}`,
    ]);
  });

  it('takes solo for what it is on any timeline: a matter of sound, which hides no picture', () => {
    const f = withCompound();
    const plain = everyLayer(resolveFrame(f.p, 40)).map((l) => l.key);
    expect(plain).toHaveLength(3);
    for (const id of [f.v1.id, f.v2.id, f.xv1.id, f.xv2.id]) {
      const solo = applyEdits(f.p, [{ op: 'updateTrack', id, patch: { solo: true } }]);
      expect(everyLayer(resolveFrame(solo, 40)).map((l) => l.key)).toEqual(plain);
      expect(clipLayers(resolveFrame(viewOf(solo, 'X'), 130))).toHaveLength(2);
    }
  });
});

describe('compound clips that cannot be drawn', () => {
  it('draws nothing for a sequence that does not exist, wherever the clip is met', () => {
    const f = withCompound();
    const ghost = instance(f.p, f.v2.id, 'ghost', 0, 100, 0, { id: 'ghost-clip' });
    const within = instance(f.p, f.xv2.id, 'ghost', 100, 20, 0, { id: 'ghost-within' });
    const p = applyEdits(f.p, [add(ghost), add(within)]);
    const desc = resolveFrame(p, 15);
    const l = layerOf(desc, 'ghost-clip');
    expect('inner' in l).toBe(true);
    expect(l.inner).toBeNull();
    // It is still a layer, with everything a layer has: only its picture is nothing.
    expect(l.key).toBe('ghost-clip');
    expect(l.localFrame).toBe(15);
    const nested = layerOf(layerOf(desc, f.inst.id).inner, 'ghost-within');
    expect(nested.key).toBe(`${f.inst.id}/ghost-within`);
    expect(nested.inner).toBeNull();
    expect(layerOf(resolveFrame(viewOf(p, 'X'), 105), 'ghost-within').inner).toBeNull();
  });

  /**
   * Two sequences that show each other, as two people can make them at one moment: 'A' holds a
   * take and a clip showing 'B', 'B' holds a take and a clip showing 'A'; the main timeline shows
   * both.
   */
  function ring(): Project {
    const f = fixture();
    const a1 = makeTrack('video', 0, undefined, 'A');
    const a2 = makeTrack('video', 1, undefined, 'A');
    const b1 = makeTrack('video', 0, undefined, 'B');
    const b2 = makeTrack('video', 1, undefined, 'B');
    return applyEdits(f.p, [
      sequence('A'),
      sequence('B'),
      track(a1),
      track(a2),
      track(b1),
      track(b2),
      add(take(a1.id, 0, 100, { id: 'in-a' })),
      add(instance(f.p, a2.id, 'B', 0, 100, 0, { id: 'b-in-a' })),
      add(take(b1.id, 0, 100, { id: 'in-b' })),
      add(instance(f.p, b2.id, 'A', 0, 100, 0, { id: 'a-in-b' })),
      add(instance(f.p, f.v1.id, 'A', 0, 100, 0, { id: 'a-on-main' })),
      add(instance(f.p, f.v2.id, 'B', 0, 100, 0, { id: 'b-on-main' })),
    ]);
  }

  it('cuts a loop where it closes, at the same place for the open sequence as for a clip showing it', () => {
    const p = ring();
    const main = resolveFrame(p, 5);
    expect(everyLayer(main).map((l) => l.key)).toEqual([
      'a-on-main',
      'a-on-main/in-a',
      'a-on-main/b-in-a',
      'a-on-main/b-in-a/in-b',
      'a-on-main/b-in-a/a-in-b',
      'b-on-main',
      'b-on-main/in-b',
      'b-on-main/a-in-b',
      'b-on-main/a-in-b/in-a',
      'b-on-main/a-in-b/b-in-a',
    ]);
    const closing = everyLayer(main).filter((l) => 'inner' in l && l.inner === null);
    expect(closing.map((l) => l.key)).toEqual(['a-on-main/b-in-a/a-in-b', 'b-on-main/a-in-b/b-in-a']);
    // Opened, each sequence is exactly what its clip on the main timeline draws, cut and all.
    const openA = resolveFrame(viewOf(p, 'A'), 5);
    expect(everyLayer(openA).map((l) => l.key)).toEqual(['in-a', 'b-in-a', 'b-in-a/in-b', 'b-in-a/a-in-b']);
    expect(layerOf(layerOf(openA, 'b-in-a').inner, 'a-in-b').inner).toBeNull();
    expectSameFrame(layerOf(main, 'a-on-main').inner, openA, 'a-on-main/', false);
    expectSameFrame(layerOf(main, 'b-on-main').inner, resolveFrame(viewOf(p, 'B'), 5), 'b-on-main/', false);
  });

  it('draws nothing for a clip that shows the very sequence it is in', () => {
    const f = withCompound();
    const self = instance(f.p, f.xv2.id, 'X', 100, 20, 100, { id: 'self' });
    const p = applyEdits(f.p, [add(self)]);
    expect(layerOf(resolveFrame(viewOf(p, 'X'), 105), 'self').inner).toBeNull();
    const main = resolveFrame(p, 15);
    expect(layerOf(layerOf(main, f.inst.id).inner, 'self').inner).toBeNull();
    expectSameFrame(
      layerOf(main, f.inst.id).inner,
      resolveFrame(viewOf(p, 'X'), 105),
      `${f.inst.id}/`,
      false,
    );
  });

  it('draws nothing below the deepest level compound clips may be nested to', () => {
    const { p } = chain(MAX_NEST + 1);
    const main = everyLayer(resolveFrame(p, 3));
    const deepest = Array.from({ length: MAX_NEST + 1 }, (_, i) => `i${i + 1}`).join('/');
    expect(main.map((l) => l.key).at(-1)).toBe(deepest);
    expect(main).toHaveLength(MAX_NEST + 1);
    expect(main.at(-1)?.inner).toBeNull();
    for (const l of main.slice(0, -1)) expect(l.inner).toBeTruthy();
    // The count starts at the timeline that is drawn. So opened one level down the same chain is
    // within reach to its end, and the open sequence shows one level more than the clip on the main
    // timeline that shows it: operations never build a chain this deep, two people at once can.
    const open = everyLayer(resolveFrame(viewOf(p, 'X1'), 13));
    expect(open.map((l) => l.key).at(-1)).toBe(`${deepest.slice(3)}/leaf`);
    expect(open.filter((l) => l.inner === null)).toEqual([]);
    // In a chain as deep as operations allow, nothing is cut from anywhere.
    const legal = chain(MAX_NEST).p;
    expect(everyLayer(resolveFrame(legal, 3)).filter((l) => l.inner === null)).toEqual([]);
  });

  it('resolves a snapshot full of loops, put together by hand, in finite time from every view', () => {
    // Six sequences, each with a take and six clips that show all six (itself too) at once, and a
    // main timeline that shows all six. No operation makes this; a document can hold it.
    const ids = ['S0', 'S1', 'S2', 'S3', 'S4', 'S5'];
    const f = fixture();
    const sequences: Record<ID, Sequence> = {};
    const fill = (seq: ID, tracks: Record<ID, Track>, clips: Record<ID, Clip>) => {
      ids.forEach((shown, i) => {
        const t = { ...makeTrack('video', i + 1, undefined, seq), id: `${seq}-t${i}` };
        tracks[t.id] = t;
        const c = instance(f.p, t.id, shown, 0, 200, 0, { id: `${seq}>${shown}` });
        clips[c.id] = c;
      });
    };
    for (const seq of ids) {
      const base = { ...makeTrack('video', 0, undefined, seq), id: `${seq}-base` };
      const tracks: Record<ID, Track> = { [base.id]: base };
      const clips: Record<ID, Clip> = { [`${seq}-take`]: take(base.id, 0, 200, { id: `${seq}-take` }) };
      fill(seq, tracks, clips);
      sequences[seq] = { id: seq, name: seq, createdAt: 0, tracks, clips, markers: {} };
    }
    const tracks: Record<ID, Track> = { ...f.p.tracks };
    const clips: Record<ID, Clip> = {};
    fill(MAIN, tracks, clips);
    const main: Sequence = { id: MAIN, name: 'Main timeline', createdAt: 0, tracks, clips, markers: {} };
    const p: Project = { ...f.p, tracks, clips, sequences: { ...sequences, [MAIN]: main }, seq: MAIN };

    const fromMain = everyLayer(resolveFrame(p, 50));
    // From the main timeline: 6 sequences to go into first, then 5, 4 and 3 that are not yet on the
    // way, and no further. Each sequence gone into draws its take and its six clips, and that ends
    // where one frame has as much in it as it may.
    const entered = Math.min(6 + 6 * 5 + 6 * 5 * 4 + 6 * 5 * 4 * 3, Math.floor(FRAME_LIMIT / 7));
    expect(fromMain).toHaveLength(6 + entered * 7);
    expect(fromMain.filter((l) => l.inner === null).length).toBeGreaterThan(0);
    expect(Math.max(...fromMain.map((l) => l.key.split('/').length))).toBe(MAX_NEST + 1);
    for (const seq of ids) {
      const open = everyLayer(resolveFrame(viewOf(p, seq), 50));
      // Opened: its own seven layers, and going in from here 5, 4, 3 and 2 that are not on the way.
      const inside = Math.min(5 + 5 * 4 + 5 * 4 * 3 + 5 * 4 * 3 * 2, Math.floor(FRAME_LIMIT / 7));
      expect(open).toHaveLength(7 * (1 + inside));
      const keys = open.map((l) => l.key);
      expect(new Set(keys).size).toBe(keys.length);
      // No way down goes through one sequence twice.
      for (const key of keys) {
        const through = key
          .split('/')
          .slice(0, -1)
          .map((id) => id.split('>')[1]);
        expect(new Set([seq, ...through]).size).toBe(through.length + 1);
      }
      expect(upcomingVideo(viewOf(p, seq), 50, 80)).toEqual([]);
    }
    expect(upcomingVideo(p, -10, 20).length).toBeGreaterThan(0);
  });
});

describe('a frame with more in it than one frame may hold', () => {
  /** A project made by hand: for each sequence, its video tracks by number, and on each its clips. */
  type Laid = Record<ID, Record<number, Clip[]>>;
  function laid(sequences: Laid, order: (ids: ID[]) => ID[] = (ids) => ids): Project {
    const f = fixture();
    const all: Record<ID, Sequence> = {};
    for (const seq of order(Object.keys(sequences))) {
      const tracks: Record<ID, Track> = {};
      const clips: Record<ID, Clip> = {};
      for (const n of order(Object.keys(sequences[seq]))) {
        const t = { ...makeTrack('video', Number(n), undefined, seq), id: `${seq}-${n}` };
        tracks[t.id] = t;
        const on = Object.fromEntries(sequences[seq][Number(n)].map((c) => [c.id, c]));
        for (const id of order(Object.keys(on))) clips[id] = { ...on[id], trackId: t.id };
      }
      all[seq] = { id: seq, name: seq, createdAt: 0, tracks, clips, markers: {} };
    }
    const { tracks, clips } = all[MAIN];
    return { ...f.p, tracks, clips, sequences: all, seq: MAIN };
  }
  const show = (id: ID, seq: ID, start = 0, duration = 200): Clip =>
    makeClip('video', '', { id, seqId: seq, assetId: null, start, duration });
  const shot = (id: ID, start = 0, duration = 200, init: Partial<Clip> = {}): Clip =>
    take('', start, duration, { id, ...init });
  /** A sequence of `n` tracks with a take on the first of them. */
  const wide = (seq: ID, n: number): Record<number, Clip[]> =>
    Object.fromEntries(Array.from({ length: n }, (_, i) => [i, i ? [] : [shot(`${seq}-shot`)]]));
  /** `width` tracks on the main timeline and in each of `levels` sequences, and every clip shows the next one. */
  const tower = (width: number, levels: number): Laid => {
    const at = (level: number): ID => (level ? `S${level}` : MAIN);
    return Object.fromEntries(
      Array.from({ length: levels + 1 }, (_, l) => [
        at(l),
        Object.fromEntries(
          Array.from({ length: width }, (_, i) => [
            i,
            [l < levels ? show(`${at(l)}>${i}`, at(l + 1)) : shot(`${at(l)}>${i}`)],
          ]),
        ),
      ]),
    );
  };
  const keys = (desc: FrameDesc): string[] => everyLayer(desc).map((l) => l.key);

  it('goes into compound clips as far as there is room, and says that it is not whole', () => {
    // A hundred clips that ask for more than three million layers.
    const p = laid(tower(20, MAX_NEST));
    expect(Object.values(p.sequences).flatMap((s) => Object.keys(s.clips))).toHaveLength(100);
    const desc = resolveFrame(p, 50);
    expect(desc.partial).toBe(desc.layers.flatMap((l) => (l.kind === 'clip' ? [l.layer.clip.id] : []))[0]);
    const all = keys(desc);
    expect(all).toHaveLength(20 + FRAME_LIMIT);
    // Every clip of the timeline itself is there, whether or not there was room for what it shows.
    expect(clipLayers(desc)).toHaveLength(20);
    expect(everyLayer(desc).filter((l) => l.inner === null).length).toBeGreaterThan(0);
    // The same for everyone: it does not hang on the order in which the document holds things.
    expect(
      keys(
        resolveFrame(
          laid(tower(20, MAX_NEST), (ids) => ids.slice().reverse()),
          50,
        ),
      ),
    ).toEqual(all);
    // The look ahead ends as well, and names clips once each.
    const cuts = tower(20, MAX_NEST);
    for (let i = 0; i < 20; i++)
      cuts.S4[i] = [shot(`one${i}`, 0, 100), shot(`two${i}`, 100, 100, { sourceIn: 30 })];
    const ahead = upcomingVideo(laid(cuts), 50, 150).map((l) => l.key);
    expect(ahead.length).toBeGreaterThan(0);
    expect(ahead.length).toBeLessThanOrEqual(FRAME_LIMIT);
    expect(new Set(ahead).size).toBe(ahead.length);
  });

  it('holds exactly as much as is said, counted in the tracks that are gone through', () => {
    const whole = resolveFrame(laid({ [MAIN]: { 0: [show('it', 'S')] }, S: wide('S', FRAME_LIMIT) }), 50);
    expect(keys(whole)).toEqual(['it', 'it/S-shot']);
    expect('partial' in whole).toBe(false);
    // One track more, and the compound clip draws nothing. One there is room for is still drawn.
    const p = laid({
      [MAIN]: { 0: [show('it', 'S')], 1: [show('small', 'T')] },
      S: wide('S', FRAME_LIMIT + 1),
      T: wide('T', 3),
    });
    const desc = resolveFrame(p, 50);
    expect(keys(desc)).toEqual(['it', 'small', 'small/T-shot']);
    expect(layerOf(desc, 'it').inner).toBeNull();
    // It names the clip that is not whole, not the one above it that is.
    expect(desc.partial).toBe('it');
    // Opened, that sequence is a timeline of its own, and none is too long for itself.
    const open = resolveFrame(viewOf(p, 'S'), 50);
    expect(keys(open)).toEqual(['S-shot']);
    expect('partial' in open).toBe(false);
  });

  it('counts the second side of a transition inside, and leaves the two out together', () => {
    const T = {
      0: [shot('a', 0, 60), shot('b', 60, 60, { sourceIn: 9, transIn: makeTransition('crossDissolve', 20) })],
    };
    const beside = (n: number): Project =>
      laid({ [MAIN]: { 0: [show('it', 'S')], 1: [show('cut', 'T')] }, S: wide('S', n), T });
    const whole = resolveFrame(beside(FRAME_LIMIT - 2), 60);
    expect(keys(whole)).toEqual(['it', 'it/S-shot', 'cut', 'cut/a', 'cut/b']);
    expect('partial' in whole).toBe(false);
    const short = resolveFrame(beside(FRAME_LIMIT - 1), 60);
    expect(keys(short)).toEqual(['it', 'it/S-shot', 'cut']);
    expect(short.partial).toBe('cut');
    // Away from the transition the track is one layer, and there is room for that.
    expect(keys(resolveFrame(beside(FRAME_LIMIT - 1), 20))).toEqual(['it', 'it/S-shot', 'cut', 'cut/a']);
  });

  it('counts one for a compound clip that is empty, and one for each clip it has to go past', () => {
    const empty = (n: number): Project => {
      const S = Object.fromEntries(Array.from({ length: n }, (_, i) => [i, [show(`e${i}`, 'E')]]));
      return laid({ [MAIN]: { 0: [show('it', 'S')] }, S, E: {} });
    };
    expect('partial' in resolveFrame(empty(FRAME_LIMIT / 2), 50)).toBe(false);
    expect(resolveFrame(empty(FRAME_LIMIT / 2 + 1), 50).partial).toBe('it');
    // The long one is what is seen, under as many short ones that have begun since and are over.
    const under = (n: number): FrameDesc => {
      const short = Array.from({ length: n }, (_, i) => shot(`c${i}`, i + 1, 1));
      const S = { 0: [shot('long', 0, 5000), ...short] };
      return resolveFrame(laid({ [MAIN]: { 0: [show('it', 'S', 0, 5000)] }, S }), 4000);
    };
    expect(keys(under(FRAME_LIMIT - 1))).toEqual(['it', 'it/long']);
    expect('partial' in under(FRAME_LIMIT - 1)).toBe(false);
    expect(keys(under(FRAME_LIMIT))).toEqual(['it']);
    expect(under(FRAME_LIMIT).partial).toBe('it');
  });

  it('never counts the clips of the timeline itself', () => {
    const lanes = Object.fromEntries(
      Array.from({ length: FRAME_LIMIT + 200 }, (_, i) => [i, [shot(`c${i}`)]]),
    );
    const desc = resolveFrame(laid({ [MAIN]: { ...lanes, 9999: [show('it', 'S')] }, S: wide('S', 5) }), 50);
    expect(desc.layers).toHaveLength(FRAME_LIMIT + 201);
    expect(layerOf(desc, 'it').inner?.layers).toHaveLength(1);
    expect('partial' in desc).toBe(false);
    // Nor the second side of a transition on it.
    const transIn = makeTransition('crossDissolve', 20);
    const cut = [shot('a', 0, 60), shot('b', 60, 60, { sourceIn: 9, transIn })];
    const full = resolveFrame(
      laid({ [MAIN]: { 0: cut, 1: [show('it', 'S')] }, S: wide('S', FRAME_LIMIT) }),
      60,
    );
    expect(keys(full)).toEqual(['a', 'b', 'it', 'it/S-shot']);
    expect('partial' in full).toBe(false);
  });

  it('looks past any number of clips that are over or switched off without counting them', () => {
    const many = Array.from({ length: 3 * FRAME_LIMIT }, (_, i) => i);
    const S = {
      0: many.map((i) => shot(`over${i}`, i % 90, 1)),
      1: [shot('under'), ...many.map((i) => shot(`off${i}`, i % 90, 100, { enabled: false }))],
    };
    const desc = resolveFrame(laid({ [MAIN]: { 0: [show('it', 'S')] }, S }), 95);
    expect(keys(desc)).toEqual(['it', 'it/under']);
    expect('partial' in desc).toBe(false);
  });

  it('counts the clips a look ahead comes to inside a compound clip, and no others', () => {
    const row = (seq: ID, n: number): Record<number, Clip[]> => ({
      0: Array.from({ length: n }, (_, i) => shot(`${seq}${i}`, i, 1, { sourceIn: (i * 7) % 50 })),
    });
    const n = FRAME_LIMIT + 500;
    const main = { 0: [show('it', 'S', 0, n)] };
    // As far as an editor looks ahead, all of them, and at most as many as there is room for.
    const some = upcomingVideo(laid({ [MAIN]: main, S: row('s', n) }), 0, 300);
    expect(some.map((l) => l.key)).toEqual(Array.from({ length: 300 }, (_, i) => `it/s${i + 1}`));
    const all = upcomingVideo(laid({ [MAIN]: main, S: row('s', n) }), 0, n);
    expect(all.length).toBeGreaterThan(FRAME_LIMIT / 2);
    expect(all.length).toBeLessThan(FRAME_LIMIT);
    // Backwards they are come to from the other end, and counted just the same.
    const turned = { 0: [{ ...show('it', 'S', 0, n), reverse: true }] };
    const last = upcomingVideo(laid({ [MAIN]: turned, S: row('s', n) }), 0, 300);
    expect(last.map((l) => l.key)).toEqual(Array.from({ length: 300 }, (_, i) => `it/s${n - 2 - i}`));
    const back = upcomingVideo(laid({ [MAIN]: turned, S: row('s', n) }), 0, n);
    expect(back.length).toBeGreaterThan(FRAME_LIMIT / 2);
    expect(back.length).toBeLessThan(FRAME_LIMIT);
    // On the timeline itself there is no end to them.
    expect(upcomingVideo(laid({ [MAIN]: row('m', n) }), 0, n)).toHaveLength(n - 1);
  });

  it('draws a track with clips that lie on one another as it always did', () => {
    const rnd = random(77);
    for (let round = 0; round < 60; round++) {
      const clips = Array.from({ length: 12 }, (_, i) =>
        shot(`c${i}`, Math.floor(rnd() * 80), 1 + Math.floor(rnd() * 40), {
          enabled: rnd() < 0.7,
          transIn: rnd() < 0.3 ? makeTransition('crossDissolve', 8) : null,
        }),
      );
      // Some that begin exactly where another ends, so that there are transitions between two.
      for (let i = 1; i < clips.length; i += 2) clips[i] = { ...clips[i], start: clipEnd(clips[i - 1]) };
      const p = laid({ [MAIN]: { 0: [show('it', 'S')] }, S: { 0: clips } });
      const open = viewOf(p, 'S');
      for (let f = 0; f < 130; f += 3) {
        const now = resolveFrame(open, f);
        expect(bareFrame(now)).toEqual(resolveFrameBefore(open, f));
        expectSameFrame(layerOf(resolveFrame(p, f), 'it').inner, now, 'it/', false);
      }
    }
  });
});

describe('a preview made by hand', () => {
  it('is what gets drawn, for a change on the main timeline and for one inside a compound clip', () => {
    const f = withCompound();
    // Outside: the compound clip dragged 30 frames on.
    const moved = { ...f.p.clips[f.inst.id], start: 40 };
    const outside: Project = { ...f.p, clips: { ...f.p.clips, [f.inst.id]: moved } };
    expect(resolveFrame(outside, 15).layers).toEqual([]);
    expect(layerOf(resolveFrame(outside, 45), f.inst.id).inner?.frame).toBe(105);
    expectSameFrame(
      layerOf(resolveFrame(outside, 45), f.inst.id).inner,
      resolveFrame(viewOf(f.p, 'X'), 105),
      `${f.inst.id}/`,
      false,
    );

    // Inside: the sequence is open and its take is dragged 7 frames on. The copy still carries the
    // sequence as it was; what counts is what the copy shows.
    const open = viewOf(f.p, 'X');
    const dragged = { ...open.clips[f.xa.id], start: 107 };
    const inside: Project = { ...open, clips: { ...open.clips, [f.xa.id]: dragged } };
    expect(inside.sequences.X.clips[f.xa.id].start).toBe(100);
    expect(resolveFrame(inside, 103).layers).toEqual([]);
    expect(layerOf(resolveFrame(inside, 110), f.xa.id).localFrame).toBe(3);
    // And so it is from the main timeline of that copy: the clip that shows the sequence draws the
    // take where the preview has it.
    const main = viewOf(inside, MAIN);
    expect(layerOf(resolveFrame(main, 15), f.inst.id).inner?.layers).toEqual([]);
    const shown = layerOf(layerOf(resolveFrame(main, 20), f.inst.id).inner, f.xa.id);
    expect(shown.clip).toBe(dragged);
    expect(shown.localFrame).toBe(3);
    expectSameFrame(
      layerOf(resolveFrame(main, 20), f.inst.id).inner,
      resolveFrame(inside, 110),
      `${f.inst.id}/`,
      false,
    );
  });

  it('is what gets drawn two levels down, through a sequence that is not the one changed', () => {
    const { p } = chain(3);
    // 'X2' is open and the clip in it that shows 'X3' is trimmed by hand to start five frames later.
    const open = viewOf(p, 'X2');
    const trimmed = { ...open.clips.i3, start: 5 };
    const preview: Project = { ...open, clips: { ...open.clips, i3: trimmed } };
    const main = viewOf(preview, MAIN);
    const i2 = layerOf(layerOf(resolveFrame(main, 3), 'i1').inner, 'i2');
    // Frame 3 of the main timeline is frame 23 of 'X2', where the trimmed clip is 18 frames in.
    expect(i2.inner?.frame).toBe(23);
    expect(layerOf(i2.inner, 'i3').clip).toBe(trimmed);
    expect(layerOf(i2.inner, 'i3').localFrame).toBe(18);
    expect(layerOf(i2.inner, 'i3').inner?.frame).toBe(28);
    expect(layerOf(layerOf(resolveFrame(p, 3), 'i1').inner, 'i2').inner?.frame).toBe(23);
    expect(layerOf(layerOf(layerOf(resolveFrame(p, 3), 'i1').inner, 'i2').inner, 'i3').localFrame).toBe(23);
  });
});

describe('the clips playback is about to reach', () => {
  const keys = (layers: ClipLayer[]): string[] => layers.map((l) => l.key);

  it('names what a compound clip that is coming up starts with, and what comes up inside it', () => {
    const f = withCompound();
    // A second take in the sequence, from another part of the file, right after the first.
    const xc = take(f.xv1.id, 160, 40, { id: 'xc', sourceIn: 30 });
    const p = applyEdits(f.p, [add(xc)]);
    // The clip starts at frame 10 with frame 100 of the sequence, where the first take is.
    const coming = upcomingVideo(p, 0, 30);
    expect(keys(coming)).toEqual([`${f.inst.id}/${f.xa.id}`]);
    expect(coming[0].clip).toBe(viewOf(p, 'X').clips[f.xa.id]);
    expect(coming[0].sourceTime).toBeCloseTo(2, 9);
    expect(coming[0].backwards).toBe(false);
    // Not yet within reach, and no longer coming once it is in the picture.
    expect(upcomingVideo(p, 0, 9)).toEqual([]);
    expect(upcomingVideo(p, 10, 40)).toEqual([]);
    // The second take starts at frame 160 of the sequence, which is frame 70 of the main timeline:
    // the clip ends there, so it never shows it.
    expect(upcomingVideo(p, 50, 90)).toEqual([]);
    // Trimmed out to show it, the cut inside is 60 frames into the clip.
    const longer = applyEdits(p, [{ op: 'updateClip', id: f.inst.id, patch: { duration: 80 } }]);
    expect(upcomingVideo(longer, 50, 69)).toEqual([]);
    const cut = upcomingVideo(longer, 50, 70);
    expect(keys(cut)).toEqual([`${f.inst.id}/xc`]);
    expect(cut[0].sourceTime).toBeCloseTo(30, 9);
    expect(cut[0].localFrame).toBe(0);
    // From before the clip starts, with a long reach: what it starts with and what follows inside.
    expect(keys(upcomingVideo(longer, 0, 75))).toEqual([`${f.inst.id}/${f.xa.id}`, `${f.inst.id}/xc`]);
  });

  it('reaches a cut inside sooner in a clip that plays fast, and none in one that is held', () => {
    const base = withCompound();
    const xc = take(base.xv1.id, 160, 40, { id: 'xc', sourceIn: 30 });
    const variant = (patch: Partial<Clip>) =>
      applyEdits(base.p, [add(xc), { op: 'updateClip', id: base.inst.id, patch }]);
    // At double speed frame 160 of the sequence comes 30 frames into the clip, at frame 40.
    const fast = variant({ speed: 2 });
    expect(upcomingVideo(fast, 20, 39)).toEqual([]);
    expect(keys(upcomingVideo(fast, 20, 40))).toEqual([`${base.inst.id}/xc`]);
    expect(upcomingVideo(variant({ freeze: true }), 20, 69)).toEqual([]);
    // Reversed, the clip starts with frame 159 of the sequence and goes back from there.
    const back = variant({ reverse: true });
    const first = upcomingVideo(back, 0, 30);
    expect(keys(first)).toEqual([`${base.inst.id}/${base.xa.id}`]);
    expect(first[0].backwards).toBe(true);
    expect(first[0].sourceTime).toBeCloseTo(2 + 59 / 30, 9);
    // No clip of the sequence ends in the frames it then goes back through.
    expect(upcomingVideo(back, 10, 69)).toEqual([]);
  });

  it('goes down through compound clips in compound clips, and names each showing apart', () => {
    const { p } = chain(MAX_NEST);
    const deep = Array.from({ length: MAX_NEST }, (_, i) => `i${i + 1}`).join('/');
    expect(keys(upcomingVideo(p, -5, 20))).toEqual([`${deep}/leaf`]);
    expect(upcomingVideo(p, -5, 20)[0].sourceTime).toBeCloseTo(1 + (10 * MAX_NEST) / 30, 9);
    expect(upcomingVideo(chain(MAX_NEST + 1).p, -5, 20)).toEqual([]);

    const f = withCompound();
    const second = instance(f.p, f.v2.id, 'X', 20, 60, 130);
    const both = upcomingVideo(applyEdits(f.p, [add(second)]), 0, 30);
    expect(keys(both)).toEqual([`${f.inst.id}/${f.xa.id}`, `${second.id}/${f.xa.id}`]);
    expect(both[0].sourceTime).toBeCloseTo(2, 9);
    expect(both[1].sourceTime).toBeCloseTo(3, 9);
  });

  it('passes over the second piece of a compound clip cut in two, and over what does not show', () => {
    const f = withCompound();
    // Split at frame 40: the second piece goes on where the first leaves off.
    const split = applyEdits(f.p, [
      { op: 'updateClip', id: f.inst.id, patch: { duration: 30 } },
      add(instance(f.p, f.v1.id, 'X', 40, 30, 130, { id: 'second' })),
    ]);
    expect(upcomingVideo(split, 20, 60)).toEqual([]);
    // A clip that shows another sequence from the same frame on goes on from nothing.
    const yv = makeTrack('video', 0, undefined, 'Y');
    const other = applyEdits(split, [
      sequence('Y'),
      track(yv),
      add(take(yv.id, 100, 100, { id: 'in-y' })),
      { op: 'updateClip', id: 'second', patch: { seqId: 'Y' } },
    ]);
    expect(keys(upcomingVideo(other, 20, 60))).toEqual(['second/in-y']);
    // Moved to another place of the sequence, it is a cut like any other.
    const jump = applyEdits(split, [{ op: 'updateClip', id: 'second', patch: { sourceIn: 110 / 30 } }]);
    expect(keys(upcomingVideo(jump, 20, 60))).toEqual([`second/${f.xa.id}`]);
    // Coming in through a dissolve, it is in the picture from where the dissolve begins.
    const dissolve = applyEdits(jump, [
      { op: 'updateClip', id: 'second', patch: { transIn: makeTransition('crossDissolve', 10) } },
    ]);
    expect(keys(upcomingVideo(dissolve, 20, 60))).toEqual([`second/${f.xa.id}`]);
    expect(upcomingVideo(dissolve, 35, 60)).toEqual([]);
    for (const hide of [f.v1.id, f.xv1.id]) {
      const hidden = applyEdits(f.p, [{ op: 'updateTrack', id: hide, patch: { hidden: true } }]);
      expect(upcomingVideo(hidden, 0, 30)).toEqual([]);
    }
    const off = applyEdits(f.p, [{ op: 'updateClip', id: f.inst.id, patch: { enabled: false } }]);
    expect(upcomingVideo(off, 0, 30)).toEqual([]);
    const gone = applyEdits(f.p, [{ op: 'removeSequence', id: 'X' }]);
    expect(upcomingVideo(gone, 0, 30)).toEqual([]);
  });
});

describe('the clips playback is about to reach, where a compound clip was cut in two', () => {
  const keys = (layers: ClipLayer[]): string[] => layers.map((l) => l.key);

  /**
   * The sequence 'X' of `withCompound` with a second take, 'xc', right after the first on the same
   * track (the cut is at frame 160 of the sequence) and a take 'over' on a track above that plays
   * through that cut.
   */
  function cutInside() {
    const f = withCompound();
    const xv3 = makeTrack('video', 2, undefined, 'X');
    const p = applyEdits(f.p, [
      track(xv3),
      add(take(f.xv1.id, 160, 40, { id: 'xc', sourceIn: 30 })),
      add(take(xv3.id, 130, 60, { id: 'over', sourceIn: 10 })),
      { op: 'removeClip', id: f.inst.id },
    ]);
    return { ...f, p };
  }

  it('names the clip that begins exactly at the cut, and none that plays on through it', () => {
    const f = cutInside();
    // Two pieces that meet at frame 70, which is frame 160 of the sequence: the cut inside it.
    const p = applyEdits(f.p, [
      add(instance(f.p, f.v1.id, 'X', 10, 60, 100, { id: 'first' })),
      add(instance(f.p, f.v1.id, 'X', 70, 30, 160, { id: 'second' })),
    ]);
    const coming = upcomingVideo(p, 50, 80);
    // 'over' is in the last frame of the first piece: what plays it there plays it on. 'xc' is not.
    expect(keys(coming)).toEqual(['second/xc']);
    expect(coming[0].sourceTime).toBeCloseTo(30, 9);
    expect(coming[0].localFrame).toBe(0);
    expect(coming[0].backwards).toBe(false);
    // Out of reach it is not named, and in the picture it is no longer coming.
    expect(upcomingVideo(p, 50, 69)).toEqual([]);
    expect(upcomingVideo(p, 70, 99)).toEqual([]);
    // Left whole, the compound clip names the same clip as its own.
    const whole = applyEdits(f.p, [add(instance(f.p, f.v1.id, 'X', 10, 90, 100, { id: 'first' }))]);
    expect(keys(upcomingVideo(whole, 50, 80))).toEqual(['first/xc']);
    // Cut a frame later, 'xc' is in the first piece's last frame and carries on like 'over'.
    const later = applyEdits(f.p, [
      add(instance(f.p, f.v1.id, 'X', 10, 61, 100, { id: 'first' })),
      add(instance(f.p, f.v1.id, 'X', 71, 29, 161, { id: 'second' })),
    ]);
    expect(keys(upcomingVideo(later, 50, 69))).toEqual([]);
    expect(keys(upcomingVideo(later, 50, 80))).toEqual(['first/xc']);
    expect(keys(upcomingVideo(later, 71, 99))).toEqual([]);
  });

  it('names it for pieces that play backwards too: the clip that ends where they were cut', () => {
    const f = cutInside();
    // Backwards the first piece shows frames 189…160 of the sequence and the second 159…100.
    const p = applyEdits(f.p, [
      add(instance(f.p, f.v1.id, 'X', 10, 30, 160, { id: 'first', reverse: true })),
      add(instance(f.p, f.v1.id, 'X', 40, 60, 100, { id: 'second', reverse: true })),
    ]);
    expect(layerOf(resolveFrame(p, 39), 'first').inner?.frame).toBe(160);
    expect(layerOf(resolveFrame(p, 40), 'second').inner?.frame).toBe(159);
    const coming = upcomingVideo(p, 20, 50);
    expect(keys(coming)).toEqual([`second/${f.xa.id}`]);
    expect(coming[0].backwards).toBe(true);
    expect(coming[0].sourceTime).toBeCloseTo(2 + 59 / 30, 9);
  });

  it('goes by where each piece is in its own compound clip, one level down as well', () => {
    const f = cutInside();
    // The two pieces lie in a sequence 'Y', which a clip on the main timeline shows from its start.
    const yv = makeTrack('video', 0, undefined, 'Y');
    const p = applyEdits(f.p, [
      sequence('Y'),
      track(yv),
      add(instance(f.p, yv.id, 'X', 10, 60, 100, { id: 'first' })),
      add(instance(f.p, yv.id, 'X', 70, 30, 160, { id: 'second' })),
      add(instance(f.p, f.v1.id, 'Y', 0, 100, 0, { id: 'outer' })),
    ]);
    expect(keys(upcomingVideo(p, 50, 80))).toEqual(['outer/second/xc']);
    expect(keys(upcomingVideo(viewOf(p, 'Y'), 50, 80))).toEqual(['second/xc']);
  });
});

describe('the files a frame needs', () => {
  it('are those of the clips inside compound clips too', () => {
    const f = withCompound();
    const lut = { ...f.asset, id: 'look', kind: 'lut' as const };
    const p = applyEdits(f.p, [
      { op: 'addAsset', asset: lut },
      { op: 'updateClip', id: f.xb.id, patch: { grade: { ...DEFAULT_GRADE, lutId: 'look' } } },
    ]);
    expect(assetsInFrame(resolveFrame(p, 15))).toEqual(['asset1']);
    expect(assetsInFrame(resolveFrame(p, 40))).toEqual(['asset1', 'look']);
  });
});

describe('the clips playback is about to reach, inside a compound clip that plays backwards', () => {
  const keys = (layers: ClipLayer[]): string[] => layers.map((l) => l.key);

  /**
   * `withCompound` with a second take, 'xc', right after the first in the sequence (the cut is at
   * its frame 160), and the compound clip reversed and 90 frames long: it shows frames 189…100 of
   * the sequence, so frame 160 at frame 39 of the main timeline and frame 159 at frame 40.
   */
  function reversed(init: Partial<Clip> = {}) {
    const f = withCompound();
    const p = applyEdits(f.p, [
      add(take(f.xv1.id, 160, 40, { id: 'xc', sourceIn: 30, ...init })),
      { op: 'updateClip', id: f.inst.id, patch: { reverse: true, duration: 90 } },
    ]);
    expect(layerOf(resolveFrame(p, 39), f.inst.id).inner?.frame).toBe(160);
    expect(layerOf(resolveFrame(p, 40), f.inst.id).inner?.frame).toBe(159);
    return { ...f, p };
  }

  it('names the clip before a cut inside it, as it is drawn in its last frame', () => {
    const f = reversed();
    // Coming up, the compound clip starts with the last frame of the second take.
    const start = upcomingVideo(f.p, 0, 30);
    expect(keys(start)).toEqual([`${f.inst.id}/xc`]);
    expect(start[0].backwards).toBe(true);
    expect(start[0].sourceTime).toBeCloseTo(30 + 29 / 30, 9);
    // The first take comes into the picture at frame 40, with its last frame, running backwards.
    expect(upcomingVideo(f.p, 20, 39)).toEqual([]);
    const cut = upcomingVideo(f.p, 20, 40);
    expect(keys(cut)).toEqual([`${f.inst.id}/${f.xa.id}`]);
    expect(cut[0].clip).toBe(viewOf(f.p, 'X').clips[f.xa.id]);
    expect(cut[0].backwards).toBe(true);
    expect(cut[0].localFrame).toBe(59);
    expect(cut[0].sourceTime).toBeCloseTo(2 + 59 / 30, 9);
    // In the picture it is no longer coming, and from before the clip both are named.
    expect(upcomingVideo(f.p, 40, 99)).toEqual([]);
    // The timeline asked about is only ever looked ahead in: a horizon behind the frame names nothing.
    expect(upcomingVideo(f.p, 60, 20)).toEqual([]);
    expect(upcomingVideo(viewOf(f.p, 'X'), 170, 120)).toEqual([]);
    expect(keys(upcomingVideo(f.p, 0, 60))).toEqual([`${f.inst.id}/xc`, `${f.inst.id}/${f.xa.id}`]);
    // At double speed the cut comes after 15 frames of the clip, which shows every other frame.
    const fast = applyEdits(f.p, [{ op: 'updateClip', id: f.inst.id, patch: { speed: 2, duration: 45 } }]);
    const shown = [24, 25].map((frame) => layerOf(resolveFrame(fast, frame), f.inst.id).inner?.frame);
    expect(shown).toEqual([160, 158]);
    expect(upcomingVideo(fast, 12, 24)).toEqual([]);
    expect(keys(upcomingVideo(fast, 12, 25))).toEqual([`${f.inst.id}/${f.xa.id}`]);
  });

  it('names a clip that goes out through a dissolve from where the dissolve ends', () => {
    // The dissolve into the second take lies over frames 155…164 of the sequence; frame 164 is
    // shown at frame 35 of the main timeline.
    const f = reversed({ transIn: makeTransition('crossDissolve', 10) });
    expect(layerOf(resolveFrame(f.p, 35), f.inst.id).inner?.frame).toBe(164);
    expect(upcomingVideo(f.p, 20, 34)).toEqual([]);
    const coming = upcomingVideo(f.p, 20, 35);
    expect(keys(coming)).toEqual([`${f.inst.id}/${f.xa.id}`]);
    expect(coming[0].localFrame).toBe(64);
    expect(coming[0].backwards).toBe(true);
    expect(upcomingVideo(f.p, 35, 60)).toEqual([]);
  });

  it('passes over a piece of one take that goes on backwards from the piece after it, and over what does not show', () => {
    // The second take is the first one going on: frames 60 and on of the same place in the file.
    const f = reversed({ sourceIn: 4 });
    expect(upcomingVideo(f.p, 20, 60)).toEqual([]);
    // Another place in the file is a cut again; a clip that is switched off is not.
    const jump = applyEdits(f.p, [{ op: 'updateClip', id: 'xc', patch: { sourceIn: 5 } }]);
    expect(keys(upcomingVideo(jump, 20, 60))).toEqual([`${f.inst.id}/${f.xa.id}`]);
    const off = applyEdits(jump, [{ op: 'updateClip', id: f.xa.id, patch: { enabled: false } }]);
    expect(upcomingVideo(off, 20, 60)).toEqual([]);
    const hidden = applyEdits(jump, [{ op: 'updateTrack', id: f.xv1.id, patch: { hidden: true } }]);
    expect(upcomingVideo(hidden, 20, 60)).toEqual([]);
  });

  it('looks forwards again in a reversed compound clip inside a reversed one', () => {
    const f = withCompound();
    const yv = makeTrack('video', 0, undefined, 'Y');
    // 'mid' shows frames 189…100 of 'X' over frames 0…89 of 'Y', and 'outer' shows those backwards
    // from frame 10 on: frame 160 of 'X', where the second take begins, comes at frame 70.
    const p = applyEdits(f.p, [
      add(take(f.xv1.id, 160, 40, { id: 'xc', sourceIn: 30 })),
      { op: 'removeClip', id: f.inst.id },
      sequence('Y'),
      track(yv),
      add(instance(f.p, yv.id, 'X', 0, 90, 100, { id: 'mid', reverse: true })),
      add(instance(f.p, f.v1.id, 'Y', 10, 90, 0, { id: 'outer', reverse: true })),
    ]);
    const inX = (frame: number) =>
      layerOf(layerOf(resolveFrame(p, frame), 'outer').inner, 'mid').inner?.frame;
    expect([inX(69), inX(70)]).toEqual([159, 160]);
    expect(upcomingVideo(p, 50, 69)).toEqual([]);
    const coming = upcomingVideo(p, 50, 70);
    expect(keys(coming)).toEqual(['outer/mid/xc']);
    expect(coming[0].backwards).toBe(false);
    expect(coming[0].localFrame).toBe(0);
    expect(coming[0].sourceTime).toBeCloseTo(30, 9);
    // The sequence in between, looked at on its own, plays 'X' backwards.
    expect(keys(upcomingVideo(viewOf(p, 'Y'), 0, 40))).toEqual([`mid/${f.xa.id}`]);
  });

  it('names what a piece of a cut compound clip comes in with, backwards, that the piece after it does not show', () => {
    const f = withCompound();
    const xv3 = makeTrack('video', 2, undefined, 'X');
    const yv = makeTrack('video', 0, undefined, 'Y');
    // 'X' with a second take from frame 160 and a take above that plays through that cut; in 'Y'
    // two pieces of a compound clip showing 'X' that meet there, at frame 70 of 'Y'. 'outer' plays
    // 'Y' backwards: its frame 70 at frame 29 of the main timeline, its frame 69 at frame 30.
    const p = applyEdits(f.p, [
      track(xv3),
      add(take(f.xv1.id, 160, 40, { id: 'xc', sourceIn: 30 })),
      add(take(xv3.id, 130, 60, { id: 'over', sourceIn: 10 })),
      { op: 'removeClip', id: f.inst.id },
      sequence('Y'),
      track(yv),
      add(instance(f.p, yv.id, 'X', 10, 60, 100, { id: 'first' })),
      add(instance(f.p, yv.id, 'X', 70, 30, 160, { id: 'second' })),
      add(instance(f.p, f.v1.id, 'Y', 0, 100, 0, { id: 'outer', reverse: true })),
    ]);
    expect(layerOf(resolveFrame(p, 30), 'outer').inner?.frame).toBe(69);
    expect(upcomingVideo(p, 10, 29)).toEqual([]);
    const coming = upcomingVideo(p, 10, 30);
    // 'over' is in the first frame of the second piece: what plays it there plays it on.
    expect(keys(coming)).toEqual([`outer/first/${f.xa.id}`]);
    expect(coming[0].backwards).toBe(true);
    expect(coming[0].sourceTime).toBeCloseTo(2 + 59 / 30, 9);
    expect(upcomingVideo(p, 30, 60)).toEqual([]);
  });
});
