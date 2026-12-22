import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { newProject, trackErrors } from './helpers';

/** The shared model as the dev server hands it to a page: the module the editor itself runs. */
const CORE = `/@fs${join(dirname(fileURLToPath(import.meta.url)), '..', 'packages', 'core', 'src', 'index.ts')}`;

const NEEDS_NEWER = 'This project needs a newer version of Tandem. Reload the page.';

/** One attempt of a page to open the socket of a document, and how it went. */
interface Knock {
  doc: string;
  /** Milliseconds since the page was loaded. */
  at: number;
  opened: boolean;
  /** Messages the server sent on it. */
  frames: number;
  /** The code it was closed with, once it is. */
  code: number | null;
}

/**
 * Make the pages of `context` name `names` as the newest layout of the project document they read
 * when they knock at the collaboration server. `'as built'` leaves the address as the editor wrote
 * it; `'nothing'` takes the parameter out, which is how a build from before compound clips knocks.
 * Every knock is written down in the page (`__knocks`), and so is every toast as it appears
 * (`__toasts`). The dev server's own socket is left unanswered, so a file saved while the test
 * runs does not reload a page under it.
 */
const naming = (context: BrowserContext, names: 'as built' | 'nothing' | '1'): Promise<unknown> =>
  context.addInitScript((names) => {
    const w = window as any;
    const knocks: Knock[] = (w.__knocks = []);
    const toasts: string[] = (w.__toasts = []);
    new MutationObserver((records) => {
      for (const r of records)
        for (const n of Array.from(r.addedNodes))
          if (n instanceof HTMLElement && n.classList.contains('toast')) toasts.push(n.textContent ?? '');
    }).observe(document, { childList: true, subtree: true });
    window.WebSocket = new Proxy(window.WebSocket, {
      construct(target, args) {
        const url = new URL(String(args[0]), location.href);
        if (!url.pathname.startsWith('/ws/')) {
          return Object.assign(new EventTarget(), { readyState: 0, send() {}, close() {} });
        }
        if (names === 'nothing') url.searchParams.delete('schema');
        else if (names !== 'as built') url.searchParams.set('schema', names);
        const ws = new target(url.href);
        const knock: Knock = {
          doc: url.pathname.split('/').pop() ?? '',
          at: performance.now(),
          opened: false,
          frames: 0,
          code: null,
        };
        knocks.push(knock);
        ws.addEventListener('open', () => (knock.opened = true));
        ws.addEventListener('message', () => knock.frames++);
        ws.addEventListener('close', (e) => (knock.code = e.code));
        return ws;
      },
    });
  }, names);

/** The knocks of a page at the project document, in order. */
const knocks = (page: Page): Promise<Knock[]> =>
  page.evaluate(() => ((window as any).__knocks as Knock[]).filter((k) => k.doc === 'project'));

/** How often a page has shown a toast that said `text`. */
const told = (page: Page, text: string): Promise<number> =>
  page.evaluate(
    (text) => ((window as any).__toasts as string[]).filter((t) => t.includes(text)).length,
    text,
  );

/** What a page holds of the project: its titles, and whether any of its clips is a compound clip. */
const holds = (page: Page): Promise<{ titles: string[]; compound: boolean }> =>
  page.evaluate(() => {
    const clips = Object.values((window as any).tandem.session.store.get().clips) as any[];
    return {
      titles: clips
        .filter((c) => c.text)
        .map((c) => String(c.text.content))
        .sort(),
      compound: clips.some((c) => c.seqId != null),
    };
  });

const addTitle = (page: Page, frame: number, content: string): Promise<void> =>
  page.evaluate(
    ({ frame, content }) => {
      const { cmd, ui } = (window as any).tandem;
      cmd.seek(frame);
      cmd.addText({ content });
      ui.getState().set({ selection: [] });
    },
    { frame, content },
  );

const status = (page: Page) => page.locator('.conn');

test.describe('a project with a compound clip and a page that does not read one', () => {
  test('the page is kept from the project and says why, and a page of today carries on', async ({
    page,
    browser,
  }) => {
    // The slowest step waits for a page from before to be seen backing off.
    test.setTimeout(240_000);
    await naming(page.context(), 'as built');
    const errors = trackErrors(page);
    await newProject(page);
    const meta = await page.evaluate(() => (window as any).tandem.session.getMeta());
    test.skip(!meta.online || !meta.shared, 'collaboration server not reachable');
    await addTitle(page, 0, 'One');
    await addTitle(page, 200, 'Two');
    await expect(status(page)).toHaveText('All changes synced');
    const link: string = await page.evaluate(() => (window as any).tandem.session.inviteLink('editor'));

    // ── A page that reads the first layout only is let into the project as long as that is how
    //    it is written ──────────────────────────────────────────────────────────────────────
    const olderContext = await browser.newContext();
    await naming(olderContext, '1');
    const older = await olderContext.newPage();
    const olderErrors = trackErrors(older);
    await older.goto(link);
    await older.waitForFunction(() => {
      const s = (window as any).tandem?.session;
      return (
        !!s?.player && Object.keys(s.store.get().clips).length === 2 && s.getMeta().status === 'connected'
      );
    });
    await expect(status(older)).toHaveText('All changes synced');
    await addTitle(older, 400, 'From the older page');
    await expect.poll(async () => (await holds(page)).titles).toEqual(['From the older page', 'One', 'Two']);
    expect(await told(older, NEEDS_NEWER)).toBe(0);

    // ── The first compound clip: the page that does not read it is shown the door ────────────
    await page.evaluate(async (core) => {
      const { makeCompound, isRefused } = await import(/* @vite-ignore */ core);
      const { session } = (window as any).tandem;
      const project = session.store.get();
      const one = (Object.values(project.clips) as any[]).find((c) => c.text?.content === 'One');
      const made = makeCompound(project, [one.id], { now: Date.now() });
      if (isRefused(made)) throw new Error(made.refused);
      session.store.commit(made.edits);
    }, CORE);
    expect(await holds(page)).toEqual({ titles: ['From the older page', 'Two'], compound: true });

    await expect.poll(() => told(older, NEEDS_NEWER)).toBe(1);
    await expect(status(older)).toHaveText('Needs a newer version of Tandem');
    await expect(status(older)).toHaveAttribute('data-status', 'unsaved');
    await status(older).hover();
    await expect(older.getByRole('tooltip')).toHaveText(NEEDS_NEWER);
    // It was closed with the code for this, and nothing of the compound clip reached it.
    const closed = await knocks(older);
    expect(closed.map((k) => k.code)).toEqual([4426]);
    expect(await holds(older)).toEqual({ titles: ['From the older page', 'One', 'Two'], compound: false });
    // What it goes on to make stays on its device.
    await addTitle(older, 600, 'Made after the door closed');
    await addTitle(page, 800, 'After');

    // ── A page from before the parameter, on a device with nothing of the project: the server
    //    does not open the socket at all, and the page waits longer before each new attempt ───
    const beforeContext = await browser.newContext();
    await naming(beforeContext, 'nothing');
    const before = await beforeContext.newPage();
    const beforeErrors = trackErrors(before);
    await before.goto(link);
    await expect(before.locator('.splash__title')).toHaveText('Waiting for a place in this project');
    await before.waitForFunction(() => performance.now() - (window as any).__knocks[0].at > 9000);
    const refused = await knocks(before);
    // Knocking again as soon as it is turned away it would have knocked a dozen times by now.
    expect(refused.length).toBeGreaterThanOrEqual(3);
    expect(refused.filter((k) => k.at - refused[0].at <= 9000).length).toBeLessThanOrEqual(6);
    expect(refused.some((k) => k.opened || k.frames > 0)).toBe(false);
    expect(await before.evaluate(() => (window as any).tandem.session.store.isEmpty())).toBe(true);
    expect(await told(before, NEEDS_NEWER)).toBe(0);
    await beforeContext.close();

    // ── The page that was shown the door has not knocked again, and what it made went nowhere ──
    expect((await knocks(older)).length).toBe(1);
    expect((await holds(page)).titles).toEqual(['After', 'From the older page', 'Two']);
    expect(await told(older, NEEDS_NEWER)).toBe(1);

    // Loaded again it is still the same build: it opens what the device has, is refused before a
    // byte of the document, and says so again.
    await older.reload();
    await older.waitForFunction(() => !!(window as any).tandem?.session?.player);
    await expect.poll(() => told(older, NEEDS_NEWER)).toBe(1);
    await expect(status(older)).toHaveText('Needs a newer version of Tandem');
    const again = await knocks(older);
    expect(again.map((k) => [k.opened, k.frames, k.code])).toEqual([[true, 1, 4426]]);
    expect(await holds(older)).toEqual({
      titles: ['From the older page', 'Made after the door closed', 'One', 'Two'],
      compound: false,
    });
    await olderContext.close();

    // ── A page that reads the first layout only, on a device with nothing of the project ──────
    const strangerContext = await browser.newContext();
    await naming(strangerContext, '1');
    const stranger = await strangerContext.newPage();
    const strangerErrors = trackErrors(stranger);
    await stranger.goto(link);
    await expect.poll(() => told(stranger, NEEDS_NEWER)).toBe(1);
    await expect(stranger.locator('.splash__title')).toHaveText('This project is not available');
    expect((await knocks(stranger)).map((k) => [k.opened, k.frames, k.code])).toEqual([[true, 1, 4426]]);
    expect(await stranger.evaluate(() => (window as any).tandem.session.store.isEmpty())).toBe(true);
    await strangerContext.close();

    // ── A page of today joins, gets the compound clip, and the two go on working together ─────
    const todayContext = await browser.newContext();
    await naming(todayContext, 'as built');
    const today = await todayContext.newPage();
    const todayErrors = trackErrors(today);
    await today.goto(link);
    await today.waitForFunction(() => {
      const s = (window as any).tandem?.session;
      return (
        !!s?.player && Object.keys(s.store.get().clips).length === 4 && s.getMeta().status === 'connected'
      );
    });
    expect(await holds(today)).toEqual({ titles: ['After', 'From the older page', 'Two'], compound: true });
    await expect(status(today)).toHaveText('All changes synced');
    await addTitle(today, 1000, 'From today');
    await expect
      .poll(async () => (await holds(page)).titles)
      .toEqual(['After', 'From the older page', 'From today', 'Two']);
    await addTitle(page, 1200, 'And back');
    await expect
      .poll(async () => (await holds(today)).titles)
      .toEqual(['After', 'And back', 'From the older page', 'From today', 'Two']);

    // Neither of them was told anything, and each has had one connection to the project all along.
    for (const p of [page, today]) {
      expect(await told(p, NEEDS_NEWER)).toBe(0);
      expect((await knocks(p)).map((k) => [k.opened, k.code])).toEqual([[true, null]]);
      await expect(status(p)).toHaveText('All changes synced');
    }
    await todayContext.close();
    expect([...errors, ...olderErrors, ...beforeErrors, ...strangerErrors, ...todayErrors]).toEqual([]);
  });
});

test.describe('a page that writes a layout nobody knows into a shared project', () => {
  test('locks nobody out: the project is open to edits again at once, and undo goes on working', async ({
    page,
    browser,
  }) => {
    await naming(page.context(), 'as built');
    const errors = trackErrors(page);
    await newProject(page);
    const meta = await page.evaluate(() => (window as any).tandem.session.getMeta());
    test.skip(!meta.online || !meta.shared, 'collaboration server not reachable');
    await addTitle(page, 0, 'One');
    await addTitle(page, 200, 'Two');
    await expect(status(page)).toHaveText('All changes synced');
    const link: string = await page.evaluate(() => (window as any).tandem.session.inviteLink('editor'));
    const context = await browser.newContext();
    await naming(context, 'as built');
    const guest = await context.newPage();
    const guestErrors = trackErrors(guest);
    await guest.goto(link);
    await expect.poll(async () => (await holds(guest).catch(() => null))?.titles).toEqual(['One', 'Two']);

    // What each page was told of the number, from here on.
    for (const p of [page, guest]) {
      await p.evaluate(() => {
        const meta = (window as any).tandem.session.store.doc.getMap('meta');
        const seen: unknown[] = ((window as any).__schemas = []);
        meta.observe(() => seen.push(meta.get('schema')));
      });
    }
    await guest.evaluate(() => (window as any).tandem.session.store.doc.getMap('meta').set('schema', 999));
    for (const p of [page, guest]) {
      await expect.poll(() => p.evaluate(() => (window as any).__schemas)).toEqual([999, 2]);
      await expect.poll(() => p.evaluate(() => (window as any).tandem.session.canEdit)).toBe(true);
      await expect(p.locator('.work__notice')).toHaveCount(0);
      await expect(status(p)).toHaveText('All changes synced');
    }
    // Everyone goes on, with what they did before to take back.
    await page.evaluate(() => (window as any).tandem.cmd.undo());
    await expect.poll(async () => (await holds(guest)).titles).toEqual(['One']);
    await addTitle(guest, 400, 'Three');
    await expect.poll(async () => (await holds(page)).titles).toEqual(['One', 'Three']);
    expect([...errors, ...guestErrors]).toEqual([]);
    await context.close();
  });
});
