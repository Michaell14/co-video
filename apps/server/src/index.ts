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

let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    // A second signal means "now": stop waiting for the flush.
    if (stopping) process.exit(1);
    stopping = true;
    server.close().then(
      () => process.exit(0),
      (err: unknown) => {
        console.error('[tandem] shutdown did not complete cleanly:', err);
        process.exit(1);
      },
    );
  });
}
