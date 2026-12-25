/** Tailscale Funnel: an address that stays the same, for a person with a (free) account there. */
import { PlainError } from './arguments';
import type { ShareLog } from './log';
import { findProgram } from './programs';
import * as texts from './texts';
import { startProgram } from './tunnel';
import type { Tunnel } from './tunnel';

/** Where the installers put it without telling `PATH`. */
const USUAL_PLACES: Partial<Record<NodeJS.Platform, readonly string[]>> = {
  darwin: ['/Applications/Tailscale.app/Contents/MacOS/Tailscale'],
  win32: ['C:\\Program Files\\Tailscale\\tailscale.exe'],
};

export function findTailscale(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
  const file = findProgram('tailscale', { env, platform, others: USUAL_PLACES[platform] });
  if (!file) throw new PlainError(texts.NO_TAILSCALE);
  return file;
}

/** The address in a line of its output: `https://<device>.<tailnet>.ts.net/`, or `null`. */
export const funnelAddress = (line: string): string | null =>
  /https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.ts\.net(?::\d+)?(?![\w:-]|\.\w)/.exec(line)?.[0] ?? null;

/** A page the person has to open before it goes on: to sign in, or to allow Funnel. */
export const tailscalePage = (line: string): string | null =>
  /https:\/\/login\.tailscale\.com\/\S+/.exec(line)?.[0] ?? null;

export function tailscaleFunnel(
  file: string,
  { port, env, log }: { port: number; env: NodeJS.ProcessEnv; log: ShareLog },
): Tunnel {
  return {
    restartable: true,
    settleMs: 0,
    start: (events) =>
      startProgram({
        file,
        // In the foreground, so that it is over when the program is.
        args: ['funnel', String(port)],
        env,
        log,
        onLine(line) {
          const address = funnelAddress(line);
          if (address) events.address(address);
          const page = tailscalePage(line);
          if (page) events.asks(texts.tailscaleAsks(page));
        },
        onEnd: () => events.ended(),
      }),
  };
}
