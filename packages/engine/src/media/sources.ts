/**
 * SourceManager: turns clips into GPU textures.
 *
 *  - Video: one decode cursor per clip in the picture. A cursor owns a forward-running WebCodecs
 *    decode pipeline (via Mediabunny) with a small look-ahead buffer. Sequential playback therefore
 *    never seeks; scrubbing restarts the pipeline at the nearest keyframe. Going backwards (a
 *    reversed clip, J-shuttle, stepping back while paused) is served from short runs decoded behind
 *    the playhead. Where a clip carries on in its file from the point at which another one left it
 *    (a take cut into pieces), it takes that clip's cursor over instead of starting its own, and
 *    of the cursors no clip in the picture uses only the few used last are kept. A clip inside a
 *    compound clip is in the picture once for every clip that shows the compound, each time at a
 *    place in its file of its own, and has a cursor for each of those showings (`ClipLayer.key`).
 *  - Images: decoded at the resolution the frame being drawn can show and uploaded; the least
 *    recently drawn are released when together they outgrow a memory budget.
 *  - Generators: rasterised with Canvas 2D at render resolution, cached by content.
 *  - LUTs: parsed into 3D float textures.
 *
 * `getTexture` is synchronous and returns whatever is ready. `prepare` kicks off the work for a frame
 * and — in exact mode — resolves only once every layer has precisely the right picture.
 */
import { EncodedPacketSink, VideoSampleSink, type VideoSample } from 'mediabunny';

type PlaneLayout = { offset: number; stride: number };
import {
  isHdrMode,
  isHdrSpace,
  resolveInputSpace,
  sourceTimeAt,
  type Clip,
  type ClipLayer,
  type FrameDesc,
  type Project,
  type TextProps,
} from '@tandem/core';
import type { Glx } from '../gl/glx';
import type { SourceProvider, TextureSource } from '../gl/compositor';
import { parseCubeLut } from '../gl/grade';
import { SPOKEN_FS, WORD_LINES } from '../gl/shaders';
import {
  type Raster,
  type TextLayout,
  type WordPart,
  areasOf,
  fontEpoch,
  fontSpec,
  generatorKey,
  gradientLine,
  layoutText,
  layoutWords,
  onFontsLoaded,
  rasterizeGenerator,
  rasterizeText,
  rgba,
} from '../generators';
import { describeCause, isReadFailure } from './cause';
import { CUT_SHORT } from './cutoff';
import type { MediaFault, MediaLibrary, OpenMedia } from './library';
import { PictureLosses, type PictureLoss } from './losses';
import { isVector, openStill } from './stills';

const EPS = 1e-4;
const MIB = 1024 * 1024;

/** How long to wait before asking again for media that is not available (a peer may be uploading it). */
const RETRY_MS = 2000;
/** Frames decoded ahead of the playhead. */
const AHEAD = 4;
/** Going backwards, each decode run covers this many seconds behind the wanted time. */
const BACK_RUN = 0.75;
/** Going backwards, the next run starts when this little of the current one is left to show. */
const BACK_LEAD = 0.4;
/** Picture kept behind a playhead that may step back: at most this many seconds and frames. */
const HISTORY = 0.5;
const HISTORY_FRAMES = 12;
/** Frames a cursor cannot do without: the one on screen, the one after it and the look-ahead. */
const MIN_HELD = AHEAD + 2;
/** A decoder that delivers nothing for this long while its frames are held is taken to want them back. */
const STARVED_MS = 600;
/** Given frames back, a decoder that was waiting for them delivers within this time. */
const CONFIRM_MS = 250;
/** A decoder that stops before its first frame is started again after these waits, then given up on. */
const RESTART_MS = [100, 400];
/** Behind a stretch that does not decode, decoding starts again this long (seconds) before it is reached. */
const RESUME_LEAD = 1.5;
/** On the way to the frame that is wanted, the ones that go by are shown no more often than this. */
const ON_THE_WAY_MS = 100;
/**
 * Behind a stretch that does not decode, a decoder is started at the next key frame, and when that
 * gives nothing at the one after it. After a few of them the starts lie twice as far apart (seconds)
 * each time, and in the end the rest of the file is given up on: about a minute of damage, and
 * never more starts than this however many key frames a file has.
 */
const CLOSE_STARTS = 3;
const FRUITLESS_STARTS = 10;
/** A frame further than this (seconds) from where a file was given up on is in another part of it. */
const ELSEWHERE = 1.5;
/**
 * Decoders a viewer at rest keeps although no clip in the picture uses them: the ones used last.
 * Stepping to and fro over a cut, or scrubbing back over the clips just passed, then finds its
 * frames in memory. Each of them holds a decoder and about ten decoded frames.
 */
const RECENT_CURSORS = 3;

/** Why a clip's media could not be shown as asked. */
export type SourceFault = MediaFault | 'undecodable' | 'timeout' | 'decode-error';

/** A layer that `SourceManager.prepare` could not get exactly right. */
export interface SourceProblem {
  /**
   * The clip of the timeline being drawn that the problem shows in: the layer's own clip, or for a
   * layer inside a compound clip the clip on that timeline through which it is drawn. It can always
   * be found, and pointed at, on the timeline the frame was resolved for.
   */
  clipId: string;
  /** Which showing of which clip the layer is (`ClipLayer.key`): `clipId` again unless it is inside a compound clip. */
  key: string;
  assetId: string;
  /** What the clip needed from the asset. */
  part: 'video' | 'image' | 'lut';
  /**
   * `missing`: the file is neither on this device nor on the server. `unreadable`: it is there but
   * could not be opened (damaged, not media, refused by the server). `undecodable`: it opens, and
   * this browser cannot decode what is in it. `timeout`: the frame did not arrive in time.
   * `decode-error`: the frame lies in a stretch of the file that would not decode, or behind the
   * end of a file that was cut off.
   */
  reason: SourceFault;
  /**
   * Of a `decode-error`, what the clip is without. `stretch`: a part of its picture, which is back
   * at a later key frame. `rest`: everything from there to the end of the clip.
   */
  lost?: 'stretch' | 'rest';
  /** Of a `decode-error`, where in the file it begins (seconds): the same for every frame that is lost to it. */
  from?: number;
  /** Of a `decode-error`, what the decoder said when it stopped, if it said anything. */
  cause?: string;
  /** Of a `decode-error`: nothing is wrong with the picture but that the file was cut off before it. */
  cut?: true;
}

/**
 * A stretch of the file that a cursor found no picture for, in the cursor's times. While it lasts
 * the last good frame in front of it stays up.
 */
interface Hole extends PictureLoss {
  /** It was the file that could not be read, which says nothing about what is in it. */
  unread?: true;
}

/**
 * Containers round timestamps (WebM to whole milliseconds), so a frame that should start exactly at
 * the requested time can claim to start a fraction later. Accept a start up to 2 ms — but never
 * more than a third of a frame — in the future.
 */
const tolerance = (s: VideoSample): number => Math.min(0.002, Math.max(s.duration, 0.004) * 0.33);

/**
 * How much later in the file (seconds) a frame lies than `s` says, for a file of `OpenMedia.inOrder`. What reads the file
 * takes the first frame that is decoded for that of the first packet, the second for that of the second,
 * and so on: that mends files whose packets do not say when they are shown. A decoder that passes over
 * a packet, because it is damaged or has no picture to show, then moves every frame behind it. The
 * frame itself still knows its time.
 */
function lateness(s: VideoSample): number {
  const by = (s.toCanvasImageSource() as VideoFrame).timestamp / 1e6 - s.timestamp;
  // A frame counts in microseconds, so a time that fits is left as it is.
  return by > 0.001 ? by : 0;
}

/**
 * Some encoders write pictures that are never shown, only drawn on by others, as packets of their own.
 * Those lie this close (seconds) to the frame before or behind them.
 */
const UNSHOWN = 0.004;

/** Where the picture of `s` ends. Some containers give the last frames of a cluster no duration. */
const endOf = (s: VideoSample): number => s.timestamp + Math.max(s.duration, 0.001);

// ─────────────────────────────────────────────────── high bit-depth planes ──

interface PlaneSet {
  data: Uint8Array;
  layout: PlaneLayout[];
  width: number;
  height: number;
  chromaW: number;
  chromaH: number;
  bits: number;
  fullRange: boolean;
  matrix: string | null;
}

const PLANAR_FORMATS: Record<string, { bits: number; subX: number; subY: number }> = {
  I420P10: { bits: 10, subX: 2, subY: 2 },
  I420P12: { bits: 12, subX: 2, subY: 2 },
  I422P10: { bits: 10, subX: 2, subY: 1 },
  I422P12: { bits: 12, subX: 2, subY: 1 },
  I444P10: { bits: 10, subX: 1, subY: 1 },
  I444P12: { bits: 12, subX: 1, subY: 1 },
};

/** Y'CbCr → R'G'B' (column-major), including limited-range expansion. */
function yuvToRgb(
  matrix: string | null,
  bits: number,
  fullRange: boolean,
): { m: Float32Array; offset: [number, number, number] } {
  const [kr, kb] =
    matrix === 'bt2020-ncl' || matrix === 'bt2020-cl'
      ? [0.2627, 0.0593]
      : matrix === 'smpte170m' || matrix === 'bt470bg'
        ? [0.299, 0.114]
        : [0.2126, 0.0722];
  const kg = 1 - kr - kb;
  const max = (1 << bits) - 1;
  const unit = 1 << (bits - 8);
  const sy = fullRange ? 1 : max / (219 * unit);
  const sc = fullRange ? 1 : max / (224 * unit);
  const offset: [number, number, number] = fullRange
    ? [0, (128 * unit) / max, (128 * unit) / max]
    : [(16 * unit) / max, (128 * unit) / max, (128 * unit) / max];
  const rCr = 2 * (1 - kr);
  const bCb = 2 * (1 - kb);
  const gCb = (-2 * kb * (1 - kb)) / kg;
  const gCr = (-2 * kr * (1 - kr)) / kg;
  // Rows: R = sy·Y + rCr·sc·Cr, G = sy·Y + gCb·sc·Cb + gCr·sc·Cr, B = sy·Y + bCb·sc·Cb
  return { m: new Float32Array([sy, sy, sy, 0, gCb * sc, bCb * sc, rCr * sc, gCr * sc, 0]), offset };
}

// ───────────────────────────────────────────────────────── video cursor ──

class VideoCursor {
  readonly tex: WebGLTexture;
  /** Size of the picture on `tex` in square pixels, which is what layout works in. */
  width = 0;
  height = 0;
  lastUsed = 0;
  /** The `SourceManager.prepare` pass that last asked for this cursor. */
  pass = 0;
  /** Counts uploads into `tex`, so work derived from its pixels is redone only when they change. */
  version = 0;
  /** Whether one may see through the frame last uploaded. */
  clear = false;
  /** Why there is no picture: the file cannot be found (asked for again shortly), opened or decoded. */
  problem: MediaFault | 'undecodable' | null = null;

  private media: OpenMedia | null = null;
  private sink: VideoSampleSink | null = null;
  /** Decoded frames in presentation order, without gaps but for `holes`. */
  private buffer: VideoSample[] = [];
  /** Where the decoding that filled `buffer` found nothing it could decode, in the order of the file. */
  private holes: Hole[] = [];
  /** Going backwards: the run being decoded in front of `buffer`, and where it starts. */
  private incoming: { from: number; frames: VideoSample[] } | null = null;
  /** The frame that came last from the decoder had to be put later than it said: see `lateness`. */
  private displaced = false;
  /** Start of a buffer in front of which no run could be had: there is none, or it does not decode. */
  private floor = -1;
  private pumpId = 0;
  private pumping = false;
  /** The file ended, and with it the frames. */
  private pumpEnded = false;
  private want = 0;
  /** The pump in flight yields frames from `pumpFrom` on and was started to reach `pumpTo`. */
  private pumpFrom = 0;
  private pumpTo = 0;
  private pumpStartedAt = 0;
  /** Decoders in a row that stopped before their first frame. */
  private failures = 0;
  /** And how many of them, once waiting had not helped, were started at another place of the file. */
  private fruitless = 0;
  /** No decoder is started before this time (`performance.now()`): the last one has just failed. */
  private holdUntil = 0;
  /** Where the file was given up on, or the time a viewer at rest has asked for last since then. */
  private gaveUpAt = 0;
  private uploadedTs = NaN;
  /** Where the frame that is up ends. Only of use while there is one. */
  private uploadedEnd = NaN;
  /** When it was last told that there is something new to see. */
  private shownAt = -Infinity;
  /** The picture last uploaded is not to be seen, and there is no other. */
  private blank = false;
  private waiters: (() => void)[] = [];
  private resume: (() => void) | null = null;
  private opening = false;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private watch: ReturnType<typeof setTimeout> | null = null;
  /** A limit lowered on suspicion (see `starved`): the one it replaced, and when frames were let go. */
  private trial: { limit: number; at: number } | null = null;
  private disposed = false;
  private reverse = false;
  private sequential = false;
  private history = 0;
  private sharers = 1;
  /** Decode HDR sources at full bit depth (planar read-back) instead of the browser's 8-bit path. */
  private raw = false;
  private rawBroken = false;
  private readonly planes = new WeakMap<VideoSample, PlaneSet>();
  private planeTex: { y: WebGLTexture; u: WebGLTexture; v: WebGLTexture } | null = null;
  private yuvInfo: TextureSource['yuv'] | undefined;

  constructor(
    private readonly glx: Glx,
    private readonly library: MediaLibrary,
    readonly assetId: string,
    /** Per asset, how many decoded frames its decoder lets go unreturned: shared by its cursors. */
    private readonly limits: Map<string, number>,
    /** What is known to be missing of each file's picture: what is found here is written there. */
    private readonly losses: PictureLosses,
    private readonly onFrame: () => void,
  ) {
    this.tex = glx.createTexture();
  }

  /**
   * `reverse`: the wanted time runs backwards (a reversed clip, or J-shuttle). `sequential`: frames
   * are asked for strictly in order (playback, an export); otherwise some picture is kept behind
   * the playhead, for a viewer that may step back. `sharers`: how many cursors are at work, which
   * is how many ways the memory for kept frames is split.
   */
  setMode(reverse: boolean, sequential: boolean, sharers: number): void {
    this.reverse = reverse;
    this.sequential = sequential;
    this.history = sequential ? 0 : HISTORY;
    this.sharers = Math.max(1, sharers);
  }

  get scale(): number {
    return this.media?.videoScale ?? 1;
  }

  get rotation(): 0 | 90 | 180 | 270 {
    return this.media?.rotation ?? 0;
  }

  /** Planar textures for the frame last uploaded, when the high bit-depth path is active. */
  get yuv(): TextureSource['yuv'] | undefined {
    return this.yuvInfo;
  }

  /** Decoded frames held right now. */
  get held(): number {
    return this.buffer.length + (this.incoming?.frames.length ?? 0);
  }

  /** Ask for full bit-depth frames. Takes effect from the next decoded frame. */
  setRaw(raw: boolean): void {
    if (raw === this.raw) return;
    this.raw = raw;
    if (!raw) this.yuvInfo = undefined;
    // Frames already buffered were prepared for the other path; decode afresh. A decoder that is
    // being held back, or was given up on, has none: its next start is the one `request` makes.
    this.uploadedTs = NaN;
    if (this.sink && !this.disposed && !this.problem && performance.now() >= this.holdUntil)
      this.startPump(this.want);
  }

  /** Copy a sample's planes off the decoder so they can be uploaded synchronously later. */
  private async capturePlanes(sample: VideoSample): Promise<void> {
    const fmt = sample.format ? PLANAR_FORMATS[sample.format] : undefined;
    if (!fmt) return;
    try {
      const data = new Uint8Array(sample.allocationSize());
      const layout = await sample.copyTo(data);
      const cs = sample.colorSpace;
      this.planes.set(sample, {
        data,
        layout,
        width: sample.codedWidth,
        height: sample.codedHeight,
        chromaW: Math.ceil(sample.codedWidth / fmt.subX),
        chromaH: Math.ceil(sample.codedHeight / fmt.subY),
        bits: fmt.bits,
        fullRange: cs.fullRange === true,
        matrix: cs.matrix,
      });
    } catch (err) {
      // Some GPU-backed frames cannot be read back; fall back to the 8-bit path for this clip.
      console.warn('[video] planar read-back unavailable, using 8-bit decode', err);
      this.rawBroken = true;
    }
  }

  private uploadPlanes(p: PlaneSet): void {
    const gl = this.glx.gl;
    if (!this.planeTex)
      this.planeTex = {
        y: this.glx.createTexture(),
        u: this.glx.createTexture(),
        v: this.glx.createTexture(),
      };
    const put = (tex: WebGLTexture, plane: PlaneLayout, w: number, h: number) => {
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_ROW_LENGTH, plane.stride >> 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG8, w, h, 0, gl.RG, gl.UNSIGNED_BYTE, p.data, plane.offset);
    };
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    put(this.planeTex.y, p.layout[0], p.width, p.height);
    put(this.planeTex.u, p.layout[1], p.chromaW, p.chromaH);
    put(this.planeTex.v, p.layout[2], p.chromaW, p.chromaH);
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
    const max = (1 << p.bits) - 1;
    const { m, offset } = yuvToRgb(p.matrix, p.bits, p.fullRange);
    this.yuvInfo = { ...this.planeTex, matrix: m, offset, pack: [255 / max, 65280 / max] };
  }

  get hasPicture(): boolean {
    return this.width > 0 && !this.blank;
  }

  /** Whether it is known what is to be seen at `t`: a picture is there, or it is certain that none comes. */
  settled(t: number): boolean {
    return this.upload(t) || this.problem !== null || this.holeAt(t) !== null;
  }

  /** How many decoded pictures of this size fit in this cursor's share of `bytes`. */
  private fits(bytes: number): number {
    // 4:2:0 at 8 bits; the high bit-depth path also holds a 16-bit copy of every plane.
    const each = Math.max(1, this.width * this.height) * (this.raw && !this.rawBroken ? 4.5 : 1.5);
    return Math.floor(bytes / this.sharers / each);
  }

  /**
   * Open the asset's file, once: a file that will not open or decode stays that way until the asset
   * is reset, and `opening` stays set with it. Only a missing file is worth asking for again.
   */
  private open(): void {
    if (this.opening) return;
    this.opening = true;
    void this.library.open(this.assetId).then((m) => {
      if (this.disposed) return;
      const before = this.problem;
      if (typeof m === 'string') this.problem = m;
      else if (!m.video || !m.videoDecodable) this.problem = 'undecodable';
      else {
        this.problem = null;
        this.media = m;
        this.sink = new VideoSampleSink(m.video);
        // Said at once, not when the playhead gets there.
        if (m.videoEnds !== null)
          this.losses.lose(this.assetId, { from: m.videoEnds, to: Infinity, cut: true });
        this.request(this.want);
        return;
      }
      if (m === 'missing') {
        // A collaborator may still be uploading it. Ask to be drawn again in a while: whoever
        // still shows this clip then asks for its frame, and with that for its file. A clip the
        // playhead has left is not asked about any more.
        this.retry = setTimeout(() => {
          this.opening = false;
          this.onFrame();
        }, RETRY_MS);
      }
      if (this.problem !== before) this.notify();
    });
  }

  /** Index of the buffered frame that should be on screen at `t`, or -1. */
  private pick(t: number): number {
    let best = -1;
    for (let i = 0; i < this.buffer.length; i++) {
      const s = this.buffer[i];
      if (s.timestamp <= t + tolerance(s)) best = i;
      else break;
    }
    return best;
  }

  /** Whether the buffer holds exactly the frame that is on screen at `t`. */
  private covers(t: number): boolean {
    const i = this.pick(t);
    if (i < 0) return false;
    // The next frame starts after `t` (or `pick` would have chosen it), so this one is on screen at
    // `t` whatever duration it claims. Some containers give none: MediaRecorder leaves it out on
    // the last frame of every cluster.
    if (i < this.buffer.length - 1) return true;
    const s = this.buffer[i];
    // Half-open interval [start, end), with the same forward tolerance `pick` uses applied to both
    // ends. Without it a frame would also "cover" the instant its successor starts, and an export
    // that outran the decoder would repeat a frame.
    if (t + tolerance(s) < s.timestamp + s.duration) return true;
    // The last frame of a file has no successor, so it holds for any later time. The last one in
    // front of a stretch that does not decode stands in for that stretch, and for no more than that.
    return this.pumpEnded || this.holeAt(t) !== null;
  }

  /** The stretch without a picture that `t` lies in, if it is in one. */
  private holeAt(t: number): Hole | null {
    // Both ends as `covers` has them: a time that no frame covers any more has to lie in the hole.
    for (const h of this.holes) if (t + 0.002 >= h.from && t + 0.002 < h.to) return h;
    return null;
  }

  /**
   * Why the picture at `t` is not the one the file should have there, when it is not, for a clip
   * whose last frame is the one at `last`.
   */
  lossAt(t: number, last: number): Pick<SourceProblem, 'lost' | 'from' | 'cause' | 'cut'> | null {
    const h = this.holeAt(t);
    if (!h) return null;
    return {
      lost: this.holeAt(last) === h ? 'rest' : 'stretch',
      from: h.from,
      ...(h.cause && { cause: h.cause }),
      ...(h.cut && { cut: h.cut }),
    };
  }

  /** Whether the running decode pipeline will produce (or already holds) the frame for `t`. */
  private inRange(t: number): boolean {
    // Nothing better is to be had there, however often it is tried.
    if (this.holeAt(t)) return true;
    // Further than this past the frames in hand, a fresh seek is quicker than decoding up to `t`.
    const reach = this.reverse ? 0.05 : 1.5;
    const first = this.buffer[0];
    if (!first) return this.pumping && t >= this.pumpFrom - EPS && t <= this.pumpTo + reach;
    if (t + tolerance(first) < first.timestamp) return !!this.incoming && t >= this.incoming.from - EPS;
    const last = this.buffer[this.buffer.length - 1];
    // Before the last frame: its neighbours bracket `t`.
    if (t + tolerance(last) < last.timestamp) return true;
    // On the last frame for as long as it says it lasts, or for good when the file ends with it.
    const end = last.timestamp + last.duration;
    if (t + tolerance(last) < end || this.pumpEnded) return true;
    // Past the buffered frames: fine if decoding is still heading there.
    return this.pumping && !this.incoming && t <= Math.max(end, this.pumpTo) + reach;
  }

  /**
   * How well this cursor, running as it is, would serve a clip that wants the frame at `t` with the
   * time moving the given way: 2 when it holds that frame, 1 when its decoder is on the way there,
   * 0 when it would have to seek like a new one. Where it found nothing to decode it serves nobody
   * else: that is the fate of the clip that ran into the damage, and one that has not may find that
   * it was the decoder that failed and not the file.
   */
  serves(t: number, reverse: boolean): 0 | 1 | 2 {
    if (this.disposed || this.problem || this.holeAt(t) || reverse !== this.reverse) return 0;
    if (!this.inRange(t)) return 0;
    return this.covers(t) ? 2 : 1;
  }

  /** Ask for the frame at media time `t` (seconds, relative to the first video sample). */
  request(t: number): void {
    this.want = t;
    this.lastUsed = performance.now();
    if (this.disposed) return;
    if (!this.sink) {
      this.open();
      return;
    }
    if (this.givenUp(t)) {
      // Frames asked for in order (playback, an export) go on from the one that would not decode
      // and share its fate, however far a fast clip moves through its file from one to the next:
      // nothing is started for them. Damage is often local though. A viewer at rest that asks for
      // another part of the file gets a new try, and one that steps on frame by frame takes the
      // verdict along.
      if (this.sequential) return;
      const near = Math.abs(t - this.gaveUpAt) <= ELSEWHERE;
      this.gaveUpAt = t;
      if (near) return;
      this.failures = 0;
      this.fruitless = 0;
      this.startPump(t);
      return;
    }
    if (this.inRange(t)) {
      this.trim();
      this.resume?.();
      if (this.reverse) this.runBefore();
      return;
    }
    // A seek is already in flight and has not produced anything yet: let it land first so fast
    // scrubbing always shows *something*. The pump re-checks `want` when its first frame arrives, and
    // when it finds that there is none. It may have found that already, and wait for the playhead.
    if (this.pumping && this.buffer.length === 0 && performance.now() - this.pumpStartedAt < 300) {
      this.resume?.();
      return;
    }
    if (performance.now() < this.holdUntil) return;
    this.startPump(t);
  }

  /** Whether `t` lies in a rest of the file that no decoder is started for any more. */
  private givenUp(t: number): boolean {
    const h = this.holeAt(t);
    return !!h && h.to === Infinity && !h.cut && !this.pumping;
  }

  /** The most decoded frames this cursor's decoder has been seen to spare (see `starved`). */
  private get limit(): number {
    return this.limits.get(this.assetId) ?? Infinity;
  }

  /**
   * Going backwards a whole run of frames is kept: up to 48, within ~256 MB of decoded pictures
   * between all cursors.
   */
  private maxRun(): number {
    return Math.max(8, Math.min(48, this.fits(256 * MIB)));
  }

  /** The run that may be held right now: while its decoder is still at work, only what that can spare. */
  private runCap(): number {
    return this.pumping && !this.incoming ? Math.min(this.maxRun(), this.limit) : this.maxRun();
  }

  /**
   * Frames kept behind a playhead that may step back: up to a dozen and ~96 MB between all
   * cursors, and no more than the decoder can spare on top of the frames around the playhead.
   */
  private maxHistory(): number {
    if (this.history <= 0) return 0;
    const most = Math.min(Math.floor(HISTORY_FRAMES / this.sharers), this.fits(96 * MIB));
    return Math.max(0, Math.min(most, this.limit - MIN_HELD));
  }

  /** Release the frames furthest behind the one on screen, beyond what is kept for going back. */
  private trim(): void {
    const cur = this.pick(this.want);
    let drop: number;
    // Going backwards the frames behind the wanted time are the ones about to be shown.
    if (this.reverse) drop = Math.min(cur, this.buffer.length - this.runCap());
    else {
      drop = Math.max(0, cur - this.maxHistory());
      while (drop < cur && this.buffer[drop].timestamp < this.want - this.history - EPS) drop++;
    }
    if (drop <= 0) return;
    for (let i = 0; i < drop; i++) this.buffer[i].close();
    this.buffer.splice(0, drop);
    // The frame that stood in for a stretch without a picture goes, and the stretch with it: whoever
    // comes back to it starts anew.
    const { timestamp } = this.buffer[0];
    this.holes = this.holes.filter((h) => h.to > timestamp + EPS);
  }

  /** How far behind `t` a new decode run should start. */
  private lead(t: number): number {
    if (this.reverse) return BACK_RUN;
    // The playhead stepped off the back of what is buffered, and its next steps will go the same
    // way: decode the stretch behind `t` in one pass instead of seeking again for every frame.
    const from = this.buffer.length ? this.buffer[0].timestamp : this.pumping ? this.pumpFrom : NaN;
    return this.history > 0 && t < from && from - t <= 1 ? this.history : 0;
  }

  /** Start (or, with null, stop) waiting for the decoder of pump `id` to deliver its next frame. */
  private expect(id: number | null): void {
    if (this.watch) clearTimeout(this.watch);
    this.watch = id === null ? null : setTimeout(() => this.starved(id), STARVED_MS);
  }

  /**
   * The decoder has delivered nothing for a while although it was asked to. Hardware decoders draw
   * their pictures from a pool of fixed size and stop when it is empty, which is when all of it is
   * held here as decoded frames. Only frames of the decoder now at work count for that; before it
   * has delivered any, it is simply still seeking. What is held beyond the frames around the
   * playhead is a convenience, so let the furthest ones go and take the number held as what such
   * a decoder can spare. A stalled download looks the same from here; `arrived` tells the two
   * apart afterwards.
   */
  private starved(id: number): void {
    this.watch = null;
    const mine = this.incoming ? this.incoming.frames : this.buffer;
    const held = mine.length;
    if (id !== this.pumpId || this.disposed || held <= MIN_HELD) return;
    this.trial = { limit: this.trial?.limit ?? this.limit, at: performance.now() };
    this.limits.set(this.assetId, Math.max(MIN_HELD, Math.min(this.limit, held) - 4));
    if (this.incoming) while (mine.length > this.limit) mine.shift()!.close();
    else this.trim();
    if (mine.length < held) this.expect(id);
  }

  /**
   * A frame came out of the decoder. If frames were let go for it a moment ago and it answered at
   * once, it had indeed run out of pictures and the lower limit stands. If it took its time all the
   * same, it was busy with something else (a long seek, a slow connection) and the limit is undone.
   */
  private arrived(): void {
    if (!this.trial) return;
    if (performance.now() - this.trial.at > CONFIRM_MS) {
      if (Number.isFinite(this.trial.limit)) this.limits.set(this.assetId, this.trial.limit);
      else this.limits.delete(this.assetId);
    }
    this.trial = null;
  }

  private dropIncoming(): void {
    for (const s of this.incoming?.frames ?? []) s.close();
    this.incoming = null;
  }

  /** Frames from `from` on, in presentation order and on this clip's time base, while pump `id` is current. */
  private async *frames(id: number, from: number, until = Infinity): AsyncGenerator<VideoSample, void> {
    const { videoStart: offset, inOrder } = this.media!;
    this.expect(id);
    try {
      for await (const sample of this.sink!.samples(from + offset, until + offset)) {
        this.arrived();
        if (id !== this.pumpId || this.disposed) {
          sample.close();
          return;
        }
        this.expect(null);
        const late = inOrder ? lateness(sample) : 0;
        this.displaced = late > 0;
        sample.setTimestamp(sample.timestamp + late - offset);
        if (this.raw && !this.rawBroken) {
          await this.capturePlanes(sample);
          if (id !== this.pumpId || this.disposed) {
            sample.close();
            return;
          }
        }
        // The consumer may hold on here for as long as it likes (back-pressure); the decoder is
        // only being waited for again once it asks for the next frame.
        yield sample;
        if (id === this.pumpId && !this.disposed) this.expect(id);
      }
    } finally {
      if (id === this.pumpId) this.expect(null);
    }
  }

  private startPump(t: number): void {
    const lead = this.lead(t);
    const id = ++this.pumpId;
    for (const s of this.buffer) s.close();
    this.buffer = [];
    this.holes = [];
    this.dropIncoming();
    this.floor = -1;
    this.pumping = true;
    this.pumpEnded = false;
    this.pumpStartedAt = performance.now();
    this.resume?.();
    this.pumpTo = t;
    // Behind the place where a file was cut off there is nothing to start on, and the search for it
    // would begin at the front of the file. The last frame there is comes from just before it.
    const end = this.media!.videoEnds;
    void this.pump(id, Math.max(0, (end === null ? t : Math.min(t, end - EPS)) - lead));
  }

  /**
   * Fill the buffer from `from` on, for as long as this is the current pump. Where the decoder
   * stops on an error, or gives nothing, that costs the stretch up to the next key frame it starts
   * from again: the frames of a key frame need none of what comes before it. A stretch that is
   * passed over is noted in `holes`, and decoding goes on behind it when the playhead comes near.
   */
  private async pump(id: number, from: number): Promise<void> {
    const current = () => id === this.pumpId && !this.disposed;
    const asked = this.want;
    let start = from;
    /** The stretch behind which this start was put, until it gives a frame. */
    let hole = null as Hole | null;
    /** A key frame that gives nothing, while the last good frame in front of it is looked for. */
    let dead = null as Hole | null;
    /** Something was left out where this began, so it was begun again in front of that. */
    let steppedBack = false;
    for (;;) {
      this.pumpFrom = start;
      this.pumpTo = Math.max(this.pumpTo, start);
      let delivered = false;
      let failure: { err: unknown } | null = null;
      /** Where to start instead, to see what there is in front of `start`. */
      let earlier: number | null = null;
      try {
        for await (const sample of this.frames(id, start)) {
          const had = this.found();
          if (!delivered && start + tolerance(sample) < sample.timestamp) {
            // A frame is on screen at any time from the first on, so what should be there has been
            // left out: a key frame can be so damaged that it is not taken for one any more, or the
            // decoder has passed over a packet. What stays up there is the last good frame in front
            // of it, and from there on it shows how much is missing.
            const key: number = hole?.from ?? (await this.keyAt(start));
            const front = hole || key < start - EPS ? key : await this.keyAt(key - 0.001);
            if (!current()) {
              sample.close();
              return;
            }
            if (!hole && !steppedBack && front < start - EPS) {
              sample.close();
              earlier = front;
              break;
            }
            hole = { ...hole, from: key, to: sample.timestamp };
            this.holes = [];
            this.passOver(hole);
          }
          const last = this.buffer[this.buffer.length - 1];
          if (delivered && (steppedBack || this.suspect(last, sample))) {
            const from = await this.passedOver(last, sample.timestamp);
            if (!current()) {
              sample.close();
              return;
            }
            if (from !== null) this.passOver({ from, to: sample.timestamp });
          }
          delivered = true;
          this.failures = 0;
          this.fruitless = 0;
          this.losses.shown(this.assetId, sample.timestamp, endOf(sample));
          hole = null;
          this.buffer.push(sample);
          this.trim();
          // On the way there from a key frame further back it is not yet a picture to look at.
          this.came(had, sample.timestamp >= from - EPS);
          if (!current()) return;
          if (!this.inRange(this.want)) {
            // The playhead moved on while this seek was in flight. Before going after the next
            // one, put this picture up if it is closer to the playhead than the one on screen: a
            // scrub that outruns the decoder then keeps moving instead of freezing until it rests.
            this.upload(this.want);
            this.startPump(this.want);
            return;
          }
          // Back-pressure: wait while we are far enough ahead of what is being asked for.
          while (current() && this.full()) await this.resumed();
          if (!current()) return;
        }
      } catch (err) {
        if (!current()) return;
        console.warn('[video] decode error', err);
        this.library.doubt(this.assetId);
        failure = { err };
      }
      if (!current()) return;
      if (earlier !== null) {
        start = earlier;
        steppedBack = true;
        continue;
      }
      if (delivered && !failure) {
        // That is the end of the file, unless there should be more of it.
        const missing = await this.missingAtEnd();
        if (!current()) return;
        if (missing) this.passOver(missing);
        this.pumpEnded = true;
        break;
      }

      const cause = failure ? { cause: describeCause(failure.err) } : {};
      if (delivered) {
        const last = this.buffer[this.buffer.length - 1];
        const next = await this.keyAfter(last.timestamp);
        // Looked for from a key frame further back, it has only come up to the one known to be dead.
        hole = { ...cause, ...dead, from: endOf(last), to: dead && next >= dead.from - EPS ? dead.to : next };
      } else if (hole) {
        // The key frame behind the damage is damaged too.
        const n = ++this.fruitless - CLOSE_STARTS;
        hole.to =
          this.fruitless > FRUITLESS_STARTS
            ? Infinity
            : await this.keyAfter(hole.to, n > 0 ? hole.to + 2 ** n / 8 : hole.to);
      } else if (dead) {
        // There is no picture in front of it either.
        hole = { ...dead, from: start };
      } else {
        // The decoder threw before its first frame, or had nothing to give. Started again at once it
        // does the same, so each new start waits longer than the one before. They begin at the key
        // frame: when it is damage that lies between that and the frame that was asked for, what
        // comes before the damage is found with them. Where damage is known of, nothing is waited for.
        const at = start;
        const known = this.losses.of(this.assetId).some((l) => at >= l.from - 0.25 && at < l.to);
        const wait = known ? 0 : RESTART_MS[this.failures];
        if (wait) {
          this.failures++;
          this.holdUntil = performance.now() + wait;
          await new Promise((resolve) => setTimeout(resolve, wait));
          if (!current()) return;
          if (!this.inRange(this.want)) {
            this.startPump(this.want);
            return;
          }
        }
        const { videoEnds } = this.media!;
        const wanted = videoEnds === null ? this.want : Math.min(this.want, videoEnds - EPS);
        const key = await this.keyAt(Math.max(start, wanted));
        if (!current()) return;
        if (wait || (known && Math.abs(key - start) > EPS)) {
          start = key;
          continue;
        }
        const found: Hole = { ...cause, from: key, to: await this.keyAfter(key) };
        if (!current()) return;
        if (++this.fruitless > FRUITLESS_STARTS) found.to = Infinity;
        // The last good frame in front of it is what stays up. Where one start after the other
        // gives nothing there is none, and it is not looked for each time.
        const before = this.fruitless === 1 && key > 0 ? await this.keyAt(key - 0.001) : key;
        if (!current()) return;
        if (before < key) {
          dead = found;
          start = before;
          continue;
        }
        hole = found;
      }
      if (!current()) return;
      dead = null;
      if (failure && isReadFailure(failure.err)) Object.assign(hole, { to: Infinity, unread: true });
      this.passOver(hole);
      this.notify();
      if (hole.to === Infinity) {
        this.gaveUpAt = this.want;
        break;
      }
      const { to } = hole;
      // While frames are asked for in order it is known that the playhead will get there.
      const near = () => this.want >= to - (this.sequential && !this.reverse ? RESUME_LEAD : 0.1);
      this.pumpTo = Math.max(this.pumpTo, to);
      while (current()) {
        // The playhead moved on while this was being found out, to where this pump does not lead.
        if (this.want !== asked && !this.inRange(this.want)) {
          this.startPump(this.want);
          return;
        }
        if (near()) break;
        await this.resumed();
      }
      if (!current()) return;
      start = to;
    }
    this.pumping = false;
    this.notify();
  }

  /** Wait until something is asked for, or another pump takes over. */
  private async resumed(): Promise<void> {
    await new Promise<void>((resolve) => (this.resume = resolve));
    this.resume = null;
  }

  /** There is no picture in `hole`: note it, or that it reaches further than was thought. */
  private passOver(hole: Hole): void {
    if (!this.holes.includes(hole)) this.holes.push(hole);
    const { unread, ...loss } = hole;
    if (!unread) this.losses.lose(this.assetId, loss);
  }

  /** Whether it is worth asking for what lies between two frames that follow one another: see `passedOver`. */
  private suspect(last: VideoSample, next: VideoSample): boolean {
    return this.displaced || next.timestamp - endOf(last) > CUT_SHORT;
  }

  /**
   * Where the picture ends that `last` has, when something is missing between it and the frame at
   * `next`: the decoder has passed over a packet without a word, or the packets are not in the file any
   * more. Null when `last` is simply up for that long.
   */
  private async passedOver(last: VideoSample, next: number): Promise<number | null> {
    const from = endOf(last);
    if (next <= from + tolerance(last)) return null;
    const { video, videoStart } = this.media!;
    const packet = await new EncodedPacketSink(video!)
      .getPacket(next + videoStart - UNSHOWN, { metadataOnly: true })
      .catch(() => null);
    if (packet && packet.timestamp - videoStart > last.timestamp + UNSHOWN) return from;
    return next - from > CUT_SHORT && (await this.soundBreaksOff(from, next)) ? from : null;
  }

  /**
   * Whether the sound of the file breaks off with the picture at `from` and comes back with it at `to`.
   * Of a damaged WebM everything is left out up to the next place that can be read. A film in which
   * nothing moves for a while has no pictures there either, but its sound goes on.
   */
  private async soundBreaksOff(from: number, to: number): Promise<boolean> {
    const { audio, videoStart } = this.media!;
    if (!audio) return false;
    const packets = new EncodedPacketSink(audio);
    const metadataOnly = true;
    const middle = (from + to) / 2 + videoStart;
    const last = await packets.getPacket(middle, { metadataOnly }).catch(() => null);
    const next = last && (await packets.getNextPacket(last, { metadataOnly }).catch(() => null));
    if (!next) return false;
    const start = last.timestamp + last.duration - videoStart;
    const end = next.timestamp - videoStart;
    // Sound lies some frames ahead of its picture in a file whose pictures are not in their order.
    const near = Math.abs(start - from) <= CUT_SHORT && Math.abs(end - to) <= CUT_SHORT;
    return near && end - start > (to - from) / 2;
  }

  /** The key frame at which decoding begins for the frame at `t`. */
  private async keyAt(t: number): Promise<number> {
    const { video, videoStart } = this.media!;
    const key = await new EncodedPacketSink(video!)
      .getKeyPacket(t + videoStart + EPS, { metadataOnly: true })
      .catch(() => null);
    return key ? Math.min(t, Math.max(0, key.timestamp - videoStart)) : 0;
  }

  /** The first key frame that comes after the frame at `t`, and not before `least`. `Infinity` when there is none. */
  private async keyAfter(t: number, least = t): Promise<number> {
    const { video, videoStart, videoEnds } = this.media!;
    const packets = new EncodedPacketSink(video!);
    const from = Math.max(t, least);
    let at: number;
    try {
      const metadataOnly = true;
      let packet = await packets.getPacket(from + videoStart + EPS, { metadataOnly });
      packet &&= await packets.getNextKeyPacket(packet, { metadataOnly });
      at = packet ? packet.timestamp - videoStart : Infinity;
    } catch (err) {
      at = isReadFailure(err) ? Infinity : await this.keyBeyond(from);
    }
    return videoEnds !== null && at >= videoEnds - EPS ? Infinity : at;
  }

  /**
   * The first key frame after `from` that can be got at, where the way there cannot be walked from
   * packet to packet: what is damaged is not a picture but how the file holds them. One that has a
   * list of its key frames leads past that when it is asked for a later time.
   */
  private async keyBeyond(from: number): Promise<number> {
    const { video, videoStart } = this.media!;
    const packets = new EncodedPacketSink(video!);
    const keyAt = async (t: number): Promise<number> => {
      const key = await packets.getKeyPacket(t + videoStart, { metadataOnly: true }).catch(() => null);
      return key && key.timestamp - videoStart > from + EPS ? key.timestamp - videoStart : Infinity;
    };
    let last = await keyAt(Infinity);
    for (let least = from; last < Infinity && last - least > 0.1;) {
      const middle = (least + last) / 2;
      const key = await keyAt(middle);
      if (key < last) last = key;
      else least = middle;
    }
    return last;
  }

  /**
   * Decoding came to the end of the file. What it should have had pictures for behind the last, or null
   * when that is simply where it ends. The packets can be missing, and then the file was cut off. Or
   * they are there and hold nothing, and some decoders pass over that without a word.
   */
  private async missingAtEnd(): Promise<Hole | null> {
    const { video, videoStart, videoEnds } = this.media!;
    if (videoEnds !== null) return { from: videoEnds, to: Infinity, cut: true };
    const from = endOf(this.buffer[this.buffer.length - 1]);
    const packets = new EncodedPacketSink(video!);
    const last = await packets.getPacket(Infinity, { metadataOnly: true }).catch(() => null);
    if (!last || last.timestamp - videoStart <= from + CUT_SHORT) return null;
    const there = await packets.getPacket(Infinity).catch(() => null);
    return { from, to: Infinity, ...(!there && { cut: true }) };
  }

  /**
   * Going backwards the playhead walks towards the start of the buffered run. Decode the stretch
   * in front of it while the run's first frames are still to be shown, so that playback carries on
   * across the join instead of stopping for a seek every `BACK_RUN` seconds.
   */
  private runBefore(): void {
    const first = this.buffer[0];
    if (this.incoming || !first) return;
    if (first.timestamp <= Math.max(EPS, this.floor) || this.want - first.timestamp > BACK_LEAD) return;
    // The run in hand has to reach the playhead first; until then its decoder is still needed.
    if (!this.covers(this.want)) return;
    // Room for the new run comes from the far end of this one, which the playhead has passed. The
    // frame after the one on screen stays: it is what says the one on screen is the right one.
    const room = this.maxRun() - (this.pick(this.want) + 2);
    if (room < 8) return;
    const take = Math.min(room, this.limit);
    while (this.buffer.length - 2 > this.pick(this.want)) {
      this.buffer.pop()!.close();
      this.pumpEnded = false;
    }
    const end = endOf(this.buffer[this.buffer.length - 1]);
    this.holes = this.holes.filter((h) => h.from <= end + EPS);
    // From here on the decoder of this run would only add frames the playhead is moving away from.
    const id = ++this.pumpId;
    this.resume?.();
    const until = first.timestamp;
    // No longer than there is room for, or than its decoder can spare: frames decoded only to be
    // let go again are wasted work. How far apart frames are shows in the ones in hand; a single
    // frame (a seek that landed on the last one of a file) has only its own duration to go by,
    // and not even that when its container gave it none.
    const n = this.buffer.length;
    const step = n > 1 ? (this.buffer[n - 1].timestamp - until) / (n - 1) : first.duration;
    const span = step > 0 ? Math.min(BACK_RUN, take * step) : BACK_RUN;
    const run = { from: Math.max(0, until - span), frames: [] as VideoSample[] };
    this.incoming = run;
    this.pumping = true;
    void (async () => {
      let complete = false;
      let gap = false;
      try {
        for await (const sample of this.frames(id, run.from, until)) {
          const last = run.frames[run.frames.length - 1];
          // Something is missing in the middle: that is for a pump to look into, and to note.
          gap =
            !!last && this.suspect(last, sample) && (await this.passedOver(last, sample.timestamp)) !== null;
          if (gap || id !== this.pumpId || sample.timestamp >= until - EPS) {
            sample.close();
            break;
          }
          run.frames.push(sample);
          // Too long a run loses its far end, and the next one starts that much sooner.
          if (run.frames.length > Math.min(take, this.limit)) run.frames.shift()!.close();
        }
        const last = run.frames[run.frames.length - 1];
        // Or between the run and what it leads up to.
        if (!gap && last && id === this.pumpId && until - endOf(last) > CUT_SHORT)
          gap = (await this.passedOver(last, until)) !== null;
        complete = !gap;
      } catch (err) {
        if (id === this.pumpId && !this.disposed) {
          console.warn('[video] decode error', err);
          this.library.doubt(this.assetId);
        }
      }
      // Whoever superseded this run has taken its frames with it.
      if (id !== this.pumpId || this.disposed) return;
      this.incoming = null;
      this.pumping = false;
      // The run joins on only if it is whole and the frame it leads up to is still the first one
      // buffered (the cursor may have stopped going backwards and let that frame go meanwhile).
      const head = this.buffer[0];
      if (complete && run.frames.length && head && Math.abs(head.timestamp - until) < EPS)
        this.buffer = run.frames.concat(this.buffer);
      else {
        for (const s of run.frames) s.close();
        this.floor = until;
      }
      this.notify();
    })();
  }

  /** Should the decode pipeline pause? */
  private full(): boolean {
    if (this.reverse) {
      // Decode up to just past the wanted frame, then hold the whole run for backwards stepping.
      const last = this.buffer[this.buffer.length - 1];
      return this.buffer.length > this.runCap() || (!!last && last.timestamp > this.want + 0.1);
    }
    let n = 0;
    for (const s of this.buffer) if (s.timestamp > this.want + EPS) n++;
    return n >= AHEAD;
  }

  /** Let whoever waits in `ready` look again. */
  private wake(): void {
    const w = this.waiters;
    this.waiters = [];
    for (const fn of w) fn();
  }

  private notify(): void {
    this.wake();
    this.shownAt = performance.now();
    this.onFrame();
  }

  /** What is known of the time that is wanted: its frame, or that there is none. Null until then. */
  private found(): VideoSample | Hole | null {
    return this.covers(this.want) ? this.buffer[this.pick(this.want)] : this.holeAt(this.want);
  }

  /**
   * A frame was decoded, and `had` is what had been found until then. The one that is wanted is told
   * of at once, and the ones behind it not at all: they are for later. On the way there every one is a
   * picture to look at (`looks`), but each of them has the whole viewer drawn once more, and where
   * that takes as long as decoding the wanted one comes that much later. A few of them are enough to
   * see that something moves.
   */
  private came(had: VideoSample | Hole | null, looks: boolean): void {
    const has = this.found();
    // Whether it `looks` says nothing of the wanted one: that can begin a little before the time that
    // was asked for, in a file that rounds its times.
    const now = has ? has !== had : looks && performance.now() - this.shownAt >= ON_THE_WAY_MS;
    if (now) this.notify();
    else this.wake();
  }

  /**
   * Resolve once the exact frame for `t` is buffered. When that cannot be had the answer says why,
   * and whatever picture is nearest stays in use.
   */
  async ready(t: number, timeoutMs = 8000): Promise<SourceFault | null> {
    this.request(t);
    const deadline = performance.now() + timeoutMs;
    while (!this.problem && !this.disposed && !this.covers(t) && !this.holeAt(t)) {
      if (performance.now() > deadline) return 'timeout';
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 250);
        this.waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
      // Reverse cursors and end-of-stream may need a restart to reach `t`.
      if (!this.pumping && !this.covers(t) && !this.problem) this.request(t);
    }
    return this.problem ?? (this.holeAt(t) ? 'decode-error' : null);
  }

  /**
   * The buffered frame to put on screen for `t`: the exact one when it is there. While the decoder
   * is still on its way, the frame it has reached replaces the picture already up only when it lies
   * between that picture and `t`. A seek then never takes the viewer away from the playhead, and
   * never past it either: going backwards, the frames of a run that precede `t` are yet to come.
   */
  private choose(t: number): VideoSample | null {
    const i = this.pick(t);
    const s = this.buffer[Math.max(i, 0)];
    // Where nothing decodes, the frame behind the damage is not to be seen before its time.
    if (!s || (i < 0 && this.holeAt(t))) return null;
    if (!this.hasPicture || Number.isNaN(this.uploadedTs) || (i >= 0 && this.covers(t))) return s;
    const ahead = s.timestamp - t;
    const shown = this.uploadedTs - t;
    return ahead * shown >= 0 && Math.abs(ahead) < Math.abs(shown) ? s : null;
  }

  /** The second of the file at which the frame that is up begins, when one is. */
  get shownAtSource(): number | undefined {
    return Number.isNaN(this.uploadedTs) ? undefined : this.uploadedTs;
  }

  /** And the second at which it ends. */
  get shownUntil(): number | undefined {
    return Number.isNaN(this.uploadedTs) ? undefined : this.uploadedEnd;
  }

  /** Upload the best available frame for `t` and return whether there is any picture at all. */
  upload(t: number): boolean {
    this.lastUsed = performance.now();
    const s = this.choose(t);
    if (!s) {
      // There is no picture at `t`, nor was one found in front of it that could stand in. What is up
      // is from elsewhere in the file, and an export would leave the clip out there. Where the file
      // could not be read, that is as much as there is.
      const hole = this.holeAt(t);
      if (hole && !hole.unread) {
        this.uploadedTs = NaN;
        this.blank = true;
      }
      return this.hasPicture;
    }
    if (s.timestamp === this.uploadedTs) return this.hasPicture;
    const gl = this.glx.gl;
    const planes = this.raw && !this.rawBroken ? this.planes.get(s) : undefined;
    // The planes that are read back are those of the colours alone.
    this.clear = !planes && s.hasAlpha === true;
    if (planes) this.uploadPlanes(planes);
    else {
      this.yuvInfo = undefined;
      try {
        const src = s.toCanvasImageSource();
        gl.bindTexture(gl.TEXTURE_2D, this.tex);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        // The colours of a video say nothing of how see-through they are, and everything here works
        // with what is left of them: unasked, half of a red came out as all of it, added to what
        // is below.
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, this.clear);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, src as TexImageSource);
      } catch (err) {
        console.warn('[video] upload failed', err);
        return this.hasPicture;
      } finally {
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      }
    }
    // Layout works in square pixels; anamorphic footage stores fewer columns than it shows.
    this.width = s.squarePixelWidth;
    this.height = s.squarePixelHeight;
    this.uploadedTs = s.timestamp;
    this.uploadedEnd = endOf(s);
    this.blank = false;
    this.version++;
    return true;
  }

  dispose(): void {
    this.disposed = true;
    this.pumpId++;
    if (this.retry) clearTimeout(this.retry);
    this.expect(null);
    for (const s of this.buffer) s.close();
    this.buffer = [];
    this.dropIncoming();
    this.resume?.();
    // There is nothing new to draw: a cursor is let go when the picture no longer uses it.
    this.wake();
    const gl = this.glx.gl;
    gl.deleteTexture(this.tex);
    if (this.planeTex) {
      gl.deleteTexture(this.planeTex.y);
      gl.deleteTexture(this.planeTex.u);
      gl.deleteTexture(this.planeTex.v);
    }
  }
}

// ────────────────────────────────────────────────────────────── manager ──

/**
 * HDR sources are decoded at full bit depth only on HDR timelines. On SDR timelines the browser's
 * own (GPU, zero-copy) HDR→SDR conversion is both faster and exactly what the viewer expects.
 */
function wantsRaw(project: Project, assetId: string): boolean {
  if (!isHdrMode(project.settings.colorMode)) return false;
  return isHdrSpace(resolveInputSpace(project.assets[assetId]));
}

/**
 * Texels kept per frame pixel a still can cover, so that what enlarges it beyond its clip's own
 * scale (an animation preset, an effect, a transition) still has detail to show.
 */
const STILL_OVERSAMPLE = 2;
/** The most pixels a drawing (SVG) is drawn with, however far it is zoomed into: 64 MiB of them. */
const DRAWN_PIXELS = 4096 * 4096;
const STILL_RETRY_MS = 3000;

/**
 * The fraction of a still's own resolution worth holding on the GPU for `clip` in a frame drawn at
 * `frameW` x `frameH`: enough to fill that frame, or for the largest the clip ever draws it when
 * that is more (a zoom, scale keyframes, a picture placed at its own size). A 24-megapixel photo in
 * an HD frame then takes a third of the 96 MB it would at full size, and a still no larger than the
 * frame is left alone.
 */
function stillDetail(clip: Clip, project: Project, frameW: number, frameH: number): number {
  const asset = clip.assetId ? project.assets[clip.assetId] : undefined;
  if (!asset || !(asset.width > 0) || !(asset.height > 0)) return 1;
  // A preview draws fewer pixels than the project has, and how many changes as it adapts. A still
  // is not decoded anew for that: the project's size is the least to provide for. An export can
  // be several times larger, and layout grows with it.
  const width = Math.max(project.settings.width, frameW);
  const height = Math.max(project.settings.height, frameH);
  const kx = width / asset.width;
  const ky = height / asset.height;
  const fill = Math.max(kx, ky);
  const own = height / project.settings.height;
  const fit = clip.fit === 'none' ? own : clip.fit === 'contain' ? Math.min(kx, ky) : fill;
  let scale = Math.max(Math.abs(clip.scaleX), Math.abs(clip.scaleY));
  for (const k of clip.keyframes.scaleX ?? []) scale = Math.max(scale, Math.abs(k.v));
  for (const k of clip.keyframes.scaleY ?? []) scale = Math.max(scale, Math.abs(k.v));
  // In eighths, so that nudging a zoom does not ask for a new decode each time. A drawing has more to
  // show than its own size, and is drawn as large as it is seen.
  const detail = Math.ceil(Math.max(fill, fit * scale) * STILL_OVERSAMPLE * 8) / 8;
  return Math.min(detail, isVector(asset) ? Math.sqrt(DRAWN_PIXELS / (asset.width * asset.height)) : 1);
}

interface ImageEntry {
  tex: WebGLTexture | null;
  /** Size of the original. Layout works in these pixels whatever the size of the texture. */
  width: number;
  height: number;
  /** Fraction of the original's resolution in `tex`, and the largest fraction asked for so far. */
  detail: number;
  want: number;
  bytes: number;
  /** Value of the manager's use counter when this was last asked for. */
  used: number;
  state: 'loading' | 'ready' | 'failed';
  fault: SourceFault | null;
  busy: boolean;
  retryAt: number;
  /** Settles when the texture holds the detail asked for, or loading failed. */
  promise: Promise<void>;
}

interface GenEntry {
  tex: WebGLTexture;
  width: number;
  height: number;
  used: number;
  /** Size of the texture, which is smaller than the drawing when that would not fit one. */
  texels: [number, number];
}

const bytesOf = ({ texels: [w, h] }: GenEntry): number => w * h * 4;

/** A title with one of its words given a colour or a box: what is drawn on is kept, and drawn on again for the next word. */
interface SpokenEntry extends GenEntry {
  fbo: WebGLFramebuffer;
  /** The words where they stand in the drawing. */
  layout: TextLayout;
  parts: WordPart[];
  /** Which word it shows now and in which colour, and how often that has changed. */
  said: string;
  version: number;
}

interface LutEntry {
  tex: WebGLTexture | null;
  size: number;
  state: 'loading' | 'ready' | 'failed';
  fault: SourceFault | null;
  promise: Promise<void>;
}

/** What a `SourceManager` holds at the moment. */
export interface SourceStats {
  /** Open video decoders, and the decoded frames they are holding. */
  decoders: number;
  frames: number;
  /** Still textures and the bytes of their top mip level. */
  stills: number;
  stillBytes: number;
  /** Textures of titles, shapes and plain colours, and how large they are together. */
  drawings: number;
  drawingBytes: number;
}

/** A video clip that playback is about to reach, and the first frame it will show. */
export interface UpcomingClip {
  /** Which showing of the clip it is, as the layer that will draw it says (`ClipLayer.key`). */
  key: string;
  assetId: string;
  /** Whether its file runs backwards while the timeline plays forwards (`ClipLayer.backwards`). */
  backwards: boolean;
  /** Seconds into the clip's file. */
  sourceTime: number;
}

/**
 * Call `visit` for every clip layer of `desc` and of the frames that the compound clips in it
 * show, down to the last. `top` is the clip of `desc` itself that a layer is drawn through: its own
 * clip, for a layer of `desc`.
 */
function eachLayer(desc: FrameDesc, visit: (l: ClipLayer, top: Clip) => void, through?: Clip): void {
  for (const layer of desc.layers) {
    if (layer.kind === 'clip') layerAndInside(layer.layer, visit, through);
    else {
      if (layer.a) layerAndInside(layer.a, visit, through);
      if (layer.b) layerAndInside(layer.b, visit, through);
    }
  }
}

function layerAndInside(l: ClipLayer, visit: (l: ClipLayer, top: Clip) => void, through?: Clip): void {
  const top = through ?? l.clip;
  visit(l, top);
  if (l.inner) eachLayer(l.inner, visit, top);
}

export class SourceManager implements SourceProvider {
  /** Called whenever new pixels become available, so a paused viewer can redraw. */
  onInvalidate: () => void = () => {};

  /** The decoder of every showing of a video clip, by the key of its layer (`ClipLayer.key`). */
  private readonly cursors = new Map<string, VideoCursor>();
  /** The showings whose decoders were started ahead of them (see `prewarm`), by the same keys. */
  private readonly ahead = new Set<string>();
  /** Stills and LUTs that were said not to decode (see `reportUndecodable`). */
  private readonly reported = new Set<string>();
  private readonly images = new Map<string, ImageEntry>();
  private readonly gens = new Map<string, GenEntry | SpokenEntry>();
  private readonly luts = new Map<string, LutEntry>();
  /** What each asset's decoder was seen to spare in decoded frames, kept across its cursors. */
  private readonly spare = new Map<string, number>();
  /** +1 when the timeline plays forward, -1 when shuttling backwards. */
  direction: 1 | -1 = 1;
  /**
   * True while frames are asked for strictly in order (playback, export). Nothing behind the
   * playhead is worth keeping then, neither frames nor the decoder of a clip that has left the
   * picture, and a decoder that would not start is not tried again for the frames that follow.
   * Otherwise (paused, scrubbing) each decoder keeps about half a second of frames behind it, so
   * that stepping back is served from memory instead of a seek per frame, the decoders used last
   * stay for a while, and one that would not start gets a new try in another part of its file.
   */
  sequential = false;
  /**
   * Bytes of still-image texture to keep. Beyond it the stills drawn longest ago are released (and
   * decoded again if they come back); the ones in the frame being drawn always stay.
   */
  stillBudget = 384 * MIB;
  /** Bytes of titles, shapes and plain colours to keep, by the same rule. */
  genBudget = 256 * MIB;
  /**
   * Fonts that were asked about: the pending load, or null when there is nothing (more) to wait
   * for. Each is asked about once for as long as the document has the faces it has. A face whose
   * file cannot be fetched never loads however often it is requested, while `check` goes on
   * answering false; and asking `check` about a font that is there costs more, on every frame, than
   * the rest of what a title needs to be drawn again.
   */
  private readonly fonts = new Map<string, Promise<void> | null>();
  /** How many faces the document had when the answers in `fonts` were given. */
  private fontFaces = -1;
  private pass = 0;
  private uses = 0;
  private usesAtCollect = 0;
  private stillBytes = 0;
  /** Bytes of the textures of titles, shapes and plain colours. */
  private genBytes = 0;
  /** When the frame before the one being drawn was done. */
  private gensAtCollect = 0;
  private disposed = false;
  private readonly offFonts: () => void;

  constructor(
    private readonly glx: Glx,
    readonly library: MediaLibrary,
    /** What is missing of the picture of the files drawn: written here as it is found. */
    readonly losses = new PictureLosses(),
  ) {
    // Text drawn before its font arrived used a fallback face; `generatorKey` carries the epoch.
    this.offFonts = onFontsLoaded(() => this.invalidate());
  }

  private invalidate = (): void => {
    if (!this.disposed) this.onInvalidate();
  };

  // ── SourceProvider ────────────────────────────────────────────────────

  getTexture(layer: ClipLayer, project: Project, frameW: number, frameH: number): TextureSource | null {
    const clip = layer.clip;
    switch (clip.type) {
      case 'video': {
        if (!clip.assetId) return null;
        const cur = this.cursor(layer.key, clip.assetId, layer.backwards);
        cur.pass = this.pass;
        cur.setRaw(wantsRaw(project, clip.assetId));
        if (!cur.upload(layer.sourceTime)) return null;
        // Layout is in the original's pixels even when the texture is a smaller proxy.
        return {
          tex: cur.tex,
          width: cur.width * cur.scale,
          height: cur.height * cur.scale,
          rotation: cur.rotation,
          yuv: cur.yuv,
          version: cur.version,
          clear: cur.clear,
          at: cur.shownAtSource,
          until: cur.shownUntil,
        };
      }
      case 'image': {
        if (!clip.assetId) return null;
        const img = this.image(clip.assetId, stillDetail(clip, project, frameW, frameH));
        return img.tex ? { tex: img.tex, width: img.width, height: img.height } : null;
      }
      case 'text':
      case 'shape':
      case 'solid':
        return this.generator(layer, frameW, frameH);
      default:
        return null;
    }
  }

  /**
   * Whether there is something to be seen of every video and every still in `desc`, as far as there
   * ever will be. A frame that is drawn sooner has black places in it. What `desc` needs has to have
   * been asked for (`prepare`).
   */
  settled(desc: FrameDesc): boolean {
    let all = true;
    eachLayer(desc, (l) => {
      const { type, assetId } = l.clip;
      if (!assetId) return;
      if (type === 'video') all = (this.cursors.get(l.key)?.settled(l.sourceTime) ?? false) && all;
      else if (type === 'image') all = this.images.get(assetId)?.state !== 'loading' && all;
    });
    return all;
  }

  getLut(assetId: string): { tex: WebGLTexture; size: number } | null {
    const e = this.lut(assetId);
    return e.state === 'ready' && e.tex ? { tex: e.tex, size: e.size } : null;
  }

  // ── preparation ───────────────────────────────────────────────────────

  /**
   * Start loading everything `desc` needs. With `exact` the promise resolves only when each video
   * layer has the precise frame buffered and all stills, fonts and LUTs are loaded, and it resolves
   * with the layers for which that could not be done: their media is missing, cannot be decoded or
   * did not deliver the frame in time. Such a layer is drawn with the nearest picture there is, or
   * not at all. Without `exact` the list is always empty.
   *
   * `frameWidth` x `frameHeight` is the size the frame will be drawn at, for a render larger than
   * the project (an export at a higher resolution): stills are then decoded with the detail that
   * size can show before the promise resolves, not after the first frame has been drawn.
   *
   * What is inside the compound clips of `desc` is got ready with it, in the same go: each of them
   * carries the frame it shows, and that frame's layers need their pictures as much as its own do.
   * A problem with one of those is told under the clip of `desc` it shows in (see `SourceProblem`).
   *
   * This is also where decoders change hands and are let go. A clip new to the picture takes over
   * the decoder of a clip that has left it when that one is at the wanted place in the same file,
   * and of the decoders `desc` leaves without a clip only the few used last are kept.
   */
  async prepare(
    project: Project,
    desc: FrameDesc,
    exact: boolean,
    frameWidth = project.settings.width,
    frameHeight = project.settings.height,
  ): Promise<SourceProblem[]> {
    this.pass++;
    // A viewer at rest has no clips coming up.
    if (!this.sequential) this.ahead.clear();
    // Every showing of a clip in the frame, inside compound clips too: none of their decoders is
    // free for another to take.
    const shown = new Set<string>();
    eachLayer(desc, (l) => shown.add(l.key));
    const waits: Promise<SourceProblem | null>[] = [];
    eachLayer(desc, (l, top) => {
      const clip = l.clip;
      const { key } = l;
      const { assetId } = clip;
      const clipId = top.id;
      if (clip.type === 'video' && assetId) {
        const cur = this.cursor(key, assetId, l.backwards, { at: l.sourceTime, shown });
        cur.pass = this.pass;
        cur.setRaw(wantsRaw(project, assetId));
        if (!exact) cur.request(l.sourceTime);
        else
          waits.push(
            cur.ready(l.sourceTime).then((reason) => {
              if (!reason) return null;
              const last = sourceTimeAt(clip, clip.duration - 1, project);
              const loss = reason === 'decode-error' ? cur.lossAt(l.sourceTime, last) : null;
              return { clipId, key, assetId, part: 'video', reason, ...loss };
            }),
          );
      } else if (clip.type === 'image' && assetId) {
        const img = this.image(assetId, stillDetail(clip, project, frameWidth, frameHeight));
        if (exact)
          waits.push(
            img.promise.then(() =>
              img.fault ? { clipId, key, assetId, part: 'image', reason: img.fault } : null,
            ),
          );
      } else if (clip.type === 'text' && clip.text) {
        const p = this.ensureFont(fontSpec(clip.text, 32), clip.text.content);
        if (exact && p) waits.push(p.then(() => null));
      }
      const lutId = clip.grade?.lutId;
      if (lutId) {
        const lut = this.lut(lutId);
        if (exact)
          waits.push(
            lut.promise.then(() =>
              lut.fault ? { clipId, key, assetId: lutId, part: 'lut', reason: lut.fault } : null,
            ),
          );
      }
    });
    this.keepRecent();
    if (!waits.length) return [];
    return (await Promise.all(waits)).filter((p) => p !== null);
  }

  /**
   * Start decoders for the clips playback is about to reach, so that their first frames are there
   * when it does. `upcoming` replaces the clips given the time before: a decoder started for a clip
   * that is no longer coming up is let go like any other the picture does not use.
   */
  prewarm(upcoming: readonly UpcomingClip[]): void {
    this.ahead.clear();
    for (const { key, assetId, backwards, sourceTime } of upcoming) {
      this.ahead.add(key);
      const existing = this.cursors.get(key);
      if (existing?.assetId === assetId && existing.hasPicture) continue;
      this.cursor(key, assetId, backwards).request(sourceTime);
    }
  }

  /** Whether the frame prepared last, or a clip about to start, uses the cursor kept under `key`. */
  private needed(key: string, cur: VideoCursor): boolean {
    return cur.pass === this.pass || this.ahead.has(key);
  }

  /**
   * Of the cursors nothing needs, keep the few used last, and none while frames are asked for in
   * order: a clip that playback has left does not come back. Where the playhead crosses many clips
   * (a scrub over a cut-dense timeline) each would otherwise leave a decoder behind that goes on
   * to finish a seek nobody is waiting for and then holds its frames.
   */
  private keepRecent(): void {
    const keep = this.sequential ? 0 : RECENT_CURSORS;
    const unused: [string, VideoCursor][] = [];
    for (const entry of this.cursors) if (!this.needed(...entry)) unused.push(entry);
    if (unused.length <= keep) return;
    unused.sort((a, b) => b[1].lastUsed - a[1].lastUsed);
    for (const [id, cur] of unused.slice(keep)) {
      cur.dispose();
      this.cursors.delete(id);
    }
  }

  /** Whether there are decoders that nothing needs. They are let go of after a while (`releaseIdle`). */
  get idle(): boolean {
    for (const entry of this.cursors) if (!this.needed(...entry)) return true;
    return false;
  }

  /**
   * Close the decoders that nothing needs and nobody has asked for in `maxIdleMs`. Part of
   * `collect`, and to be called now and then on its own while no frames are drawn: a viewer at
   * rest would otherwise keep the decoders its last moves left behind for as long as it rests.
   */
  releaseIdle(maxIdleMs = 4000): void {
    const now = performance.now();
    for (const [id, cur] of this.cursors) {
      if (this.needed(id, cur) || now - cur.lastUsed <= maxIdleMs) continue;
      cur.dispose();
      this.cursors.delete(id);
    }
  }

  /** Free what has not been drawn recently. Call once per rendered frame. */
  collect(maxIdleMs = 4000): void {
    this.evictStills();
    this.releaseIdle(maxIdleMs);
    this.evictGens();
  }

  /** Release the titles, shapes and plain colours that the frame just drawn did not use, oldest first. */
  private evictGens(): void {
    if (this.gens.size > 96 || this.genBytes > this.genBudget) {
      const most = this.gens.size > 96 ? 64 : 96;
      const idle = Array.from(this.gens.entries())
        .filter(([, e]) => e.used < this.gensAtCollect)
        .sort((a, b) => a[1].used - b[1].used);
      for (const [key, e] of idle) {
        if (this.gens.size <= most && this.genBytes <= this.genBudget) break;
        this.dropGen(key, e);
      }
    }
    this.gensAtCollect = performance.now();
  }

  /**
   * Free every decoder the frame prepared last did not use. For renders whose time only moves
   * forward (export): a clip that has left the picture is not coming back, and waiting for an idle
   * timer instead keeps a decoder and its frames alive for every clip a fast render has passed.
   */
  releaseUnused(): void {
    for (const [id, cur] of this.cursors) {
      if (cur.pass === this.pass) continue;
      cur.dispose();
      this.cursors.delete(id);
    }
  }

  /** Release stills that the frame just drawn did not use, oldest first, while over budget. */
  private evictStills(): void {
    if (this.stillBytes > this.stillBudget) {
      const idle = Array.from(this.images.entries())
        .filter(([, e]) => e.tex && !e.busy && e.used <= this.usesAtCollect)
        .sort((a, b) => a[1].used - b[1].used);
      for (const [id, e] of idle) {
        if (this.stillBytes <= this.stillBudget) break;
        this.glx.gl.deleteTexture(e.tex);
        this.stillBytes -= e.bytes;
        this.images.delete(id);
      }
    }
    this.usesAtCollect = this.uses;
  }

  stats(): SourceStats {
    let frames = 0;
    for (const cur of this.cursors.values()) frames += cur.held;
    let stills = 0;
    for (const e of this.images.values()) if (e.tex) stills++;
    const { cursors, gens, genBytes, stillBytes } = this;
    return {
      decoders: cursors.size,
      frames,
      stills,
      stillBytes,
      drawings: gens.size,
      drawingBytes: genBytes,
    };
  }

  private stopReading(assetId: string): void {
    for (const [id, cur] of this.cursors) {
      if (cur.assetId === assetId) {
        cur.dispose();
        this.cursors.delete(id);
      }
    }
  }

  /** Let go of all that is held of a file that is not in the picture any more, the file included. */
  release(assetId: string): void {
    this.stopReading(assetId);
    const img = this.images.get(assetId);
    // One that is being read is not in the way of anything, and is let go of with the next.
    if (img && !img.busy && img.state !== 'loading') {
      if (img.tex) {
        this.glx.gl.deleteTexture(img.tex);
        this.stillBytes -= img.bytes;
      }
      this.images.delete(assetId);
    }
    this.library.close(assetId);
  }

  /**
   * Forget what is known about an asset's file: open decoders, and every failure to find or read
   * it. Call when the file changes or becomes available (finished uploading or downloading).
   */
  resetAsset(assetId: string): void {
    this.stopReading(assetId);
    const img = this.images.get(assetId);
    if (img?.state === 'failed') this.images.delete(assetId);
    else if (img) img.retryAt = 0;
    const lut = this.luts.get(assetId);
    if (lut?.state === 'failed') this.luts.delete(assetId);
    this.reported.delete(assetId);
    this.spare.delete(assetId);
    this.losses.forget(assetId);
    this.library.invalidate(assetId);
    this.invalidate();
  }

  dispose(): void {
    this.disposed = true;
    this.offFonts();
    const gl = this.glx.gl;
    for (const c of this.cursors.values()) c.dispose();
    for (const i of this.images.values()) if (i.tex) gl.deleteTexture(i.tex);
    for (const [key, g] of this.gens) this.dropGen(key, g);
    for (const l of this.luts.values()) if (l.tex) gl.deleteTexture(l.tex);
    this.cursors.clear();
    this.ahead.clear();
    this.images.clear();
    this.gens.clear();
    this.luts.clear();
    this.stillBytes = 0;
  }

  // ── internals ─────────────────────────────────────────────────────────

  /**
   * The cursor of one showing of a clip: `key` says which (`ClipLayer.key`), `reverse` whether its
   * file runs backwards while the timeline plays forwards (`ClipLayer.backwards`). With `entering`,
   * a showing that has none yet first looks for one to take over: `at` is the time in its file it
   * wants, `shown` the keys of every showing in the frame being prepared.
   */
  private cursor(
    key: string,
    assetId: string,
    reverse: boolean,
    entering?: { at: number; shown: ReadonlySet<string> },
  ): VideoCursor {
    const backwards = reverse !== this.direction < 0;
    let cur = this.cursors.get(key);
    if (cur && cur.assetId !== assetId) {
      cur.dispose();
      this.cursors.delete(key);
      cur = undefined;
    }
    if (!cur && entering) cur = this.takeOver(key, assetId, backwards, entering.at, entering.shown);
    if (!cur) {
      cur = new VideoCursor(this.glx, this.library, assetId, this.spare, this.losses, this.invalidate);
      this.cursors.set(key, cur);
    }
    cur.setMode(backwards, this.sequential, this.cursors.size);
    return cur;
  }

  /**
   * Give the showing `key` the cursor of one that is not in the picture any more, if that cursor
   * is at `at` in the same file already or decoding its way there. A take cut into pieces that
   * still follow one another is the common case: without this every piece starts a decoder of its
   * own, which decodes from the keyframe before the cut up to the frame the last piece's decoder
   * has ready. Stepping back over such a cut hands the cursor back the same way, with the frames
   * it kept. A compound clip cut into pieces is the same case one level up: what is inside the
   * second piece carries on where the same clips, shown through the first piece, left off.
   */
  private takeOver(
    key: string,
    assetId: string,
    backwards: boolean,
    at: number,
    shown: ReadonlySet<string>,
  ): VideoCursor | undefined {
    let from: string | undefined;
    let best = 0;
    for (const [id, cur] of this.cursors) {
      if (cur.assetId !== assetId || shown.has(id) || this.ahead.has(id)) continue;
      const fit = cur.serves(at, backwards);
      if (fit > best) [from, best] = [id, fit];
    }
    if (from === undefined) return undefined;
    const cur = this.cursors.get(from)!;
    this.cursors.delete(from);
    this.cursors.set(key, cur);
    return cur;
  }

  /** The still for an asset, holding at least `want` of its resolution (now or once it has loaded). */
  private image(assetId: string, want: number): ImageEntry {
    let e = this.images.get(assetId);
    if (!e) {
      e = {
        tex: null,
        width: 0,
        height: 0,
        detail: 0,
        want,
        bytes: 0,
        used: 0,
        state: 'loading',
        fault: null,
        busy: false,
        retryAt: 0,
        promise: Promise.resolve(),
      };
      this.images.set(assetId, e);
    } else if (want > e.want && performance.now() >= e.retryAt) e.want = want;
    e.used = ++this.uses;
    if (!e.busy && e.state !== 'failed' && e.detail < e.want) e.promise = this.loadImage(assetId, e);
    return e;
  }

  private async loadImage(assetId: string, entry: ImageEntry): Promise<void> {
    entry.busy = true;
    // With the bytes in hand, whatever goes wrong is that they do not decode.
    let fault: SourceFault = 'undecodable';
    try {
      while (entry.detail < entry.want && this.images.get(assetId) === entry) {
        const want = entry.want;
        const blob = await this.library.read(assetId);
        if (typeof blob === 'string') {
          fault = blob;
          throw new Error(blob);
        }
        const still = await openStill(blob);
        const { width, height } = still;
        const max = this.glx.caps.maxTextureSize;
        const bmp = await still.take(Math.min(want, max / width, max / height));
        if (this.disposed || this.images.get(assetId) !== entry) {
          bmp.close();
          return;
        }
        const gl = this.glx.gl;
        // A new texture rather than new pixels in the old one: the compositor takes a still's
        // texture to be written once.
        const tex = this.glx.createTexture();
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, bmp);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        if (entry.tex) gl.deleteTexture(entry.tex);
        this.stillBytes += bmp.width * bmp.height * 4 - entry.bytes;
        entry.tex = tex;
        entry.width = width;
        entry.height = height;
        entry.detail = want;
        entry.bytes = bmp.width * bmp.height * 4;
        entry.state = 'ready';
        entry.fault = null;
        this.reported.delete(assetId);
        bmp.close();
        this.invalidate();
      }
    } catch (err) {
      this.reportUndecodable('image', assetId, fault, err);
      entry.retryAt = performance.now() + STILL_RETRY_MS;
      if (entry.tex) {
        // The sharper copy could not be made; carry on with the one there is.
        entry.want = entry.detail;
      } else {
        entry.state = 'failed';
        entry.fault = fault;
        // Retry later: the file may still be syncing from a collaborator.
        setTimeout(() => {
          if (this.images.get(assetId) === entry) this.images.delete(assetId);
          this.invalidate();
        }, STILL_RETRY_MS);
      }
      this.invalidate();
    } finally {
      entry.busy = false;
    }
  }

  /**
   * Say why a still or a LUT did not decode, once for as long as it does not. Loading is tried
   * again every few seconds while the asset is on screen, and a warning each time would never
   * end. Nothing is said about a file that is not there or could not be read: the first is a state
   * a project is often in (a collaborator is still uploading), and the library, which knows the
   * cause, reports the second.
   */
  private reportUndecodable(what: 'image' | 'lut', assetId: string, fault: SourceFault, err: unknown): void {
    if (fault !== 'undecodable' || this.reported.has(assetId)) return;
    this.reported.add(assetId);
    console.warn(`[${what}] ${assetId}`, err);
  }

  private lut(assetId: string): LutEntry {
    let e = this.luts.get(assetId);
    if (e) return e;
    const entry: LutEntry = { tex: null, size: 0, state: 'loading', fault: null, promise: Promise.resolve() };
    entry.promise = (async () => {
      // With the bytes in hand, whatever goes wrong is that they are not a LUT.
      let fault: SourceFault = 'undecodable';
      try {
        const blob = await this.library.read(assetId);
        if (typeof blob === 'string') {
          fault = blob;
          throw new Error(blob);
        }
        const parsed = parseCubeLut(await blob.text());
        if (this.disposed) return;
        const gl = this.glx.gl;
        const tex = gl.createTexture()!;
        gl.bindTexture(gl.TEXTURE_3D, tex);
        gl.texImage3D(
          gl.TEXTURE_3D,
          0,
          gl.RGB16F,
          parsed.size,
          parsed.size,
          parsed.size,
          0,
          gl.RGB,
          gl.FLOAT,
          parsed.data,
        );
        gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
        entry.tex = tex;
        entry.size = parsed.size;
        entry.state = 'ready';
        this.reported.delete(assetId);
      } catch (err) {
        entry.state = 'failed';
        entry.fault = fault;
        this.reportUndecodable('lut', assetId, fault, err);
        // A file that could not be had yet may still arrive from a collaborator; one that does
        // not parse stays as it is until the asset changes.
        if (fault !== 'undecodable')
          setTimeout(() => {
            if (this.luts.get(assetId) === entry) this.luts.delete(assetId);
            this.invalidate();
          }, STILL_RETRY_MS);
      }
      this.invalidate();
    })();
    this.luts.set(assetId, entry);
    e = entry;
    return e;
  }

  private forgetSettledFonts(): void {
    for (const [key, pending] of this.fonts) if (!pending) this.fonts.delete(key);
  }

  private ensureFont(spec: string, sample: string): Promise<void> | null {
    if (typeof document === 'undefined' || !document.fonts) return null;
    // A family nobody has registered yet counts as available (the fallback will draw it). Once
    // its faces are added to the document, what was settled before says nothing about them.
    if (document.fonts.size !== this.fontFaces) {
      this.fontFaces = document.fonts.size;
      this.forgetSettledFonts();
    }
    const key = `${spec}\n${sample}`;
    const asked = this.fonts.get(key);
    if (asked !== undefined) return asked;
    // Text being typed asks about a new string with every key; keep the record small.
    if (this.fonts.size >= 256) this.forgetSettledFonts();
    if (document.fonts.check(spec, sample)) {
      this.fonts.set(key, null);
      return null;
    }
    // Success shows through `fontEpoch` (the document's fonts announce it); failure needs no redraw.
    const load = document.fonts
      .load(spec, sample)
      .then(
        () => {},
        () => {},
      )
      .finally(() => this.fonts.set(key, null));
    this.fonts.set(key, load);
    return load;
  }

  private generator(layer: ClipLayer, frameW: number, frameH: number): TextureSource | null {
    const clip = layer.clip;
    if (clip.type === 'text' && clip.text) this.ensureFont(fontSpec(clip.text, 32), clip.text.content);
    const { chars } = layer.anim;
    const key = generatorKey(clip, frameW, frameH, chars, fontEpoch());
    if (!key) return null;
    if (clip.text && layer.word !== null)
      return this.spokenTitle(key, clip.text, layer.word, frameW, frameH, chars);
    const e = this.drawn(key, () => rasterizeGenerator(clip, frameW, frameH, chars));
    return e && { tex: e.tex, width: e.width, height: e.height };
  }

  /** The texture kept under `key`, or what `draw` draws when there is none. */
  private drawn(key: string, draw: () => Raster | null): GenEntry | null {
    let e = this.gens.get(key);
    if (!e) {
      const raster = draw();
      if (!raster) return null;
      const gl = this.glx.gl;
      const tex = this.glx.createTexture();
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, raster.canvas as TexImageSource);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      const { canvas, width, height } = raster;
      e = { tex, width, height, used: 0, texels: [canvas.width, canvas.height] };
      this.keepGen(key, e);
    }
    e.used = performance.now();
    return e;
  }

  private keepGen(key: string, e: GenEntry): void {
    this.gens.set(key, e);
    this.genBytes += bytesOf(e);
  }

  private dropGen(key: string, e: GenEntry | SpokenEntry): void {
    const { gl } = this.glx;
    if ('fbo' in e) gl.deleteFramebuffer(e.fbo);
    gl.deleteTexture(e.tex);
    this.gens.delete(key);
    this.genBytes -= bytesOf(e);
  }

  /**
   * A title while its word `word` is being said. A word that lights up or stands in a box takes no
   * drawing of its own: the title and its letters are drawn once (`key` says as what), and the
   * compositor's shader gives the word its colour or its box, once for each word and not for each
   * frame. Words that come one by one change what the shadow and the outlines are of, and are drawn
   * once for each word, as a title that is typed is for each letter.
   */
  private spokenTitle(
    key: string,
    t: TextProps,
    word: number,
    frameW: number,
    frameH: number,
    chars: number,
  ): TextureSource | null {
    const { style, color } = t.spoken;
    const draw = (words: 'whole' | 'letters' | 'ink' | number) => (): Raster =>
      rasterizeText(t, frameW, frameH, chars, words);
    if (style === 'one') {
      const e = this.drawn(`${key}|${word}|${color}`, draw(word));
      return e && { tex: e.tex, width: e.width, height: e.height };
    }
    const whole = this.drawn(`${key}|whole`, draw('whole'));
    if (!whole) return null;
    const program = word < 0 ? null : this.glx.tryProgram('spoken', () => SPOKEN_FS);
    const plain = { tex: whole.tex, width: whole.width, height: whole.height };
    if (!program) return plain;
    const boxed = style === 'box';
    const over = this.drawn(boxed ? `${key}|ink` : `${key}|letters`, draw(boxed ? 'ink' : 'letters'));
    if (!over) return plain;

    const { gl } = this.glx;
    const [w, h] = whole.texels;
    const name = `${key}|spoken`;
    let e = this.gens.get(name) as SpokenEntry | undefined;
    if (!e) {
      const tex = this.glx.createTexture();
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      const fbo = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      const layout = layoutText(t, frameW, frameH);
      const parts = layoutWords(t, layout);
      const { width, height, texels } = whole;
      e = { tex, fbo, width, height, texels, used: 0, layout, parts, said: '', version: 0 };
      this.keepGen(name, e);
    }
    e.used = performance.now();
    const said = `${style}|${word}|${color}`;
    if (e.said !== said) {
      const { layout } = e;
      const { letters, boxes, round } = areasOf(t, layout, e.parts, word);
      const areas = (boxed ? boxes : letters.map((l) => l.area)).slice(0, WORD_LINES);
      const { gradient } = t;
      const [from, to] = gradient.enabled ? [gradient.from, gradient.to] : [t.color, t.color];
      const { x, y, textWidth, textHeight } = layout;
      const [x0, y0, x1, y1] = gradientLine(x, y, textWidth, textHeight, gradient.angle);
      const length = Math.max(1e-6, (x1 - x0) ** 2 + (y1 - y0) ** 2);
      this.glx.pass(
        program,
        { fbo: e.fbo, tex: e.tex, width: w, height: h, float: false, idleSince: 0 },
        {
          u_tex: whole.tex,
          u_over: over.tex,
          u_scale: whole.width / w,
          u_box: boxed,
          u_count: areas.length,
          u_areas: areas.flat(),
          u_colours: letters.map((l) => l.colour).slice(0, WORD_LINES),
          u_round: round,
          u_color: rgba(color).slice(0, 3),
          u_from: rgba(from).slice(0, 3),
          u_to: rgba(to).slice(0, 3),
          u_line: [x0, y0, (x1 - x0) / length, (y1 - y0) / length],
          u_alpha: gradient.enabled ? 1 : rgba(from)[3],
        },
      );
      e.said = said;
      e.version++;
    }
    return { tex: e.tex, width: e.width, height: e.height, version: e.version };
  }
}
