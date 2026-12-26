/**
 * The website shows the line that starts sharing, and so does the editor. The site is not built
 * from the editor's packages, so its functions (src/lib/share.ts) are a copy, and nothing but this
 * keeps them the same: whoever reads one line on the website and another one in the Share dialog
 * trusts neither.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as editor from '../../editor/src/features/share/command';
import { GUIDE_URL } from '../src/lib/links';
import * as site from '../src/lib/share';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('leads to the same guide as the editor, which opens it where it says what can go wrong', () => {
  expect(editor.GUIDE_URL).toBe(`${GUIDE_URL}#when-something-goes-wrong`);
});

describe('the line that starts sharing', () => {
  it('is offered for the systems the editor offers it for', () => {
    expect(site.SYSTEMS).toEqual(editor.SYSTEMS);
  });

  it.each([
    ['of the free site', 'https://someone.github.io/co-video/'],
    ['of a site at a domain of its own', 'https://tandem.example/'],
    ['in a build from a clone', undefined],
  ])('is the one the editor shows, %s', (_, address) => {
    vi.stubEnv('VITE_SHARE_SITE', address);
    for (const { value } of site.SYSTEMS) {
      expect(site.shareCommand(value)).toBe(editor.shareCommand(value));
      if (address) expect(site.shareCommand(value)).toContain(`${address}share.`);
      else expect(site.shareCommand(value)).toBe('pnpm share');
    }
    expect(site.worksAnywhere()).toBe(address !== undefined);
    expect(site.worksAnywhere()).toBe(editor.worksAnywhere());
  });

  it.each([
    ['windows', { userAgentData: { platform: 'Windows' }, platform: 'Win32' }],
    ['windows', { platform: 'Win32' }],
    ['mac', { userAgentData: { platform: 'macOS' }, platform: 'MacIntel' }],
    ['mac', { platform: 'MacIntel' }],
    ['mac', { platform: '', userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' }],
    ['mac', { platform: 'iPhone' }],
    ['linux', { userAgentData: { platform: 'Linux' }, platform: 'Linux x86_64' }],
    ['linux', { platform: '', userAgent: 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0)' }],
  ])('is chosen for the same system: %s, from %o', (system, navigator) => {
    vi.stubGlobal('navigator', navigator);
    expect(site.systemHere()).toBe(system);
    expect(site.systemHere()).toBe(editor.systemHere());
  });
});
