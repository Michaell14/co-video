/**
 * The worker behind `OffPage`: it opens the files it is asked for and decodes their sound, as far
 * ahead of the page as the page lets it.
 */
import { AudioSampleSink, type AudioSample, type Input, type InputAudioTrack } from 'mediabunny';
import { inputFor } from '../media/input';
import { overGaps } from './gaps';
import { PIECES, type Answer, type Ask, type Decoded, type Errand, type Got, type Hello } from './offpage';

/** Seconds of sound in one answer. */
const BATCH = 0.2;
/**
 * Answers a read may be ahead of what the page has taken: four seconds of sound. That is what a
 * page can get in one turn, and what a read holds back that the page has no use for yet.
 */
const AHEAD = 20;

const SAMPLES = {
  move: (sample: AudioSample, to: number): void => sample.setTimestamp(to),
  drop: (sample: AudioSample): void => sample.close(),
};

interface Port {
  postMessage(message: Answer | Hello | Errand, transfer?: Transferable[]): void;
}

function decoded(sample: AudioSample): Decoded {
  const channels = Array.from({ length: sample.numberOfChannels }, (_, c) => {
    const samples = new Float32Array(sample.numberOfFrames);
    sample.copyTo(samples, { planeIndex: c, format: 'f32-planar' });
    return samples;
  });
  return { timestamp: sample.timestamp, rate: sample.sampleRate, channels };
}

/** Requests that the page makes, and what it says has come of them. */
class Errands {
  private last = 0;
  private readonly under = new Map<number, (got: Got) => void>();

  constructor(private readonly port: Port) {}

  take(errand: number, got: Got): void {
    this.under.get(errand)?.(got);
  }

  /** `fetch`, for a file of the page's. What it says of the address goes for nothing: the page knows it. */
  for(file: number): typeof fetch {
    return (_, init) =>
      new Promise((resolve, reject) => {
        const errand = ++this.last;
        const { signal } = init ?? {};
        let came = 0;
        let room = PIECES;
        let body!: ReadableStreamDefaultController<Uint8Array<ArrayBuffer>>;
        const end = (): void => {
          this.under.delete(errand);
          signal?.removeEventListener('abort', giveUp);
        };
        const fail = (reason: unknown): void => {
          end();
          // Whichever of the two is waited for: the other hears nothing of it.
          reject(reason);
          body.error(reason);
        };
        const enough = (): void => this.port.postMessage({ errand, over: true });
        const giveUp = (): void => {
          enough();
          fail(signal!.reason);
        };
        const stream = new ReadableStream<Uint8Array<ArrayBuffer>>(
          {
            start: (c) => void (body = c),
            // Called when a piece has been taken, and when one has come and there is still room.
            pull: (c) => {
              const now = came + c.desiredSize!;
              if (now <= room || !this.under.has(errand)) return;
              this.port.postMessage({ errand, room: (room = now) });
            },
            cancel: () => {
              end();
              enough();
            },
          },
          { highWaterMark: PIECES },
        );
        this.under.set(errand, (got) => {
          if ('failed' in got) fail(new TypeError(got.failed));
          else if ('status' in got) resolve(new Response(stream, got));
          else if (got.piece) {
            came++;
            body.enqueue(got.piece);
          } else {
            end();
            body.close();
          }
        });
        if (signal?.aborted) return fail(signal.reason);
        signal?.addEventListener('abort', giveUp);
        this.port.postMessage({ errand, file, headers: Array.from(new Headers(init?.headers)) });
      });
  }
}

/** Answers what the page asks, on `port`. */
export function serve(port: Port): (message: Ask) => void {
  const errands = new Errands(port);
  const files = new Map<number, { input: Input; track: Promise<InputAudioTrack | null> }>();
  /** The reads under way: of which file, how many more answers each may give, and what it waits for when none. */
  const reads = new Map<number, { file: number; room: number; wake: () => void }>();

  const read = async (message: Ask & { ask: 'read' }): Promise<void> => {
    const { read: id, file, at, from, to } = message;
    const state = { file, room: AHEAD, wake: () => {} };
    reads.set(id, state);
    let sound: Decoded[] = [];
    let seconds = 0;
    const answer = (end: boolean, error: Answer['error'] = null): void => {
      port.postMessage(
        { read: id, sound, end, error },
        sound.flatMap((d) => d.channels.map((c) => c.buffer)),
      );
      sound = [];
      seconds = 0;
    };
    try {
      let open = files.get(file);
      if (!open) {
        const { byPage, ...where } = at;
        const input = inputFor({ ...where, ...(byPage && { fetch: errands.for(file) }) });
        files.set(file, (open = { input, track: input.getPrimaryAudioTrack() }));
      }
      const track = await open.track.catch(() => null);
      if (!track) {
        if (reads.has(id)) port.postMessage({ read: id, sound, end: true, error: null, unopened: true });
        return;
      }
      const sink = new AudioSampleSink(track);
      for await (const sample of overGaps(track, (a, b) => sink.samples(a, b), from, to, SAMPLES)) {
        if (reads.has(id)) sound.push(decoded(sample));
        seconds += sample.duration;
        sample.close();
        if (seconds >= BATCH && reads.has(id)) {
          answer(false);
          state.room--;
        }
        while (state.room <= 0 && reads.has(id)) await new Promise<void>((wake) => (state.wake = wake));
        if (!reads.has(id)) return;
      }
      answer(true);
    } catch (err) {
      const { name, message } = err instanceof Error ? err : new Error(String(err));
      if (reads.has(id)) answer(true, { name, message });
    } finally {
      reads.delete(id);
    }
  };

  /** A read goes no further, and what it has open is let go, also when it waits for the page. */
  const stop = (id: number): void => {
    const state = reads.get(id);
    reads.delete(id);
    state?.wake();
  };

  return (message) => {
    if (message.ask === 'read') void read(message);
    else if (message.ask === 'close') {
      files.get(message.file)?.input.dispose();
      files.delete(message.file);
      for (const [id, { file }] of Array.from(reads)) if (file === message.file) stop(id);
    } else if (message.ask === 'stop') stop(message.read);
    else if (message.ask === 'take') errands.take(message.errand, message.got);
    else {
      const state = reads.get(message.read);
      if (!state) return;
      state.room++;
      state.wake();
    }
  };
}

declare const WorkerGlobalScope: (new () => unknown) | undefined;
if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  const port = self as unknown as Port & { onmessage: ((e: MessageEvent<Ask>) => void) | null };
  const take = serve(port);
  port.onmessage = ({ data }) => take(data);
  port.postMessage({ decodes: typeof AudioDecoder !== 'undefined' });
}
