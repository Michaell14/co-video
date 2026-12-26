/**
 * What has arrived of messages that are not complete yet.
 *
 * A message is handed on when all of it is there. Until then its pieces lie in our memory, and for
 * whoever may write a document they come to as much as the document may. One such message is needed
 * for a large change. Many of them that are begun and never finished would hold gigabytes for as
 * long as their senders like, and nothing else counts them, because nothing else sees them. So they
 * are counted here, all together, and each has to go on arriving.
 */
import type { Duplex } from 'node:stream';
import type { WebSocket } from 'ws';
import { Budget } from './limits';

/** Less than this of a message is not worth looking after. */
const SMALL_BYTES = 64 * 1024;
/**
 * A message that arrives slower than this is given up. Four megabytes would take over an hour at
 * that pace, and a byte now and then, sent to keep the rest of a message here, is less.
 */
const SLOWEST_BYTES_PER_S = 1024;
/** What a ping or a pong of a client takes besides its content: they come in the middle of messages. */
const CONTROL_FRAME_BYTES = 6;

interface Arriving {
  readonly ws: WebSocket;
  /** What has arrived since the last complete message, control frames left out. */
  bytes: number;
  /** The same at the last look, or 0 when a message was completed since. */
  before: number;
}

export class Incoming {
  private readonly all = new Set<Arriving>();
  private readonly held: Budget;

  /** `complain` is told, for the log, when a connection was closed to make room. */
  constructor(
    limit: number,
    private readonly complain: (message: string) => void,
  ) {
    this.held = new Budget(limit);
  }

  /** How many bytes are held now. */
  get used(): number {
    return this.held.used;
  }

  /** Count what comes in on a connection, from now until it is closed. */
  watch(ws: WebSocket, socket: Duplex): void {
    const one: Arriving = { ws, bytes: 0, before: 0 };
    this.all.add(one);
    const control = (data: Buffer): void =>
      this.settle(one, Math.min(one.bytes, data.length + CONTROL_FRAME_BYTES));
    // Ahead of `ws`, which hands on a message in the middle of being given its last piece. The
    // beginning of the next one may be in the same piece. It is not counted then, and is small.
    socket.prependListener('data', (piece: Buffer) => {
      one.bytes += piece.length;
      this.held.add(piece.length);
      if (!this.held.fits(0)) this.makeRoom();
    });
    ws.on('message', () => {
      this.settle(one, one.bytes);
      one.before = 0;
    });
    ws.on('ping', control);
    ws.on('pong', control);
    ws.on('close', () => this.forget(one));
  }

  private settle(one: Arriving, bytes: number): void {
    this.held.add(-bytes);
    one.bytes -= bytes;
  }

  private forget(one: Arriving): void {
    this.settle(one, one.bytes);
    this.all.delete(one);
  }

  /** What there is of the message goes with the connection, at once and not when it has closed. */
  private end(one: Arriving): void {
    this.forget(one);
    one.ws.terminate();
  }

  /** Close the connection with the most, unless it is the only one: one message always gets through. */
  private makeRoom(): void {
    let most: Arriving | undefined;
    let others = false;
    for (const one of this.all) {
      if (one.bytes === 0) continue;
      others ||= most !== undefined;
      if (!most || one.bytes > most.bytes) most = one;
    }
    if (!most || !others) return;
    this.complain(
      `closing a connection with ${most.bytes} bytes of an unfinished message: all of these together ` +
        `have reached MAX_INCOMING_BYTES (${this.held.limit})`,
    );
    this.end(most);
  }

  /** Close every connection whose message has hardly gone on in the `ms` since the last look. */
  check(ms: number): void {
    const least = (ms / 1000) * SLOWEST_BYTES_PER_S;
    for (const one of this.all) {
      const stands = one.before > SMALL_BYTES && one.bytes - one.before < least;
      one.before = one.bytes;
      if (stands) this.end(one);
    }
  }
}
