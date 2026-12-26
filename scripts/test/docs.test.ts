/**
 * The texts people read before they have anything running: the README, the guide and what these link
 * to. People arrive in the guide from the editor and from the website, and then look for the words on
 * their screen, so that these have to be the ones the programs say.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as editor from '../../apps/editor/src/features/share/command';
import * as site from '../../apps/site/src/lib/links';

const ROOT = resolve(import.meta.dirname, '../..');
const SITE = 'https://michaell14.github.io/co-video/';
const IN_REPOSITORY = `${site.GITHUB_URL}/blob/HEAD/`;
/** What `scripts/build-hosted.mjs` makes and people are sent to. */
const ON_SITE = ['', 'app/', 'share.sh', 'share.ps1', 'share.mjs'];

const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8');
const folders = (path: string): string[] => readdirSync(join(ROOT, path)).map((name) => join(path, name));
const DOCUMENTS = ['.', 'docs', ...folders('apps'), ...folders('packages')]
  .filter((folder) => statSync(join(ROOT, folder)).isDirectory())
  .flatMap(folders)
  .filter((path) => path.endsWith('.md'));

const withoutCode = (text: string): string => text.replace(/^( *)```.*?^\1```/gms, '');

/** The names GitHub gives the headings of a document, which links lead to. */
function anchors(path: string): string[] {
  const seen = new Map<string, number>();
  return [...withoutCode(read(path)).matchAll(/^#{1,6} +(.+?) *$/gm)].map(([, heading]) => {
    const name = heading!
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\p{M} _-]/gu, '')
      .replaceAll(' ', '-');
    const before = seen.get(name) ?? 0;
    seen.set(name, before + 1);
    return before ? `${name}-${before}` : name;
  });
}

/** Everything a document links to or shows. */
const links = (path: string): string[] =>
  [...withoutCode(read(path)).matchAll(/\]\(([^)\s]+)\)|<(https?:[^>\s]+)>|\b(?:href|src)="([^"]+)"/g)].map(
    ([, inline, bare, html]) => (inline ?? bare ?? html)!,
  );

/** What is wrong with a link, or nothing. Links to other people's sites are not followed. */
function trouble(from: string, link: string): string | null {
  if (link.startsWith(SITE)) return ON_SITE.includes(link.slice(SITE.length)) ? null : 'not on the site';
  const inside = link.startsWith(IN_REPOSITORY);
  if (!inside && /^[a-z]+:/i.test(link)) return null;
  const [path, anchor] = (inside ? link.slice(IN_REPOSITORY.length) : link).split('#') as [string, string?];
  const target = path ? join(inside ? '.' : dirname(from), path) : from;
  if (relative(ROOT, join(ROOT, target)).startsWith('..') || !existsSync(join(ROOT, target)))
    return 'no file';
  return anchor === undefined || anchors(target).includes(anchor) ? null : 'no such heading';
}

const broken = (from: string, all: string[]): string[] =>
  all.flatMap((link) => {
    const why = trouble(from, link);
    return why ? [`${link}: ${why}`] : [];
  });

describe('links', () => {
  it.each(DOCUMENTS)('of %s lead to files and headings that are there', (path) => {
    expect(links(path).length).toBeGreaterThan(0);
    expect(broken(path, links(path))).toEqual([]);
  });

  it('of the editor and the website lead to them as well', () => {
    expect(site.GUIDE_URL).toBe(`${IN_REPOSITORY}docs/GUIDE.md`);
    expect(broken('.', [editor.GUIDE_URL, site.GUIDE_URL, site.SHARE_GUIDE_URL, site.LICENSE_URL])).toEqual(
      [],
    );
  });

  it('would be missed', () => {
    const wrong = [
      'docs/NO.md',
      '#no-heading',
      'docs/GUIDE.md#no',
      `${SITE}no`,
      `${IN_REPOSITORY}NO`,
      '../x',
    ];
    expect(broken('README.md', wrong)).toHaveLength(wrong.length);
  });
});

describe('the guide', () => {
  const guide = read('docs/GUIDE.md');
  afterEach(() => vi.unstubAllEnvs());

  it.each(['README.md', 'docs/GUIDE.md'])('shows the lines the editor shows, in %s', (path) => {
    vi.stubEnv('VITE_SHARE_SITE', SITE);
    // Whole lines: somebody copies what stands there.
    const lines = read(path)
      .split('\n')
      .map((line) => line.trim());
    for (const { value } of editor.SYSTEMS) expect(lines).toContain(editor.shareCommand(value));
  });

  it('shows every picture that was made for it', () => {
    const made = readdirSync(join(ROOT, 'docs/images')).filter((name) => name.startsWith('guide-'));
    const shown = links('docs/GUIDE.md').filter((link) => link.startsWith('images/'));
    expect(shown.sort()).toEqual(made.map((name) => `images/${name}`).sort());
  });

  it('quotes what the programs say where something goes wrong', () => {
    /** Said by the system and not by us, or by nobody. */
    const others =
      /'irm' is not|^command not found|^running scripts|^No page opened|^The page does not open|^Something else/;
    const said = [
      'scripts/share.sh',
      'scripts/share.ps1',
      ...folders('apps/server/src/share'),
      ...folders('apps/editor/src/features/share'),
      ...folders('apps/editor/src/features/library'),
      ...folders('apps/editor/src/session'),
      'apps/editor/src/features/editor/TopBar.tsx',
      'apps/editor/src/features/editor/connection.ts',
    ]
      .map(read)
      .join('\n')
      // The programs break their lines for a narrow window, and the guide breaks its own elsewhere.
      .replace(/(['"`]),?(?: ?\\?\n *| )\1/g, ' ');
    const part = guide.slice(
      guide.indexOf('## When something goes wrong'),
      guide.indexOf('## What the line does'),
    );
    const titles = [...part.matchAll(/(?<=\n\n)\*\*.*?<br \/>/gs)].map(([title]) =>
      title.replace(/\s+/g, ' '),
    );
    const quotes = titles
      .flatMap((title) => [...title.matchAll(/\*\*(.+?)\*\*/g)].map(([, quote]) => quote!))
      .filter((quote) => !others.test(quote));
    expect(quotes.length).toBeGreaterThan(20);
    // A name, a number and what comes after them are filled in while the programs run.
    const pieces = quotes
      .flatMap((quote) => quote.split(/…|Mia’s computer | \(?port 8788\)?/))
      .map((p) => p.trim());
    expect(pieces.filter((piece) => piece.length > 2 && !said.includes(piece))).toEqual([]);
  });
});
