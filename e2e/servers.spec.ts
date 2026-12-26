import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { renameSync } from 'node:fs';
import { join as joinPath } from 'node:path';
import { importFixtures, newProject, noReloads } from './helpers';
import {
  addTitle,
  coloursShown,
  connected,
  connectTo,
  expectOnlyQuestions,
  hash,
  HOSTED,
  idOf,
  invite,
  kept,
  letGo,
  list,
  meta,
  newHostedProject,
  person,
  putAwayAfterEach,
  question,
  ready,
  settled,
  shareThis,
  shared,
  startServer,
  startStranger,
  titles,
  tokenIn,
} from './own-servers';

/**
 * The editor without a server of its own, and the servers people run on their computers. The
 * projects in it say which server they are on.
 */
const OTHER_COMPUTER = 'This link leads to another computer than the one this project was shared from.';

putAwayAfterEach();

test.describe('an editor without a server of its own', () => {
  test('a project made alone is shared from a person’s own computer, and a friend sees and hears it', async ({
    browser,
  }) => {
    const server = await startServer();
    const owner = await person(browser);
    await newHostedProject(owner.page);
    await importFixtures(owner.page, ['testsrc.mp4']);
    await owner.page.evaluate(() => {
      const { session, cmd } = (window as any).tandem;
      cmd.seek(0);
      cmd.addAsset(Object.values(session.store.get().assets)[0]);
    });
    const solo = await idOf(owner.page);
    await settled(owner.page);
    // There is nowhere to share it from yet.
    await owner.page.getByRole('button', { name: 'Share', exact: true }).click();
    await expect(owner.page.getByRole('dialog', { name: 'Edit this with friends' })).toContainText(
      'Waiting for your computer.',
    );

    await connectTo(owner.page, server);
    await owner.page.goto(`${HOSTED}#/p/${solo}`);
    await ready(owner.page);
    await owner.page.getByRole('button', { name: 'Share', exact: true }).click();
    await shareThis(owner.page);
    const id = await idOf(owner.page);
    expect(id).not.toBe(solo);
    expect(await list(owner.page)).toEqual([
      expect.objectContaining({ id, role: 'owner', server: server.address, serverId: server.id }),
    ]);
    await owner.page.waitForFunction(() =>
      (Object.values((window as any).tandem.session.store.get().assets) as any[]).every((a) => a.uploaded),
    );

    await owner.page.evaluate(() => (window as any).tandem.session.renameUser('Ada'));
    const link = await invite(owner.page);
    expect(link).toContain(`&s=${encodeURIComponent(server.address)}&v=${server.id}&by=Ada`);
    expect((await list(owner.page))[0].sharedAt).toBe(server.address);

    const friend = await person(browser);
    await friend.page.goto(link);
    await connected(friend.page);
    // Accepted, the key is out of the address.
    expect(await hash(friend.page)).toBe(`#/p/${id}`);
    expect(await list(friend.page)).toEqual([
      expect.objectContaining({ id, role: 'editor', server: server.address, serverId: server.id, by: 'Ada' }),
    ]);
    // The picture, and then the sound: what the meter shows while it plays.
    await expect.poll(() => friend.page.evaluate(coloursShown), { timeout: 30_000 }).toBeGreaterThan(4);
    const loudest = friend.page.evaluate(async () => {
      const { player } = (window as any).tandem.session;
      let level = 0;
      for (let round = 0; round < 6 && level < 0.01; round++) {
        player.seek(0);
        player.play();
        const until = performance.now() + 2500;
        while (performance.now() < until && level < 0.01) {
          level = Math.max(level, ...player.levels().master);
          await new Promise((r) => setTimeout(r, 30));
        }
      }
      player.pause();
      return level;
    });
    expect(await loudest).toBeGreaterThan(0.01);

    // And both work on it.
    await addTitle(friend.page, 'From the friend');
    await expect.poll(() => titles(owner.page)).toEqual(['From the friend']);
    // Asking the server whether it takes a key is a request that it finds fault with (`takesKey`).
    const errors = owner.errors.filter((e) => !e.includes('status of 400'));
    expect([...errors, ...friend.errors]).toEqual([]);
  });

  test('a new address reaches everyone by a new link, and nothing that was made meanwhile is lost', async ({
    browser,
  }) => {
    let server = await startServer();
    const owner = await shared(browser, server);
    const id = await idOf(owner);
    const { page: friend, context } = await person(browser);
    await friend.goto(await invite(owner));
    await connected(friend);
    await settled(friend);
    // The friend has the project open twice.
    const second = await context.newPage();
    await second.goto(`${HOSTED}#/p/${id}`);
    await connected(second);

    // The computer is switched off, and comes back at another address.
    await server.stop();
    await friend.waitForFunction(() => (window as any).tandem.session.getMeta().status !== 'connected');
    await addTitle(friend, 'Made offline');
    await settled(friend);
    server = await startServer(server);

    await connectTo(owner, server);
    expect((await list(owner))[0]).toMatchObject({ id, role: 'owner', server: server.address });
    await owner.goto(`${HOSTED}#/p/${id}`);
    await connected(owner);
    expect(await titles(owner)).toEqual(['First']);
    const link = await invite(owner);
    expect(link).toContain(encodeURIComponent(server.address));

    // Opened in the tab that has the project open, as a link in a chat is.
    await friend.goto(link);
    await connected(friend);
    await expect.poll(() => titles(owner)).toEqual(['First', 'Made offline']);
    await expect.poll(() => hash(friend)).toBe(`#/p/${id}`);
    expect((await list(friend))[0]).toMatchObject({ id, role: 'editor', server: server.address });
    // The other tab goes there without having been told.
    await connected(second);
    await addTitle(second, 'From the other tab');
    await expect.poll(() => titles(owner)).toEqual(['First', 'From the other tab', 'Made offline']);

    // An owner who tries the link they sent stays the owner.
    await owner.goto(link);
    await expect.poll(() => hash(owner)).toBe(`#/p/${id}`);
    await connected(owner);
    expect((await meta(owner)).role).toBe('owner');
    expect((await list(owner))[0]).toMatchObject({ role: 'owner' });
  });

  test('a link of another day opens what is on one’s own computer in a browser that never had it', async ({
    browser,
  }) => {
    let server = await startServer();
    const owner = await shared(browser, server);
    const id = await idOf(owner);
    const link = await invite(owner);
    await server.stop();

    // Another browser, or the same one with its data cleared: it knows the computer and no project.
    server = await startServer(server);
    const { page } = await person(browser);
    await connectTo(page, server);
    expect(link).not.toContain(encodeURIComponent(server.address));
    await page.goto(link);
    await connected(page);
    expect(await titles(page)).toEqual(['First']);
    expect(await hash(page)).toBe(`#/p/${id}`);
    expect(await list(page)).toEqual([
      expect.objectContaining({ id, role: 'editor', server: server.address, serverId: server.id }),
    ]);
  });

  test('a link to somebody else’s server for a project that is here gets nothing and changes nothing', async ({
    browser,
  }) => {
    const server = await startServer();
    const owner = await shared(browser, server);
    const { page: friend } = await person(browser);
    const link = await invite(owner);
    await friend.goto(link);
    await connected(friend);
    const id = await idOf(friend);
    const token = tokenIn(link);

    // Not even the right server gets somebody who may edit to throw their copy away, nor gives
    // them a role there is no such thing as.
    await friend.evaluate(() => {
      const { session } = (window as any).tandem;
      (window as any).__before = session;
      session.onControl('project', { type: 'readonly', role: 'editor' });
      session.onControl('project', { type: 'role', role: 'admin' });
    });
    await friend.waitForTimeout(1500);
    // Opened again from what the server has, it would look the same.
    expect(await friend.evaluate(() => (window as any).tandem.session === (window as any).__before)).toBe(
      true,
    );
    expect(await meta(friend)).toMatchObject({ role: 'editor', status: 'connected' });
    expect(await titles(friend)).toEqual(['First']);
    const before = await list(friend);

    // A fellow guest knows the project and the key, and has a server that says yes to everybody.
    const guest = await startStranger();
    const at = (s: string, v: string): string =>
      `${HOSTED}#/p/${id}?t=${encodeURIComponent(token)}&s=${encodeURIComponent(s)}&v=${v}`;
    await friend.goto(at(guest.address, guest.id));
    await expect(friend.locator('.toast', { hasText: OTHER_COMPUTER })).toBeVisible();
    await connected(friend);
    expect(await hash(friend)).toBe(`#/p/${id}`);
    expect(guest.heard).toEqual([]);

    // One who says it is the server the project is on, at another address, is asked to show it.
    await server.stop();
    await friend.goto(at(guest.address, server.id));
    await expect.poll(() => guest.heard.length).toBeGreaterThan(0);
    await friend.waitForFunction(() => (window as any).tandem?.session?.getMeta().away === 'other');
    // That says nothing about the link: it stays where it is until its server can be asked.
    expect(await hash(friend)).toContain('?t=');
    await addTitle(friend, 'Meanwhile');
    await friend.waitForTimeout(3000);
    expectOnlyQuestions(guest, token, 'Meanwhile', id);
    expect((await list(friend)).map(({ token, server, serverId }) => ({ token, server, serverId }))).toEqual(
      before.map(({ token, server, serverId }) => ({ token, server, serverId })),
    );

    await startServer(server, server.port);
    await friend.evaluate(() => window.dispatchEvent(new Event('online')));
    await connected(friend);
    await expect.poll(() => titles(owner), { timeout: 40_000 }).toEqual(['First', 'Meanwhile']);
    expectOnlyQuestions(guest, token, 'Meanwhile', id);
  });

  test('whoever takes over the address of a server is told no key, in no request', async ({ browser }) => {
    const server = await startServer();
    const { page: owner } = await person(browser);
    await connectTo(owner, server);
    await newHostedProject(owner);
    await importFixtures(owner, ['testsrc.mp4']);
    await owner.evaluate(() => {
      const { session, cmd } = (window as any).tandem;
      cmd.addAsset(Object.values(session.store.get().assets)[0]);
    });
    await owner.getByRole('button', { name: 'Share', exact: true }).click();
    await shareThis(owner);
    await owner.waitForFunction(() =>
      (Object.values((window as any).tandem.session.store.get().assets) as any[]).every((a) => a.uploaded),
    );
    const link = await invite(owner);
    const { page: friend } = await person(browser);
    await friend.goto(link);
    await connected(friend);
    const secrets = [tokenIn(link), (await list(owner))[0].token, server.key];

    await server.stop();
    const stranger = await startStranger(server.port);
    // An open connection is what says that the server is still there, and a page hears a moment late
    // that it has closed. What is asked for in that moment nobody can hold back; see ARCHITECTURE.md.
    for (const page of [owner, friend])
      await expect.poll(async () => (await meta(page)).status, { intervals: [20] }).not.toBe('connected');
    // Everything that asks the server for something: the rooms, the transfers, the engine, the dialogs.
    for (const page of [owner, friend]) {
      await page.evaluate(() => {
        const { session } = (window as any).tandem;
        window.dispatchEvent(new Event('online'));
        for (const id of Object.keys(session.store.get().assets)) {
          session.retryTransfer(id);
          session.refreshMedia(id);
        }
        session.player.seek(5);
        void session.server.versions(session.id, session.token).catch(() => {});
        void session.inviteLink('viewer').catch(() => {});
      });
    }
    await importFixtures(owner, ['tone.ogg']);
    await expect.poll(() => stranger.heard.length).toBeGreaterThan(1);
    await owner.waitForTimeout(4000);
    // A page that is opened afresh knows no more than what is stored.
    await friend.reload();
    await ready(friend);
    await owner.goto(HOSTED);
    await owner.reload();
    await owner.waitForTimeout(2000);
    expectOnlyQuestions(stranger, ...secrets);
    expect(await meta(friend)).toMatchObject({ shared: true, role: 'editor', online: false, away: 'other' });

    // The server itself is back at its address, and everything goes on.
    await stranger.stop();
    await startServer(server, server.port);
    await friend.evaluate(() => window.dispatchEvent(new Event('online')));
    await connected(friend);
  });

  test('a server that takes no connection is asked who it is before every attempt', async ({ browser }) => {
    const server = await startServer();
    const { page } = await person(browser);
    await connectTo(page, server);
    await newHostedProject(page);
    await page.getByRole('button', { name: 'Share', exact: true }).click();
    await shareThis(page);
    await connected(page);

    // From now on it answers every request, and no connection opens: as on its last way out.
    await page.evaluate(() => {
      const Real = window.WebSocket;
      window.WebSocket = class extends Real {
        constructor() {
          super('ws://localhost:9/');
        }
      } as typeof WebSocket;
    });
    await server.stop();
    await startServer(server, server.port);
    let questions = 0;
    page.on('response', (res) => {
      if (res.url().endsWith('/api/identity') && res.status() === 200) questions++;
    });
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    // It would be believed for ten seconds after one answer.
    await expect.poll(() => questions, { timeout: 9000 }).toBeGreaterThan(2);
  });

  test('a file that is only on the server is out of reach as soon as somebody else could be there', async ({
    browser,
  }) => {
    const server = await startServer();
    const { page: owner } = await person(browser);
    await connectTo(owner, server);
    await newHostedProject(owner);
    await importFixtures(owner, ['testsrc.mp4']);
    await owner.evaluate(() => {
      const { session, cmd } = (window as any).tandem;
      cmd.addAsset(Object.values(session.store.get().assets)[0]);
    });
    await owner.getByRole('button', { name: 'Share', exact: true }).click();
    await shareThis(owner);
    await owner.waitForFunction(() =>
      (Object.values((window as any).tandem.session.store.get().assets) as any[]).every((a) => a.uploaded),
    );

    // A device that keeps no files: whatever is shown is read from the server, piece by piece.
    const { page: friend, context } = await person(browser);
    await context.addInitScript(() => {
      StorageManager.prototype.getDirectory = () => Promise.reject(new DOMException('no', 'SecurityError'));
    });
    const link = await invite(owner);
    await friend.goto(link);
    await connected(friend);
    await expect.poll(() => friend.evaluate(coloursShown), { timeout: 30_000 }).toBeGreaterThan(4);
    await friend.evaluate(() => {
      const { session, ui } = (window as any).tandem;
      ui.setState({ sourceAsset: Object.keys(session.store.get().assets)[0] });
    });
    const player = friend.locator('.source__screen[data-ready]');
    await expect(player).toBeVisible();

    await server.stop();
    const stranger = await startStranger(server.port);
    await expect
      .poll(() => friend.evaluate(() => (window as any).tandem.session.getMeta().contact))
      .toBe(false);
    await friend.evaluate(() => {
      const { session, ui } = (window as any).tandem;
      window.dispatchEvent(new Event('online'));
      for (const id of Object.keys(session.store.get().assets)) session.refreshMedia(id);
      session.player.seek(20);
      // Opened again, and with nothing kept of it, it has nothing to show, and no address to try.
      const { sourceAsset } = ui.getState();
      ui.setState({ sourceAsset: null });
      session.getMeta().monitor.releaseFiles();
      setTimeout(() => ui.setState({ sourceAsset }), 200);
    });
    await expect.poll(() => stranger.heard.length).toBeGreaterThan(0);
    // An export waits for the file, and does not leave a gap where it belongs. It has the address,
    // and with it the one way to ask there: by whoever makes sure who it is first.
    const asked = await friend.evaluate(async () => {
      const { session } = (window as any).tandem;
      const [id] = Object.keys(session.store.get().assets);
      const { url, fetch } = await session.exportResolver()(id);
      const said = await fetch(url).then(
        () => 'sent',
        (err: Error) => err.name,
      );
      return { url, said, preview: await session.media.resolver(() => true)(id) };
    });
    expect(asked).toEqual({ url: expect.stringContaining('?t='), said: 'NotReached', preview: null });
    await friend.waitForTimeout(3000);
    expectOnlyQuestions(stranger, tokenIn(link));
    await expect(player).toHaveCount(0);

    await stranger.stop();
    await startServer(server, server.port);
    await friend.evaluate(() => window.dispatchEvent(new Event('online')));
    await connected(friend);
    await expect(player).toBeVisible();
  });

  test('a project that is here and was never shared is joined only when the person agrees', async ({
    browser,
  }) => {
    const server = await startServer();
    const owner = await shared(browser, server);
    const id = await idOf(owner);
    const link = await invite(owner);
    const { page: friend } = await person(browser);
    await friend.goto(link);
    await connected(friend);
    await importFixtures(friend, ['green.png']);
    await settled(friend);
    // They let go of the link, and what is left is a project of their own.
    await letGo(friend, id);
    await friend.goto(`${HOSTED}#/p/${id}`);
    await ready(friend);
    await addTitle(friend, 'Mine');
    await settled(friend);

    const stranger = await startStranger();
    const elsewhere = link.replace(/&s=.*$/, `&s=${encodeURIComponent(stranger.address)}&v=${stranger.id}`);
    await friend.goto(elsewhere);
    await expect(question(friend)).toContainText('merged with your copy');
    // The question goes when the project does. (Without a new page, which would take it along anyway.)
    await friend.evaluate(() => (location.hash = '#/'));
    await expect(friend.locator('.starter').first()).toBeAttached();
    await expect(question(friend)).toHaveCount(0);
    await friend.goto(elsewhere);
    await expect(question(friend)).toContainText('merged with your copy');
    await question(friend).getByRole('button', { name: 'Cancel' }).click();
    await expect.poll(() => hash(friend)).toBe(`#/p/${id}`);
    await friend.waitForTimeout(2500);
    expectOnlyQuestions(stranger, tokenIn(link), 'Mine');
    expect(await list(friend)).toEqual([expect.objectContaining({ id, token: null })]);

    // A device with no room for the copy joins nothing.
    await friend.evaluate(() => {
      const { prototype } = FileSystemFileHandle;
      const { createWritable } = prototype;
      prototype.createWritable = () => Promise.reject(new DOMException('full', 'QuotaExceededError'));
      (window as any).__room = () => (prototype.createWritable = createWritable);
    });
    await friend.goto(link);
    await question(friend).getByRole('button', { name: 'Join' }).click();
    await expect(friend.locator('.toast', { hasText: 'There is no room on this device' })).toBeVisible();
    expect(await list(friend)).toEqual([expect.objectContaining({ id, token: null })]);
    expect(await titles(owner)).toEqual(['First']);
    await friend.evaluate(() => (window as any).__room());

    // The same link again is the same question again.
    await friend.goto(link);
    await question(friend).getByRole('button', { name: 'Join' }).click();
    await connected(friend);
    await expect.poll(() => titles(owner)).toEqual(['First', 'Mine']);
    // The copy as it was is there, whole.
    const copy = (await list(friend)).find((p) => p.id !== id)!;
    expect(copy).toMatchObject({ token: null, name: expect.stringMatching(/ \(before joining\)$/) });
    await friend.goto(`${HOSTED}#/p/${copy.id}`);
    await friend.waitForFunction((id) => (window as any).tandem?.session?.id === id, copy.id);
    await ready(friend);
    expect(await titles(friend)).toEqual(['First', 'Mine']);
    expect(await kept(friend)).toEqual([true]);
  });

  test('a link its server refused is kept with the server, and is good again wherever that turns up', async ({
    browser,
  }) => {
    const server = await startServer();
    const owner = await shared(browser, server);
    const id = await idOf(owner);
    const { page: friend } = await person(browser);
    await friend.goto(await invite(owner));
    await connected(friend);
    await settled(friend);
    const aside = (): Promise<Record<string, any> | undefined> =>
      friend.evaluate((id) => JSON.parse(localStorage.getItem('tandem.links-aside.v1') ?? '{}')[id], id);

    // The computer has lost sight of the disk the project is on.
    await server.stop();
    const project = joinPath(server.dataDir, 'projects', id);
    renameSync(project, `${project}-away`);
    const empty = await startServer(server, server.port);
    await friend.evaluate(() => window.dispatchEvent(new Event('online')));
    await friend.waitForFunction(() => (window as any).tandem.session.getMeta().refusedLink === 'editor');
    expect(await aside()).toMatchObject({ role: 'editor', server: server.address, serverId: server.id });
    const [entry] = await list(friend);
    expect(entry).toMatchObject({ id, token: null });
    expect(Object.keys(entry)).not.toEqual(expect.arrayContaining(['server']));

    // Back again, at another address. Whoever was in the project is not asked whether to join it.
    await empty.stop();
    renameSync(`${project}-away`, project);
    const back = await startServer(server);
    await connectTo(owner, back);
    await owner.goto(`${HOSTED}#/p/${id}`);
    // The owner's link was refused in the same way, and is offered again from the Share dialog.
    await ready(owner);
    if (!(await meta(owner)).shared) {
      expect(await owner.evaluate(() => (window as any).tandem.session.retryLink())).toBe('accepted');
    }
    await connected(owner);
    await friend.goto(await invite(owner));
    await connected(friend);
    expect((await list(friend))[0]).toMatchObject({ id, role: 'editor', server: back.address });
    expect(await aside()).toBeUndefined();
    expect(await list(friend)).toHaveLength(1);
  });

  test('a link that does not say whose computer it is about is said to be incomplete, at once', async ({
    browser,
  }) => {
    const server = await startServer();
    const owner = await shared(browser, server);
    const link = await invite(owner);
    const { page } = await person(browser);
    await page.goto(link.replace(/&s=.*$/, ''));
    await expect(page.getByText('This link is not complete')).toBeVisible();
    await expect(page.getByText('Still trying')).toHaveCount(0);
    expect(await list(page)).toEqual([]);
    // Where the project is known, its server is the one to ask.
    await page.goto(link);
    await connected(page);
    await page.goto((await invite(owner)).replace(/&s=.*$/, ''));
    await connected(page);
    await expect.poll(() => hash(page)).toBe(`#/p/${await idOf(owner)}`);

    // Over plain HTTP nobody can be recognised, so nobody is asked.
    const { page: plain, context } = await person(browser);
    await context.addInitScript(() => delete (Crypto.prototype as any).subtle);
    await plain.goto(link);
    await expect(plain.getByText('can only be opened on a page that came over HTTPS')).toBeVisible();
    expect(await hash(plain)).toContain('?t=');
  });

  test('a project that is published in one tab goes on under its new id in every other', async ({
    browser,
  }) => {
    const server = await startServer();
    const { page, context } = await person(browser);
    await connectTo(page, server);
    await newHostedProject(page);
    await publishedInTwoTabs(page, context, HOSTED);
  });
});

test('a project that is published to the server of the editor is followed by other tabs, too', async ({
  page,
}) => {
  await noReloads(page);
  // Made while the server was away, and published once it is back.
  await page.route('**/api/health', (route) => route.abort());
  await newProject(page);
  await page.unroute('**/api/health');
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.waitForFunction(() => (window as any).tandem.session.getMeta().place === 'ready');
  await publishedInTwoTabs(page, page.context(), '/');
});

/** Publish the project of `page` while another tab has it open, too, and has made changes of its own. */
async function publishedInTwoTabs(page: Page, context: BrowserContext, home: string): Promise<void> {
  const old = await idOf(page);
  await addTitle(page, 'One');
  await importFixtures(page, ['green.png']);
  await settled(page);
  const other = await context.newPage();
  await other.goto(`${home}#/p/${old}`);
  await ready(other);
  expect(await titles(other)).toEqual(['One']);
  await addTitle(other, 'Two');
  // The last change is made when the project has been copied already, and before this tab hears of it.
  await other.evaluate((old) => {
    const late = (): void => {
      if (!localStorage.getItem('tandem.moved.v1')?.includes(old)) return;
      window.removeEventListener('storage', late, true);
      (window as any).tandem.cmd.addText({ content: 'Two, late' });
    };
    window.addEventListener('storage', late, true);
  }, old);

  await page.bringToFront();
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  await page.getByRole('button', { name: /^(Publish and share|Share this project)$/ }).click();
  await page.waitForFunction((old) => (window as any).tandem?.session?.id !== old, old);
  await connected(page);
  const id = await idOf(page);

  await other.waitForFunction((id) => (window as any).tandem?.session?.id === id, id);
  await connected(other);
  expect(await hash(other)).toBe(`#/p/${id}`);
  for (const tab of [page, other]) await expect.poll(() => titles(tab)).toEqual(['One', 'Two', 'Two, late']);
  // Of the old project nothing is left: not on the list, not on the device, and no note about it.
  const left = (): Promise<unknown> =>
    page.evaluate(async (old) => {
      const root = await navigator.storage.getDirectory();
      const media: string[] = [];
      for await (const name of ((await root.getDirectoryHandle('tandem')) as any).keys()) media.push(name);
      return {
        list: JSON.parse(localStorage.getItem('tandem.projects.v1')!).map((p: any) => p.id),
        moved: localStorage.getItem('tandem.moved.v1'),
        databases: (await indexedDB.databases()).filter((d) => d.name!.includes(old)).length,
        media: media.filter((name) => name === old),
      };
    }, old);
  // (The note stays for ten seconds, for tabs that are slow to hear of it.)
  await expect.poll(left, { timeout: 30_000 }).toEqual({ list: [id], moved: null, databases: 0, media: [] });
  await page.waitForTimeout(2500);
  expect(await left()).toEqual({ list: [id], moved: null, databases: 0, media: [] });
}
