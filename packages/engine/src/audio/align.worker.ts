/**
 * Lines recordings up by their sound (`align.ts`) out of the page's way: comparing two that are hours
 * long takes seconds, and nothing that long may stand between two frames of a preview.
 */
import { type EarAnswer, type EarAsk, Hands } from './hands';

const port = self as unknown as {
  onmessage: ((e: MessageEvent<EarAsk>) => void) | null;
  postMessage(answer: EarAnswer): void;
};
const hands = new Hands();
port.onmessage = ({ data: { number, job } }) => port.postMessage({ number, made: hands.do(job) });
