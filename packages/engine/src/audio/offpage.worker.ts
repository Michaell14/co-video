/**
 * The worker behind `OffPage`: it opens the files it is asked for and decodes their sound, as far
 * ahead of the page as the page lets it.
 */
import { AudioSampleSink, type AudioSample, type Input, type InputAudioTrack } from 'mediabunny';
import { inputFor } from '../media/input';
import type { Answer, Ask, Decoded, Hello } from './offpage';

/** Seconds of sound in one answer. */
const BATCH = 0.2;
/**
 * Answers a read may be ahead of what the page has taken: four seconds of sound. That is what a
 * page can get in one turn, and what a read holds back that the page has no use for yet.
 */
const AHEAD = 20;

interface Port {
  postMessage(message: Answer | Hello, transfer?: Transferable[]): void;
}

function decoded(sample: AudioSample): Decoded {
  const channels = Array.from({ length: sample.numberOfChannels }, (_, c) => {
    const samples = new Float32Array(sample.numberOfFrames);
    sample.copyTo(samples, { planeIndex: c, format: 'f32-planar' });
    return samples;
  });
  return { timestamp: sample.timestamp, rate: sample.sampleRate, channels };
}

/** Answers what the page asks, on `port`. */
export function serve(port: Port): (message: Ask) => void {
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
        const input = inputFor(at);
        files.set(file, (open = { input, track: input.getPrimaryAudioTrack() }));
      }
      const track = await open.track.catch(() => null);
      if (!track) {
        if (reads.has(id)) port.postMessage({ read: id, sound, end: true, error: null, unopened: true });
        return;
      }
      for await (const sample of new AudioSampleSink(track).samples(from, to)) {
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
