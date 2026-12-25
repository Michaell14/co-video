/**
 * Keeps two servers off one data directory.
 *
 * Each server holds the documents of its open projects in memory and writes them from there, so
 * two of them on one directory undo each other's work without noticing. `lock` in the directory
 * says who is on it. It is a note, not a lock of the system: a server that was killed leaves its
 * note behind, and that must never keep the next one from starting. So the note only counts when
 * the process it names is alive on this very computer and a Tandem answers where it says, or
 * somebody is there who takes the call and says nothing. That is what a server looks like whose
 * window was put to sleep with Ctrl+Z: it goes on writing once it is woken.
 */
import { randomBytes } from 'node:crypto';
import { rename, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { readServerHealth } from '@tandem/core';
import type { ServerHealth } from '@tandem/core';
import { createTandemServer } from './server';
import type { TandemServer, TandemServerOptions } from './server';
import { createWhole, errorCode, isNotFound, readFileIfExists } from './util';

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

/** What is found at an address: the health of a Tandem, or what there is instead. See `whoAnswers`. */
export type Answer = ServerHealth | 'other' | 'silent' | null;

/** Another server is on the data directory. */
export class DataDirInUseError extends Error {
  constructor(
    readonly dataDir: string,
    readonly holder: LockNote,
    /** What it answered: its health, or nothing in time. */
    readonly answer: ServerHealth | 'silent',
  ) {
    super(
      `another Tandem server (process ${holder.pid}, port ${holder.port}) is running on ${dataDir}` +
        `${answer === 'silent' ? ' and does not answer' : ''}; ` +
        'stop that one first, or give this one a directory of its own',
    );
    this.name = 'DataDirInUseError';
  }
}

/**
 * What answers at `url`: the health of a Tandem server, `'other'` for a program that is something
 * else, `'silent'` for one that listens and does not answer in time, `null` when nobody is there.
 */
export function whoAnswers(url: string, timeoutMs = ANSWER_MS): Promise<Answer> {
  return new Promise((done) => {
    const req = request(`${url}/api/health`, { agent: false }, (res) => {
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
    const deadline = setTimeout(() => {
      done('silent');
      req.destroy();
    }, timeoutMs);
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

/** A note as it lies in the directory: its text, and what it says if it is one. */
interface FoundNote {
  text: string;
  note: LockNote | null;
}

async function readNote(path: string): Promise<FoundNote | null> {
  const text = (await readFileIfExists(path))?.toString('utf8');
  if (text === undefined) return null;
  let note: LockNote | null = null;
  try {
    const { pid, port, host, url } = (JSON.parse(text) ?? {}) as Partial<LockNote>;
    if (
      Number.isSafeInteger(pid) &&
      (pid as number) > 0 &&
      Number.isSafeInteger(port) &&
      typeof host === 'string' &&
      typeof url === 'string' &&
      /^http:\/\//.test(url)
    ) {
      note = { pid: pid as number, port: port as number, host, url };
    }
  } catch {
    // Not one of ours, or half of one.
  }
  return { text, note };
}

/** Rejects when the server that `found` names is on `dataDir`. */
async function assertGone(dataDir: string, found: FoundNote | null): Promise<void> {
  const note = found?.note;
  if (!note || note.host !== hostname() || note.pid === process.pid || !isAlive(note.pid)) return;
  const answer = await whoAnswers(note.url);
  if (answer !== null && answer !== 'other') throw new DataDirInUseError(dataDir, note, answer);
}

/** Rejects with a `DataDirInUseError` when a server is on `dataDir`. Changes nothing there. */
export async function assertDataDirFree(dataDir: string): Promise<void> {
  await assertGone(dataDir, await readNote(join(dataDir, LOCK_FILE)));
}

/**
 * Put our note into the directory. `left` is the one from before, which is judged already: by now
 * it would be our own server that answers for it.
 *
 * Of two servers that were started in the same moment neither saw the other's note at the start.
 * So a note is only ever put where there is none, which one of the two is the first to do, and an
 * old one is moved aside before it is thrown away: it may have been replaced while it was judged.
 */
async function leaveNote(dataDir: string, note: LockNote, left: FoundNote | null): Promise<void> {
  const path = join(dataDir, LOCK_FILE);
  while (!(await createWhole(path, JSON.stringify(note)))) {
    const found = await readNote(path);
    if (found?.text !== left?.text) await assertGone(dataDir, found);
    const aside = `${path}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      await rename(path, aside);
    } catch (err) {
      if (isNotFound(err)) continue;
      throw err;
    }
    const taken = await readNote(aside);
    if (taken && taken.text !== found?.text) await createWhole(path, taken.text);
    await rm(aside, { force: true });
  }
}

/**
 * `createTandemServer` with the data directory to itself. Rejects with a `DataDirInUseError` when
 * another server is on it. Closing the server takes the note away again.
 */
export async function startLocked(options: TandemServerOptions): Promise<TandemServer> {
  const dataDir = resolve(options.dataDir);
  const path = join(dataDir, LOCK_FILE);
  const left = await readNote(path);
  await assertGone(dataDir, left);
  const server = await createTandemServer(options);
  const note: LockNote = { pid: process.pid, port: server.port, host: hostname(), url: server.url };
  try {
    await leaveNote(dataDir, note, left);
  } catch (err) {
    await server.close();
    throw err;
  }
  const close = async (): Promise<void> => {
    await server.close();
    const current = (await readNote(path))?.note;
    if (current?.pid === note.pid && current.host === note.host) await rm(path, { force: true });
  };
  let closing: Promise<void> | undefined;
  return { ...server, close: () => (closing ??= close()) };
}
