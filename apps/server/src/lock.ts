/**
 * Keeps two servers off one data directory.
 *
 * Each server holds the documents of its open projects in memory and writes them from there, so
 * two of them on one directory undo each other's work without noticing. `lock` in the directory
 * says who is on it. It is a note, not a lock of the system: a server that was killed leaves its
 * note behind, and that must never keep the next one from starting. So the note only counts when
 * the process it names is alive on this very computer and a Tandem answers where it says.
 */
import { rm } from 'node:fs/promises';
import { request } from 'node:http';
import { hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { readServerHealth } from '@tandem/core';
import type { ServerHealth } from '@tandem/core';
import { createTandemServer } from './server';
import type { TandemServer, TandemServerOptions } from './server';
import { atomicWrite, errorCode, readFileIfExists } from './util';

const LOCK_FILE = 'lock';
/** Long enough for a server that is busy, short enough to wait for at a start. */
const ANSWER_MS = 2000;
const MAX_HEALTH_BYTES = 64 * 1024;

export interface LockNote {
  pid: number;
  port: number;
  /** The name of the computer. A process id means nothing on another one, or in another container. */
  host: string;
  /** Where the server answers on that computer, as it need not listen on loopback. */
  url: string;
}

/** Another server is on the data directory. */
export class DataDirInUseError extends Error {
  constructor(
    readonly dataDir: string,
    readonly holder: LockNote,
  ) {
    super(
      `another Tandem server (process ${holder.pid}, port ${holder.port}) is running on ${dataDir}; ` +
        'stop that one first, or give this one a directory of its own',
    );
    this.name = 'DataDirInUseError';
  }
}

/**
 * What answers at `url`: the health of a Tandem server, `'other'` for a program that is something
 * else or does not answer in time, `null` when nobody listens there.
 */
export function whoAnswers(url: string, timeoutMs = ANSWER_MS): Promise<ServerHealth | 'other' | null> {
  return new Promise((done) => {
    const req = request(`${url}/api/health`, { agent: false, timeout: timeoutMs }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => {
        text += chunk;
        if (text.length > MAX_HEALTH_BYTES) req.destroy(new Error('too long for a health answer'));
      });
      res.on('end', () => {
        let health: ServerHealth | null = null;
        try {
          health = readServerHealth(JSON.parse(text));
        } catch {
          // No JSON, so not one of ours.
        }
        done(health?.name === 'tandem' ? health : 'other');
      });
      res.on('error', () => done('other'));
    });
    const deadline = setTimeout(() => req.destroy(new Error('no answer in time')), timeoutMs);
    req.on('close', () => clearTimeout(deadline));
    req.on('error', (err) => {
      const nobody = ['ECONNREFUSED', 'EAFNOSUPPORT', 'EADDRNOTAVAIL', 'ENETUNREACH', 'EHOSTUNREACH'];
      done(nobody.includes(errorCode(err) ?? '') ? null : 'other');
    });
    req.end();
  });
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // It is there and belongs to somebody else.
    return errorCode(err) === 'EPERM';
  }
}

async function readNote(dataDir: string): Promise<LockNote | null> {
  const bytes = await readFileIfExists(join(dataDir, LOCK_FILE));
  if (!bytes) return null;
  try {
    const note = JSON.parse(bytes.toString('utf8')) as Partial<LockNote> | null;
    const { pid, port, host, url } = note ?? {};
    if (!Number.isSafeInteger(pid) || (pid as number) <= 0 || !Number.isSafeInteger(port)) return null;
    if (typeof host !== 'string' || typeof url !== 'string' || !/^http:\/\//.test(url)) return null;
    return { pid: pid as number, port: port as number, host, url };
  } catch {
    return null;
  }
}

/** Rejects when the server `note` names is on `dataDir`. */
async function assertGone(dataDir: string, note: LockNote | null): Promise<void> {
  if (!note || note.host !== hostname() || note.pid === process.pid || !isAlive(note.pid)) return;
  const answer = await whoAnswers(note.url);
  if (answer !== null && answer !== 'other') throw new DataDirInUseError(dataDir, note);
}

/**
 * `createTandemServer` with the data directory to itself. Rejects with a `DataDirInUseError` when
 * another server is on it. Closing the server takes the note away again.
 */
export async function startLocked(options: TandemServerOptions): Promise<TandemServer> {
  const dataDir = resolve(options.dataDir);
  const left = await readNote(dataDir);
  await assertGone(dataDir, left);
  const server = await createTandemServer(options);
  const note: LockNote = { pid: process.pid, port: server.port, host: hostname(), url: server.url };
  try {
    // Once more: of two that were started in the same moment neither saw the other's note above.
    // The note from before is judged already. By now it would be this server that answers for it.
    const since = await readNote(dataDir);
    if (JSON.stringify(since) !== JSON.stringify(left)) await assertGone(dataDir, since);
    await atomicWrite(join(dataDir, LOCK_FILE), JSON.stringify(note));
  } catch (err) {
    await server.close();
    throw err;
  }
  const close = async (): Promise<void> => {
    await server.close();
    const current = await readNote(dataDir);
    if (current?.pid === note.pid && current.host === note.host) {
      await rm(join(dataDir, LOCK_FILE), { force: true });
    }
  };
  let closing: Promise<void> | undefined;
  return { ...server, close: () => (closing ??= close()) };
}
