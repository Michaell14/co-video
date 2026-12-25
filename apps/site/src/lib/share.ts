/**
 * The one line that starts sharing from somebody's own computer. The editor shows the same one
 * (apps/editor/src/features/share/command.ts). The site is not built from the editor's packages, so
 * this is a copy, and test/share.test.ts holds it to the editor's.
 */

export type System = 'windows' | 'mac' | 'linux';

/** The systems there is a line for, in the order they are offered. */
export const SYSTEMS: readonly { value: System; label: string }[] = [
  { value: 'windows', label: 'Windows' },
  { value: 'mac', label: 'Mac' },
  { value: 'linux', label: 'Linux' },
];

/**
 * Whether this site has the scripts the line fetches, so that it works on any computer. Only a site
 * at an address of its own has them; in one served from a clone the command is part of the clone.
 */
export const worksAnywhere = (): boolean => !!import.meta.env.VITE_SHARE_SITE;

/** The line to paste. On Windows it is for PowerShell, on the others for whichever shell opens. */
export function shareCommand(system: System): string {
  const from = import.meta.env.VITE_SHARE_SITE;
  if (!from) return 'pnpm share';
  return system === 'windows' ? `irm ${from}share.ps1 | iex` : `curl -fsSL ${from}share.sh | sh`;
}

/** The system the visitor is on, as far as the browser says. What it does not name is most like Linux. */
export function systemHere(): System {
  const { userAgentData, platform, userAgent } = navigator as Navigator & {
    userAgentData?: { platform?: string };
  };
  const said = userAgentData?.platform || platform || userAgent;
  if (/\bwin/i.test(said)) return 'windows';
  return /mac|iphone|ipad/i.test(said) ? 'mac' : 'linux';
}
