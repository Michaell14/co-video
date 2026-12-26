/**
 * How much of a file goes to the server with one request. Everybody sees an upload advance by what
 * has arrived, and what a broken request had sent is sent again: so a request is to take about a
 * second, whatever the line. It begins small and grows as long as the line is quick.
 */
export const PIECE_LEAST = 1024 * 1024;
export const PIECE_MOST = 8 * PIECE_LEAST;
/** A request over sooner than this could have carried more, and one that took longer than that less. */
const QUICK_MS = 500;
const SLOW_MS = 2000;

export class Pace {
  /** How many bytes the next request carries. */
  size = PIECE_LEAST;

  /** The last one took this long. */
  took(ms: number): void {
    if (ms < QUICK_MS) this.size = Math.min(PIECE_MOST, this.size * 2);
    else if (ms > SLOW_MS) this.size = Math.max(PIECE_LEAST, this.size / 2);
  }
}
