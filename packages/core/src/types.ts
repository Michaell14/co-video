/**
 * The Tandem project model.
 *
 * Everything in here is plain, immutable JSON. The collaborative source of truth is a Yjs document
 * (see `store.ts`); these types describe the read-only snapshot that the renderer and the UI consume.
 *
 * Conventions
 *  - Timeline positions and durations are integer FRAMES in the sequence timebase.
 *  - Source media offsets are SECONDS (media has its own timebase).
 *  - Spatial values are resolution independent: positions are fractions of the frame size,
 *    text sizes are fractions of the frame height. A project can be re-targeted from 1080p to 8K
 *    without touching a single clip.
 */

export type ID = string;

// ───────────────────────────────────────────────────────────────── settings ──

export type ColorMode = 'sdr' | 'hdr-pq' | 'hdr-hlg';
export type ToneMapOp = 'none' | 'reinhard' | 'hable' | 'aces' | 'bt2390';

export interface ProjectSettings {
  name: string;
  width: number;
  height: number;
  fpsNum: number;
  fpsDen: number;
  sampleRate: number;
  background: string;
  /** Output / mastering colour space of the timeline. */
  colorMode: ColorMode;
  /** Operator used whenever HDR working values must be shown or delivered on an SDR target. */
  toneMap: ToneMapOp;
  /** Mastering display peak luminance for HDR deliveries (nits). */
  peakNits: number;
  /** Luminance of working-space 1.0 ("diffuse white") in HDR modes (nits). BT.2408 recommends 203. */
  refWhiteNits: number;
  /** The fader of the whole project, in dB (see `masterChain.ts`). */
  masterVolume: number;
  /** Whether the sound of the whole project is kept below `ceiling`. */
  limiter: boolean;
  /** The highest true peak the limiter lets through, in dB under full level (dBTP). */
  ceiling: number;
  /** What the loudness of the project is held against: the id of an entry of `LOUDNESS_TARGETS`. */
  loudnessTarget: string;
}

// ─────────────────────────────────────────────────────────────────── assets ──

export type AssetKind = 'video' | 'audio' | 'image' | 'lut';

export type InputColorSpace =
  | 'auto'
  | 'srgb'
  | 'rec709'
  | 'display-p3'
  | 'rec2020-pq'
  | 'rec2020-hlg'
  | 'linear'
  | 'slog3'
  | 'logc3'
  | 'vlog';

export interface AssetColorInfo {
  primaries: string | null;
  transfer: string | null;
  matrix: string | null;
  fullRange: boolean | null;
}

export interface Asset {
  id: ID;
  name: string;
  kind: AssetKind;
  size: number;
  mime: string;
  /** Seconds. 0 for stills. Of a file that was cut off, what it would last if it were whole. */
  duration: number;
  /**
   * Of a file that was cut off: how many seconds of its picture, and of its sound, are in it. What
   * comes after that is missing. Absent where nothing is known to be.
   */
  videoEnds?: number;
  audioEnds?: number;
  width: number;
  height: number;
  fps: number;
  rotation: number;
  hasVideo: boolean;
  hasAudio: boolean;
  audioChannels: number;
  audioSampleRate: number;
  videoCodec: string | null;
  audioCodec: string | null;
  color: AssetColorInfo | null;
  hdr: boolean;
  inputColorSpace: InputColorSpace;
  folderId: ID | null;
  /**
   * When it came into the pool, in milliseconds. The files of one import count down from the first
   * that was chosen, one by one, which keeps them in the order they were chosen in below it.
   */
  createdAt: number;
  createdBy: string;
  /** When the file says it was made, in milliseconds. Absent when it does not say. */
  recordedAt?: number;
  /** Tiny poster frame (data URL) so collaborators get an instant placeholder. */
  thumb: string | null;
  /** True once the full media file is available from the collaboration server. */
  uploaded: boolean;
  /**
   * A part of the file cannot be read on the computer of whoever brought it, so it does not get to the
   * server: nobody waits for it. Absent where that is not known.
   */
  partUnread?: boolean;
  /** The beats of the song in it, once somebody had them marked. */
  beats?: Beats;
}

/** Where the beats of a song are, as they were found by listening or put right by hand. */
export interface Beats {
  /** When each comes, in whole milliseconds of the file, one after the other. */
  at: number[];
  /** Which of them begin a bar, by their places in `at`. Empty where nobody knows. */
  ones: number[];
}

export interface Folder {
  id: ID;
  name: string;
  parentId: ID | null;
}

// ─────────────────────────────────────────────────────────────────── tracks ──

export type TrackKind = 'video' | 'audio';

export interface TrackEQ {
  enabled: boolean;
  /** Gains in dB for low shelf / peaking mid / high shelf. */
  low: number;
  mid: number;
  high: number;
  lowFreq: number;
  midFreq: number;
  highFreq: number;
}

export interface TrackCompressor {
  enabled: boolean;
  threshold: number;
  ratio: number;
  attack: number;
  release: number;
  knee: number;
  makeup: number;
}

/** How a track goes down while somebody speaks on the tracks marked as speech (see `ducking.ts`). */
export interface TrackDuck {
  enabled: boolean;
  /** Decibels it goes down by: never above 0. */
  amount: number;
  /** Seconds it takes to go down, before the first word. */
  down: number;
  /** Seconds it takes to come back, after the last word. */
  up: number;
}

/**
 * A point of the volume line of a track. The time is in seconds of the sequence and not in frames,
 * unlike every other time on the timeline: a change of the frame rate leaves the line where it is.
 */
export interface TrackKey {
  /** Seconds. */
  t: number;
  /** dB */
  v: number;
  /** The way from this point to the next. */
  e: Easing;
}

export interface Track {
  id: ID;
  kind: TrackKind;
  name: string;
  /** Sort key. Video: higher renders on top. Audio: lower is listed first. */
  order: number;
  muted: boolean;
  solo: boolean;
  locked: boolean;
  hidden: boolean;
  height: number;
  /** dB */
  volume: number;
  /** -1 … 1 */
  pan: number;
  eq: TrackEQ | null;
  compressor: TrackCompressor | null;
  /** Somebody speaks on this track: the tracks that duck go by it. */
  speech: boolean;
  duck: TrackDuck | null;
  /** The volume of the track over time, in order of time. With points here, `volume` is not heard. */
  volumeKeys: TrackKey[] | null;
  /**
   * The sequence the track belongs to: `MAIN` for a track of the main timeline. It is settled when
   * the track is made and never changes. The document does not hold it for a main track.
   */
  seq: ID;
}

// ──────────────────────────────────────────────────────────────────── clips ──

export type ClipType = 'video' | 'audio' | 'image' | 'text' | 'shape' | 'solid' | 'adjustment';

export type BlendMode =
  | 'normal'
  | 'multiply'
  | 'screen'
  | 'overlay'
  | 'darken'
  | 'lighten'
  | 'color-dodge'
  | 'color-burn'
  | 'hard-light'
  | 'soft-light'
  | 'difference'
  | 'exclusion'
  | 'add'
  | 'subtract'
  | 'hue'
  | 'saturation'
  | 'color'
  | 'luminosity';

/** `blur` is `contain` on a blurred copy of the picture that fills the frame. */
export type FitMode = 'contain' | 'cover' | 'stretch' | 'none' | 'blur';

export type ParamValue = number | boolean | string | number[];

export interface EffectInstance {
  id: ID;
  type: string;
  enabled: boolean;
  params: Record<string, ParamValue>;
}

export type Easing =
  'linear' | 'hold' | 'ease' | 'easeIn' | 'easeOut' | 'easeInOut' | [number, number, number, number];

export interface Keyframe {
  /** Frame offset from the clip's start. */
  t: number;
  v: number;
  /** Interpolation used from this keyframe to the next. */
  e: Easing;
}

export interface Transition {
  type: string;
  /** Frames. */
  duration: number;
  params: Record<string, ParamValue>;
}

export type CurvePoint = [number, number];

/** [red, green, blue, master] */
export type Wheel = [number, number, number, number];

export interface GradeZones {
  /** Exposure offsets in stops per tonal zone, darkest → brightest. */
  black: number;
  shadow: number;
  mid: number;
  light: number;
  highlight: number;
  specular: number;
}

export interface Grade {
  enabled: boolean;
  exposure: number;
  contrast: number;
  pivot: number;
  saturation: number;
  vibrance: number;
  temperature: number;
  tint: number;
  highlights: number;
  shadows: number;
  whites: number;
  blacks: number;
  hue: number;
  lift: Wheel;
  gamma: Wheel;
  gain: Wheel;
  offset: Wheel;
  curves: { m: CurvePoint[]; r: CurvePoint[]; g: CurvePoint[]; b: CurvePoint[] };
  /** Hue (x, 0…1) versus saturation multiplier (y, 0…2 mapped to 0…1 with 0.5 = unchanged). */
  hueSat: CurvePoint[];
  /** Hue (x) versus hue shift (y, 0.5 = unchanged, ±0.5 = ±180°). */
  hueHue: CurvePoint[];
  /** Luma (x) versus saturation multiplier (y, 0.5 = unchanged). */
  lumSat: CurvePoint[];
  zones: GradeZones;
  /** Asset id of a `.cube` LUT applied after the grade. */
  lutId: ID | null;
  lutIntensity: number;
}

export interface Mask {
  type: 'rect' | 'ellipse';
  /** Centre, in layer space (0…1). */
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
  feather: number;
  radius: number;
  invert: boolean;
}

export interface TextAnimation {
  type: string;
  /** Frames. */
  duration: number;
}

/**
 * How the words of a title are shown while they are spoken: all of them together and none apart, or
 * the one being said in a colour of its own, in a box, or each only from when it is said on.
 */
export type SpokenStyle = 'together' | 'light' | 'box' | 'one';

/** A word of a title and the frame it begins at, counted from the start of the clip. */
export type TimedWord = [at: number, word: string];

export interface TextProps {
  content: string;
  font: string;
  /** Font size as a fraction of the frame height. */
  size: number;
  weight: number;
  italic: boolean;
  uppercase: boolean;
  color: string;
  align: 'left' | 'center' | 'right';
  lineHeight: number;
  /** In em. */
  letterSpacing: number;
  /**
   * What of the text stands at the clip's `y`: its middle, or the lower edge of its last line, so
   * that more lines grow upwards.
   */
  grow: 'middle' | 'up';
  /** Wrap width as a fraction of the frame width. `null` sizes to content. */
  boxWidth: number | null;
  /**
   * What a change of the frame's shape has made of the title, so that the next change can start from
   * what it was: the width and height of the frame it was made for, its size, `x` and `y` there, and
   * the same three as they were left. `null` when none has. See `titles.ts` of the engine.
   */
  fitted: number[] | null;
  gradient: { enabled: boolean; from: string; to: string; angle: number };
  stroke: { enabled: boolean; color: string; width: number };
  shadow: { enabled: boolean; color: string; blur: number; x: number; y: number; opacity: number };
  bg: { enabled: boolean; color: string; opacity: number; padX: number; padY: number; radius: number };
  animIn: TextAnimation;
  animOut: TextAnimation;
  /** How the words are shown while they are spoken, and the colour the one being said has, or its box. */
  spoken: { style: SpokenStyle; color: string };
  /**
   * When each word begins, or `null` where nobody knows: they are then spread over the clip by their
   * length. It need not fit the text: somebody may have changed that since (see `spoken.ts`).
   */
  words: TimedWord[] | null;
}

export type ShapeKind = 'rect' | 'ellipse' | 'triangle' | 'star' | 'polygon' | 'line' | 'arrow';

export interface ShapeProps {
  kind: ShapeKind;
  /** Size as fractions of the frame width / height. */
  w: number;
  h: number;
  fill: string;
  fillEnabled: boolean;
  gradient: { enabled: boolean; from: string; to: string; angle: number };
  stroke: string;
  strokeWidth: number;
  radius: number;
  sides: number;
}

/**
 * How the shaking is taken out of the picture of a clip. What the camera did is found out by the engine
 * and kept here, for the stretch of the file that the clip shows and a little more: see `steady.ts`.
 */
export interface Steady {
  enabled: boolean;
  /** 0 … 1: how much of the shaking is taken out. */
  strength: number;
  /** How much larger the picture is drawn at full strength, so that its moving edges are not seen. */
  zoom: number;
  /** What each frame of the file has to be moved by at full strength, packed (`packSteady`). */
  path: string;
  /** The file it was found in (`steadyMark`): in another one it says nothing. */
  of: string;
}

/** A point of a speed ramp: at second `m` of the clip's media (the axis of `sourceIn`) the speed is `v`. */
export interface RampPoint {
  m: number;
  v: number;
}

export interface Clip {
  id: ID;
  trackId: ID;
  type: ClipType;
  assetId: ID | null;
  /** Timeline position, frames. */
  start: number;
  /** Timeline length, frames. */
  duration: number;
  /** Offset into the source media of the earliest source sample this clip uses, seconds. */
  sourceIn: number;
  /** The clip's one speed while `ramp` is null. While it is not, the speed the clip returns to. */
  speed: number;
  /**
   * Speed that varies over the clip's media, in ascending order of `m`: it eases from point to point
   * and holds the outermost speed beyond them. Null: one speed (`speed`). Points belong to the media,
   * not to the clip, so a trim, a split or a slip leaves them alone.
   */
  ramp: RampPoint[] | null;
  /** Sound keeps its pitch at another speed. Null: never set, and plays as off. */
  keepPitch: boolean | null;
  reverse: boolean;
  /** Hold the frame at `sourceIn` for the whole clip (a freeze frame). Video clips only. */
  freeze: boolean;
  name: string;
  /** Label colour (hex) or null for the type default. */
  label: string | null;
  enabled: boolean;
  /** Clips sharing a linkId move / trim / select together (e.g. a video and its audio). */
  linkId: ID | null;
  /**
   * The sequence this clip shows in place of media, which makes it a compound clip: its picture
   * when the type is `video`, its sound when the type is `audio`. Null for every other clip.
   */
  seqId: ID | null;

  // Visual ──────────────────────────────────────────────────────────────────
  /** Position offset from frame centre, fractions of frame width / height. */
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
  /** Degrees, clockwise. */
  rotation: number;
  anchorX: number;
  anchorY: number;
  /** 0 … 1 */
  opacity: number;
  blend: BlendMode;
  fit: FitMode;
  flipH: boolean;
  flipV: boolean;
  cropL: number;
  cropT: number;
  cropR: number;
  cropB: number;

  // Audio ───────────────────────────────────────────────────────────────────
  /** dB */
  volume: number;
  pan: number;
  /** Frames. */
  fadeIn: number;
  fadeOut: number;
  audioMuted: boolean;
  /**
   * Clear voice: how much of the steady noise and the hum under a voice is taken out, 0 to 100. 0 is
   * the sound of the file as it is. It is a matter of files: the sound of a compound clip goes by
   * what the clips inside it say.
   */
  clearVoice: number;

  // Stacks ──────────────────────────────────────────────────────────────────
  effects: EffectInstance[];
  grade: Grade | null;
  mask: Mask | null;
  steady: Steady | null;
  keyframes: Record<string, Keyframe[]>;
  /**
   * How the clip comes in over the cut to the clip before it. On a sound it is a crossfade, whatever
   * its type is, and is heard while another clip touches this one there (see `crossfade.ts`).
   */
  transIn: Transition | null;
  transOut: Transition | null;

  // Generators ──────────────────────────────────────────────────────────────
  text: TextProps | null;
  shape: ShapeProps | null;
}

// ─────────────────────────────────────────────────────── markers & comments ──

export interface Marker {
  id: ID;
  frame: number;
  name: string;
  color: string;
  note: string;
}

export interface CommentReply {
  id: ID;
  text: string;
  authorId: string;
  authorName: string;
  authorColor: string;
  createdAt: number;
}

export interface Comment {
  id: ID;
  frame: number;
  text: string;
  authorId: string;
  authorName: string;
  authorColor: string;
  createdAt: number;
  resolved: boolean;
  /** Optional pin position on the viewer, 0…1. */
  x: number | null;
  y: number | null;
  replies: CommentReply[];
}

// ──────────────────────────────────────────────────────────────── sequences ──

/** What a sequence is called and when it was made. */
export interface SequenceInfo {
  id: ID;
  name: string;
  createdAt: number;
}

/**
 * A timeline: its tracks, the clips on them and its markers. The main timeline is the sequence
 * `MAIN`; every other sequence is the contents of a compound clip.
 */
export interface Sequence extends SequenceInfo {
  tracks: Readonly<Record<ID, Track>>;
  clips: Readonly<Record<ID, Clip>>;
  markers: Readonly<Record<ID, Marker>>;
}

// ────────────────────────────────────────────────────────────────── project ──

/**
 * A project as seen from one of its sequences: `tracks`, `clips` and `markers` are those of the
 * sequence `seq`, and `sequences` holds every sequence there is, that one included.
 *
 * Code that builds a changed copy by hand (`{ ...p, clips }`) leaves `sequences[seq]` as it was.
 * So for the sequence a project shows, the records at the top are the ones that count; see
 * `sequences.ts`, whose functions all read a project that way.
 */
export interface Project {
  settings: ProjectSettings;
  assets: Readonly<Record<ID, Asset>>;
  folders: Readonly<Record<ID, Folder>>;
  tracks: Readonly<Record<ID, Track>>;
  clips: Readonly<Record<ID, Clip>>;
  markers: Readonly<Record<ID, Marker>>;
  /** Every sequence of the project, the main timeline among them. */
  sequences: Readonly<Record<ID, Sequence>>;
  /** The sequence this project shows. */
  seq: ID;
}

/** Atomic edits. Every mutation of a project is expressed as a list of these. */
export type Edit =
  | { op: 'settings'; patch: Partial<ProjectSettings> }
  | { op: 'addAsset'; asset: Asset }
  | { op: 'updateAsset'; id: ID; patch: Partial<Asset> }
  | { op: 'removeAsset'; id: ID }
  | { op: 'addFolder'; folder: Folder }
  | { op: 'updateFolder'; id: ID; patch: Partial<Folder> }
  | { op: 'removeFolder'; id: ID }
  | { op: 'addTrack'; track: Track }
  | { op: 'updateTrack'; id: ID; patch: Partial<Track> }
  | { op: 'removeTrack'; id: ID }
  | { op: 'addClip'; clip: Clip }
  | { op: 'updateClip'; id: ID; patch: Partial<Clip> }
  | { op: 'removeClip'; id: ID }
  | { op: 'setMarker'; marker: Marker }
  | { op: 'removeMarker'; id: ID }
  | { op: 'addSequence'; sequence: SequenceInfo }
  | { op: 'updateSequence'; id: ID; patch: { name?: string } }
  | { op: 'removeSequence'; id: ID };
