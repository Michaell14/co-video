/**
 * Export: render the project deterministically, frame by frame, and encode it with WebCodecs.
 *
 * Nothing here is real-time. Every frame waits for exactly the right decoded pictures, so an export
 * is identical whether the machine is fast or slow. Audio is rendered offline through the same mixer
 * graph the preview uses and interleaved with the picture in short chunks to keep memory flat.
 *
 * Media that is missing or will not decode does not stop an export, but it never passes in silence:
 * every clip affected is named in the result's `warnings`, and `checkExportMedia` finds the missing
 * ones before any frame is rendered.
 *
 * An export is of the main timeline, with everything the compound clips on it show. A project that
 * shows the timeline of an opened compound clip exports the same file as the project it is a view
 * of; only `renderStill` draws the timeline it is handed.
 */
import {
  AudioBufferSource,
  BufferTarget,
  CanvasSource,
  MkvOutputFormat,
  MovOutputFormat,
  Mp4OutputFormat,
  OggOutputFormat,
  Output,
  StreamTarget,
  VideoSample,
  VideoSampleSource,
  WavOutputFormat,
  WebMOutputFormat,
  canEncodeAudio,
  canEncodeVideo,
  type AudioCodec,
  type OutputFormat,
  type VideoCodec,
  type VideoEncodingAdditionalOptions,
} from 'mediabunny';
import {
  audioPlan,
  clearVoiceFiles,
  clipEnd,
  innerFrameAt,
  instanceState,
  isCompound,
  isHdrMode,
  MAIN,
  MAX_NEST,
  outermostAt,
  resolveFrame,
  rootOf,
  sequenceEnd,
  speechFiles,
  viewOf,
  type Clip,
  type ID,
  type Project,
} from '@tandem/core';
import { AudioRuns, hasAudibleAudio, renderAudioChunk, type AudioProblem } from './audio/graph';
import { Mastering } from './audio/mastered';
import { SpeechFinder } from './audio/speech';
import { GIF_SECONDS, GifMaker, gifClock, gifLooks, gifLooksBetween, gifSign } from './gif/maker';
import { Compositor } from './gl/compositor';
import { MediaLibrary, type MediaResolver } from './media/library';
import { Patience } from './media/patience';
import { SourceManager, type SourceFault, type SourceProblem } from './media/sources';
import { pageTurn } from './turn';

export type ExportContainer = 'mp4' | 'mov' | 'webm' | 'mkv' | 'gif' | SoundContainer;
/** The files that hold the sound alone. */
export type SoundContainer = 'm4a' | 'opus' | 'wav';
export type ExportDynamicRange = 'sdr' | 'pq' | 'hlg';

export interface ExportSettings {
  container: ExportContainer;
  videoCodec: VideoCodec;
  audioCodec: AudioCodec;
  width: number;
  height: number;
  fpsNum: number;
  fpsDen: number;
  /** Bits per second. An encoder takes whole bits only: both are rounded to the nearest. */
  videoBitrate: number;
  audioBitrate: number;
  /** Frames in the project timebase; out is exclusive. Null exports the whole sequence. */
  range: { in: number; out: number } | null;
  includeVideo: boolean;
  includeAudio: boolean;
  dynamicRange: ExportDynamicRange;
  keyFrameInterval: number;
  hardwareAcceleration: 'no-preference' | 'prefer-hardware' | 'prefer-software';
}

export interface ExportProgress {
  /**
   * `saving` is only met when the export is written to a file that was picked: the finished file
   * is being put in place, and from this report on the export can no longer be cancelled.
   */
  phase: 'preparing' | 'rendering' | 'finalizing' | 'saving' | 'done';
  /**
   * While it is `preparing` and first listens to files for where somebody speaks in them, because a
   * track goes down for that: how far that is, from 0 to 1. Not set at any other time.
   */
  listening?: number;
  /**
   * While it is `preparing` and first looks through the film for the colours of a GIF: how far that
   * is, from 0 to 1. Not set at any other time.
   */
  colours?: number;
  /** How far the export is, out of `totalFrames`. Without picture: the frames whose sound is mixed. */
  frame: number;
  totalFrames: number;
  /** Rendered frames per second (rolling). */
  speed: number;
  etaSeconds: number;
  elapsedSeconds: number;
}

/** Why a compound clip draws nothing, or not all that is in it. */
export type CompoundFault = 'missing' | 'loop' | 'deep' | 'many';

/** Why a clip with Clear voice still has its noise, or some of it, although its sound is all there. */
export type NoiseFault = 'noise' | 'no-pause';

/**
 * A clip whose media could not be rendered as it should be, or a compound clip that shows nothing,
 * or nothing in some part of it. An export does not stop for it: the clip is left out (or shown
 * with the nearest frame there is) and the caller is told.
 */
export interface ExportWarning {
  /**
   * The clip at fault, or for a clip inside a compound clip the clip of the main timeline that
   * shows it or lets it be heard (through however many compound clips): always a clip of the
   * timeline exported.
   */
  clipId: string;
  /** The asset at fault: the clip's media, or the LUT of its grade. Empty for the part `compound`. */
  assetId: string;
  /**
   * What the clip needed from the asset. `compound` is no asset's trouble: the clip is a compound
   * clip that draws nothing, or has one inside it, however deep, that draws nothing.
   */
  part: 'video' | 'image' | 'audio' | 'lut' | 'compound';
  /**
   * `missing`: the file is neither on this device nor on the server. `unreadable`: it is there but
   * could not be opened (damaged, not media, refused by the server). `unreachable`: it is on the
   * server, and the server could not be reached. `undecodable`: it opens, and this browser cannot
   * decode what is in it. `timeout`: a frame did not arrive in time and a neighbouring one was used.
   * `decode-error`: some of it, or all of it, would not decode.
   *
   * Of a `compound`, why it draws nothing: see `instanceState`. `missing`: the project does not have
   * the contents it shows. `loop`: it lies inside itself. `deep`: it lies deeper than compound clips
   * are shown. `many`: more is nested in one frame than is drawn (`FRAME_LIMIT`), and some of what is
   * in it is left out. That is only met while rendering: the pre-flight does not look for it.
   *
   * Of a clip with Clear voice whose sound is there (see `leavesNoise`). `noise`: what its noise is like
   * could not be found out, and all of it is still there. `no-pause`: nobody is ever quiet in the file,
   * so its noise was guessed, and less of it is gone. Both are only known once it was listened to.
   */
  reason: SourceFault | CompoundFault | NoiseFault;
  /**
   * Project frame at which the problem starts. For a file that is missing or will not open, in a
   * pre-flight check and in an export alike: where the clip enters the range, or where a clip
   * inside a compound clip first comes to be shown or heard in it.
   */
  frame: number;
  /** For the person exporting: one sentence naming the file, or for a `compound` what is wrong and what to do. */
  message: string;
  /**
   * Of a `decode-error`, how much of its sound or its picture the clip is without. `stretch`: a
   * part, with what follows it in its place. `rest`: everything from `frame` on. `all`, of sound
   * only: all of it. Of sound that is `unreachable`, `stretch` when the server was lost while the
   * file was being read.
   */
  lost?: AudioProblem['lost'];
  /** Of a `decode-error`: the file was cut off, and what the clip should show or play next is not in it. */
  cut?: true;
  /**
   * Of a `decode-error`, what the decoder said, where it said anything: the name and the message
   * of its error in one line, for the person to read out or pass on. See `describeCause`.
   */
  cause?: string;
}

/** Whether `w` is about noise that Clear voice has left: nothing is missing from the export for it. */
export const leavesNoise = ({ reason }: ExportWarning): boolean =>
  reason === 'noise' || reason === 'no-pause';

export interface ExportResult {
  blob: Blob | null;
  mimeType: string;
  extension: string;
  frames: number;
  seconds: number;
  /** Where the time went, in seconds: waiting for decoded frames, compositing, encoding, audio. */
  timings: { decode: number; render: number; encode: number; audio: number };
  /**
   * Every clip whose media was missing or failed, and every compound clip that showed nothing or had
   * one inside it that did, once per clip and kind of problem. Empty for a clean export.
   */
  warnings: ExportWarning[];
}

export class ExportCancelled extends Error {
  constructor() {
    super('Export cancelled');
    this.name = 'ExportCancelled';
  }
}

/**
 * A lost context draws nothing and reads back blank frames without raising an error anywhere, so
 * every frame taken from the compositor is followed by this check.
 */
function assertContext(compositor: Compositor): void {
  if (compositor.glx.contextLost) {
    throw new Error(
      'The graphics context was lost while rendering. Close other GPU-heavy tabs or lower the resolution, then try again.',
    );
  }
}

/** How mediabunny writes a file of this kind. A GIF is not one of its own: that is made in `gif/`. */
export function outputFormatFor(container: Exclude<ExportContainer, 'gif'>): OutputFormat {
  switch (container) {
    case 'mov':
      return new MovOutputFormat({ fastStart: false });
    case 'webm':
      return new WebMOutputFormat();
    case 'mkv':
      return new MkvOutputFormat();
    case 'm4a':
      // Small enough to be held until its end, and it plays on a website as soon as it begins to come.
      return new Mp4OutputFormat({ fastStart: 'in-memory' });
    case 'opus':
      return new OggOutputFormat();
    case 'wav':
      return new WavOutputFormat();
    default:
      return new Mp4OutputFormat({ fastStart: false });
  }
}

export const CONTAINER_LABELS: Record<ExportContainer, string> = {
  mp4: 'MP4',
  mov: 'QuickTime (MOV)',
  webm: 'WebM',
  mkv: 'Matroska (MKV)',
  gif: 'GIF',
  m4a: 'M4A',
  opus: 'Opus',
  wav: 'WAV',
};

/** What each file of the sound alone is written with, and what such a file is called by its type. */
const SOUND_FILES: Record<SoundContainer, { codec: AudioCodec; type: string }> = {
  m4a: { codec: 'aac', type: 'audio/mp4' },
  opus: { codec: 'opus', type: 'audio/ogg' },
  wav: { codec: 'pcm-s16', type: 'audio/wav' },
};

/** Whether a file of this kind has the sound alone in it. */
export const isSoundFile = (container: ExportContainer): container is SoundContainer =>
  container in SOUND_FILES;

/** The type of a finished file, as a browser asks for it where the file is to be put. */
export const fileTypeOf = (container: ExportContainer): string =>
  isSoundFile(container)
    ? SOUND_FILES[container].type
    : container === 'gif'
      ? 'image/gif'
      : outputFormatFor(container).mimeType;

export const VIDEO_CODEC_LABELS: Record<string, string> = {
  avc: 'H.264 (AVC)',
  hevc: 'H.265 (HEVC)',
  vp9: 'VP9',
  av1: 'AV1',
  vp8: 'VP8',
};

export const AUDIO_CODEC_LABELS: Record<string, string> = {
  aac: 'AAC',
  opus: 'Opus',
  mp3: 'MP3',
  vorbis: 'Vorbis',
  flac: 'FLAC',
  'pcm-s16': 'PCM 16-bit',
  'pcm-s24': 'PCM 24-bit',
  'pcm-f32': 'PCM 32-bit float',
};

/**
 * The levels of the codecs an HDR picture is encoded with, from the lowest that is asked for: what the
 * codec string calls it, the pixels a picture of it can have, and the pixels it can have in a second.
 */
const HDR_LEVELS: Partial<Record<VideoCodec, readonly (readonly [string, pixels: number, rate: number])[]>> =
  {
    vp9: [
      ['31', 983_040, 36_864_000],
      ['40', 2_228_224, 83_558_400],
      ['41', 2_228_224, 160_432_128],
      ['50', 8_912_896, 311_951_360],
      ['51', 8_912_896, 588_251_136],
      ['52', 8_912_896, 1_176_502_272],
      ['60', 35_651_584, 1_176_502_272],
      ['61', 35_651_584, 2_353_004_544],
      ['62', 35_651_584, 4_706_009_088],
    ],
    av1: [
      ['08', 2_359_296, 70_778_880],
      ['09', 2_359_296, 141_557_760],
      ['12', 8_912_896, 267_386_880],
      ['13', 8_912_896, 534_773_760],
      ['14', 8_912_896, 1_069_547_520],
      ['16', 35_651_584, 1_069_547_520],
      ['17', 35_651_584, 2_139_095_040],
      ['18', 35_651_584, 4_278_190_080],
    ],
    hevc: [
      ['120', 2_228_224, 66_846_720],
      ['123', 2_228_224, 133_693_440],
      ['150', 8_912_896, 267_386_880],
      ['153', 8_912_896, 534_773_760],
      ['156', 8_912_896, 1_069_547_520],
      ['180', 35_651_584, 1_069_547_520],
      ['183', 35_651_584, 2_139_095_040],
      ['186', 35_651_584, 4_278_190_080],
    ],
  };

/**
 * Full codec strings for 10-bit HDR encodes; `transfer` is the CICP transfer code (16 = PQ, 18 = HLG).
 * The level in them is the lowest that has room for the size and for the frame rate, and the highest
 * there is for what no level has room for: an encoder and a player go by it when they say whether
 * they can do what is asked.
 */
function hdrCodecString(
  codec: VideoCodec,
  width: number,
  height: number,
  fps: number,
  transfer: 16 | 18,
): string | undefined {
  const levels = HDR_LEVELS[codec];
  if (!levels) return undefined;
  const pixels = width * height;
  const [level] =
    levels.find(([, most, rate]) => pixels <= most && pixels * fps <= rate) ?? levels[levels.length - 1];
  if (codec === 'vp9') return `vp09.02.${level}.10.01.09.${transfer}.09.00`;
  if (codec === 'av1') return `av01.0.${level}M.10.0.110.09.${transfer}.09.0`;
  return `hvc1.2.4.L${level}.B0`;
}

/**
 * The settings an export's video encoder is set up from. `dynamicRange` is the one the picture
 * really comes out in: `exportProject` gives a project that is not an HDR one an SDR picture
 * whatever was asked for, and whoever asks about the encoder ahead of it has to say the same.
 */
export type VideoEncodingSettings = Pick<
  ExportSettings,
  | 'videoCodec'
  | 'width'
  | 'height'
  | 'fpsNum'
  | 'fpsDen'
  | 'videoBitrate'
  | 'keyFrameInterval'
  | 'hardwareAcceleration'
  | 'dynamicRange'
>;

export interface VideoEncoding {
  codec: VideoCodec;
  width: number;
  height: number;
  frameRate: number;
  /** Whole bits per second: an encoder is configured with nothing else. */
  bitrate: number;
  /**
   * Seconds from one key frame to the next. It decides which frames are key frames, and is no
   * part of what an encoder takes or refuses.
   */
  keyFrameInterval: number;
  /**
   * Handed on as they are. A 10-bit picture is encoded under a full codec string, which names its
   * depth and transfer; for an 8-bit one the string is left to be worked out from the rest.
   */
  options: Pick<VideoEncodingAdditionalOptions, 'hardwareAcceleration' | 'latencyMode' | 'fullCodecString'>;
}

/**
 * How the video encoder of an export with these settings is set up. `exportProject` creates its
 * encoder from this and `encoderAccepts` asks about it ahead of time, so the question put before
 * an export is the one the export itself meets at its first frame.
 */
export function videoEncoding(settings: VideoEncodingSettings): VideoEncoding {
  const { videoCodec: codec, width, height } = settings;
  const frameRate = settings.fpsNum / settings.fpsDen;
  return {
    codec,
    width,
    height,
    frameRate,
    bitrate: Math.round(settings.videoBitrate),
    keyFrameInterval: settings.keyFrameInterval,
    options: {
      hardwareAcceleration: settings.hardwareAcceleration,
      latencyMode: 'quality',
      fullCodecString:
        settings.dynamicRange === 'sdr'
          ? undefined
          : hdrCodecString(codec, width, height, frameRate, settings.dynamicRange === 'pq' ? 16 : 18),
    },
  };
}

/**
 * Whether this browser's video encoder takes what an export with these settings would ask of it.
 * An export that is refused finds out at its first frame, after the person has chosen where to
 * save it; this is the same question, asked before. An answer is kept for as long as the page
 * lives (by mediabunny, per configuration), so asking again costs nothing and tells nothing new.
 */
export function encoderAccepts(settings: VideoEncodingSettings): Promise<boolean> {
  const { codec, width, height, frameRate, bitrate, options } = videoEncoding(settings);
  return canEncodeVideo(codec, { width, height, bitrate, frameRate, ...options }).catch(() => false);
}

export interface CodecSupport {
  video: VideoCodec[];
  audio: AudioCodec[];
}

/** Which codecs can this browser encode into `container` at the given size? */
export async function probeEncoders(
  container: ExportContainer,
  width: number,
  height: number,
  hdr: boolean,
): Promise<CodecSupport> {
  // It needs none: the pictures are written here, and there is no sound.
  if (container === 'gif') return { video: [], audio: [] };
  const format = outputFormatFor(container);
  const video: VideoCodec[] = [];
  for (const codec of isSoundFile(container) ? [] : format.getSupportedVideoCodecs()) {
    if (codec === 'prores') continue;
    if (hdr && (codec === 'avc' || codec === 'vp8')) continue;
    try {
      const fullCodecString = hdr ? hdrCodecString(codec, width, height, 30, 16) : undefined;
      if (await canEncodeVideo(codec, { width, height, bitrate: 8e6, fullCodecString })) video.push(codec);
    } catch {
      /* unsupported */
    }
  }
  const audio: AudioCodec[] = [];
  // A file of the sound alone goes by its name: an M4A with anything but AAC in it plays hardly anywhere.
  const sounds = isSoundFile(container) ? [SOUND_FILES[container].codec] : format.getSupportedAudioCodecs();
  for (const codec of sounds) {
    if (!['aac', 'opus', 'flac', 'pcm-s16', 'pcm-s24', 'pcm-f32', 'mp3', 'vorbis'].includes(codec)) continue;
    try {
      if (await canEncodeAudio(codec, { numberOfChannels: 2, sampleRate: 48000 })) audio.push(codec);
    } catch {
      /* unsupported */
    }
  }
  return { video, audio };
}

/** A sensible bitrate (bits/s) for a resolution, frame rate and codec. */
export function suggestBitrate(
  width: number,
  height: number,
  fps: number,
  codec: VideoCodec,
  quality: 'low' | 'medium' | 'high' | 'max',
  hdr = false,
): number {
  const bpp = { low: 0.045, medium: 0.08, high: 0.13, max: 0.22 }[quality];
  const efficiency = codec === 'avc' || codec === 'vp8' ? 1 : codec === 'av1' ? 0.6 : 0.7;
  // Bits do not need to scale linearly with motion sampling; damp very high frame rates.
  const motion = Math.pow(Math.max(fps, 1) / 30, 0.75) * 30;
  const raw = width * height * motion * bpp * efficiency * (hdr ? 1.25 : 1);
  return Math.round(Math.min(Math.max(raw, 400_000), 400_000_000) / 1000) * 1000;
}

export interface ExportHandle {
  /** File System Access writable, when the user picked a destination up front. */
  writable?: FileSystemWritableFileStream;
  /**
   * Aborting ends the export with `ExportCancelled` and nothing made: no result, and a `writable`
   * aborted, which leaves the picked file without a byte of the export. It is honoured until the
   * file is finished; only the closing of a `writable` (progress phase `saving`) is past stopping.
   */
  signal?: AbortSignal;
  onProgress?: (p: ExportProgress) => void;
  /**
   * The pre-flight could not reach the server, and the person exports all the same: a file that
   * still cannot be had is left out, as they were told. Otherwise the picture of a clip is waited
   * for frame by frame when the connection is lost on the way, which costs it less than the clip.
   */
  withoutServer?: boolean;
  /**
   * What the server is called in the sentences of the problems: "the server" where nothing else is
   * said, and `null` where there is none.
   */
  serverName?: string | null;
  /** What the open project knows of where somebody speaks, so that no file is listened to a second time. */
  speech?: SpeechFinder;
  /** Called as soon as a problem is met, with the same objects that end up in `ExportResult.warnings`. */
  onWarning?: (w: ExportWarning) => void;
}

const AUDIO_CHUNK_SECONDS = 4;

/** A problem as the picture's sources and the mixer report it: a warning before it has its place and its sentence. */
export type ExportProblem = Pick<
  ExportWarning,
  'clipId' | 'assetId' | 'part' | 'reason' | 'lost' | 'cause' | 'cut'
>;

/**
 * What is wrong with a compound clip that draws nothing, and what to do about it. The clip it is
 * told of under is that compound clip, or one that has it inside: the sentence holds for both.
 */
const COMPOUND_SAID: Record<CompoundFault, string> = {
  missing:
    'The contents of a compound clip no longer exist, so the export shows nothing there. Delete that clip, or put something in its place.',
  loop: 'A compound clip lies inside itself, so the export shows nothing there. Delete it from inside itself.',
  deep: `Compound clips are shown ${MAX_NEST} deep at most, so the export shows nothing where one lies deeper. Take one of them apart.`,
  many: 'There are too many compound clips on one frame, so the export leaves some of them out. Disable or delete a few.',
};

/** The problem of a frame that is not whole: `clipId` is the clip something is left out of (`FrameDesc.partial`). */
const tooMany = (clipId: ID): ExportProblem => ({ clipId, assetId: '', part: 'compound', reason: 'many' });

/** The sentence that tells the person exporting of a problem: what is wrong with which file, and what the export does about it. */
export function describeProblem(
  project: Project,
  p: ExportProblem,
  server: string | null = 'the server',
): string {
  if (p.part === 'compound') return COMPOUND_SAID[p.reason as CompoundFault];
  const asset = project.assets[p.assetId];
  const name = asset ? `“${asset.name}”` : 'A file that is no longer in the project';
  // The same where the file is not what the sentence begins with.
  const within = asset ? name : 'a file that is no longer in the project';
  const lost = p.part === 'lut' ? 'its look is missing from the export' : 'it is missing from the export';
  switch (p.reason) {
    case 'missing':
      return `${name} is not on this device${server ? ` or ${server}` : ''}, so ${lost}.`;
    case 'unreadable':
      return `${name} could not be opened, so ${lost}.`;
    case 'unreachable':
      if (p.lost)
        return `The connection${server ? ` to ${server}` : ''} was lost for a stretch of the audio in ${within}, so the export is silent there.`;
      return `${name} is not on this device${server ? ` and there is no connection to ${server}` : ''}, so ${lost}.`;
    case 'undecodable':
      if (p.part === 'lut') return `${name} cannot be read as a LUT, so ${lost}.`;
      if (p.part === 'image') return `${name} cannot be read as an image, so ${lost}.`;
      return `This browser cannot decode the ${p.part} in ${within}, so ${lost}.`;
    case 'timeout':
      return `${name} took too long to deliver a frame, so the export shows a neighbouring frame there.`;
    case 'noise':
      return `The noise in ${within} could not be listened to, so Clear voice has not taken it out.`;
    case 'no-pause':
      return `Nobody pauses in ${within}, so Clear voice has taken out less of its noise.`;
    default:
      if (p.cut)
        return p.part === 'audio'
          ? `${name} is incomplete: its sound ends too early, so the export is silent from there.`
          : `${name} is incomplete: its picture ends too early, so the export holds the last frame there is.`;
      if (p.part !== 'audio' && p.lost === 'stretch')
        return `A stretch of the picture in ${within} could not be decoded, so the export holds the last good frame there, or leaves it out where there is none.`;
      if (p.part !== 'audio')
        return `${name} stopped decoding, so the export holds its last good frame from there, or leaves it out where there is none.`;
      if (p.lost === 'all') return `The audio in ${within} could not be decoded, so ${lost}.`;
      if (p.lost === 'stretch')
        return `A stretch of the audio in ${within} could not be decoded, so the export is silent there.`;
      return `The audio in ${within} stopped decoding part-way through, so the export is silent from there.`;
  }
}

/**
 * Collects problems into warnings: one per clip, file and kind of problem, reported the moment it
 * is first seen. What fails in stretches and what stops for good are two kinds. A clip
 * has one file for its picture or sound and one for its look, except a compound clip, which stands
 * for every file used inside it: each of those is told of once under it, however many clips in the
 * compound use the file and however often they are shown.
 */
export function warningLog(project: Project, onWarning?: (w: ExportWarning) => void, server?: string | null) {
  const warnings: ExportWarning[] = [];
  const seen = new Set<string>();
  /** The stretches of picture told of, by the clip and where in the file they begin. */
  const stretches = new Map<string, ExportWarning>();
  const add = (p: ExportProblem & Pick<SourceProblem, 'from'>, frame: number): void => {
    const key = `${p.clipId}|${p.assetId}|${p.part}|${p.reason}|${p.lost ?? ''}`;
    if (seen.has(key)) return;
    const place = `${p.clipId}|${p.assetId}|${p.from}`;
    const stretch = p.from === undefined ? undefined : stretches.get(place);
    if (stretch && p.lost === 'rest') {
      // It was told of as a stretch, and has turned out to go on to the end of the clip.
      seen.add(key);
      stretch.lost = p.lost;
      stretch.message = describeProblem(project, p, server);
      return;
    }
    seen.add(key);
    const w: ExportWarning = {
      clipId: p.clipId,
      assetId: p.assetId,
      part: p.part,
      reason: p.reason,
      frame,
      message: describeProblem(project, p, server),
    };
    if (p.lost) w.lost = p.lost;
    if (p.cause) w.cause = p.cause;
    if (p.cut) w.cut = p.cut;
    if (p.lost === 'stretch' && p.from !== undefined) stretches.set(place, w);
    warnings.push(w);
    onWarning?.(w);
  };
  return { warnings, add };
}

/** The frames an export covers (`out` exclusive) and which of picture and sound it carries. */
function exportScope(project: Project, settings: ExportSettings) {
  const startFrame = Math.max(0, settings.range?.in ?? 0);
  const endFrame = Math.max(
    startFrame,
    Math.min(settings.range?.out ?? sequenceEnd(project), sequenceEnd(project)),
  );
  const audioOnly = isSoundFile(settings.container) || !settings.includeVideo;
  const wantAudio =
    settings.includeAudio && settings.container !== 'gif' && (audioOnly || hasAudibleAudio(project));
  return { startFrame, endFrame, audioOnly, wantAudio };
}

/** A file an export needs, and where; or a compound clip that draws nothing, and where. */
interface MediaUse {
  /** The clip of the main timeline that uses the file, or that shows the clip which does. */
  clip: Clip;
  /** Empty for a compound clip that draws nothing. */
  assetId: string;
  part: ExportWarning['part'];
  /** The first frame of the export at which the file is needed, or at which there is nothing to draw. */
  at: number;
  /** Why the compound clip draws nothing. Not set for a file. */
  fault?: CompoundFault;
}

/**
 * Uses by the clip of the main timeline they are told of under, the file and the part: each once,
 * with the first frame of all the ones that were put in. A file can be shown or heard any number of
 * times through one compound clip, and it is asked for once.
 */
type Uses = Map<string, MediaUse>;

const useKey = (use: MediaUse): string => `${use.clip.id}|${use.assetId}|${use.part}|${use.fault ?? ''}`;

function addUse(uses: Uses, use: MediaUse): void {
  const key = useKey(use);
  const known = uses.get(key);
  if (known && known.at <= use.at) return;
  // At the end, where a list of all of them would have the one that counts.
  if (known) uses.delete(key);
  uses.set(key, use);
}

/**
 * How many clips inside compound clips are looked at to find where each file is first shown. Every
 * compound clip has its contents looked through once more, and one that shows many others, each of
 * which shows many, multiplies: a document of a hundred clips can be put together to have millions
 * of showings. No project that was edited by hand comes near this many.
 */
const MOST_LOOKS = 100_000;
/**
 * What it counts as to pass over a clip that lies outside the frames shown, which takes next to no
 * time. A long film can be one compound clip cut at every shot: each of a thousand pieces then
 * passes over nearly all of a thousand clips, and shows one or two.
 */
const PASSED_OVER = 0.01;

/** The search for what the picture of an export needs. */
interface Search {
  root: Project;
  uses: Uses;
  /** How many more clips inside compound clips it looks at where they are shown. Below 0 once it has stopped. */
  looks: number;
  /** By sequence, as a view of it: its clips that are drawn when their frames are (see `isDrawn`). */
  drawn: Map<Project, Clip[]>;
  /** For when it has stopped: the sequences gone through since, each with how deep it lay (see `withoutPlaces`). */
  through: Set<string>;
}

/**
 * A stretch of the main timeline over which one sequence is in the picture, and the frame of that
 * sequence each of its frames shows: the main timeline itself over the range of the export, or the
 * sequence of a compound clip over the frames at which that clip is drawn.
 */
interface Showing {
  /** Frames of the main timeline, `to` exclusive. */
  from: number;
  to: number;
  /** The frame of the sequence in the picture at frame `r` of the main timeline. */
  at: (r: number) => number;
  /**
   * Whether `at` goes up as the main timeline goes on, or down: down inside a compound clip played
   * backwards, up again inside a reversed one within that. It never turns round within a showing.
   */
  rising: boolean;
  /** The sequences gone into on the way here, the main timeline first. */
  path: readonly ID[];
  /** The clip of the main timeline all this is drawn through: none on the main timeline itself. */
  top: Clip | null;
}

/**
 * The files the sound of the main timeline needs between the frames `from` and `to`, by the id of
 * the clip of the main timeline each is told of under. They are the files of what the mixer would
 * play there, taken from the plan it plays by, so nothing that is silent in the export is looked
 * at: a clip on a muted track, on the main timeline or inside a compound clip, the part of a
 * sequence that no compound clip in the range shows, a compound clip that is silent because of its
 * speed, or because its sequence is gone, is one of those it is itself heard in, or lies too deep.
 *
 * A clip of the main timeline is told of under itself, where it enters the range. A clip inside a
 * compound clip is told of under the compound clip of the main timeline that it is heard through,
 * the outermost of those it is inside, at the frame where it first sounds in the range. Compound
 * clips that continue one another play their sequence once, and a clip that sounds on across the
 * cut between two of them is needed once: under the piece in whose frames it first sounds.
 *
 * `which` picks out the clips that are heard for which that is asked.
 */
function soundUses(
  project: Project,
  from: number,
  to: number,
  which: (clip: Clip) => boolean = () => true,
): Map<ID, Uses> {
  const plan = audioPlan(project);
  const uses = new Map<ID, Uses>();
  for (const voice of plan.voices) {
    const assetId = voice.clip.assetId;
    if (!assetId || voice.from >= to || voice.to <= from || !which(voice.clip)) continue;
    const at = Math.max(voice.from, from);
    // A voice of the main timeline has the id of its clip for a key. It is the clip of the project
    // that is told of, not the longer one that is played where two sounds cross.
    const clip = project.clips[outermostAt(plan, voice, at)?.clip.id ?? voice.key];
    if (!clip) continue;
    let own = uses.get(clip.id);
    if (!own) uses.set(clip.id, (own = new Map()));
    addUse(own, { clip, assetId, part: 'audio', at });
  }
  return uses;
}

/**
 * Where an export puts the problems its mixer reports while it renders: for each of them the frame
 * of the main timeline to tell of it at, or null for one that is not told of.
 *
 * A clip of the main timeline is without its sound from where it enters the chunk being rendered,
 * unless the mixer says where. A clip inside a compound clip is reported under the compound clip
 * of the main timeline, which can begin long before the clip inside comes to be heard. And inside
 * compound clips that continue one another a clip is played once and heard through one piece after
 * the other, and the mixer reports it under every piece that is without its sound. An export names
 * the file once for such a clip, under the first of those pieces. So a file that is missing or
 * will not open inside a compound clip is told of where the pre-flight tells of it (`soundUses`),
 * and nowhere else; and of sound that would not decode, the first piece reported is the one named.
 */
function soundPlaces(project: Project, startFrame: number, endFrame: number) {
  const fps = project.settings.fpsNum / project.settings.fpsDen;
  /** For each clip of the main timeline and each file heard through it, the frame it is first needed at. */
  let needed: Map<string, number> | null = null;
  const neededAt = (clipId: string, assetId: string): number | undefined => {
    if (!needed) {
      needed = new Map();
      for (const uses of soundUses(project, startFrame, endFrame).values())
        for (const { clip, assetId: file, at } of uses.values()) needed.set(`${clip.id}|${file}`, at);
    }
    return needed.get(`${clipId}|${assetId}`);
  };
  /** For each clip inside a compound clip and each way its sound was lost, the clip it was first reported under. */
  const under = new Map<string, string>();
  let begins: Map<string, number> | null = null;
  /** The frame from which on a voice or a compound clip is heard: at a crossfade before its clip begins. */
  const heardFrom = (key: string): number | undefined => {
    if (!begins) {
      const { sends, voices } = audioPlan(project);
      begins = new Map([...sends, ...voices].map((v) => [v.key, v.from]));
    }
    return begins.get(key);
  };
  return (p: AudioProblem, chunkFrame: number): number | null => {
    let enters = heardFrom(p.clipId) ?? project.clips[p.clipId]?.start ?? 0;
    if (p.key !== undefined) {
      if (p.reason !== 'decode-error') return neededAt(p.clipId, p.assetId) ?? null;
      const loss = `${p.key}|${p.lost ?? ''}`;
      const first = under.get(loss);
      if (first === undefined) under.set(loss, p.clipId);
      else if (first !== p.clipId) return null;
      enters = Math.max(enters, heardFrom(p.key) ?? 0);
    }
    // Where the sound is lost, when the mixer can say; else where the clip enters the chunk.
    return p.at === undefined
      ? Math.max(chunkFrame, enters)
      : Math.min(endFrame - 1, Math.max(startFrame, Math.floor(p.at * fps + 1e-6)));
  };
}

/** The first frame `r` of `from`…`to` for which `reached(r)` holds, given that it holds from one frame on; `to` when it never does. */
function firstFrame(from: number, to: number, reached: (r: number) => boolean): number {
  let lo = from;
  let hi = to;
  while (lo < hi) {
    // Not by a shift, which would lose its way in frames past the thirty-first bit and never end.
    const mid = Math.floor((lo + hi) / 2);
    if (reached(mid)) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/** Why the compound clip `clip`, reached by way of `path`, draws nothing. Null when it draws, and when it is empty. */
function faultOf(root: Project, clip: Clip, path: readonly ID[]): CompoundFault | null {
  const state = instanceState(root, clip, path);
  return state === 'ok' || state === 'empty' ? null : state;
}

/**
 * The files the picture of `clip` needs while `shown` lasts, added to the search: its own, and its
 * look's. `clip` is a clip of the sequence `view` shows that lies among the frames shown, is
 * enabled and is on a track that is not hidden. For a compound clip they are the files of what it
 * shows over those frames, looked for the same way one level down. A compound clip that draws
 * nothing (its sequence is gone, is one of those it is itself shown in, or lies too deep) needs
 * none, and is noted for that itself: the rule is the one frames are resolved by.
 */
function pictureUses(search: Search, view: Project, clip: Clip, shown: Showing): void {
  const { root, uses } = search;
  const [start, end] = [clip.start, clipEnd(clip)];
  const { at, rising } = shown;
  // The frame of the main timeline at which the sequence reaches the clip.
  const from = firstFrame(shown.from, shown.to, rising ? (r) => at(r) >= start : (r) => at(r) < end);
  const top = shown.top ?? clip;
  if (clip.type === 'video' && isCompound(clip)) {
    // And the one at which it leaves it again. A sequence that is itself shown fast can step
    // over a short clip between one frame and the next: then there is no frame of it to go into.
    const to = firstFrame(from, shown.to, rising ? (r) => at(r) >= end : (r) => at(r) < start);
    const fault = faultOf(root, clip, shown.path);
    if (from < to && fault) addUse(uses, { clip: top, assetId: '', part: 'compound', at: from, fault });
    else if (from < to) {
      const seq = clip.seqId as ID;
      const inside: Showing = {
        from,
        to,
        at: (r) => innerFrameAt(clip, at(r) - start, view),
        rising: rising !== clip.reverse,
        path: [...shown.path, seq],
        top,
      };
      sequenceUses(search, viewOf(root, seq), inside);
    }
  } else if ((clip.type === 'video' || clip.type === 'image') && clip.assetId)
    addUse(uses, { clip: top, assetId: clip.assetId, part: clip.type, at: from });
  if (clip.grade?.lutId) addUse(uses, { clip: top, assetId: clip.grade.lutId, part: 'lut', at: from });
}

/** Whether `clip`, a clip of the sequence `view` shows, has a picture that is drawn when its frames are. */
function isDrawn(view: Project, clip: Clip): boolean {
  if (clip.type === 'audio' || !clip.enabled) return false;
  const track = view.tracks[clip.trackId];
  return !!track && !track.hidden;
}

/**
 * The files the picture of the sequence `view` shows needs while `shown` lasts, added to the
 * search: those of its clips between the first and the last of its frames that are shown. None
 * once the search has stopped.
 */
function sequenceUses(search: Search, view: Project, shown: Showing): void {
  if (search.looks < 0) return;
  const [a, b] = [shown.at(shown.from), shown.at(shown.to - 1)];
  const [first, last] = [Math.min(a, b), Math.max(a, b)];
  let clips = search.drawn.get(view);
  if (!clips) search.drawn.set(view, (clips = Object.values(view.clips).filter((c) => isDrawn(view, c))));
  for (const clip of clips) {
    const shows = clip.start <= last && clipEnd(clip) > first;
    search.looks -= shows ? 1 : PASSED_OVER;
    if (search.looks < 0) return;
    if (shows) pictureUses(search, view, clip, shown);
  }
}

/**
 * What the compound clip `top` of the main timeline leads to, added to a search that has stopped, so
 * that every file is still asked for: all that is drawn of the sequences inside it, whether the
 * frames that are shown come to it or not, told of at `at`, where the clip itself begins. A sequence
 * is gone through once for each depth it lies at, under the first clip of the main timeline that
 * leads there, however many do.
 */
function withoutPlaces({ root, uses, through }: Search, top: Clip, at: number): void {
  // Whatever the search came to before it stopped keeps the place it was found at.
  const add = (assetId: string, part: MediaUse['part'], fault?: CompoundFault): void => {
    const use: MediaUse = { clip: top, assetId, part, at, fault };
    if (!uses.has(useKey(use))) addUse(uses, use);
  };
  const enter = (compound: Clip, path: readonly ID[]): void => {
    const fault = faultOf(root, compound, path);
    if (fault) return add('', 'compound', fault);
    const seq = compound.seqId as ID;
    const key = `${path.length}|${seq}`;
    if (through.has(key)) return;
    through.add(key);
    const view = viewOf(root, seq);
    for (const clip of Object.values(view.clips)) {
      if (!isDrawn(view, clip)) continue;
      if (clip.type === 'video' && isCompound(clip)) enter(clip, [...path, seq]);
      else if ((clip.type === 'video' || clip.type === 'image') && clip.assetId) add(clip.assetId, clip.type);
      if (clip.grade?.lutId) add(clip.grade.lutId, 'lut');
    }
  };
  enter(top, [MAIN]);
}

/**
 * All that an export of the main timeline `project` over the frames of `scope` needs, and the
 * compound clips that draw nothing in it: by clip, and within a compound clip by where each is
 * first needed.
 */
function usesOf(project: Project, scope: ReturnType<typeof exportScope>): MediaUse[] {
  const { startFrame, endFrame, audioOnly, wantAudio } = scope;
  const sound = wantAudio ? soundUses(project, startFrame, endFrame) : null;
  const search: Search = {
    root: project,
    uses: new Map(),
    looks: MOST_LOOKS,
    drawn: new Map(),
    through: new Set(),
  };
  const range: Showing = {
    from: startFrame,
    to: endFrame,
    at: (r) => r,
    rising: true,
    path: [MAIN],
    top: null,
  };
  for (const clip of Object.values(project.clips)) {
    if (!clip.enabled) continue;
    if (clip.type === 'audio') {
      // Its own file, or for the sound of a compound clip the files that are heard through it. A
      // crossfade at the edge of the range has it heard in the range when it lies outside.
      const heard = project.tracks[clip.trackId] && sound?.get(clip.id);
      if (heard) for (const use of heard.values()) addUse(search.uses, use);
      continue;
    }
    if (clip.start >= endFrame || clipEnd(clip) <= startFrame) continue;
    if (audioOnly || !isDrawn(project, clip)) continue;
    pictureUses(search, project, clip, range);
    if (search.looks < 0 && clip.type === 'video' && isCompound(clip))
      withoutPlaces(search, clip, Math.max(clip.start, startFrame));
  }
  return Array.from(search.uses.values()).sort((a, b) => a.clip.start - b.clip.start || a.at - b.at);
}

/**
 * Pre-flight for an export: the clips in its range whose media `resolver` cannot supply, cannot be
 * opened or cannot be decoded by this browser, and the compound clips that show nothing or have one
 * inside that does, without rendering anything. An empty list means every file is there, every
 * video and audio file opens and every compound clip shows what is in it; a non-empty one is what
 * `exportProject` would report as `missing` / `unreadable` / `unreachable` / `undecodable` warnings,
 * and of the part `compound`, with the same reasons, so the person can be asked before a long render
 * rather than after it. Video and audio files are opened (their headers read), not decoded; stills
 * and LUTs are only located, and those on the server asked for.
 *
 * The picture is followed into compound clips: a file used only inside one is checked when a
 * compound clip on a shown track brings it into the range, and is told of under that clip, at the
 * frame of the main timeline where it first shows. What no compound clip in the range shows (a
 * compound clip that is only in the library, the part of one that is trimmed away) is not looked at.
 * The sound is followed into them as well, by what the mixer would play: a file is checked when it
 * is heard in the range, and told of under the compound clip it is heard through, at the frame
 * where it first sounds (`soundUses`).
 *
 * It answers in bounded time, whatever the document: past `MOST_LOOKS` every file is still asked
 * for, and told of where the compound clip begins. And whatever the connection: a server that cannot
 * be reached is given up on (see `Patience`), while a slow one is waited for.
 */
export async function checkExportMedia(
  given: Project,
  resolver: MediaResolver,
  settings: ExportSettings,
  /** What the server is called in the sentences: see `ExportHandle.serverName`. */
  server?: string | null,
): Promise<ExportWarning[]> {
  const project = rootOf(given);
  const uses = usesOf(project, exportScope(project, settings));

  const library = new MediaLibrary(resolver, new Patience());
  const verdicts = new Map<string, Promise<ExportWarning['reason'] | null>>();
  const judge = (assetId: string, part: ExportWarning['part']) => {
    const key = `${part}|${assetId}`;
    let v = verdicts.get(key);
    if (!v) {
      v = (async () => {
        if (part === 'image' || part === 'lut') return library.lacks(assetId);
        // The verdict of the library the export itself opens files with.
        const media = await library.open(assetId);
        if (typeof media === 'string') return media;
        if (part === 'video') return media.video && media.videoDecodable ? null : 'undecodable';
        return media.audio && !media.audioDecodable ? 'undecodable' : null;
      })();
      verdicts.set(key, v);
    }
    return v;
  };
  try {
    const log = warningLog(project, undefined, server);
    // All at once: a server that cannot be reached is waited for once, not once for every file.
    for (const { assetId, part, fault } of uses) if (!fault) void judge(assetId, part);
    for (const { clip, assetId, part, at, fault } of uses) {
      const reason = fault ?? (await judge(assetId, part));
      if (reason) log.add({ clipId: clip.id, assetId, part, reason }, at);
    }
    return log.warnings;
  } finally {
    library.dispose();
  }
}

export async function exportProject(
  given: Project,
  resolver: MediaResolver,
  settings: ExportSettings,
  handle: ExportHandle = {},
): Promise<ExportResult> {
  // The main timeline, whichever timeline the project that was handed in shows.
  const project = rootOf(given);
  const { signal, onProgress } = handle;
  const check = () => {
    if (signal?.aborted) throw new ExportCancelled();
  };

  const projFps = project.settings.fpsNum / project.settings.fpsDen;
  const outFps = settings.fpsNum / settings.fpsDen;
  const scope = exportScope(project, settings);
  const { startFrame, endFrame, audioOnly, wantAudio } = scope;
  const startSec = startFrame / projFps;
  const durationSec = (endFrame - startFrame) / projFps;
  if (durationSec <= 0) throw new Error('Nothing to export: the timeline is empty.');
  const totalFrames = Math.max(1, Math.round(durationSec * outFps));

  if (audioOnly && !wantAudio) throw new Error('Nothing to export: enable video or audio.');
  const gif = settings.container === 'gif';
  // A frame more is allowed, for a rate that does not come to whole seconds.
  if (gif && durationSec > GIF_SECONDS + 1 / projFps)
    throw new Error(`A GIF is ${GIF_SECONDS} seconds long at most.`);
  const hdr = settings.dynamicRange !== 'sdr' && isHdrMode(project.settings.colorMode) && !audioOnly && !gif;

  const format = settings.container === 'gif' ? null : outputFormatFor(settings.container);
  let target: StreamTarget | BufferTarget | null = null;
  if (!format) {
    // The GIF is made in memory, and written in one piece at the end.
  } else if (handle.writable) {
    const fsWritable = handle.writable;
    target = new StreamTarget(
      new WritableStream({
        write: (chunk) => fsWritable.write({ type: 'write', data: chunk.data, position: chunk.position }),
      }),
      { chunked: true, chunkSize: 8 * 1024 * 1024 },
    );
  } else target = new BufferTarget();
  const output = format && target ? new Output({ format, target }) : null;
  const maker = gif ? new GifMaker() : null;

  // ── picture ─────────────────────────────────────────────────────────────
  const library = new MediaLibrary(resolver, new Patience(), handle.withoutServer ?? false);
  let compositor: Compositor | null = null;
  let sources: SourceManager | null = null;
  let canvasSource: CanvasSource | null = null;
  let sampleSource: VideoSampleSource | null = null;

  if (!audioOnly) {
    const canvas = new OffscreenCanvas(settings.width, settings.height);
    compositor = new Compositor(canvas);
    compositor.setSize(settings.width, settings.height);
    sources = new SourceManager(compositor.glx, library);
    sources.sequential = true;
  }
  if (compositor && output) {
    const { canvas } = compositor;
    const encoding = videoEncoding({ ...settings, dynamicRange: hdr ? settings.dynamicRange : 'sdr' });
    const config = {
      codec: encoding.codec,
      bitrate: encoding.bitrate,
      keyFrameInterval: encoding.keyFrameInterval,
      ...encoding.options,
    };
    if (hdr) {
      sampleSource = new VideoSampleSource(config);
      output.addVideoTrack(sampleSource, { frameRate: encoding.frameRate });
    } else {
      canvasSource = new CanvasSource(canvas, config);
      output.addVideoTrack(canvasSource, { frameRate: encoding.frameRate });
    }
  }

  // ── sound ───────────────────────────────────────────────────────────────
  let audioSource: AudioBufferSource | null = null;
  if (wantAudio && output) {
    const codec = isSoundFile(settings.container)
      ? SOUND_FILES[settings.container].codec
      : settings.audioCodec;
    audioSource = new AudioBufferSource(
      codec === 'pcm-s16' ? { codec } : { codec, bitrate: Math.round(settings.audioBitrate) },
    );
    output.addAudioTrack(audioSource);
  }

  const t0 = performance.now();
  const report = (
    phase: ExportProgress['phase'],
    frame: number,
    first: Pick<ExportProgress, 'listening' | 'colours'> = {},
  ) => {
    if (!onProgress) return;
    const elapsed = (performance.now() - t0) / 1000;
    const speed = frame > 0 ? frame / Math.max(elapsed, 1e-3) : 0;
    onProgress({
      phase,
      frame,
      totalFrames,
      speed,
      etaSeconds: speed > 0 ? (totalFrames - frame) / speed : 0,
      elapsedSeconds: elapsed,
      ...first,
    });
  };

  const timings = { decode: 0, render: 0, encode: 0, audio: 0 };
  const log = warningLog(project, handle.onWarning, handle.serverName);
  const soundPlace = soundPlaces(project, startFrame, endFrame);
  // The compound clips that show nothing, each told of when the export comes to the place.
  const empty = usesOf(project, { ...scope, wantAudio: false })
    .filter((use) => use.fault)
    .sort((a, b) => a.at - b.at);
  // Sound is rendered a few seconds at a time, and decoded in one pass all the same.
  const audioRuns = new AudioRuns(startSec + durationSec);
  const mastering = new Mastering(project, project.settings.sampleRate);
  const speech = new SpeechFinder(library, handle.speech ?? null);
  let audioRenderedTo = 0;
  const pumpAudio = async (upToSec: number, flush: boolean) => {
    if (!audioSource) return;
    const a0 = performance.now();
    try {
      await pumpAudioInner(upToSec, flush);
    } finally {
      timings.audio += (performance.now() - a0) / 1000;
    }
  };
  /**
   * A file of this device can go while it is exported: the stick it was on is pulled out, or the browser
   * clears its copy away. Of those that `problems` are about it is let go here, so that it is asked for
   * anew: there may be another copy, on the device or on the server. True when one has gone, and what was
   * made without it is to be made again.
   */
  const letGo = async (problems: readonly { assetId: string; reason: string }[]): Promise<boolean> => {
    const broken = problems.filter((p) => p.reason === 'decode-error' || p.reason === 'undecodable');
    let gone = false;
    for (const id of new Set(broken.map((p) => p.assetId))) {
      if (!(await library.hasGone(id))) continue;
      if (sources) sources.resetAsset(id);
      else library.invalidate(id);
      gone = true;
    }
    // They read from what was closed just now, or are ahead of the sound that is to be made again.
    if (gone) audioRuns.dispose();
    check();
    return gone;
  };
  const pumpAudioInner = async (upToSec: number, flush: boolean) => {
    if (!audioSource) return;
    while (audioRenderedTo < durationSec && (flush || audioRenderedTo + AUDIO_CHUNK_SECONDS <= upToSec)) {
      check();
      // With a picture, it is the frames of that which are counted.
      if (audioOnly) report('rendering', Math.round(audioRenderedTo * outFps));
      const len = Math.min(AUDIO_CHUNK_SECONDS, durationSec - audioRenderedTo);
      const chunkFrame = startFrame + Math.round(audioRenderedTo * projFps);
      let problems: AudioProblem[];
      let buf: AudioBuffer;
      do {
        problems = [];
        buf = await renderAudioChunk(
          project,
          library,
          startSec + audioRenderedTo,
          len,
          project.settings.sampleRate,
          undefined,
          (p) => problems.push(p),
          audioRuns,
          signal,
          speech,
        ).catch((err: unknown) => {
          check();
          throw err;
        });
      } while (await letGo(problems));
      for (const p of problems) {
        const frame = soundPlace(p, chunkFrame);
        if (frame !== null) log.add({ ...p, part: 'audio' }, frame);
      }
      audioRenderedTo += len;
      const mastered = mastering.pass(buf, audioRenderedTo >= durationSec);
      if (mastered) await audioSource.add(mastered);
    }
  };

  /**
   * Tracks that go down while somebody speaks have to know when that is, from the first sample on, and
   * Clear voice what the noise is like.
   */
  const listen = async () => {
    const files = wantAudio ? speechFiles(project) : [];
    const noisy = wantAudio ? clearVoiceFiles(project) : [];
    if (files.every((id) => speech.known(id)) && noisy.every((id) => speech.knownPrint(id))) return;
    const tell = () => report('preparing', 0, { listening: speech.progress() });
    const off = speech.subscribe(tell);
    try {
      for (let ids = Array.from(new Set([...files, ...noisy])); ids.length;) {
        // Told at once, and not only when the first of a file has been heard: it can take a while to come.
        const of = (all: string[]) => ids.filter((id) => all.includes(id));
        const ready = speech.ready(of(files), signal, of(noisy));
        tell();
        await ready;
        // One that has gone meanwhile was listened to for as long as it was there: once more, then.
        const gone: string[] = [];
        for (const id of ids) if (await library.hasGone(id)) gone.push(id);
        for (const id of gone) {
          library.invalidate(id);
          speech.forget(id);
        }
        ids = gone;
      }
    } finally {
      off();
      check();
    }
  };

  /**
   * Of a clip that is heard and has its noise still, or some of it, although Clear voice is on for it, that
   * is told at the end: of one that is silent altogether there is something else to say.
   */
  const tellOfNoise = () => {
    if (!wantAudio) return;
    const silent = new Set(
      log.warnings
        .filter((w) => w.part === 'audio' && (!w.lost || w.lost === 'all'))
        .map((w) => `${w.clipId}|${w.assetId}`),
    );
    const left: MediaUse[] = [];
    for (const uses of soundUses(
      project,
      startFrame,
      endFrame,
      (c) => c.clearVoice > 0 && !c.freeze,
    ).values())
      for (const use of uses.values()) if (!silent.has(`${use.clip.id}|${use.assetId}`)) left.push(use);
    for (const { clip, assetId, at } of left.sort((a, b) => a.at - b.at)) {
      const print = speech.knownPrint(assetId);
      const reason =
        !print || speech.whyNoiseUnheard(assetId)
          ? 'noise'
          : print.guessed && print.places.length
            ? 'no-pause'
            : null;
      if (reason) log.add({ clipId: clip.id, assetId, part: 'audio', reason }, at);
    }
  };

  /** The project frame on screen at an output time. */
  const frameAt = (t: number): number =>
    startFrame + Math.min(endFrame - startFrame - 1, Math.floor(t * projFps + 1e-6));

  /**
   * The colours of a GIF are chosen for all of it, from pictures out of the whole film: some from everywhere
   * first, and then all of those between two that are far apart. What a file is without is not told of here:
   * the export comes to the same places again.
   */
  const lookAtColours = async (gifs: GifMaker, on: Compositor) => {
    const looking = new SourceManager(on.glx, library);
    looking.sequential = true;
    const { width, height } = settings;
    /** Look at some of them, from the part `from` of all the looking on, and hand each to `seen`. */
    const look = async (looks: number[], from: number, to: number, seen?: (pixels: Uint8Array) => void) => {
      for (const [k, i] of looks.entries()) {
        report('preparing', 0, { colours: from + ((to - from) * k) / looks.length });
        const desc = resolveFrame(project, frameAt(i / outFps));
        await looking.prepare(project, desc, true, width, height);
        check();
        on.render(project, desc, looking, { skipPresent: true });
        const pixels = on.readPixels();
        assertContext(on);
        seen?.(pixels);
        await gifs.look(pixels);
        looking.releaseUnused();
        looking.collect();
        await pageTurn();
        check();
      }
    };
    try {
      const looks = gifLooks(totalFrames);
      const signs: Float32Array[] = [];
      await look(looks, 0, 0.5, (pixels) => signs.push(gifSign(pixels, width, height)));
      await look(gifLooksBetween(looks, signs), 0.5, 1);
      await gifs.begin(width, height);
    } finally {
      looking.dispose();
    }
  };

  try {
    report('preparing', 0);
    await listen();
    await output?.start();
    check();
    if (maker && compositor) await lookAtColours(maker, compositor);

    if (compositor && sources) {
      const frameDur = 1 / outFps;
      for (let i = 0; i < totalFrames; i++) {
        check();
        const t = i * frameDur;
        const frame = frameAt(t);
        const desc = resolveFrame(project, frame);
        const p0 = performance.now();
        let problems: SourceProblem[];
        do problems = await sources.prepare(project, desc, true, settings.width, settings.height);
        while (await letGo(problems));
        // What the picture does not come back from before the last frame is the rest of it.
        const last = i === totalFrames - 1;
        for (const p of problems) log.add(last && p.lost ? { ...p, lost: 'rest' } : p, frame);
        if (desc.partial !== undefined) log.add(tooMany(desc.partial), frame);
        for (; empty.length && empty[0].at <= frame; empty.shift()) {
          const { clip, assetId, part, at, fault } = empty[0];
          log.add({ clipId: clip.id, assetId, part, reason: fault! }, at);
        }
        const p1 = performance.now();
        compositor.render(project, desc, sources, {
          output: hdr ? (settings.dynamicRange as 'pq' | 'hlg') : 'display',
          skipPresent: hdr || gif,
        });
        const p2 = performance.now();
        timings.decode += (p1 - p0) / 1000;
        timings.render += (p2 - p1) / 1000;
        if (maker) {
          const pixels = compositor.readPixels();
          await maker.add(pixels, gifClock(i + 1, outFps) - gifClock(i, outFps));
        } else if (canvasSource) await canvasSource.add(t, frameDur);
        else if (sampleSource) {
          const data = compositor.readYuv10(settings.dynamicRange as 'pq' | 'hlg');
          const sample = new VideoSample(data.buffer as ArrayBuffer, {
            format: 'I420P10',
            codedWidth: settings.width,
            codedHeight: settings.height,
            timestamp: t,
            duration: frameDur,
            // lib.dom's colour-space enums lag behind the WebCodecs spec (no bt2020 / pq / hlg yet).
            colorSpace: {
              primaries: 'bt2020',
              transfer: settings.dynamicRange === 'pq' ? 'pq' : 'hlg',
              matrix: 'bt2020-ncl',
              fullRange: false,
            } as unknown as VideoColorSpaceInit,
          });
          await sampleSource.add(sample);
          sample.close();
        }
        assertContext(compositor);
        timings.encode += (performance.now() - p2) / 1000;
        // Export time only moves forward: a decoder is finished with as soon as its clip has left
        // the picture.
        sources.releaseUnused();
        sources.collect();
        await pumpAudio(t, false);
        if (i % 4 === 0) report('rendering', i + 1);
        // Yield so the UI stays responsive and cancellation is seen promptly.
        if (i % 8 === 0) await pageTurn();
      }
    }
    await pumpAudio(durationSec, true);
    check();
    tellOfNoise();
    report('finalizing', totalFrames);
    const pictures = (await maker?.end()) ?? null;
    await output?.finalize();
    const written = fileTypeOf(settings.container);
    const mimeType = (await output?.getMimeType().catch(() => null)) ?? written;
    // Flushing the encoders and writing the end of the file takes its time, and a cancel that
    // came in meanwhile is one like any other: nothing has been handed over yet. From this look
    // on nothing is awaited but the closing of a picked file, so no later cancel goes unseen
    // while it could still be honoured.
    check();
    if (handle.writable) {
      if (pictures) await handle.writable.write(pictures);
      check();
      // What was written so far went to the side; closing is what puts it in the place that was
      // picked, and that can neither be stopped half-way nor be taken back.
      report('saving', totalFrames);
      await handle.writable.close();
    }
    report('done', totalFrames);

    const buffer = target instanceof BufferTarget ? target.buffer : handle.writable ? null : pictures;
    return {
      blob: buffer ? new Blob([buffer], { type: written }) : null,
      mimeType,
      extension: !format || isSoundFile(settings.container) ? `.${settings.container}` : format.fileExtension,
      frames: audioOnly ? 0 : totalFrames,
      seconds: (performance.now() - t0) / 1000,
      timings,
      warnings: log.warnings,
    };
  } catch (err) {
    // A finalised output has let go of its encoders and has nothing left to cancel.
    if (output && output.state !== 'finalized') await output.cancel().catch(() => {});
    if (handle.writable) await handle.writable.abort().catch(() => {});
    throw err;
  } finally {
    maker?.close();
    audioRuns.dispose();
    speech.dispose();
    sources?.dispose();
    compositor?.dispose();
    library.dispose();
  }
}

/**
 * Render a single frame at full project resolution and return it as a PNG. `onWarning` hears about
 * every clip in the frame whose media was missing or failed, as an export would report it. The
 * frame is one of the timeline `project` shows: that of an opened compound clip, when that is what
 * it is a view of.
 */
export async function renderStill(
  project: Project,
  resolver: MediaResolver,
  frame: number,
  onWarning?: (w: ExportWarning) => void,
): Promise<Blob> {
  const { width, height } = project.settings;
  const canvas = new OffscreenCanvas(width, height);
  const compositor = new Compositor(canvas);
  compositor.setSize(width, height);
  const library = new MediaLibrary(resolver);
  const sources = new SourceManager(compositor.glx, library);
  sources.sequential = true;
  try {
    const desc = resolveFrame(project, frame);
    const log = warningLog(project, onWarning);
    for (const problem of await sources.prepare(project, desc, true)) log.add(problem, frame);
    if (desc.partial !== undefined) log.add(tooMany(desc.partial), frame);
    compositor.render(project, desc, sources, { skipPresent: true });
    const pixels = compositor.readPixels();
    assertContext(compositor);
    const out = new OffscreenCanvas(width, height);
    const ctx = out.getContext('2d')!;
    ctx.putImageData(new ImageData(new Uint8ClampedArray(pixels.buffer as ArrayBuffer), width, height), 0, 0);
    return await out.convertToBlob({ type: 'image/png' });
  } finally {
    sources.dispose();
    compositor.dispose();
    library.dispose();
  }
}
