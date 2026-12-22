/** The worker behind `Capture`: it reads a microphone's sound as it comes, and passes on the take. */
import type { Taken, Told } from './capture';

/** Microseconds of sound that are passed on together. */
const BATCH = 200_000;

interface Port {
  postMessage(message: Taken, transfer?: Transferable[]): void;
}

/** Takes what the page tells it, and gives the pieces on `port`. */
export function take(port: Port): (message: Told) => void {
  let keep = false;
  let pieces: AudioData[] = [];
  let length = 0;

  const pass = (last: boolean): void => {
    port.postMessage({ pieces, last }, pieces);
    pieces = [];
    length = 0;
  };

  const read = async (sound: ReadableStream<AudioData>): Promise<void> => {
    const reader = sound.getReader();
    for (;;) {
      const { value } = await reader.read();
      if (!value) return;
      if (!keep) {
        value.close();
        continue;
      }
      pieces.push(value);
      length += value.duration;
      if (length >= BATCH) pass(false);
    }
  };

  return (message) => {
    if ('sound' in message)
      read(message.sound).catch((error) => port.postMessage({ pieces: [], last: true, error }));
    else {
      keep = message.keep;
      if (!keep) pass(true);
    }
  };
}

declare const WorkerGlobalScope: (new () => unknown) | undefined;
if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  const port = self as unknown as Port & { onmessage: ((e: MessageEvent<Told>) => void) | null };
  const told = take(port);
  port.onmessage = ({ data }) => told(data);
  port.postMessage({ pieces: [], last: false });
}
