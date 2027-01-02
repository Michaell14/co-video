/** What a project's server is called, and that no sentence about somebody's computer calls it a server. */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NO_ROOM_ON_DISK } from '@tandem/core';
import type { Whereabouts } from '../src/session/place';
import { standInPage } from './strangers';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function load(hosted: boolean) {
  vi.resetModules();
  standInPage('https://editor.example/app/', hosted);
  const [names, api, deletion, saving] = await Promise.all([
    import('../src/session/serverName'),
    import('../src/session/api'),
    import('../src/features/home/deletion'),
    import('../src/session/saving'),
  ]);
  return { ...names, ...api, ...deletion, ...saving };
}

const at = (whose: Whereabouts['whose'], by: string | null = null): Whereabouts => ({
  whose,
  by,
  host: 'quiet-lake.example',
});

describe('what a server is called', () => {
  it('is a computer for whoever shares by the command, and a server where the editor has one', async () => {
    const { nameServer, atStart } = await load(true);
    expect(nameServer(at('mine')).full).toBe('your computer');
    expect(nameServer(at('theirs', 'Mia')).full).toBe('Mia’s computer');
    expect(nameServer(at('theirs')).full).toBe('the host’s computer');
    // A project that is not shared would go to the person's own.
    expect(nameServer(null).full).toBe('your computer');
    expect(nameServer(null).none).toBe(true);
    expect(atStart('the host’s computer')).toBe('The host’s computer');
    const home = { full: 'the collaboration server', short: 'the server' };
    expect(nameServer(at('home', 'Mia'))).toEqual(home);
    expect((await load(false)).nameServer(null)).toEqual(home);
  });

  it('is not brought up about files while a project is on this device only', async () => {
    const hosted = await load(true);
    expect(hosted.placesOfFiles(hosted.nameServer(null))).toBe('this device');
    expect(hosted.placesOfFiles(hosted.nameServer(at('mine')))).toBe('this device or your computer');
    const home = await load(false);
    expect(home.placesOfFiles(home.nameServer(null))).toBe('this device or the server');
  });

  it('stands in every sentence about it', async () => {
    const all = await load(true);
    const { ApiError, nameServer } = all;
    for (const [name, where] of [
      ['Mia’s computer', at('theirs', 'Mia')],
      ['your computer', at('mine')],
      ['the host’s computer', at('theirs')],
    ] as const) {
      const server = nameServer(where);
      const said = [
        all.cannotReach(server),
        all.whyFailed(new TypeError('Failed to fetch'), server, 'x'),
        ...[429, 502].map((status) => all.whyFailed(new ApiError('no', status, false), server, 'x')),
        ...[403, 404, 410, 429, 500].map((status) =>
          all.whyNotDeleted(new ApiError('no', status, true), server),
        ),
        all.whyNotDeleted(new TypeError('Failed to fetch'), server),
        all.whyNotDeleted(new DOMException('late', 'TimeoutError'), server),
        ...(['project', 'review'] as const).flatMap((kind) => [
          all.turnedAwayNotice(kind, null, server),
          all.turnedAwayNotice(kind, 'the disk is full', server),
          all.tooLargeNotice(kind, server),
        ]),
      ];
      for (const sentence of said) {
        expect(sentence.toLowerCase()).toContain(name.toLowerCase());
        expect(sentence).not.toMatch(/server|failed to fetch/i);
      }
    }
  });

  it('passes on what a server says itself, and never what a browser says of silence', async () => {
    const { ApiError, nameServer, whyFailed } = await load(false);
    const home = nameServer(null);
    expect(whyFailed(new ApiError('The disk is tired', 500, true), home, 'x')).toBe('The disk is tired.');
    expect(whyFailed(new ApiError('version not found', 404, true), home, 'x')).toBe('Version not found.');
    // An answer without words has a number, which nobody is told.
    expect(whyFailed(new ApiError('…', 502, false), home, 'x')).toBe(
      'The server could not do this just now. Try again in a moment.',
    );
    expect(whyFailed(new ApiError('too many requests, slow down', 429, true), home, 'x')).toBe(
      'The server has too much to do at once. Wait a minute, then try again.',
    );
    // Of a full disk it is said whose it is.
    const full = new ApiError(NO_ROOM_ON_DISK, 507, true);
    expect(whyFailed(full, home, 'x')).toBe('There is no room left on the server.');
    expect(whyFailed(full, nameServer({ whose: 'theirs', by: 'Jon', host: null }), 'x')).toBe(
      'There is no room left on Jon’s computer.',
    );
    for (const silence of [new TypeError('Failed to fetch'), new DOMException('late', 'TimeoutError')])
      expect(whyFailed(silence, home, 'x')).toBe('The collaboration server cannot be reached right now.');
    expect(whyFailed('what', home, 'Could not save version')).toBe('Could not save version');
  });
});

describe('the words "collaboration server"', () => {
  const src = fileURLToPath(new URL('../src', import.meta.url));
  /** Sentences that only an editor with a server of its own can show. */
  const ALLOWED: Record<string, number> = {
    'session/serverName.ts': 1,
    'features/home/Home.tsx': 2,
    'features/share/ShareDialog.tsx': 2,
  };

  it('stand in no sentence that a project on somebody’s computer could show', () => {
    const found: Record<string, number> = {};
    for (const file of readdirSync(src, { recursive: true, encoding: 'utf8' })) {
      if (!/\.tsx?$/.test(file)) continue;
      // Comments may call it what they like.
      const code = readFileSync(join(src, file), 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
      const said = code.match(/collaboration\s+server/gi)?.length;
      if (said) found[relative(src, join(src, file)).replaceAll('\\', '/')] = said;
    }
    expect(found).toEqual(ALLOWED);
  });
});
