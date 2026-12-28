/**
 * MediaLibrary: opens project media for decoding.
 *
 * The engine does not know where bytes live. The host app supplies a resolver that answers
 * "where is asset X right now?" with either a local Blob (fast path: OPFS / dropped file) or a URL
 * with range support (streaming straight from the collaboration server before the download finishes).
 */
import {
  AudioBufferSink,
  CanvasSink,
  VideoSampleSink,
  type Input,
  type InputAudioTrack,
  type InputTrack,
  type InputVideoTrack,
} from 'mediabunny';
import { ASSET_DEFAULTS, type Asset, type AssetKind } from '@tandem/core';
import { OffPage } from '../audio/offpage';
import { forgetSound } from '../audio/sound';
import { parseCubeLut } from '../gl/grade';
import { isReadFailure } from './cause';
import { endOfCut, extentOf, lacksIndex } from './cutoff';
import { inputFor, type MediaLocation } from './input';
import { isReadable } from './mend';
import { ConnectionLost, RETRY_SECONDS, type Patience } from './patience';
import { posterTimes } from './posterTimes';
import { Refusal, sniff } from './refusal';
import { openStill } from './stills';

export { inputFor, type MediaLocation };

export type MediaResolver = (assetId: string) => Promise<MediaLocation | null>;

export interface OpenMedia {
  assetId: string;
  input: Input;
  video: InputVideoTrack | null;
  audio: InputAudioTrack | null;
  /** True when the browser can decode the video track. */
  videoDecodable: boolean;
  audioDecodable: boolean;
  rotation: 0 | 90 | 180 | 270;
  /**
   * Where the asset's time zero lies in the timestamps of `video` and `audio`. A file has a single
   * origin, its first video frame (its first audio sample when it has no picture), so sound that
   * begins before or after the picture keeps its place against it. Many files do not start at zero;
   * transport streams start wherever the broadcast clock happened to be. The two values differ only
   * when `video` is a proxy, which has a time base of its own.
   */
  videoStart: number;
  audioStart: number;
  /**
   * Of a file that was cut off, how many seconds of its picture and of its sound are in it: clips
   * can ask for what comes after that, and there is nothing. Null for a file that has all it says
   * it has. One that is read from a server is not looked through for it: of that it is known when
   * the project says so (`MediaLocation.ends`), and else it shows when its end is reached.
   */
  videoEnds: number | null;
  audioEnds: number | null;
  /** The decoder of `video` gives the frames in the order of their packets, each with the time of its own. */
  inOrder: boolean;
  local: boolean;
  /** The file it was opened from, when that is one of this device. */
  file?: Blob;
  /** Original pixels per decoded pixel: 1, or more when `video` is a proxy of the real track. */
  videoScale: number;
  proxyInput: Input | null;
  /** The sound of `audio` as a worker decodes it, for a preview whose page is too busy to. */
  offPage: OffPage | null;
}

function disposeMedia(m: OpenMedia | null): void {
  m?.input.dispose();
  m?.proxyInput?.dispose();
  m?.offPage?.close();
}

/** See `OpenMedia.inOrder`: what comes out of the decoders of H.264 and HEVC is in another order. */
const IN_ORDER: ReadonlySet<string> = new Set(['vp8', 'vp9', 'av1']);

/** A file's time zero in its own timestamps: see `OpenMedia.videoStart`. */
async function originOf(video: InputVideoTrack | null, audio: InputAudioTrack | null): Promise<number> {
  const track = video ?? audio;
  return track ? track.getFirstTimestamp().catch(() => 0) : 0;
}

/** See `OpenMedia.videoEnds`: for the picture and the sound of a file whose time zero is `origin`. */
async function endsOfCut(
  video: InputVideoTrack | null,
  audio: InputAudioTrack | null,
  origin: number,
): Promise<[video: number | null, audio: number | null]> {
  const end = async (track: InputTrack | null) => {
    const at = track ? await endOfCut(track).catch(() => null) : null;
    return at === null ? null : Math.max(0, at - origin);
  };
  return [await end(video), await end(audio)];
}

/** After a failed request, how long the failure stands in for a new attempt. */
const FAILURE_HOLD_MS = 2000;

/**
 * Why an asset's file could not be had. `missing`: there is nothing to open, on this device or on
 * the server, or nobody could say where; it may yet arrive. `unreadable`: there is a file, but it
 * could not be opened: it is damaged or not media at all, or the server would not hand it over.
 * `unreachable`: it is on the server, and there is no connection to that.
 */
export type MediaFault = 'missing' | 'unreadable' | 'unreachable';

const found = <T extends object>(answer: T | MediaFault): T | null =>
  typeof answer === 'string' ? null : answer;

export class MediaLibrary {
  /**
   * Called when a file of this device that is open cannot be read any more: see `doubt`. The
   * resolver may know of another copy, for whoever asks it again.
   */
  onGone: ((assetId: string) => void) | null = null;
  private readonly opened = new Map<string, Promise<OpenMedia | MediaFault>>();
  private readonly blobs = new Map<string, Promise<Blob | MediaFault>>();
  /** Per asset, what was tried for it and failed with a warning. */
  private readonly reported = new Map<string, Set<string>>();
  /** Files that are being opened. */
  private readonly opening = new Set<Input>();
  /** The assets for which the server is being asked, by what is opened or fetched whole. */
  private readonly asking = new Set<string>();
  private readonly closing = new AbortController();

  /**
   * With `patience`, a server that cannot be reached is given up on after a while, and its files are
   * `unreachable`. Without, opening one takes until the connection is back. So it does with patience
   * for whoever opens a file without a word on it when `inTime` is false.
   */
  constructor(
    private readonly resolver: MediaResolver,
    readonly patience: Patience | null = null,
    private readonly inTime = patience !== null,
  ) {}

  private get disposed(): boolean {
    return this.closing.signal.aborted;
  }

  /**
   * Share one request per asset between callers, and keep its answer only while it is worth
   * keeping. "Missing" describes this moment, not the asset: the file may be on its way from a
   * collaborator, so the next call asks the resolver again. A request that failed is held for a
   * moment so that a struggling server, or a file that will not open, is not tried on every frame.
   * Why it failed is said once, not for every new try: whatever shows the asset asks again every
   * few seconds for as long as it does. It is said again when the session has reported a change
   * to the asset (`invalidate`), and for a resolver that fails, once it has answered in between.
   */
  private shared<T extends object>(
    cache: Map<string, Promise<T | MediaFault>>,
    assetId: string,
    read: (loc: MediaLocation) => Promise<T | null>,
    what: string,
  ): Promise<T | MediaFault> {
    let p = cache.get(assetId);
    if (!p) {
      const forget = () => {
        if (cache.get(assetId) === request) cache.delete(assetId);
      };
      const nothing = (): MediaFault => {
        forget();
        return 'missing';
      };
      const failed = (fault: MediaFault, doing: string) => (err: unknown) => {
        let said = this.reported.get(assetId);
        if (!said) this.reported.set(assetId, (said = new Set()));
        if (!said.has(doing) && !this.disposed) {
          said.add(doing);
          console.warn(`[media] could not ${doing} ${assetId}`, err);
        }
        setTimeout(forget, FAILURE_HOLD_MS);
        return err instanceof ConnectionLost ? 'unreachable' : fault;
      };
      // `async`, so that a resolver that throws outright fails like one whose promise rejects.
      const locate = async () => this.resolver(assetId);
      const request: Promise<T | MediaFault> = locate().then(
        (loc) => {
          this.reported.get(assetId)?.delete('locate');
          return loc ? read(loc).then((value) => value ?? nothing(), failed('unreadable', what)) : nothing();
        },
        failed('missing', 'locate'),
      );
      cache.set(assetId, (p = request));
    }
    return p;
  }

  /**
   * Open (or reuse) the demuxer for a timed-media asset, or say why there is none: see
   * `MediaFault`. Ask again later, at intervals, for media that is missing and may yet turn up.
   * `inTime` is for whoever does not wait for the server any longer than the library has patience.
   * The file goes on being opened, for whoever asks after that.
   */
  open(assetId: string, inTime = this.inTime): Promise<OpenMedia | MediaFault> {
    const opened = this.shared(this.opened, assetId, (loc) => this.load(assetId, loc), 'open');
    return inTime ? this.patiently(assetId, opened) : opened;
  }

  /** `answer`, or `unreachable` when the server cannot be reached for it. */
  private patiently<T>(assetId: string, answer: Promise<T | MediaFault>): Promise<T | MediaFault> {
    if (!this.patience) return answer;
    return this.patience.during(answer, () => this.asking.has(assetId)).catch(() => 'unreachable' as const);
  }

  /**
   * Where the file is, for whoever opens it for itself, in a worker for instance. Null when nobody
   * knows. What is opened there is not held here, and nothing here ends it.
   */
  where(assetId: string): Promise<MediaLocation | null> {
    return (async () => this.resolver(assetId))().catch(() => null);
  }

  /** As `open`, for callers to whom every reason is the same: null when there is no media to be had. */
  get(assetId: string): Promise<OpenMedia | null> {
    return this.open(assetId).then(found);
  }

  private async load(assetId: string, loc: MediaLocation): Promise<OpenMedia | null> {
    if (this.disposed) return null;
    const input = inputFor(loc, this.patience);
    this.opening.add(input);
    if (!loc.blob) this.asking.add(assetId);
    try {
      return await this.describe(assetId, loc, input);
    } catch (err) {
      input.dispose();
      throw err;
    } finally {
      this.opening.delete(input);
      this.asking.delete(assetId);
    }
  }

  private async describe(assetId: string, loc: MediaLocation, input: Input): Promise<OpenMedia> {
    const original = await input.getPrimaryVideoTrack();
    let video = original;
    const audio = await input.getPrimaryAudioTrack();
    let [videoDecodable, audioDecodable] = await Promise.all([
      video ? video.canDecode().catch(() => false) : false,
      audio ? audio.canDecode().catch(() => false) : false,
    ]);
    // Picture from the proxy when there is one; sound (and everything else) from the original.
    let proxyInput: Input | null = null;
    let videoScale = 1;
    if (loc.proxy && video) {
      const candidate = inputFor({ blob: loc.proxy });
      try {
        const pv = await candidate.getPrimaryVideoTrack();
        // Proxies lost what is see-through once, and are black there: one made then is not used.
        const covers = !!pv && (await video.canBeTransparent()) && !(await pv.canBeTransparent());
        if (covers) loc.onUselessProxy?.();
        else if (pv && (await pv.canDecode()) && pv.displayWidth > 0) {
          videoScale = video.displayWidth / pv.displayWidth;
          video = pv;
          videoDecodable = true;
          proxyInput = candidate;
        }
      } catch {
        // A damaged proxy is simply not used.
      }
      if (!proxyInput) candidate.dispose();
    }
    const codec = video ? await video.getCodec().catch(() => null) : null;
    const rotation = video ? await video.getRotation().catch(() => 0 as const) : 0;
    const audioStart = await originOf(original, audio);
    const videoStart = video === original ? audioStart : await originOf(video, null);
    const [videoEnds, audioEnds] = loc.blob ? await endsOfCut(original, audio, audioStart) : [null, null];
    return {
      assetId,
      input,
      video,
      audio,
      videoDecodable,
      audioDecodable,
      rotation,
      videoStart,
      audioStart,
      videoEnds: videoEnds ?? loc.ends?.video ?? null,
      audioEnds: audioEnds ?? loc.ends?.audio ?? null,
      inOrder: codec !== null && IN_ORDER.has(codec),
      local: !!loc.blob,
      ...(loc.blob && { file: loc.blob }),
      videoScale,
      proxyInput,
      offPage: audio ? new OffPage(loc) : null,
    };
  }

  /**
   * Decoding a file broke off. Mostly that is a matter of what is in the file. But one that was on
   * this device can also have gone from under whoever reads it: the stick it was on was pulled out,
   * or the copy the browser kept was cleared away. That is looked into here, and said by `onGone`.
   */
  doubt(assetId: string): void {
    const opened = this.opened.get(assetId);
    if (!opened) return;
    void this.hasGone(assetId).then((gone) => {
      if (gone && !this.disposed && this.opened.get(assetId) === opened) this.onGone?.(assetId);
    });
  }

  /** The same for whoever waits for the answer: whether a file that was opened or read here has gone since. */
  async hasGone(assetId: string): Promise<boolean> {
    const [media, bytes] = await Promise.all([this.opened.get(assetId), this.blobs.get(assetId)]);
    const file = (media && found(media)?.file) ?? (bytes && found(bytes));
    return !!file && !(await isReadable(file));
  }

  /** Whole-file bytes for small assets (images, LUTs), or why they cannot be had, as for `open`. */
  read(assetId: string): Promise<Blob | MediaFault> {
    const bytes = this.shared(
      this.blobs,
      assetId,
      async (loc) => loc.blob ?? this.download(assetId, loc),
      'fetch',
    );
    return this.inTime ? this.patiently(assetId, bytes) : bytes;
  }

  /** Ask the server for a file, or a part of it: just once, or with patience until it answers. */
  private async request(loc: MediaLocation, part?: { Range: string }): Promise<Response> {
    const { signal } = this.closing;
    const ask = loc.fetch
      ? (this.patience?.through(loc.fetch) ?? loc.fetch)
      : (this.patience?.fetch ?? fetch);
    for (;;) {
      try {
        return await ask(loc.url!, { headers: { ...loc.headers, ...part }, signal });
      } catch (err) {
        if (this.inTime && !signal.aborted)
          await new Promise((resolve) => setTimeout(resolve, 1000 * RETRY_SECONDS));
        if (!this.inTime || signal.aborted) throw new ConnectionLost(err);
      }
    }
  }

  private async download(assetId: string, loc: MediaLocation): Promise<Blob> {
    this.asking.add(assetId);
    try {
      const res = await this.request(loc);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      // Piece by piece, so that a large file on a slow connection is not taken for silence.
      const pieces: BlobPart[] = [];
      const reader = res.body?.getReader();
      try {
        for (let next = await reader?.read(); next && !next.done; next = await reader?.read()) {
          this.patience?.heard();
          pieces.push(next.value);
        }
      } catch (err) {
        throw new ConnectionLost(err);
      }
      return new Blob(pieces, { type: res.headers.get('Content-Type') ?? '' });
    } finally {
      this.asking.delete(assetId);
    }
  }

  /**
   * Why the bytes of a small asset cannot be had, or null when they can: found out without fetching
   * them. What is on the server is asked for its first byte, so this is for a library with patience.
   */
  async lacks(assetId: string): Promise<MediaFault | null> {
    const loc = await (async () => this.resolver(assetId))().catch(() => null);
    if (!loc) return 'missing';
    if (loc.blob || !this.patience) return null;
    try {
      const res = await this.patience.during(this.request(loc, { Range: 'bytes=0-0' }));
      return res.ok ? null : 'unreadable';
    } catch {
      return 'unreachable';
    }
  }

  /** As `read`, with null for bytes that cannot be had, whatever the reason. */
  blob(assetId: string): Promise<Blob | null> {
    return this.read(assetId).then(found);
  }

  /**
   * Forget a cached handle, e.g. after the asset finished downloading and a local copy exists.
   * What the page has concluded about decoding the file's sound goes with it.
   */
  invalidate(assetId: string): void {
    this.reported.delete(assetId);
    forgetSound(assetId);
    this.close(assetId);
  }

  /** Let go of a file that nothing reads any more. It is as it was, and is opened again when asked for. */
  close(assetId: string): void {
    const p = this.opened.get(assetId);
    this.opened.delete(assetId);
    this.blobs.delete(assetId);
    p?.then((m) => disposeMedia(found(m))).catch(() => {});
  }

  /** The files that are open or being opened, and those that are held whole. */
  held(): string[] {
    return [...new Set([...this.opened.keys(), ...this.blobs.keys()])];
  }

  dispose(): void {
    this.closing.abort();
    // One that waits for the server would go on asking for it.
    for (const input of this.opening) input.dispose();
    for (const p of this.opened.values()) p.then((m) => disposeMedia(found(m))).catch(() => {});
    this.opened.clear();
    this.blobs.clear();
    this.reported.clear();
  }
}

export { AudioBufferSink, CanvasSink, VideoSampleSink };

// ──────────────────────────────────────────────────────────────── probing ──

const IMAGE_EXT = /\.(png|jpe?g|webp|gif|avif|bmp|svg)$/i;
const AUDIO_EXT = /\.(mp3|wav|m4a|aac|ogg|oga|opus|flac|weba)$/i;
const VIDEO_EXT = /\.(mp4|m4v|mov|webm|mkv|ts|mts|avi)$/i;
const LUT_EXT = /\.cube$/i;

export function guessKind(file: { name: string; type: string }): AssetKind | null {
  if (LUT_EXT.test(file.name)) return 'lut';
  if (file.type.startsWith('image/') || IMAGE_EXT.test(file.name)) return 'image';
  if (file.type.startsWith('audio/') || AUDIO_EXT.test(file.name)) return 'audio';
  if (file.type.startsWith('video/') || VIDEO_EXT.test(file.name)) return 'video';
  return null;
}

/** A poster is at most this wide. */
const POSTER_MAX_WIDTH = 320;
/**
 * And it has at most the pixels of a portrait frame of that width, however tall the picture is. A
 * poster travels in the project as a data URL, and whoever reads a project passes on none longer
 * than `MAX_THUMB_LENGTH`. Pure noise of this many pixels encodes to about half of that; bounded
 * in width alone, the poster of a long screenshot came out longer and was shown to no one.
 */
const POSTER_MAX_PIXELS = POSTER_MAX_WIDTH * 569;
/** What a poster shows where the picture is see-through: a grey on which black and white both stand out. */
const POSTER_GROUND = '#777';

/** The size of the poster of a picture: its proportions, within the two bounds, never enlarged. */
export function posterSize(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(1, POSTER_MAX_WIDTH / width, Math.sqrt(POSTER_MAX_PIXELS / (width * height)));
  return { width: Math.max(2, Math.round(width * scale)), height: Math.max(2, Math.round(height * scale)) };
}

async function posterFromBitmap(
  bmp: ImageBitmap | HTMLCanvasElement | OffscreenCanvas,
): Promise<string | null> {
  try {
    const { width: w, height: h } = posterSize(bmp.width, bmp.height);
    const c = new OffscreenCanvas(w, h);
    const ctx = c.getContext('2d')!;
    // A JPEG has no transparency, and made black of it: a logo in black on nothing was a black card.
    ctx.fillStyle = POSTER_GROUND;
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(bmp, 0, 0, w, h);
    const blob = await c.convertToBlob({ type: 'image/jpeg', quality: 0.72 });
    return await new Promise<string>((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result as string);
      r.onerror = () => reject(r.error);
      r.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

/**
 * Why a page has no decoder for a kind of track, when it has none. `insecure`: browsers keep their
 * decoders for pages that came over HTTPS or from localhost, and this one did not. `absent`: the
 * browser has no such decoder for any page.
 */
export type DecoderGap = 'insecure' | 'absent';

/** What keeps this page from decoding any video (or any audio) at all, or null if nothing does. */
export function decoderGap(part: 'video' | 'audio'): DecoderGap | null {
  const present =
    part === 'video' ? typeof VideoDecoder !== 'undefined' : typeof AudioDecoder !== 'undefined';
  if (present) return null;
  return globalThis.isSecureContext === false ? 'insecure' : 'absent';
}

export interface ProbeResult {
  /** Fields to merge into a new Asset. */
  asset: Omit<Asset, 'id' | 'createdAt' | 'createdBy' | 'folderId' | 'uploaded'>;
  /** The parts of it that this browser cannot decode, for whichever reason (see `decoderGap`). */
  undecodable: { picture: boolean; sound: boolean };
}

/** Inspect a file and describe it as an asset. Throws a `Refusal` if the file is not usable media. */
export async function probeFile(file: File): Promise<ProbeResult> {
  const lut = LUT_EXT.test(file.name);
  const kind = lut ? 'lut' : ((await sniff(file)) ?? guessKind(file));
  const base = { ...ASSET_DEFAULTS, name: file.name, size: file.size, mime: file.type };
  const undecodable = { picture: false, sound: false };
  if (!kind) throw new Refusal(file.name, 'other');

  if (kind === 'lut') {
    const table = await file.text().catch(() => null);
    if (table === null) throw new Refusal(file.name, 'unread');
    if (!table.trim()) throw new Refusal(file.name, 'empty');
    try {
      parseCubeLut(table);
    } catch {
      throw new Refusal(file.name, 'look');
    }
    return { asset: { ...base, kind, mime: 'text/plain' }, undecodable };
  }

  if (kind === 'image') {
    const still = await openStill(file).catch(() => null);
    if (!still) throw new Refusal(file.name, 'damaged');
    const { width, height, vector } = still;
    // A drawing is made as large as posters get, however small it says it is.
    const drawn = vector ? posterSize(width * 1e4, height * 1e4).width / width : 1;
    const bmp = await still.take(drawn).catch(() => null);
    if (!bmp) throw new Refusal(file.name, 'damaged');
    const thumb = await posterFromBitmap(bmp);
    bmp.close();
    const mime = vector ? 'image/svg+xml' : file.type;
    return { asset: { ...base, kind, mime, width, height, hasVideo: true, thumb }, undecodable };
  }

  const input = inputFor({ blob: file });
  try {
    if (!(await input.canRead())) throw new Refusal(file.name, 'damaged');
    const unreadable = async (err: unknown): Promise<never> => {
      if (isReadFailure(err)) throw new Refusal(file.name, 'unread');
      throw new Refusal(file.name, (await lacksIndex(file)) ? 'cut' : 'damaged');
    };
    const video = await input.getPrimaryVideoTrack().catch(unreadable);
    const audio = await input.getPrimaryAudioTrack().catch(unreadable);
    if (!video && !audio) throw new Refusal(file.name, (await lacksIndex(file)) ? 'cut' : 'bare');
    // The asset starts at the file's origin, which is rarely zero for transport streams and camera
    // recordings.
    const { duration, videoEnds, audioEnds } = await extentOf(
      file,
      input,
      video,
      audio,
      await originOf(video, audio),
    );
    const nothing = (track: InputTrack | null, ends: number | null): boolean => !track || ends === 0;
    if (nothing(video, videoEnds) && nothing(audio, audioEnds)) throw new Refusal(file.name, 'cut');
    const asset: ProbeResult['asset'] = {
      ...base,
      kind: video ? 'video' : 'audio',
      mime: file.type || (await input.getMimeType().catch(() => '')),
      duration,
      ...(videoEnds !== null && { videoEnds }),
      ...(audioEnds !== null && { audioEnds }),
    };

    if (video) {
      const decodable = await video.canDecode().catch(() => false);
      asset.hasVideo = true;
      asset.videoCodec = await video.getCodecParameterString().catch(() => null);
      const rotation = await video.getRotation().catch(() => 0);
      asset.rotation = rotation;
      const dw = await video.getDisplayWidth();
      const dh = await video.getDisplayHeight();
      asset.width = dw;
      asset.height = dh;
      try {
        const m = await video.computeFrameRateMetrics({ targetPacketCount: 120 });
        asset.fps = Math.round(m.bestGuessFrameRate * 1000) / 1000;
      } catch {
        asset.fps = 0;
      }
      try {
        const cs = await video.getColorSpace();
        asset.color = {
          primaries: cs.primaries ?? null,
          transfer: cs.transfer ?? null,
          matrix: cs.matrix ?? null,
          fullRange: cs.fullRange ?? null,
        };
        asset.hdr = await video.hasHighDynamicRange();
      } catch {
        /* colour metadata is optional */
      }
      undecodable.picture = !decodable;
      if (decodable) {
        try {
          const sink = new CanvasSink(video, { width: POSTER_MAX_WIDTH, poolSize: 1 });
          for (const time of await posterTimes(video, videoEnds ?? duration)) {
            const wrapped = await sink.getCanvas(time).catch(() => null);
            if (wrapped) asset.thumb = await posterFromBitmap(wrapped.canvas as OffscreenCanvas);
            if (asset.thumb) break;
          }
        } catch {
          /* a missing poster is not fatal */
        }
      }
    }
    if (audio) {
      asset.hasAudio = true;
      asset.audioCodec = await audio.getCodecParameterString().catch(() => null);
      asset.audioChannels = await audio.getNumberOfChannels().catch(() => 2);
      asset.audioSampleRate = await audio.getSampleRate().catch(() => 48000);
      undecodable.sound = !(await audio.canDecode().catch(() => false));
    }
    return { asset, undecodable };
  } finally {
    input.dispose();
  }
}
