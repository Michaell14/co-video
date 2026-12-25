/** Test utilities: programs of ours as they are run for real, each in a process of its own. */
import { spawn } from 'node:child_process';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { afterAll } from 'vitest';

/** A port nobody listens on at the moment. */
export async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

export function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Wait until a process has gone. One whose parent killed it with its own last breath is gone only
 * once the first process of the system has cleared it away. In some containers that one looks every
 * two seconds.
 */
export async function hasGone(pid: number, timeoutMs = 10_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (isRunning(pid)) {
    if (Date.now() > deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return true;
}

/** A program a test has started, with everything it has printed so far. */
export class Program {
  output = '';
  /** Set once it has ended. */
  code: number | null | undefined;
  readonly child: ChildProcess;
  private readonly ended: Promise<number | null>;

  constructor(file: string, args: readonly string[], options: SpawnOptions = {}) {
    this.child = spawn(file, args, { stdio: ['ignore', 'pipe', 'pipe'], ...options });
    for (const stream of [this.child.stdout, this.child.stderr]) {
      stream?.setEncoding('utf8').on('data', (chunk: string) => (this.output += chunk));
    }
    this.ended = new Promise((resolve) => {
      this.child.on('error', (err) => {
        this.output += String(err);
        this.code = null;
        resolve(null);
      });
      // Not `exit`: what it wrote last is there only now.
      this.child.on('close', (code) => {
        this.code = code;
        resolve(code);
      });
    });
  }

  get pid(): number {
    if (this.child.pid === undefined) throw new Error(`it did not start: ${this.output}`);
    return this.child.pid;
  }

  /** Wait until it has printed `text`. Fails at once when it ends without having done so. */
  async says(text: string | RegExp, timeoutMs = 30_000): Promise<void> {
    const found = (): boolean =>
      typeof text === 'string' ? this.output.includes(text) : text.test(this.output);
    const deadline = Date.now() + timeoutMs;
    while (!found()) {
      if (this.code !== undefined) throw new Error(`it ended before it said ${text}:\n${this.output}`);
      if (Date.now() > deadline) throw new Error(`it never said ${text}:\n${this.output}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  signal(signal: NodeJS.Signals): void {
    this.child.kill(signal);
  }

  /** Resolves to its exit code once it has ended, after sending it `signal` if there is one. */
  end(signal?: NodeJS.Signals): Promise<number | null> {
    if (signal && this.code === undefined) this.signal(signal);
    return this.ended;
  }
}

/** Starts programs for the tests of one file, and sees to it that none is left after the last one. */
export function usePrograms(): (file: string, args: readonly string[], options?: SpawnOptions) => Program {
  const programs: Program[] = [];
  afterAll(async () => {
    await Promise.all(programs.map((program) => program.end('SIGKILL')));
  });
  return (file, args, options) => {
    const program = new Program(file, args, options);
    programs.push(program);
    return program;
  };
}
