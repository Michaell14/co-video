/** What the browser tests of titles and captions share: a film with captions, and what one looks at. */
import { expect, type Locator, type Page } from '@playwright/test';
import type { Clip, ID } from '../packages/core/src/index';
import { inPage, open } from './compound-stage';

const LINES = [
  'Good morning and welcome',
  'we walk up to the lake',
  'nobody says a word',
  'then it begins to rain',
];

const stamp = (seconds: number): string => {
  const [m, s] = [Math.floor(seconds / 60), Math.floor(seconds % 60)];
  return `00:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},000`;
};

/** Captions as they come from a file: each two seconds long, one straight after the other. */
export const subtitles = (n: number): string =>
  Array.from(
    { length: n },
    (_, i) => `${i + 1}\n${stamp(i * 2)} --> ${stamp(i * 2 + 2)}\n${LINES[i % LINES.length]}\n`,
  ).join('\n');

/** The captions of the open timeline, in the order they are said. */
export const captions = async (page: Page): Promise<Clip[]> => {
  const p = await open(page);
  const track = Object.values(p.tracks).find((t) => t.name === 'Captions');
  return Object.values(p.clips)
    .filter((c) => c.trackId === track?.id)
    .sort((a, b) => a.start - b.start);
};

/** Bring `n` captions in from a file, and answer with their ids. */
export async function addCaptions(page: Page, n: number): Promise<ID[]> {
  await inPage(page, (t, text) => t.cmd.importSubtitles(text), subtitles(n));
  await expect.poll(async () => (await captions(page)).length).toBe(n);
  return (await captions(page)).map((c) => c.id);
}

/** How many steps there are to undo. */
export const steps = (page: Page): Promise<number> =>
  inPage(page, (t) => t.session.store.undoManager.undoStack.length as number);

/** A row of the inspector by its label, in the section `title`. */
export const setting = (page: Page, title: string, label: string): Locator =>
  page
    .locator('.insp .section')
    .filter({ has: page.locator('.section__head', { hasText: new RegExp(`^${title}`) }) })
    .locator('.row')
    .filter({ has: page.locator('.row__label', { hasText: new RegExp(`${label}$`) }) });
