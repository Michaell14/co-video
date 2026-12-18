import {
  ASSET_DEFAULTS,
  DEFAULT_COMPRESSOR,
  DEFAULT_EQ,
  DEFAULT_TEXT,
  MAIN,
  MAX_NEST,
  above,
  applyEdits,
  below,
  clipEnd,
  clipsOnTrack,
  emptyProject,
  everySequence,
  hasSourceTime,
  innerFrameAt,
  makeClip,
  makeTrack,
  makeTransition,
  reaches,
  resolveFrame,
  viewOf,
} from '../src';
import type { Asset, Clip, ClipLayer, ClipType, Edit, ID, Project, Track } from '../src';

/** Numbers from 0 up to 1 that are the same on every run. */
export type Rnd = () => number;
export const seeded = (seed: number): Rnd => {
  let s = seed >>> 0;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
};
export const int = (rnd: Rnd, n: number): number => Math.floor(rnd() * n);
export const pick = <T>(rnd: Rnd, list: readonly T[]): T => list[int(rnd, list.length)];
export const some = <T>(rnd: Rnd, list: readonly T[], chance: number): T[] =>
  list.filter(() => rnd() < chance);

/** Ten minutes of video with sound, and a still. */
export const FILM: Asset = {
  ...ASSET_DEFAULTS,
  id: 'film',
  name: 'film.mp4',
  kind: 'video',
  duration: 600,
  width: 1920,
  height: 1080,
  fps: 30,
  hasVideo: true,
  hasAudio: true,
};
export const STILL: Asset = { ...ASSET_DEFAULTS, id: 'still', name: 'still.png', kind: 'image' };

export const FPS: readonly (readonly [number, number])[] = [
  [24, 1],
  [25, 1],
  [30000, 1001],
  [30, 1],
  [60, 1],
];

export interface Shape {
  fps?: readonly [number, number];
  /** How likely a clip is to begin where the one before it ends. */
  touching?: number;
  /** Whether tracks can be locked. */
  locks?: boolean;
  /** Whether clips can play at other speeds, backwards, on ramps or as stills. */
  speeds?: boolean;
  /** The most clips on a track. */
  perTrack?: number;
}

let serial = 0;
/** An id that is new and the same on every run that makes ids in the same order. */
export const nextId = (prefix: string): ID => `${prefix}${++serial}`;
export const resetIds = (): void => {
  serial = 0;
};

/** A main timeline put together at random: tracks with their settings, clips, links, markers. */
export function randomProject(rnd: Rnd, shape: Shape = {}): Project {
  const [fpsNum, fpsDen] = shape.fps ?? pick(rnd, FPS);
  const tracks: Track[] = [];
  const nv = 2 + int(rnd, 3);
  const na = 1 + int(rnd, 3);
  for (let i = 0; i < nv; i++)
    tracks.push({
      ...makeTrack('video', i),
      id: nextId('v'),
      hidden: rnd() < 0.12,
      locked: !!shape.locks && rnd() < 0.08,
      name: rnd() < 0.2 ? `Layer ${i}` : '',
      height: pick(rnd, [64, 64, 40, 96]),
    });
  for (let i = 0; i < na; i++)
    tracks.push({
      ...makeTrack('audio', i),
      id: nextId('a'),
      volume: pick(rnd, [0, 0, -6, 3]),
      pan: pick(rnd, [0, 0, -0.5, 0.25]),
      muted: rnd() < 0.15,
      locked: !!shape.locks && rnd() < 0.08,
      eq: rnd() < 0.2 ? { ...DEFAULT_EQ, enabled: rnd() < 0.7, low: -3 } : null,
      compressor: rnd() < 0.15 ? { ...DEFAULT_COMPRESSOR, enabled: rnd() < 0.7 } : null,
    });
  const fade = makeTransition('dissolve', 6);
  const clips: Clip[] = [];
  for (const t of tracks) {
    let at = int(rnd, 20);
    const count = int(rnd, (shape.perTrack ?? 5) + 1);
    for (let i = 0; i < count; i++) {
      const duration = 4 + int(rnd, 50);
      const type: ClipType =
        t.kind === 'audio'
          ? 'audio'
          : pick(rnd, ['video', 'video', 'video', 'image', 'text', 'shape', 'solid', 'adjustment'] as const);
      const media = type === 'video' || type === 'audio';
      const init: Partial<Clip> = {
        id: nextId('c'),
        name: rnd() < 0.5 ? `clip ${i}` : '',
        start: at,
        duration,
        assetId: media ? FILM.id : type === 'image' ? STILL.id : null,
        sourceIn: media ? int(rnd, 3000) / 30 : 0,
        enabled: rnd() > 0.1,
        fadeIn: rnd() < 0.25 ? 1 + int(rnd, 4) : 0,
        fadeOut: rnd() < 0.25 ? 1 + int(rnd, 4) : 0,
      };
      if (t.kind === 'video') {
        if (rnd() < 0.3) init.transIn = fade;
        if (rnd() < 0.2) init.transOut = fade;
        if (rnd() < 0.15) init.opacity = 0.5;
        if (rnd() < 0.1) init.blend = 'screen';
        if (rnd() < 0.15)
          init.keyframes = {
            x: [
              { t: 0, v: 0, e: 'linear' },
              { t: duration - 1, v: 0.5, e: 'linear' },
            ],
          };
        if (type === 'text')
          init.text = {
            ...DEFAULT_TEXT,
            animIn: { type: rnd() < 0.4 ? 'fade' : 'none', duration: 3 },
            animOut: { type: rnd() < 0.4 ? 'fade' : 'none', duration: 3 },
          };
      } else if (rnd() < 0.15) {
        init.volume = -4;
      }
      if (media && shape.speeds) {
        const kind = rnd();
        if (kind < 0.1) init.speed = pick(rnd, [0.5, 2, 1.5]);
        else if (kind < 0.16) init.reverse = true;
        else if (kind < 0.22)
          init.ramp = [
            { m: (init.sourceIn as number) + 0.2, v: 1 },
            { m: (init.sourceIn as number) + 0.8, v: 2 },
          ];
        else if (kind < 0.27 && type === 'video') init.freeze = true;
      }
      clips.push(makeClip(type, t.id, init));
      at += duration + (rnd() < (shape.touching ?? 0.4) ? 0 : 1 + int(rnd, 15));
    }
  }
  // Some pictures are linked to a sound, as a take is.
  const pictures = clips.filter((c) => c.type === 'video');
  const sounds = clips.filter((c) => c.type === 'audio');
  for (let i = 0; i < Math.min(pictures.length, sounds.length); i++) {
    if (rnd() < 0.4) pictures[i].linkId = sounds[i].linkId = nextId('l');
  }
  const edits: Edit[] = [
    { op: 'addAsset', asset: FILM },
    { op: 'addAsset', asset: STILL },
  ];
  for (const track of tracks) edits.push({ op: 'addTrack', track });
  for (const clip of clips) edits.push({ op: 'addClip', clip });
  for (let i = int(rnd, 4); i > 0; i--)
    edits.push({
      op: 'setMarker',
      marker: { id: nextId('m'), frame: int(rnd, 300), name: '', color: '#f59e0b', note: '' },
    });
  return applyEdits(emptyProject({ fpsNum, fpsDen }), edits);
}

/** Freeze a value and everything it holds, so that writing to any of it throws. */
export function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== 'object' || seen.has(value)) return value;
  seen.add(value);
  for (const v of Object.values(value)) deepFreeze(v, seen);
  return Object.isFrozen(value) ? value : Object.freeze(value);
}

/** The pairs of clips that share a frame of one track. */
export function overlaps(p: Project): string[] {
  const out: string[] = [];
  for (const t of Object.values(p.tracks)) {
    let reach = -Infinity;
    let last = '';
    for (const c of clipsOnTrack(p, t.id)) {
      if (c.start < reach) out.push(`${last}/${c.id} on ${t.id}`);
      if (clipEnd(c) > reach) {
        reach = clipEnd(c);
        last = c.id;
      }
    }
  }
  return out;
}

/**
 * What is wrong with a project as a whole, in sentences; none when it is sound: the records at its
 * top are those of the sequence it shows, every clip is on a track of the one sequence that holds
 * it, of its kind, no id is used twice, no clips of two sequences are linked, no compound clip
 * shows a sequence that is not there, lies inside itself or deeper than compound clips go.
 */
export function faults(p: Project): string[] {
  const out: string[] = [];
  const shown = p.sequences[p.seq];
  if (!shown) return [`shows ${p.seq}, which it does not have`];
  if (p.tracks !== shown.tracks || p.clips !== shown.clips || p.markers !== shown.markers)
    out.push('the records at the top are not those of the sequence shown');
  if (everySequence(p) !== p.sequences) out.push('everySequence is not p.sequences');
  const clipSeq = new Map<ID, ID>();
  const trackSeq = new Map<ID, ID>();
  const linkSeq = new Map<ID, ID>();
  for (const [id, s] of Object.entries(p.sequences)) {
    if (s.id !== id) out.push(`sequence ${id} is called ${s.id}`);
    if (id !== MAIN && Object.keys(s.markers).length) out.push(`markers inside ${id}`);
    for (const [tid, t] of Object.entries(s.tracks)) {
      if (t.id !== tid) out.push(`track ${tid} is called ${t.id}`);
      if (t.seq !== id) out.push(`track ${tid} of ${id} says ${t.seq}`);
      if (trackSeq.has(tid)) out.push(`track ${tid} is in ${trackSeq.get(tid)} and ${id}`);
      trackSeq.set(tid, id);
    }
    for (const [cid, c] of Object.entries(s.clips)) {
      if (c.id !== cid) out.push(`clip ${cid} is called ${c.id}`);
      if (clipSeq.has(cid)) out.push(`clip ${cid} is in ${clipSeq.get(cid)} and ${id}`);
      clipSeq.set(cid, id);
      const t = s.tracks[c.trackId];
      if (!t) out.push(`clip ${cid} of ${id} is on ${c.trackId}, which is not a track of it`);
      else if ((c.type === 'audio') !== (t.kind === 'audio'))
        out.push(`clip ${cid} (${c.type}) on a ${t.kind} track`);
      if (!Number.isInteger(c.start) || !Number.isInteger(c.duration) || c.start < 0 || c.duration < 1)
        out.push(`clip ${cid} at ${c.start} for ${c.duration}`);
      if (!Number.isFinite(c.sourceIn)) out.push(`clip ${cid} begins at ${c.sourceIn}`);
      if (c.linkId) {
        const other = linkSeq.get(c.linkId);
        if (other !== undefined && other !== id) out.push(`link ${c.linkId} joins ${other} and ${id}`);
        linkSeq.set(c.linkId, id);
      }
      if (c.seqId != null) {
        if (c.type !== 'video' && c.type !== 'audio') out.push(`compound clip ${cid} is a ${c.type}`);
        if (c.assetId !== null) out.push(`compound clip ${cid} has media`);
        if (c.type === 'audio' && c.freeze) out.push(`the sound ${cid} of a compound clip is a still`);
        if (!Object.hasOwn(p.sequences, c.seqId))
          out.push(`clip ${cid} shows ${c.seqId}, which is not there`);
        if (c.seqId === MAIN) out.push(`clip ${cid} shows the main timeline`);
      }
    }
  }
  for (const id of Object.keys(p.sequences)) {
    if (reaches(p, id, id)) out.push(`${id} lies inside itself`);
    const depth = above(p, id) + below(p, id);
    if (depth > MAX_NEST) out.push(`${id} is in a chain ${depth} deep`);
  }
  return out;
}

/** One clip as a frame draws it, without the track: what there is to compare between two projects. */
export interface Leaf {
  id: ID;
  localFrame: number;
  sourceTime: number;
  v: ClipLayer['v'];
  anim: ClipLayer['anim'];
  /** The transition the clip is drawn through, and which side of it the clip is. */
  via: string;
  /** The clip of the timeline that was drawn which this one is, or is drawn inside of. */
  top: ID;
  /** Whether the frame is one of the clip's own: not one before or after it that a transition asks for. */
  own: boolean;
}

const round = (n: number): number => Math.round(n * 1e9) / 1e9;

/**
 * The clips a frame draws, bottom to top, with a compound clip replaced by what its sequence draws
 * at the frame it shows (`innerFrameAt`), however deep that goes. Two projects that give the same
 * list for a frame show the same picture there, whether a clip lies on the timeline or inside a
 * compound clip on it.
 */
export function leaves(p: Project, frame: number, depth = 0): Leaf[] {
  const out: Leaf[] = [];
  const side = (l: ClipLayer | null, via: string): void => {
    if (!l) return;
    if (l.clip.seqId != null) {
      if (depth > MAX_NEST) return;
      const inner = viewOf(p, l.clip.seqId);
      const own = l.localFrame >= 0 && l.localFrame < l.clip.duration;
      for (const leaf of leaves(inner, innerFrameAt(l.clip, l.localFrame, p), depth + 1))
        out.push({ ...leaf, via: via + leaf.via, top: l.clip.id, own: own && leaf.own });
      return;
    }
    out.push({
      id: l.clip.id,
      localFrame: l.localFrame,
      // A clip without media of its own has no place in it to compare.
      sourceTime: hasSourceTime(l.clip.type) ? round(l.sourceTime) : 0,
      v: l.v,
      anim: l.anim,
      via,
      top: l.clip.id,
      own: l.localFrame >= 0 && l.localFrame < l.clip.duration,
    });
  };
  for (const layer of resolveFrame(p, frame).layers) {
    if (layer.kind === 'clip') side(layer.layer, '');
    else {
      const t = `${layer.transition.type}@${round(layer.progress)}`;
      side(layer.a, `${t}:a `);
      side(layer.b, `${t}:b `);
    }
  }
  return out;
}
