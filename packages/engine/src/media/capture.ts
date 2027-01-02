/**
 * Recording the screen, a camera, a microphone and the sound of the computer, each into a file of its own.
 *
 *     const recording = await Recording.open({ screen: true, microphone: true });   // the browser asks
 *     recording.begin();                                                            // from here it is kept
 *     const { files } = await recording.stop();
 *
 * What is taken is written to the device by a worker as it comes (`captureWriter.ts`). All files begin at
 * the same moment. They stay on the device until `forgetRecording` is called, which is to be done once
 * they are in a project; until then `leftBehind` lists them, after a crash as well.
 *
 * Every sentence in here is for a person to read.
 */
import { captureFolder, fileIn, forgetRecording, type CaptureKind } from './captureStore';
import type { CapturedPart, CaptureEnd, CaptureNow, FromCapture, ToCapture } from './captureWriter';

/** What is to be recorded. */
export interface CaptureAsk {
  /** A screen, a window or a tab. The browser asks which. */
  screen?: boolean;
  /** What is heard on the computer. The browser offers it along with the screen, where it can. */
  computerSound?: boolean;
  /** True, or the id of one of `captureDevices`. */
  camera?: boolean | string;
  microphone?: boolean | string;
  /** Frames a second of the screen, 30 without a word on it. */
  frameRate?: 30 | 60;
  /** Asked to give up something else on the device when it is too full to begin. Says whether it did. */
  makeRoom?: (missing: number) => Promise<boolean>;
}

/** Why something cannot be recorded: a sentence to show as it is. */
export class CaptureRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CaptureRefused';
  }
}

export interface RecordedFile {
  kind: CaptureKind;
  /** It lies on the device and can be read until `forgetRecording`. */
  file: File;
  seconds: number;
  width?: number;
  height?: number;
}

/** A recording that is over. */
export interface Recorded {
  id: string;
  files: RecordedFile[];
  /** How long the longest of them is. */
  seconds: number;
  /** What there is to say of it: why it ended by itself, what is shorter than the rest, what was lost. */
  said: string[];
}

declare const MediaStreamTrackProcessor:
  | (new (init: { track: MediaStreamTrack; maxBufferSize?: number }) => {
      readonly readable: ReadableStream<VideoFrame | AudioData>;
    })
  | undefined;

const IN_ORDER = ['screen', 'computerSound', 'camera', 'microphone'] as const;

/** So many pieces may wait for the worker: a second of sound, and a few frames, which are large. */
const WAITING: Record<CaptureKind, number> = { screen: 4, camera: 4, microphone: 100, computerSound: 100 };

/** For each thing null when it can be recorded here, and otherwise why it cannot. */
export function canCapture(): Record<CaptureKind, string | null> {
  const all = (said: string | null): Record<CaptureKind, string | null> => ({
    ...{ screen: said, camera: said, microphone: said, computerSound: said },
  });
  if (!globalThis.isSecureContext || !navigator.mediaDevices?.getUserMedia)
    return all('Browsers record only on pages that were opened over https, or on this computer itself.');
  if (
    typeof MediaStreamTrackProcessor === 'undefined' ||
    typeof VideoEncoder === 'undefined' ||
    typeof Worker === 'undefined' ||
    !navigator.storage?.getDirectory
  )
    return all('This browser cannot do that. Chrome and Edge on a computer can.');
  const screen =
    typeof navigator.mediaDevices.getDisplayMedia === 'function'
      ? null
      : 'The screen cannot be recorded on this device. Chrome and Edge on a computer can.';
  return { screen, camera: null, microphone: null, computerSound: screen };
}

/** A camera or a microphone. `label` is empty as long as the browser was never allowed to use one. */
export interface CaptureDevice {
  id: string;
  label: string;
}

export async function captureDevices(): Promise<{ cameras: CaptureDevice[]; microphones: CaptureDevice[] }> {
  const list = (await navigator.mediaDevices?.enumerateDevices().catch(() => [])) ?? [];
  const of = (kind: MediaDeviceKind): CaptureDevice[] =>
    list.filter((d) => d.kind === kind && d.deviceId).map(({ deviceId: id, label }) => ({ id, label }));
  return { cameras: of('videoinput'), microphones: of('audioinput') };
}

const CALLED: Record<CaptureKind, string> = {
  screen: 'The screen',
  camera: 'The camera',
  microphone: 'The microphone',
  computerSound: 'The sound of the computer',
};

/** Why the browser does not give it. */
function whyNot(kind: CaptureKind, err: unknown): string {
  const { name, message } = (err ?? {}) as Partial<Error>;
  if (kind === 'screen') {
    if (name === 'NotAllowedError' && /system/i.test(message ?? ''))
      return 'Your computer does not let the browser see the screen. Allow it in the privacy settings of the computer, then try again.';
    return name === 'NotAllowedError'
      ? 'Nothing was shared, so nothing is recorded.'
      : 'The screen could not be shared. Try again, or choose another window.';
  }
  if (name === 'NotAllowedError')
    return `${CALLED[kind]} is blocked. Allow it for this page in the browser, then try again.`;
  if (name === 'NotFoundError' || name === 'OverconstrainedError')
    return `No ${kind} was found. Connect one, then try again.`;
  return `${CALLED[kind]} cannot be used now. Another program may be using it: close that, then try again.`;
}

const NO_SOUND =
  'The sound of the computer was not shared. Switch it on in the window where you choose what to share. Some computers offer it only for a browser tab.';

const NOT_SHARED = 'The screen is not shared any more, so nothing was recorded.';

const which = (asked: boolean | string): MediaTrackConstraints =>
  typeof asked === 'string' ? { deviceId: { exact: asked } } : {};

/** Nothing is made better here: that is for speaking on the phone, and spoils a recording. */
const AS_IT_IS = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };

/** Ask for a camera and a microphone, together if both are wanted. What cannot be had does not keep the other away. */
async function devices(
  { camera, microphone, screen }: CaptureAsk,
  missing: Recording['missing'],
): Promise<MediaStreamTrack[]> {
  // Beside a screen a camera is shown small.
  const [width, height] = screen ? [1280, 720] : [1920, 1080];
  const video = camera && {
    ...{ ...which(camera), width: { ideal: width }, height: { ideal: height }, frameRate: { ideal: 30 } },
  };
  const audio = microphone && { ...which(microphone), ...AS_IT_IS };
  const ask = async (constraints: MediaStreamConstraints): Promise<MediaStreamTrack[]> =>
    (await navigator.mediaDevices.getUserMedia(constraints)).getTracks();
  if (video && audio) {
    try {
      return await ask({ video, audio });
    } catch {
      // Which of the two it was the browser does not say.
    }
  }
  const got: MediaStreamTrack[] = [];
  for (const [kind, constraints] of [
    ['camera', video && { video }],
    ['microphone', audio && { audio }],
  ] as const) {
    if (!constraints) continue;
    try {
      got.push(...(await ask(constraints)));
    } catch (err) {
      missing.push({ kind, said: whyNot(kind, err) });
    }
  }
  return got;
}

/** What asks the browser for a screen, with what not every browser knows yet and passes over. */
interface ScreenAsk extends DisplayMediaStreamOptions {
  systemAudio?: 'include' | 'exclude';
  surfaceSwitching?: 'include' | 'exclude';
  selfBrowserSurface?: 'include' | 'exclude';
}

/** A recording, from when the browser has been asked until it is over. */
export class Recording {
  /** Told several times a second while it runs. */
  onNow: ((now: CaptureNow) => void) | null = null;
  /** One of the things went away, and the others are recorded on. */
  onGone: ((kind: CaptureKind, said: string) => void) | null = null;
  /**
   * It ended by itself: the sharing was stopped with the button of the browser, everything was unplugged
   * or the device is full. At most once, and not after `stop` or `cancel`.
   */
  onEnd: ((recorded: Recorded) => void) | null = null;

  /** What was asked for and cannot be had, and why. The rest can be recorded without it. */
  readonly missing: { kind: CaptureKind; said: string }[] = [];
  private readonly tracks = new Map<CaptureKind, MediaStreamTrack>();
  /** Tracks that are not recorded and have to live as long as one that is. */
  private readonly beside: MediaStreamTrack[] = [];
  private live: CaptureKind[] = [];
  private readonly goneAt: { kind: CaptureKind; seconds: number }[] = [];
  private seconds = 0;
  private worker: Worker | null = null;
  private begun = false;
  private asked = false;
  private closed = false;
  private awake: { release(): Promise<void> } | null = null;
  /** Ends the wait for the worker, when there is nothing left to wait for. */
  private giveUp: (why: CaptureRefused) => void = () => {};
  private ended!: (recorded: Recorded) => void;
  private readonly over = new Promise<Recorded>((r) => (this.ended = r));

  private constructor(readonly id: string) {}

  /**
   * Have the browser ask for everything that is wanted. Call it from the click itself, without waiting for
   * anything before: browsers share a screen only right after one. Throws `CaptureRefused` when the screen
   * is not shared, or nothing of what was asked for can be had.
   */
  static async open(ask: CaptureAsk): Promise<Recording> {
    const can = canCapture();
    const wanted = IN_ORDER.filter((k) => ask[k]);
    if (!wanted.length) throw new CaptureRefused('Choose what is to be recorded first.');
    const cannot = wanted.map((k) => can[k]).find((said) => said !== null);
    if (cannot) throw new CaptureRefused(cannot);

    const it = new Recording(crypto.randomUUID());
    try {
      if (ask.screen || ask.computerSound) await it.shareScreen(ask);
      let free = await roomNow();
      if (free !== null && free < LEAST_ROOM && (await ask.makeRoom?.(LEAST_ROOM - free)))
        free = await roomNow();
      if (free !== null && free < LEAST_ROOM)
        throw new CaptureRefused(
          'There is hardly any room left on this device, so a recording would break off soon. Delete something first.',
        );
      for (const track of await devices(ask, it.missing))
        it.tracks.set(track.kind === 'video' ? 'camera' : 'microphone', track);
      if (!it.tracks.size) throw new CaptureRefused(it.missing.map(({ said }) => said).join(' '));
      await it.hand(ask);
      return it;
    } catch (err) {
      await it.cancel();
      throw err;
    }
  }

  private async shareScreen(ask: CaptureAsk): Promise<void> {
    const options: ScreenAsk = {
      video: { frameRate: { ideal: ask.frameRate ?? 30, max: ask.frameRate ?? 30 } },
      audio: ask.computerSound ? AS_IT_IS : false,
      systemAudio: ask.computerSound ? 'include' : 'exclude',
      surfaceSwitching: 'include',
      selfBrowserSurface: 'exclude',
    };
    const shared = await navigator.mediaDevices.getDisplayMedia(options).catch((err: unknown) => {
      throw new CaptureRefused(whyNot('screen', err));
    });
    const [video] = shared.getVideoTracks();
    const [audio] = shared.getAudioTracks();
    if (video) {
      // Letters are to stay sharp, whatever the browser would rather save.
      video.contentHint = 'detail';
      if (ask.screen) this.tracks.set('screen', video);
      else this.beside.push(video);
    }
    if (audio && ask.computerSound) this.tracks.set('computerSound', audio);
    else if (ask.computerSound) this.missing.push({ kind: 'computerSound', said: NO_SOUND });
  }

  /** Give what the browser gave to the worker, and wait until everything has something to show. */
  private async hand(ask: CaptureAsk): Promise<void> {
    tidyUp();
    const worker = (this.worker = new Worker(new URL('./capture.worker.ts', import.meta.url), {
      type: 'module',
    }));
    this.live = IN_ORDER.filter((kind) => this.tracks.has(kind));
    await new Promise<void>((ready, broke) => {
      this.giveUp = broke;
      worker.onerror = ({ message }) => {
        broke(new CaptureRefused('The recording could not be begun. Try again.'));
        console.warn('Recording:', message);
        this.broke();
      };
      worker.onmessage = ({ data }: MessageEvent<FromCapture>) => {
        if ('ready' in data) {
          this.live = data.ready;
          if (data.ready.length) ready();
          else broke(new CaptureRefused('Nothing came of what is to be recorded. Try again.'));
        } else if ('failed' in data) {
          console.warn('Recording:', data.failed);
          broke(new CaptureRefused('The recording could not be begun. Try again.'));
          this.broke();
        } else this.hear(data);
      };
      this.handOut(ask);
    });
  }

  /** Give the worker what comes of each track. */
  private handOut(ask: CaptureAsk): void {
    // The browser asks one thing after the other, and what it gave first can be gone when it has asked the last.
    for (const kind of this.live)
      if (this.tracks.get(kind)!.readyState === 'ended') this.hear({ gone: kind, broke: false });
    if (this.closed) return;
    const parts = this.live.map((kind) => ({
      kind,
      frameRate: kind === 'screen' ? (ask.frameRate ?? 30) : 30,
      pieces: new MediaStreamTrackProcessor!({
        ...{ track: this.tracks.get(kind)!, maxBufferSize: WAITING[kind] },
      }).readable,
    }));
    // Its stream says so as well, except when it goes in the moment in which that is handed over.
    for (const kind of this.live)
      this.tracks.get(kind)!.addEventListener('ended', () => this.say({ ended: kind }));
    this.say(
      { record: { id: this.id, parts } },
      parts.map(({ pieces }) => pieces),
    );
  }

  private say(message: ToCapture, transfer: Transferable[] = []): void {
    this.worker?.postMessage(message, transfer);
  }

  private hear(data: FromCapture): void {
    if ('now' in data) {
      this.seconds = data.now.seconds;
      if (!this.asked) this.onNow?.(data.now);
    } else if ('gone' in data) {
      this.live = this.live.filter((k) => k !== data.gone);
      if (!this.begun) {
        // During a countdown. Without the screen there is nothing to begin with, the rest is only missing.
        if (data.gone === 'screen' || !this.live.length) this.nothing();
        else this.missing.push({ kind: data.gone, said: `${CALLED[data.gone]} is not there any more.` });
      } else if (data.gone !== 'screen' && this.live.length) {
        this.goneAt.push({ kind: data.gone, seconds: this.seconds });
        const what = data.broke ? 'could not be recorded any further' : 'is not there any more';
        this.onGone?.(data.gone, `${CALLED[data.gone]} ${what}. The rest is recorded on.`);
      }
    } else if ('over' in data) void this.finish(data.over.end, data.over.parts);
  }

  /** It was over before it was begun. */
  private nothing(): void {
    const said = this.tracks.has('screen') ? NOT_SHARED : 'What was to be recorded is not there any more.';
    this.giveUp(new CaptureRefused(said));
    this.handOver({ id: this.id, files: [], seconds: 0, said: [said] });
    void this.cancel();
  }

  /** The worker broke. What it had written is on the device, and is mended like after a crash. */
  private broke(): void {
    if (this.closed || !this.begun) return;
    void this.release();
    void rescueRecording(this.id).then(
      (recorded) =>
        this.handOver({ ...recorded, said: ['The recording broke off.', ...recorded.said.slice(1)] }),
      () =>
        this.handOver({
          id: this.id,
          files: [],
          seconds: 0,
          said: ['The recording broke off. Nothing of it could be kept.'],
        }),
    );
  }

  private async finish(end: CaptureEnd, parts: CapturedPart[]): Promise<void> {
    void this.release();
    const why: Record<CaptureEnd, string | null> = {
      asked: null,
      unshared: 'The screen is not shared any more, so the recording has ended.',
      nothing: 'What was being recorded is not there any more, so the recording has ended.',
      broke: 'The screen could not be recorded any further, so the recording has ended.',
      full: 'The recording has ended because this device is full. What was recorded until then is kept.',
    };
    const recorded = await filesOf(this.id, parts);
    const short = this.goneAt.map(
      ({ kind, seconds }) => `${CALLED[kind]} was there only for the first ${lasted(seconds)}.`,
    );
    const never = this.live
      .filter((kind) => !parts.some((p) => p.kind === kind))
      .map((kind) => `${CALLED[kind]} gave nothing, so it is missing.`);
    this.handOver({
      ...recorded,
      said: [...(why[end] ? [why[end]] : []), ...short, ...never, ...recorded.said],
    });
  }

  private handOver(recorded: Recorded): void {
    this.ended(recorded);
    if (!this.asked) this.onEnd?.(recorded);
  }

  /** What is recorded. */
  get kinds(): readonly CaptureKind[] {
    return this.live;
  }

  /** The picture of the screen or the camera, to be shown while it is recorded. */
  picture(kind: 'screen' | 'camera'): MediaStream | null {
    const track = this.tracks.get(kind);
    return track ? new MediaStream([track]) : null;
  }

  /** From now on it is kept. What came before, during a countdown, is not. */
  begin(): void {
    if (this.begun || this.closed) return;
    this.begun = true;
    this.say({ begin: true });
    void navigator.wakeLock?.request('screen').then(
      (lock) => (this.closed ? void lock.release() : (this.awake = lock)),
      () => {},
    );
  }

  /** Something else was deleted for it while it runs: how much is `left` is to be found out anew. */
  roomMade(): void {
    this.say({ roomMade: true });
  }

  /** End it. Comes to the same as what `onEnd` was told when it had ended by itself before. */
  stop(): Promise<Recorded> {
    this.asked = true;
    if (!this.begun) {
      void this.cancel();
      return Promise.resolve({ id: this.id, files: [], seconds: 0, said: ['Nothing was recorded.'] });
    }
    this.say({ end: true });
    return this.over;
  }

  /** Give it up and throw away what there is of it. */
  async cancel(): Promise<void> {
    this.asked = true;
    const gone = this.release();
    // Whoever has asked it to stop before is not to wait for ever.
    this.ended({ id: this.id, files: [], seconds: 0, said: ['Nothing was recorded.'] });
    await gone;
    // Its files are let go of a moment after the worker has gone.
    for (let n = 0; n < 20 && (await captureFolder(this.id)); n++) {
      await forgetRecording(this.id);
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  /** Give back the screen, the camera and the microphone: their lights go out. Done when the worker has gone. */
  private async release(): Promise<void> {
    this.closed = true;
    for (const track of [...this.tracks.values(), ...this.beside]) track.stop();
    void this.awake?.release().catch(() => {});
    this.awake = null;
    const { worker } = this;
    this.worker = null;
    if (worker) await ended(worker);
  }
}

/** How long a worker that is stuck may take to let go of everything (ms). */
const LET_GO = 1000;

/** End the worker of a recording, once it has closed what the browser gave it (see `read` in `captureWriter.ts`). */
async function ended(worker: Worker): Promise<void> {
  await new Promise<void>((done) => {
    worker.onmessage = ({ data }: MessageEvent<FromCapture>) => 'empty' in data && done();
    worker.postMessage({ letGo: true } satisfies ToCapture);
    setTimeout(done, LET_GO);
  });
  worker.terminate();
}

/**
 * A frame that comes in the moment in which the browser hands a track over to the worker is lost, and counts
 * as in use until the page is tidied up. One a recording can do without (see `copied` in `captureWriter.ts`),
 * but with two from earlier ones the browser gives no picture of that screen any more. A page cannot ask to
 * be tidied up: the browser does it when much memory was asked for, and that this is never used costs nothing.
 */
function tidyUp(): void {
  try {
    new ArrayBuffer(64 * 2 ** 20);
  } catch {
    // There is no memory for it, and then it is tidied up anyway.
  }
}

/** Less than this free, in bytes, is not worth beginning with. */
const LEAST_ROOM = 250 * 2 ** 20;

async function roomNow(): Promise<number | null> {
  const { quota, usage } = (await navigator.storage.estimate?.().catch(() => null)) ?? {};
  return quota === undefined || usage === undefined ? null : quota - usage;
}

const lasted = (seconds: number): string => {
  const [n, one] =
    seconds < 90 ? [Math.max(1, Math.round(seconds)), 'second'] : [Math.round(seconds / 60), 'minute'];
  return n === 1 ? one : `${n} ${one}s`;
};

/** The files of a recording that is over, and what is to be said of how they came out. */
async function filesOf(id: string, parts: readonly CapturedPart[]): Promise<Recorded> {
  const folder = await captureFolder(id);
  const files: RecordedFile[] = [];
  for (const { kind, file: name, seconds, width, height } of parts) {
    const file = folder && (await fileIn(folder, name));
    if (file?.size) files.push({ kind, file, seconds, ...(width && height && { width, height }) });
  }
  const slow = parts.some((p) => p.slow > 0.05);
  return {
    ...{ id, files, seconds: Math.max(0, ...files.map((f) => f.seconds)) },
    said: [
      ...(files.length ? [] : ['Nothing was recorded.']),
      ...(slow
        ? [
            'This computer could not keep up, so the picture jumps in places. Close other programs, or record a smaller window.',
          ]
        : []),
    ],
  };
}

/**
 * Make files that can be used of a recording that was left behind (`leftBehind`). A long one takes as long
 * as copying it. Its files stay on the device like those of any other recording until `forgetRecording`.
 */
export async function rescueRecording(
  id: string,
  { signal, onProgress }: { signal?: AbortSignal; onProgress?: (share: number) => void } = {},
): Promise<Recorded> {
  signal?.throwIfAborted();
  const worker = new Worker(new URL('./capture.worker.ts', import.meta.url), { type: 'module' });
  try {
    const parts = await new Promise<CapturedPart[]>((done, broke) => {
      signal?.addEventListener('abort', () => broke(signal.reason), { once: true });
      worker.onerror = ({ message }) => broke(new Error(message));
      worker.onmessage = ({ data }: MessageEvent<FromCapture>) => {
        if ('over' in data) done(data.over.parts);
        else if ('failed' in data) broke(new CaptureRefused('This recording cannot be read any more.'));
        else if ('mending' in data) onProgress?.(data.mending);
      };
      worker.postMessage({ mend: id } satisfies ToCapture);
    });
    const recorded = await filesOf(id, parts);
    return {
      ...recorded,
      said: recorded.files.length
        ? ['The recording was broken off. Its last few seconds are missing.', ...recorded.said]
        : ['There was nothing in it yet.'],
    };
  } finally {
    worker.terminate();
  }
}
