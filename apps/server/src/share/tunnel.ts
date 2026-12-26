/**
 * What gives this computer a web address. There is one interface for the three ways to get one, so
 * that what watches over a tunnel (keeper.ts) needs to know none of them.
 */
import { spawn } from 'node:child_process';
import type { ChildProcess, ChildProcessByStdio } from 'node:child_process';
import type { Readable } from 'node:stream';
import type { ShareLog } from './log';
import { LineReader } from './log';

export interface TunnelEvents {
  /** The address at which others reach this computer. It may come again, with another one. */
  address(address: string): void;
  /** The person has to do something first, said in `text`. Waiting for that takes as long as it takes. */
  asks(text: string): void;
  /** What it says points to a reason why there is no address, and `text` is something to do about it. */
  blames(text: string): void;
  /** It has ended by itself, or could not be started at all. */
  ended(): void;
}

export interface RunningTunnel {
  /** Resolves once nothing of it is left. */
  stop(): Promise<void>;
}

export interface Tunnel {
  /** Whether stopping it and starting it again may help when the address does not answer. */
  readonly restartable: boolean;
  /** How long after the address is known it is asked for the first time. */
  readonly settleMs: number;
  start(events: TunnelEvents): RunningTunnel;
}

/** The person's own proxy, tunnel or domain (`--url`): nothing of ours to start or to stop. */
export function ownAddress(address: string): Tunnel {
  return {
    restartable: false,
    settleMs: 0,
    start(events) {
      queueMicrotask(() => events.address(address));
      return { stop: () => Promise.resolve() };
    },
  };
}

/** How long a program that was asked to end may take over it. */
const KIND_MS = 3000;

/** Every program that is running for us. None of them is to outlive this process. */
const running = new Set<ChildProcess>();
process.on('exit', () => {
  // However we end, this still happens, except when we are killed outright. Then the program's
  // next word to us ends it: it writes to a pipe that nobody reads any more.
  for (const child of running) child.kill('SIGKILL');
});

export interface ProgramOptions {
  /** Full path. Started without a shell, so nothing in the arguments means anything to one. */
  file: string;
  args: readonly string[];
  env: NodeJS.ProcessEnv;
  log: ShareLog;
  onLine(line: string): void;
  onEnd(): void;
}

/** Start a tunnel's program, read what it says, and be able to end it. */
export function startProgram({ file, args, env, log, onLine, onEnd }: ProgramOptions): RunningTunnel {
  log.write(`starting ${file} ${args.join(' ')}`);
  // Left in our process group on purpose: when the window is closed or Ctrl+C is pressed, the
  // system tells it as well, even if this process has come to grief.
  let child: ChildProcessByStdio<null, Readable, Readable>;
  try {
    child = spawn(file, args, { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  } catch (err) {
    // Most of what can go wrong is reported by an event, but not all of it: a file that Windows
    // does not take for a program is refused right here.
    log.write(`${file} could not be started:`, err);
    queueMicrotask(onEnd);
    return { stop: () => Promise.resolve() };
  }
  running.add(child);
  let over = false;
  const ended = new Promise<void>((resolve) => {
    const end = (how: string): void => {
      if (over) return;
      over = true;
      running.delete(child);
      log.write(`${file} ${how}`);
      resolve();
      onEnd();
    };
    child.on('error', (err) => {
      // Also what `kill` reports when it fails; the program is only gone if it never ran.
      if (child.pid === undefined) end(`could not be started: ${err.message}`);
      else log.write(err.message);
    });
    child.on('exit', (code, signal) => end(`ended (${signal ?? code})`));
  });
  for (const stream of [child.stdout, child.stderr]) {
    const lines = new LineReader((line) => {
      log.write(line);
      if (!over) onLine(line);
    });
    stream.setEncoding('utf8');
    stream.on('data', (chunk: string) => lines.write(chunk));
    stream.on('end', () => lines.end());
    stream.on('error', () => undefined);
  }
  return {
    async stop() {
      if (over) return;
      child.kill('SIGTERM');
      const patience = setTimeout(() => child.kill('SIGKILL'), KIND_MS);
      await ended;
      clearTimeout(patience);
    },
  };
}
