/**
 * Proxy media: a small, easy-to-decode stand-in for a heavy video file.
 *
 * Editing 4K / 8K / high-frame-rate footage means decoding far more pixels than the viewer shows.
 * A proxy is the same picture at preview size, encoded with short key-frame intervals so scrubbing
 * is instant. The player and the timeline thumbnails read the proxy; exports always read the
 * original. Timestamps are preserved, so a source time means the same frame in both files. What is
 * see-through in the original is see-through in the proxy.
 */
import {
  ALL_FORMATS,
  BlobSource,
  Conversion,
  Input,
  Mp4OutputFormat,
  Output,
  StreamTarget,
  VideoSample,
  WebMOutputFormat,
  canEncodeVideo,
  type ConversionVideoOptions,
  type VideoCodec,
} from 'mediabunny';
import { describeCause } from './cause';

export interface ProxyOptions {
  /** Length of the picture's short side, in pixels. */
  shortSide?: number;
  signal?: AbortSignal;
  onProgress?: (fraction: number) => void;
}

export interface ProxyResult {
  width: number;
  height: number;
  codec: VideoCodec;
}

export class ProxyCancelled extends Error {
  constructor() {
    super('Proxy creation was cancelled');
    this.name = 'ProxyCancelled';
  }
}

/** Why there is no proxy of a video that is see-through in places, where the browser cannot encode one. */
export const NO_CLEAR_PROXY = 'This browser cannot make a proxy that keeps the transparency of this video';

/**
 * The codecs to try, best first. Transparency only fits into the two that WebM has it for: in H.264
 * what is see-through comes out black, and covers everything on the tracks below.
 */
const codecsFor = (transparent: boolean): VideoCodec[] =>
  transparent ? ['vp9', 'vp8'] : ['avc', 'vp9', 'vp8'];

const even = (v: number): number => Math.max(2, Math.round(v / 2) * 2);

/** The proxy size for a picture of the given display size, or null when it is already small. */
export function proxySize(
  width: number,
  height: number,
  shortSide = 540,
): { width: number; height: number } | null {
  const short = Math.min(width, height);
  if (short <= shortSide * 1.34) return null;
  const k = shortSide / short;
  return { width: even(width * k), height: even(height * k) };
}

/**
 * Scaling for frames that are see-through in places. In a file each colour stands as it is, with how
 * see-through it is beside it. In a canvas, where frames are scaled, it is taken down by that, and
 * the conversion would write it like that, to be taken down once more when the proxy is shown. So the
 * colours are read out of the canvas whole.
 */
function scaledClear({ width, height }: { width: number; height: number }): ConversionVideoOptions {
  const ctx = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })!;
  return {
    processedWidth: width,
    processedHeight: height,
    process(sample) {
      ctx.clearRect(0, 0, width, height);
      sample.draw(ctx, 0, 0, width, height);
      return new VideoSample(ctx.getImageData(0, 0, width, height).data, {
        format: 'RGBA',
        codedWidth: width,
        codedHeight: height,
        timestamp: sample.timestamp,
        duration: sample.duration,
      });
    },
  };
}

/**
 * Transcode `source` into a proxy written to `writable` (an OPFS file stream). Resolves with what
 * was made; rejects with {@link ProxyCancelled} when aborted.
 */
export async function createProxy(
  source: Blob,
  writable: FileSystemWritableFileStream,
  opts: ProxyOptions = {},
): Promise<ProxyResult> {
  const input = new Input({ source: new BlobSource(source), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track || !(await track.canDecode()))
      throw new Error('This video cannot be decoded in this browser.');
    const size = proxySize(track.displayWidth, track.displayHeight, opts.shortSide) ?? {
      width: even(track.displayWidth),
      height: even(track.displayHeight),
    };
    const stats = await track.computePacketStats(120).catch(() => null);
    const fps = Math.min(120, Math.max(1, stats?.averagePacketRate ?? 30));
    // Generous for the size: proxies are cut and scrubbed, so quality per frame matters more than size.
    const bitrate = Math.round(Math.max(600_000, size.width * size.height * fps * 0.14));

    const transparent = await track.canBeTransparent();
    let codec: VideoCodec | null = null;
    for (const c of codecsFor(transparent)) {
      if (await canEncodeVideo(c, { width: size.width, height: size.height, bitrate }).catch(() => false)) {
        codec = c;
        break;
      }
    }
    if (!codec)
      throw new Error(
        transparent ? NO_CLEAR_PROXY : 'This browser cannot encode video, so proxies are unavailable.',
      );

    const output = new Output({
      format: codec === 'avc' ? new Mp4OutputFormat({ fastStart: false }) : new WebMOutputFormat(),
      target: new StreamTarget(
        new WritableStream({
          write: (chunk) => writable.write({ type: 'write', data: chunk.data, position: chunk.position }),
        }),
        { chunked: true, chunkSize: 4 * 1024 * 1024 },
      ),
    });
    const conversion = await Conversion.init({
      input,
      output,
      tracks: 'primary',
      video: {
        ...(transparent ? scaledClear(size) : { ...size, fit: 'fill' }),
        codec,
        bitrate,
        // Half-second GOPs: a seek never has to decode more than a handful of frames.
        keyFrameInterval: 0.5,
        forceTranscode: true,
        alpha: transparent ? 'keep' : 'discard',
      },
      audio: { discard: true },
    });
    if (!conversion.isValid) throw new Error('This video cannot be converted to a proxy.');
    conversion.onProgress = (p) => opts.onProgress?.(p);
    const abort = (): void => void conversion.cancel();
    if (opts.signal?.aborted) throw new ProxyCancelled();
    opts.signal?.addEventListener('abort', abort, { once: true });
    try {
      await conversion.execute();
    } catch (err) {
      if (opts.signal?.aborted) throw new ProxyCancelled();
      // A file that is damaged in one place already has none. What the browser says of it is only the cause.
      throw new Error(
        `No proxy could be made of this video. The preview uses the original. Cause: ${describeCause(err)}`,
        { cause: err },
      );
    } finally {
      opts.signal?.removeEventListener('abort', abort);
    }
    return { ...size, codec };
  } finally {
    input.dispose();
  }
}
