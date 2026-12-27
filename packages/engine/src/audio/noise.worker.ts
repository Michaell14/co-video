/**
 * Works out the prints of a file's noise (`noise.ts`) out of the page's way: each takes a tenth of a
 * second or more, and nothing that long may stand between two frames of a preview.
 */
import { noisesIn } from './noise';
import type { PrintAnswer, PrintAsk } from './prints';

const port = self as unknown as {
  onmessage: ((e: MessageEvent<PrintAsk>) => void) | null;
  postMessage(answer: PrintAnswer): void;
};
port.onmessage = ({ data: { number, quiet, sound, rate, guessed } }) =>
  port.postMessage({ number, places: noisesIn(quiet, sound, rate, guessed) });
