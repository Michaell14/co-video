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
 *
 * Two things look like a server that is gone and are not one. A server that is ending has closed
 * its port and is still writing its documents: it says so in its note, and is waited for. And a
 * computer can have another name than it had when the note was written, as laptops take one from
 * the network they join: what answers here at the port of the note then has to sign for the
 * identity in this directory.
 */
import { randomBytes } from 'node:crypto';
import { open, rename, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { readServerHealth } from '@tandem/core';
import type { ServerHealth } from '@tandem/core';
import { localAddress } from './http';
import { serverIdIn } from './identity';
import { createTandemServer } from './server';
import type { TandemServer, TandemServerOptions } from './server';
import { leadsTo } from './share/reach';
import { atomicWrite, createWhole, delay, errorCode, isNotFound, readFileIfExists } from './util';

const LOCK_FILE = 'lock';
/** Long enough for a server that is busy, short enough to wait for at a start. */
const ANSWER_MS = 2000;
const MAX_HEALTH_BYTES = 64 * 1024;
/** How long a note that says its server is ending is waited for. While it is ending it says so again and again. */
const ENDING_MS = 30_000;
const LOOK_AGAIN_MS = 100;

export interface LockNote {
  pid: number;
  port: number;
  /** The name of the computer. A process id means nothing on another one, or in another container. */
  host: string;
  /** Where the server answers on that computer, as it need not listen on loopback. */
  url: string;
  /** When the server began to end (ms since the epoch). Until the note is gone it is still writing. */
  ending?: number;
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
    const { pid, port, host, url, ending } = (JSON.parse(text) ?? {}) as Partial<LockNote>;
    if (
      Number.isSafeInteger(pid) &&
      (pid as number) > 0 &&
      Number.isSafeInteger(port) &&
      typeof host === 'string' &&
      typeof url === 'string' &&
      /^http:\/\//.test(url)
    ) {
      note = { pid: pid as number, port: port as number, host, url };
      if (typeof ending === 'number') note.ending = ending;
    }
  } catch {
    // Not one of ours, or half of one.
  }
  return { text, note };
}

/** Whether a note says of its server that it is just ending. One that was killed while it did says so for good. */
const isEnding = ({ ending }: LockNote): boolean =>
  ending !== undefined && Math.abs(Date.now() - ending) < ENDING_MS;

/**
 * What answers for a note that was written under another name than this computer has now. Only the
 * server this directory belongs to counts: its process number means nothing here, and any Tandem
 * may be at that port.
 */
async function answerUnderOtherName(dataDir: string, note: LockNote): Promise<Answer> {
  const address = localAddress(note.port);
  const answer = await whoAnswers(address);
  // One that was put to sleep cannot sign. That a process with its number is there as well, and holds
  // that port, is no accident.
  if (answer === 'silent') return isAlive(note.pid) ? answer : null;
  if (answer === null || answer === 'other') return null;
  const id = await serverIdIn(dataDir);
  return id !== null && (await leadsTo(address, id)) ? answer : null;
}

/**
 * Rejects when the server that `found` names is on `dataDir`. `ownPort` is where we listen, if we
 * do already: what answers there is this server and no other.
 */
async function assertGone(dataDir: string, found: FoundNote | null, ownPort?: number): Promise<void> {
  const path = join(dataDir, LOCK_FILE);
  while (found?.note) {
    const { note, text } = found;
    const here = note.host === hostname();
    if (note.port === ownPort || (here && (note.pid === process.pid || !isAlive(note.pid)))) return;
    // Whatever the name in it: the number of its process may say nothing here, and a server that is
    // ending has no port any more at which it could sign.
    if (isEnding(note)) {
      await delay(LOOK_AGAIN_MS);
      found = await readNote(path);
      continue;
    }
    const answer = here ? await whoAnswers(note.url) : await answerUnderOtherName(dataDir, note);
    if (answer !== null && answer !== 'other') throw new DataDirInUseError(dataDir, note, answer);
    // Nobody is there, which counts when the note still says what it did before the question: its
    // server may have closed its port in between, and be ending.
    const now = await readNote(path);
    if (now?.text === text) return;
    found = now;
  }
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
    if (found?.text !== left?.text) await assertGone(dataDir, found, note.port);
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
  const isOurs = async (): Promise<boolean> => {
    const current = (await readNote(path))?.note;
    return current?.pid === note.pid && current.host === note.host;
  };
  const close = async (): Promise<void> => {
    // Before the port closes: from then on a start would take the directory for free. Where this
    // cannot be written, the server ends all the same.
    const sayEnding = async (): Promise<void> => {
      if (!(await isOurs())) return;
      const text = JSON.stringify({ ...note, ending: Date.now() });
      try {
        await atomicWrite(path, text);
      } catch {
        // A full disk has no room for another file, and the note has all the room it needs: it only
        // ever gets longer, and stays far within what a disk hands out at once.
        const file = await open(path, 'r+');
        await file.write(text, 0).finally(() => file.close());
      }
    };
    let said = sayEnding().catch(() => undefined);
    await said;
    // Many large projects on a slow disk take longer than a note is believed.
    const again = setInterval(() => {
      said = said.then(sayEnding).catch(() => undefined);
    }, ENDING_MS / 3);
    try {
      await server.close();
    } finally {
      clearInterval(again);
      await said;
    }
    if (await isOurs()) await rm(path, { force: true });
  };
  let closing: Promise<void> | undefined;
  return { ...server, close: () => (closing ??= close()) };
}
