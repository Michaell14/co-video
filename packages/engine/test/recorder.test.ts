/**
 * A voiceover take: what the microphone gives, and what of it is in the file. The recorder and the
 * worker that reads the microphone are the real ones, and so is what writes the file. The microphone,
 * its track and `Worker` are stand-ins: pieces of 10 ms come from the test, and what the worker says
 * waits until the page has a turn.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Output } from 'mediabunny';
import type { Taken, Told } from '../src/audio/capture';
import { take } from '../src/audio/capture.worker';
import { VoiceRecorder } from '../src/audio/recorder';

const RATE = 8000;
/** Samples in a piece. */
const PIECE = RATE / 100;

/** Piece `n` of what the microphone gives. All its samples are 16 times `n + 1`, as 16-bit sound has them. */
class Piece {
  static open = 0;
  readonly format = 'f32-planar';
  readonly sampleRate = RATE;
  readonly numberOfFrames = PIECE;
  readonly numberOfChannels = 1;
  readonly duration = 10_000;
  readonly timestamp: number;
  constructor(readonly n: number) {
    // A microphone's clock starts anywhere.
    this.timestamp = 123_456_000 + n * 10_000;
    Piece.open++;
  }
  allocationSize(): number {
    return PIECE * 4;
  }
  copyTo(into: ArrayBuffer | ArrayBufferView, o: { frameCount?: number }): void {
    const [bytes, at] = ArrayBuffer.isView(into) ? [into.buffer, into.byteOffset] : [into, 0];
    new Float32Array(bytes, at, o.frameCount ?? PIECE).fill(((this.n + 1) * 16) / 32768);
  }
  close(): void {
    Piece.open--;
  }
}

const stage = {
  /**
   * `none`: the browser will not start a worker. `broken`: its script does not load. `silent`: that
   * is not even said.
   */
  worker: 'works' as 'works' | 'none' | 'broken' | 'silent',
  running: 0,
  /** What the worker has said and the page has not heard yet. */
  said: [] as (() => void)[],
  /** Whether the page has turns to hear anything. */
  free: true,
  breaks: () => {},
};

/** The page gets to what waits for it. */
async function turns(): Promise<void> {
  for (let i = 0; i < 10; i++) {
    await new Promise((r) => setTimeout(r));
    if (stage.free) for (const hear of stage.said.splice(0)) hear();
  }
}

class StandIn {
  onmessage: ((e: { data: Taken }) => void) | null = null;
  onerror: ((e: { message: string }) => void) | null = null;
  private up = true;
  private readonly told = take({ postMessage: (message) => this.say(message) });

  constructor() {
    if (stage.worker === 'none') throw new DOMException('Refused.', 'SecurityError');
    stage.running++;
    stage.breaks = () => this.onerror?.({ message: 'It broke.' });
    if (stage.worker === 'broken') stage.said.push(() => this.onerror?.({ message: 'It is not there.' }));
    else if (stage.worker !== 'silent') this.say({ pieces: [], last: false });
  }
  private say(data: Taken): void {
    stage.said.push(() => this.up && this.onmessage?.({ data }));
  }
  postMessage(message: Told): void {
    this.told(message);
  }
  terminate(): void {
    if (this.up) stage.running--;
    this.up = false;
  }
}

class Microphone extends EventTarget {
  readonly kind = 'audio';
  readyState = 'live';
  stopped = false;
  private sound!: ReadableStreamDefaultController<Piece>;
  private n = 0;
  readonly stream = new ReadableStream<Piece>({ start: (c) => void (this.sound = c) });
  getSettings() {
    return { latency: 0.02 };
  }
  stop(): void {
    this.stopped = true;
  }
  /** Give the next `count` pieces, and let the worker have them. */
  async gives(count: number): Promise<void> {
    for (let i = 0; i < count; i++) this.sound.enqueue(new Piece(this.n++));
    await turns();
  }
  /** Nothing more can be read from it. */
  breaks(): void {
    this.sound.error(new Error('Device lost.'));
  }
  /** Leave out `count` pieces: the device lost them. */
  loses(count: number): void {
    this.n += count;
  }
}

let microphone: Microphone;

beforeEach(() => {
  Object.assign(stage, { worker: 'works', running: 0, said: [], free: true });
  Piece.open = 0;
  microphone = new Microphone();
  vi.stubGlobal('Worker', StandIn);
  vi.stubGlobal('AudioData', Piece);
  vi.stubGlobal('MediaStreamTrack', Microphone);
  vi.stubGlobal(
    'MediaStreamTrackProcessor',
    class {
      readonly readable: ReadableStream<Piece>;
      constructor({ track }: { track: Microphone }) {
        this.readable = track.stream;
      }
    },
  );
  const stream = { getAudioTracks: () => [microphone], getTracks: () => [microphone] };
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => stream } });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

/** The pieces a take holds, by number. -1 is silence as long as a piece. */
async function pieces(file: Blob): Promise<number[]> {
  const samples = new Int16Array((await file.arrayBuffer()).slice(44));
  expect(samples.length % PIECE).toBe(0);
  return Array.from({ length: samples.length / PIECE }, (_, i) => {
    const part = samples.subarray(i * PIECE, (i + 1) * PIECE);
    expect(new Set(part).size).toBe(1);
    return Math.round(part[0] / 16) - 1;
  });
}

const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i);

/** `promise`, with the page getting its turns. */
async function heard<T>(promise: Promise<T>): Promise<T> {
  let over = false;
  const settled = promise.finally(() => (over = true));
  settled.catch(() => {});
  while (!over) await turns();
  return settled;
}

/** Every end that a take is told to have come to by itself. */
function ends(recorder: VoiceRecorder): { err: Error; take: Blob | null }[] {
  const told: { err: Error; take: Blob | null }[] = [];
  recorder.onError = (err, take) => told.push({ err, take });
  return told;
}

describe('a voiceover take', () => {
  it('is what the microphone gave between its start and its end', async () => {
    const recorder = await heard(VoiceRecorder.start());
    await microphone.gives(73);
    const file = await heard(recorder.stop());
    expect(await pieces(file)).toEqual(range(0, 73));
    expect(recorder.latency).toBe(0.02);
    expect(microphone.stopped).toBe(true);
    expect(stage.running).toBe(0);
    expect(Piece.open).toBe(0);
  });

  it('has nothing of what was said before it began', async () => {
    const early = VoiceRecorder.start();
    await microphone.gives(30);
    // The microphone is read as soon as it is open, and the take begins when `start` is through.
    const recorder = await heard(early);
    const before = Piece.open;
    await microphone.gives(10);
    const got = await pieces(await heard(recorder.stop()));
    expect(got.at(-1)).toBe(39);
    expect(got.length).toBeLessThanOrEqual(10 + before);
    expect(Piece.open).toBe(0);
  });

  it('is whole when the page had no time for it until it was stopped', async () => {
    const recorder = await heard(VoiceRecorder.start());
    stage.free = false;
    for (let i = 0; i < 20; i++) await microphone.gives(25);
    const file = recorder.stop();
    await microphone.gives(5);
    stage.free = true;
    expect(await pieces(await heard(file))).toEqual(range(0, 500));
    expect(Piece.open).toBe(0);
  });

  it('is silent where the device lost sound, and in place behind it', async () => {
    const recorder = await heard(VoiceRecorder.start());
    await microphone.gives(20);
    microphone.loses(7);
    await microphone.gives(20);
    const file = await heard(recorder.stop());
    expect(await pieces(file)).toEqual([...range(0, 20), ...Array(7).fill(-1), ...range(27, 47)]);
  });

  it('is handed over as far as it went when the worker breaks, and the microphone is given back', async () => {
    const recorder = await heard(VoiceRecorder.start());
    const told = ends(recorder);
    await microphone.gives(50);
    stage.breaks();
    stage.breaks();
    await turns();
    // The worker hands over 0.2 s at a time, and is not there any more for the last of it.
    expect(told.map(({ err }) => err.message)).toEqual(['The recording broke off.']);
    expect(await pieces(told[0].take!)).toEqual(range(0, 40));
    expect(microphone.stopped).toBe(true);
    expect(stage.running).toBe(0);
    expect(Piece.open).toBe(10);
    expect(await recorder.stop()).toBe(told[0].take);
  });

  it('has all that was handed over when the worker breaks while it is being stopped', async () => {
    const recorder = await heard(VoiceRecorder.start());
    stage.free = false;
    await microphone.gives(50);
    const file = recorder.stop();
    // The worker hands over 0.2 s at a time, and is not there any more for the last of it.
    stage.said.pop();
    stage.said.push(stage.breaks);
    stage.free = true;
    expect(await pieces(await heard(file))).toEqual(range(0, 40));
    expect(microphone.stopped).toBe(true);
    expect(stage.running).toBe(0);
  });

  it('is handed over whole, with the reason, when the microphone cannot be read any further', async () => {
    const recorder = await heard(VoiceRecorder.start());
    const told = ends(recorder);
    await microphone.gives(50);
    microphone.breaks();
    await turns();
    expect(told.map(({ err }) => [err.message, (err.cause as Error).message])).toEqual([
      ['The recording broke off.', 'Device lost.'],
    ]);
    expect(await pieces(told[0].take!)).toEqual(range(0, 50));
    expect(microphone.stopped).toBe(true);
    expect(stage.running).toBe(0);
    expect(await recorder.stop()).toBe(told[0].take);
  });

  it('is handed over whole when the microphone goes away', async () => {
    const recorder = await heard(VoiceRecorder.start());
    const told = ends(recorder);
    await microphone.gives(47);
    microphone.dispatchEvent(new Event('ended'));
    microphone.dispatchEvent(new Event('ended'));
    await turns();
    expect(told.map(({ err }) => err.message)).toEqual(['The microphone was disconnected.']);
    expect(await pieces(told[0].take!)).toEqual(range(0, 47));
    expect(stage.running).toBe(0);
    expect(Piece.open).toBe(0);
  });

  it('is given to whoever stops it in the moment the microphone goes away', async () => {
    const recorder = await heard(VoiceRecorder.start());
    const told = ends(recorder);
    await microphone.gives(47);
    // What there is of it is still being finished, and nobody has heard that it broke off.
    microphone.dispatchEvent(new Event('ended'));
    expect(told).toEqual([]);
    const file = await heard(recorder.stop());
    expect(await pieces(file)).toEqual(range(0, 47));
    expect(told.map(({ take }) => take)).toEqual([file]);
  });

  it('is said to have nothing in it when the microphone goes away before a sound came', async () => {
    const recorder = await heard(VoiceRecorder.start());
    const told = ends(recorder);
    microphone.dispatchEvent(new Event('ended'));
    await turns();
    expect(told).toEqual([{ err: new Error('The microphone was disconnected.'), take: null }]);
    await expect(recorder.stop()).rejects.toBe(told[0].err);
    expect(stage.running).toBe(0);
  });

  it('does not begin when the microphone goes away while it is made ready', async () => {
    const early = VoiceRecorder.start();
    microphone.readyState = 'ended';
    microphone.dispatchEvent(new Event('ended'));
    await expect(heard(early)).rejects.toThrow('The microphone was disconnected.');
    expect(stage.running).toBe(0);
  });

  it('does not begin when the microphone goes away while the file is begun', async () => {
    vi.spyOn(Output.prototype, 'start').mockImplementation(async () => {
      microphone.dispatchEvent(new Event('ended'));
    });
    await expect(heard(VoiceRecorder.start())).rejects.toThrow('The microphone was disconnected.');
    vi.restoreAllMocks();
    expect(microphone.stopped).toBe(true);
    expect(stage.running).toBe(0);
  });

  it('is handed over as far as it was written, once, as soon as it cannot be written', async () => {
    const recorder = await heard(VoiceRecorder.start());
    const told = ends(recorder);
    await microphone.gives(20);
    const noRoom = vi.spyOn(Piece.prototype, 'copyTo').mockImplementation(() => {
      throw new Error('No room.');
    });
    await microphone.gives(60);
    noRoom.mockRestore();
    expect(told.map(({ err }) => [err.message, (err.cause as Error).message])).toEqual([
      ['The recording broke off.', 'No room.'],
    ]);
    expect(await pieces(told[0].take!)).toEqual(range(0, 20));
    expect(microphone.stopped).toBe(true);
    expect(stage.running).toBe(0);
  });

  it('has what was written before it when the last of it cannot be written', async () => {
    const recorder = await heard(VoiceRecorder.start());
    await microphone.gives(20);
    const noRoom = vi.spyOn(Piece.prototype, 'copyTo').mockImplementation(() => {
      throw new Error('No room.');
    });
    await microphone.gives(5);
    expect(await pieces(await heard(recorder.stop()))).toEqual(range(0, 20));
    noRoom.mockRestore();
    expect(microphone.stopped).toBe(true);
    expect(stage.running).toBe(0);
  });

  it('says why when nothing of it could be written', async () => {
    const recorder = await heard(VoiceRecorder.start());
    const noRoom = vi.spyOn(Piece.prototype, 'copyTo').mockImplementation(() => {
      throw new Error('No room.');
    });
    await microphone.gives(5);
    await expect(heard(recorder.stop())).rejects.toThrow('No room.');
    noRoom.mockRestore();
    expect(microphone.stopped).toBe(true);
    expect(stage.running).toBe(0);
  });

  it('is thrown away with the worker when it is cancelled', async () => {
    const recorder = await heard(VoiceRecorder.start());
    await microphone.gives(20);
    await recorder.cancel();
    expect(microphone.stopped).toBe(true);
    expect(stage.running).toBe(0);
  });

  it('is read by the page where nothing is heard of the worker', async () => {
    stage.worker = 'silent';
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    const early = VoiceRecorder.start();
    await vi.advanceTimersByTimeAsync(10_000);
    vi.useRealTimers();
    const recorder = await heard(early);
    expect(stage.running).toBe(0);
    await microphone.gives(8);
    expect(await pieces(await heard(recorder.stop()))).toEqual(range(0, 8));
  });

  it.each(['none', 'broken'] as const)(
    'is read by the page where a worker cannot do it (%s)',
    async (worker) => {
      stage.worker = worker;
      const at = performance.now();
      const recorder = await heard(VoiceRecorder.start());
      // It is not waited for as one is that may still come.
      expect(performance.now() - at).toBeLessThan(3000);
      expect(stage.running).toBe(0);
      await microphone.gives(8);
      expect(await pieces(await heard(recorder.stop()))).toEqual(range(0, 8));
    },
  );
});
