/**
 * One word per thing. What a person reads in the editor, in the readme and in the guide calls a thing
 * by one name; the names that are out are listed here with the word that took their place.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parseSync } from 'vite';
import { describe, expect, it } from 'vitest';
import { accessBadge } from '../src/state/access';
import { KIND_NAME } from '../src/features/timeline/describe';

const ROOT = join(import.meta.dirname, '../../..');

/** Names that are not used any more, and what is said instead. */
const OUT: readonly { word: RegExp; instead: string }[] = [
  { word: /media pool|\bthe pool\b/i, instead: 'library' },
  { word: /\badd text\b/i, instead: 'Add title' },
  { word: /\btext clips?\b/i, instead: 'title' },
  { word: /\bread only\b/i, instead: 'View only, or Comment only (`accessBadge`)' },
  { word: /\bsubtitles\b/i, instead: 'captions' },
  { word: /\breveal in\b/i, instead: 'Show in the library' },
  { word: /\bstop recording\b/i, instead: 'Stop voiceover' },
  { word: /\bsmaller cop(y|ies)\b/i, instead: 'proxy' },
  { word: /\bgreen line\b/i, instead: 'playhead' },
];

/** Where an old name may stand, and why. */
const ALLOWED: readonly { file: string; word: RegExp; why: string }[] = [
  {
    file: 'apps/editor/src/features/search/words.ts',
    word: /./,
    why: 'the words people type into the search, whatever they call a thing',
  },
  {
    file: 'apps/editor/src/features/guide/',
    word: /green line/i,
    why: 'the guide is for the first day: it shows the playhead by its colour',
  },
  { file: 'docs/GUIDE.md', word: /green line/i, why: 'the same guide on paper' },
];

interface Said {
  file: string;
  line: number;
  text: string;
}

/** What stands in quotes, in templates and between tags in a source file: no comment and no import. */
function saidIn(path: string): Said[] {
  const file = relative(ROOT, path);
  const code = readFileSync(path, 'utf8');
  const { program, errors } = parseSync(path, code);
  expect(errors, file).toEqual([]);
  const said: Said[] = [];
  const add = (text: string, at: number): void => {
    said.push({ file, line: code.slice(0, at).split('\n').length, text: text.trim().replace(/\s+/g, ' ') });
  };
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== 'object') return;
    const n = node as Record<string, unknown> & { type?: string; start: number };
    if (n.type?.startsWith('Import')) return;
    if ((n.type === 'Literal' || n.type === 'JSXText') && typeof n.value === 'string') add(n.value, n.start);
    if (n.type === 'TemplateLiteral') {
      const parts = n.quasis as { value: { cooked: string } }[];
      add(parts.map((q) => q.value.cooked).join('…'), n.start);
    }
    Object.values(n).forEach(visit);
  };
  visit(program.body);
  return said;
}

const sources = (dir: string): string[] =>
  readdirSync(join(ROOT, dir), { recursive: true, encoding: 'utf8' })
    .filter((f) => /\.tsx?$/.test(f))
    .map((f) => join(ROOT, dir, f));

/** The paragraphs of a text file, each as one: a name can be broken over two lines. */
const paragraphs = (file: string): Said[] => {
  let line = 1;
  return readFileSync(join(ROOT, file), 'utf8')
    .split(/\n(?=\s*(?:\n|[-*|#]))/)
    .map((text) => {
      const at = line;
      line += text.split('\n').length;
      return { file, line: at, text: text.replace(/\s+/g, ' ') };
    });
};

const wrong = (said: readonly Said[]): string[] =>
  said.flatMap(({ file, line, text }) =>
    OUT.filter(
      ({ word }) =>
        word.test(text) && !ALLOWED.some((a) => file.startsWith(a.file) && a.word.test(text.match(word)![0])),
    ).map(({ word, instead }) => `${file}:${line} says “${text.match(word)![0]}”. The word is: ${instead}`),
  );

describe('one word per thing', () => {
  const editor = [...sources('apps/editor/src'), ...sources('packages/core/src')].flatMap(saidIn);

  it('in the editor', () => {
    // Enough was read to say so: the parser goes through all of it.
    expect(editor.length).toBeGreaterThan(5000);
    expect(wrong(editor)).toEqual([]);
  });

  it('in the readme and the guide', () => {
    expect(wrong(paragraphs('README.md'))).toEqual([]);
    expect(wrong(paragraphs('docs/GUIDE.md'))).toEqual([]);
  });

  it('does not have anybody press the first and the last clip to select a row of them', () => {
    // Shift adds the clip that is pressed. It does not reach from one to the other, as in a list of files.
    const all = [...editor, ...paragraphs('README.md'), ...paragraphs('docs/GUIDE.md')];
    expect(all.filter(({ text }) => /the first, then the last\b/i.test(text)).map((s) => s.line)).toEqual([]);
  });

  it('finds a name that is out, in a string, in a template, between tags and over a line break', () => {
    const at = (text: string): Said[] => [{ file: 'x.tsx', line: 1, text }];
    expect(wrong(at('Look in the media pool.'))).toHaveLength(1);
    expect(wrong(at('Export 3 text clips'))).toHaveLength(1);
    expect(wrong(at('Add title'))).toEqual([]);
  });

  it('says of a list with nothing in it what was looked for, in one way', () => {
    const own = editor.filter((s) => /^No [\w …]+ match\b/.test(s.text));
    expect(own.map((s) => s.file)).toEqual([
      // How many the search found, for somebody who cannot see the list: without the words again.
      'apps/editor/src/features/palette/Palette.tsx',
      'apps/editor/src/features/palette/Palette.tsx',
      'apps/editor/src/features/search/things.ts',
    ]);
  });

  it('has a name for each kind of clip and each access', () => {
    expect(new Set(Object.values(KIND_NAME)).size).toBe(Object.keys(KIND_NAME).length);
    expect(KIND_NAME.text).toBe('Title');
    expect(accessBadge({ role: 'viewer' })).toBe('View only');
    expect(accessBadge({ role: 'commenter' })).toBe('Comment only');
    // Whoever has it open in an older version can only look, and not even comment.
    expect(accessBadge({ role: 'commenter', newer: true })).toBe('View only');
    expect(accessBadge({ role: 'editor', newer: true })).toBe('View only');
  });
});
