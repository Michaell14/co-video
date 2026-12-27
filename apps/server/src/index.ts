/** Process entry point: configuration from the environment, startup line, graceful shutdown. */
import { optionsFromEnvironment } from './environment';
import { startLocked } from './lock';
import { SERVER_VERSION } from './server';

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

function fail(message: string): never {
  console.error(`[tandem] ${message}`);
  process.exit(1);
}

let options: ReturnType<typeof optionsFromEnvironment>;
try {
  options = optionsFromEnvironment(process.env, process.cwd());
} catch (err) {
  fail(messageOf(err));
}

const server = await startLocked(options).catch((err: unknown) => fail(`could not start: ${messageOf(err)}`));

console.log(`[tandem] server v${SERVER_VERSION} listening on ${server.url} (data in ${options.dataDir})`);

/** Signals that come this close together are one and the same. */
const SAME_SIGNAL_MS = 1000;

let stopping = false;
let first = -Infinity;
// SIGHUP is the window being closed, on Windows as well. SIGBREAK is Ctrl+Break there.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] as const) {
  process.on(signal, () => {
    if (stopping) {
      // When a window is closed the system tells us, and the shell we were started from does so as
      // well. That is one wish. A later one means "now": stop waiting for the flush.
      if (performance.now() - first >= SAME_SIGNAL_MS) process.exit(1);
      return;
    }
    stopping = true;
    first = performance.now();
    server.close().then(
      () => {
        const unsaved = server.unsavedCount();
        // Whoever restarts it by the exit code is not to take this for a server that ended well.
        if (unsaved > 0) fail(`${unsaved} document(s) could not be written, see above`);
        process.exit(0);
      },
      (err: unknown) => {
        console.error('[tandem] shutdown did not complete cleanly:', err);
        process.exit(1);
      },
    );
  });
}
