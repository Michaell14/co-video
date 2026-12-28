/**
 * Writes a recording to the device as it goes, a file for each thing that is recorded. It runs in the
 * worker of `capture.ts`: a page that is busy drawing would lose frames and holes of sound.
 *
 * - All files begin at the same moment and are counted by one clock (`inStep.ts`), so that laid one over
 *   the other from their beginnings they fit.
 * - What was taken is on the device within seconds. A picture is written in stretches that stand for
 *   themselves, a sound as a file that is whole after every write. After a crash at most the last few
 *   seconds are missing, and `mend` makes an ordinary file of what is there.
 * - A thing that goes away ends its own file and nothing else. Only when the screen is not shared any more
 *   is the whole recording over: that is what the button of the browser for it is pressed for.
 */
import {
  ALL_FORMATS,
  BlobSource,
  canEncodeVideo,
  type EncodedPacket,
  EncodedPacketSink,
  EncodedVideoPacketSource,
  Input,
  MkvOutputFormat,
  Output,
  StreamTarget,
  VideoSample,
  VideoSampleSource,
  WebMOutputFormat,
  type StreamTargetChunk,
  type VideoCodec,
} from 'mediabunny';
import { captureFolder, captureLock, fileIn, readNote, writeNote, type CaptureKind } from './captureStore';
import { drawn, InStep, OwnClock, wavHead, WavWriter, type Paper } from './inStep';

/** What the worker is told. */
export type ToCapture =
  | { record: CaptureStart }
  /** From here on what comes is kept. */
  | { begin: true }
  /** Something was deleted from the device, and there is more room than was known. */
  | { roomMade: true }
  /** The page was told that this has gone. */
  | { ended: CaptureKind }
  | { end: true }
  /** Nothing more comes. What is still on its way is to be closed, and then it is `empty`. */
  | { letGo: true }
  | { mend: string };

export interface CaptureStart {
  id: string;
  parts: { kind: CaptureKind; pieces: ReadableStream<VideoFrame | AudioData>; frameRate: number }[];
}

/** Why a recording is over. */
export type CaptureEnd =
  /** It was asked to end. */
  | 'asked'
  /** The screen is not shared any more. */
  | 'unshared'
  /** The last thing that was recorded has gone. */
  | 'nothing'
  /** There is no room left on the device. */
  | 'full'
  /** The screen could not be written any further. */
  | 'broke';

/** One file of a recording that is over. */
export interface CapturedPart {
  kind: CaptureKind;
  file: string;
  /** How long it is. Shorter than the others where the thing went away before the end. */
  seconds: number;
  width?: number;
  height?: number;
  /** The share of its frames for which the computer was too slow, so that others were passed over. */
  slow: number;
}

/** What the worker says. */
export type FromCapture =
  /** Everything that is to be recorded has something to give. */
  | { ready: CaptureKind[] }
  | { now: CaptureNow }
  /** This has gone, or could not be written any further. What it gave until then is kept. */
  | { gone: CaptureKind; broke: boolean }
  | { over: { end: CaptureEnd; parts: CapturedPart[] } }
  /** The worker has nothing of the browser's any more, and can be ended. */
  | { empty: true }
  | { mending: number }
  | { failed: string };

export interface CaptureNow {
  seconds: number;
  /** For how many seconds more there is room on the device, when that is known. */
  left: number | null;
  /** The loudest of what came lately, 0 to 1. */
  levels: Partial<Record<CaptureKind, number>>;
  /** The computer does not keep up at the moment: frames are being passed over. */
  slow: boolean;
}

/** The least that is written of a picture that stands still, in seconds. */
const STILL = 1;
/** A frame that is written again stands this far back, since one that was taken before can still arrive. */
const BACK = 0.25;
/** So long what was taken before the end may be on its way (ms). */
const ON_ITS_WAY = 150;
/** After so many seconds the times of a sound can be relied on. */
const SETTLED = 0.3;
/** How long to wait at the beginning until everything has something to give (ms). */
const PATIENCE = 4000;
/** Seconds between two frames from which on a film can be read anew: what a crash can cost at the most is twice that. */
const KEYS = 2;
/** A frame that waited longer than this (seconds) was too much for the computer. */
const LATE = 0.3;
/** Stays free on the device. */
export const ROOM = 100 * 2 ** 20;

const now = (): number => performance.now() / 1000;
const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** A file on the device, and how many bytes it has. */
interface Sheet extends Paper {
  size: number;
  /** Something did not fit on the device any more. */
  full: boolean;
}

async function openPaper(folder: FileSystemDirectoryHandle, name: string): Promise<Sheet> {
  const handle = await (await folder.getFileHandle(name, { create: true })).createSyncAccessHandle();
  handle.truncate(0);
  const sheet: Sheet = {
    size: 0,
    full: false,
    write(bytes, at) {
      try {
        // The rest of what did not fit would be missing in the middle of the file.
        if (handle.write(bytes, { at }) < bytes.length) throw new Error('There is no room left.');
      } catch (err) {
        sheet.full = true;
        throw err;
      }
      sheet.size = Math.max(sheet.size, at + bytes.length);
    },
    flush: () => handle.flush(),
    close: () => handle.close(),
  };
  return sheet;
}

const onto = (paper: Paper): StreamTarget =>
  new StreamTarget(
    new WritableStream<StreamTargetChunk>({ write: ({ data, position }) => paper.write(data, position) }),
  );

/** One thing that is recorded. */
abstract class Part {
  protected readonly clock = new OwnClock();
  protected paper: Sheet | null = null;
  name = '';
  /** The time of the clock at which the recording begins, and ends. */
  protected from: number | null = null;
  protected until = Infinity;
  /** Nothing more comes, because it has gone, was ended or could not be written. */
  over = false;
  private reader: ReadableStreamDefaultReader<VideoFrame | AudioData> | null = null;
  private taking: Promise<void> | null = null;
  /** Done when everything that came was closed, and nothing more comes. */
  empty: Promise<void> = Promise.resolve();
  protected first: () => void = () => {};
  /** It has given something. */
  readonly ready = new Promise<void>((r) => (this.first = r));

  constructor(
    readonly kind: CaptureKind,
    protected readonly folder: FileSystemDirectoryHandle,
  ) {}

  /**
   * Read what comes until there is no more. `gone` is told when nobody had asked for that. When it is over
   * it is read on, and closed: what is left in a stream that is cancelled counts as in use for as long as
   * the page is there, and with two such frames the browser gives no picture of that screen any more.
   */
  read(pieces: ReadableStream<VideoFrame | AudioData>, gone: (err?: unknown) => void): void {
    const reader = (this.reader = pieces.getReader());
    const end = (err?: unknown): void => {
      this.first();
      if (this.over) return;
      this.over = true;
      gone(err);
    };
    this.empty = (async () => {
      for (;;) {
        const { value } = await reader.read();
        if (!value) return end();
        if (this.over) value.close();
        else {
          const arrived = now();
          this.taking = this.take(value, this.clock.at(value.timestamp / 1e6, arrived), arrived);
          await this.taking.catch(end);
        }
      }
    })().catch(end);
  }

  /** Nothing more is to come. When there was an end to what comes already, this does nothing. */
  async stop(): Promise<void> {
    await pause(ON_ITS_WAY);
    await this.reader?.cancel().catch(() => {});
  }

  get size(): number {
    return this.paper?.size ?? 0;
  }

  get full(): boolean {
    return this.paper?.full ?? false;
  }

  /** Everything from the time `at` of the clock on is kept. */
  abstract begin(at: number): Promise<void>;
  protected abstract take(piece: VideoFrame | AudioData, at: number, arrived: number): Promise<void>;
  /** Now and then: what is to be done without anything having come. */
  abstract tick(at: number): Promise<void>;
  /** Make a whole file of it, `seconds` long when it did not go away before. Null when nothing is in it. */
  protected abstract close(seconds: number | null): Promise<Omit<CapturedPart, 'kind' | 'file'> | null>;

  /** End it at the time `at`, or where it is when it has gone. */
  async end(at: number): Promise<CapturedPart | null> {
    const gone = this.over;
    this.until = at;
    if (!gone) await pause(ON_ITS_WAY);
    this.over = true;
    await this.taking?.catch(() => {});
    try {
      const done = await this.close(gone || this.from === null ? null : at - this.from);
      return done && { ...done, kind: this.kind, file: this.name };
    } finally {
      try {
        this.paper?.flush();
      } catch {
        // It is on the device as far as there was room.
      }
      this.paper?.close();
      this.paper = null;
    }
  }
}

/** How large a picture is written, at the most, where the computer has nothing made for that. */
const WITHOUT_HELP = 1920 * 1088;

/**
 * How a picture of this size is best written while it comes. H.264 first: most computers have something
 * made for that. A large picture that everything would have to be computed for is made smaller.
 */
async function wayFor(
  width: number,
  height: number,
  frameRate: number,
): Promise<{ codec: VideoCodec; width: number; height: number; bitrate: number; hardware: boolean } | null> {
  const even = (v: number): number => Math.max(2, Math.floor(v / 2) * 2);
  const try1 = async (scale: number, codec: VideoCodec, hardware: boolean) => {
    const [w, h] = [even(width * scale), even(height * scale)];
    // Enough for letters to stay letters. Where nothing moves far less is used.
    const bitrate = Math.round(Math.max(1.5e6, w * h * frameRate * (codec === 'avc' ? 0.11 : 0.08)));
    const can = await canEncodeVideo(codec, {
      ...{ width: w, height: h, bitrate, latencyMode: 'realtime' },
      hardwareAcceleration: hardware ? 'prefer-hardware' : 'no-preference',
    }).catch(() => false);
    return can ? { codec, width: w, height: h, bitrate, hardware } : null;
  };
  for (const scale of [1, Math.min(1, 3840 / width)]) {
    const found = await try1(scale, 'avc', true);
    if (found) return found;
  }
  for (const most of [WITHOUT_HELP, 1280 * 720]) {
    const scale = Math.min(1, Math.sqrt(most / (width * height)));
    for (const codec of ['avc', 'vp9', 'vp8'] as const) {
      const found = await try1(scale, codec, false);
      if (found) return found;
    }
  }
  return null;
}

class VideoPart extends Part {
  private source: VideoSampleSource | null = null;
  private output: Output | null = null;
  private size2: { width: number; height: number } | null = null;
  /** The size of the first frame that came, and with it the shape of the file. */
  private shape = '';
  /** The frame that came last, in a copy: it is seen until another one comes. */
  private held: VideoSample | null = null;
  private came = 0;
  /** Where the last one that was written stands, in seconds of the file. */
  private last = -1;
  private line: Promise<void> = Promise.resolve();
  private frames = 0;
  private late = 0;
  lateAt = -Infinity;

  constructor(
    kind: CaptureKind,
    folder: FileSystemDirectoryHandle,
    private readonly frameRate: number,
  ) {
    super(kind, folder);
  }

  private async open(frame: VideoFrame): Promise<void> {
    const { displayWidth: width, displayHeight: height } = frame;
    const way = await wayFor(width, height, this.frameRate);
    if (!way) throw new Error('This browser cannot write a film.');
    const { codec, hardware, bitrate, ...size } = way;
    this.size2 = size;
    this.shape = `${width}x${height}`;
    this.name = `${this.kind}.${codec === 'avc' ? 'mkv' : 'webm'}`;
    const paper = (this.paper = await openPaper(this.folder, this.name));
    this.source = new VideoSampleSource({
      ...{ codec, bitrate, keyFrameInterval: KEYS, latencyMode: 'realtime' },
      hardwareAcceleration: hardware ? 'prefer-hardware' : 'no-preference',
    });
    this.output = new Output({
      format: codec === 'avc' ? new MkvOutputFormat() : new WebMOutputFormat(),
      target: onto(paper),
    });
    this.output.addVideoTrack(this.source);
    await this.output.start();
  }

  /**
   * The picture of `frame`, in the size of the file. A browser gives a page only two frames of a screen at
   * a time, and none more until one of them is closed. Now and then it loses one itself while it hands
   * them to the worker (see `tidyUp` in `capture.ts`), and counts that as in use for long. If the last one
   * were kept as well, no more would come, and the recording would stand still.
   */
  private async copied(frame: VideoFrame): Promise<VideoSample> {
    const { displayWidth, displayHeight } = frame;
    // A window that is made larger or smaller meanwhile, or another one: whole, into the first size.
    const fit = `${displayWidth}x${displayHeight}` === this.shape ? 'fill' : 'contain';
    const sample = new VideoSample(frame, { timestamp: 0 });
    try {
      return await sample.transform({ ...this.size2!, fit, alpha: 'discard' });
    } finally {
      sample.close();
    }
  }

  protected async take(piece: VideoFrame | AudioData, at: number, arrived: number): Promise<void> {
    const frame = piece as VideoFrame;
    try {
      if (at > this.until) return;
      const opened = !this.source;
      if (opened) await this.open(frame);
      const copy = await this.copied(frame);
      this.held?.close();
      this.held = copy;
      this.came = arrived;
      if (opened) this.first();
    } finally {
      frame.close();
    }
    if (this.from === null || at < this.from) return;
    this.frames++;
    if (arrived - at > LATE) {
      this.late++;
      this.lateAt = arrived;
    }
    await this.write(at - this.from);
  }

  /** Write the frame that is held at `t` seconds of the file. The first one stands at its beginning. */
  private write(t: number): Promise<void> {
    const sample = this.held?.clone();
    this.line = this.line.then(async () => {
      if (!sample) return;
      const at = this.last < 0 ? 0 : t;
      try {
        if (this.last >= 0 && at < this.last + 0.002) return;
        this.last = at;
        sample.setTimestamp(at);
        sample.setDuration(1 / this.frameRate);
        await this.source!.add(sample);
      } finally {
        sample.close();
      }
    });
    return this.line;
  }

  async begin(at: number): Promise<void> {
    this.from = at;
    // What is on the screen now may have been there for long, and nothing more comes until it changes.
    if (this.held) await this.write(0);
  }

  async tick(at: number): Promise<void> {
    if (this.from === null || this.over) return;
    // A computer that goes dark loses what the system has not written yet, and that can be half a minute.
    this.paper?.flush();
    if (at - this.came < STILL) return;
    this.came = at;
    await this.write(at - this.from - BACK);
  }

  protected async close(seconds: number | null): Promise<Omit<CapturedPart, 'kind' | 'file'> | null> {
    try {
      await this.line.catch(() => {});
      // The last frame is seen until the end.
      if (seconds !== null) await this.write(seconds - 1 / this.frameRate).catch(() => {});
      await this.output?.finalize();
    } finally {
      this.held?.close();
      this.held = null;
    }
    if (this.last < 0 || !this.size2) return null;
    return {
      ...this.size2,
      seconds: seconds ?? this.last + 1 / this.frameRate,
      slow: this.late / Math.max(1, this.frames),
    };
  }
}

class SoundPart extends Part {
  private wav: WavWriter | null = null;
  private step: InStep | null = null;
  private loudest = 0;
  private since = 0;

  /** The loudest since the last time this was asked for. */
  level(): number {
    const { loudest } = this;
    this.loudest = 0;
    return loudest;
  }

  private async open(channels: number, rate: number): Promise<void> {
    if (this.paper) return;
    this.name = `${this.kind}.wav`;
    this.paper = await openPaper(this.folder, this.name);
    this.wav = new WavWriter(this.paper, channels, rate);
  }

  protected async take(piece: VideoFrame | AudioData, at: number, arrived: number): Promise<void> {
    const sound = piece as AudioData;
    try {
      const { numberOfFrames: frames, numberOfChannels, sampleRate } = sound;
      if (!frames) return;
      await this.open(Math.min(2, numberOfChannels), sampleRate);
      // The first pieces do not tell their time right (see `OwnClock`).
      if (arrived - (this.since ||= arrived) > SETTLED) this.first();
      const channels = Array.from({ length: Math.min(2, numberOfChannels) }, (_, planeIndex) => {
        const out = new Float32Array(frames);
        sound.copyTo(out, { planeIndex, format: 'f32-planar' });
        return out;
      });
      for (const c of channels) for (const v of c) this.loudest = Math.max(this.loudest, Math.abs(v));
      if (this.from === null) return;
      const { wav, from, until } = this;
      // Only what lies within the recording.
      const [first, last] = [from - at, until - at].map((s) =>
        Math.min(frames, Math.max(0, Math.round(s * sampleRate))),
      );
      if (last <= first) return;
      this.step ??= new InStep(wav!.rate, from);
      const length = Math.round(((last - first) * wav!.rate) / sampleRate);
      const { silence, stretch } = this.step.next(at + first / sampleRate, length);
      if (silence) wav!.silence(silence);
      wav!.add(channels.map((c) => drawn(c.subarray(first, last), Math.max(0, length + stretch))));
    } finally {
      sound.close();
    }
  }

  async begin(at: number): Promise<void> {
    this.from = at;
    // A computer that has been silent so far may give nothing at all.
    await this.open(2, 48000);
  }

  async tick(): Promise<void> {
    if (!this.over) this.wav?.flush();
  }

  protected async close(seconds: number | null): Promise<Omit<CapturedPart, 'kind' | 'file'> | null> {
    const { wav } = this;
    if (!wav) return null;
    if (seconds !== null) wav.silence(Math.max(0, Math.round((seconds - wav.seconds) * wav.rate)));
    wav.flush();
    return wav.seconds > 0 ? { seconds: wav.seconds, slow: 0 } : null;
  }
}

/** Makes one recording, from `record` to `over`. */
export class CaptureWriter {
  private parts: Part[] = [];
  private readonly gone: Promise<CapturedPart | null>[] = [];
  /** What had gone before it was known here. */
  private readonly went = new Set<CaptureKind>();
  private began: number | null = null;
  private ending = false;
  private ticks: ReturnType<typeof setInterval> | null = null;
  private folder: FileSystemDirectoryHandle | null = null;
  private noted: Promise<void> = Promise.resolve();
  private begun = 0;
  /** What was free when it began, in bytes, and what is known to be free now without counting what was written since. */
  private free: number | null = null;

  constructor(private readonly tell: (message: FromCapture) => void) {}

  async record({ id, parts }: CaptureStart): Promise<void> {
    await holdLock(id);
    const folder = (this.folder = await captureFolder(id, true));
    this.parts = parts.map(({ kind, pieces, frameRate }) => {
      const part =
        kind === 'screen' || kind === 'camera'
          ? new VideoPart(kind, folder, frameRate)
          : new SoundPart(kind, folder);
      part.read(pieces, (err) => this.lost(part, err !== undefined));
      if (this.went.has(kind)) void part.stop();
      // A camera that takes its time has no file yet when the recording begins, and would be in no note.
      void part.ready.then(() => (this.began === null ? undefined : this.note())).catch(() => {});
      return part;
    });
    await Promise.race([Promise.all(this.parts.map((p) => p.ready)), pause(PATIENCE)]);
    this.tell({ ready: this.parts.filter((p) => !p.over).map((p) => p.kind) });
  }

  async begin(): Promise<void> {
    if (this.began !== null || this.ending) return;
    const at = (this.began = now());
    this.begun = Date.now();
    await this.lookForRoom();
    await Promise.all(this.parts.filter((p) => !p.over).map((p) => p.begin(at)));
    await this.note();
    if (this.parts.every((p) => p.over)) return this.end('nothing');
    let n = 0;
    this.ticks = setInterval(() => void this.tick(++n), 200);
  }

  /** Write down what is recorded, one time after the other. */
  private note(): Promise<void> {
    return (this.noted = this.noted
      .catch(() => {})
      .then(() => {
        const parts = this.parts.filter((p) => p.name).map(({ kind, name: file }) => ({ kind, file }));
        return writeNote(this.folder!, { v: 1, begun: this.begun, parts });
      }));
  }

  private async tick(n: number): Promise<void> {
    if (this.ending) return;
    const at = now();
    const seconds = at - this.began!;
    const levels: CaptureNow['levels'] = {};
    for (const part of this.parts)
      if (part instanceof SoundPart && !part.over) levels[part.kind] = part.level();
    const written = this.parts.reduce((sum, p) => sum + p.size, 0);
    // Room is needed twice for each second: what is recorded is copied into the project at the end.
    const spare = this.free === null ? null : this.free - 2 * written - ROOM;
    const each = seconds > 3 ? (2 * written) / seconds : 0;
    this.tell({
      now: {
        seconds,
        levels,
        left: spare === null || !each ? null : Math.max(0, spare / each),
        slow: this.parts.some((p) => p instanceof VideoPart && at - p.lateAt < 2),
      },
    });
    if (spare !== null && spare <= 0) return void this.end('full');
    if (n % 5) return;
    try {
      await Promise.all(this.parts.map((p) => p.tick(at)));
    } catch {
      // What cannot be written now could not be written later either.
      return void this.end(this.parts.some((p) => p.full) ? 'full' : 'broke');
    }
    if (n % 10 === 0) await this.lookForRoom();
  }

  /** Others write to the device as well, and the browser may give less room than it said. */
  async lookForRoom(anew = false): Promise<void> {
    const { quota, usage } = (await navigator.storage.estimate?.().catch(() => null)) ?? {};
    if (quota === undefined || usage === undefined) return;
    const written = this.parts.reduce((sum, p) => sum + p.size, 0);
    // The browser may not have counted what was written just now, but it cannot be more than all of it.
    const free = quota - usage + written;
    this.free = this.free === null ? quota - usage : anew ? free : Math.min(this.free, free);
  }

  async ended(kind: CaptureKind): Promise<void> {
    this.went.add(kind);
    await this.parts.find((p) => p.kind === kind)?.stop();
  }

  /** The page has ended everything that is recorded. */
  async letGo(): Promise<void> {
    await Promise.all(this.parts.map((p) => p.empty));
    this.tell({ empty: true });
  }

  private lost(part: Part, broke: boolean): void {
    if (this.ending) return;
    const { full } = part;
    if (this.began !== null) this.gone.push(this.closed(part, now()));
    if (this.began !== null && full) return void this.end('full');
    this.tell({ gone: part.kind, broke });
    if (this.began === null) return;
    if (part.kind === 'screen') void this.end(broke ? 'broke' : 'unshared');
    else if (this.parts.every((p) => p.over)) void this.end('nothing');
  }

  /** End a part. One whose file could not be finished is read as after a crash. */
  private closed(part: Part, at: number): Promise<CapturedPart | null> {
    const seconds = at - this.began!;
    return part.end(at).catch(async () => {
      const { name } = part;
      const found = await mendFile(this.folder!, name, () => {}).catch(() => null);
      if (!found) return null;
      part.name = found.file;
      await letGo(this.folder!, name, found.file, this.note());
      return { ...found, kind: part.kind, seconds: Math.min(seconds, found.seconds) };
    });
  }

  async end(end: CaptureEnd): Promise<void> {
    if (this.ending || this.began === null) return;
    this.ending = true;
    if (this.ticks) clearInterval(this.ticks);
    const at = now();
    const live = this.parts.filter((p) => !p.over);
    const ended = await Promise.all([...this.gone, ...live.map((p) => this.closed(p, at))]);
    const done = ended.filter((p): p is CapturedPart => p !== null);
    const parts = this.parts.flatMap(({ kind }) => done.filter((p) => p.kind === kind));
    this.tell({ over: { end, parts } });
  }
}

/** From now until the worker is ended nobody else takes this recording for one that was left behind. */
function holdLock(id: string): Promise<void> {
  return new Promise((held) => {
    if (!navigator.locks) return held();
    void navigator.locks
      .request(captureLock(id), () => {
        held();
        return new Promise<never>(() => {});
      })
      .catch(() => held());
  });
}

/** Make files that can be used like any other of a recording that was broken off. */
export async function mend(id: string, tell: (message: FromCapture) => void): Promise<void> {
  await holdLock(id);
  const folder = await captureFolder(id);
  const note = folder && (await readNote(folder));
  if (!folder || !note) throw new Error('The recording is not there any more.');
  const parts: CapturedPart[] = [];
  for (const [i, { kind, file }] of note.parts.entries()) {
    const found = await mendFile(folder, file, (share) => tell({ mending: (i + share) / note.parts.length }));
    if (found) {
      parts.push({ ...found, kind });
      const noted = [...parts.map((p) => ({ kind: p.kind, file: p.file })), ...note.parts.slice(i + 1)];
      await letGo(folder, file, found.file, writeNote(folder, { ...note, parts: noted }));
    }
    tell({ mending: (i + 1) / note.parts.length });
  }
  tell({ over: { end: 'nothing', parts } });
}

/**
 * Take the file `old` away for which there is `now`, once that is `noted`. Mending can be given up at any
 * moment, and the note has to say at every one of them where all of the recording is.
 */
async function letGo(
  folder: FileSystemDirectoryHandle,
  old: string,
  now: string,
  noted: Promise<void>,
): Promise<void> {
  try {
    await noted;
    if (old !== now) await folder.removeEntry(old);
  } catch {
    // There are two of it then, and either can be read.
  }
}

const MENDED = 'whole-';

/** A file that can be used like any other for the one that was broken off. Under a new name that one is there still. */
async function mendFile(
  folder: FileSystemDirectoryHandle,
  name: string,
  onProgress: (share: number) => void,
): Promise<Omit<CapturedPart, 'kind'> | null> {
  const file = name ? await fileIn(folder, name) : null;
  if (!file?.size) return null;
  if (name.endsWith('.wav')) {
    // How long it is may have been written a second before the last of the sound.
    const head = new DataView(await file.slice(0, 44).arrayBuffer());
    if (head.byteLength < 44) return null;
    const [channels, rate] = [head.getUint16(22, true), head.getUint32(24, true)];
    if (!channels || !rate) return null;
    const bytes = file.size - 44 - ((file.size - 44) % (channels * 2));
    const handle = await (await folder.getFileHandle(name)).createSyncAccessHandle();
    try {
      handle.write(wavHead(channels, rate, bytes), { at: 0 });
      handle.flush();
    } finally {
      handle.close();
    }
    return bytes ? { file: name, seconds: bytes / (rate * channels * 2), slow: 0 } : null;
  }

  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  let paper: Sheet | null = null;
  const whole = name.startsWith(MENDED) ? name : MENDED + name;
  let output: Output | null = null;
  try {
    const track = await input.getPrimaryVideoTrack().catch(() => null);
    const config = await track?.getDecoderConfig();
    const first = track && (await new EncodedPacketSink(track).getFirstPacket().catch(() => null));
    if (!track || !config || !track.codec || !first) return null;
    const size = { width: track.displayWidth, height: track.displayHeight, slow: 0 };
    let seconds = 0;
    const read = async (each?: (packet: EncodedPacket) => Promise<void>): Promise<void> => {
      try {
        for await (const packet of new EncodedPacketSink(track).packets()) {
          await each?.(packet);
          seconds = packet.timestamp + packet.duration;
        }
      } catch (err) {
        // The last stretch was cut off somewhere in its middle.
        if (!seconds) throw err;
      }
    };
    if (whole === name) {
      await read();
      return { ...size, file: name, seconds };
    }
    try {
      paper = await openPaper(folder, whole);
      output = new Output({
        format: name.endsWith('.webm') ? new WebMOutputFormat() : new MkvOutputFormat(),
        target: onto(paper),
      });
      const source = new EncodedVideoPacketSource(track.codec);
      output.addVideoTrack(source);
      await output.start();
      let [before, at] = [true, 0];
      await read(async (packet) => {
        await source.add(packet, before ? { decoderConfig: config } : undefined);
        before = false;
        at += packet.byteLength;
        onProgress(Math.min(1, at / file.size));
      });
      await output.finalize();
      paper.flush();
      paper.close();
      paper = null;
      return { ...size, file: whole, seconds };
    } catch {
      // There may be no room for a second one. It can be used as it is, only that it is slower to look for a place in.
      paper?.close();
      paper = null;
      await folder.removeEntry(whole).catch(() => {});
      seconds = 0;
      await read();
      return { ...size, file: name, seconds };
    }
  } finally {
    input.dispose();
  }
}
