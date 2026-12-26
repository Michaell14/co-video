/** The folder the share command keeps its things in: `~/.tandem`, or `TANDEM_HOME`. */
import { randomBytes } from 'node:crypto';
import { chmod, mkdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { isCreateKey } from '@tandem/core';
import { loadOrCreatePrivateFile } from '../auth';
import { atomicWrite, errorCode, readFileIfExists } from '../util';
import { PlainError } from './arguments';

export interface Home {
  dir: string;
  /** Programs we downloaded: cloudflared, and nothing we did not ask about first. */
  bin: string;
  log: string;
  /** Configuration for cloudflared with nothing in it: see cloudflared.ts. */
  config: string;
}

/** Where that folder is. Nothing is made yet: see `openHome`. */
export function homeOf(env: NodeJS.ProcessEnv): Home {
  const dir = resolve(env.TANDEM_HOME?.trim() || join(homedir(), '.tandem'));
  return {
    dir,
    bin: join(dir, 'bin'),
    log: join(dir, 'tunnel.log'),
    config: join(dir, 'cloudflared.yml'),
  };
}

/** Make a folder that only its owner may look into, unless it is there. */
async function makeFolder(path: string): Promise<void> {
  const make = (dir: string, recursive: boolean) => mkdir(dir, { recursive, mode: 0o700 });
  try {
    await make(path, true);
  } catch (err) {
    if (errorCode(err) !== 'ENOENT') throw err;
    // Node looks at a disk that is only for reading, and says that the folder is not there. By
    // itself the first one that is missing brings the reason of the system.
    let missing = path;
    while (dirname(missing) !== missing && !(await stat(dirname(missing)).catch(() => null))) {
      missing = dirname(missing);
    }
    await make(missing, false).catch((reason: unknown) => {
      if (errorCode(reason) !== 'EEXIST') throw reason;
    });
    await make(path, true);
  }
}

/**
 * Make the folder, unless it is there. Projects, keys and logs of one person are in it, so nobody
 * else on this computer has business there.
 */
export async function openHome(env: NodeJS.ProcessEnv): Promise<Home> {
  const home = homeOf(env);
  await makeFolder(home.dir);
  // `~/.tandem` is ours, whoever made it. A folder that somebody named and that was there before may
  // hold more than ours, and others may work in it: its rights are the person's own choice. What must
  // stay secret in there is closed to others file by file.
  if (!env.TANDEM_HOME?.trim()) await chmod(home.dir, 0o700).catch(() => undefined);
  return home;
}

const newCreateKey = (): Buffer => Buffer.from(randomBytes(32).toString('base64url'), 'utf8');

/**
 * The create key of the server on `dataDir`, made on the first start and kept beside the secret
 * its links are signed with. `renew` makes another one, so that connect links from before end.
 */
export async function loadCreateKey(dataDir: string, renew: boolean): Promise<string> {
  // With `--data` it may be where others on this computer can look in. Closed to them when it is
  // made here; the rights of a folder that is there already are the person's own choice.
  await makeFolder(dataDir);
  const path = join(dataDir, 'create-key');
  if (renew) await atomicWrite(path, newCreateKey(), 0o600);
  const key = (await loadOrCreatePrivateFile(path, newCreateKey)).toString('utf8').trim();
  if (!isCreateKey(key)) {
    throw new PlainError(`The file ${path} does not hold a key. Start with --new-key to make another one.`);
  }
  return key;
}

/**
 * The public address each server here had last, by server id. A clone and the one line from the
 * website are two servers on one computer, and the links of one say nothing about the other's.
 */
export async function swapLastAddress(home: Home, serverId: string, address: string): Promise<string | null> {
  const path = join(home.dir, 'address');
  const all: Record<string, unknown> = {};
  try {
    Object.assign(all, JSON.parse((await readFileIfExists(path))?.toString('utf8') ?? '{}'));
  } catch {
    // Not one of ours, or half of one. It only serves to say that an address has changed.
  }
  const last = all[serverId];
  if (last !== address) {
    await atomicWrite(path, `${JSON.stringify({ ...all, [serverId]: address }, null, 2)}\n`, 0o600);
  }
  return typeof last === 'string' ? last : null;
}
