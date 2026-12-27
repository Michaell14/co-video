import { newId } from './ids';
import type {
  Asset,
  Clip,
  ClipType,
  Grade,
  ID,
  Marker,
  Mask,
  Project,
  ProjectSettings,
  Sequence,
  ShapeProps,
  Steady,
  TextProps,
  Track,
  TrackCompressor,
  TrackDuck,
  TrackEQ,
  TrackKind,
} from './types';

/**
 * The newest layout of the shared document that this code reads. What there is of each, and which one
 * a value takes, is in `schema.ts`. An edit says no more than it needs, so a document can be of any
 * layout up to this one.
 */
export const SCHEMA_VERSION = 5;
/**
 * The layout a new project is written in, and a file. Nothing that such a project holds needs
 * more, so code that only knows this layout reads it whole.
 */
export const BASE_SCHEMA = 1;
/**
 * The layout that has settings with keys of their own (see `settings.ts`), and compound clips. These
 * were layout 2 before there were such keys, and take this one since.
 */
export const SETTINGS_SCHEMA = 3;
/**
 * The newest layout of a project file that this code reads (see `fileSchema`). From 4 on the numbers
 * of files are those of the document. A file has every value whole, so that settings can have keys
 * of their own is nothing to it, and no file says 3.
 */
export const FILE_SCHEMA = SCHEMA_VERSION;

/** The id of the main timeline among the sequences of a project. No other sequence can have it. */
export const MAIN = 'main';
/** What the main timeline is called where sequences are listed by name. */
export const MAIN_NAME = 'Main timeline';
/**
 * How many compound clips deep a timeline goes at most: a compound clip on the main timeline
 * that holds one that holds one that holds one.
 */
export const MAX_NEST = 4;
/** The colour of a compound clip on the timeline, unless it has a label colour. */
export const COMPOUND_COLOR = '#84cc16';

export const DEFAULT_SETTINGS: ProjectSettings = {
  name: 'Untitled project',
  width: 1920,
  height: 1080,
  fpsNum: 30,
  fpsDen: 1,
  sampleRate: 48000,
  background: '#000000',
  colorMode: 'sdr',
  toneMap: 'none',
  peakNits: 1000,
  refWhiteNits: 203,
  // The sound of every project from before these goes by them as well: at full level, with nothing
  // above -1 dBTP let through.
  masterVolume: 0,
  limiter: true,
  ceiling: -1,
  loudnessTarget: 'youtube',
};

export const DEFAULT_TRACK_HEIGHT: Record<TrackKind, number> = { video: 64, audio: 52 };

/**
 * The neutral equaliser, compressor and grade are more than what a new one starts with. The document
 * holds the settings of one that somebody has changed, and every other setting of it is read from
 * here. To change a value here changes how finished projects look and sound. A better starting point
 * belongs to whoever makes a new one.
 */
export const DEFAULT_EQ: TrackEQ = {
  enabled: false,
  low: 0,
  mid: 0,
  high: 0,
  lowFreq: 120,
  midFreq: 1200,
  highFreq: 8000,
};

export const DEFAULT_COMPRESSOR: TrackCompressor = {
  enabled: false,
  threshold: -18,
  ratio: 3,
  attack: 0.01,
  release: 0.2,
  knee: 6,
  makeup: 0,
};

export const DEFAULT_DUCK: TrackDuck = { enabled: false, amount: -12, down: 0.3, up: 0.6 };

/**
 * The fields of a track that are not written while nobody has set them, in a document or a file.
 * Tracks from before there were such fields have none of them, and a track nobody has given one
 * is written the way it always was.
 */
export const TRACK_DEFAULTS = { speech: false, duck: null, volumeKeys: null } satisfies Partial<Track>;

/**
 * A new track of the sequence `seq`. An edit that adds a track to the timeline someone is working
 * on makes it with `trackFor`, which knows which sequence that is.
 */
export function makeTrack(kind: TrackKind, order: number, name?: string, seq: ID = MAIN): Track {
  return {
    id: newId(),
    kind,
    name: name ?? '',
    order,
    muted: false,
    solo: false,
    locked: false,
    hidden: false,
    height: DEFAULT_TRACK_HEIGHT[kind],
    volume: 0,
    pan: 0,
    eq: null,
    compressor: null,
    ...TRACK_DEFAULTS,
    seq,
  };
}

export const IDENTITY_CURVE: [number, number][] = [
  [0, 0],
  [1, 1],
];

export const FLAT_CURVE: [number, number][] = [
  [0, 0.5],
  [1, 0.5],
];

/** What a setting nobody has changed is, in every project there is (see `DEFAULT_EQ`). */
export const DEFAULT_GRADE: Grade = {
  enabled: true,
  exposure: 0,
  contrast: 0,
  pivot: 0.435,
  saturation: 1,
  vibrance: 0,
  temperature: 0,
  tint: 0,
  highlights: 0,
  shadows: 0,
  whites: 0,
  blacks: 0,
  hue: 0,
  lift: [0, 0, 0, 0],
  gamma: [0, 0, 0, 0],
  gain: [0, 0, 0, 0],
  offset: [0, 0, 0, 0],
  curves: { m: IDENTITY_CURVE, r: IDENTITY_CURVE, g: IDENTITY_CURVE, b: IDENTITY_CURVE },
  hueSat: FLAT_CURVE,
  hueHue: FLAT_CURVE,
  lumSat: FLAT_CURVE,
  zones: { black: 0, shadow: 0, mid: 0, light: 0, highlight: 0, specular: 0 },
  lutId: null,
  lutIntensity: 1,
};

export const DEFAULT_MASK: Mask = {
  type: 'ellipse',
  x: 0.5,
  y: 0.5,
  w: 0.6,
  h: 0.6,
  rotation: 0,
  feather: 0.05,
  radius: 0,
  invert: false,
};

/** With no path there is nothing to take out: only what `steadyClip` makes has one. */
export const DEFAULT_STEADY: Steady = { enabled: true, strength: 1, zoom: 1, path: '', of: '' };

export const DEFAULT_TEXT: TextProps = {
  content: 'Your text here',
  font: 'Inter',
  size: 0.09,
  weight: 700,
  italic: false,
  uppercase: false,
  color: '#ffffff',
  align: 'center',
  lineHeight: 1.15,
  letterSpacing: 0,
  grow: 'middle',
  boxWidth: null,
  fitted: null,
  gradient: { enabled: false, from: '#ffffff', to: '#8ab4ff', angle: 90 },
  stroke: { enabled: false, color: '#000000', width: 0.08 },
  shadow: { enabled: false, color: '#000000', blur: 0.15, x: 0, y: 0.06, opacity: 0.6 },
  bg: { enabled: false, color: '#000000', opacity: 0.6, padX: 0.35, padY: 0.18, radius: 0.2 },
  animIn: { type: 'none', duration: 15 },
  animOut: { type: 'none', duration: 15 },
  spoken: { style: 'together', color: '#ffd60a' },
  words: null,
};

export const DEFAULT_SHAPE: ShapeProps = {
  kind: 'rect',
  w: 0.3,
  h: 0.3,
  fill: '#4f8cff',
  fillEnabled: true,
  gradient: { enabled: false, from: '#4f8cff', to: '#a855f7', angle: 45 },
  stroke: '#ffffff',
  strokeWidth: 0,
  radius: 0,
  sides: 5,
};

/** Slowest and fastest speed of a point of a speed ramp. One constant speed has a wider range. */
export const RAMP_MIN = 0.1;
export const RAMP_MAX = 10;
/** Most points a ramp holds. */
export const RAMP_POINTS = 32;
/** Least seconds of media between two points of a ramp: no ease takes less than a ten-thousandth of a second. */
export const RAMP_GAP = 1e-3;
/**
 * Furthest second of media, either way, that a point of a ramp or the in point of a clip on a ramp
 * can stand on. Inside it the ramp's clock is finite and resolves a sample; nothing is that long.
 */
export const RAMP_MEDIA = 1e6;

/** The strength Clear voice begins with when somebody switches it on. */
export const DEFAULT_CLEAR_VOICE = 50;

/** Every field of a clip, with neutral values. Clips read from the doc are layered on top of this. */
export const CLIP_DEFAULTS: Omit<Clip, 'id' | 'trackId' | 'type'> = {
  assetId: null,
  start: 0,
  duration: 1,
  sourceIn: 0,
  speed: 1,
  ramp: null,
  keepPitch: null,
  reverse: false,
  freeze: false,
  name: '',
  label: null,
  enabled: true,
  linkId: null,
  seqId: null,
  x: 0,
  y: 0,
  scaleX: 1,
  scaleY: 1,
  rotation: 0,
  anchorX: 0.5,
  anchorY: 0.5,
  opacity: 1,
  blend: 'normal',
  fit: 'contain',
  flipH: false,
  flipV: false,
  cropL: 0,
  cropT: 0,
  cropR: 0,
  cropB: 0,
  volume: 0,
  pan: 0,
  fadeIn: 0,
  fadeOut: 0,
  audioMuted: false,
  clearVoice: 0,
  effects: [],
  grade: null,
  mask: null,
  steady: null,
  keyframes: {},
  transIn: null,
  transOut: null,
  text: null,
  shape: null,
};

export function makeClip(type: ClipType, trackId: string, init: Partial<Clip> = {}): Clip {
  return { ...CLIP_DEFAULTS, id: newId(), trackId, type, ...init };
}

export const ASSET_DEFAULTS: Omit<Asset, 'id' | 'name' | 'kind'> = {
  size: 0,
  mime: '',
  duration: 0,
  width: 0,
  height: 0,
  fps: 0,
  rotation: 0,
  hasVideo: false,
  hasAudio: false,
  audioChannels: 0,
  audioSampleRate: 0,
  videoCodec: null,
  audioCodec: null,
  color: null,
  hdr: false,
  inputColorSpace: 'auto',
  folderId: null,
  createdAt: 0,
  createdBy: '',
  thumb: null,
  uploaded: false,
};

/** The main timeline as the entry it has among the sequences of a project. */
export const mainSequence = (
  tracks: Sequence['tracks'],
  clips: Sequence['clips'],
  markers: Readonly<Record<ID, Marker>>,
): Sequence => ({ id: MAIN, name: MAIN_NAME, createdAt: 0, tracks, clips, markers });

/** A project with nothing in it, showing its main timeline. */
export function emptyProject(settings: Partial<ProjectSettings> = {}): Project {
  const main = mainSequence({}, {}, {});
  return {
    settings: { ...DEFAULT_SETTINGS, ...settings },
    assets: {},
    folders: {},
    tracks: main.tracks,
    clips: main.clips,
    markers: main.markers,
    sequences: { [MAIN]: main },
    seq: MAIN,
  };
}

/** A fresh project gets two video tracks and two audio tracks, like every NLE since the dawn of time. */
export function starterTracks(): Track[] {
  return [makeTrack('video', 0), makeTrack('video', 1), makeTrack('audio', 0), makeTrack('audio', 1)];
}

/** Colours used for clip chips on the timeline, per type. */
export const CLIP_TYPE_COLORS: Record<ClipType, string> = {
  video: '#3b82f6',
  image: '#8b5cf6',
  audio: '#10b981',
  text: '#f59e0b',
  shape: '#ec4899',
  solid: '#64748b',
  adjustment: '#14b8a6',
};

export const LABEL_COLORS = [
  '#3b82f6',
  '#8b5cf6',
  '#ec4899',
  '#ef4444',
  '#f97316',
  '#f59e0b',
  '#84cc16',
  '#10b981',
  '#14b8a6',
  '#06b6d4',
  '#64748b',
];

export const MARKER_COLORS = ['#f59e0b', '#ef4444', '#10b981', '#3b82f6', '#a855f7', '#ec4899', '#e5e7eb'];

/** Whether a clip type draws pixels. */
export const isVisual = (type: ClipType): boolean => type !== 'audio';

/** Whether a clip type is backed by time-based source media. */
export const hasSourceTime = (type: ClipType): boolean => type === 'video' || type === 'audio';
