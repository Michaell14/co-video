import { expect, type BrowserContext, type FileChooser, type Locator, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');

/**
 * Wait until the files of the project are stored and uploaded, and the lanes hold every thumbnail
 * and waveform they have asked for. Each of these paints lanes when it arrives. They are made in
 * the pauses the page leaves, so a test that counts what its own edits paint, with an edit in every
 * frame, would otherwise keep them coming for minutes.
 */
export async function lanesDrawn(page: Page): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const { session } = (window as any).tandem;
          const { store, media, thumbs } = session;
          const { film, wave } = thumbs;
          const { online, shared } = session.getMeta();
          const idle = (): boolean =>
            !film.busy &&
            !film.pending.size &&
            !wave.busy &&
            !wave.queue.length &&
            (Object.values(store.root().assets) as any[]).every((asset) => {
              const { local, unsaved, uploading } = media.get(asset.id);
              return local && !unsaved && uploading === null && (asset.uploaded || !online || !shared);
            });
          // What has just arrived can lead a lane to ask for more: it is quiet after a while of quiet.
          const until = performance.now() + 500;
          while (idle()) {
            if (performance.now() > until) return true;
            await new Promise((r) => requestAnimationFrame(r));
          }
          return false;
        }),
      { timeout: 60_000 },
    )
    .toBe(true);
}

/** Page errors and console errors that are not expected noise. */
export function trackErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = m.text();
    // Missing media before upload and the dev-mode double mount are expected.
    if (/404 \(Not Found\)|502 \(Bad Gateway\)|WebSocket/.test(t)) return;
    errors.push(`console: ${t}`);
  });
  return errors;
}

/**
 * Keep the dev server from reloading a page in the middle of a test because a source file was
 * saved meanwhile: the test would go on in a page that has forgotten everything it set up. The
 * dev server's own socket is taken over and never answered, for every page of the context, so
 * call this before the page is opened. `page.reload()` works as before.
 */
export async function noReloads(target: Page | BrowserContext): Promise<void> {
  const context = 'context' in target ? target.context() : target;
  await context.routeWebSocket(/\/\?token=/, () => {});
}

/** A tab of the right-hand column. The one of the comments has their number in its name as well. */
export const dockTab = (page: Page, name: string): Locator =>
  page.locator('.dock').getByRole('tab', { name: new RegExp(`^${name}`) });

export async function newProject(page: Page, editor = '/'): Promise<void> {
  await page.goto(editor);
  await page.locator('.starter').first().click();
  await expect(page.locator('.tl')).toBeVisible();
  await page.waitForFunction(() => !!(window as any).tandem?.session?.player);
}

/**
 * The file chooser that pressing `key` brings up. A browser hands a chooser to a test only once it
 * has been told to, and that message and the key reach the page by different routes: a command
 * that asks for its files within the key press can be there first, and its chooser then opens
 * where no test sees it. One round trip to the page between the two settles the order.
 *
 * A press of `page.mouse` loses the chooser the same way. `locator.click()` does not, and needs
 * nothing of the kind: it looks at its element in the page before it presses, which is such a
 * round trip already.
 */
export async function chooserOnKey(page: Page, key: string): Promise<FileChooser> {
  const asked = page.waitForEvent('filechooser');
  await page.evaluate(() => undefined);
  await page.keyboard.press(key);
  return asked;
}

export async function importFixtures(page: Page, names: string[], until = names.length): Promise<void> {
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.evaluate(() => void (window as any).tandem.cmd.importMedia()),
  ]);
  await chooser.setFiles(names.map((n) => join(FIXTURES, n)));
  await page.waitForFunction(
    (n) => Object.keys((window as any).tandem.session.store.get().assets).length >= n,
    until,
  );
}

/**
 * Let the last shot of the sample project begin at the start of its file. It begins a second in, so
 * that the transition into it has frames to show; tests that count seconds of the file want it plain.
 * It is a part of the step that made the sample.
 */
export function auroraFromTheStart(page: Page): Promise<void> {
  return page.evaluate(() => {
    const { store } = (window as any).tandem.session;
    const aurora = (Object.values(store.get().clips) as any[]).find((c) => c.name === 'aurora.mp4');
    store.commit([{ op: 'updateClip', id: aurora.id, patch: { sourceIn: 0 } }], { merge: true });
  });
}

/**
 * Mark the timeline that is open from the frame `in` up to the frame before `out`, as `I` and `O` do
 * with the playhead there, and leave the playhead where it was.
 */
export function markRange(page: Page, range: { in: number; out: number }): Promise<void> {
  return page.evaluate(({ in: from, out }) => {
    const { session, cmd } = (window as any).tandem;
    const at = session.player.getFrame();
    session.player.setRange(null);
    session.player.seek(from);
    cmd.markIn();
    session.player.seek(out - 1);
    cmd.markOut();
    session.player.seek(at);
  }, range);
}

/** Summarise the timeline as `type@start+duration` strings, sorted. */
export function clips(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    Object.values((window as any).tandem.session.store.get().clips)
      .map((c: any) => `${c.type}@${c.start}+${c.duration}`)
      .sort(),
  );
}

export function hasFfprobe(): boolean {
  try {
    execFileSync('ffprobe', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

export function ffprobe(file: string): { streams: Record<string, string>[]; format: Record<string, string> } {
  const out = execFileSync('ffprobe', [
    '-v',
    'error',
    '-count_frames',
    '-show_entries',
    'stream=codec_name,codec_type,width,height,r_frame_rate,nb_read_frames,pix_fmt,color_transfer,color_primaries',
    '-show_entries',
    'format=duration,size',
    '-of',
    'json',
    file,
  ]);
  return JSON.parse(out.toString());
}

/** Serve fixture files to the engine lab page. */
export async function openLab(page: Page): Promise<void> {
  await page.route('**/fixtures/*', (route) =>
    route.fulfill({ path: join(FIXTURES, new URL(route.request().url()).pathname.split('/').pop()!) }),
  );
  await page.goto('/lab.html');
  await page.waitForFunction(() => document.title === 'lab-ready');
}

/**
 * The file in the source monitor: the frame of its own it stands on, and whether it is held. Null
 * while none is open, and until its first picture is there.
 */
export const source = (page: Page): Promise<{ frame: number; paused: boolean } | null> =>
  page.evaluate(() => {
    const { monitor } = (window as any).tandem.session.getMeta();
    if (!monitor || !document.querySelector('.source__screen[data-ready]')) return null;
    return { frame: Math.floor(monitor.getFrame()), paused: !monitor.getState().playing };
  });

/**
 * Give the timeline a height of its own. Where a lane meets the lower edge is then the same whatever
 * suits the window, and with 340 pixels the four tracks of a new project are all in view.
 */
export async function timelineHeight(page: Page, height: number): Promise<void> {
  await page.evaluate(
    (timeline) => (window as any).tandem.ui.getState().set({ panels: { timeline } }),
    height,
  );
  await expect.poll(async () => (await page.locator('.panel--timeline').boundingBox())?.height).toBe(height);
}

/**
 * Give every track a height of its own, a pixel more than the usual: only those without one change theirs
 * with the window, with the number of the tracks and with what is on them.
 */
export async function ownHeights(page: Page): Promise<void> {
  await page.evaluate(() => {
    const { store } = (window as any).tandem.session;
    store.commit(
      Object.values(store.get().tracks as Record<string, { id: string; kind: string }>).map((t) => ({
        op: 'updateTrack',
        id: t.id,
        patch: { height: t.kind === 'video' ? 65 : 53 },
      })),
    );
  });
}

/** An entry of the menu that is open, by its words: one that does something, or one with a tick. */
export const menuEntry = (page: Page, name: string | RegExp): Locator =>
  page
    .getByRole('menuitem', { name })
    .or(page.getByRole('menuitemcheckbox', { name }))
    .or(page.getByRole('menuitemradio', { name }));

/** Open the menu that the entry `name` of the open menu leads to, by a press on it. */
export async function submenu(page: Page, name: string): Promise<Locator> {
  await page.getByRole('menuitem', { name, exact: true }).click();
  const menu = page.getByRole('menu', { name, exact: true });
  await expect(menu).toBeVisible();
  return menu;
}
