import { expect, type Browser, type Locator, type Page } from '@playwright/test';
import {
  DEFAULT_SHAPE,
  DEFAULT_TEXT,
  MAIN,
  makeClip,
  tracksOf,
  viewOf,
  type Clip,
  type Edit,
  type ID,
  type Project,
} from '../packages/core/src/index';
import { newProject, noReloads } from './helpers';

/** What the tests of compound clips on the screen have in common. */

/** Run `fn` in the page with the editor's handle and one value from here. */
export const inPage = <A, T>(page: Page, fn: (t: any, arg: A) => T, arg?: A): Promise<Awaited<T>> =>
  page.evaluate(`(${fn.toString()})(window.tandem, ${JSON.stringify(arg ?? null)})`) as Promise<Awaited<T>>;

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

/** A project in this browser only: what is tested there needs no server. */
export async function localProject(page: Page): Promise<void> {
  await page.route('**/api/health', (route) => route.abort());
  await newProject(page);
  await watchToasts(page);
}

/** What went wrong in the page, but for the question to the server that `localProject` cuts off. */
export const problems = (errors: string[]): string[] => errors.filter((e) => !e.includes('net::ERR_FAILED'));

/** The whole project, seen from its main timeline, whichever timeline is open. */
export const root = (page: Page): Promise<Project> => inPage(page, (t) => t.session.store.root());

/** The clips of one timeline as `kind@start+duration`, sorted; a compound clip is told as one. */
export const laid = async (page: Page, seq: ID = MAIN): Promise<string[]> =>
  Object.values(viewOf(await root(page), seq).clips)
    .map((c) => `${c.seqId ? `compound ${c.type}` : c.type}@${c.start}+${c.duration}`)
    .sort();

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

/** The colour in the middle of the viewer's picture, once the frame asked for has been drawn. */
export const middle = (page: Page): Promise<number[]> =>
  page.evaluate(async () => {
    const { session } = (window as any).tandem;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const { width, height } = session.player.compositor as { width: number; height: number };
    const d: Uint8Array = session.player.compositor.readPixels();
    const at = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4;
    return [d[at], d[at + 1], d[at + 2]];
  });

export type Colour = 'red' | 'green' | 'blue' | 'black' | 'other';

/** The colour of a solid, give or take what the output rounds; a film of one colour is a little off it. */
export const named = ([r, g, b]: number[]): Colour =>
  r > 200 && g < 60 && b < 60
    ? 'red'
    : r < 60 && g > 200 && b < 60
      ? 'green'
      : r < 60 && g < 60 && b > 200
        ? 'blue'
        : r < 8 && g < 8 && b < 8
          ? 'black'
          : 'other';

/** What the viewer shows in its middle with the playhead on `frame` of the open timeline. */
export async function shows(page: Page, frame: number): Promise<Colour> {
  await seek(page, frame);
  return named(await middle(page));
}

/** Wait until the viewer shows `colour` at `frame`: a picture is drawn a moment after it is asked for. */
export const expectShows = (page: Page, frame: number, colour: Colour): Promise<void> =>
  expect.poll(() => shows(page, frame), { message: `frame ${frame}` }).toBe(colour);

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
}

/** Put clips on the main timeline of a new project, as one step. */
export async function lay(page: Page, pieces: Piece[]): Promise<void> {
  const p = await root(page);
  const files = Object.fromEntries(Object.values(p.assets).map((a) => [a.name, a.id]));
  const { video, audio } = tracksOf(p);
  const trackOf = (name: Piece['track']): ID =>
    (name[0] === 'v' ? video : audio)[Number(name.slice(1)) - 1].id;
  const edits: Edit[] = pieces.map((piece) => {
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
    return { op: 'addClip', clip: makeClip(piece.type, trackOf(piece.track), init) };
  });
  await commit(page, edits);
}

/** The compound clips of the project: each sequence but the main one, by name. */
export const compounds = async (page: Page): Promise<Record<string, ID>> =>
  Object.fromEntries(
    Object.values((await root(page)).sequences)
      .filter((s) => s.id !== MAIN)
      .map((s) => [s.name, s.id]),
  );

/** The clips on the open timeline that show the compound clip `seq`: its picture first. */
export const halves = async (page: Page, seq: ID): Promise<Clip[]> => {
  const open = await inPage(page, (t) => t.session.store.get() as Project);
  return Object.values(open.clips)
    .filter((c) => c.seqId === seq)
    .sort((a, b) => a.start - b.start || (a.type === 'audio' ? 1 : 0) - (b.type === 'audio' ? 1 : 0));
};

/** Run a command by its name in the palette, the way a person without the key does. */
export async function palette(page: Page, title: string): Promise<void> {
  await page.keyboard.press('Control+k');
  const field = page.locator('.palette input');
  await expect(field).toBeFocused();
  await field.fill(title);
  await expect(page.locator('.palette__item').first()).toContainText(title);
  await page.keyboard.press('Enter');
  await expect(field).toHaveCount(0);
}

/** A clip on the timeline, by its id. */
export const clipOf = (page: Page, id: ID): Locator => page.locator(`.clip[data-clip="${id}"]`);

/** The card of a compound clip in the media pool, by its name. */
export const cardOf = (page: Page, name: string): Locator =>
  page.locator(`.pool .compound[aria-label="${name}, compound clip"]`);

/** An entry of the menu that is open. */
export const entry = (page: Page, label: string | RegExp): Locator =>
  page.getByRole('menuitem', { name: label });

/** A place on the lanes: a frame of the open timeline, on the track `v1`, `a1` and so on. */
export async function at(page: Page, frame: number, track: string): Promise<{ x: number; y: number }> {
  const { ppf, scrollX, films } = await inPage(page, (t) => {
    const { ppf, scrollX } = t.ui.getState();
    const tracks = Object.values(t.session.store.get().tracks) as { kind: string }[];
    return { ppf, scrollX, films: tracks.filter((k) => k.kind === 'video').length } as {
      ppf: number;
      scrollX: number;
      films: number;
    };
  });
  const n = Number(track.slice(1));
  const lane = (await page
    .locator('.lane')
    .nth(track[0] === 'v' ? films - n : films + n - 1)
    .boundingBox())!;
  const lanes = (await page.locator('.lanes').boundingBox())!;
  return { x: lanes.x + frame * ppf - scrollX, y: lane.y + lane.height / 2 };
}

/** Show the open timeline from `scrollX` pixels on, at `ppf` pixels to the frame. */
export const zoom = (page: Page, ppf: number, scrollX = 0): Promise<void> =>
  inPage(page, (t, view) => t.ui.getState().set(view), { ppf, scrollX });

/** The names in the way back above the ruler, the last of them the timeline that is open; none on the main one. */
export const crumbs = (page: Page): Promise<string[]> => page.locator('.crumbs .crumb').allTextContents();

/**
 * What the lane canvas holds under a clip, column by column of the screen: the mean colour of the
 * clip's body, below its label and above its lower edge, and how many of its rows are painted
 * thickly, which on a sound clip is the height of its waveform.
 */
export const painted = (page: Page, id: ID): Promise<{ r: number; g: number; b: number; ink: number }[]> =>
  page.evaluate((id) => {
    const el = document.querySelector(`.clip[data-clip="${id}"]`)!;
    const canvas = el.closest('.lane')!.querySelector('canvas')!;
    const r = el.getBoundingClientRect();
    const c = canvas.getBoundingClientRect();
    const scale = canvas.width / c.width;
    const { data, width, height } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
    const top = Math.round(22 * scale);
    const bottom = height - Math.round(4 * scale);
    const out: { r: number; g: number; b: number; ink: number }[] = [];
    for (let i = 0; i < Math.round(r.width); i++) {
      const x = Math.round((r.left - c.left + i + 0.5) * scale);
      if (x < 0 || x >= width) {
        out.push({ r: 0, g: 0, b: 0, ink: 0 });
        continue;
      }
      const sum = [0, 0, 0];
      let ink = 0;
      for (let y = top; y < bottom; y++) {
        const p = (y * width + x) * 4;
        const a = data[p + 3] / 255;
        for (let k = 0; k < 3; k++) sum[k] += data[p + k] * a;
        if (a > 0.9) ink++;
      }
      const rows = bottom - top;
      out.push({ r: sum[0] / rows, g: sum[1] / rows, b: sum[2] / rows, ink: ink / rows });
    }
    return out;
  }, id);

/**
 * How many slanting lines cross the middle of a clip's body on the lane canvas between two columns
 * of the screen: the marks of a stretch in which there is nothing.
 */
export const stripes = (page: Page, id: ID, from: number, to: number): Promise<number> =>
  page.evaluate(
    ({ id, from, to }) => {
      const el = document.querySelector(`.clip[data-clip="${id}"]`)!;
      const canvas = el.closest('.lane')!.querySelector('canvas')!;
      const c = canvas.getBoundingClientRect();
      const scale = canvas.width / c.width;
      const left = Math.round((el.getBoundingClientRect().left - c.left + from) * scale);
      const wide = Math.round((to - from) * scale);
      const { data } = canvas.getContext('2d')!.getImageData(left, Math.round(canvas.height * 0.6), wide, 1);
      const light = Array.from(
        { length: wide },
        (_, i) => ((data[i * 4] + data[i * 4 + 1] + data[i * 4 + 2]) / 3) * (data[i * 4 + 3] / 255),
      );
      const ground = Math.min(...light);
      return light.filter((l, i) => l > ground + 12 && !(i > 0 && light[i - 1] > ground + 12)).length;
    },
    { id, from, to },
  );

/** The colour that `painted` found over a stretch of columns, by its strongest part. */
export function hue(columns: { r: number; g: number; b: number }[], from: number, to: number): Colour {
  const mean = (k: 'r' | 'g' | 'b') =>
    columns.slice(from, to).reduce((sum, column) => sum + column[k], 0) / (to - from);
  const [r, g, b] = [mean('r'), mean('g'), mean('b')];
  if (r > 90 && r > 2.5 * g && r > 2.5 * b) return 'red';
  if (b > 90 && b > 2.5 * r && b > 1.6 * g) return 'blue';
  if (g > 90 && g > 2.5 * r && g > 2.5 * b) return 'green';
  return 'other';
}

/** Press on `from`, go to `to` in steps, and leave the button down: what is dragged is held there. */
export async function carry(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number },
): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 8, from.y + 8, { steps: 3 });
  await page.mouse.move(to.x, to.y, { steps: 8 });
}

/** Where to take hold of a card: its picture, left of the middle, clear of the add button. */
export async function gripOf(card: Locator): Promise<{ x: number; y: number }> {
  const box = (await card.boundingBox())!;
  return { x: box.x + 20, y: box.y + 20 };
}

/**
 * The clips on the screen that the project does not have: what a drag from the library shows of
 * where it would land. Each as the track kind and the frames it takes up.
 */
export const ghosts = (page: Page): Promise<string[]> =>
  inPage(page, (t) => {
    const known = t.session.store.get().clips;
    const { ppf } = t.ui.getState();
    return Array.from(document.querySelectorAll<HTMLElement>('.clip'))
      .filter((el) => !known[el.dataset.clip!])
      .map((el) => {
        const box = el.getBoundingClientRect();
        const lanes = el.closest('.lane__clips')!.getBoundingClientRect();
        const kind = el.closest<HTMLElement>('.lane')!.dataset.kind ?? '';
        return `${kind}@${Math.round((box.left - lanes.left) / ppf)}+${Math.round(box.width / ppf)}`;
      })
      .sort();
  });

/** Another person in the project `page` has open, with a page of their own. */
export async function joinedBy(
  page: Page,
  browser: Browser,
  role: 'editor' | 'viewer',
  knows: ID,
): Promise<{ page: Page; close: () => Promise<void> }> {
  const link = await inPage(page, (t, role) => t.session.inviteLink(role) as string, role);
  const context = await browser.newContext();
  await noReloads(context);
  const other = await context.newPage();
  await other.goto(link);
  await other.waitForFunction((id) => {
    const s = (window as any).tandem?.session;
    return !!s?.player && !!s.store.root().clips[id];
  }, knows);
  await watchToasts(other);
  return { page: other, close: () => context.close() };
}
