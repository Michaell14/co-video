/**
 * The one line that starts sharing from somebody's own computer, and the systems it is written for.
 */

export type System = 'windows' | 'mac' | 'linux';

/** The systems the line exists for, in the order they are offered. */
export const SYSTEMS: { value: System; label: string }[] = [
  { value: 'windows', label: 'Windows' },
  { value: 'mac', label: 'Mac' },
  { value: 'linux', label: 'Linux' },
];

/**
 * The website that has the scripts, with a slash at the end. A build of somebody's own copy has none:
 * there the command is part of the copy.
 */
const site = (): string | undefined => import.meta.env.VITE_SHARE_SITE as string | undefined;

/** Whether the line fetches what it runs, so that it can be pasted anywhere on any computer. */
export const worksAnywhere = (): boolean => !!site();

/**
 * What can go wrong on the way, by the words that stand in the window then. It is a page of the
 * repository and no part of the editor: most of it is about the systems the line is pasted on. The
 * website has the same address in `lib/links.ts`.
 */
export const GUIDE_URL =
  'https://github.com/michaell14/co-video/blob/HEAD/docs/GUIDE.md#when-something-goes-wrong';

/** The line to paste. On Windows it is for PowerShell, on the others for whichever shell opens. */
export function shareCommand(system: System): string {
  const from = site();
  if (!from) return 'pnpm share';
  return system === 'windows' ? `irm ${from}share.ps1 | iex` : `curl -fsSL ${from}share.sh | sh`;
}

/** The system this browser runs on, as far as it says. What it does not name is most like Linux. */
export function systemHere(): System {
  const { userAgentData, platform, userAgent } = navigator as Navigator & {
    userAgentData?: { platform?: string };
  };
  const said = userAgentData?.platform || platform || userAgent;
  if (/\bwin/i.test(said)) return 'windows';
  return /mac|iphone|ipad/i.test(said) ? 'mac' : 'linux';
}
