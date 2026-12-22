/** Where a media file is, and how it is opened: for the page, and for a worker that reads the same file. */
import { ALL_FORMATS, BlobSource, Input, UrlSource } from 'mediabunny';

export interface MediaLocation {
  blob?: Blob;
  url?: string;
  headers?: Record<string, string>;
  /** A lower-resolution stand-in for the video track (see `media/proxy.ts`). Preview only. */
  proxy?: Blob;
}

export function inputFor(loc: MediaLocation): Input {
  const source = loc.blob
    ? new BlobSource(loc.blob)
    : new UrlSource(loc.url!, loc.headers ? { requestInit: { headers: loc.headers } } : undefined);
  return new Input({ source, formats: ALL_FORMATS });
}
