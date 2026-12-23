/** Where a media file is, and how it is opened: for the page, and for a worker that reads the same file. */
import { ALL_FORMATS, BlobSource, Input, UrlSource } from 'mediabunny';
import type { Wait } from './patience';

export interface MediaLocation {
  blob?: Blob;
  url?: string;
  headers?: Record<string, string>;
  /** A lower-resolution stand-in for the video track (see `media/proxy.ts`). Preview only. */
  proxy?: Blob;
}

/**
 * A file on the server is asked for until it comes, however long the connection is down. With a
 * `wait`, whoever opens it is told instead when the server cannot be reached.
 */
export function inputFor(loc: MediaLocation, wait?: Wait): Input {
  if (loc.blob) return new Input({ source: new BlobSource(loc.blob), formats: ALL_FORMATS });
  const source = new UrlSource(loc.url!, {
    ...(loc.headers && { requestInit: { headers: loc.headers } }),
    // Reading ahead can be given up on with nobody waiting for it, which is no error: a read that
    // needs what is missing asks again.
    ...(wait && { getRetryDelay: wait.retryDelay, handleUnhandledError: () => {} }),
  });
  if (wait) source.on('read', wait.heard);
  return new Input({ source, formats: ALL_FORMATS });
}
