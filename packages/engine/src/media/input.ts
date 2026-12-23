/** Where a media file is, and how it is opened: for the page, and for a worker that reads the same file. */
import { ALL_FORMATS, BlobSource, Input, UrlSource } from 'mediabunny';
import { RETRY_SECONDS, type Patience } from './patience';

export interface MediaLocation {
  blob?: Blob;
  url?: string;
  headers?: Record<string, string>;
  /** A lower-resolution stand-in for the video track (see `media/proxy.ts`). Preview only. */
  proxy?: Blob;
}

/**
 * A file on the server is asked for until it comes, however long the connection is down. `patience`,
 * when there is one, hears of what comes and what fails, for whoever does not wait that long.
 */
export function inputFor(loc: MediaLocation, patience: Patience | null = null): Input {
  if (loc.blob) return new Input({ source: new BlobSource(loc.blob), formats: ALL_FORMATS });
  const source = new UrlSource(loc.url!, {
    ...(loc.headers && { requestInit: { headers: loc.headers } }),
    ...(patience && { fetchFn: patience.fetch, getRetryDelay: () => RETRY_SECONDS }),
  });
  if (patience) source.on('read', patience.heard);
  return new Input({ source, formats: ALL_FORMATS });
}
