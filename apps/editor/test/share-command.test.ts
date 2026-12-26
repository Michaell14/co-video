/** The one line somebody pastes to share from their own computer. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { shareCommand, systemHere, worksAnywhere } from '../src/features/share/command';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('the line to paste', () => {
  it('fetches the script of the website it was built for, one for each kind of system', () => {
    vi.stubEnv('VITE_SHARE_SITE', 'https://someone.github.io/co-video/');
    expect(shareCommand('windows')).toBe('irm https://someone.github.io/co-video/share.ps1 | iex');
    expect(shareCommand('mac')).toBe('curl -fsSL https://someone.github.io/co-video/share.sh | sh');
    expect(shareCommand('linux')).toBe(shareCommand('mac'));
    expect(worksAnywhere()).toBe(true);
  });

  it('is the command of the copy itself in a build without a website', () => {
    vi.stubEnv('VITE_SHARE_SITE', undefined);
    for (const system of ['windows', 'mac', 'linux'] as const)
      expect(shareCommand(system)).toBe('pnpm share');
    expect(worksAnywhere()).toBe(false);
  });
});

describe('the system chosen by itself', () => {
  const on = (navigator: object) => {
    vi.stubGlobal('navigator', navigator);
    return systemHere();
  };

  it('is the one the browser names', () => {
    expect(on({ userAgentData: { platform: 'Windows' }, platform: 'Win32' })).toBe('windows');
    expect(on({ userAgentData: { platform: 'macOS' }, platform: 'MacIntel' })).toBe('mac');
    expect(on({ userAgentData: { platform: 'Linux' }, platform: 'Linux x86_64' })).toBe('linux');
  });

  it('is read from the older fields where there is nothing newer', () => {
    expect(on({ platform: 'Win32' })).toBe('windows');
    expect(on({ platform: 'MacIntel' })).toBe('mac');
    expect(on({ platform: 'Linux x86_64' })).toBe('linux');
    expect(on({ platform: '', userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' })).toBe('mac');
    expect(on({ platform: '', userAgent: 'Mozilla/5.0 (X11; CrOS x86_64)' })).toBe('linux');
  });
});
