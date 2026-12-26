/** Where a media file is, and how it is opened: for the page, and for a worker that reads the same file. */
import { ALL_FORMATS, BlobSource, Input, UrlSource } from 'mediabunny';
import { Mended } from './mend';
import { RETRY_SECONDS, type Patience } from './patience';

export interface MediaLocation {
  blob?: Blob;
  url?: string;
  headers?: Record<string, string>;
  /**
   * How `url` is asked for, where that takes more than `fetch`: a server that may have been replaced
   * by another at the same address is asked who it is before it is sent an address with a key in it.
   * A function cannot be handed to a worker: one that reads such a file has the page ask for it.
   */
  fetch?: typeof fetch;
  /** A lower-resolution stand-in for the video track (see `media/proxy.ts`). Preview only. */
  proxy?: Blob;
  /** Told when `proxy` was found to be no use for the file: another one can be made. */
  onUselessProxy?: () => void;
  /** Of a file that was cut off, how many seconds of it there are, by what the project says (`Asset.videoEnds`). */
  ends?: { video?: number; audio?: number };
}

/**
 * A file on the server is asked for until it comes, however long the connection is down. `patience`,
 * when there is one, hears of what comes and what fails, for whoever does not wait that long.
 */
export function inputFor(loc: MediaLocation, patience: Patience | null = null): Input {
  if (loc.blob) return new Input({ source: new BlobSource(new Mended(loc.blob)), formats: ALL_FORMATS });
  const ask = loc.fetch && patience ? patience.through(loc.fetch) : (loc.fetch ?? patience?.fetch);
  const source = new UrlSource(loc.url!, {
    ...(loc.headers && { requestInit: { headers: loc.headers } }),
    ...(ask && { fetchFn: ask }),
    ...(patience && { getRetryDelay: () => RETRY_SECONDS }),
  });
  if (patience) source.on('read', patience.heard);
  return new Input({ source, formats: ALL_FORMATS });
}
