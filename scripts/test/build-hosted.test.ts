/**
 * What `pnpm build:hosted` puts into its folder and what it refuses to do. How the result behaves
 * in a browser is in e2e/hosted.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { SHARE_END } from '../../apps/server/build.mjs';

const ROOT = resolve(import.meta.dirname, '../..');
const work = mkdtempSync(join(tmpdir(), 'tandem-build-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const run = (...args: string[]) =>
  spawnSync(process.execPath, [join(ROOT, 'scripts/build-hosted.mjs'), ...args], {
    cwd: work,
    encoding: 'utf8',
    // What a developer has set for a dev server is not for a public site.
    env: { ...process.env, VITE_EDITOR_URL: 'http://localhost:9173/' },
  });

const files = (dir: string): string[] =>
  (readdirSync(dir, { recursive: true }) as string[]).filter((name) => statSync(join(dir, name)).isFile());

describe.each([
  ['https://someone.github.io/some-project/', '/some-project/'],
  ['https://edit.example', '/'],
])('a build for %s', (url, base) => {
  const out = join(work, base === '/' ? 'root' : 'path');
  const site = `${new URL(url).origin}${base}`;
  const read = (name: string): string => readFileSync(join(out, name), 'utf8');

  it('has the website, the editor below it, the scripts and the program', () => {
    // The two dashes are what `pnpm build:hosted -- --url …` hands on.
    const result = run(...(base === '/' ? ['--'] : []), '--url', url, '--out', out);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(existsSync(`${out}.new`)).toBe(false);
    expect(readdirSync(out).sort()).toEqual(
      [
        '.nojekyll',
        '404.html',
        'THIRD_PARTY_NOTICES.txt',
        'app',
        'assets',
        'index.html',
        'og.jpg',
        'share.THIRD_PARTY_NOTICES.txt',
        'share.mjs',
        'share.ps1',
        'share.sh',
      ].sort(),
    );
    expect(files(join(out, 'app'))).toEqual(
      expect.arrayContaining(['index.html', 'sw.js', 'manifest.webmanifest', 'THIRD_PARTY_NOTICES.txt']),
    );
  });

  it('names its files and its pictures by addresses that are right there', () => {
    for (const [page, folder] of [
      ['index.html', base],
      ['404.html', base],
      ['app/index.html', `${base}app/`],
    ] as const) {
      const html = read(page);
      const local = [...html.matchAll(/ (?:src|href)="(\/[^"]*)"/g)].map((m) => m[1]!);
      expect(local.length, page).toBeGreaterThan(0);
      for (const path of local) {
        expect(path.startsWith(folder), `${page}: ${path}`).toBe(true);
        const file = path.slice(base.length);
        expect(existsSync(join(out, file, file.endsWith('/') || !file ? 'index.html' : '')), path).toBe(true);
      }
      // In the first thousand bytes, or a browser does not look for it there.
      expect(html.slice(0, 1000), page).toContain('<meta charset="UTF-8"');
      expect(html.indexOf('Content-Security-Policy'), page).toBeLessThan(html.indexOf('<meta charset'));
      expect(html, page).not.toContain('%BASE_URL%');
    }
    for (const page of ['index.html', 'app/index.html']) {
      expect(read(page)).toContain(`property="og:image" content="${site}og.jpg"`);
    }
  });

  it('has nothing in it of what is set for a dev server', () => {
    for (const name of files(out).filter((file) => /\.(js|mjs|html)$/.test(file))) {
      expect(read(name).includes('localhost:9173'), name).toBe(false);
    }
  });

  it('has the program whole, with its notices in front and the address of this editor in it', () => {
    const program = read('share.mjs');
    expect(program).toContain(JSON.stringify(`${site}app/`));
    expect(program.trimEnd().split('\n').at(-1)).toBe(SHARE_END);
    const notices = readFileSync(join(ROOT, 'apps/server/THIRD_PARTY_NOTICES.txt'), 'utf8');
    expect(program.startsWith(`/*!\n${notices.trim()}\n*/`)).toBe(true);
    expect(read('share.THIRD_PARTY_NOTICES.txt')).toBe(notices);
    // It runs from anywhere, with nothing beside it.
    execFileSync(process.execPath, [join(out, 'share.mjs'), '--version'], { cwd: tmpdir() });
  });

  it('has the scripts for this site, in letters every shell reads the same way', () => {
    for (const name of ['share.sh', 'share.ps1']) {
      const script = read(name);
      expect(script, name).toContain(site.replace(/\/$/, ''));
      expect(script, name).not.toMatch(/@TANDEM_\w+@/);
      expect(script, name).toMatch(/^[\n\t\x20-\x7e]*$/);
    }
    if (process.platform !== 'win32') execFileSync('sh', ['-n', join(out, 'share.sh')]);
  });
});

describe('a build that cannot be made', () => {
  it.each([
    [[], /Say where the site will be reached/],
    [['--url', 'someone.github.io/x'], /not a web address/],
    [['--url', 'http://someone.github.io/x/'], /has to begin with https/],
    [['--url', 'https://someone.github.io/x/?a=1'], /more in it than a host and a plain path/],
    [['--url', "https://someone.github.io/$(id)'/"], /more in it than a host and a plain path/],
    [['--url', 'https://someone.github.io/x/', '--what'], /--what/],
  ])('says why and leaves nothing: %j', (args, reason) => {
    const out = join(work, 'refused');
    const result = run(...args, '--out', out);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(reason);
    // A sentence for a person, not a stack trace.
    expect(result.stderr).not.toContain('    at ');
    expect(existsSync(out)).toBe(false);
  });

  it('does not take the place of a folder with something else in it', () => {
    const out = join(work, 'holiday');
    mkdirSync(out);
    writeFileSync(join(out, 'photo.txt'), 'the only copy');
    const result = run('--url', 'https://someone.github.io/x/', '--out', out);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('has other files in it');
    expect(readFileSync(join(out, 'photo.txt'), 'utf8')).toBe('the only copy');
  });
});
