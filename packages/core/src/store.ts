/**
 * ProjectStore — the bridge between the collaborative Yjs document and the immutable `Project`
 * snapshot that the rest of the app reads.
 *
 * Document layout (all top-level Y.Maps):
 *   meta       { schema }                       ← the layout it is written in (see `sayLayout`)
 *   settings   flat ProjectSettings fields
 *   assets     id → Y.Map(flat Asset fields)
 *   tracks     id → Y.Map(flat Track fields)      ← the tracks of the main timeline
 *   clips      id → Y.Map(flat Clip fields)       ← per-field last-writer-wins merging
 *   folders    id → JSON
 *   markers    id → JSON
 *   sequences  id → Y.Map({ name, createdAt })    ← the compound clips there are
 *   seqTracks  id → Y.Map(flat Track fields, seq) ← the tracks inside compound clips
 *
 * Clips are stored flat and keyed by id with a `trackId` field, so two people can move, trim and
 * grade the same clip concurrently and every field converges independently. So does every setting
 * inside a grade, a title, a list of effects or anything else that is a value of values: a setting
 * that is changed is written under a key of its own beside the field, `grade.exposure`, and laid
 * over it when it is read (see `settings.ts`). Map and key are all that undo goes by, which is why
 * they are keys of the same flat map and not maps of their own.
 *
 * A project is one main timeline and any number of other sequences, each the contents of a compound
 * clip (see `sequences.ts`). `tracks` and `markers` are those of the main timeline, and a track's
 * map there does not say which sequence the track is in: a project without compound clips is
 * stored exactly as it was before there were any. A track inside a compound clip is in `seqTracks`
 * and names its sequence under `seq`, written once when the track is made. Every clip of every
 * sequence is in `clips`, and a clip is in the sequence of its track.
 */
import * as Y from 'yjs';
import { readBeats } from './beats';
import {
  ASSET_DEFAULTS,
  BASE_SCHEMA,
  CLIP_DEFAULTS,
  CLIP_TYPE_COLORS,
  DEFAULT_COMPRESSOR,
  DEFAULT_DUCK,
  DEFAULT_EQ,
  DEFAULT_GRADE,
  DEFAULT_MASK,
  DEFAULT_SETTINGS,
  DEFAULT_SHAPE,
  DEFAULT_STEADY,
  DEFAULT_TEXT,
  DEFAULT_TRACK_HEIGHT,
  FILE_SCHEMA,
  MAIN,
  MARKER_COLORS,
  RAMP_MEDIA,
  SCHEMA_VERSION,
  SETTINGS_SCHEMA,
  TRACK_DEFAULTS,
  hasSourceTime,
  mainSequence,
  starterTracks,
} from './defaults';
import { getEffectDef, isHiding, type ParamDef } from './effects';
import { conformEasing, evalKeyframes } from './keyframes';
import { areasKept, onPicture } from './ops';
import { overlappingPairs, roundedTogether, separateClips } from './overlaps';
import { clipEnd, inStep } from './query';
import { conformRamp } from './ramp';
import { type Around, type LayoutMap, fileSchema, layoutOf, layoutOfProject } from './schema';
import {
  type Covered,
  beginsAt,
  below,
  clipAtFps,
  everySequence,
  findClip,
  frameForFrame,
  heldTo,
  keepsTo,
  onIdentityClock,
  projectOf,
  rootOf,
  sequenceOf,
  sequenceSpan,
  sourceInAtFps,
  viewOf,
} from './sequences';
import {
  composed,
  fieldOf,
  holderOf,
  isNested,
  isOwnKey,
  keepNested,
  settingWrites,
  settingsOf,
} from './settings';
import { type Fps, clipAtRate, fpsOf, framesToSeconds, sameRate } from './time';
import { getTransitionDef } from './transitions';
import type {
  Asset,
  AssetColorInfo,
  AssetKind,
  BlendMode,
  Clip,
  ColorMode,
  CurvePoint,
  Edit,
  EffectInstance,
  FitMode,
  Folder,
  ID,
  InputColorSpace,
  Keyframe,
  Marker,
  ParamValue,
  Project,
  ProjectSettings,
  Sequence,
  SequenceInfo,
  ShapeKind,
  ToneMapOp,
  Track,
  TrackKey,
  Transition,
} from './types';
import { clamp, deepEqual, hexColor } from './util';

type Listener = () => void;
type Json = Record<string, unknown>;

/** Turns a value from the wire into a well-formed one, or `undefined` to keep the default. */
type Reader = (v: unknown) => unknown;
type Readers<T> = { [K in keyof T]?: Reader };

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Coerce arbitrary JSON from the wire into a well-formed entity using `defaults` as the type guide.
 * Numbers, booleans, strings and nested plain objects are checked against the default's own type;
 * anything else (arrays, nullable values, enumerations) has no type to go by and is only accepted
 * through a reader, so a field nobody vouched for can never reach the renderer as-is.
 *
 * A value that is already exactly well-formed is handed back as it is, here and in every reader
 * below. Nested values in the document are replaced, never mutated, so they keep their identity
 * from one read of an entity to the next and whatever caches by identity downstream keeps working.
 */
function conform<T extends object>(defaults: T, json: unknown, readers: Readers<T> = {}): T {
  if (!isObj(json)) return { ...defaults };
  const out: Json = { ...(defaults as Json) };
  const keys = Object.keys(defaults);
  let asIs = Object.keys(json).length === keys.length;
  for (const key of keys) {
    const v = json[key];
    const d = (defaults as Json)[key];
    const reader = (readers as Record<string, Reader | undefined>)[key];
    let next: unknown;
    if (v === undefined) next = undefined;
    else if (reader) next = reader(v);
    else if (typeof d === 'number') next = isNum(v) ? v : undefined;
    else if (typeof d === 'boolean') next = typeof v === 'boolean' ? v : undefined;
    else if (typeof d === 'string') next = typeof v === 'string' ? v : undefined;
    else if (isObj(d)) next = isObj(v) ? conform(d, v) : undefined;
    if (next !== undefined) out[key] = next;
    if (next === undefined || next !== v) asIs = false;
  }
  return (asIs ? json : out) as T;
}

/** Read every item of a list, dropping the ones `read` rejects. */
function conformList<T>(list: readonly unknown[], read: (item: unknown) => T | undefined): T[] {
  let out: T[] | null = null;
  for (let i = 0; i < list.length; i++) {
    const next = read(list[i]);
    if (!out && next !== list[i]) out = list.slice(0, i) as T[];
    if (out && next !== undefined) out.push(next);
  }
  return out ?? (list as T[]);
}

/** `list` in ascending order of `key`. */
function inOrder<T>(list: T[], key: (item: T) => number): T[] {
  for (let i = 1; i < list.length; i++) {
    if (key(list[i]) < key(list[i - 1])) return list.slice().sort((a, b) => key(a) - key(b));
  }
  return list;
}

const strOrNull: Reader = (v) => (v === null || typeof v === 'string' ? v : undefined);
const boolOrNull: Reader = (v) => (v === null || typeof v === 'boolean' ? v : undefined);
/** Every colour in the model goes through `hexColor`, which says why. */
const color: Reader = (v) => hexColor(v) ?? undefined;

/**
 * A number that an audio node, a canvas or a font has to accept. Past these ranges nothing sounds
 * or looks any different, and some of them throw: a gain of 1e39 dB is not a finite number of
 * anything, and a canvas cannot be 1e308 pixels wide.
 */
const within =
  (lo: number, hi: number): Reader =>
  (v) =>
    isNum(v) ? clamp(v, lo, hi) : undefined;

const decibels = within(-60, 24);
const balance = within(-1, 1);
const fraction = within(0, 1);
/** Lengths of a title or a shape, in units of the type size or of the frame. */
const extent = within(0, 100);

/**
 * A font family goes into a CSS font shorthand between double quotes. A name that could end the
 * quotes early makes the whole shorthand something that is not a font.
 */
const fontFamily: Reader = (v) =>
  typeof v === 'string' && v.length > 0 && v.length <= 100 && !/["'\\\u0000-\u001f\u007f]/.test(v)
    ? v
    : undefined;

/**
 * Longest name the readers pass on, in UTF-16 code units: of a project, an asset, a clip, a track,
 * a marker or a folder, and of whoever imported an asset. A file name has at most 255 bytes, so
 * nothing anyone would call a name comes near it. What is longer is cut when it is read: every
 * collaborator draws these in lists and on clips, and one megabyte-long name in the shared document
 * would otherwise be laid out by all of them. The text of a title is content, not a name, and has
 * no such bound.
 */
export const MAX_NAME_LENGTH = 500;

/**
 * Longest poster of an asset the readers pass on, as the length of its data URL. A poster 320
 * pixels wide is a few kilobytes for ordinary footage and some 130,000 characters for a portrait
 * frame of pure noise. Only that of a picture many times taller than wide comes out longer, and
 * whoever writes posters has to draw such a one smaller: anything longer is read as no poster.
 */
export const MAX_THUMB_LENGTH = 256 * 1024;

/** `text` cut to `max` code units, without leaving half of a surrogate pair at the end. */
function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

const nameText: Reader = (v) => (typeof v === 'string' ? cut(v, MAX_NAME_LENGTH) : undefined);

/** Reader for a closed set of strings, written as a record so the compiler keeps it exhaustive. */
const oneOf =
  <T extends string>(allowed: Record<T, true>): Reader =>
  (v) =>
    typeof v === 'string' && Object.hasOwn(allowed, v) ? v : undefined;

const shaped =
  <T extends object>(defaults: T, readers?: Readers<T>): Reader =>
  (v) =>
    isObj(v) ? conform(defaults, v, readers) : undefined;

const nullable =
  (reader: Reader): Reader =>
  (v) =>
    v === null ? null : reader(v);

/**
 * Entity ids arrive as map keys chosen by whoever wrote them. `__proto__` is the one key that would
 * replace a record's prototype instead of adding an entry.
 */
const isSafeId = (id: string): boolean => id !== '__proto__';

/** Longest timeline the model accepts, in frames: weeks of footage at any real frame rate. */
const MAX_FRAMES = 100_000_000;

const BLEND_MODES: Record<BlendMode, true> = {
  normal: true,
  multiply: true,
  screen: true,
  overlay: true,
  darken: true,
  lighten: true,
  'color-dodge': true,
  'color-burn': true,
  'hard-light': true,
  'soft-light': true,
  difference: true,
  exclusion: true,
  add: true,
  subtract: true,
  hue: true,
  saturation: true,
  color: true,
  luminosity: true,
};
const FIT_MODES: Record<FitMode, true> = {
  contain: true,
  cover: true,
  stretch: true,
  none: true,
  blur: true,
};
const SHAPE_KINDS: Record<ShapeKind, true> = {
  rect: true,
  ellipse: true,
  triangle: true,
  star: true,
  polygon: true,
  line: true,
  arrow: true,
};
const ASSET_KINDS: Record<AssetKind, true> = { video: true, audio: true, image: true, lut: true };
const INPUT_COLOR_SPACES: Record<InputColorSpace, true> = {
  auto: true,
  srgb: true,
  rec709: true,
  'display-p3': true,
  'rec2020-pq': true,
  'rec2020-hlg': true,
  linear: true,
  slog3: true,
  logc3: true,
  vlog: true,
};
const COLOR_MODES: Record<ColorMode, true> = { sdr: true, 'hdr-pq': true, 'hdr-hlg': true };
const TONE_MAP_OPS: Record<ToneMapOp, true> = {
  none: true,
  reinhard: true,
  hable: true,
  aces: true,
  bt2390: true,
};

const isParam = (v: unknown): v is ParamValue =>
  isNum(v) || typeof v === 'boolean' || typeof v === 'string' || (Array.isArray(v) && v.every(isNum));

/**
 * Parameter values of an effect or transition. `defs` is its schema when the type is a known one:
 * it says which of the strings are colours.
 */
function readParams(v: unknown, defs: readonly ParamDef[] = []): Record<string, ParamValue> {
  if (!isObj(v)) return {};
  const entries = Object.entries(v);
  const good = entries.filter(
    (entry): entry is [string, ParamValue] => isSafeId(entry[0]) && isParam(entry[1]),
  );
  let params = good.length === entries.length ? (v as Record<string, ParamValue>) : Object.fromEntries(good);
  for (const d of defs) {
    if (d.type !== 'color' || !Object.hasOwn(params, d.key)) continue;
    const hex = hexColor(params[d.key]) ?? d.default;
    if (hex === params[d.key]) continue;
    if (params === v) params = { ...params };
    params[d.key] = hex;
  }
  return params;
}

function readEffect(e: unknown): EffectInstance | undefined {
  if (!isObj(e) || typeof e.id !== 'string' || typeof e.type !== 'string') return undefined;
  const params = readParams(e.params, getEffectDef(e.type)?.params);
  const enabled = e.enabled !== false;
  if (enabled === e.enabled && params === e.params && Object.keys(e).length === 4)
    return e as unknown as EffectInstance;
  return { id: e.id, type: e.type, enabled, params };
}

const readEffects: Reader = (v) => (Array.isArray(v) ? conformList(v, readEffect) : undefined);

const readTransition: Reader = (v) => {
  if (v === null) return null;
  if (!isObj(v) || typeof v.type !== 'string' || !isNum(v.duration)) return undefined;
  const params = readParams(v.params, getTransitionDef(v.type)?.params);
  const duration = Math.max(1, v.duration);
  if (duration === v.duration && params === v.params && Object.keys(v).length === 3) return v;
  const t: Transition = { type: v.type, duration, params };
  return t;
};

function readKeyframe(k: unknown, range?: Reader): Keyframe | undefined {
  if (!isObj(k) || !isNum(k.t) || !isNum(k.v)) return undefined;
  const e = conformEasing(k.e);
  const v = range ? (range(k.v) as number) : k.v;
  return e === k.e && v === k.v && Object.keys(k).length === 3
    ? (k as unknown as Keyframe)
    : { t: k.t, v, e };
}

/** An animated property keeps to the range of the property itself. */
const KEYFRAME_RANGES: Record<string, Reader | undefined> = { volume: decibels, pan: balance };

const readKeyframes: Reader = (v) => {
  if (!isObj(v)) return undefined;
  const out: Record<string, Keyframe[]> = {};
  let asIs = true;
  for (const [path, list] of Object.entries(v)) {
    if (!isSafeId(path) || !Array.isArray(list)) {
      asIs = false;
      continue;
    }
    const range = Object.hasOwn(KEYFRAME_RANGES, path) ? KEYFRAME_RANGES[path] : undefined;
    // Evaluation binary-searches the list, so it has to arrive in time order.
    out[path] = inOrder(
      conformList(list, (k) => readKeyframe(k, range)),
      (k) => k.t,
    );
    if (out[path] !== list) asIs = false;
  }
  return asIs ? v : out;
};

const readWheel: Reader = (v) => (Array.isArray(v) && v.length === 4 && v.every(isNum) ? v : undefined);

const isPoint = (pt: unknown): pt is CurvePoint =>
  Array.isArray(pt) && pt.length === 2 && isNum(pt[0]) && isNum(pt[1]);

const readCurve: Reader = (v) => {
  if (!Array.isArray(v)) return undefined;
  const pts = conformList(v, (pt) => (isPoint(pt) ? pt : undefined));
  // The curve baker interpolates between neighbours: it needs two points, left to right.
  return pts.length >= 2 ? inOrder(pts, (pt) => pt[0]) : undefined;
};

/** Longest id of a sequence. No clip can name one that is longer, so none is read. */
const MAX_SEQUENCE_ID_LENGTH = 64;

/** The sequence a clip shows. No clip shows the main timeline: that is what everything is shown on. */
const sequenceId: Reader = (v) => {
  if (v === null) return null;
  return typeof v === 'string' && v.length >= 1 && v.length <= MAX_SEQUENCE_ID_LENGTH && v !== MAIN
    ? v
    : undefined;
};

/** The words of a title with their frames. Which of them the text still has is seen when they are shown. */
const readWords: Reader = (v) =>
  Array.isArray(v)
    ? conformList(v, (w) =>
        Array.isArray(w) && w.length === 2 && isNum(w[0]) && typeof w[1] === 'string' ? w : undefined,
      )
    : undefined;

const CLIP_READERS: Readers<typeof CLIP_DEFAULTS> = {
  assetId: strOrNull,
  ramp: conformRamp,
  keepPitch: boolOrNull,
  name: nameText,
  label: nullable(color),
  linkId: strOrNull,
  seqId: sequenceId,
  blend: oneOf(BLEND_MODES),
  fit: oneOf(FIT_MODES),
  effects: readEffects,
  grade: nullable(
    shaped(DEFAULT_GRADE, {
      lift: readWheel,
      gamma: readWheel,
      gain: readWheel,
      offset: readWheel,
      curves: shaped(DEFAULT_GRADE.curves, { m: readCurve, r: readCurve, g: readCurve, b: readCurve }),
      hueSat: readCurve,
      hueHue: readCurve,
      lumSat: readCurve,
      lutId: strOrNull,
    }),
  ),
  volume: decibels,
  pan: balance,
  clearVoice: within(0, 100),
  mask: nullable(shaped(DEFAULT_MASK, { type: oneOf({ rect: true, ellipse: true }) })),
  steady: nullable(shaped(DEFAULT_STEADY, { strength: within(0, 1), zoom: within(1, 2) })),
  keyframes: readKeyframes,
  transIn: readTransition,
  transOut: readTransition,
  text: nullable(
    shaped(DEFAULT_TEXT, {
      font: fontFamily,
      size: extent,
      // CSS knows the weights 1 to 1000 and no others.
      weight: (v) => (isNum(v) ? clamp(Math.round(v), 1, 1000) : undefined),
      color,
      align: oneOf({ left: true, center: true, right: true }),
      lineHeight: extent,
      letterSpacing: within(-1, 100),
      grow: oneOf({ middle: true, up: true }),
      boxWidth: nullable(extent),
      fitted: nullable((v) => (Array.isArray(v) && v.length === 8 && v.every(isNum) ? v : undefined)),
      gradient: shaped(DEFAULT_TEXT.gradient, { from: color, to: color }),
      stroke: shaped(DEFAULT_TEXT.stroke, { color, width: extent }),
      shadow: shaped(DEFAULT_TEXT.shadow, {
        color,
        blur: extent,
        x: within(-100, 100),
        y: within(-100, 100),
        opacity: fraction,
      }),
      bg: shaped(DEFAULT_TEXT.bg, { color, opacity: fraction, padX: extent, padY: extent, radius: extent }),
      spoken: shaped(DEFAULT_TEXT.spoken, {
        style: oneOf({ together: true, light: true, box: true, one: true }),
        color,
      }),
      words: nullable(readWords),
    }),
  ),
  shape: nullable(
    shaped(DEFAULT_SHAPE, {
      kind: oneOf(SHAPE_KINDS),
      w: extent,
      h: extent,
      fill: color,
      gradient: shaped(DEFAULT_SHAPE.gradient, { from: color, to: color }),
      stroke: color,
      strokeWidth: extent,
      radius: fraction,
      // The outline is drawn one vertex at a time.
      sides: (v) => (isNum(v) ? clamp(Math.round(v), 3, 64) : undefined),
    }),
  ),
};

function readClip(id: ID, json: unknown): Clip | null {
  if (!isSafeId(id) || !isObj(json) || typeof json.trackId !== 'string') return null;
  if (typeof json.type !== 'string' || !Object.hasOwn(CLIP_TYPE_COLORS, json.type)) return null;
  const clip: Clip = {
    ...conform(CLIP_DEFAULTS, json, CLIP_READERS),
    id,
    trackId: json.trackId,
    type: json.type as Clip['type'],
  };
  clip.start = clamp(Math.round(clip.start), 0, MAX_FRAMES);
  clip.duration = clamp(Math.round(clip.duration), 1, MAX_FRAMES);
  clip.speed = clip.speed > 0 ? clip.speed : 1;
  // A compound clip is the picture or the sound of a sequence, and nothing else shows one. What
  // it shows is the sequence and no file, and its sound cannot stand still on one frame.
  if (clip.seqId !== null) {
    if (clip.type !== 'video' && clip.type !== 'audio') clip.seqId = null;
    else {
      clip.assetId = null;
      if (clip.type === 'audio') clip.freeze = false;
    }
  }
  // Only media that runs has a speed to vary: a still and a title have no ramp.
  if (clip.ramp && (!hasSourceTime(clip.type) || clip.freeze)) clip.ramp = null;
  // The clock of a ramp, and of sound that keeps its pitch, is worked out from the in point, and
  // past this it is no longer a finite number. A clip with neither is read as it always was.
  if (clip.ramp || clip.keepPitch === true) clip.sourceIn = clamp(clip.sourceIn, -RAMP_MEDIA, RAMP_MEDIA);
  return clip;
}

const hertz = within(20, 20000);
const eqGain = within(-24, 24);

/** The most points the volume line of a track has. Nobody draws one a second for three hours. */
const MAX_TRACK_KEYS = 10_000;
/** The latest second a point of a track can be at: eleven days into the timeline. */
const trackTime = within(0, 1e6);

function readTrackKey(k: unknown): TrackKey | undefined {
  if (!isObj(k) || !isNum(k.t) || !isNum(k.v)) return undefined;
  const t = trackTime(k.t) as number;
  const v = decibels(k.v) as number;
  const e = conformEasing(k.e);
  return t === k.t && v === k.v && e === k.e && Object.keys(k).length === 3
    ? (k as unknown as TrackKey)
    : { t, v, e };
}

/**
 * The volume line of a track: its points in order of time, no two of them at one time. Of two that
 * are, the one that comes later in the list stays. No points is no line.
 */
function readTrackKeys(v: unknown): TrackKey[] | null | undefined {
  if (!Array.isArray(v)) return undefined;
  const read = conformList(v, readTrackKey);
  const list = inOrder(read.length > MAX_TRACK_KEYS ? read.slice(0, MAX_TRACK_KEYS) : read, (k) => k.t);
  const apart = list.every((k, i) => i === 0 || list[i - 1].t < k.t);
  const keys = apart ? list : list.filter((k, i) => i === list.length - 1 || k.t < list[i + 1].t);
  return keys.length ? keys : null;
}

/** The fields a track's map holds. Which sequence the track is in is not one of them. */
type TrackFields = Omit<Track, 'id' | 'kind' | 'seq'>;

const TRACK_READERS: Readers<TrackFields> = {
  name: nameText,
  volume: decibels,
  pan: balance,
  eq: nullable(
    shaped(DEFAULT_EQ, {
      low: eqGain,
      mid: eqGain,
      high: eqGain,
      lowFreq: hertz,
      midFreq: hertz,
      highFreq: hertz,
    }),
  ),
  // The ranges of a Web Audio compressor; its makeup gain is an ordinary gain.
  compressor: nullable(
    shaped(DEFAULT_COMPRESSOR, {
      threshold: within(-100, 0),
      ratio: within(1, 20),
      attack: fraction,
      release: fraction,
      knee: within(0, 40),
      makeup: eqGain,
    }),
  ),
  duck: nullable(
    shaped(DEFAULT_DUCK, { amount: within(-48, 0), down: within(0.02, 10), up: within(0.02, 10) }),
  ),
  volumeKeys: nullable(readTrackKeys),
};

/** The readers of the fields of a clip and of a track. A field that both have has the same one in both. */
const FIELD_READERS: Readonly<Record<string, Reader | undefined>> = { ...CLIP_READERS, ...TRACK_READERS };

/**
 * A track of the map of the main timeline's tracks: one of the main timeline, whatever its map may
 * say. `seq` is given for a track that was kept somewhere that says which sequence it is in.
 */
function readTrack(id: ID, json: unknown, seq: ID = MAIN): Track | null {
  if (!isSafeId(id) || !isObj(json)) return null;
  if (json.kind !== 'video' && json.kind !== 'audio') return null;
  const base: TrackFields = {
    name: '',
    order: 0,
    muted: false,
    solo: false,
    locked: false,
    hidden: false,
    height: DEFAULT_TRACK_HEIGHT[json.kind],
    volume: 0,
    pan: 0,
    eq: null,
    compressor: null,
    ...TRACK_DEFAULTS,
  };
  return { ...conform(base, json, TRACK_READERS), id, kind: json.kind, seq };
}

/**
 * A track of the map of tracks inside compound clips. It says itself which sequence it is in, and
 * that is never the main timeline. Whether there is such a sequence is not asked here: the track
 * is shown once there is.
 */
function readInnerTrack(id: ID, json: unknown): Track | null {
  if (!isObj(json) || typeof json.seq !== 'string' || json.seq === MAIN) return null;
  return readTrack(id, json, json.seq);
}

/** Longest name of a compound clip the readers pass on, in UTF-16 code units. */
const MAX_SEQUENCE_NAME_LENGTH = 200;
/** What a compound clip is called when its entry has no name. */
const SEQUENCE_NAME = 'Compound clip';

/**
 * The entry of a compound clip among the sequences. The main timeline has none: nobody adds it,
 * renames it or removes it. Nor has a sequence whose id no clip can name: it could be shown nowhere.
 */
function readSequence(id: ID, json: unknown): SequenceInfo | null {
  if (!isSafeId(id) || sequenceId(id) !== id || !isObj(json)) return null;
  // Cut after the spaces at its ends are taken off, and once more where the cut left one.
  const name = typeof json.name === 'string' ? cut(json.name.trim(), MAX_SEQUENCE_NAME_LENGTH).trimEnd() : '';
  return { id, name: name || SEQUENCE_NAME, createdAt: isNum(json.createdAt) ? json.createdAt : 0 };
}

const NO_COLOR_INFO: AssetColorInfo = { primaries: null, transfer: null, matrix: null, fullRange: null };

const ASSET_READERS: Readers<typeof ASSET_DEFAULTS> = {
  videoCodec: strOrNull,
  audioCodec: strOrNull,
  color: nullable(
    shaped(NO_COLOR_INFO, {
      primaries: strOrNull,
      transfer: strOrNull,
      matrix: strOrNull,
      fullRange: boolOrNull,
    }),
  ),
  inputColorSpace: oneOf(INPUT_COLOR_SPACES),
  folderId: strOrNull,
  createdBy: nameText,
  // A poster is an inline image of the size the editor makes them. Anything else (a remote URL a
  // peer slipped in) would make every collaborator's browser call out to it, and megabytes of
  // image would be decoded by each of them for a tile in the media pool.
  thumb: (v) =>
    typeof v === 'string' && v.length <= MAX_THUMB_LENGTH && /^data:image\/(png|jpeg|webp|avif);/.test(v)
      ? v
      : null,
};

function readAsset(id: ID, json: unknown): Asset | null {
  if (!isSafeId(id) || !isObj(json)) return null;
  if (typeof json.kind !== 'string' || !Object.hasOwn(ASSET_KINDS, json.kind)) return null;
  const beats = readBeats(json.beats);
  return {
    ...conform(ASSET_DEFAULTS, json, ASSET_READERS),
    ...(isNum(json.videoEnds) && json.videoEnds >= 0 ? { videoEnds: json.videoEnds } : {}),
    ...(isNum(json.audioEnds) && json.audioEnds >= 0 ? { audioEnds: json.audioEnds } : {}),
    id,
    kind: json.kind as AssetKind,
    name: typeof json.name === 'string' ? cut(json.name, MAX_NAME_LENGTH) : 'Untitled',
    ...(isNum(json.recordedAt) && json.recordedAt > 0 ? { recordedAt: json.recordedAt } : {}),
    ...(json.partUnread === true ? { partUnread: true } : {}),
    ...(beats ? { beats } : {}),
  };
}

function readMarker(id: ID, json: unknown): Marker | null {
  if (!isSafeId(id) || !isObj(json) || !isNum(json.frame)) return null;
  return {
    id,
    frame: clamp(Math.round(json.frame), 0, MAX_FRAMES),
    name: typeof json.name === 'string' ? cut(json.name, MAX_NAME_LENGTH) : '',
    color: hexColor(json.color) ?? MARKER_COLORS[0],
    note: typeof json.note === 'string' ? json.note : '',
  };
}

function readFolder(id: ID, json: unknown): Folder | null {
  if (!isSafeId(id) || !isObj(json)) return null;
  return {
    id,
    name: typeof json.name === 'string' ? cut(json.name, MAX_NAME_LENGTH) : '',
    parentId: typeof json.parentId === 'string' ? json.parentId : null,
  };
}

const SETTINGS_READERS: Readers<ProjectSettings> = {
  name: nameText,
  background: color,
  colorMode: oneOf(COLOR_MODES),
  toneMap: oneOf(TONE_MAP_OPS),
  masterVolume: decibels,
  ceiling: within(-12, 0),
  loudnessTarget: nameText,
};

function readSettings(json: unknown): ProjectSettings {
  const s = { ...conform(DEFAULT_SETTINGS, json, SETTINGS_READERS) };
  // Every time conversion divides by the frame rate, and timecode counts in whole frames per second.
  const fps = s.fpsNum / s.fpsDen;
  if (!(s.fpsNum >= 1 && s.fpsDen >= 1 && fps >= 1 && fps <= 1000)) {
    s.fpsNum = DEFAULT_SETTINGS.fpsNum;
    s.fpsDen = DEFAULT_SETTINGS.fpsDen;
  }
  s.width = clamp(Math.round(s.width), 16, 16384);
  s.height = clamp(Math.round(s.height), 16, 16384);
  s.sampleRate = clamp(Math.round(s.sampleRate), 8000, 192000);
  s.peakNits = clamp(s.peakNits, 1, 10000);
  s.refWhiteNits = clamp(s.refWhiteNits, 1, 10000);
  return s;
}

/** Read a map of entities, leaving out the ones that are malformed beyond repair. */
function readRecord<T>(json: unknown, reader: (id: ID, json: unknown) => T | null): Record<ID, T> {
  const out: Record<ID, T> = {};
  if (!isObj(json)) return out;
  for (const [id, value] of Object.entries(json)) {
    const entity = reader(id, value);
    if (entity) out[id] = entity;
  }
  return out;
}

/** A copy of `record` with `changes` applied; a null change removes the entry. */
function patched<T>(record: Readonly<Record<ID, T>>, changes: Map<ID, T | null>): Record<ID, T> {
  const next = { ...record };
  for (const [id, entity] of changes) {
    if (entity) next[id] = entity;
    else delete next[id];
  }
  return next;
}

/** `record[id]`, when the record has such an entry of its own: an id can be any string, `constructor` too. */
const own = <T>(record: Readonly<Record<ID, T>>, id: ID): T | undefined =>
  Object.hasOwn(record, id) ? record[id] : undefined;

/** The markers of a sequence that is not the main timeline: none, and the same none for all of them. */
const NO_MARKERS: Readonly<Record<ID, Marker>> = Object.freeze({});

/** The project seen from each of its sequences in turn. */
const everyView = (p: Project): Project[] => Object.keys(everySequence(p)).map((seq) => viewOf(p, seq));

/** The clips that have a lane to sit on. `clips` itself is returned when none are missing one. */
function clipsWithTrack(clips: Record<ID, Clip>, tracks: Readonly<Record<ID, Track>>): Record<ID, Clip> {
  let out: Record<ID, Clip> | null = null;
  for (const c of Object.values(clips)) {
    if (Object.hasOwn(tracks, c.trackId)) continue;
    out ??= { ...clips };
    delete out[c.id];
  }
  return out ?? clips;
}

/** Where an undo step keeps the frame rate it was recorded at, as the two numbers the settings have. */
const STEP_RATE = 'tandem.fps';

/** The frame rate of a project by itself. */
const rateOf = ({ fpsNum, fpsDen }: Fps): Fps => ({ fpsNum, fpsDen });
/** The frame rate an undo step was recorded at. */
const stepRate = (step: UndoStep): Fps => step.meta.get(STEP_RATE) as Fps;
/**
 * Where an undo step keeps the last value it wrote under each key of each map. The document does
 * not keep a value once someone else has replaced it.
 */
const STEP_VALUES = 'tandem.values';
/** Where an undo step keeps how far through this client's writes its values have been noted. */
const STEP_NOTED = 'tandem.noted';
/**
 * Where an undo step keeps the place it left each clip in that it moved, trimmed or slipped: where
 * the clip starts, how long it is and where it begins in what it shows, though the step may have
 * written only one of the three (see `atStepRate` and `retime`).
 */
const STEP_PLACES = 'tandem.places';
/**
 * Where an undo step keeps which clips shared frames in the project as it was before the step, the
 * project the step gives back when it is taken (see `makeRoom`).
 */
const STEP_SHARED = 'tandem.shared';
/**
 * Where an undo step keeps how each clip runs that it has given another ramp, speed or direction, as
 * the step has left it (see `overtaken`).
 */
const STEP_RUNS = 'tandem.runs';
/** Where an undo step keeps how much of everybody's writes there was when it was made (see `keepHidden`). */
const STEP_KNEW = 'tandem.knew';
/**
 * Where an undo step keeps how each clip stood before it that it has given other keyframes for a mask or a
 * hidden area: those it gives back belong to the clip as it was then (see `keepHidden`).
 */
const STEP_DRAWN = 'tandem.drawn';
/** Where an undo step keeps which `OpenStep` it is, for as long as there is more to come for it. */
const STEP_OPEN = 'tandem.open';
/** Where an undo step keeps when it was made: one that was made, or opened, later has a greater number. */
const STEP_TURN = 'tandem.turn';

/** When an undo step was made, as a number that grows from one to the next. */
const stepTurn = (step: UndoStep): number => step.meta.get(STEP_TURN) as number;

type UndoStep = Y.UndoManager['undoStack'][number];
/** A map that holds single values: the settings, the markers, the folders, or one asset, track or clip. */
type ValueMap = Y.Map<unknown>;
type StepValues = Map<ValueMap, Map<string, unknown>>;
/** Where a clip is: when it starts, for how many frames, and from where in what it shows. */
const PLACE = ['start', 'duration', 'sourceIn'] as const;
type Place = Pick<Clip, (typeof PLACE)[number]>;
type StepPlaces = Map<ID, Place>;

/** The fields that say how fast a clip runs through its media, and which way. */
const CLOCK = ['ramp', 'speed', 'reverse'] as const;
/**
 * How a clip runs: its clock, where in its media it begins and for how many frames. The five are one
 * value. A length says how much of the media is played only together with the speed it was worked
 * out for.
 */
const RUN = [...CLOCK, 'sourceIn', 'duration'] as const;
type Run = Pick<Clip, (typeof RUN)[number]>;
type StepRuns = Map<ID, Run>;
/** What is written with every new speed and every new ramp (see `newClock`). */
const NEW_CLOCK: ReadonlySet<string> = new Set(['ramp', 'speed', 'duration']);

const isOf = (fields: readonly string[], key: string): boolean => fields.includes(key);
const runOf = ({ ramp, speed, reverse, sourceIn, duration }: Clip): Run => ({
  ramp,
  speed,
  reverse,
  sourceIn,
  duration,
});
/** The clips the step has given another clock, each with how it left it to run. */
const stepRuns = (step: UndoStep): StepRuns | undefined => step.meta.get(STEP_RUNS) as StepRuns | undefined;

/** A change of frame rate that is being written: to how many times the rate there was. */
interface Retiming {
  k: number;
  /** The nested values that have been taken across already, each by its clip and its field. */
  across: Set<string>;
}

/** One name for two clips, whichever comes first. */
const pairOf = (a: Clip, b: Clip): string => (a.id < b.id ? `${a.id} ${b.id}` : `${b.id} ${a.id}`);

/** Every two clips of `p` that share frames on a track, in whichever of its sequences, by `pairOf`. */
const sharedFrames = (p: Project): ReadonlySet<string> => {
  const pairs = new Set<string>();
  for (const view of everyView(p)) for (const [a, b] of overlappingPairs(view)) pairs.add(pairOf(a, b));
  return pairs;
};

/** What a change to the document comes to for the snapshot, as it was read (null: gone, or malformed). */
interface Regrouping {
  /** Entries of compound clips among the sequences. */
  infos?: ReadonlyMap<ID, SequenceInfo | null>;
  /** Tracks of the main timeline. */
  main?: ReadonlyMap<ID, Track | null>;
  /** Tracks inside compound clips. */
  inner?: ReadonlyMap<ID, Track | null>;
  clips?: ReadonlyMap<ID, Clip | null>;
  /** The markers of the main timeline, all of them. */
  markers?: Readonly<Record<ID, Marker>>;
}

/**
 * Calls `f` with every value under a key of a map that `set` names, one value at a time. Values
 * that one client wrote under a key one after the other are kept as a single item once they are
 * all deleted; such an item is taken apart here, for as long as the transaction lasts. One that
 * has been restored stays whole: its copy is in as many parts, and the two are linked part by part.
 */
function eachValue(tr: Y.Transaction, set: UndoStep['insertions'], f: (item: Y.Item) => void): void {
  Y.iterateDeletedStructs(tr, set, (item) => {
    if (!(item instanceof Y.Item) || item.parentSub === null) return;
    // What is split off comes next in the iteration.
    if (item.deleted && item.redone === null && item.length > 1)
      Y.getItemCleanStart(tr, Y.createID(item.id.client, item.id.clock + 1));
    f(item);
  });
}

/**
 * Point `was` at `now`, the value that stands in for it, the way the undo manager links a value to
 * the copy it restores it as. Like such a copy, `now` is then kept for as long as the document is
 * open: once deleted it would otherwise be collected, and the link would lead nowhere.
 */
function standsFor(now: Y.Item, was: Y.Item): void {
  was.redone = now.id;
  for (let item: Y.Item | null = now; item !== null && !item.keep; item = (item.parent as ValueMap)._item) {
    item.keep = true;
  }
}

/**
 * Whether an own key of `map`, the map of a clip or a track as the document has it now, was a
 * setting of something that is not there any more: whether a step that wrote what the key hangs on,
 * the whole value or the effect, finds something else in its place now. `written` has the values of
 * the step by their keys, and `stands` those of them that still stand.
 */
function replacedSince(
  map: ValueMap,
  key: string,
  written: ReadonlyMap<string, unknown> | undefined,
  stands: ReadonlySet<Y.Item>,
): boolean {
  for (let over = key; isOwnKey(over);) {
    over = holderOf(over);
    const head = map._map.get(over);
    if (written?.has(over) && head && !stands.has(head)) return true;
  }
  return false;
}

/**
 * The last value written under `key` of `map`, also when it or the whole map has been deleted, for as
 * long as the document has it.
 */
const lastUnder = (map: ValueMap, key: string): unknown => map._map.get(key)?.content.getContent().at(-1);

/** The fields that say where a clip is. A change of frame rate writes them whether they change or not. */
const PLACEMENT: ReadonlySet<string> = new Set(['start', 'duration']);

/**
 * The frames that the clips of a sequence may have covered at another frame rate, when they cover
 * `now` at one `k` times that: at the most, every frame that comes to one of these, and every frame
 * that these come to.
 */
const beforeRate = ({ start, end }: Covered, k: number): Covered => ({
  start: Math.min(Math.ceil((start - 0.5) / k), Math.round(start / k)),
  end: Math.max(Math.floor((end + 0.5) / k), Math.round(end / k)),
});

/** A compound clip that may have to be held to its contents (see `heldToContents`). */
interface Kept {
  /** Whether it kept to them at the rate it comes from, given the frames they cover now. */
  did: (shown: Covered) => boolean;
  /** What of it is to stay as it is, for it may be what somebody has set. */
  stay?: ReadonlySet<string>;
}

/**
 * What to change of the compound clips in `kept` for them to keep to their contents.
 *
 * In `p` each clip has been re-timed by itself, and what a compound clip shows has been too, or is
 * back at the numbers it had before a change of rate. It is held to them the way a change of rate
 * holds it (`changeFrameRate`): see `heldTo`. Only a clip that plays its sequence as it is: any
 * other is left as it comes out.
 *
 * The innermost go first: where a compound clip ends can be where the contents of the next one end.
 */
function heldToContents(p: Project, kept: ReadonlyMap<ID, Kept>): Map<ID, Partial<Clip>> {
  const out = new Map<ID, Partial<Clip>>();
  const inside = new Map<ID, ID[]>();
  for (const id of kept.keys()) {
    const seq = findClip(p, id)?.seq;
    if (seq !== undefined) inside.set(seq, [...(inside.get(seq) ?? []), id]);
  }
  const order = Array.from(inside.keys(), (seq) => ({ seq, depth: below(p, seq) }));
  for (const { seq } of order.sort((a, b) => a.depth - b.depth)) {
    const edits: Edit[] = [];
    for (const id of inside.get(seq) ?? []) {
      const c = findClip(p, id)?.clip;
      const shown = c?.seqId ? sequenceSpan(p, c.seqId) : null;
      const { did, stay } = kept.get(id) as Kept;
      if (!c || !shown || !did(shown)) continue;
      const at = beginsAt(c, p.settings);
      const { begins, duration } = heldTo(c, p.settings, shown, stay);
      if (begins === at && duration === c.duration) continue;
      const patch: Partial<Clip> = { duration };
      if (begins !== at) patch.sourceIn = framesToSeconds(begins, p.settings);
      out.set(id, patch);
      edits.push({ op: 'updateClip', id, patch });
    }
    p = applyEdits(p, edits);
  }
  return out;
}

/** Whether two places in a sequence, in frames, are the same one: worked out in two ways they differ by a hair. */
const samePlace = (a: number, b: number): boolean => Math.abs(a - b) < 1e-5;

/**
 * Whether where the compound clip `c` of `p` begins in its sequence, or how long it is, is still what
 * a step left there, when it left the clip at `left` at the frame rate `from` and the rate has been
 * changed since: whether nobody but the change of rate has written it.
 *
 * It is when it is what the old number comes to, a length a frame either side of that. And a change
 * of rate holds a compound clip to its contents (`changeFrameRate`): where the clip would run past
 * them it begins earlier in its sequence, and where there is no room for that it is shorter. Which
 * numbers that gives is worked out here, for a clip can come to end where such a one does in
 * another way: one that is trimmed at its head. That one starts elsewhere than the change of rate
 * put it and ends where it did, while one that was moved does neither.
 */
function onlyRetimed(p: Project, c: Clip, key: 'duration' | 'sourceIn', left: Place, from: Fps): boolean {
  const k = fpsOf(p.settings) / fpsOf(from);
  const at = beginsAt(c, p.settings);
  /** The clip where the change of rate takes it by itself. */
  const there = { ...c, sourceIn: sourceInAtFps({ ...c, sourceIn: left.sourceIn }, from, p.settings) };
  const length = left.duration * k;
  if (key === 'sourceIn' ? samePlace(at, beginsAt(there, p.settings)) : Math.abs(c.duration - length) <= 1)
    return true;
  const shown = c.seqId === null || c.ramp || c.freeze ? null : sequenceSpan(p, c.seqId);
  if (!shown) return false;
  const end = Math.round((left.start + left.duration) * k);
  if (c.start !== Math.round(left.start * k) && clipEnd(c) === end) return false;
  for (let n = Math.max(1, Math.ceil(length - 1)); n <= length + 1; n++) {
    const held = heldTo({ ...there, duration: n }, p.settings, shown);
    if (samePlace(at, held.begins) && c.duration === held.duration) return true;
  }
  return false;
}

/** Whether where `c` begins, or how long it is, comes to what `left` has when it is taken from the rate `at` to `to`. */
function comesTo(c: Clip, at: Fps, key: 'duration' | 'sourceIn', left: Place, to: Fps): boolean {
  if (key === 'duration') return Math.abs((c.duration * fpsOf(to)) / fpsOf(at) - left.duration) <= 1;
  const there = { ...c, sourceIn: sourceInAtFps(c, at, to) };
  return samePlace(beginsAt(there, to), beginsAt({ ...c, sourceIn: left.sourceIn }, to));
}

/** What says which picture of its file a clip shows at a frame of its own. */
const SHOWS_BY = ['assetId', 'sourceIn', 'duration', 'speed', 'reverse', 'ramp', 'freeze'] as const;

/** Whether a field of a clip may hold the way of a mask or of a hidden area. */
const holdsWay = (key: string): boolean => /^(keyframes$|kf\.(mask|fx):)/.test(key);

/** What an undo or redo wrote: the fields of each clip (`true` for a clip put there whole) and the markers. */
interface StepWrites {
  clips: Map<ID, Set<string> | true>;
  markers: Set<ID>;
}

const noWrites = (): StepWrites => ({ clips: new Map(), markers: new Set() });

/**
 * The fields of `c` that `stale` picks, taken to a frame rate `k` times the one they are at. The
 * rest of the clip is at that rate already. A length is worked out from both ends of a clip, which
 * only holds while the start is at the same rate as the length; a length that is stale on its own
 * is taken across by itself.
 *
 * `at` is `clipAtRate(c, k)`, or what `clipAtFps` gives for the same change of rate: that also says
 * where a compound clip begins in its sequence, when the frame its seconds read as is no longer
 * the one the clips inside were rounded to.
 *
 * Keyframes and titles are not in it. Each of their settings may be at a rate of its own, and is
 * taken across under the key it stands under (`nestedAtRate`).
 */
function retimed(c: Clip, k: number, at: Partial<Clip>, stale: (key: string) => boolean): Partial<Clip> {
  const patch: Partial<Clip> = Object.fromEntries(
    Object.entries(at).filter(([key]) => !isNested(key) && stale(key)),
  );
  if ('duration' in patch && !('start' in patch)) patch.duration = Math.max(1, Math.round(c.duration * k));
  return patch;
}

/**
 * An undo has put back where `c` starts or how long it is, as the step found it at its own frame
 * rate, and not the other of the two: that one stands at the present rate, `k` times the step's.
 * Taken across each on its own, the two would be rounded apart, and the clip would come back a
 * frame short of its neighbour or a frame into it.
 *
 * `left` is the place the step left the clip in, at the step's rate. While the half that was not
 * put back is still what `left` comes to at the present rate, nobody has set it since, and at the
 * step's rate it is what `left` says. The clip is returned with its whole place at that rate, so
 * that both ends are taken across together, the way a change of rate takes them. Null when the
 * other half is not known at the step's rate.
 */
function atStepRate(c: Clip, restored: ReadonlySet<string>, left: Place | undefined, k: number): Clip | null {
  if (!left || restored.has('start') === restored.has('duration')) return null;
  const other = restored.has('start') ? 'duration' : 'start';
  return clipAtRate({ ...c, ...left }, k)[other] === c[other] ? { ...c, [other]: left[other] } : null;
}

/** The fields of a clip that have something in them that is counted in frames. */
const IN_FRAMES: ReadonlySet<string> = new Set(
  Object.keys(clipAtRate({ ...CLIP_DEFAULTS, id: '', trackId: '', type: 'text' }, 1)),
);

/**
 * What `value`, under the key `key` of the map of a clip, reads as, and what it reads as at a frame
 * rate `k` times the one it is at. Null for a key under which nothing is counted in frames.
 */
function heldAtRate(key: string, value: unknown, k: number): { now: unknown; then: unknown } | null {
  const field = fieldOf(key);
  if (!IN_FRAMES.has(field)) return null;
  // One setting is read as part of a value that has nothing else in it.
  const clip = readClip('', composed({ trackId: '', type: 'video', [field]: {}, [key]: value }));
  if (!clip) return null;
  const under = (c: Partial<Clip>): unknown => {
    const whole = c[field as keyof Clip];
    return key === field ? whole : settingsOf(field, whole).get(key);
  };
  return { now: under(clip), then: under(clipAtRate(clip, k)) };
}

/**
 * Whether the way of a hidden area `is` the one it `was`, at a frame rate `k` times that one. A change of
 * rate sets such a way anew (`areasKept`), so its keyframes are others: what counts is that at every frame
 * the area is where it was within a frame of that moment, give or take `most`.
 */
function sameWay(was: readonly Keyframe[], is: readonly Keyframe[], k: number, most: number): boolean {
  if (was.length < 2 || is.length < 2) return false;
  const room = 1 + 1 / k;
  const first = Math.floor(Math.min(is[0].t, was[0].t * k));
  const last = Math.ceil(Math.max(is[is.length - 1].t, was[was.length - 1].t * k));
  for (let t = first; t <= last; t++) {
    const v = evalKeyframes(is, t);
    let [low, high] = [Infinity, -Infinity];
    for (let u = t / k - room; u <= t / k + room + 1e-9; u += room / 4) {
      const there = evalKeyframes(was, u);
      low = Math.min(low, there);
      high = Math.max(high, there);
    }
    if (v < low - most || v > high + most) return false;
  }
  return true;
}

/**
 * A step to undo that is written bit by bit while its maker goes on working: an import, whose files
 * come in one after the other as they are read. Whatever is committed `into` it is one step, however
 * many others have been made in between, and none of those becomes part of it. From `openStep`.
 */
export interface OpenStep {
  /** Whether anything has been recorded in it yet. */
  begun: boolean;
  /** When it was opened, or was last made the last step: this is its place among the others. */
  turn: number;
}

export interface CommitOptions {
  /** Merge into the previous undo step (use for continuous gestures such as slider drags). */
  merge?: boolean;
  /**
   * Make the edits part of this step. Its place among the steps is the one it was opened at, also
   * when others have been made before the first edit comes: right for what has nothing to do with
   * any other edit, as a file has that joins the media pool. Nothing is written once the step has
   * been taken back (see `takenBack`).
   */
  into?: OpenStep;
  /**
   * With `into`, for edits that go by what the project is by now, as clips do that are laid down
   * between others: the step is the last one from here on, and the first to be taken back. Where
   * a step made since goes by something in this one, the edits are a step of their own instead: a
   * file is not taken back before the clip that somebody has made of it meanwhile.
   */
  last?: boolean;
  /** Set false for bookkeeping writes that should never appear in undo history. */
  undoable?: boolean;
}

/** What one call of `undo` or `redo` came to. */
export interface StepOutcome {
  /** Whether a step was taken back (or made again). */
  changed: boolean;
  /**
   * How many steps were passed over on the way because nothing of them was left to take back:
   * someone else has since changed or removed everything they had touched, or how a clip runs that
   * they had given another speed. They are gone from the history, and the step after them was taken
   * instead. After one of the second kind that is not so for a step that would have taken one of the
   * same clips away, or a part cut off it: it waits for a press of its own.
   */
  dropped: number;
}

export class ProjectStore {
  readonly doc: Y.Doc;
  readonly undoManager: Y.UndoManager;
  /** Transaction origin for undoable local edits. */
  readonly origin = { tandem: 'local' };
  /** Transaction origin for local writes that bypass undo. */
  readonly systemOrigin = { tandem: 'system' };

  /** The project seen from the sequence that is being looked at (see `look`). */
  private project: Project;
  /** The sequence that is being looked at. */
  private shown: ID = MAIN;
  /**
   * Every well-formed clip in the document. The snapshot only carries the ones whose track is
   * shown in one of the sequences: a clip can outlive its track (someone undoes "add track" after a
   * collaborator dropped a clip on it, or deletes the track while a clip is on its way there, or
   * takes back the compound clip the track is in), and it comes back with the track.
   */
  private readonly allClips = new Map<ID, Clip>();
  /**
   * Every well-formed track that the document keeps for the inside of a compound clip. The snapshot
   * only carries the ones whose sequence has its entry, and whose id no track of the main timeline
   * has: the entry of a sequence, its tracks and the clips on them can arrive in any order.
   */
  private readonly innerTracks = new Map<ID, Track>();
  /** The sequence each track of the snapshot is in, by the id of the track. */
  private readonly trackSeq = new Map<ID, ID>();
  /** The sequence each clip of the snapshot is in, by the id of the clip. A clip that has none is hidden. */
  private readonly clipSeq = new Map<ID, ID>();
  /** Whether the document says it was written by code newer than this (see `newer`). */
  private isNewer: boolean;
  /**
   * The value with which this store last saw to it that the document names its layout, and the layout
   * it names (see `sayLayout`).
   */
  private said: { id: Y.ID; layout: number } | null = null;
  /** The clients that have put a lower number in the place of the one this store had said. */
  private readonly unheard = new Set<number>();
  private listeners = new Set<Listener>();
  private metaListeners = new Set<Listener>();
  /**
   * The clips that the last undo or redo put on another track than they had been on, because
   * somebody else has put something on their frames since (see `makeRoom`), and the track each of
   * them would have been on.
   */
  gaveWay: readonly { id: ID; from: ID }[] = [];
  /** Bumps whenever the undo / redo stacks change. */
  undoVersion = 0;
  private dirty = false;
  /** Set when what can be undone has changed without the stacks changing; told with the next flush. */
  private metaDirty = false;
  /**
   * The frame rate as of the last transaction that ended. While one is being wound up this is
   * still the rate it began at, and that is the rate its undo step is stamped with.
   */
  private rate: Fps;
  /** What the undo or redo in progress has written, noted as it happens for `settle`. */
  private written = noWrites();
  /** The clips an edit of this session has just given other keyframes for a mask or a hidden area. */
  private drawn = new Set<ID>();
  /** The step the undo or redo in progress has been filed as, once it has changed something. */
  private filed: UndoStep | null = null;
  /** The project as the last edit, undo or redo of this session found it. */
  private before: Project;
  /** The open step that the commit in progress begins. */
  private opening: OpenStep | null = null;
  /**
   * The step that the commit in progress adds to or begins, while others have been made since, and
   * its place among them (see `bringUp`).
   */
  private joining: { step?: UndoStep; at: number; put?: () => void } | null = null;
  /** How many times a step has been made or opened. */
  private turns = 0;
  /** Whether the step the undo manager took last changed anything. */
  private stepStood = false;
  /** Set while `step` has the undo stacks rearranged: nobody is told of them in that state. */
  private stepping = false;
  /** Values that `prepare` has pointed at what stands in for them, for one step only. */
  private readonly lent: Y.Item[] = [];
  /**
   * The values from before the step being taken back that `prepare` has counted among the step's
   * own, so that they are not put back: what the step had replaced in an entry that has been
   * deleted since.
   */
  private retired: UndoStep['insertions'] = Y.createDeleteSet();
  /** Every value that an undo or a redo of this session has taken away, also of steps long forgotten. */
  private withdrawn: UndoStep['insertions'] = Y.createDeleteSet();
  private readonly ySettings: Y.Map<unknown>;
  private readonly yAssets: Y.Map<Y.Map<unknown>>;
  private readonly yTracks: Y.Map<Y.Map<unknown>>;
  private readonly yClips: Y.Map<Y.Map<unknown>>;
  private readonly yFolders: Y.Map<unknown>;
  private readonly yMarkers: Y.Map<unknown>;
  private readonly ySequences: Y.Map<Y.Map<unknown>>;
  private readonly ySeqTracks: Y.Map<Y.Map<unknown>>;
  private readonly yMeta: Y.Map<unknown>;
  /** What each map with values that can take a layout of their own is called (see `schema.ts`). */
  private readonly layoutMaps: ReadonlyMap<unknown, LayoutMap>;

  constructor(doc: Y.Doc = new Y.Doc()) {
    this.doc = doc;
    this.yMeta = doc.getMap('meta');
    this.ySettings = doc.getMap('settings');
    this.yAssets = doc.getMap('assets');
    this.yTracks = doc.getMap('tracks');
    this.yClips = doc.getMap('clips');
    this.yFolders = doc.getMap('folders');
    this.yMarkers = doc.getMap('markers');
    this.ySequences = doc.getMap('sequences');
    this.ySeqTracks = doc.getMap('seqTracks');
    this.layoutMaps = new Map<unknown, LayoutMap>([
      [this.ySettings, 'settings'],
      [this.yAssets, 'assets'],
      [this.yTracks, 'tracks'],
      [this.yClips, 'clips'],
      [this.ySequences, 'sequences'],
      [this.ySeqTracks, 'seqTracks'],
    ]);

    this.project = this.readAll();
    this.rate = rateOf(this.project.settings);
    this.isNewer = this.readNewer();

    this.ySettings.observe(() => {
      this.show({ settings: readSettings(this.ySettings.toJSON()) });
      this.dirty = true;
    });
    this.observeEntities(this.yAssets, readAsset, (changes) => {
      this.show({ assets: patched(this.project.assets, changes) });
    });
    const mainTrack = (id: ID): Track | undefined => own(this.project.sequences[MAIN].tracks, id);
    this.observeEntities(this.yTracks, readTrack, (main) => this.regroup({ main }), mainTrack);
    const innerTrack = (id: ID): Track | undefined => this.innerTracks.get(id);
    this.observeEntities(this.ySeqTracks, readInnerTrack, (inner) => this.regroup({ inner }), innerTrack);
    this.observeEntities(this.ySequences, readSequence, (infos) => this.regroup({ infos }));
    const clip = (id: ID): Clip | undefined => this.allClips.get(id);
    this.observeEntities(this.yClips, readClip, (clips) => this.regroup({ clips }), clip);
    this.yFolders.observe((event) => {
      const changes = new Map<ID, Folder | null>();
      for (const id of event.keysChanged) changes.set(id, readFolder(id, this.yFolders.get(id)));
      this.show({ folders: patched(this.project.folders, changes) });
      this.dirty = true;
    });
    this.yMarkers.observe((event) => {
      const changes = new Map<ID, Marker | null>();
      for (const id of event.keysChanged) changes.set(id, readMarker(id, this.yMarkers.get(id)));
      this.regroup({ markers: patched(this.project.sequences[MAIN].markers, changes) });
      this.dirty = true;
    });
    this.yMeta.observe(() => {
      const newer = this.readNewer();
      if (newer === this.isNewer) return;
      this.isNewer = newer;
      // Whoever shows the project has to hear of it, and whoever offers undo and redo.
      this.dirty = true;
      this.metaDirty = true;
    });
    doc.on('afterTransaction', this.flush);
    // On either side of the undo manager's own listener.
    doc.on('afterTransaction', this.bringUp);
    this.undoManager = new Y.UndoManager(
      [
        this.ySettings,
        this.yAssets,
        this.yTracks,
        this.yClips,
        this.yFolders,
        this.yMarkers,
        this.ySequences,
        this.ySeqTracks,
      ],
      {
        trackedOrigins: new Set([this.origin]),
        captureTimeout: 1e12,
      },
    );
    doc.on('afterTransaction', this.putBack);
    this.undoManager.on('stack-item-added', ({ stackItem, origin }) => {
      if (origin === this.origin) stackItem.meta.set(STEP_TURN, this.opening?.turn ?? ++this.turns);
      if (this.opening && origin === this.origin) {
        stackItem.meta.set(STEP_OPEN, this.opening);
        this.opening.begun = true;
        this.opening = null;
      }
      stackItem.meta.set(STEP_RATE, this.rate);
      stackItem.meta.set(STEP_SHARED, sharedFrames(this.before));
      this.noteValues(stackItem);
      if (origin === this.undoManager) this.filed = stackItem;
      // One that is not in its place yet is told of once it is (see `putBack`).
      if (!this.joining) this.emitMeta();
    });
    this.undoManager.on('stack-item-updated', ({ stackItem }) => this.noteValues(stackItem));
    this.undoManager.on('stack-item-popped', ({ stackItem, type }) => {
      this.settle(stackItem, type);
      this.emitMeta();
    });
    this.undoManager.on('stack-cleared', this.emitMeta);
    // What an undo or redo writes is noted field by field: `settle` goes by that and no more.
    this.yClips.observeDeep((events, tr) => {
      if (tr.origin === this.origin)
        for (const ev of events)
          if (ev instanceof Y.YMapEvent && ev.target !== this.yClips && [...ev.keysChanged].some(holdsWay))
            this.drawn.add(String(ev.path[0]));
      if (tr.origin !== this.undoManager) return;
      const { clips } = this.written;
      for (const ev of events) {
        if (ev.target === this.yClips) {
          for (const id of ev.changes.keys.keys()) clips.set(id, true);
          continue;
        }
        const id = String(ev.path[0]);
        const fields = clips.get(id) ?? new Set<string>();
        if (fields === true) continue;
        for (const key of ev.changes.keys.keys()) fields.add(key);
        clips.set(id, fields);
      }
    });
    this.yMarkers.observe((event, tr) => {
      if (tr.origin === this.undoManager) for (const id of event.keysChanged) this.written.markers.add(id);
    });
    // Listeners run in the order they were added: the undo manager's has stamped the step by now.
    doc.on('afterTransaction', this.noteRate);
    this.before = this.project;
    doc.on('beforeTransaction', this.noteBefore);
  }

  // ───────────────────────────────────────────────────────────── reading ──

  /**
   * The project seen from the sequence that is being looked at: the main timeline, until `look`
   * says another. The same object until a change to the document or a `look` makes another.
   */
  get(): Project {
    return this.project;
  }

  /** The project seen from its main timeline, whichever sequence is being looked at. */
  root(): Project {
    return rootOf(this.project);
  }

  /**
   * Look at another sequence: `get` then shows the project from there, and subscribers are told.
   * A sequence the project does not have is the main timeline. When the sequence that is being
   * looked at goes (someone deletes the compound clip, or takes back having made it), the store
   * looks at the main timeline again, and subscribers are told of that with the change.
   */
  look(seq: ID): void {
    const to = Object.hasOwn(this.project.sequences, seq) ? seq : MAIN;
    if (to === this.shown) return;
    this.shown = to;
    this.show({});
    for (const fn of Array.from(this.listeners)) fn();
  }

  /** The sequence that is being looked at. */
  looking(): ID {
    return this.shown;
  }

  /**
   * Whether the document says that it is laid out in a way this code does not know: someone has
   * edited it with a newer version. What this code can read of it is still shown, and follows what
   * others do. But nothing is written while this is so: an edit, an undo, a redo, replacing the
   * project and moving overlapping clips apart all do nothing and say that nothing changed. Code
   * that does not understand a document cannot be trusted to leave what it does not understand in
   * one piece. Subscribers are told when it changes.
   */
  get newer(): boolean {
    return this.isNewer;
  }

  /**
   * The clips that are in the document but not in the snapshot, because their track is shown in no
   * sequence: it is missing, or it is a track inside a compound clip that is gone. Nothing renders
   * or edits them; they are listed so that they can be shown and given a track again. Each is the
   * clip as it would read on a track: move it with an `updateClip` of `trackId`, or drop it with
   * `removeClip`. Their frame numbers follow the project's frame rate.
   *
   * The list is made on each call, and subscribers are not told when only hidden clips change.
   */
  hiddenClips(): Clip[] {
    return Array.from(this.allClips.values()).filter((c) => !this.clipSeq.has(c.id));
  }

  subscribe = (fn: Listener): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  /** True when the document has never been initialised (no tracks and no settings). */
  isEmpty(): boolean {
    return this.yTracks.size === 0 && this.ySettings.size === 0 && this.yClips.size === 0;
  }

  /** Give a brand new document its settings and starter tracks. No-op on existing projects. */
  initIfEmpty(settings: Partial<ProjectSettings> = {}): void {
    if (!this.isEmpty() || this.isNewer) return;
    this.doc.transact(() => {
      // Never less than the document says: what is of a newer layout can be on its way here still.
      const schema = this.yMeta.get('schema');
      if (!(typeof schema === 'number' && schema > BASE_SCHEMA)) this.yMeta.set('schema', BASE_SCHEMA);
      this.writeSettings(settingsSet({ ...DEFAULT_SETTINGS, ...settings }));
      for (const t of starterTracks()) this.writeTrack(t);
    }, this.systemOrigin);
  }

  // ───────────────────────────────────────────────────────────── writing ──

  commit(edits: Edit[], opts: CommitOptions = {}): void {
    if (!edits.length || this.isNewer) return;
    if (opts.into) {
      this.commitInto(edits, opts.into, opts.last ?? false);
      return;
    }
    const undoable = opts.undoable !== false;
    // A step is recorded at one frame rate (see `retime`). A gesture that is still going when
    // the rate changes under it goes on in a step of its own, and so does one that gives a clip
    // another clock when somebody else has done that too (`overtaken`): taken back in one, it would
    // bring back what the clip was before either of them and what the other has made of it.
    const step = this.undoManager.undoStack.at(-1);
    const merge =
      opts.merge && step && sameRate(fpsOf(this.rate) / fpsOf(stepRate(step))) && !this.overtaken(step);
    if (undoable && !merge) this.undoManager.stopCapturing();
    this.write(edits, undoable ? this.origin : this.systemOrigin);
  }

  private write(edits: Edit[], origin: object): void {
    this.doc.transact(() => {
      const to = this.rateAfter(edits);
      const k = fpsOf(to) / fpsOf(this.project.settings);
      const retiming = sameRate(k) ? null : { k, across: new Set<string>() };
      for (const e of edits) this.apply(e, retiming);
      if (retiming) this.retimeTheRest(to, edits, retiming);
    }, origin);
  }

  /** A step to undo that further edits can be committed `into` later. It is nowhere until the first are. */
  openStep(): OpenStep {
    return { begun: false, turn: ++this.turns };
  }

  /**
   * Whether an open step has been taken back, or was passed over because nothing of it was left:
   * what was still to come for it is not wanted then. Made again it is what it was.
   */
  takenBack(open: OpenStep): boolean {
    return open.begun && !this.stepOf(open);
  }

  private stepOf(open: OpenStep): UndoStep | undefined {
    return this.undoManager.undoStack.find((step) => step.meta.get(STEP_OPEN) === open);
  }

  private commitInto(edits: Edit[], open: OpenStep, last: boolean): void {
    if (this.takenBack(open)) return;
    const um = this.undoManager;
    const step = this.stepOf(open);
    if (!last) {
      const at = step
        ? um.undoStack.indexOf(step)
        : um.undoStack.findLastIndex((other) => stepTurn(other) < open.turn) + 1;
      if (!step) this.opening = open;
      this.joining = { step, at };
      this.write(edits, this.origin);
      this.joining = null;
      this.opening = null;
      return;
    }
    if (step && this.canBeLast(step)) {
      um.undoStack.push(...um.undoStack.splice(um.undoStack.indexOf(step), 1));
      open.turn = ++this.turns;
      step.meta.set(STEP_TURN, open.turn);
      step.meta.set(STEP_RATE, this.rate);
      step.meta.set(STEP_SHARED, sharedFrames(this.project));
      um.lastChange = Date.now();
      this.write(edits, this.origin);
    } else {
      step?.meta.delete(STEP_OPEN);
      um.stopCapturing();
      open.turn = ++this.turns;
      this.opening = open;
      this.write(edits, this.origin);
      this.opening = null;
    }
    // A gesture that is going on goes on in a step of its own.
    um.stopCapturing();
  }

  /**
   * Whether a step can go on as the last one: not while a step made since goes by something in it.
   * And a step is recorded at one frame rate: where the rate has been changed since, one that has
   * something in frames in it already cannot.
   */
  private canBeLast(step: UndoStep): boolean {
    if (this.builtOn(step)) return false;
    if (sameRate(fpsOf(this.rate) / fpsOf(stepRate(step)))) return true;
    const written = Array.from((step.meta.get(STEP_VALUES) as StepValues | undefined)?.keys() ?? []);
    return !written.some((map) => map === this.yMarkers || map._item?.parent === this.yClips);
  }

  /**
   * Whether a step made after this one goes by something in it. It names it, as a clip names the file
   * it plays and the track it is on, or it has changed it or taken it away. Taken back before that
   * step, this one would leave a clip without its file, or a file that comes back when the other step
   * is taken back too.
   */
  private builtOn(step: UndoStep): boolean {
    const { undoStack } = this.undoManager;
    const valuesOf = (of: UndoStep) => (of.meta.get(STEP_VALUES) as StepValues | undefined) ?? [];
    // By their ids: what was deleted and has come back is another map than it was.
    const made = new Set<unknown>();
    for (const [map, values] of valuesOf(step)) {
      if (map._item) made.add(map._item.parentSub);
      else if (map !== this.ySettings) for (const id of values.keys()) made.add(id);
    }
    return undoStack.slice(undoStack.indexOf(step) + 1).some((later) => {
      for (const [map, values] of valuesOf(later)) {
        if (made.has(map._item?.parentSub)) return true;
        for (const [key, value] of values) if (made.has(value) || (!map._item && made.has(key))) return true;
      }
      return this.deletedBy(later).some((id) => made.has(id));
    });
  }

  /** The ids of what a step deleted, or replaced something of. */
  private deletedBy(step: UndoStep): unknown[] {
    const ids = new Set<unknown>();
    for (const [client, ranges] of step.deletions.clients) {
      const structs = this.doc.store.clients.get(client);
      if (!structs) continue;
      for (const { clock, len } of ranges) {
        for (let i = Y.findIndexSS(structs, clock); structs[i]?.id.clock < clock + len; i++) {
          const item = structs[i];
          if (item instanceof Y.Item) ids.add((item.parent as ValueMap)._item?.parentSub ?? item.parentSub);
        }
      }
    }
    return Array.from(ids);
  }

  /**
   * The undo manager adds a transaction to its last step or makes a new one of it. For one that
   * belongs further down, its step is the last one for as long as the undo manager looks, and
   * nobody else sees it there. The step that is really the last stays open for a gesture that is
   * going on in it, and what has been undone can still be made again.
   */
  private bringUp = (tr: Y.Transaction): void => {
    const { joining, undoManager: um } = this;
    if (!joining || joining.put || tr.origin !== this.origin) return;
    const { step, at } = joining;
    const { lastChange, redoStack } = um;
    const others = um.undoStack.length - (step ? 1 : 0);
    if (step) um.undoStack.push(...um.undoStack.splice(at, 1));
    um.lastChange = step ? Date.now() : 0;
    um.redoStack = [];
    joining.put = () => {
      if (um.undoStack.length > others) um.undoStack.splice(at, 0, ...um.undoStack.splice(-1));
      // A new step at the end is not for a gesture to go on in that was there before it.
      um.lastChange = step || at < others ? lastChange : 0;
      um.redoStack = redoStack;
    };
  };

  private putBack = (): void => {
    if (!this.joining?.put) return;
    const { step, put } = this.joining;
    put();
    this.joining = null;
    if (!step) this.emitMeta();
  };

  /**
   * Say that the document is connected to a server anew, which may be another than before: whoever
   * did not know the layout this code writes may know it now (see `sayLayout`).
   */
  connectedAnew(): void {
    this.said = null;
    this.unheard.clear();
  }

  /** Force the next commit to start a new undo step even if it is flagged `merge`. */
  beginGesture(): void {
    this.undoManager.stopCapturing();
  }

  /**
   * Take back the last step that still has something to take back. Steps whose every change someone
   * else has since replaced or removed are passed over, and the outcome says how many. Having passed
   * over a change of speed, it does not go on to the step that the clip came with. With `only` it is the
   * last step or none: the one before it stays when nothing is left of that.
   */
  undo({ only = false } = {}): StepOutcome {
    return this.isNewer ? { changed: false, dropped: 0 } : this.step('undo', only);
  }

  /** Make the last undone step again, passing over steps like `undo` does. */
  redo(): StepOutcome {
    return this.isNewer ? { changed: false, dropped: 0 } : this.step('redo');
  }

  /**
   * Edits never leave two clips on the same frames of a track, but two people can each put one
   * there at the same moment, and both edits arrive. Of every two such clips the one with the
   * greater id gives way and moves to a free track (see `separateClips`), outside the undo history.
   *
   * It is moved by one session and no other, or two would each add a track for it where a new
   * track is needed: by one of those that last wrote where the clip is (its track, its start or
   * its length), and of these the one with the greatest client id. Every session works that out
   * alike, so each can call this when changes from others have come in and settled, and only that
   * one moves the clip. A session that placed nothing, a viewer among them, never writes.
   *
   * `here` names the sessions that are in the project now and may edit, this one among them, by
   * client id. A session that has left is then passed over, and the clip does not wait for it.
   * Without `here` the clip stays where it is when the session it falls to is gone.
   *
   * Two clips that a change of frame rate rounded onto one frame (`roundedTogether`) stay as they
   * are. The step that brought them there is someone's to take back, and has to find them where
   * it left them to give back exactly what there was. Two people who put such a pair there at the
   * same moment cannot be told from it, and theirs stays as well.
   *
   * Every sequence is gone through by itself, the inside of each compound clip like the main
   * timeline: a clip gives way to a track of the sequence it is in, and a track that has to be
   * added for it is added there.
   *
   * Returns the number of clips this session moved.
   */
  resolveOverlaps(here?: Iterable<number>): number {
    if (this.isNewer) return 0;
    const present = here && new Set(here);
    const edits: Edit[] = [];
    for (const view of everyView(this.project)) {
      const mine = new Set<ID>();
      for (const [a, b] of overlappingPairs(view)) {
        if (roundedTogether(a, b)) continue;
        const id = a.id > b.id ? a.id : b.id;
        if (this.moverOf(id, present) === this.doc.clientID) mine.add(id);
      }
      edits.push(...separateClips(view, mine));
    }
    this.commit(edits, { undoable: false });
    return edits.filter((e) => e.op === 'updateClip').length;
  }

  get canUndo(): boolean {
    return !this.isNewer && this.undoManager.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return !this.isNewer && this.undoManager.redoStack.length > 0;
  }

  /**
   * Replace the entire project (file import, version restore). Undoable.
   *
   * All of it is replaced, whichever sequence the project handed over shows: the main timeline,
   * and every compound clip with its tracks and its clips.
   */
  replaceAll(project: Project): void {
    if (this.isNewer) return;
    const next = rootOf(project);
    const inside = Object.entries(everySequence(project)).filter(([id]) => id !== MAIN);
    this.undoManager.stopCapturing();
    this.doc.transact(() => {
      this.sayLayout(layoutOfProject(project));
      for (const m of [
        this.ySettings,
        this.yAssets,
        this.yTracks,
        this.yClips,
        this.yFolders,
        this.yMarkers,
        this.ySequences,
        this.ySeqTracks,
      ]) {
        for (const k of Array.from(m.keys())) m.delete(k);
      }
      this.writeSettings(settingsSet(next.settings));
      for (const a of Object.values(next.assets))
        this.writeEntity(this.yAssets, a as unknown as Record<string, unknown>);
      for (const t of Object.values(next.tracks)) this.writeTrack(t);
      for (const c of Object.values(next.clips))
        this.writeEntity(this.yClips, c as unknown as Record<string, unknown>, CLIP_DEFAULTS);
      for (const f of Object.values(next.folders)) this.yFolders.set(f.id, f);
      for (const m of Object.values(next.markers)) this.yMarkers.set(m.id, m);
      // The compound clips come after all that a project without any is made of, which is
      // written as it always was.
      for (const [id, s] of inside) {
        this.writeSequence({ id, name: s.name, createdAt: s.createdAt });
        for (const t of Object.values(s.tracks)) {
          // An id is one track, and the main timeline keeps its own.
          if (!Object.hasOwn(next.tracks, t.id)) this.writeInnerTrack(t, id);
        }
        for (const c of Object.values(s.clips))
          this.writeEntity(this.yClips, c as unknown as Record<string, unknown>, CLIP_DEFAULTS);
      }
    }, this.origin);
  }

  destroy(): void {
    this.doc.off('afterTransaction', this.flush);
    this.doc.off('afterTransaction', this.bringUp);
    this.doc.off('afterTransaction', this.putBack);
    this.doc.off('afterTransaction', this.noteRate);
    this.doc.off('beforeTransaction', this.noteBefore);
    this.undoManager.destroy();
    this.listeners.clear();
    this.metaListeners.clear();
  }

  // ──────────────────────────────────────────────────────────── internals ──

  private flush = (): void => {
    if (this.metaDirty) {
      this.metaDirty = false;
      this.emitMeta();
    }
    if (!this.dirty) return;
    this.dirty = false;
    for (const fn of Array.from(this.listeners)) fn();
  };

  private noteRate = (): void => {
    this.rate = rateOf(this.project.settings);
  };

  private noteBefore = (tr: Y.Transaction): void => {
    if (tr.origin === this.origin || tr.origin === this.undoManager) this.before = this.project;
  };

  private emitMeta = (): void => {
    if (this.stepping) return;
    this.undoVersion++;
    for (const fn of Array.from(this.metaListeners)) fn();
  };

  /** Subscribe to undo / redo availability changes. Pair with `undoVersion` as the snapshot. */
  subscribeUndo = (fn: Listener): (() => void) => {
    this.metaListeners.add(fn);
    return () => this.metaListeners.delete(fn);
  };

  /** Whether the document names a layout newer than the newest this code reads. */
  private readNewer(): boolean {
    const schema = this.yMeta.get('schema');
    return typeof schema === 'number' && schema > SCHEMA_VERSION;
  }

  private readAll(): Project {
    const read = <T>(map: Y.Map<Y.Map<unknown>>, reader: (id: ID, json: unknown) => T | null) => {
      const out = new Map<ID, T>();
      map.forEach((value, id) => {
        if (!(value instanceof Y.Map)) return;
        const e = reader(id, composed(value.toJSON()));
        if (e) out.set(id, e);
      });
      return out;
    };
    // A project with nothing on its timelines first, and then everything put on them as if it
    // had just arrived: what is shown where is worked out in one place.
    const main = mainSequence({}, {}, readRecord(this.yMarkers.toJSON(), readMarker));
    this.project = {
      settings: readSettings(this.ySettings.toJSON()),
      assets: Object.fromEntries(read(this.yAssets, readAsset)),
      tracks: main.tracks,
      clips: main.clips,
      folders: readRecord(this.yFolders.toJSON(), readFolder),
      markers: main.markers,
      sequences: { [MAIN]: main },
      seq: MAIN,
    };
    this.regroup({
      infos: read(this.ySequences, readSequence),
      main: read(this.yTracks, readTrack),
      inner: read(this.ySeqTracks, readInnerTrack),
      clips: read(this.yClips, readClip),
    });
    return this.project;
  }

  /**
   * Make the snapshot anew with what is given in the place of what it has. It shows the sequence
   * that is being looked at, by that sequence's own records, or the main timeline once there is no
   * such sequence any more.
   */
  private show(next: Partial<Pick<Project, 'settings' | 'assets' | 'folders' | 'sequences'>>): void {
    const was = this.project;
    const sequences = next.sequences ?? was.sequences;
    if (!Object.hasOwn(sequences, this.shown)) this.shown = MAIN;
    const shown = sequences[this.shown];
    this.project = {
      settings: next.settings ?? was.settings,
      assets: next.assets ?? was.assets,
      tracks: shown.tracks,
      clips: shown.clips,
      folders: next.folders ?? was.folders,
      markers: shown.markers,
      sequences,
      seq: this.shown,
    };
  }

  /**
   * Bring the sequences of the snapshot up to a change of the document.
   *
   * A track of the main timeline is shown there. A track inside a compound clip is shown in the
   * sequence it names, once that sequence has its entry and unless a track of the main timeline
   * has the same id. A clip is shown in the sequence its track is shown in, and is hidden while
   * that is none. All of this follows from what the document holds and not from the order it came
   * in: the entry of a compound clip, its tracks and the clips on them can arrive one by one in any
   * order, and each is shown as soon as what it needs is there.
   *
   * Only the sequences that the change touches are made anew, and of those only the records it
   * touches. Every other sequence stays the object it is, with the records it has, so whatever is
   * kept by their identity lasts through an edit somewhere else.
   */
  private regroup(change: Regrouping): void {
    type Records = Pick<Sequence, 'tracks' | 'clips'>;
    const before = this.project.sequences;
    let all: Record<ID, Sequence> | null = null;
    /** The objects made here, which can be written to. Any other is copied before it is changed. */
    const mine = new Set<object>();
    const now = (): Readonly<Record<ID, Sequence>> => all ?? before;
    const sequences = (): Record<ID, Sequence> => (all ??= { ...before });
    /** A sequence that is there, to write to. */
    const sequence = (seq: ID): Sequence => {
      const list = sequences();
      if (!mine.has(list[seq])) mine.add((list[seq] = { ...list[seq] }));
      return list[seq];
    };
    /** A record of a sequence that is there, to write to. */
    const record = <K extends keyof Records>(seq: ID, key: K): Record<ID, Records[K][ID]> => {
      const s = sequence(seq);
      let entries = s[key] as Record<ID, Records[K][ID]>;
      if (!mine.has(entries)) {
        mine.add((entries = { ...entries }));
        (s as Records)[key] = entries as Records[K];
      }
      return entries;
    };

    /** The tracks that may be shown somewhere else than they were, or be another object. */
    const tracks = new Set<ID>();
    for (const [id, track] of change.inner ?? []) {
      if (track) this.innerTracks.set(id, track);
      else this.innerTracks.delete(id);
      tracks.add(id);
    }
    for (const id of change.main?.keys() ?? []) tracks.add(id);

    const cameOrWent = new Set<ID>();
    for (const [id, info] of change.infos ?? []) {
      // The main timeline is there whatever the map of compound clips holds under its id.
      if (id === MAIN) continue;
      const was = own(now(), id);
      if (info && was) {
        // Another name leaves its tracks and its clips the records they are.
        if (info.name === was.name && info.createdAt === was.createdAt) continue;
        Object.assign(sequence(id), { name: info.name, createdAt: info.createdAt });
      } else if (info) {
        const made: Sequence = { ...info, tracks: {}, clips: {}, markers: NO_MARKERS };
        sequences()[id] = made;
        mine.add(made).add(made.tracks).add(made.clips);
        cameOrWent.add(id);
      } else if (was) {
        delete sequences()[id];
        cameOrWent.add(id);
      }
    }
    // A sequence that appears shows the tracks that were waiting for it, and one that goes takes
    // its tracks out of the snapshot.
    if (cameOrWent.size) {
      for (const t of this.innerTracks.values()) if (cameOrWent.has(t.seq)) tracks.add(t.id);
    }

    const mainTrack = (id: ID): Track | undefined =>
      change.main?.has(id) ? (change.main.get(id) ?? undefined) : own(before[MAIN].tracks, id);
    /** The tracks that are shown in another sequence than they were, in one now, or in none any more. */
    const moved = new Set<ID>();
    for (const id of tracks) {
      const inner = this.innerTracks.get(id);
      const track = mainTrack(id) ?? (inner && own(now(), inner.seq) ? inner : undefined);
      const was = this.trackSeq.get(id);
      if (was !== track?.seq) {
        if (was !== undefined && own(now(), was)) delete record(was, 'tracks')[id];
        if (track) {
          record(track.seq, 'tracks')[id] = track;
          this.trackSeq.set(id, track.seq);
        } else this.trackSeq.delete(id);
        moved.add(id);
      } else if (track && now()[track.seq].tracks[id] !== track) {
        record(track.seq, 'tracks')[id] = track;
      }
    }

    const clips = new Set<ID>();
    for (const [id, clip] of change.clips ?? []) {
      if (clip) this.allClips.set(id, clip);
      else this.allClips.delete(id);
      clips.add(id);
    }
    // A track that appears brings back the clips waiting for it; one that goes takes its clips
    // out of the snapshot. Everything else keeps its identity.
    if (moved.size) {
      for (const c of this.allClips.values()) if (moved.has(c.trackId)) clips.add(c.id);
    }
    for (const id of clips) {
      const clip = this.allClips.get(id);
      const to = clip && this.trackSeq.get(clip.trackId);
      const was = this.clipSeq.get(id);
      if (was !== to) {
        if (was !== undefined && own(now(), was)) delete record(was, 'clips')[id];
        if (clip && to !== undefined) {
          record(to, 'clips')[id] = clip;
          this.clipSeq.set(id, to);
        } else this.clipSeq.delete(id);
      } else if (clip && to !== undefined && now()[to].clips[id] !== clip) {
        record(to, 'clips')[id] = clip;
      }
    }

    if (change.markers) sequence(MAIN).markers = change.markers;
    if (all) this.show({ sequences: all });
  }

  /**
   * Re-read the entities a transaction touched and hand them to `apply` (null = gone or malformed).
   * `before` gives an entity as it was last read, for what of it has not changed to stay what it is.
   */
  private observeEntities<T extends object>(
    map: Y.Map<Y.Map<unknown>>,
    reader: (id: ID, json: unknown) => T | null,
    apply: (changes: Map<ID, T | null>) => void,
    before?: (id: ID) => T | undefined,
  ): void {
    map.observeDeep((events) => {
      const touched = new Set<ID>();
      for (const ev of events) {
        if (ev.target === map) {
          for (const id of ev.changes.keys.keys()) touched.add(id);
        } else if (ev.path.length > 0) {
          touched.add(String(ev.path[0]));
        }
      }
      if (!touched.size) return;
      const changes = new Map<ID, T | null>();
      for (const id of touched) {
        const value = map.get(id);
        const now = value instanceof Y.Map ? reader(id, composed(value.toJSON())) : null;
        changes.set(id, now && keepNested(before?.(id), now));
      }
      const was = this.project;
      apply(changes);
      if (this.project !== was) this.dirty = true;
    });
  }

  /** Take steps, or `only` one, off the undo or the redo stack until one of them leaves something changed. */
  private step(type: 'undo' | 'redo', only = false): StepOutcome {
    const um = this.undoManager;
    const from = type === 'undo' ? um.undoStack : um.redoStack;
    const to = type === 'undo' ? um.redoStack : um.undoStack;
    let changed = false;
    let dropped = 0;
    /** The clips of the steps that `overtaken` has passed over. */
    const passed = new Set<ID>();
    this.gaveWay = [];
    this.stepping = true;
    try {
      while (!changed && from.length > 0 && !(only && dropped)) {
        const top = from[from.length - 1];
        // Whoever takes back a change of speed that is not theirs any more does not mean the clip.
        if (this.takesAway(top, passed)) break;
        if (this.overtaken(top)) {
          for (const id of this.clipsOf(top)) passed.add(id);
          from.pop();
          dropped++;
          continue;
        }
        this.prepare(top);
        // Left to itself the undo manager goes straight on to the next step when one comes to
        // nothing, and that one has not been looked at yet. So it is given one step at a time. The
        // others wait at the bottom of the other stack, where it still finds them when it asks
        // which values its own steps have deleted.
        const waiting = from.splice(0, from.length - 1);
        to.splice(0, 0, ...waiting);
        this.stepStood = false;
        this.filed = null;
        try {
          if (type === 'undo') um.undo();
          else um.redo();
        } finally {
          from.splice(0, 0, ...to.splice(0, waiting.length));
          for (const item of this.lent.splice(0)) item.redone = null;
        }
        if (this.stepStood) changed = true;
        else dropped++;
      }
    } finally {
      this.stepping = false;
    }
    if (changed || dropped) this.emitMeta();
    return { changed, dropped };
  }

  /** The clips the step has written to, those it has added among them. */
  private clipsOf(step: UndoStep): ID[] {
    const maps = [...((step.meta.get(STEP_VALUES) as StepValues | undefined)?.keys() ?? [])];
    return maps.flatMap((map) => (map._item?.parent === this.yClips ? [map._item.parentSub as ID] : []));
  }

  /**
   * Whether the step has to do with one of the clips `passed`, and taking it takes a clip away that is
   * there now: one it has added, cut off another or brought back.
   */
  private takesAway(step: UndoStep, passed: ReadonlySet<ID>): boolean {
    if (!passed.size || !this.clipsOf(step).some((id) => passed.has(id))) return false;
    let away = false;
    this.doc.transact((tr) => {
      Y.iterateDeletedStructs(tr, step.insertions, (item) => {
        if (away || !(item instanceof Y.Item) || item.parent !== this.yClips) return;
        const now = this.latest(tr, item);
        away = !!now && !now.deleted;
      });
    });
    return away;
  }

  /**
   * Whether a clip that the step has given another clock runs in another way by now than the step has
   * left it. The step can then not be taken back or made again: of ramp, speed, direction, in point
   * and length it would put back those that nobody else has written since, and what stands of the
   * others was worked out for something else. The clip would play more of its media than it held, or
   * less. So the step is passed over whole, like any that somebody else has replaced.
   *
   * It goes by what the clip reads as, not by who wrote it: a clip that somebody has changed and put
   * back runs as it did. A clip that is gone holds nothing up.
   */
  private overtaken(step: UndoStep): boolean {
    for (const [id, left] of stepRuns(step) ?? []) {
      const now = this.allClips.get(id);
      const map = this.yClips.get(id);
      if (!now || !(map instanceof Y.Map)) continue;
      if (!RUN.every((key) => this.sameValue(step, map, key, left[key], now[key]))) return true;
    }
    return false;
  }

  /** The step has given a clip another clock: note how the clip runs now. */
  private noteRun(step: UndoStep, clip: Clip): void {
    let runs = stepRuns(step);
    if (!runs) step.meta.set(STEP_RUNS, (runs = new Map()));
    runs.set(clip.id, runOf(clip));
  }

  /**
   * The last value the step has written under each key, read off the document while it still holds
   * them all: a transaction's own values are intact until the transaction is wound up. A step grows
   * with every commit of a gesture, and only what has been added since the last time is read. With
   * a value that places a clip, or says where it begins in what it shows, goes the whole place the
   * clip is left in, and with one that gives it another clock the whole of how it runs.
   */
  private noteValues(step: UndoStep): void {
    let values = step.meta.get(STEP_VALUES) as StepValues | undefined;
    if (!values) {
      step.meta.set(STEP_VALUES, (values = new Map()));
      step.meta.set(STEP_KNEW, Y.decodeStateVector(Y.encodeStateVector(this.doc)));
    }
    let places = step.meta.get(STEP_PLACES) as StepPlaces | undefined;
    if (!places) step.meta.set(STEP_PLACES, (places = new Map()));
    let drawn = step.meta.get(STEP_DRAWN) as Map<ID, Clip> | undefined;
    if (!drawn) step.meta.set(STEP_DRAWN, (drawn = new Map()));
    for (const id of this.drawn) {
      const was = findClip(this.before, id)?.clip;
      if (was && !drawn.has(id)) drawn.set(id, was);
    }
    this.drawn.clear();
    const client = this.doc.clientID;
    const structs = this.doc.store.clients.get(client);
    if (!structs) return;
    const noted = (step.meta.get(STEP_NOTED) as number | undefined) ?? 0;
    step.meta.set(STEP_NOTED, Y.getState(this.doc.store, client));
    for (const { clock, len } of step.insertions.clients.get(client) ?? []) {
      const from = Math.max(clock, noted);
      if (from >= clock + len) continue;
      for (
        let i = Y.findIndexSS(structs, from);
        i < structs.length && structs[i].id.clock < clock + len;
        i++
      ) {
        const item = structs[i];
        if (!(item instanceof Y.Item) || item.parentSub === null) continue;
        if (!(item.content instanceof Y.ContentAny)) continue;
        const parent = item.parent as ValueMap;
        let keys = values.get(parent);
        if (!keys) values.set(parent, (keys = new Map()));
        const last = Math.min(item.id.clock + item.length, clock + len) - item.id.clock - 1;
        keys.set(item.parentSub, item.content.getContent()[last]);
        if (parent._item?.parent !== this.yClips) continue;
        const clip = this.allClips.get(parent._item.parentSub as ID);
        if (!clip) continue;
        if (PLACEMENT.has(item.parentSub) || item.parentSub === 'sourceIn')
          places.set(clip.id, { start: clip.start, duration: clip.duration, sourceIn: clip.sourceIn });
        // A clip that the step has put there itself is taken away whole, whatever has become of it.
        const runs = isOf(CLOCK, item.parentSub) || stepRuns(step)?.has(clip.id);
        if (runs && !Y.isDeleted(step.insertions, parent._item.id)) this.noteRun(step, clip);
      }
    }
  }

  /**
   * The undo manager takes a step back by looking at what stands under each key now, and four
   * things mislead it. They are put right before it looks. And what it puts back is written by this
   * client, whoever wrote it before: the document says first that it is of the layout it takes to
   * read all of it (`sayLayout`).
   *
   * - A value the step wrote may since have been written again by someone else without being
   *   changed: a change of frame rate writes the place of every clip, moved or not, and what it
   *   does alter is the same value at another rate. The undo manager would take any such write
   *   for a change of mind and leave the step with nothing to take back. So the step's value is
   *   pointed at the one that stands in for it, the way the undo manager links its own
   *   restorations, and the step is taken back from there. (Not for a step that set the frame
   *   rate itself: once someone else has set another, there is nothing of it to take back.)
   *   Where the step's value has been taken back and made again since, it is the last copy of it
   *   that is pointed there, and only until the step is done (`lent`): a copy may yet have to be
   *   put back by the step that removed it, and a pointer on it says that this has been done.
   * - An entry the step changed, a marker or a folder, may since have been deleted by someone
   *   else. Finding nobody's value in the way, the undo manager would put the old entry back and
   *   so undo that person's deletion. The old value is counted among those the step made and
   *   removed itself, which are never put back.
   * - It finds its way from a value, and from the clip or track the value belongs to, to the copy
   *   it once restored that as, and on from there. A copy that was deleted again long ago may
   *   have been collected, and the undo manager falls over what is left of it (`unlinkCollected`).
   * - A value that is written whole takes the place of the settings that had keys of their own, and
   *   the step deletes these. Once somebody else has put another value there, they are settings of
   *   something that is gone: brought back, they would lie over what that person has made
   *   (`replacedSince`).
   * - Where a step has deleted a key there is no value of its own for the undo manager to go by. It
   *   takes whatever was written under the key after that for somebody else's, also what has been
   *   taken back since and is in no stack any more, and leaves the key empty. Such values are
   *   counted among the step's own (`takenBackSince`). And in a clip that was deleted and has come
   *   back it finds nothing written at all, and would put the old value over somebody else's.
   */
  private prepare(step: UndoStep): void {
    const values = step.meta.get(STEP_VALUES) as StepValues | undefined;
    const setsRate = this.setsRate(step);
    const places = step.meta.get(STEP_PLACES) as StepPlaces | undefined;
    const sameRates = sameRate(fpsOf(this.rate) / fpsOf(stepRate(step)));
    /**
     * Whether `map` is that of a clip which is again as the step left it: one the step has given another
     * clock runs so (`overtaken`), and any other is in the same place at the same length, from the
     * same moment of its media. It has been something else in between, when somebody has tried a speed
     * and taken it back. What reads in such a clip as the step's own is the step's to take back, whoever
     * has written it.
     */
    const isAsLeft = (map: ValueMap): boolean => {
      if (map._item?.parent !== this.yClips) return false;
      const id = map._item.parentSub as ID;
      if (stepRuns(step)?.has(id)) return true;
      const left = places?.get(id);
      const now = this.allClips.get(id);
      return !!left && !!now && sameRates && PLACE.every((key) => left[key] === now[key]);
    };
    /** The keys under which nothing is to be put back: the step's value is gone, and nothing has come in its place. */
    const gone = new Map<ValueMap, Set<string>>();
    /** The values that are the step's own, or stand in for one that was. */
    const stands = new Set<Y.Item>();
    const retired = Y.createDeleteSet();
    /** Counts the first `len` values of `item` among those the step made and removed itself. */
    const count = ({ id: { client, clock } }: Y.Item, len: number): void => {
      const ranges = retired.clients.get(client) ?? [];
      ranges.push({ clock, len });
      retired.clients.set(client, ranges);
    };
    /** Whether `is` is the value the step wrote. That there is no grade is only ever written by somebody who says so. */
    const same = (map: ValueMap, key: string, was: unknown, is: unknown): boolean =>
      !(is === null && isNested(key)) && this.sameValue(step, map, key, was, is);
    let layout = BASE_SCHEMA;
    this.doc.transact((tr) => {
      // A clip that was deleted and has come back is a new entry. Where it is as the step left it, what
      // reads in it as the step's own is the step's. If it was somebody else who brought it back, this
      // document does not know it for the old one either: that is pointed at it for as long as the
      // step takes. Not a clip the step has added: that somebody else wanted it back.
      for (const [map, own] of values ?? []) {
        if (!map._item?.deleted || Y.isDeleted(step.insertions, map._item.id)) continue;
        const last = isAsLeft(map) ? this.latest(tr, map._item) : null;
        const again = last && this.yClips.get(last.parentSub as ID);
        if (!last || !again?._item) continue;
        if (last.deleted) {
          standsFor(again._item, last);
          this.lent.push(last);
        }
        for (const [key, value] of own) {
          const head = again._map.get(key);
          if (!head || head.deleted || !same(map, key, value, head.content.getContent().at(-1))) continue;
          stands.add(head);
          count(head, head.length);
        }
      }
      eachValue(tr, step.insertions, (mine) => {
        if (Y.isDeleted(step.deletions, mine.id)) return;
        const map = mine.parent as ValueMap;
        const key = mine.parentSub as string;
        // Where the undo manager looks for the step's value: at the last copy it was restored as.
        const last = this.latest(tr, mine);
        if (last && !last.deleted) stands.add(last);
        if (!mine.deleted || !last?.deleted) return;
        const again = this.mapNow(tr, last)?._map.get(key);
        if (again && again.parent !== last.parent && stands.has(again)) return;
        const own = values?.get(map);
        const reads = (is: unknown): boolean => same(map, key, own?.get(key), is);
        const head = (last.parent as ValueMap)._map.get(key);
        const asLeft = isAsLeft(map) && !!head && !head.deleted && reads(head.content.getContent().at(-1));
        // On from there to the value that stands now, for as long as each one on the way reads as
        // the step's own. There can be several: what stands in for a length is written again when
        // an undo of this session puts the clip somewhere else (`atStepRate`).
        let now = last;
        while (now.deleted) {
          const next = now.right;
          if (!next) {
            gone.set(map, (gone.get(map) ?? new Set()).add(key));
            return;
          }
          if (setsRate || !own?.has(key)) return;
          const mineToo = next.content instanceof Y.ContentAny && next.content.getContent().every(reads);
          if (!mineToo && !asLeft) return;
          const copy = this.latest(tr, next);
          if (!copy) return;
          now = copy;
        }
        standsFor(now, last);
        stands.add(now);
        if (last !== mine) this.lent.push(last);
      });
      eachValue(tr, step.deletions, (was) => {
        this.unlinkCollected(was);
        const map = was.parent as ValueMap;
        const key = was.parentSub as string;
        const holder = map._item?.parent as Y.Map<Y.Map<unknown>> | undefined;
        // What is put back whole is an entry under its id, and that says nothing of what is in it
        // but, in two of the maps, that it is of a compound clip.
        if (map === this.ySequences || map === this.ySeqTracks) layout = Math.max(layout, SETTINGS_SCHEMA);
        else if (holder || map === this.ySettings) {
          for (const value of was.content.getContent())
            layout = Math.max(
              layout,
              this.layoutOf(holder ?? map, key, value, (name) => lastUnder(map, name)),
            );
        }
        // Somebody else has set this since the step did, and later steps of this session lay over it that
        // have been taken back. The undo manager goes through those to the copy it made of the other's
        // value, takes it for its own, and would put the value from before the step over it.
        const over = map._map.get(key);
        if (over && !over.deleted && !stands.has(over) && values?.get(map)?.has(key)) {
          if (!Y.isDeleted(step.insertions, was.id)) count(was, 1);
          return;
        }
        // A clip that was deleted and has come back is another map, and what stands is in that one.
        const now = holder && (isOwnKey(key) || isAsLeft(map)) ? this.mapNow(tr, was) : null;
        const head = now?._map.get(key);
        const taken = now !== map && !!head && !head.deleted && !stands.has(head);
        if (!gone.get(map)?.has(key) && !taken) {
          if (!now) return;
          const written = values?.get(map);
          if (!replacedSince(now, key, written, stands)) {
            const known = isAsLeft(map) || (written?.has(holderOf(key)) ?? false);
            for (const item of this.takenBackSince(tr, was, known))
              // What the step itself has removed is to come back.
              if (!Y.isDeleted(step.deletions, item.id)) count(item, item.length);
            return;
          }
        }
        if (!(was.content instanceof Y.ContentAny) || Y.isDeleted(step.insertions, was.id)) return;
        count(was, 1);
      });
      this.sayLayout(layout);
    });
    if (retired.clients.size) step.insertions = Y.mergeDeleteSets([step.insertions, retired]);
    this.retired = retired;
  }

  /**
   * The values that have been written under the key of `was` after it and taken back again. Of what
   * this session has taken back it knows. Of what somebody else has deleted it does not know
   * whether they took it back or did not want it there, but for two cases, which `known` stands for. The
   * step has also written what the setting is one of, that there is no grade for one, and this still
   * stands: a single setting of a grade cannot be removed but by taking it back. Or the clip runs as
   * the step has left it.
   */
  private takenBackSince(tr: Y.Transaction, was: Y.Item, known: boolean): Y.Item[] {
    const out: Y.Item[] = [];
    // As the undo manager looks: from a value that was made again on from its copy, which is in
    // another map when the clip has been deleted and come back in between.
    for (let at = was.right; at !== null; at = at.right) {
      const last = this.latest(tr, at);
      if (!last) break;
      at = last;
      if (at.deleted && (known || Y.isDeleted(this.withdrawn, at.id))) out.push(at);
    }
    return out;
  }

  /** Whether the step wrote the frame rate. */
  private setsRate(step: UndoStep): boolean {
    const values = step.meta.get(STEP_VALUES) as StepValues | undefined;
    return values?.get(this.ySettings)?.has('fpsNum') ?? false;
  }

  /**
   * Take off the links to restored copies that lead to nothing any more, wherever the undo manager
   * would follow one to put `was` back: from the map `was` is a value of, and from the values that
   * came after `was` under its key. What such a link started from has no copy then.
   */
  private unlinkCollected(was: Y.Item): void {
    const copyOf = (item: Y.Item): Y.Item | Y.GC | null =>
      item.redone === null ? null : Y.getItem(this.doc.store, item.redone);
    for (let holder = (was.parent as ValueMap)._item; holder !== null && holder.redone !== null;) {
      const copy = copyOf(holder);
      if (copy instanceof Y.Item && copy.content instanceof Y.ContentType) holder = copy;
      else holder.redone = null;
    }
    for (let at: Y.Item | null = was; at !== null;) {
      const copy = copyOf(at);
      if (copy instanceof Y.Item) at = copy;
      else if (copy) at.redone = null;
      else at = at.right;
    }
  }

  /**
   * Whether `is` is the value `was` under the same key, as `was`, which `step` wrote, reads at the
   * present frame rate.
   */
  private sameValue(step: UndoStep, map: ValueMap, key: string, was: unknown, is: unknown): boolean {
    if (deepEqual(was, is)) return true;
    const from = stepRate(step);
    const k = fpsOf(this.project.settings) / fpsOf(from);
    if (sameRate(k)) return false;
    if (map === this.yMarkers) {
      const marker = readMarker(key, was);
      if (!marker) return false;
      return deepEqual(
        readMarker(key, { ...marker, frame: Math.round(marker.frame * k) }),
        readMarker(key, is),
      );
    }
    if (map._item?.parent !== this.yClips) return false;
    if (isNested(fieldOf(key))) {
      const taken = heldAtRate(key, was, k);
      const now = heldAtRate(key, is, 1)?.now;
      if (taken === null || deepEqual(taken.then, now)) return taken !== null;
      const path = key.slice(key.indexOf('.') + 1);
      const hidden = this.allClips.get(map._item.parentSub as ID)?.effects.filter(isHiding);
      return (
        !!hidden?.some((e) => path.startsWith(`fx:${e.id}:`)) &&
        Array.isArray(taken.now) &&
        Array.isArray(now) &&
        sameWay(taken.now as Keyframe[], now as Keyframe[], k, path.endsWith(':turn') ? 1 : 0.009)
      );
    }
    const holding = (value: unknown): Clip | null =>
      readClip('', { trackId: '', type: 'video', [key]: value });
    const before = holding(was);
    const after = holding(is);
    if (!before || !after) return false;
    if (key === 'duration' || key === 'sourceIn') {
      const id = map._item.parentSub as ID;
      const clip = this.allClips.get(id);
      const left = (step.meta.get(STEP_PLACES) as StepPlaces | undefined)?.get(id);
      if (clip && clip.seqId !== null && left)
        return onlyRetimed(
          this.project,
          { ...clip, [key]: after[key] },
          key,
          { ...left, [key]: before[key] },
          from,
        );
      // A length is re-timed from both ends of its clip, and comes out a frame either side of this.
      // Where a clip begins in its file is no matter of frames, and a change of rate leaves it.
      return key === 'duration' && Math.abs(after.duration - before.duration * k) <= 1;
    }
    const there: Partial<Clip> = clipAtRate(before, k);
    return key in there && deepEqual(there[key as keyof Clip], after[key as keyof Clip]);
  }

  /**
   * The session a clip that has to give way is moved by: the one with the greatest client id of
   * those that last wrote one of the fields that place it, counting only those `present` names.
   */
  private moverOf(id: ID, present?: ReadonlySet<number>): number | null {
    const fields = this.yClips.get(id)?._map;
    let mover: number | null = null;
    for (const key of ['trackId', 'start', 'duration']) {
      const client = fields?.get(key)?.id.client;
      if (client === undefined || (present && !present.has(client))) continue;
      if (mover === null || client > mover) mover = client;
    }
    return mover;
  }

  /** The frame rate the project has once `edits` are made, all their settings taken together. */
  private rateAfter(edits: Edit[]): Fps {
    let next: Json | null = null;
    for (const e of edits) {
      if (e.op !== 'settings') continue;
      next ??= this.ySettings.toJSON();
      for (const [k, v] of Object.entries(e.patch)) if (v !== undefined) next[k] = v;
    }
    return rateOf(next ? readSettings(next) : this.project.settings);
  }

  /**
   * A new frame rate comes with the edits that re-time the timeline (`changeFrameRate`), and those
   * are made from what their maker had before them: the clips of one sequence, or of several.
   * Everything they leave out is re-timed here, inside the same transaction: by the same ratio,
   * from what it was before it, and as part of the same undo step.
   *
   * - The clips the snapshot leaves out. A clip that gets its track back is then where it was in
   *   real time.
   * - The clips of the sequences the edits pass over. Those they cover are the ones they place a
   *   clip of, and the main timeline when they place a marker, which only it has. A sequence that
   *   is covered is left as the edits leave it.
   * - The markers, when the main timeline is one of the sequences passed over.
   *
   * Edits that place neither a clip nor a marker were made from a timeline with nothing on it,
   * whichever that was, so they cover nothing: everything there is gets re-timed here, also what
   * is on the sequence that is being looked at. Only a project that has no compound clip is left
   * as it always was then, its main timeline taken for covered.
   *
   * Each clip is re-timed by itself (`clipAtFps`): a compound clip among them begins on the frame
   * of its sequence that the clips inside are rounded to. `to` is the rate the edits set.
   */
  private retimeTheRest(to: Fps, edits: Edit[], retiming: Retiming): void {
    const from = this.project.settings;
    const { k } = retiming;
    const placed = new Set<ID>();
    const marked = new Set<ID>();
    for (const e of edits) {
      if (e.op === 'updateClip' || e.op === 'removeClip') placed.add(e.id);
      else if (e.op === 'addClip') placed.add(e.clip.id);
      else if (e.op === 'setMarker') marked.add(e.marker.id);
      else if (e.op === 'removeMarker') marked.add(e.id);
    }
    const covered = new Set<ID>();
    for (const id of placed) {
      const seq = this.clipSeq.get(id);
      if (seq !== undefined) covered.add(seq);
    }
    if (marked.size) covered.add(MAIN);
    if (!covered.size && Object.keys(this.project.sequences).length === 1) covered.add(MAIN);
    for (const c of this.allClips.values()) {
      const seq = this.clipSeq.get(c.id);
      if (seq !== undefined && (covered.has(seq) || placed.has(c.id))) continue;
      this.patchEntity(this.yClips, c.id, clipAtFps(c, from, to), CLIP_DEFAULTS, PLACEMENT, retiming);
    }
    if (covered.has(MAIN)) return;
    for (const m of Object.values(this.project.sequences[MAIN].markers)) {
      if (!marked.has(m.id)) this.yMarkers.set(m.id, { ...m, frame: Math.round(m.frame * k) });
    }
  }

  /**
   * The undo manager has taken a step back, or made one again, and filed that as a step of its
   * own. It works value by value and knows nothing of what the values mean, which leaves seven
   * things to do:
   *
   * - `mend`: put back what it took away without putting anything in its place;
   * - `bringHome`: put a clip back on its old track that would otherwise be left in a sequence
   *   the step has just taken away;
   * - `retime`: bring what the step wrote to the frame rate the document has by now;
   * - `keepInStep`: take a clip along that a ramp has placed by the one the step moved;
   * - `wholeClocks`: write the ramp, the speed and the length of a clip together;
   * - `keepHidden`: leave what somebody else has hidden since on the picture it hides;
   * - `makeRoom`: move a clip that came back onto frames someone else's clip has taken since.
   *
   * All of it is written to the document like any edit, so everyone receives it, and made part of
   * the filed step: one press of undo is one step, for whoever takes it back and for whoever keeps
   * notes on it.
   */
  private settle(step: UndoStep, type: 'undo' | 'redo'): void {
    const written = this.written;
    this.written = noWrites();
    // Stamped with the rate the undo or redo began at.
    const filed = this.filed;
    this.filed = null;
    // The undo manager also reports a step whose every restoration fell into something that is
    // deleted. Nothing changed then, and nothing was filed.
    if (!filed) return;
    const open = step.meta.get(STEP_OPEN) as OpenStep | undefined;
    if (open) filed.meta.set(STEP_OPEN, open);
    filed.meta.set(STEP_TURN, stepTurn(step));
    this.stepStood = true;
    const found = this.before;
    const stack = type === 'undo' ? this.undoManager.redoStack : this.undoManager.undoStack;
    this.mend(step, filed);
    this.bringHome(step, found, written);
    // To the present rate, which may be one of the values just mended: from the rate of what the
    // step put back, and from that of all the rest.
    const now = fpsOf(this.project.settings);
    const back = now / fpsOf(stepRate(step));
    const rest = now / fpsOf(stepRate(filed));
    if (!sameRate(back) || !sameRate(rest)) this.retime(step, found, stepRate(filed), written);
    else this.keepInStep(step, found, written);
    this.wholeClocks(step, written);
    if (sameRate(back) && sameRate(rest)) this.keepHidden(step, found, written);
    this.makeRoom(step, filed, written, !sameRate(back), !sameRate(rest));
    for (const extra of stack.splice(stack.indexOf(filed) + 1)) {
      // A value the step put back and one of the above then replaced is the same value in another
      // form. The undo manager is told so, the way it notes its own restorations: an earlier step
      // that has to take that value away again then finds the one that stands in for it.
      this.doc.transact((tr) => {
        Y.iterateDeletedStructs(tr, extra.deletions, (was) => {
          if (!(was instanceof Y.Item) || !was.right || !Y.isDeleted(filed.insertions, was.id)) return;
          // A copy of several values that had been kept as one item is itself one item. Only its
          // last part was ever the value under the key; that part is split off and comes next.
          if (was.length > 1) Y.getItemCleanStart(tr, was.lastId);
          else standsFor(was.right, was);
        });
      });
      filed.insertions = Y.mergeDeleteSets([filed.insertions, extra.insertions]);
      filed.deletions = Y.mergeDeleteSets([filed.deletions, extra.deletions]);
      this.noteValues(filed);
    }
    // What the filed step gives back, when it is taken in its turn, is from before all of this.
    const drawn = filed.meta.get(STEP_DRAWN) as Map<ID, Clip>;
    for (const id of written.clips.keys()) {
      const was = findClip(found, id)?.clip;
      if (was) drawn.set(id, was);
    }
    this.withdrawn = Y.mergeDeleteSets([this.withdrawn, filed.deletions]);
  }

  /** What stands for `item` now: undo and redo put a copy in the place of a value they restore. */
  private latest(tr: Y.Transaction, item: Y.Item): Y.Item | null {
    let at = item;
    while (at.redone !== null) {
      const next = Y.getItemCleanStart(tr, at.redone);
      if (!(next instanceof Y.Item)) return null;
      at = next;
    }
    return at;
  }

  /**
   * The map `item` is a value of, as the document has it now: an asset, a track or a clip that was
   * deleted and has come back is another map than it was. Null when it is not in the document.
   */
  private mapNow(tr: Y.Transaction, item: Y.Item): Y.Map<unknown> | null {
    const map = item.parent as Y.Map<unknown>;
    if (map._item === null) return map;
    const holder = this.latest(tr, map._item);
    if (!holder || holder.deleted || !(holder.content instanceof Y.ContentType)) return null;
    return holder.content.type as Y.Map<unknown>;
  }

  /**
   * A step replaced values, and taking it back means: where its own value still stood, the value
   * from before stands again. The undo manager does not do that where someone wrote the same
   * value (a setting, a marker, a folder, a field of an entity) at the same moment, without having
   * seen the step, and lost to it. It takes the step's value away and, finding that other write in
   * between, puts nothing in its place: a clip without a start, a project without a name. The
   * value from before is put back here. (What the other person wrote is not kept anywhere.)
   */
  private mend(step: UndoStep, filed: UndoStep): void {
    const putBack: { map: Y.Map<unknown>; key: string; value: unknown; was: Y.ID }[] = [];
    this.doc.transact((tr) => {
      /** The last value the step itself wrote under each key: what there was to take back. */
      const own = new Map<ValueMap, Map<string, Y.Item>>();
      eachValue(tr, step.insertions, (item) => {
        if (Y.isDeleted(step.deletions, item.id)) return;
        const parent = item.parent as ValueMap;
        let keys = own.get(parent);
        if (!keys) own.set(parent, (keys = new Map()));
        keys.set(item.parentSub as string, item);
      });
      // The values the step replaced or removed.
      eachValue(tr, step.deletions, (was) => {
        if (was.redone !== null || !(was.content instanceof Y.ContentAny)) return;
        if (Y.isDeleted(step.insertions, was.id)) return;
        const map = this.mapNow(tr, was);
        if (!map) return;
        const key = was.parentSub as string;
        const head = map._map.get(key);
        if (head && !head.deleted) return;
        const mine = own.get(was.parent as ValueMap)?.get(key);
        const last = mine && this.latest(tr, mine);
        // The step's value stood until just now, or the step had removed the entry with all it held.
        const stood = mine ? !!last && Y.isDeleted(filed.deletions, last.id) : map !== was.parent;
        if (stood) putBack.push({ map, key, value: was.content.getContent()[0], was: was.id });
      });
    });
    if (!putBack.length) return;
    this.doc.transact((tr) => {
      for (const { map, key, value, was } of putBack) {
        const head = map._map.get(key);
        if (head && !head.deleted) continue;
        map.set(key, value);
        // As the undo manager notes its own restorations, so that an earlier step finds this one.
        const replaced = Y.getItemCleanStart(tr, was);
        if (replaced.length > 1) Y.getItemCleanStart(tr, Y.createID(was.client, was.clock + 1));
        standsFor(map._map.get(key) as Y.Item, replaced);
      }
    }, this.origin);
  }

  /**
   * A step that makes a compound clip moves clips into a sequence it adds, and taking the step
   * back takes that sequence away. A clip that has been put on another track inside since (by
   * someone who works in there, or because it had to give way to a clip that came to its frames)
   * has a track that is not the step's value any more. The undo manager leaves such a clip where it
   * is, as it leaves anything that somebody else has set since: on a track of a sequence that is
   * gone, where nothing shows it. But the clip was on a timeline before the step, and taking the
   * step back is to give that timeline back what it had.
   *
   * So the clip goes back to the track the step took it from, at the frames it has now, as part of
   * the same step: making the step again puts it on the track inside it was last on. `found` is the
   * project as the undo or redo found it.
   *
   * The same holds for a clip that somebody else deleted inside and then brought back by undo. It
   * is the same clip under the same id, but in the document it is a new entry, and this document
   * does not know the new entry for the old one: the undo manager finds the entry the step wrote in
   * deleted and does nothing. The track goes to the entry that stands under the clip's id now.
   *
   * Only a clip that was shown until now, in a sequence that this step has taken away, and only
   * while the track it came from is still shown. A clip that others have added inside has no track
   * to go back to, and waits unseen until the sequence is made again. A project without compound
   * clips never loses a sequence, and nothing is done in one.
   */
  private bringHome(step: UndoStep, found: Project, written: StepWrites): void {
    const home: { map: ValueMap; id: ID; trackId: ID; was: Y.ID; known: boolean }[] = [];
    this.doc.transact((tr) => {
      eachValue(tr, step.deletions, (was) => {
        if (was.parentSub !== 'trackId' || was.redone !== null) return;
        if (!(was.content instanceof Y.ContentAny)) return;
        const holder = (was.parent as ValueMap)._item;
        if (!holder || holder.parent !== this.yClips) return;
        // Not a track the step put the clip on itself and took it off again. Where the entry has been
        // deleted, or somebody else has put the clip on another track since, `prepare` has counted the
        // track from before the step among those as well, and that one is the track meant here.
        const retired = Y.isDeleted(this.retired, was.id);
        if (Y.isDeleted(step.insertions, was.id) && !retired) return;
        const id = holder.parentSub as ID;
        // The clip's entry as it stands now: the one the step wrote in, or the one the clip came
        // back as. `known` is whether this document can tell that the two are one clip, which it
        // can unless somebody else brought the clip back.
        const map = holder.deleted ? this.yClips.get(id) : (was.parent as ValueMap);
        if (!(map instanceof Y.Map)) return;
        const known = this.mapNow(tr, was) === map;
        if (this.clipSeq.has(id) || !this.allClips.has(id)) return;
        const shown = findClip(found, id);
        if (!shown || Object.hasOwn(this.project.sequences, shown.seq)) return;
        const trackId: unknown = was.content.getContent()[0];
        if (typeof trackId !== 'string' || !this.trackSeq.has(trackId)) return;
        home.push({ map: map as ValueMap, id, trackId, was: was.id, known });
      });
    });
    if (!home.length) return;
    this.doc.transact((tr) => {
      for (const { map, id, trackId, was, known } of home) {
        map.set('trackId', trackId);
        // As the undo manager notes its own restorations, so that an earlier step finds this one.
        // Not for an entry this document cannot follow the clip into: an earlier step of this
        // person's would take the track away there and find nothing it could put in its place.
        if (known) {
          const replaced = Y.getItemCleanStart(tr, was);
          if (replaced.length > 1) Y.getItemCleanStart(tr, Y.createID(was.client, was.clock + 1));
          standsFor(map._map.get('trackId') as Y.Item, replaced);
        }
        // Noted like what the undo manager wrote, for `makeRoom`.
        const back = written.clips.get(id);
        if (back !== true) written.clips.set(id, new Set(back).add('trackId'));
      }
    }, this.origin);
  }

  /**
   * Undo and redo put values back as they were written, and a frame number is only right at the
   * frame rate it was written at. A step can leave two things at another rate than the document's:
   *
   * - what it put back, when the rate is no longer the one the step was recorded at: a deleted
   *   track that returns with its clips after someone else changed the rate;
   * - what it left alone, when the step is itself a change of rate: the clip someone else has
   *   added or moved since, which was never part of it.
   *
   * Both are re-timed here: the first from the rate the step was recorded at, the second from the
   * rate `left`, which the document had until just now. Where a clip is has two
   * halves, and a step that put back only one of them takes the clip across by both wherever the
   * other is known at the step's rate (`atStepRate`).
   *
   * What the step put back of a compound clip can be where the clip begins in its sequence. That
   * is kept in seconds, written at the step's rate, and goes across like the rest (`clipAtFps`).
   * In a clip the step left alone it stays as it is: whoever set it since set it to a frame of
   * the rate that is being left, which reads at any other rate as the frame the clips inside are
   * rounded to; and one that nobody has set is exactly what a change of rate that is taken back
   * has to leave. Only at another speed than the normal one, where a clip can begin between two
   * frames, one that somebody has set is taken across as well.
   *
   * A compound clip that kept to its contents before all this still does afterwards
   * (`heldToContents`). `found` is the project as the undo or redo found it.
   */
  private retime(step: UndoStep, found: Project, left: Fps, written: StepWrites): void {
    const { markers } = this.project.sequences[MAIN];
    const now = rateOf(this.project.settings);
    const was = stepRate(step);
    const back = fpsOf(now) / fpsOf(was);
    const rest = fpsOf(now) / fpsOf(left);
    // A step that changed the rate left its clips at the rate it set, not at the one it began at.
    const leftAt = step.meta.get(STEP_PLACES) as StepPlaces | undefined;
    const places = this.setsRate(step) ? undefined : leftAt;
    // Everything is worked out first and written then, each value once: someone who has to take
    // back what they did to a clip finds the value that stands in for theirs next to it.
    const edits: Edit[] = [];
    const writes: (() => void)[] = [];
    let held: ReadonlyMap<ID, Partial<Clip>> = new Map();
    const give = (id: ID, patch: Partial<Clip>, always?: ReadonlySet<string>): void => {
      edits.push({ op: 'updateClip', id, patch });
      writes.push(() =>
        this.patchEntity(this.yClips, id, { ...patch, ...held.get(id) }, CLIP_DEFAULTS, always),
      );
    };
    /** The compound clips to hold to what they show. */
    const kept = new Map<ID, Kept>();
    if (!sameRate(back)) {
      for (const [id, fields] of written.clips) {
        const c = this.allClips.get(id);
        if (!c) continue;
        const placed = fields === true ? null : atStepRate(c, fields, places?.get(id), back);
        const stale = (key: string): boolean =>
          fields === true || fields.has(key) || (!!placed && PLACEMENT.has(key));
        const at = clipAtFps(placed ?? c, was, now);
        // Seen from its other end a clip that goes backwards needs a length that is right for its rate.
        const areas = fields === true || !c.reverse ? this.areasAtRate(c, at, was) : null;
        writes.push(() => this.nestedAtRate(id, back, (key) => fields === true || fields.has(key), areas));
        give(id, retimed(placed ?? c, back, at, stale));
        // The clip as the step gave it back, at the step's rate: what it did not put back stands
        // for what it had left there. Where somebody has set that since, the two of them have made
        // the clip what it is, and it is no more held to its contents than at one rate.
        const stood = fields === true ? c : places?.get(id);
        if (c.seqId === null || !stood || !(stale('sourceIn') || stale('start') || stale('duration')))
          continue;
        const then = fields === true ? undefined : findClip(found, id)?.clip;
        // Nobody has when it is what the change of rate has made of it. It can also be what that was
        // made of, when the change has been taken back since. Whether it is that or was set a frame
        // away from it cannot be told, so then it stays, and what the step put back gives way.
        const stay = new Set(
          (['duration', 'sourceIn'] as const).filter(
            (key) => then && !stale(key) && !onlyRetimed(found, then, key, stood, was),
          ),
        );
        if (then && !Array.from(stay).every((key) => comesTo(then, now, key, stood, was))) continue;
        const given: Clip = {
          ...c,
          duration: stale('duration') ? (placed ?? c).duration : stood.duration,
          sourceIn: stale('sourceIn') ? c.sourceIn : stood.sourceIn,
        };
        if (onIdentityClock(given))
          kept.set(id, { did: (shown) => keepsTo(given, was, beforeRate(shown, back)), stay });
      }
      for (const id of written.markers) {
        if (!Object.hasOwn(markers, id)) continue;
        const frame = Math.round(markers[id].frame * back);
        if (frame !== markers[id].frame) writes.push(() => this.yMarkers.set(id, { ...markers[id], frame }));
      }
    }
    if (!sameRate(rest)) {
      // A change of rate writes where every clip is and where every marker is, so a place the
      // step did not put back is one that somebody has set since, at the rate that is being
      // left. It is re-timed and written here in the same way, changed or not: taking the step
      // the other way then puts back exactly what that person had set. For the other fields the
      // step holds only what the change altered: one that reads the same at both rates (taking
      // it from this rate to the other would not alter it) is one the change never touched, and
      // it stays exactly as it is.
      for (const c of this.allClips.values()) {
        const fields = written.clips.get(c.id);
        if (fields === true) continue;
        const unmoved: Partial<Clip> = clipAtRate(c, 1 / rest);
        const areas = fields && c.reverse ? null : this.areasAtRate(c, clipAtRate(c, rest), left);
        writes.push(() =>
          this.nestedAtRate(
            c.id,
            rest,
            (key, value) => {
              if (fields?.has(key)) return false;
              const before = heldAtRate(key, value, 1 / rest);
              return before !== null && !deepEqual(before.now, before.then);
            },
            areas,
          ),
        );
        const patch = retimed(
          c,
          rest,
          clipAtRate(c, rest),
          (key) =>
            !fields?.has(key) &&
            (PLACEMENT.has(key) || !deepEqual(unmoved[key as keyof Clip], c[key as keyof Clip])),
        );
        // At another speed a compound clip can begin between two frames of its sequence, and what
        // somebody has set there since does not read at any rate as the frame it was set to.
        if (
          c.seqId !== null &&
          !frameForFrame(c) &&
          !fields?.has('sourceIn') &&
          c.sourceIn !== leftAt?.get(c.id)?.sourceIn
        )
          patch.sourceIn = sourceInAtFps(c, left, now);
        give(c.id, patch, PLACEMENT);
        // A compound clip that nobody has placed, trimmed or slipped since is as it was before the
        // step, whatever it showed then.
        const untouched =
          fields?.has('start') &&
          fields.has('duration') &&
          (fields.has('sourceIn') || c.sourceIn === leftAt?.get(c.id)?.sourceIn);
        if (c.seqId === null || untouched) continue;
        const then = findClip(found, c.id)?.clip;
        const shown = sequenceSpan(found, c.seqId);
        if (then && shown && onIdentityClock(then) && keepsTo(then, left, shown))
          kept.set(c.id, { did: () => true });
      }
      for (const m of Object.values(markers)) {
        if (written.markers.has(m.id)) continue;
        writes.push(() => this.yMarkers.set(m.id, { ...m, frame: Math.round(m.frame * rest) }));
      }
    }
    if (kept.size) held = heldToContents(applyEdits(this.project, edits), kept);
    this.doc.transact(() => {
      for (const write of writes) write();
    }, this.origin);
  }

  /**
   * A change of ramp places a clip that is in step with the one it is linked to where that one's
   * media now reaches it (`retimeGroup`): sound that starts before or after its picture. That is
   * then the last word on where the clip starts, so a move of both made before it is no longer the
   * step's to take back for this clip, and the undo manager has moved the other alone. Left so,
   * the two would be apart by the whole move, and on a ramp no longer in step on any frame.
   *
   * So the clip goes with it. `found` is the project as the undo or redo found it. A clip on a
   * ramp follows a clip linked to it that the step has just moved, and changed in nothing else,
   * when the step had placed both, the two were in step, and the undo manager has left the clip
   * alone: by as many frames, within the same step, so that the opposite step takes it back. A
   * clip that would have to begin before the timeline does stays where it is.
   *
   * Clips are linked within one sequence, so the clips that follow are looked for in the sequence
   * of the one that leads.
   */
  private keepInStep(step: UndoStep, found: Project, written: StepWrites): void {
    const values = step.meta.get(STEP_VALUES) as StepValues | undefined;
    const starts = new Map<ID, number>();
    for (const [id, fields] of written.clips) {
      const seq = this.clipSeq.get(id);
      const there = seq === undefined ? null : sequenceOf(found, seq);
      if (fields === true || seq === undefined || !there) continue;
      const was = own(there.clips, id);
      const lead = this.project.sequences[seq].clips[id];
      if (!was || !lead?.ramp || !lead.linkId || lead.start === was.start) continue;
      if (!deepEqual(lead, { ...was, start: lead.start })) continue;
      for (const c of Object.values(there.clips)) {
        if (c.linkId !== lead.linkId || !c.ramp) continue;
        const back = written.clips.get(c.id);
        if (back === true || back?.has('start')) continue;
        const start = c.start + lead.start - was.start;
        const placed = values?.get(this.yClips.get(c.id) as ValueMap)?.has('start');
        if (placed && start >= 0 && inStep(found, was, c) !== null) starts.set(c.id, start);
      }
    }
    if (!starts.size) return;
    this.doc.transact(() => {
      for (const [id, start] of starts) {
        this.patchEntity(this.yClips, id, { start }, CLIP_DEFAULTS);
        // Noted like what the undo manager wrote, for `makeRoom`.
        const back = written.clips.get(id);
        if (back !== true) written.clips.set(id, new Set(back).add('start'));
      }
    }, this.origin);
  }

  /**
   * A clip that has been given back another ramp or another speed has its whole clock written, as with
   * any edit that gives it one (`newClock`). The undo manager writes what the step had changed and no
   * more, and what the clip had never had it takes away and writes nothing: of that only a part would
   * stand against a clock that somebody else sets at the same moment.
   */
  private wholeClocks(step: UndoStep, written: StepWrites): void {
    const patches = new Map<ID, Partial<Clip>>();
    for (const id of stepRuns(step)?.keys() ?? []) {
      const clip = this.allClips.get(id);
      const fields = written.clips.get(id);
      if (!clip || !fields || fields === true) continue;
      const clock = fields.has('ramp') || fields.has('speed');
      const keys = RUN.filter((key) => fields.has(key) || (clock && NEW_CLOCK.has(key)));
      if (keys.length) patches.set(id, Object.fromEntries(keys.map((key) => [key, clip[key]])));
    }
    if (!patches.size) return;
    this.doc.transact(() => {
      for (const [id, patch] of patches)
        this.patchEntity(this.yClips, id, patch, CLIP_DEFAULTS, new Set(RUN));
    }, this.origin);
  }

  /**
   * An area that hides a face goes along with it by keyframes, and so does a mask. They are right for the clip
   * as it stood when they were made: for its speed, its direction and the part of its file. An undo may bring
   * the one back without the other, when two people were at work, and the area would lie beside the face:
   *
   * - The clip comes back, and somebody else has had the area follow since. The undo manager leaves that alone.
   * - The keyframes come back, and somebody else has changed the clip while they were gone.
   *
   * They go along with the picture then, as part of the same step. `found` is the project as the undo or redo
   * found it. What was there before the step, and has come back with its clip, is left as it is, to the frame.
   */
  private keepHidden(step: UndoStep, found: Project, written: StepWrites): void {
    const knew = step.meta.get(STEP_KNEW) as Map<number, number>;
    const drawn = step.meta.get(STEP_DRAWN) as Map<ID, Clip>;
    const patches = new Map<ID, Partial<Clip>>();
    for (const [id, fields] of written.clips) {
      const c = this.allClips.get(id);
      const map = this.yClips.get(id);
      if (!c || fields === true || !(map instanceof Y.Map)) continue;
      const wrote = (path: string): boolean => fields.has(`kf.${path}`) || fields.has('keyframes');
      const isNew = (path: string): boolean => {
        const item = map._map.get(`kf.${path}`) ?? map._map.get('keyframes');
        return !!item && item.lastId.clock >= (knew.get(item.id.client) ?? 0);
      };
      const ways = Object.keys(c.keyframes).filter((path) => holdsWay(`kf.${path}`));
      const keyframes = { ...c.keyframes };
      const along = (was: Clip | undefined, goes: (path: string) => boolean): void => {
        if (!was || was.assetId !== c.assetId || !ways.some(goes)) return;
        if (SHOWS_BY.every((key) => deepEqual(was[key], c[key]))) return;
        const { effects } = c;
        for (const [path, kfs] of Object.entries(
          onPicture(this.project, { ...was, effects, keyframes: c.keyframes }, c),
        ))
          if (kfs !== c.keyframes[path] && goes(path)) keyframes[path] = kfs;
      };
      const then = findClip(found, id)?.clip;
      along(
        then,
        (path) => !wrote(path) && isNew(path) && deepEqual(then?.keyframes[path], c.keyframes[path]),
      );
      along(drawn.get(id), wrote);
      if (!deepEqual(keyframes, c.keyframes)) patches.set(id, { keyframes });
    }
    if (!patches.size) return;
    this.doc.transact(() => {
      for (const [id, patch] of patches) this.patchEntity(this.yClips, id, patch, CLIP_DEFAULTS);
    }, this.origin);
  }

  /**
   * A clip the step placed may have come back to frames where someone else has put a clip since.
   * It gives way and goes to a free track, as a clip pasted where there is no room does.
   *
   * Only where the step made two clips meet that were not together before. Two that shared frames
   * in the project the step gives back are what it is there to give back: for someone who works
   * alone those are the only clips an undo can bring together, and every undo returns exactly
   * what there was. Two that shared frames just before the step are none of its business either.
   *
   * And two clips that both came back are another matter when they came back as they were: whole,
   * or with a change of rate (`rateStep`). A change of rate can round two very short clips onto
   * one frame, and taking the step the other way has to give exactly that again. The same rounding
   * is at work when what the step put back had to be brought to another rate (`fromOtherRate`): a
   * clip of one frame that begins where the next one does is how the change of rate itself would
   * have left the two.
   */
  private makeRoom(
    step: UndoStep,
    filed: UndoStep,
    written: StepWrites,
    fromOtherRate: boolean,
    rateStep: boolean,
  ): void {
    const placed = (id: ID): boolean => {
      const fields = written.clips.get(id);
      return fields === true || !!(fields?.has('start') || fields?.has('duration') || fields?.has('trackId'));
    };
    const whole = (id: ID): boolean => written.clips.get(id) === true;
    const given = step.meta.get(STEP_SHARED) as ReadonlySet<string>;
    const before = filed.meta.get(STEP_SHARED) as ReadonlySet<string>;
    // Each sequence the step wrote a clip of is gone through by itself: a clip gives way to a
    // track of the sequence it is in.
    const touched = new Set<ID>();
    for (const id of written.clips.keys()) {
      const seq = this.clipSeq.get(id);
      if (seq !== undefined) touched.add(seq);
    }
    const edits: Edit[] = [];
    for (const seq of touched) {
      const view = viewOf(this.project, seq);
      const moving: ID[] = [];
      for (const [a, b] of overlappingPairs(view)) {
        if (!placed(a.id) && !placed(b.id)) continue;
        if (placed(a.id) && placed(b.id) && (rateStep || (whole(a.id) && whole(b.id)))) continue;
        if (fromOtherRate && roundedTogether(a, b)) continue;
        const pair = pairOf(a, b);
        if (!given.has(pair) && !before.has(pair)) moving.push(placed(b.id) ? b.id : a.id);
      }
      edits.push(...separateClips(view, moving));
    }
    if (!edits.length) return;
    this.gaveWay = edits.flatMap((e) => {
      if (e.op !== 'updateClip') return [];
      const { trackId } = this.project.sequences[this.clipSeq.get(e.id)!].clips[e.id];
      return [{ id: e.id, from: trackId }];
    });
    this.doc.transact(() => {
      for (const e of edits) this.apply(e, null);
    }, this.origin);
  }

  private writeEntity(
    map: Y.Map<Y.Map<unknown>>,
    entity: Record<string, unknown>,
    skipDefaults?: Record<string, unknown>,
  ): void {
    const m = new Y.Map<unknown>();
    const field = (name: string): unknown => entity[name];
    let layout = BASE_SCHEMA;
    for (const [k, v] of Object.entries(entity)) {
      if (k === 'id' || v === undefined) continue;
      if (skipDefaults && k in skipDefaults && deepEqual(skipDefaults[k], v)) continue;
      layout = Math.max(layout, this.layoutOf(map, k, v, field));
      m.set(k, k === 'text' ? titleWritten(v) : v);
    }
    this.sayLayout(layout);
    // Only now is anything of it in the document, behind what `sayLayout` has written.
    map.set(entity.id as string, m);
  }

  /** Write these settings of the project, whether they change or not. */
  private writeSettings(settings: { [K in keyof ProjectSettings]?: unknown }): void {
    const field = (name: string): unknown =>
      (settings as Record<string, unknown>)[name] ?? this.ySettings.get(name);
    for (const [k, v] of Object.entries(settings)) {
      if (v === undefined) continue;
      this.sayLayout(this.layoutOf(this.ySettings, k, v, field));
      this.ySettings.set(k, v);
    }
  }

  /** Whether a track is inside a compound clip, or was: the map keeps the key of a deleted entry. */
  private readonly wasInside = (trackId: ID): boolean => this.ySeqTracks._map.has(trackId);

  /**
   * The layout it takes to read `value`, under the key `key` of an entry of `map` or of the settings
   * (see `layoutOf` in `schema.ts`). `field` gives the other fields of the same entry.
   */
  private layoutOf(
    map: Y.Map<unknown> | Y.Map<Y.Map<unknown>>,
    key: string,
    value: unknown,
    field: Around['field'],
  ): number {
    const name = this.layoutMaps.get(map);
    if (!name) return BASE_SCHEMA;
    return layoutOf(name, key, value, { field, inside: this.wasInside });
  }

  /**
   * Have the document say that it is written in `layout` or a newer one, before something is written
   * that takes that layout to read (`layoutOf`). Code from before it is then kept from the document,
   * and nobody else is: an edit says the number it needs and no higher one. Code that knows nothing of
   * compound clips would take them apart: the tracks inside, and the clips on them, which it takes for
   * lost. Code that knows nothing of settings with keys of their own would show and copy a clip
   * without them, and write settings that nobody sees. What the later layouts have, code from before
   * them would show or play as something else, and write back that way.
   *
   * What says so is no part of the undo step it is written in, and stays when the step is undone. It
   * is never lowered.
   *
   * It is written before the thing it speaks of, in the same transaction. Whoever receives a
   * document change by change, the server among them, may be missing an earlier one, and then places
   * what it can: of one client's changes everything up to the first that builds on what is missing,
   * and nothing after it. So nothing this client writes is ever placed ahead of the number it needs.
   *
   * Where the document says so already, every session that writes such a thing puts one value under
   * the number that builds on it (`standBehind`). What the session writes after that is only placed
   * by a receiver that has the number, too. A session that has seen to a lower number this way does it
   * again for a higher one: who has the lower may not have the higher yet.
   *
   * Two things no session can see to. Of two numbers that two people say at the same moment, neither
   * having heard of the other's, one is left, and that can be the lower. And whoever cannot place the
   * higher number yet loses the lower one that it replaces. The server, which goes by the number, puts
   * back the one that was lost (`Room.keepSchema` there).
   *
   * Returns whether the document says so now. It does not when somebody who knew of the number has
   * put a lower one in its place: a server from before this layout does that every time, and would go
   * on for as long as it is answered. It also lets code from before the layout write to the document,
   * so a setting is then written in a way that such code reads (`patchNested`). For a value that code
   * from before cannot read in any way there is no such thing, and it is written as it is. Whoever had
   * not heard of the number when they wrote a lower one, as two people do at the same moment, is
   * answered.
   */
  private sayLayout(layout: number): boolean {
    if (layout <= BASE_SCHEMA) return true;
    const { said } = this;
    const { clientID } = this.doc;
    const schema = this.yMeta.get('schema');
    if (typeof schema === 'number' && schema >= layout) {
      if (said?.id.client !== clientID || said.layout < layout) {
        const id = this.standBehind(this.yMeta, 'schema');
        this.said = id && { id, layout: schema };
      }
      return true;
    }
    if (said) {
      // What comes right after a value and builds on it was written in its place by somebody who had
      // it: a lower number, unless it still stands there and is not.
      const mine = Y.getItem(this.doc.store, said.id);
      const next = mine instanceof Y.Item ? mine.right : null;
      const stands = next !== null && next === this.yMeta._map.get('schema');
      const raised = stands && typeof schema === 'number' && schema >= said.layout;
      if (next && !raised && Y.compareIDs(next.origin, said.id)) this.unheard.add(next.id.client);
    }
    const lower = this.yMeta._map.get('schema');
    if (lower && this.unheard.has(lower.id.client)) return false;
    this.yMeta.set('schema', layout);
    this.said = { id: (this.yMeta._map.get('schema') as Y.Item).id, layout };
    return true;
  }

  /**
   * Have what this client writes from here on build on the value that stands under `key`, without
   * writing another in its place.
   *
   * Another one, the same again, would take the first away. And of a change that a receiver cannot
   * place yet, what it takes away goes at once: the receiver would be left with no value at all.
   * So the value is written in front of the one that stands, as when somebody else had written it at
   * the same moment and lost to it: it is deleted as it is placed, and nothing else is changed.
   * Returns the id it was written under.
   */
  private standBehind(map: Y.Map<unknown>, key: string): Y.ID | null {
    const now = map._map.get(key);
    if (!now) return null;
    const { clientID, store } = this.doc;
    const id = Y.createID(clientID, Y.getState(store, clientID));
    this.doc.transact((tr) => {
      const { left } = now;
      const again = new Y.ContentAny([map.get(key)]);
      new Y.Item(id, left, left && left.lastId, now, now.id, map, key, again).integrate(tr, 0);
    });
    return id;
  }

  /**
   * Write a track of the main timeline. Its map holds no word of which sequence it is in: the
   * tracks in this map are the main timeline's, and each is stored as it always was.
   */
  private writeTrack(track: Track): void {
    this.writeEntity(this.yTracks, withoutSeq(track), TRACK_DEFAULTS);
  }

  /**
   * Write a track inside the compound clip `seq`. Its map says which sequence it is in, and that
   * is written here and nowhere else: a track stays in the sequence it was made in.
   */
  private writeInnerTrack(track: Track, seq: ID): void {
    this.writeEntity(this.ySeqTracks, { ...withoutSeq(track), seq }, TRACK_DEFAULTS);
  }

  /**
   * Write the entry of a compound clip. One that is there keeps its map, and with it everything
   * that hangs on it. The document says first that it is of the layout that has them (`sayLayout`).
   */
  private writeSequence({ id, name, createdAt }: SequenceInfo): void {
    // The main timeline is not a sequence anyone adds.
    if (id === MAIN) return;
    if (this.ySequences.get(id) instanceof Y.Map) this.patchEntity(this.ySequences, id, { name, createdAt });
    else this.writeEntity(this.ySequences, { id, name, createdAt });
  }

  /**
   * Whether the main timeline has the track `id`, as the document stands in the middle of an edit:
   * an entry that reads as a track, as when the snapshot is made. Anything else under the id (it
   * takes someone writing to the document by hand) leaves a track inside a compound clip that has
   * the same id the one that is shown, and the one that an edit is for.
   */
  private hasMainTrack(id: ID): boolean {
    const entry = this.yTracks.get(id);
    return entry instanceof Y.Map && readTrack(id, entry.toJSON()) !== null;
  }

  /** Whether the track `id` is one inside a compound clip, by the same rule: the main timeline has none of that id. */
  private shownInside(id: ID): boolean {
    return this.ySeqTracks.get(id) instanceof Y.Map && !this.hasMainTrack(id);
  }

  /** Whether the document has the entry of the compound clip `seq`, as it stands in the middle of an edit. */
  private hasSequence(seq: ID): boolean {
    return seq !== MAIN && isSafeId(seq) && this.ySequences.get(seq) instanceof Y.Map;
  }

  /**
   * What an edit writes that gives the clip `id` another ramp or another speed: the ramp, the speed
   * and the length, also those of the three that stay as they are. Null when it gives it neither.
   *
   * Of two such edits made at the same moment one then stands whole: the document gives every key
   * that both have written to the same one of them. Were only that written which changes, a clip
   * could end on the ramp of the one at the length that the other's speed gave it. Where the clip
   * starts and where in its media it begins are left out. Somebody who moves it or trims its head at
   * the same moment keeps what they have done.
   */
  private newClock(id: ID, patch: Partial<Clip>): Partial<Clip> | null {
    const map = this.yClips.get(id);
    if (!(map instanceof Y.Map)) return null;
    const is = (key: 'ramp' | 'speed' | 'duration'): unknown =>
      map.has(key) ? map.get(key) : (CLIP_DEFAULTS as Record<string, unknown>)[key];
    const { ramp = is('ramp'), speed = is('speed'), duration = is('duration') } = patch;
    if (deepEqual(ramp, is('ramp')) && deepEqual(speed, is('speed'))) return null;
    return { ramp, speed, duration } as Partial<Clip>;
  }

  /**
   * Write the fields of `patch` that differ from what the entity holds, and those in `always`. Of a
   * nested value only the settings that differ are written.
   */
  private patchEntity(
    map: Y.Map<Y.Map<unknown>>,
    id: ID,
    patch: Record<string, unknown>,
    defaults?: Record<string, unknown>,
    always?: ReadonlySet<string>,
    retiming: Retiming | null = null,
  ): void {
    const m = map.get(id);
    // What is under the id may be anything, written by hand: only an entity has fields to patch.
    if (!(m instanceof Y.Map)) return;
    const field = (name: string): unknown =>
      patch[name] !== undefined ? patch[name] : m.has(name) ? m.get(name) : defaults?.[name];
    // Compare against the live Y.Map (not the snapshot) so several edits to one entity inside a
    // single transaction compose correctly.
    for (const [k, v] of Object.entries(patch)) {
      if (k === 'id' || v === undefined) continue;
      if (isNested(k)) {
        if (retiming && map === this.yClips) this.takeAcross(id, k, v, retiming);
        this.patchNested(map, m, k, v);
        continue;
      }
      const cur = m.has(k) ? m.get(k) : defaults?.[k];
      if (!always?.has(k) && deepEqual(cur, v)) continue;
      this.sayLayout(this.layoutOf(map, k, v, field));
      m.set(k, v);
    }
  }

  /**
   * Have the nested value `field` of `m`, the map of an entity of `map`, read as `value`: write the
   * settings that differ, each under its own key. What it holds is taken from the document as it
   * stands in the middle of an edit, for the same reason as in `patchEntity`.
   */
  private patchNested(map: Y.Map<Y.Map<unknown>>, m: ValueMap, field: string, value: unknown): void {
    const flat = m.toJSON();
    const read = FIELD_READERS[field] as Reader;
    if (field === 'text') value = titleWritten(value);
    let writes = settingWrites(flat, field, value, read);
    for (const [key, v] of writes.set) this.sayLayout(this.layoutOf(map, key, v, (name) => m.get(name)));
    // Code from before there were own keys may be writing here too, and must not miss any of it.
    if (Array.from(writes.set.keys()).some(isOwnKey) && !this.sayLayout(SETTINGS_SCHEMA))
      writes = settingWrites(flat, field, value, read, true);
    for (const key of writes.drop) m.delete(key);
    for (const [key, v] of writes.set) m.set(key, v);
  }

  /**
   * Before an edit that comes with a new frame rate has its say on a nested value of a clip, what
   * the document holds of it is taken to that rate, each value under the key it stands under. The
   * edit has all of it at the new rate and finds nothing left to write then, unless it changes
   * something besides. Were only that written which reads differently, a value that another lies over
   * would be left at the old rate: whoever takes back the length they gave the animation of a title
   * would get the one from before as a number of frames that was meant for other frames.
   */
  private takeAcross(id: ID, field: string, value: unknown, { k, across }: Retiming): void {
    const name = `${field} ${id}`;
    if (across.has(name)) return;
    across.add(name);
    // The way of a hidden area is set anew there. It is written once: an undo of whoever made it goes from
    // their value to the one that stands in its place, and must not find another in between.
    const areas = field === 'keyframes' ? (value as Clip['keyframes']) : null;
    this.nestedAtRate(id, k, (key) => fieldOf(key) === field, areas);
  }

  /**
   * The keyframes of the clip `c`, which is at the frame rate `from`, `at` the present one, with the areas
   * hidden in it on their pictures. Null when nothing is hidden in it.
   */
  private areasAtRate(c: Clip, at: Partial<Clip>, from: Fps): Clip['keyframes'] | null {
    if (!c.effects.some(isHiding)) return null;
    const { project } = this;
    const then = { ...project, settings: { ...project.settings, ...from } };
    return areasKept(then, c, { ...c, ...at }, project);
  }

  /**
   * Take what the map of a clip holds inside nested values to a frame rate `k` times the one it is
   * at, each value under the key it stands under, also one that another lies over. `pick` says which.
   * `areas` are the keyframes of the clip there: those of the areas hidden in it are taken from them.
   */
  private nestedAtRate(
    id: ID,
    k: number,
    pick: (key: string, value: unknown) => boolean,
    areas: Clip['keyframes'] | null = null,
  ): void {
    const m = this.yClips.get(id);
    if (!(m instanceof Y.Map)) return;
    const hidden = areas ? (this.allClips.get(id)?.effects.filter(isHiding) ?? []) : [];
    const area = (path: string): Keyframe[] | undefined =>
      hidden.some((e) => path.startsWith(`fx:${e.id}:`)) ? areas?.[path] : undefined;
    for (const [key, value] of Object.entries(m.toJSON())) {
      if (value === null || !isNested(fieldOf(key)) || !pick(key, value)) continue;
      const held = heldAtRate(key, value, k);
      if (!held) continue;
      if (hidden.length && key === 'keyframes') {
        const all = Object.entries(held.then as Clip['keyframes']);
        const over = (path: string): boolean => m.has(`kf.${path}`);
        held.then = Object.fromEntries(all.map(([path, kfs]) => [path, (!over(path) && area(path)) || kfs]));
      } else if (hidden.length && fieldOf(key) === 'keyframes')
        held.then = area(key.slice(key.indexOf('.') + 1)) ?? held.then;
      if (deepEqual(held.now, held.then)) continue;
      this.sayLayout(this.layoutOf(this.yClips, key, held.then, (name) => m.get(name)));
      m.set(key, key === 'text' ? titleWritten(held.then) : held.then);
    }
  }

  /**
   * `retiming` is there when the commit changes the frame rate. Where its clips are is then written
   * whether the numbers change or not. Two people who change the rate at the same moment both
   * write every clip, and one of them wins each clip whole; and the undo step holds the place of
   * every clip, so taking the change back never has to guess which numbers it had left alone.
   */
  private apply(e: Edit, retiming: Retiming | null): void {
    switch (e.op) {
      case 'settings': {
        const { fpsNum, fpsDen, ...rest } = e.patch;
        const changed = Object.entries(rest).filter(([k, v]) => !deepEqual(this.ySettings.get(k), v));
        this.writeSettings(Object.fromEntries(changed));
        // The frame rate is one value under two keys. A change writes both, so that of two people
        // who change it at the same moment one wins it whole.
        const rate = {
          fpsNum: fpsNum ?? this.ySettings.get('fpsNum'),
          fpsDen: fpsDen ?? this.ySettings.get('fpsDen'),
        };
        if (Object.entries(rate).some(([k, v]) => v !== this.ySettings.get(k))) this.writeSettings(rate);
        break;
      }
      case 'addAsset':
        this.writeEntity(this.yAssets, e.asset as unknown as Record<string, unknown>);
        break;
      case 'updateAsset':
        this.patchEntity(this.yAssets, e.id, e.patch);
        break;
      case 'removeAsset':
        this.yAssets.delete(e.id);
        break;
      case 'addFolder':
        this.yFolders.set(e.folder.id, e.folder);
        break;
      case 'updateFolder': {
        const cur = this.yFolders.get(e.id);
        if (isObj(cur)) this.yFolders.set(e.id, { ...cur, ...e.patch });
        break;
      }
      case 'removeFolder':
        this.yFolders.delete(e.id);
        break;
      case 'addTrack': {
        // A track that names no sequence is one of the main timeline. An id is one track: where
        // the main timeline has it, it stays there, and anywhere else gives it up.
        const seq = e.track.seq ?? MAIN;
        const inner = this.ySeqTracks.get(e.track.id);
        if (seq === MAIN) {
          if (inner) this.ySeqTracks.delete(e.track.id);
          this.writeTrack(e.track);
          break;
        }
        if (this.hasMainTrack(e.track.id)) break;
        if (inner && !(inner instanceof Y.Map && inner.get('seq') === seq))
          this.ySeqTracks.delete(e.track.id);
        // A track for a compound clip that is not there (yet) is not written: it would be shown
        // nowhere, and turn up with whatever is on it when a sequence of that id came along.
        if (this.hasSequence(seq)) this.writeInnerTrack(e.track, seq);
        break;
      }
      case 'updateTrack':
        // A track stays in the sequence it was made in.
        this.patchEntity(
          this.shownInside(e.id) ? this.ySeqTracks : this.yTracks,
          e.id,
          withoutSeq(e.patch),
          TRACK_DEFAULTS,
        );
        break;
      case 'removeTrack':
        this.yTracks.delete(e.id);
        this.ySeqTracks.delete(e.id);
        break;
      case 'addClip':
        this.writeEntity(this.yClips, e.clip as unknown as Record<string, unknown>, CLIP_DEFAULTS);
        break;
      case 'updateClip': {
        const clock = retiming ? null : this.newClock(e.id, e.patch);
        this.patchEntity(
          this.yClips,
          e.id,
          { ...e.patch, ...clock },
          CLIP_DEFAULTS,
          retiming ? PLACEMENT : clock ? NEW_CLOCK : undefined,
          retiming,
        );
        break;
      }
      case 'removeClip':
        this.yClips.delete(e.id);
        break;
      case 'setMarker':
        this.yMarkers.set(e.marker.id, e.marker);
        break;
      case 'removeMarker':
        this.yMarkers.delete(e.id);
        break;
      case 'addSequence':
        this.writeSequence(e.sequence);
        break;
      case 'updateSequence':
        // A name is all there is to change of it.
        if (e.id !== MAIN) this.patchEntity(this.ySequences, e.id, { name: e.patch.name });
        break;
      case 'removeSequence': {
        if (!this.hasSequence(e.id)) break;
        // Its tracks and the clips on them go with it. The clips elsewhere that show it stay, and
        // show nothing. A track whose id the main timeline has is not one of its tracks, and the
        // clips on that are the main timeline's.
        const tracks = new Set<ID>();
        this.ySeqTracks.forEach((track, id) => {
          if (track instanceof Y.Map && track.get('seq') === e.id) tracks.add(id);
        });
        const inside = new Set(Array.from(tracks).filter((id) => !this.hasMainTrack(id)));
        const clips: ID[] = [];
        // The clips are gone through only when a track is left to look for: an edit list that
        // removes the tracks and the clips of a compound clip itself, and then its entry, does
        // not go through every clip of the project once more for each compound clip it removes.
        if (inside.size) {
          this.yClips.forEach((clip, id) => {
            if (!(clip instanceof Y.Map)) return;
            const trackId = clip.get('trackId');
            if (typeof trackId === 'string' && inside.has(trackId)) clips.push(id);
          });
        }
        for (const id of clips) this.yClips.delete(id);
        for (const id of tracks) this.ySeqTracks.delete(id);
        this.ySequences.delete(e.id);
        break;
      }
    }
  }
}

/** The fields of a track, or of a patch to one, without the sequence the track is in. */
function withoutSeq(fields: Partial<Track>): Record<string, unknown> {
  const { seq: _, ...rest } = fields;
  return rest;
}

/**
 * Apply edits to a plain snapshot. Used for drag previews and in tests; mirrors `ProjectStore.apply`.
 *
 * Ids are the document's, so an edit finds its clip or its track in whichever sequence has it,
 * looking first in the one the project shows. A new track goes to the sequence it names, a clip to
 * the sequence of its track, and a clip that is given a track of another sequence moves there; so
 * does one whose track is added after it, whichever of the two an edit list names first.
 * Markers are the main timeline's. A track that names a sequence the project does not have is not
 * shown anywhere, and a clip whose track is not found stays with the sequence it is in (a new one:
 * with the sequence the project shows).
 *
 * The result shows the sequence the project showed, or the main timeline when the edits removed
 * that one. Its records are those of that sequence in `sequences`, the same objects, and a
 * sequence that no edit touched is the object it was.
 */
export function applyEdits(project: Project, edits: Edit[]): Project {
  if (!edits.length) return project;
  let { settings, assets, folders } = project;
  const own = <T>(src: Readonly<Record<ID, T>>, original: Readonly<Record<ID, T>>): Record<ID, T> =>
    src === original ? { ...src } : (src as Record<ID, T>);

  type Records = Pick<Sequence, 'tracks' | 'clips' | 'markers'>;
  const before = everySequence(project);
  let all = before as Record<ID, Sequence>;
  /** The objects made here, which can be written to. Any other is copied before it is changed. */
  const mine = new Set<object>();
  const sequences = (): Record<ID, Sequence> => {
    if (!mine.has(all)) mine.add((all = { ...all }));
    return all;
  };
  const has = (seq: ID): boolean => Object.hasOwn(all, seq);
  /** A record of the sequence `seq`, which the project has, to write to. */
  const record = <K extends keyof Records>(seq: ID, key: K): Record<ID, Records[K][ID]> => {
    let s = sequences()[seq];
    if (!mine.has(s)) mine.add((s = all[seq] = { ...s }));
    let entries = s[key] as Record<ID, Records[K][ID]>;
    if (!mine.has(entries)) {
      mine.add((entries = { ...entries }));
      (s as Records)[key] = entries as Records[K];
    }
    return entries;
  };
  /** The sequence that has the track or the clip `id`: the one the project shows, if that has it. */
  const holder = (key: 'tracks' | 'clips', id: ID): ID | null => {
    if (has(project.seq) && Object.hasOwn(all[project.seq][key], id)) return project.seq;
    for (const seq of Object.keys(all)) {
      if (seq !== project.seq && Object.hasOwn(all[seq][key], id)) return seq;
    }
    return null;
  };

  for (const e of edits) {
    switch (e.op) {
      case 'settings':
        settings = { ...settings, ...e.patch };
        break;
      case 'addAsset':
        assets = own(assets, project.assets);
        (assets as Record<ID, Asset>)[e.asset.id] = e.asset;
        break;
      case 'updateAsset':
        if (assets[e.id]) {
          assets = own(assets, project.assets);
          (assets as Record<ID, Asset>)[e.id] = { ...assets[e.id], ...e.patch };
        }
        break;
      case 'removeAsset':
        assets = own(assets, project.assets);
        delete (assets as Record<ID, Asset>)[e.id];
        break;
      case 'addFolder':
        folders = own(folders, project.folders);
        (folders as Record<ID, Folder>)[e.folder.id] = e.folder;
        break;
      case 'updateFolder':
        if (folders[e.id]) {
          folders = own(folders, project.folders);
          (folders as Record<ID, Folder>)[e.id] = { ...folders[e.id], ...e.patch };
        }
        break;
      case 'removeFolder':
        folders = own(folders, project.folders);
        delete (folders as Record<ID, Folder>)[e.id];
        break;
      case 'addTrack': {
        // A track that names no sequence is one of the main timeline, as in the document.
        const seq = e.track.seq ?? MAIN;
        // An id is one track. Where another sequence has it already, the main timeline keeps it
        // and any other gives it up.
        const was = holder('tracks', e.track.id);
        if (was === MAIN && seq !== MAIN) break;
        if (was !== null && was !== seq) delete record(was, 'tracks')[e.track.id];
        if (!has(seq)) break;
        record(seq, 'tracks')[e.track.id] = e.track.seq === seq ? e.track : { ...e.track, seq };
        // A clip is in the sequence of its track. The clips that were put on this track before it
        // was there, and those it brings along from another sequence, are in this one from now on.
        for (const other of Object.keys(all)) {
          if (other === seq) continue;
          for (const c of Object.values(all[other].clips)) {
            if (c.trackId !== e.track.id) continue;
            delete record(other, 'clips')[c.id];
            record(seq, 'clips')[c.id] = c;
          }
        }
        break;
      }
      case 'updateTrack': {
        const seq = holder('tracks', e.id);
        if (seq === null) break;
        const tracks = record(seq, 'tracks');
        // A track stays in the sequence it was made in.
        tracks[e.id] = { ...tracks[e.id], ...e.patch, seq: tracks[e.id].seq };
        break;
      }
      case 'removeTrack': {
        const seq = holder('tracks', e.id);
        if (seq !== null) delete record(seq, 'tracks')[e.id];
        break;
      }
      case 'addClip': {
        const was = holder('clips', e.clip.id);
        const seq = holder('tracks', e.clip.trackId) ?? was ?? (has(project.seq) ? project.seq : null);
        if (was !== null && was !== seq) delete record(was, 'clips')[e.clip.id];
        if (seq !== null) record(seq, 'clips')[e.clip.id] = e.clip;
        break;
      }
      case 'updateClip': {
        const seq = holder('clips', e.id);
        if (seq === null) break;
        const was = all[seq].clips[e.id];
        const clip = { ...was, ...e.patch };
        const to = clip.trackId === was.trackId ? seq : (holder('tracks', clip.trackId) ?? seq);
        if (to !== seq) delete record(seq, 'clips')[e.id];
        record(to, 'clips')[e.id] = clip;
        break;
      }
      case 'removeClip': {
        const seq = holder('clips', e.id);
        if (seq !== null) delete record(seq, 'clips')[e.id];
        break;
      }
      case 'setMarker':
        record(MAIN, 'markers')[e.marker.id] = e.marker;
        break;
      case 'removeMarker':
        if (Object.hasOwn(all[MAIN].markers, e.id)) delete record(MAIN, 'markers')[e.id];
        break;
      case 'addSequence': {
        // The main timeline is not a sequence anyone adds. One that is added again keeps what it has.
        const { id, name, createdAt } = e.sequence;
        if (id === MAIN) break;
        const was = has(id) ? all[id] : null;
        const made: Sequence = {
          id,
          name,
          createdAt,
          tracks: was?.tracks ?? {},
          clips: was?.clips ?? {},
          markers: was?.markers ?? NO_MARKERS,
        };
        sequences()[id] = made;
        mine.add(made);
        break;
      }
      case 'updateSequence':
        if (e.id !== MAIN && has(e.id) && e.patch.name !== undefined) {
          sequences()[e.id] = { ...all[e.id], name: e.patch.name };
          mine.add(all[e.id]);
        }
        break;
      case 'removeSequence':
        // Its tracks and clips go with it. The clips elsewhere that show it stay, and show nothing.
        if (e.id !== MAIN && has(e.id)) delete sequences()[e.id];
        break;
    }
  }

  let seq = project.seq;
  if (!has(seq) && Object.hasOwn(before, seq)) seq = MAIN;
  // A project that shows a sequence it does not have keeps the records it came with.
  const shown: Records = has(seq) ? all[seq] : project;
  return {
    settings,
    assets,
    folders,
    tracks: shown.tracks,
    clips: shown.clips,
    markers: shown.markers,
    sequences: all,
    seq,
  };
}

/**
 * The word a project file says it is one with. A file that holds compound clips, or anything newer,
 * says another: a build from before there were any goes by the word alone, would open the file
 * without a word and show the compound clips empty. This way it says that it cannot open it. Every
 * build since then goes by the number as well (`fileSchema`).
 */
const FILE_FORMAT = 'tandem-project';
const LATER_FILE_FORMAT = 'tandem-project-2';

/**
 * Serialise a project to a portable JSON file, whichever of its sequences it shows.
 *
 * The main timeline is written in the layout every version of the file has had: which sequence a
 * track is in is not written, nor that a clip shows none. A project without compound clips is so
 * exactly the text it always was. The compound clips, when there are any, follow under `sequences`,
 * each with its name, its tracks and its clips, and the file then says that it is of the layout
 * that has them, in its number and in its word (`LATER_FILE_FORMAT`). So does one in which a
 * clip shows a compound clip that is gone, and one that holds something a build from before would
 * lose or show as something else, a clip on a blurred copy of itself for one: every build that does
 * not read it says so and opens nothing (`fileSchema`).
 */
export function serializeProject(project: Project): string {
  const { sequences: _, seq: __, ...main } = rootOf(project);
  const tracks = mapRecord(main.tracks, trackInFile);
  const clips = clipsInFile(main.clips);
  const schema = fileSchema(project);
  const format = schema > BASE_SCHEMA ? LATER_FILE_FORMAT : FILE_FORMAT;
  const inside = Object.entries(everySequence(project)).filter(([id]) => id !== MAIN);
  const settings = settingsSet(main.settings);
  if (!inside.length)
    return JSON.stringify({ format, schema, project: { ...main, settings, tracks, clips } }, null, 0);
  const sequences = Object.fromEntries(
    inside.map(([id, s]) => [
      id,
      {
        name: s.name,
        createdAt: s.createdAt,
        tracks: mapRecord(s.tracks, trackInFile),
        clips: clipsInFile(s.clips),
      },
    ]),
  );
  // In one order of keys, whichever sequence the project shows and however it was put together.
  const { assets, folders, markers } = main;
  const file = { settings, assets, tracks, clips, folders, markers, sequences };
  return JSON.stringify({ format, schema, project: file }, null, 0);
}

/**
 * The clips of a sequence as a file holds them, an ordinary clip without the fields that say it
 * shows no sequence, that nothing was done against its shaking, and that its sound is as in its file.
 *
 * Saving writes every clip of the project. The fields are not taken off the copy but set to undefined,
 * which JSON leaves out: V8 copies an object whole in one move, and one with a field left out
 * (`{ seqId, ...rest }`) field by field, which made this take longer than writing the text.
 */
function clipsInFile(record: Readonly<Record<ID, Clip>>): Record<ID, object> {
  const clips: Record<ID, object> = {};
  for (const id of Object.keys(record)) {
    const clip = record[id];
    clips[id] = {
      ...clip,
      seqId: clip.seqId ?? undefined,
      steady: clip.steady ?? undefined,
      clearVoice: clip.clearVoice || undefined,
      text: titleWritten(clip.text),
    };
  }
  return clips;
}

/**
 * A title as it is written to the document and to a file: as it always was, unless its words are shown
 * as they are spoken. One that says nothing of them is read as having the neutral settings.
 */
function titleWritten(text: unknown): unknown {
  if (!isObj(text) || text.words !== null || !deepEqual(text.spoken, DEFAULT_TEXT.spoken)) return text;
  const { spoken: _, words: __, ...rest } = text;
  return rest;
}

/** A track as a file holds it: without its sequence, and without what nobody has set (`TRACK_DEFAULTS`). */
function trackInFile(track: Track): object {
  const { speech, duck, volumeKeys } = track;
  return {
    ...track,
    seq: undefined,
    speech: speech || undefined,
    duck: duck ?? undefined,
    volumeKeys: volumeKeys ?? undefined,
  };
}

/** The settings that every project from before them is without, and is read as having its default for. */
const LEFT_OUT = ['masterVolume', 'limiter', 'ceiling', 'loudnessTarget'] as const;

/**
 * The settings of a project as they are written whole, to a file or a new document: without those of
 * `LEFT_OUT` that nobody has set.
 */
function settingsSet(settings: ProjectSettings): { [K in keyof ProjectSettings]?: unknown } {
  const out: { [K in keyof ProjectSettings]?: unknown } = { ...settings };
  for (const key of LEFT_OUT) if (settings[key] === DEFAULT_SETTINGS[key]) out[key] = undefined;
  return out;
}

function mapRecord<T>(record: Readonly<Record<ID, T>>, f: (entity: T) => object): Record<ID, object> {
  const out: Record<ID, object> = {};
  for (const [id, entity] of Object.entries(record)) out[id] = f(entity);
  return out;
}

/** Whether a file says that it is of a layout newer than this code knows. */
const isNewerFile = (data: Record<string, unknown>): boolean =>
  typeof data.schema === 'number' && data.schema > FILE_SCHEMA;

/**
 * Read a project file of any layout this code knows: a project showing its main timeline, or null for
 * what is no project file. A file of a layout newer than that is not read in part: null as well
 * (`whyNotRead` tells the two apart). There are files with compound clips that have the word of those
 * without.
 *
 * What is malformed is repaired or left out as it is when read from a document. In a file, a clip
 * whose track is missing can never get it back, so each sequence keeps the clips that are on its
 * own tracks and no others. An id is one track and one clip: the main timeline keeps its own, and
 * of two compound clips that claim one the first does.
 */
export function parseProjectFile(text: string): Project | null {
  try {
    const data: unknown = JSON.parse(text);
    if (!isObj(data) || (data.format !== FILE_FORMAT && data.format !== LATER_FILE_FORMAT)) return null;
    if (!isObj(data.project) || isNewerFile(data)) return null;
    const p = data.project;
    const tracks = readRecord(p.tracks, readTrack);
    const main = projectOf({
      settings: readSettings(p.settings),
      assets: readRecord(p.assets, readAsset),
      tracks,
      clips: clipsWithTrack(readRecord(p.clips, readClip), tracks),
      folders: readRecord(p.folders, readFolder),
      markers: readRecord(p.markers, readMarker),
    });
    if (!isObj(p.sequences)) return main;
    const sequences: Record<ID, Sequence> = { ...main.sequences };
    const trackIds = new Set(Object.keys(main.tracks));
    const clipIds = new Set(Object.keys(main.clips));
    for (const [id, json] of Object.entries(p.sequences)) {
      const info = readSequence(id, json);
      if (!info || !isObj(json)) continue;
      const inner: Record<ID, Track> = {};
      for (const t of Object.values(readRecord(json.tracks, (tid, track) => readTrack(tid, track, id)))) {
        if (trackIds.has(t.id)) continue;
        trackIds.add(t.id);
        inner[t.id] = t;
      }
      const clips: Record<ID, Clip> = {};
      for (const c of Object.values(readRecord(json.clips, readClip))) {
        if (!Object.hasOwn(inner, c.trackId) || clipIds.has(c.id)) continue;
        clipIds.add(c.id);
        clips[c.id] = c;
      }
      sequences[id] = { ...info, tracks: inner, clips, markers: NO_MARKERS };
    }
    return Object.keys(sequences).length > 1 ? { ...main, sequences } : main;
  } catch {
    return null;
  }
}

/** What to tell the person who opened a file that `parseProjectFile` does not read. */
export function whyNotRead(text: string): string {
  try {
    const data: unknown = JSON.parse(text);
    // A later layout may come with a word of its own again.
    if (isObj(data) && String(data.format).startsWith(FILE_FORMAT) && isNewerFile(data)) {
      return 'This file was made by a newer version of Tandem. Reload the page to get it, then open the file again.';
    }
  } catch {
    // Not even JSON.
  }
  return 'That is not a Tandem project file.';
}
