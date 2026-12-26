/** Cloudflare's quick tunnels: a web address for this computer, without an account. */
import { stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PlainError } from './arguments';
import { WrongFileError, cloudflaredAsset, downloadCloudflared } from './download';
import type { Home } from './home';
import type { ShareLog } from './log';
import { findProgram, isProgram, runsHere } from './programs';
import * as texts from './texts';
import { startProgram } from './tunnel';
import type { Tunnel } from './tunnel';

/** cloudflared does not renew itself when we start it, so a copy of ours is renewed by us. */
const RENEW_AFTER_MS = 60 * 24 * 60 * 60 * 1000;

/**
 * The address in a line of cloudflared's output, or `null`. The API that hands the addresses out
 * is on the same domain, and its name is in the message when it cannot be reached.
 */
export function quickTunnelAddress(line: string): string | null {
  for (const [address] of line.matchAll(/https:\/\/[a-z0-9-]+\.trycloudflare\.com(?![\w-]|\.\w)/g)) {
    if (address !== 'https://api.trycloudflare.com') return address;
  }
  return null;
}

/**
 * cloudflared takes any of its options from variables that begin with `TUNNEL_`. One that was set
 * for another tunnel on this computer would turn ours into that one. Those that say how to get
 * through this network are kept.
 */
export function cloudflaredEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const kept = ['TUNNEL_TRANSPORT_PROTOCOL', 'TUNNEL_EDGE_IP_VERSION'];
  return Object.fromEntries(
    Object.entries(env).filter(([name]) => !name.toUpperCase().startsWith('TUNNEL_') || kept.includes(name)),
  );
}

export interface PrepareOptions {
  home: Home;
  log: ShareLog;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  arch: string;
  say(text: string): void;
  /** Whether the person agrees. `null` when there is nobody to ask. */
  agree(question: string): Promise<boolean | null>;
  /** How much of a download is there, from 0 to 1. */
  progress(share: number): void;
  again: texts.Again;
}

/**
 * The full path of a cloudflared to run: one that is installed, else our copy, else a new copy
 * once the person has agreed. Throws a `PlainError` when there is none in the end.
 */
export async function prepareCloudflared(options: PrepareOptions): Promise<string> {
  const { home, log, env, platform, arch, say, agree, progress, again } = options;
  const installed = findProgram('cloudflared', { env, platform });
  if (installed) return installed;

  const ours = join(home.bin, platform === 'win32' ? 'cloudflared.exe' : 'cloudflared');
  const asset = cloudflaredAsset(platform, arch);
  // Ours may have come along with the whole folder from another computer, of another kind.
  if (isProgram(ours) && (await runsHere(ours))) {
    const age = Date.now() - (await stat(ours)).mtimeMs;
    if (age > RENEW_AFTER_MS && asset) {
      say(texts.RENEWING);
      try {
        if (!(await downloadCloudflared(ours, asset, log, progress))) say(texts.UNCHECKED);
      } catch (err) {
        // The old one has worked until now, and the next start tries again.
        log.write('could not renew cloudflared:', err);
      }
    }
    return ours;
  }

  if (!asset) throw new PlainError(texts.noCloudflared(platform, arch, again));
  const agreed = await agree(texts.askForCloudflared(home.bin));
  if (agreed === null) throw new PlainError(texts.nobodyToAsk(again));
  if (!agreed) throw new PlainError(texts.otherWays(platform, again));
  say(texts.DOWNLOADING);
  try {
    if (!(await downloadCloudflared(ours, asset, log, progress))) say(texts.UNCHECKED);
  } catch (err) {
    log.write('could not download cloudflared:', err);
    throw new PlainError(
      err instanceof WrongFileError
        ? texts.WRONG_FILE
        : (texts.fileTrouble(err) ?? texts.noDownload(platform, again)),
    );
  }
  return ours;
}

/** The tunnel itself, to the server on `port`. */
export function cloudflareTunnel(
  file: string,
  { port, home, env, log }: { port: number; home: Home; env: NodeJS.ProcessEnv; log: ShareLog },
): Tunnel {
  return {
    restartable: true,
    // Its name is not everywhere in the moment it is said.
    settleMs: 2000,
    start(events) {
      let known = false;
      return startProgram({
        file,
        args: [
          'tunnel',
          '--no-autoupdate',
          // Without this it reads ~/.cloudflared/config.yml, and a quick tunnel does not work
          // beside what somebody has written there for another one.
          '--config',
          home.config,
          '--loglevel',
          'info',
          '--url',
          // By number: `localhost` may lead to another program at the same port of `::1`.
          `http://127.0.0.1:${port}`,
        ],
        env: cloudflaredEnvironment(env),
        log,
        onLine(line) {
          if (/x509: certificate has expired or is not yet valid/.test(line))
            events.blames(texts.WRONG_CLOCK);
          // Only the first, as it keeps that one for as long as it runs. Its later lines are about
          // requests, and what a visitor put into one must not become the address of this computer.
          const address = known ? null : quickTunnelAddress(line);
          if (!address) return;
          known = true;
          events.address(address);
        },
        onEnd: () => events.ended(),
      });
    },
  };
}

/** The configuration for our tunnels: an empty file. */
export const writeEmptyConfig = (home: Home): Promise<void> => writeFile(home.config, '', { mode: 0o600 });
