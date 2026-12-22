/** What the browser tests of compound clips on the screen share: a project to look at, and how it is looked at. */
import { expect, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test';
import {
  DEFAULT_SHAPE,
  DEFAULT_TEXT,
  makeClip,
  tracksOf,
  type Clip,
  type Edit,
  type ID,
  type Project,
} from '../packages/core/src/index';
import { newProject, noReloads, trackErrors } from './helpers';

/** Run `fn` in the page with the editor's handle and one value from here. */
export const inPage = <A, T>(page: Page, fn: (t: any, arg: A) => T, arg?: A): Promise<Awaited<T>> =>
  page.evaluate(`(${fn.toString()})(window.tandem, ${JSON.stringify(arg ?? null)})`) as Promise<Awaited<T>>;

/** A project in this browser only: what is tested there needs no server. */
export async function localProject(page: Page): Promise<void> {
  await noReloads(page);
  await page.route('**/api/health', (route) => route.abort());
  await newProject(page);
  await watchToasts(page);
}

/** Start noting what every toast says as it appears: a toast is gone again after a few seconds. */
export const watchToasts = (page: Page): Promise<void> =>
  page.evaluate(() => {
    const seen: string[] = ((window as any).__toasts = []);
    new MutationObserver((records) => {
      for (const r of records)
        for (const n of Array.from(r.addedNodes))
          if (n instanceof HTMLElement && n.classList.contains('toast')) seen.push(n.textContent ?? '');
    }).observe(document.body, { childList: true, subtree: true });
  });

/** The toasts so far that said `text`, whether they are still showing or not. */
export const said = (page: Page, text: string): Promise<string[]> =>
  page.evaluate((text) => ((window as any).__toasts as string[]).filter((t) => t.includes(text)), text);

/** Every toast so far. */
export const allSaid = (page: Page): Promise<string[]> =>
  page.evaluate(() => (window as any).__toasts as string[]);

export const toast = (page: Page, text: string | RegExp): Locator =>
  page.locator('.toast', { hasText: text });

/** What went wrong in the page, but for the question to the server that `localProject` cuts off. */
export const problems = (errors: string[]): string[] => errors.filter((e) => !e.includes('net::ERR_FAILED'));

/** The whole project, seen from its main timeline, whichever timeline is open. */
export const root = (page: Page): Promise<Project> => inPage(page, (t) => t.session.store.root());

/** The project as the open timeline shows it. */
export const open = (page: Page): Promise<Project> => inPage(page, (t) => t.session.store.get());

export const commit = (page: Page, edits: Edit[]): Promise<void> =>
  inPage(page, (t, edits) => t.session.store.commit(edits), edits);

export const select = (page: Page, ids: ID[]): Promise<void> =>
  inPage(page, (t, ids) => t.ui.getState().select(ids), ids);

export const seek = (page: Page, frame: number): Promise<void> =>
  inPage(page, (t, f) => t.cmd.seek(f), frame);

/** Where this person is: the open timeline, the playhead, the path in, and what is selected. */
export const where = (page: Page) =>
  inPage(page, (t) => ({
    looking: t.session.store.looking() as string,
    frame: t.session.player.getFrame() as number,
    path: (t.ui.getState().seqPath as { seq: string }[]).map((l) => l.seq),
    selection: [...(t.ui.getState().selection as string[])].sort(),
  }));

export interface Piece {
  id: ID;
  type: 'video' | 'audio' | 'solid' | 'text';
  /** The track by its place: `v1` is the lowest picture track, `a1` the first sound track. */
  track: 'v1' | 'v2' | 'a1' | 'a2';
  start: number;
  duration: number;
  /** The file behind a video or a sound clip, by name. */
  file?: string;
  /** The colour of a solid. */
  fill?: string;
  /** What a title says. */
  content?: string;
  link?: ID;
  /** Anything else of the clip. */
  more?: Partial<Clip>;
}

/** Put clips on the main timeline of a new project, as one step. */
export async function lay(page: Page, pieces: Piece[]): Promise<void> {
  const p = await root(page);
  const files = Object.fromEntries(Object.values(p.assets).map((a) => [a.name, a.id]));
  const { video, audio } = tracksOf(p);
  const trackOf = (name: Piece['track']): ID =>
    (name[0] === 'v' ? video : audio)[Number(name.slice(1)) - 1].id;
  await commit(
    page,
    pieces.map((piece) => {
      const init: Partial<Clip> = {
        id: piece.id,
        start: piece.start,
        duration: piece.duration,
        assetId: piece.file ? files[piece.file] : null,
        linkId: piece.link ?? null,
      };
      if (piece.type === 'solid')
        Object.assign(init, {
          name: 'Solid',
          fit: 'stretch',
          shape: { ...DEFAULT_SHAPE, kind: 'rect', w: 1, h: 1, fill: piece.fill ?? '#ff0000' },
        });
      if (piece.type === 'text')
        Object.assign(init, {
          name: 'Text',
          fit: 'none',
          text: { ...DEFAULT_TEXT, content: piece.content ?? 'Title' },
        });
      return { op: 'addClip', clip: makeClip(piece.type, trackOf(piece.track), { ...init, ...piece.more }) };
    }),
  );
}

export interface Made {
  seq: ID;
  /** Its picture and its sound on the timeline it was made on; no sound when there is none in it. */
  pic: ID;
  snd: ID | undefined;
}

/** Make the clips `ids` of the open timeline into a compound clip called `name`, and select nothing. */
export async function group(page: Page, ids: ID[], name: string): Promise<Made> {
  const before = new Set(Object.keys((await root(page)).sequences));
  await select(page, ids);
  await page.keyboard.press('Alt+g');
  const seq = Object.keys((await root(page)).sequences).find((s) => !before.has(s));
  if (!seq) throw new Error('no compound clip was made');
  await inPage(page, (t, [seq, name]) => t.cmd.renameSequence(seq, name), [seq, name] as const);
  await inPage(page, (t) => t.ui.getState().clearSelection());
  const halves = Object.values((await open(page)).clips).filter((c) => c.seqId === seq);
  const half = (type: Clip['type']) => halves.find((c) => c.type === type)?.id;
  return { seq, pic: half('video') as ID, snd: half('audio') };
}

/** Another person in the project of `page`, by a link to it as `role`, on a page of their own. */
export async function another(
  page: Page,
  browser: Browser,
  role: 'editor' | 'commenter' | 'viewer' = 'editor',
): Promise<{ page: Page; context: BrowserContext; errors: string[] }> {
  const link: string = await inPage(page, (t, role) => t.session.inviteLink(role), role);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await noReloads(context);
  const other = await context.newPage();
  const errors = trackErrors(other);
  await other.goto(link);
  const clips = Object.keys((await root(page)).clips).length;
  await other.waitForFunction((n) => {
    const s = (window as any).tandem?.session;
    return (
      !!s?.player && Object.keys(s.store.root().clips).length === n && s.getMeta().status === 'connected'
    );
  }, clips);
  return { page: other, context, errors };
}

/** What the frame of the viewer covers on the screen. */
export const frameBox = async (page: Page) => (await page.locator('.viewer__frame').boundingBox())!;

/** A point of the picture on the screen, by its share of the frame's width and height. */
export async function at(page: Page, x: number, y: number): Promise<[number, number]> {
  const box = await frameBox(page);
  return [box.x + box.width * x, box.y + box.height * y];
}

/** Whether two things on the screen touch. */
export async function touch(a: Locator, b: Locator): Promise<boolean> {
  const [p, q] = [(await a.boundingBox())!, (await b.boundingBox())!];
  return p.x < q.x + q.width && q.x < p.x + p.width && p.y < q.y + q.height && q.y < p.y + p.height;
}

export const inspector = (page: Page): Locator => page.locator('[aria-label="Inspector"]');

/** The row of the inspector's section about the selected compound clip that is called `label`. */
export const row = (page: Page, label: string): Locator =>
  section(page, 'Compound clip').locator('.row').filter({ hasText: label });

/** A section of the inspector, unfolded. */
export function section(page: Page, title: string): Locator {
  return inspector(page)
    .locator('.section')
    .filter({ has: page.locator('.section__head', { hasText: new RegExp(`^${title}$`) }) });
}

/** Unfold a section of the inspector if it is folded. */
export async function unfold(page: Page, title: string): Promise<void> {
  const head = section(page, title).locator('.section__head');
  if ((await head.getAttribute('aria-expanded')) === 'false') await head.click();
  await expect(head).toHaveAttribute('aria-expanded', 'true');
}
