/** Process entry point of the share command: arguments, signals, the last line, the exit code. */
import { existsSync } from 'node:fs';
import { PlainError } from './arguments';
import { ShareLog } from './log';
import { Share, VERSION, helpText, homeOf, readArguments, say } from './share';
import type { Surroundings } from './share';
import * as texts from './texts';

/** Set by the build (build.mjs): the address of the hosted editor, or `null` in a clone. */
declare const __TANDEM_HOSTED_EDITOR__: string | null | undefined;

const around: Surroundings = {
  hostedEditor: typeof __TANDEM_HOSTED_EDITOR__ === 'string' ? __TANDEM_HOSTED_EDITOR__ : null,
  env: process.env,
  platform: process.platform,
  arch: process.arch,
};

/** The window may be gone by the time the last line is written. That is no reason to fail. */
for (const stream of [process.stdout, process.stderr]) stream.on('error', () => undefined);

/** Signals that come this close together are one and the same. */
const SAME_SIGNAL_MS = 1000;

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

async function main(): Promise<void> {
  const args = readArguments(process.argv.slice(2));
  if (args.help) return void say(await helpText(around));
  if (args.version) return void say(VERSION);

  const home = homeOf(process.env);
  const log = new ShareLog(home.log);
  log.write(`Tandem ${VERSION}, Node ${process.version}, ${process.platform} ${process.arch}`);
  // The server reports to the console, for whoever runs one. Here that is somebody else.
  for (const name of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    console[name] = (...values: unknown[]) => log.write(...values);
  }
  process.removeAllListeners('warning').on('warning', (warning) => log.write(warning));

  const share = new Share(args, home, log, around);
  let ending = false;
  /** Stop once, and end the process with what came of it. Asked a second time, end it at once. */
  const end = (code: number): void => {
    if (ending) process.exit(1);
    ending = true;
    share.stop().then(
      () => {
        if (code === 0) say(`\n${texts.STOPPED}`);
        process.exit(code);
      },
      (err: unknown) => {
        log.write('stopping failed:', err);
        log.begin();
        say(`\n${texts.stoppedBadly(log.path)}`);
        process.exit(1);
      },
    );
  };
  // SIGHUP is the window being closed, on Windows as well. SIGBREAK is Ctrl+Break there. All of
  // this before the first word: from then on somebody may change their mind.
  let first = -Infinity;
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] as const) {
    process.on(signal, () => {
      // When a window is closed the system tells us, and the shell we were started from does so
      // as well. That is one wish, not somebody who has lost patience.
      if (ending && performance.now() - first < SAME_SIGNAL_MS) return;
      first = performance.now();
      end(0);
    });
  }
  const breakDown = (err: unknown): void => {
    const plain = err instanceof PlainError ? err.message : null;
    if (plain === null) {
      log.write('unexpected:', err);
      log.begin();
    }
    // What fails while everything is being ended is ended already, or `stop` reports it.
    if (ending) return;
    say(
      plain ??
        texts.fileTrouble(err) ??
        texts.brokeDown(messageOf(err), existsSync(log.path) ? log.path : null),
    );
    end(1);
  };
  process.on('uncaughtException', breakDown);
  process.on('unhandledRejection', breakDown);

  say(texts.STARTING);
  try {
    await share.start();
  } catch (err) {
    breakDown(err);
  }
}

main().catch((err: unknown) => {
  // Before there is a log or anything to stop: an option that does not exist.
  say(messageOf(err));
  process.exit(1);
});
