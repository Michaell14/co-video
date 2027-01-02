/**
 * Makes a GIF out of the page's way: finding the nearest of 256 colours for each pixel of half a minute
 * takes seconds, and the page has the film to draw meanwhile.
 */
import { GifHands, type GifAnswer, type GifAsk } from './hands';

const port = self as unknown as {
  onmessage: ((e: MessageEvent<GifAsk>) => void) | null;
  postMessage(answer: GifAnswer, given?: Transferable[]): void;
};
const hands = new GifHands();
port.onmessage = ({ data: { number, job } }) => {
  try {
    const made = hands.do(job);
    port.postMessage({ number, made }, made instanceof Uint8Array ? [made.buffer] : []);
  } catch (err) {
    port.postMessage({ number, made: null, failed: String(err) });
  }
};
