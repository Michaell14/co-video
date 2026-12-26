/**
 * The master of a preview, on the browser's audio thread: the same `MasterChain` an export passes
 * its sound through.
 *
 * The browser loads this file by itself, so it imports nothing but that class. It takes `MasterAsk`
 * from the page and tells it ten times a second what has gone through, while it is asked to count.
 */
import { MasterChain } from '@tandem/core/masterChain';
import type { MasterAsk, MasterSettings } from './master';

/** What the browser gives a file like this one, as far as it is used here. */
declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(
  name: string,
  processor: new (options: { processorOptions?: MasterSettings }) => AudioWorkletProcessor,
): void;

/** Seconds of silence after which nothing is left in the limiter, not even of its way back up. */
const EMPTY = 2;

class Master extends AudioWorkletProcessor {
  private readonly chain = new MasterChain(sampleRate);
  private counting = false;
  /** For how many samples there has been nothing to hear. */
  private silent = Infinity;

  constructor({ processorOptions }: { processorOptions?: MasterSettings }) {
    super();
    if (processorOptions) this.chain.set(processorOptions);
    this.port.onmessage = ({ data }: MessageEvent<MasterAsk>) => {
      if ('counting' in data) {
        this.counting = data.counting;
        // What has gone by until now belongs to nothing that is counted.
        this.chain.take();
      } else this.chain.set(data);
    };
  }

  process([input]: Float32Array[][], [output]: Float32Array[][]): boolean {
    const [left, right] = output;
    // Nothing is connected, or nothing that is has sounded for a while: then there is no input at all.
    if (input[0]) {
      left.set(input[0]);
      right.set(input[1] ?? input[0]);
    }
    if (left.some((x) => x !== 0) || right.some((x) => x !== 0)) this.silent = 0;
    else this.silent += left.length;
    // A page that lies open and plays nothing is to cost nothing. Silence goes through as silence.
    if (!this.counting && this.silent > EMPTY * sampleRate) return true;
    this.chain.process(output);
    if (this.counting && this.chain.due) this.port.postMessage(this.chain.take());
    return true;
  }
}

registerProcessor('tandem-master', Master);
