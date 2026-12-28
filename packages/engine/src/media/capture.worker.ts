/** The worker behind `capture.ts`: it writes one recording, or mends one, and is ended by the page. */
import { CaptureWriter, mend, type FromCapture, type ToCapture } from './captureWriter';

declare const WorkerGlobalScope: (new () => unknown) | undefined;
if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  const port = self as unknown as {
    postMessage(message: FromCapture): void;
    onmessage: ((e: MessageEvent<ToCapture>) => void) | null;
  };
  const tell = (message: FromCapture): void => port.postMessage(message);
  const writer = new CaptureWriter(tell);
  port.onmessage = ({ data }) => {
    const work =
      'record' in data
        ? writer.record(data.record)
        : 'begin' in data
          ? writer.begin()
          : 'roomMade' in data
            ? writer.lookForRoom(true)
            : 'ended' in data
              ? writer.ended(data.ended)
              : 'end' in data
                ? writer.end('asked')
                : 'letGo' in data
                  ? writer.letGo()
                  : mend(data.mend, tell);
    work.catch((err: unknown) => tell({ failed: err instanceof Error ? err.message : String(err) }));
  };
}
