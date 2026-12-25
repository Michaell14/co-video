/**
 * Addresses that lead somewhere once: `http://localhost:<port>/open/<random>`.
 *
 * The share command opens the browser at a link with the create key in it. Were that link handed to
 * the program that opens the browser, every user of the computer could read it in the list of
 * processes, and Windows' command line would trip over the `&` in it. So the program is given an
 * address that says nothing, and this server answers it with the link: once, for two minutes, and
 * only to this computer.
 */
import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isDirectLocal, localAddress, sendEmpty, sendError } from './http';

const PREFIX = '/open/';
const GOOD_FOR_MS = 2 * 60 * 1000;

export class OpenOnce {
  private readonly offers = new Map<string, { location: string; until: number }>();

  /** An address on this computer that leads to `location` the first time it is opened. */
  offer(location: string, port: number): string {
    const word = randomBytes(24).toString('base64url');
    this.offers.set(word, { location, until: Date.now() + GOOD_FOR_MS });
    return `${localAddress(port)}${PREFIX}${word}`;
  }

  /** Answers a request below `/open/`. Returns `false`, and does nothing, for any other path. */
  handle(req: IncomingMessage, res: ServerResponse, pathname: string, port: number): boolean {
    if (!pathname.startsWith(PREFIX)) return false;
    const word = pathname.slice(PREFIX.length);
    const offer = this.offers.get(word);
    // Whoever asks from elsewhere is told the same as for any path that does not exist, and the
    // address stays good for the browser it was made for.
    if (req.method !== 'GET' || !isDirectLocal(req, port)) {
      sendError(res, 404, 'not found');
      return true;
    }
    this.offers.delete(word);
    if (!offer || offer.until < Date.now()) {
      sendError(res, 404, 'this address works once; copy the link from the window where sharing runs');
      return true;
    }
    sendEmpty(res, 302, { Location: offer.location, 'Cache-Control': 'no-store' });
    return true;
  }
}
