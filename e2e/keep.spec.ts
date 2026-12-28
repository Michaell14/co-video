/**
 * Nothing is lost on this device: what is not stored is said and tried again, two tabs with the same
 * project follow each other, a project that is deleted under an open tab can be kept, what cannot be
 * read is never shown as nothing, and what is under way when somebody leaves is kept or asked about.
 */
import { expect, test, type Browser, type Page } from '@playwright/test';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as joinPath } from 'node:path';
import { dockTab, FIXTURES, importFixtures, newProject, noReloads, trackErrors } from './helpers';
import { cutWire, joins, mendWire, noticed, owner, watchNotices } from './people';

const toast = (page: Page, text: string) => page.locator('.toast', { hasText: text }).last();
const ready = (page: Page) => page.waitForFunction(() => !!(window as any).tandem?.session?.player);
const conn = (page: Page) => page.locator('.topbar .conn');

/** A project that is only on this device, whether or not a server is there. */
async function localProject(page: Page): Promise<string> {
  await noReloads(page);
  await page.context().route('**/api/health', (route) => route.abort());
  await newProject(page);
  return page.evaluate(() => (window as any).tandem.session.id);
}

/** The same browser opens the project in another tab. */
async function secondTab(page: Page): Promise<Page> {
  const other = await page.context().newPage();
  await other.goto(page.url());
  await ready(other);
  return other;
}

/** What the text clips say, in the order they are on the timeline. */
const titles = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    (Object.values((window as any).tandem.session.store.get().clips) as any[])
      .filter((c) => c.text)
      .sort((a, b) => a.start - b.start || (a.text.content < b.text.content ? -1 : 1))
      .map((c) => c.text.content),
  );

const addTitle = (page: Page, content: string): Promise<void> =>
  page.evaluate((content) => void (window as any).tandem.cmd.addText({ content }), content);

/** How each file of the pool stands on this device, as `name:local:unsaved`. */
const files = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const { store, media } = (window as any).tandem.session;
    return (Object.values(store.get().assets) as any[])
      .map((a) => `${a.name}:${media.get(a.id).local ? 'local' : 'away'}:${media.get(a.id).unsaved}`)
      .sort();
  });

/** The colour in the middle of the viewer: what the engine really draws. */
const middle = (page: Page): Promise<number[]> =>
  page.evaluate(() => {
    const { compositor } = (window as any).tandem.session.player;
    const d: Uint8Array = compositor.readPixels();
    const at = 4 * (compositor.width * Math.floor(compositor.height / 2) + Math.floor(compositor.width / 2));
    return Array.from(d.slice(at, at + 3));
  });

/** Put the playhead on the one clip that has a picture of a file. */
const toPicture = (page: Page): Promise<void> =>
  page.evaluate(() => {
    const { session, cmd } = (window as any).tandem;
    const clip = (Object.values(session.store.get().clips) as any[]).find((c) => c.type === 'image');
    cmd.seek(clip.start + 5);
  });

/** What the project list holds, by id. */
const listed = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    JSON.parse(localStorage.getItem('tandem.projects.v1') ?? '[]').map((p: { id: string }) => p.id),
  );

const databases = (page: Page, id: string): Promise<string[]> =>
  page.evaluate(
    async (id) => (await indexedDB.databases()).map((db) => db.name!).filter((name) => name.includes(id)),
    id,
  );

/**
 * Delete the only project there is for good, on the projects page of this tab: a shared one by the entry
 * of its menu, one that is only here from the bin that it goes to first (e2e/bin.spec.ts).
 */
async function deleteAtHome(home: Page, entry?: RegExp): Promise<void> {
  await home
    .locator('.pcard')
    .getByRole('button', { name: /^Options for/ })
    .click();
  await home.getByRole('menuitem', { name: entry ?? 'Delete' }).click();
  if (!entry) {
    await home.getByRole('button', { name: /^Deleted projects/ }).click();
    await home.locator('.bin__row').getByRole('button', { name: 'Delete for good…' }).click();
  }
  await home
    .getByRole('dialog')
    .getByRole('button', { name: /^Delete/ })
    .click();
}

/** Whether the browser would ask now before the page goes. */
const asks = (page: Page): Promise<boolean> =>
  page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));

/** Leave the page or stay on it, as the browser's own question is answered, and note that it was asked. */
function prompts(page: Page): string[] {
  const asked: string[] = [];
  page.on('dialog', (d) => {
    asked.push(d.type());
    void d.accept();
  });
  return asked;
}

test.describe('two tabs with the same project', () => {
  test('show the same, keep their own undo, and have each other’s files', async ({ page }) => {
    const errors = trackErrors(page);
    await localProject(page);
    await addTitle(page, 'One');
    const other = await secondTab(page);
    expect(await titles(other)).toEqual(['One']);

    await page.evaluate(() => (window as any).tandem.cmd.seek(300));
    await addTitle(page, 'Two');
    await expect.poll(() => titles(other)).toEqual(['One', 'Two']);
    await other.evaluate(() => (window as any).tandem.cmd.seek(600));
    await addTitle(other, 'Three');
    await expect.poll(() => titles(page)).toEqual(['One', 'Two', 'Three']);

    // Undo takes back what was done in this tab, and in both.
    await page.evaluate(() => (window as any).tandem.cmd.undo());
    await expect.poll(() => titles(other)).toEqual(['One', 'Three']);
    await other.evaluate(() => (window as any).tandem.cmd.undo());
    await expect.poll(() => titles(page)).toEqual(['One']);
    await other.evaluate(() => (window as any).tandem.cmd.redo());
    await expect.poll(() => titles(page)).toEqual(['One', 'Three']);

    // A file that comes in here is there at once, and plays.
    await importFixtures(page, ['green.png']);
    await expect.poll(() => files(other)).toEqual(['green.png:local:null']);
    await other.evaluate(() => {
      const { session, cmd } = (window as any).tandem;
      cmd.addAsset(Object.values(session.store.get().assets)[0]);
    });
    await toPicture(other);
    await expect.poll(async () => (await middle(other))[1]).toBeGreaterThan(90);
    await toPicture(page);
    await expect.poll(async () => (await middle(page))[1]).toBeGreaterThan(90);

    // A file whose import is taken back in one tab while the other one uses it stays. The tab that
    // hears of it last looks after it, so the one that takes it back is left to have heard everything.
    await page.waitForTimeout(600);
    await page.evaluate(() => (window as any).tandem.cmd.undo());
    await expect(toast(other, '“green.png” was deleted while a clip used it')).toBeVisible();
    await expect.poll(() => files(page)).toEqual(['green.png:local:null']);
    expect(await files(other)).toEqual(['green.png:local:null']);

    // Opening the project a third time tidies nothing away from under the two that have it open.
    await other.evaluate(() => (window as any).tandem.cmd.undo());
    // Until this tab has heard that no clip uses the file any more, it asks before it removes it.
    const used = () =>
      page.evaluate(() =>
        Object.values((window as any).tandem.session.store.get().clips).some((c: any) => c.type === 'image'),
      );
    await expect.poll(used).toBe(false);
    await page.locator('.asset').click();
    await page.keyboard.press('Delete');
    await expect.poll(() => files(other)).toEqual([]);
    const third = await secondTab(page);
    await third.close();
    await page.evaluate(() => (window as any).tandem.cmd.undo());
    await expect.poll(() => files(other)).toEqual(['green.png:local:null']);
    await other.reload();
    await ready(other);
    expect(await files(other)).toEqual(['green.png:local:null']);
    expect(await titles(other)).toEqual(['One', 'Three']);
    expect(errors.filter((e) => !e.includes('net::ERR_FAILED'))).toEqual([]);
  });

  test('know that what goes from under them was taken away in the other', async ({ page }) => {
    await localProject(page);
    await addTitle(page, 'One');
    await page.evaluate(() => (window as any).tandem.cmd.seek(300));
    await addTitle(page, 'Two');
    const other = await secondTab(page);
    await other.locator('.clip', { hasText: 'One' }).click();
    await page.locator('.clip', { hasText: 'One' }).click();
    await page.keyboard.press('Delete');
    await expect(toast(other, 'You removed “One” in another tab.')).toBeVisible();

    await page.evaluate(() => {
      const { session } = (window as any).tandem;
      session.replaceProject({ ...session.store.root(), clips: {} });
    });
    await expect(toast(other, 'You replaced the whole project in another tab.')).toBeVisible();
    expect(await titles(other)).toEqual([]);
    // Nobody else was there, no connection was lost, and there are no versions to look at.
    await expect(other.locator('.toast')).toHaveCount(2);
    await expect(other.locator('.toast button', { hasText: /Versions|Save my copy/ })).toHaveCount(0);
  });

  for (const [how, to] of [
    ['closed', 'about:blank'],
    ['crashed', 'chrome://crash'],
  ])
    test(`a tab goes on with a file that the other one was still saving when it ${how}`, async ({ page }) => {
      await page.addInitScript(() => {
        const real = FileSystemFileHandle.prototype.createWritable;
        FileSystemFileHandle.prototype.createWritable = async function (...args) {
          if ((window as any).__never) await new Promise(() => {});
          return real.apply(this, args);
        };
      });
      await localProject(page);
      const other = await secondTab(page);
      await page.evaluate(() => ((window as any).__never = true));
      await importFixtures(page, ['tone.ogg']);
      await expect(conn(page)).toHaveText('Saving 1 file… 0%');
      await expect.poll(() => files(other)).toEqual(['tone.ogg:local:saving']);
      await expect(conn(other)).toHaveText('Saving 1 file…');
      // One that crashes says nothing to anybody.
      await page.goto(to).catch(() => {});
      await expect.poll(() => files(other)).toEqual(['tone.ogg:local:null']);
      await expect(conn(other)).toHaveText('Saved on this device');
      await other.reload();
      await ready(other);
      expect(await files(other)).toEqual(['tone.ogg:local:null']);
    });
});

test.describe('a project that is deleted while another tab has it open', () => {
  test('is kept by that tab when the person says so, with its files', async ({ page }) => {
    const id = await localProject(page);
    await addTitle(page, 'Worth keeping');
    await importFixtures(page, ['green.png']);
    await expect.poll(() => files(page)).toEqual(['green.png:local:null']);
    const home = await page.context().newPage();
    await home.goto('/#/');
    await deleteAtHome(home);
    await expect(home.locator('.pcard')).toHaveCount(0);

    await expect(page.getByText('This project was deleted from this device')).toBeVisible();
    // No key changes what is not on the screen.
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Delete');
    expect(await titles(page)).toEqual(['Worth keeping']);
    const [file] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Save project file' }).click(),
    ]);
    expect(file.suggestedFilename()).toMatch(/\.tandem$/);

    // With the keyboard alone.
    await page.getByRole('button', { name: 'Keep it' }).focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('.tl')).toBeVisible();
    await expect(home.locator('.pcard')).toHaveCount(1);
    await addTitle(page, 'And more');
    await expect.poll(() => listed(home)).toEqual([id]);
    await page.goto('/#/');
    await expect(page.locator('.home__hero')).toBeVisible();
    await page.waitForTimeout(1500);
    await page.goto(`/#/p/${id}`);
    await ready(page);
    expect((await titles(page)).sort()).toEqual(['And more', 'Worth keeping']);
    expect(await files(page)).toEqual(['green.png:local:null']);
  });

  test('is gone once that tab has left it', async ({ page }) => {
    const id = await localProject(page);
    await addTitle(page, 'Not missed');
    await importFixtures(page, ['green.png']);
    await expect.poll(() => files(page)).toEqual(['green.png:local:null']);
    const other = await secondTab(page);
    const home = await page.context().newPage();
    await home.goto('/#/');
    await deleteAtHome(home);
    for (const tab of [page, other]) await expect(tab.getByText('This project was deleted')).toBeVisible();
    await page.getByRole('button', { name: 'Back to projects' }).click();
    await expect(page.locator('.home__hero')).toBeVisible();
    // The other tab still holds it.
    expect((await databases(home, id)).length).toBe(2);
    await other.close();
    await expect.poll(() => databases(home, id)).toEqual([]);
    expect(await listed(home)).toEqual([]);
  });

  for (const then of ['goes on with it from the server', 'leaves it'])
    test(`leaves nothing on the device when that tab was making a proxy and ${then}`, async ({ page }) => {
      // A slow device: what is written of a proxy is there when the test says so.
      await page.addInitScript(() => {
        const real = FileSystemFileHandle.prototype.createWritable;
        const said = new Promise<void>((go) => ((window as any).__writeOn = go));
        FileSystemFileHandle.prototype.createWritable = async function (...args) {
          const file = await real.apply(this, args);
          if (!this.name.endsWith('.proxy')) return file;
          const write = file.write.bind(file);
          return Object.assign(file, {
            write: async (piece: FileSystemWriteChunkType) => {
              (window as any).__writing = true;
              await said;
              return write(piece);
            },
          });
        };
      });
      const shared = then !== 'leaves it';
      if (shared) {
        await noReloads(page);
        await newProject(page);
        await expect(conn(page)).toHaveText('All changes synced');
      } else await localProject(page);
      await importFixtures(page, ['testsrc.mp4']);
      await page.waitForFunction((shared) => {
        const { store, media } = (window as any).tandem.session;
        const [asset] = Object.values(store.get().assets) as any[];
        return asset && media.get(asset.id).unsaved === null && (asset.uploaded || !shared);
      }, shared);
      const id: string = await page.evaluate(() => {
        const { session } = (window as any).tandem;
        void session.media.buildProxy(Object.keys(session.store.get().assets)[0]);
        return session.id;
      });
      await page.waitForFunction(() => (window as any).__writing);
      const home = await page.context().newPage();
      await home.goto('/#/');
      await deleteAtHome(home, shared ? /^Delete from this device/ : undefined);
      await expect(home.locator('.pcard')).toHaveCount(0);
      if (shared) await expect(page.locator('.tl')).toBeVisible();
      else await page.getByRole('button', { name: 'Back to projects' }).click();
      await page.waitForTimeout(1000);
      await page.evaluate(() => (window as any).__writeOn());
      /** What the device has of the project's files, or null once it has no folder for them any more. */
      const kept = (): Promise<string[] | null> =>
        home.evaluate(async (id) => {
          const app = await (await navigator.storage.getDirectory()).getDirectoryHandle('tandem');
          const folder: any = await app.getDirectoryHandle(id).catch(() => null);
          if (!folder) return null;
          const names: string[] = [];
          for await (const name of folder.keys()) names.push(name);
          return names;
        }, id);
      await expect.poll(kept, { timeout: 10_000 }).toBeNull();
    });

  test('is not put back on the list by a tab that is reloaded, which asks as well', async ({ page }) => {
    const id = await localProject(page);
    await addTitle(page, 'Not decided yet');
    const other = await secondTab(page);
    const home = await page.context().newPage();
    await home.goto('/#/');
    await deleteAtHome(home);
    const question = other.getByText('This project was deleted from this device');
    await expect(question).toBeVisible();
    await other.reload();
    await expect(question).toBeVisible();
    await expect(page.getByText('This project was deleted from this device')).toBeVisible();
    expect(await listed(home)).toEqual([]);
    // Kept in one of them, it is kept in both.
    await other.getByRole('button', { name: 'Keep it' }).click();
    for (const tab of [page, other]) await expect(tab.locator('.tl')).toBeVisible();
    await expect.poll(() => listed(home)).toEqual([id]);
    await addTitle(page, 'Kept');
    await expect.poll(() => titles(other)).toHaveLength(2);
  });

  test('goes on from its server when it has one, and says so while that is out of reach', async ({
    page,
  }) => {
    await noReloads(page);
    await newProject(page);
    await expect(conn(page)).toHaveText('All changes synced');
    const home = await page.context().newPage();
    await home.goto('/#/');
    await deleteAtHome(home, /^Delete from this device/);
    await expect.poll(() => listed(home)).toEqual([]);
    await importFixtures(page, ['green.png']);
    await expect.poll(() => files(page)).toEqual(['green.png:local:failed']);
    await addTitle(page, 'With the server');
    await expect(conn(page)).toHaveText('All changes synced');
    // It was never meant to be stored here, so nobody is told that it could not be.
    await page.waitForTimeout(500);
    expect(await page.locator('.toast', { hasText: 'could not be saved' }).count()).toBe(0);
    await expect(page.locator('.work__notice')).toHaveCount(0);

    await page.context().setOffline(true);
    await page.evaluate(() => {
      for (const { ws } of (window as any).tandem.session.providers) ws?.close();
    });
    const notice = page.getByRole('alert').filter({ hasText: 'This project was deleted from this device' });
    await expect(notice).toBeVisible();
    // The server had everything when it was last there: whoever goes now loses nothing.
    expect(await asks(page)).toBe(false);
    await addTitle(page, 'Nowhere');
    expect(await asks(page)).toBe(true);
    await expect(conn(page)).toHaveText('Not saved on this device');
    await page.getByRole('button', { name: 'All projects' }).click();
    const question = page.getByRole('dialog', { name: 'Leave without your last changes?' });
    await question.getByRole('button', { name: 'Stay' }).click();

    await page.context().setOffline(false);
    await expect(conn(page)).toHaveText('All changes synced', { timeout: 40_000 });
    await expect(notice).toHaveCount(0);
    // The server says what the link is worth whenever the project is connected to anew, and that does
    // not put it back on the list.
    await page.evaluate(() => (window as any).tandem.session.applyRole('owner'));
    expect(await listed(home)).toEqual([]);
    await page.getByRole('button', { name: 'All projects' }).click();
    await expect(page.locator('.home__hero')).toBeVisible();
  });

  test('for everyone is asked about where a tab without a connection has changes that nobody else has', async ({
    browser,
  }) => {
    const { page, leave } = await owner(browser);
    await addTitle(page, 'One');
    await expect(conn(page)).toHaveText('All changes synced');
    await cutWire(page);
    await addTitle(page, 'On a train');
    const home = await page.context().newPage();
    await home.goto('/#/');
    await deleteAtHome(home, /^Delete for everyone/);
    await expect.poll(() => listed(home)).toEqual([]);
    await expect(conn(page)).toHaveText('Not saved on this device', { timeout: 15_000 });

    await mendWire(page);
    await expect(page.getByText('This tab still has all of it')).toBeVisible({ timeout: 40_000 });
    await page.getByRole('button', { name: 'Keep it' }).click();
    await expect(conn(page)).toHaveText('Saved on this device');
    await page.reload();
    await ready(page);
    expect(await titles(page)).toEqual(['On a train', 'One']);
    expect(await listed(home)).toHaveLength(1);
    await leave();
  });

  test('is asked about when its server does not take the link any more, and keeps what is left', async ({
    page,
  }) => {
    await noReloads(page);
    // Sockets to the server fail to open while `__refuse` is set, as when it turns them away.
    await page.addInitScript(() => {
      window.WebSocket = new Proxy(window.WebSocket, {
        construct(target, args) {
          if (!(window as any).__refuse || !String(args[0]).includes('/ws/'))
            return new target(...(args as [string]));
          const dead: any = { readyState: 3, send() {}, close() {} };
          setTimeout(() => dead.onclose?.({ code: 1006 }), 5);
          return dead;
        },
      });
    });
    await newProject(page);
    await addTitle(page, 'Shared until now');
    await importFixtures(page, ['green.png']);
    const uploaded = () =>
      page.waitForFunction(() =>
        (Object.values((window as any).tandem.session.store.get().assets) as any[]).every((a) => a.uploaded),
      );
    await uploaded();
    const id: string = await page.evaluate(() => (window as any).tandem.session.id);
    const home = await page.context().newPage();
    await home.goto('/#/');
    await deleteAtHome(home, /^Delete from this device/);
    await expect.poll(() => files(page)).toEqual(['green.png:away:null']);
    await importFixtures(page, ['tone.ogg']);
    await uploaded();
    // A moment later the server has said that it has this change too.
    await expect.poll(() => asks(page)).toBe(false);

    await page
      .context()
      .route(`**/api/projects/${id}**`, (route) =>
        route.fulfill({ status: 401, json: { error: 'invalid token' } }),
      );
    await page.evaluate(() => {
      (window as any).__refuse = true;
      for (const { ws } of (window as any).tandem.session.providers) ws?.close();
    });
    await expect(page.getByText('This tab still has it, but not all of its media')).toBeVisible({
      timeout: 30_000,
    });
    // The sound is only in the memory of this page now, whatever a server once had.
    expect(await asks(page)).toBe(true);
    await page.getByRole('button', { name: 'Keep it' }).click();
    await expect.poll(() => files(page)).toEqual(['green.png:away:null', 'tone.ogg:local:null']);
    expect(await asks(page)).toBe(false);
    await page.reload();
    await ready(page);
    expect(await titles(page)).toEqual(['Shared until now']);
    expect(await files(page)).toEqual(['green.png:away:null', 'tone.ogg:local:null']);
  });
});

test.describe('a device that does not do its part', () => {
  /**
   * The databases of projects do as `window.__storage` says: `full`, `broken`, open after a while
   * (`slow`) or after a long one (`late`), or open and never come to the end of a write (`stuck`), or
   * take a while over each (`heavy`, with `window.__writing` for one that has begun).
   */
  async function unlucky(page: Page): Promise<void> {
    await page.addInitScript(() => {
      const how = (): string | null => (window as any).__storage ?? sessionStorage.getItem('storage');
      const add = IDBObjectStore.prototype.add;
      IDBObjectStore.prototype.add = function (...args) {
        if (how() === 'full') throw new DOMException('No room.', 'QuotaExceededError');
        return add.apply(this, args as any);
      };
      const begin = IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction = function (stores, mode, options) {
        if (how() === 'heavy' && mode === 'readwrite') {
          const tx = begin.call(this, stores, mode, options);
          (window as any).__writing = true;
          Object.defineProperty(tx, 'oncomplete', {
            set: (fn) => tx.addEventListener('complete', (e) => setTimeout(() => fn.call(tx, e), 700)),
          });
          return tx;
        }
        if (how() !== 'stuck' || mode !== 'readwrite') return begin.call(this, stores, mode, options);
        return { objectStore: () => ({ add: () => ({}), delete: () => ({}) }) } as any;
      };
      const open = IDBFactory.prototype.open;
      IDBFactory.prototype.open = function (name, version) {
        if (!name.startsWith('tandem:') || !['broken', 'slow', 'late'].includes(how() ?? ''))
          return open.call(this, name, version);
        const after = { slow: 2000, late: 7000 }[how()!];
        const request: any = {};
        setTimeout(() => {
          if (!after) {
            request.error = new DOMException('Internal error.', 'UnknownError');
            request.onerror?.();
            return;
          }
          const real = open.call(this, name, version);
          real.onupgradeneeded = (e) => {
            request.result = real.result;
            request.onupgradeneeded?.(e);
          };
          real.onsuccess = (e) => {
            request.result = real.result;
            request.onsuccess?.(e);
          };
        }, after ?? 50);
        return request;
      };
    });
  }

  test('that is full says so until there is room, and then stores everything', async ({ page }) => {
    await unlucky(page);
    const asked = prompts(page);
    await localProject(page);
    await addTitle(page, 'Stored');
    await page.evaluate(() => ((window as any).__storage = 'full'));
    await page.locator('.viewer').first().click();
    await page.evaluate(() => (window as any).tandem.cmd.seek(300));
    await addTitle(page, 'Not stored');
    const notice = page.getByRole('alert').filter({ hasText: 'There is no room left on this device' });
    await expect(notice).toBeVisible();
    await expect(conn(page)).toHaveText('Not saved on this device');
    const [file] = await Promise.all([
      page.waitForEvent('download'),
      notice.getByRole('button', { name: 'Save project file' }).click(),
    ]);
    expect(file.suggestedFilename()).toMatch(/\.tandem$/);

    // Going to the projects would lose it: that is asked, and staying is the answer of Enter.
    await page.getByRole('button', { name: 'All projects' }).click();
    const question = page.getByRole('dialog', { name: 'Leave without your last changes?' });
    await expect(question.getByRole('button', { name: 'Stay' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(question).toHaveCount(0);
    expect(page.url()).toContain('#/p/');
    await expect(page.locator('.tl')).toBeVisible();

    // There is room again: it is stored without anybody doing anything.
    await page.evaluate(() => ((window as any).__storage = null));
    await expect(notice).toHaveCount(0, { timeout: 30_000 });
    await expect(toast(page, 'Your changes are saved on this device again.')).toBeVisible();
    await expect(conn(page)).toHaveText('Saved on this device');
    await page.reload();
    await ready(page);
    expect(asked).toEqual([]);
    expect(await titles(page)).toEqual(['Stored', 'Not stored']);

    // While it is not, the browser asks before the page goes.
    await page.evaluate(() => ((window as any).__storage = 'full'));
    await page.locator('.viewer').first().click();
    await addTitle(page, 'Lost');
    await expect(notice).toBeVisible();
    await page.reload();
    await ready(page);
    expect(asked).toEqual(['beforeunload']);
  });

  test('that was full and is slow says that everything is stored once it is', async ({ page }) => {
    await unlucky(page);
    await localProject(page);
    await page.evaluate(() => ((window as any).__storage = 'full'));
    await page.locator('.viewer').first().click();
    await addTitle(page, 'Not stored');
    const notice = page.locator('.work__notice');
    await expect(notice).toBeVisible();
    // What the page says from here on, in the order in which it is first said.
    await page.evaluate(() => {
      const said: string[] = ((window as any).__said = []);
      const note = (): void => {
        for (const el of document.querySelectorAll('.topbar .conn, .work__notice, .toast')) {
          if (!said.includes(el.textContent!)) said.push(el.textContent!);
        }
      };
      new MutationObserver(note).observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
      });
    });
    // It takes what there is again, and what is done meanwhile only after that.
    await page.evaluate(() => ((window as any).__storage = 'heavy'));
    await page.waitForFunction(() => (window as any).__writing, undefined, { timeout: 30_000 });
    await page.evaluate(() => (window as any).tandem.cmd.addText({ content: 'Meanwhile' }));
    const again = 'Your changes are saved on this device again.';
    await expect(toast(page, again)).toBeVisible();
    await expect(notice).toHaveCount(0);
    await expect(conn(page)).toHaveText('Saved on this device');
    const said: string[] = await page.evaluate(() => (window as any).__said);
    expect(said.slice(said.indexOf('Saving…'))).toEqual(['Saving…', 'Saved on this device', again]);
    await page.reload();
    await ready(page);
    expect(await titles(page)).toEqual(['Meanwhile', 'Not stored']);
  });

  test('leaves it to the server, and does not take a line that died without a word for one', async ({
    browser,
  }) => {
    const { page, errors, leave } = await owner(browser);
    await unlucky(page);
    await page.reload();
    await ready(page);
    await page.evaluate(() => ((window as any).__storage = 'full'));
    await page.locator('.viewer').first().click();
    await addTitle(page, 'With the server');
    const meta = () => page.evaluate(() => (window as any).tandem.session.getMeta());
    await expect.poll(async () => (await meta()).kept).toBe('failed');
    const notice = page.locator('.work__notice');
    await expect(conn(page)).toHaveText('All changes synced');
    await expect(notice).toHaveCount(0);
    expect(await asks(page)).toBe(false);

    // Left right after a change, it waits for the word of the server and asks nothing.
    const url = page.url();
    await page.evaluate(() => {
      (window as any).tandem.cmd.addText({ content: 'A moment before' });
      document.querySelector<HTMLElement>('.topbar__home')!.click();
    });
    await expect(page.locator('.home__hero')).toBeVisible();
    await page.goto(url);
    await ready(page);
    await expect(conn(page)).toHaveText('All changes synced');
    expect(await titles(page)).toEqual(['A moment before', 'With the server']);

    await page.evaluate(() => {
      const said: string[] = ((window as any).__said = []);
      const conn = document.querySelector('.topbar .conn')!;
      const note = (): void => void said.push(conn.textContent!);
      new MutationObserver(note).observe(conn, { subtree: true, childList: true, characterData: true });
    });
    await cutWire(page);
    await page.locator('.viewer').first().click();
    await addTitle(page, 'Nowhere');
    expect(await asks(page)).toBe(true);
    await expect(conn(page)).toHaveText('Syncing…');
    await expect(notice).toBeVisible({ timeout: 10_000 });
    await expect(notice).toContainText('or the server has them');
    await expect(conn(page)).toHaveText('Not saved on this device');
    // As far as the browser can tell, the page is connected all the while.
    expect((await meta()).status).toBe('connected');
    await page.getByRole('button', { name: 'All projects' }).click();
    const question = page.getByRole('dialog', { name: 'Leave without your last changes?' });
    await question.getByRole('button', { name: 'Stay' }).click();
    expect(await asks(page)).toBe(true);
    // Later the line counts as lost. What is said of that promises nothing either.
    await expect.poll(async () => (await meta()).status, { timeout: 40_000 }).not.toBe('connected');
    await expect(toast(page, 'cannot be reached right now.')).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('.toast', { hasText: 'stay on this device' })).toHaveCount(0);
    const said: string[] = await page.evaluate(() => (window as any).__said);
    expect(Array.from(new Set(said))).toEqual(['Syncing…', 'Not saved on this device']);

    await mendWire(page);
    await expect(conn(page)).toHaveText('All changes synced', { timeout: 40_000 });
    await expect(notice).toHaveCount(0);
    expect(await asks(page)).toBe(false);
    // The full device of this test has its own way of saying so.
    expect(errors.filter((e) => !e.includes('No room.'))).toEqual([]);
    await leave();
  });

  test('asks nothing about deleting later when whoever chose that stayed after all', async ({ browser }) => {
    const { page, leave } = await owner(browser);
    await unlucky(page);
    await page.reload();
    await ready(page);
    await expect(conn(page)).toHaveText('All changes synced');
    await page.evaluate(() => ((window as any).__storage = 'full'));
    await cutWire(page);
    await page.locator('.viewer').first().click();
    await addTitle(page, 'Nowhere');
    await expect(conn(page)).toHaveText('Not saved on this device', { timeout: 15_000 });
    await page.getByRole('button', { name: 'Menu', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Delete for everyone…' }).click();
    const question = page.getByRole('dialog', { name: 'Leave without your last changes?' });
    await question.getByRole('button', { name: 'Stay' }).click();
    await expect(question).toHaveCount(0);

    await mendWire(page);
    await expect(conn(page)).toHaveText('All changes synced', { timeout: 40_000 });
    await page.getByRole('button', { name: 'All projects' }).click();
    await expect(page.locator('.pcard')).toHaveCount(1);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await leave();
  });

  test('that is full says what becomes of comments, and promises no copy that it does not take', async ({
    browser,
  }) => {
    const ada = await owner(browser);
    await addTitle(ada.page, 'One');
    const cam = await joins(browser, ada.page, 'Cam', 'commenter');
    const vic = await joins(browser, ada.page, 'Vic', 'viewer');
    const notice = (page: Page) => page.locator('.work__notice');
    for (const { page } of [cam, vic]) {
      await unlucky(page);
      await page.evaluate(() => sessionStorage.setItem('storage', 'full'));
      await page.reload();
      await expect(conn(page)).toHaveText(/^(Comment|View)-only access$/);
    }
    await addTitle(ada.page, 'Two');
    for (const { page } of [cam, vic]) {
      await expect.poll(() => titles(page)).toHaveLength(2);
      await expect
        .poll(() => page.evaluate(() => (window as any).tandem.session.getMeta().kept))
        .toBe('failed');
      // The server has it all.
      await expect(notice(page)).toHaveCount(0);
      expect(await asks(page)).toBe(false);
    }

    const { page } = cam;
    await cutWire(page);
    await page.evaluate(() => {
      const { session } = (window as any).tandem;
      const { id, name, color } = session.getMeta().user;
      session.review.add({ frame: 0, text: 'Nowhere', authorId: id, authorName: name, authorColor: color });
    });
    await expect(notice(page)).toContainText(/our comments (are not saved|cannot be saved)/);
    await expect(notice(page)).toContainText('or the server has them');
    await page.getByRole('button', { name: 'All projects' }).click();
    // A project file would not have them.
    const question = page.getByRole('dialog', { name: 'Leave without your last comments?' });
    await expect(question).not.toContainText('project file');
    await question.getByRole('button', { name: 'Stay' }).click();
    await mendWire(page);
    await expect(notice(page)).toHaveCount(0, { timeout: 40_000 });

    await ada.page.getByRole('button', { name: 'Menu', exact: true }).click();
    await ada.page.getByRole('menuitem', { name: 'Delete for everyone…' }).click();
    await ada.page.getByRole('dialog').getByRole('button', { name: 'Delete for everyone' }).click();
    for (const { page } of [cam, vic]) {
      await expect(toast(page, 'by its owner. Your copy is no longer shared.')).toBeVisible();
      await expect(notice(page)).toBeVisible();
      expect(await asks(page)).toBe(true);
    }
    for (const one of [ada, cam, vic]) await one.leave();
  });

  test('that takes its time still gets what was done right before the project was left', async ({ page }) => {
    await unlucky(page);
    const id = await localProject(page);
    await addTitle(page, 'Stored');
    const home = await page.context().newPage();
    await home.goto('/#/');
    await deleteAtHome(home);
    // Kept after all, its databases are opened anew, and nothing can be stored until they are.
    await page.evaluate(() => ((window as any).__storage = 'slow'));
    await page.getByRole('button', { name: 'Keep it' }).click();
    await expect(page.locator('.tl')).toBeVisible();
    await expect(conn(page)).toHaveText('Saving…');
    await addTitle(page, 'Last');
    await page.getByRole('button', { name: 'All projects' }).click();
    await expect(page.locator('.home__hero')).toBeVisible();
    // Closing the page now would lose it.
    expect(await asks(page)).toBe(true);
    await expect.poll(() => asks(page)).toBe(false);
    await page.goto(`/#/p/${id}`);
    await expect(page.locator('.tl')).toBeVisible();
    expect(await titles(page)).toEqual(['Last', 'Stored']);

    // Where nothing comes of it, that is said on the projects page.
    await page.evaluate(() => ((window as any).__storage = 'stuck'));
    await addTitle(page, 'Lost');
    await page.getByRole('button', { name: 'All projects' }).click();
    await expect(toast(page, 'Your last changes to “Untitled project” could not be saved')).toBeVisible({
      timeout: 15_000,
    });
  });

  test('that stops answering has not saved anything, and nobody waits for it for ever', async ({ page }) => {
    await unlucky(page);
    const id = await localProject(page);
    await addTitle(page, 'Stored');
    await page.waitForTimeout(500);
    await page.evaluate(() => ((window as any).__storage = 'stuck'));
    await addTitle(page, 'Not stored');
    await expect(conn(page)).toHaveText('Saving…');
    await expect(conn(page)).toHaveText('Not saved on this device', { timeout: 15_000 });
    await expect(page.getByRole('alert')).toContainText('Your changes cannot be saved on this device');
    await page.getByRole('button', { name: 'All projects' }).click();
    await page.getByRole('button', { name: 'Leave without them' }).click();
    await page.locator('.starter').first().click();
    await expect(toast(page, 'This device could not store the project.')).toBeVisible({ timeout: 15_000 });
    expect(await listed(page)).toEqual([id]);
  });

  test('that is full loses nothing when another tab puts the project on a server', async ({ page }) => {
    await unlucky(page);
    let isThere = false;
    await noReloads(page);
    await page.context().route('**/api/health', (route) => (isThere ? route.continue() : route.abort()));
    await newProject(page);
    await addTitle(page, 'Stored');
    const other = await secondTab(page);
    await page.evaluate(() => ((window as any).__storage = 'full'));
    await addTitle(page, 'Only in this tab');
    await expect(conn(page)).toHaveText('Not saved on this device');
    const comment = page.getByRole('region', { name: 'Comments', exact: true }).locator('textarea');
    await dockTab(page, 'Comments').click();
    await comment.fill('Half a comment');
    isThere = true;
    await other.evaluate(async () => {
      location.hash = `#/p/${await (window as any).tandem.session.publish()}`;
    });
    // Nobody is asked anything: it goes along, and the server has it.
    await expect(conn(page)).toHaveText('All changes synced', { timeout: 40_000 });
    expect(page.url()).toBe(other.url());
    for (const tab of [page, other])
      await expect.poll(() => titles(tab)).toEqual(['Only in this tab', 'Stored']);
    // What was being written goes along as well.
    if (!(await comment.isVisible())) await dockTab(page, 'Comments').click();
    await expect(comment).toHaveValue('Half a comment');
  });

  for (const by of ['this tab', 'another tab'])
    test(`goes along to a server with the files that are still being read, by ${by}`, async ({ page }) => {
      let isThere = false;
      await noReloads(page);
      await page.context().route('**/api/health', (route) => (isThere ? route.continue() : route.abort()));
      await newProject(page);
      const local = page.url();
      const publisher = by === 'this tab' ? page : await secondTab(page);
      // The picture is read when the test says so, long after the project has gone on its way.
      await page.evaluate(() => {
        const read = window.createImageBitmap.bind(window);
        const said = new Promise<void>((go) => ((window as any).__readOn = go));
        window.createImageBitmap = (async (...args: Parameters<typeof read>) => {
          if (args[0] instanceof File) await said;
          return read(...args);
        }) as typeof window.createImageBitmap;
      });
      await importFixtures(page, ['tone.ogg', 'green.png'], 1);
      isThere = true;
      const published = publisher.evaluate(async () => {
        const id: string = await (window as any).tandem.session.publish();
        location.hash = `#/p/${id}`;
      });
      if (by === 'this tab') {
        await expect(toast(page, 'Still saving imported media on this device.')).toBeVisible();
      } else {
        await published;
        await expect(publisher).not.toHaveURL(local);
      }
      await page.waitForTimeout(500);
      expect(page.url()).toBe(local);
      await page.evaluate(() => (window as any).__readOn());
      await published;
      await expect(page).not.toHaveURL(local);
      for (const tab of new Set([page, publisher])) {
        await expect(conn(tab)).toHaveText('All changes synced', { timeout: 40_000 });
        // Wherever this device has put the picture, the server has it for everybody.
        await expect
          .poll(
            () =>
              tab.evaluate(() =>
                (Object.values((window as any).tandem.session.store.get().assets) as any[])
                  .map((a) => `${a.name}:${a.uploaded}`)
                  .sort(),
              ),
            { timeout: 20_000 },
          )
          .toEqual(['green.png:true', 'tone.ogg:true']);
      }
    });

  test('is not said to have everything where the editor falls over', async ({ page }) => {
    await unlucky(page);
    await localProject(page);
    const crashed = page.getByRole('alert').filter({ hasText: 'Something went wrong' });
    // Something that cannot be drawn, in the layer of the notices.
    const fallOver = () =>
      page.evaluate(async () => {
        const { toast } = await import('/src/ui/core.tsx' as string);
        toast({ not: 'a text' });
      });
    await addTitle(page, 'Stored');
    await expect(conn(page)).toHaveText('Saved on this device');
    await fallOver();
    await expect(crashed).toContainText('Your project is safe');
    await crashed.getByRole('button', { name: 'Reload' }).click();
    await ready(page);
    await page.evaluate(() => ((window as any).__storage = 'full'));
    await addTitle(page, 'Not stored');
    await expect(conn(page)).toHaveText('Not saved on this device');
    await fallOver();
    await expect(crashed).toContainText('Your last changes could not be saved on this device.');
  });

  test('that has no room for a file says that of the file, and takes it once there is', async ({ page }) => {
    await page.addInitScript(() => {
      const real = StorageManager.prototype.estimate;
      StorageManager.prototype.estimate = async function () {
        return (window as any).__noRoom ? { quota: 1000, usage: 1000 } : real.call(this);
      };
    });
    const asked = prompts(page);
    await localProject(page);
    await page.clock.install();
    await page.evaluate(() => ((window as any).__noRoom = true));
    await importFixtures(page, ['green.png']);
    await expect(conn(page)).toHaveText('1 file not saved on this device');
    expect(await files(page)).toEqual(['green.png:local:failed']);
    // The edit is stored, so there is nothing to say of it.
    await expect(page.locator('.work__notice')).toHaveCount(0);
    // What the page would take with it is asked about, and staying keeps it.
    await page.locator('.viewer').first().click();
    expect(await asks(page)).toBe(true);
    await page.evaluate(() => ((window as any).__noRoom = false));
    await page.clock.runFor(61_000);
    await expect(conn(page)).toHaveText('Saved on this device');
    expect(await files(page)).toEqual(['green.png:local:null']);
    await page.reload();
    await ready(page);
    expect(asked).toEqual([]);
    expect(await files(page)).toEqual(['green.png:local:null']);
  });

  test('that has no room for a second copy of the files says so of the new project', async ({ page }) => {
    await page.addInitScript(() => {
      const real = FileSystemFileHandle.prototype.createWritable;
      FileSystemFileHandle.prototype.createWritable = async function (options) {
        if ((window as any).__noRoom) throw new DOMException('No room for this file.', 'QuotaExceededError');
        return real.call(this, options);
      };
    });
    const from = await localProject(page);
    await importFixtures(page, ['green.png', 'tone.ogg']);
    await expect.poll(() => files(page)).toEqual(['green.png:local:null', 'tone.ogg:local:null']);
    await expect(conn(page)).toHaveText('Saved on this device');
    const [saved] = await Promise.all([
      page.waitForEvent('download'),
      page.evaluate(() => (window as any).tandem.cmd.saveProjectFile()),
    ]);
    await page.evaluate(() => ((window as any).__noRoom = true));
    const missing = '2 of its files could not be copied and show as offline. This device may be full.';

    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.evaluate(() => void (window as any).tandem.cmd.openProjectFile()),
    ]);
    await chooser.setFiles(await saved.path());
    await expect(toast(page, `as a new project, but ${missing}`)).toBeVisible();
    await page.waitForFunction((from) => (window as any).tandem?.session?.id !== from, from);
    await ready(page);
    expect(await files(page)).toEqual(['green.png:away:null', 'tone.ogg:away:null']);

    await page.getByRole('button', { name: 'All projects' }).click();
    await page.locator('.pcard').last().click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Duplicate' }).click();
    await expect(toast(page, `Duplicated “Untitled project”, but ${missing}`)).toBeVisible();
  });

  test('that cannot read a project says so, and opens it when it can', async ({ page }) => {
    await unlucky(page);
    const id = await localProject(page);
    await addTitle(page, 'Still there');
    await page.evaluate(() => sessionStorage.setItem('storage', 'broken'));
    await page.reload();
    // Nobody has done anything yet, so nothing is lost by leaving again.
    await expect(page.getByText('Opening project')).toBeVisible();
    await page.waitForTimeout(500);
    expect(await asks(page)).toBe(false);
    await expect(page.getByText('This project could not be read from this device')).toBeVisible();
    await expect(page.locator('.tl')).toHaveCount(0);
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByText('This project could not be read from this device')).toBeVisible();
    await page.evaluate(() => sessionStorage.removeItem('storage'));
    // By itself, as soon as the browser hands it over.
    await ready(page);
    await expect(page.locator('.tl')).toBeVisible({ timeout: 30_000 });
    expect(await titles(page)).toEqual(['Still there']);

    // An answer that comes late opens it as well.
    await page.evaluate(() => sessionStorage.setItem('storage', 'late'));
    await page.reload();
    await expect(page.getByText('This project could not be read from this device')).toBeVisible();
    await page.evaluate(() => sessionStorage.removeItem('storage'));
    await expect(page.locator('.tl')).toBeVisible({ timeout: 30_000 });
    expect(await titles(page)).toEqual(['Still there']);
    expect(await listed(page)).toEqual([id]);
  });

  test('raises no alarm while a shared project is being opened, of which the server has all', async ({
    browser,
  }) => {
    const ada = await owner(browser);
    await addTitle(ada.page, 'One');
    const bo = await joins(browser, ada.page, 'Bo');
    const { page } = bo;
    await unlucky(page);
    await page.addInitScript(() => {
      const said = ((window as any).__said = new Set<string>());
      const look = () => {
        said.add(document.querySelector('.topbar .conn')?.textContent ?? '');
        said.add(document.querySelector('.work__notice')?.textContent ?? '');
        requestAnimationFrame(look);
      };
      look();
    });
    for (const how of ['broken', 'full']) {
      await page.evaluate((how) => sessionStorage.setItem('storage', how), how);
      await page.goto('about:blank');
      // Something to store as soon as the page is back.
      await addTitle(ada.page, how);
      await page.goBack();
      await expect(conn(page)).toHaveText('All changes synced', { timeout: 15_000 });
      await expect
        .poll(() => page.evaluate(() => (window as any).tandem.session.getMeta().kept))
        .toBe('failed');
      const said: string[] = await page.evaluate(() => Array.from((window as any).__said));
      expect(said.filter((text) => /not saved|cannot be saved|no room/i.test(text))).toEqual([]);
    }
    await ada.leave();
    await bo.leave();
  });

  test('that cannot read a shared project does not say that it has nothing of it', async ({ browser }) => {
    const ada = await owner(browser);
    await addTitle(ada.page, 'Still there');
    const bo = await joins(browser, ada.page, 'Bo');
    const { page } = bo;
    await expect.poll(() => titles(page)).toEqual(['Still there']);
    await unlucky(page);
    await page.evaluate(() => sessionStorage.setItem('storage', 'broken'));
    await page.route('**/api/**', (route) => route.abort());
    await page.reload();
    const screen = page.locator('.splash');
    await expect(screen).toContainText('It could not be read from this device, and the link', {
      timeout: 15_000,
    });
    await ada.page.getByRole('button', { name: 'Menu', exact: true }).click();
    await ada.page.getByRole('menuitem', { name: 'Delete for everyone…' }).click();
    await ada.page.getByRole('dialog').getByRole('button', { name: 'Delete for everyone' }).click();
    await expect(ada.page.locator('.pcard')).toHaveCount(0);

    // The server has nothing of it any more, and this device has not said yet that it has.
    await page.unroute('**/api/**');
    await page.reload();
    await expect(toast(page, 'was deleted from the collaboration server by its owner.')).toBeVisible({
      timeout: 15_000,
    });
    await expect(screen).toContainText('This project could not be read from this device');
    expect(await listed(page)).toHaveLength(1);
    await page.evaluate(() => sessionStorage.removeItem('storage'));
    await expect(page.locator('.tl')).toBeVisible({ timeout: 30_000 });
    expect(await titles(page)).toEqual(['Still there']);
    await expect(conn(page)).toHaveText('Saved on this device');
    await ada.leave();
    await bo.leave();
  });

  test('that has nothing of a project on the list any more does not show it as an empty one', async ({
    page,
  }) => {
    const id = await localProject(page);
    await addTitle(page, 'Cleared away');
    await page.goto('/#/');
    await expect(page.locator('.pcard')).toHaveCount(1);
    await page.evaluate(async (id) => {
      for (const kind of ['project', 'review'])
        await new Promise<void>((resolve) => {
          const request = indexedDB.deleteDatabase(`tandem:${id}:${kind}`);
          request.onsuccess = request.onerror = () => resolve();
        });
    }, id);
    await page.locator('.pcard__open').click();
    await expect(page.getByText('Nothing of this project is stored on this device')).toBeVisible();
    await expect(page.locator('.tl')).toHaveCount(0);
  });
});

test.describe('leaving while something is under way', () => {
  test('a recording is stopped and kept when the project is left', async ({ page }) => {
    const id = await localProject(page);
    await addTitle(page, 'Said over this');
    await page.evaluate(() => (window as any).tandem.cmd.seek(30));
    await page.keyboard.press('Shift+r');
    await expect(page.locator('.rec')).toBeVisible();
    await page.waitForTimeout(1200);
    await page.getByRole('button', { name: 'All projects' }).click();
    await expect(page.locator('.home__hero')).toBeVisible();
    await expect(toast(page, 'It is on the timeline of “')).toBeVisible();
    await page.goto(`/#/p/${id}`);
    await ready(page);
    const clips = await page.evaluate(() =>
      Object.values((window as any).tandem.session.store.get().clips)
        .filter((c: any) => c.assetId)
        .map((c: any) => [c.name, c.start]),
    );
    expect(clips).toEqual([['Voiceover 1.wav', 30]]);
    // On a busy machine it is still being written.
    await expect.poll(() => files(page)).toEqual(['Voiceover 1.wav:local:null']);
  });

  test('a reload during a recording asks first', async ({ page }) => {
    const asked = prompts(page);
    await localProject(page);
    await page.locator('.viewer').first().click();
    await page.keyboard.press('Shift+r');
    await expect(page.locator('.rec')).toBeVisible();
    await page.reload();
    await ready(page);
    expect(asked).toEqual(['beforeunload']);
  });

  test('an export asks, goes on when the person stays, and ends when they go', async ({ page }) => {
    const asked = prompts(page);
    const id = await localProject(page);
    await importFixtures(page, ['testsrc.mp4']);
    await page.evaluate(() => {
      const { session, cmd } = (window as any).tandem;
      const [asset] = Object.values(session.store.get().assets);
      for (let i = 0; i < 12; i++) {
        cmd.seek(i * 120);
        cmd.addAsset(asset);
      }
    });
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: /Export/ });
    await dialog
      .getByRole('button', { name: /^Export/ })
      .last()
      .click();
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeVisible();
    await expect(dialog.getByRole('progressbar')).toBeVisible();

    await page.goBack();
    const question = page.getByRole('dialog', { name: 'Stop the export?' });
    await expect(question.getByRole('button', { name: 'Keep exporting' })).toBeFocused();
    expect(page.url()).toContain(id);
    await page.keyboard.press('Escape');
    await expect(question).toHaveCount(0);
    await expect(dialog.getByRole('progressbar')).toBeVisible();
    expect(page.url()).toContain(id);

    await page.reload();
    await ready(page);
    expect(asked).toEqual(['beforeunload']);

    await page.getByRole('button', { name: 'Export', exact: true }).click();
    await dialog
      .getByRole('button', { name: /^Export/ })
      .last()
      .click();
    await expect(dialog.getByRole('progressbar')).toBeVisible();
    await page.evaluate(() => (location.hash = '#/'));
    await question.getByRole('button', { name: 'Stop and leave' }).click();
    await expect(page.locator('.home__hero')).toBeVisible();
    await expect(toast(page, 'The export was stopped.')).toBeVisible();
    // Nothing is left that would ask again.
    await page.locator('.home__hero').click();
    await page.reload();
    await expect(page.locator('.home__hero')).toBeVisible();
    expect(asked).toEqual(['beforeunload']);
  });
});

test.describe('files that go away', () => {
  test('one that is changed while it is imported is said to be, and not called saved', async ({ page }) => {
    const folder = mkdtempSync(joinPath(tmpdir(), 'tandem-keep-'));
    try {
      await page.addInitScript(() => {
        const real = FileSystemDirectoryHandle.prototype.getFileHandle;
        FileSystemDirectoryHandle.prototype.getFileHandle = async function (name, options) {
          if (options?.create) await new Promise<void>((go) => ((window as any).__go = go));
          return real.call(this, name, options);
        };
      });
      await localProject(page);
      const path = joinPath(folder, 'shot.png');
      copyFileSync(joinPath(FIXTURES, 'green.png'), path);
      const [chooser] = await Promise.all([
        page.waitForEvent('filechooser'),
        page.evaluate(() => void (window as any).tandem.cmd.importMedia()),
      ]);
      await chooser.setFiles([path]);
      await expect(page.locator('.asset')).toHaveCount(1);
      await page.waitForFunction(() => !!(window as any).__go);
      writeFileSync(path, 'something else');
      await page.evaluate(() => (window as any).__go());
      await expect(toast(page, 'was changed or moved while it was being imported')).toBeVisible();
      await expect.poll(() => files(page)).toEqual(['shot.png:away:null']);
      await page.evaluate(() => {
        const { session, cmd } = (window as any).tandem;
        cmd.seek(0);
        cmd.addAsset(Object.values(session.store.get().assets)[0]);
        cmd.seek(5);
      });
      await expect(page.locator('.viewer__media')).toHaveText(
        'Media offline: shot.png can no longer be read',
      );
      // Its card, its clip and the source monitor say the same of it.
      const lost = 'Media offline: its file can no longer be read. Relink it in the library';
      await expect(page.locator('.asset').getByLabel(lost)).toBeVisible();
      await expect(page.locator('.insp__trouble')).toHaveText(lost);
      await page.locator('.asset').dblclick();
      await expect(page.locator('.source__away')).toHaveText(lost);
      await page.keyboard.press('Escape');
      // Relinked, it is whole again.
      const [again] = await Promise.all([
        page.waitForEvent('filechooser'),
        page.evaluate(
          () =>
            void (window as any).tandem.cmd.replaceMedia(
              Object.keys((window as any).tandem.session.store.get().assets)[0],
            ),
        ),
      ]);
      await page.evaluate(() => delete (window as any).__go);
      await again.setFiles([joinPath(FIXTURES, 'green.png')]);
      await page.waitForFunction(() => !!(window as any).__go);
      await page.evaluate(() => (window as any).__go());
      await expect(page.locator('.viewer__media')).toHaveCount(0);
      await expect.poll(async () => (await middle(page))[1]).toBeGreaterThan(90);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  test('one that goes away or is written to while the last of it is copied', async ({ page }) => {
    const folder = mkdtempSync(joinPath(tmpdir(), 'tandem-keep-'));
    try {
      // Everything has been read, and the device takes its time to finish.
      await page.addInitScript(() => {
        const real = FileSystemFileHandle.prototype.createWritable;
        FileSystemFileHandle.prototype.createWritable = async function (...args) {
          const to = await real.apply(this, args);
          return new WritableStream({
            write: (piece) => to.write(piece as FileSystemWriteChunkType),
            close: async () => {
              await new Promise<void>((go) => ((window as any).__go = go));
              await to.close();
            },
          }) as FileSystemWritableFileStream;
        };
      });
      await localProject(page);
      const importing = async (name: string): Promise<string> => {
        const path = joinPath(folder, name);
        copyFileSync(joinPath(FIXTURES, 'green.png'), path);
        const [chooser] = await Promise.all([
          page.waitForEvent('filechooser'),
          page.evaluate(() => void (window as any).tandem.cmd.importMedia()),
        ]);
        await page.evaluate(() => delete (window as any).__go);
        await chooser.setFiles([path]);
        await page.waitForFunction(() => !!(window as any).__go);
        return path;
      };
      rmSync(await importing('moved.png'));
      await page.evaluate(() => {
        const { session, cmd } = (window as any).tandem;
        cmd.seek(0);
        cmd.addAsset(Object.values(session.store.get().assets)[0]);
        cmd.seek(5);
      });
      await expect(page.locator('.viewer__media')).toContainText('moved.png can no longer be read');
      // The copy is whole all the same.
      await page.evaluate(() => (window as any).__go());
      await expect(page.locator('.viewer__media')).toHaveCount(0);
      await expect(conn(page)).toHaveText('Saved on this device');
      expect(await files(page)).toEqual(['moved.png:local:null']);
      await expect.poll(async () => (await middle(page))[1]).toBeGreaterThan(90);

      writeFileSync(await importing('written.png'), 'something else');
      await page.evaluate(() => (window as any).__go());
      await expect(toast(page, 'so its copy may be damaged. Choose “Replace media…”')).toBeVisible();
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  test('one that the browser cleared away comes back from the server', async ({ page }) => {
    await noReloads(page);
    await newProject(page);
    const { shared } = await page.evaluate(() => (window as any).tandem.session.getMeta());
    test.skip(!shared, 'no collaboration server, or it is not taking new projects');
    await importFixtures(page, ['testsrc.mp4']);
    await page.waitForFunction(() =>
      (Object.values((window as any).tandem.session.store.get().assets) as any[]).every((a) => a.uploaded),
    );
    await page.evaluate(() => {
      const { session, cmd } = (window as any).tandem;
      cmd.seek(0);
      cmd.addAsset(Object.values(session.store.get().assets)[0]);
      cmd.seek(5);
    });
    await expect.poll(async () => Math.max(...(await middle(page)))).toBeGreaterThan(40);
    await page.evaluate(async () => {
      const { session } = (window as any).tandem;
      const root = await navigator.storage.getDirectory();
      const all = await root.getDirectoryHandle('tandem');
      await all.removeEntry(session.id, { recursive: true });
    });
    // Whoever reads it finds out: the picture goes on from the server, and the copy is fetched again.
    await page.evaluate(() => (window as any).tandem.cmd.seek(90));
    await expect.poll(async () => Math.max(...(await middle(page)))).toBeGreaterThan(40);
    await expect(page.locator('.viewer__media')).toHaveCount(0);
    await expect
      .poll(
        () =>
          page.evaluate(async () => {
            const { session } = (window as any).tandem;
            const [id] = Object.keys(session.store.get().assets);
            const loc = await session.exportResolver()(id);
            return loc?.blob ? (await loc.blob.arrayBuffer()).byteLength > 1000 : false;
          }),
        { timeout: 30_000 },
      )
      .toBe(true);
  });

  /** A second person, in a browser of their own. */
  async function guestOf(page: Page, browser: Browser): Promise<Page> {
    const link: string = await page.evaluate(() => (window as any).tandem.session.inviteLink('editor'));
    const guest = await (await browser.newContext()).newPage();
    await guest.goto(link);
    await ready(guest);
    return guest;
  }

  test('one that somebody deletes while somebody else uses it comes back', async ({ page, browser }) => {
    await noReloads(page);
    await newProject(page);
    const { shared } = await page.evaluate(() => (window as any).tandem.session.getMeta());
    test.skip(!shared, 'no collaboration server, or it is not taking new projects');
    await importFixtures(page, ['green.png']);
    await page.waitForFunction(() =>
      (Object.values((window as any).tandem.session.store.get().assets) as any[]).every((a) => a.uploaded),
    );
    const guest = await guestOf(page, browser);
    await expect(guest.locator('.asset')).toHaveCount(1);

    // Neither knows of the other: the guest is without a connection for a moment.
    await guest.context().setOffline(true);
    await guest.evaluate(() => {
      for (const p of (window as any).tandem.session.providers) p.ws?.close();
    });
    await expect(conn(guest)).not.toHaveText('All changes synced');
    await guest.evaluate(() => {
      const { session, cmd } = (window as any).tandem;
      cmd.addAsset(Object.values(session.store.get().assets)[0]);
    });
    // The guest has it in hand in the media pool as well.
    await guest.locator('.asset').first().click();
    await watchNotices(guest);
    await page.locator('.asset').first().click();
    await page.keyboard.press('Delete');
    await expect(page.locator('.asset')).toHaveCount(0);
    await guest.context().setOffline(false);
    for (const person of [page, guest]) {
      await expect(person.locator('.asset')).toHaveCount(1, { timeout: 40_000 });
      await expect(person.locator('.clip')).toHaveCount(1);
    }
    await expect(guest.locator('.clip')).not.toContainText('Offline');
    // What became of it is said once, and not that it was removed as well.
    await expect.poll(() => noticed(guest, 'so it is back in the library')).toHaveLength(1);
    expect(await noticed(guest, 'removed')).toEqual([]);
    await guest.context().close();
  });
});
