import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { readdirSync } from 'node:fs';
import { join as joinPath } from 'node:path';
import { importFixtures, newProject, noReloads } from './helpers';
import {
  addTitle,
  connected,
  connectTo,
  freePort,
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
  shared,
  startServer,
  startStranger,
  startTunnel,
  titles,
  tokenIn,
  type OwnServer,
} from './own-servers';

/**
 * Sharing from one's own computer when things go wrong: a tab that is closed halfway, a device
 * that is full, two tabs that do the same or the opposite, an answer that comes too late. Whatever
 * the order, no work is lost, no link is lost, and no server is shown a link that is not its own.
 */
putAwayAfterEach();

/** A project of the hosted editor with two files and a title, ready to be shared from `server`. */
async function readyToShare(
  browser: Browser,
  server: OwnServer,
): Promise<{ page: Page; context: BrowserContext; old: string }> {
  const { page, context } = await person(browser);
  await connectTo(page, server);
  await newHostedProject(page);
  await importFixtures(page, ['testsrc.mp4', 'green.png']);
  await addTitle(page, 'One');
  await settled(page);
  return { page, context, old: await idOf(page) };
}

const publish = (page: Page): Promise<string> =>
  page.evaluate(() => (window as any).tandem.session.publish());

/** Open a project of the list, on a new page or on the one that is there. */
async function open(page: Page, id: string): Promise<void> {
  await page.goto(`${HOSTED}#/p/${id}`);
  await page.waitForFunction((id) => (window as any).tandem?.session?.id === id, id);
  await ready(page);
}

/** Have the databases of every project but `id` take nothing, as those of a full disk do. */
const fillUpFor = (page: Page, id: string): Promise<void> =>
  page.evaluate((id) => {
    const { add } = IDBObjectStore.prototype;
    IDBObjectStore.prototype.add = function (...given: [any]) {
      const request = add.apply(this, given);
      if (!this.transaction.db.name.includes(id)) this.transaction.abort();
      return request;
    };
  }, id);

test('a project whose tab is closed while it is being published is whole at the next start', async ({
  browser,
}) => {
  const server = await startServer();
  const { page, context, old } = await readyToShare(browser, server);
  await page.evaluate(() => {
    const files = FileSystemFileHandle.prototype as any;
    const { move } = files;
    let moved = 0;
    files.move = function (...to: unknown[]) {
      if (moved++ === 0) return move.apply(this, to);
      (window as any).__halfway = true;
      return new Promise(() => {});
    };
    void (window as any).tandem.session.publish();
  });
  await page.waitForFunction(() => (window as any).__halfway);
  await page.close();

  const again = await context.newPage();
  await again.goto(HOSTED);
  await expect.poll(async () => (await list(again)).length).toBe(1);
  const [{ id, token }] = await list(again);
  expect(id).not.toBe(old);
  expect(token).toBeTruthy();
  await open(again, id);
  expect(await titles(again)).toEqual(['One']);
  expect(await kept(again)).toEqual([true, true]);
});

test('a device with no room to store it anew shares nothing, and keeps the project as it was', async ({
  browser,
}) => {
  const server = await startServer();
  const { page, old } = await readyToShare(browser, server);
  await fillUpFor(page, old);
  const said = await publish(page).catch((err: Error) => err.message);
  expect(said).toContain('Is there room left on it? Nothing was changed.');
  expect(await list(page)).toEqual([expect.objectContaining({ id: old, token: null })]);
  expect(await page.evaluate(() => localStorage.getItem('tandem.moved.v1'))).toBeNull();
  // Nor is an empty project left behind on the server.
  await expect.poll(() => liveProjects(server)).toEqual([]);
  // (The databases of a new page have room again.)
  await page.goto('about:blank');
  await open(page, old);
  expect(await titles(page)).toEqual(['One']);
  expect(await kept(page)).toEqual([true, true]);
});

/** The projects a server has anything of. It may take one away while they are looked at. */
const liveProjects = (server: OwnServer): string[] => {
  const all = joinPath(server.dataDir, 'projects');
  const holds = (name: string): boolean => {
    try {
      return readdirSync(joinPath(all, name)).length > 0;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw err;
    }
  };
  return readdirSync(all, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && holds(entry.name))
    .map((entry) => entry.name);
};

test('two presses share one project, with what is changed while it is under way', async ({ browser }) => {
  const server = await startServer();
  const { page, old } = await readyToShare(browser, server);
  const ids = await page.evaluate(async () => {
    const files = FileSystemFileHandle.prototype as any;
    const { move } = files;
    files.move = async function (...to: unknown[]) {
      await new Promise((r) => setTimeout(r, 700));
      return move.apply(this, to);
    };
    const { session, cmd } = (window as any).tandem;
    // The documents have been copied by then, and the files are on their way.
    setTimeout(() => cmd.addText({ content: 'Late' }), 900);
    const ids = await Promise.all([session.publish(), session.publish()]);
    location.hash = `#/p/${ids[0]}`;
    return ids;
  });
  expect(ids[0]).not.toBe(old);
  expect(ids[1]).toBe(ids[0]);
  await page.waitForFunction((id) => (window as any).tandem?.session?.id === id, ids[0]);
  await connected(page);
  expect(await titles(page)).toEqual(['Late', 'One']);
  expect((await list(page)).map((p) => p.id)).toEqual([ids[0]]);
  expect(liveProjects(server)).toEqual([ids[0]]);
});

test('two tabs that share a project at the same moment share one', async ({ browser }) => {
  const server = await startServer();
  const { page, context, old } = await readyToShare(browser, server);
  const other = await context.newPage();
  await open(other, old);
  const third = await context.newPage();
  await open(third, old);
  // What the server says to the first of them takes a while.
  let asked = false;
  await page.route(`${server.address}/api/projects`, async (route) => {
    asked = true;
    await new Promise((r) => setTimeout(r, 1500));
    await route.continue();
  });
  const first = publish(page);
  await expect.poll(() => asked).toBe(true);
  const second = publish(other);
  // Pressed there as well, and then left before it was that tab's turn.
  await third.evaluate(() => {
    void (window as any).tandem.session.publish();
    location.hash = '#/';
  });
  const [here, there] = await Promise.all([first, second]);
  expect(here).not.toBe(old);
  expect(there).toBe(here);
  await page.evaluate((id) => void (location.hash = `#/p/${id}`), here);
  for (const tab of [page, other]) {
    await tab.waitForFunction((id) => (window as any).tandem?.session?.id === id, here);
    await connected(tab);
    expect(await titles(tab)).toEqual(['One']);
    expect(await kept(tab)).toEqual([true, true]);
  }
  await expect(third.locator('.starter').first()).toBeAttached();
  await settled(page);
  expect((await list(page)).map((p) => p.id)).toEqual([here]);
  expect(liveProjects(server)).toEqual([here]);
});

test('the old project stays whole while the list with the new one cannot be stored', async ({ browser }) => {
  const server = await startServer();
  const { page, old } = await readyToShare(browser, server);
  await page.evaluate(() => {
    const { setItem } = Storage.prototype;
    Storage.prototype.setItem = function (key: string, value: string) {
      if (key === 'tandem.projects.v1') throw new DOMException('full', 'QuotaExceededError');
      setItem.call(this, key, value);
    };
  });
  const id = await publish(page);
  await page.evaluate((id) => void (location.hash = `#/p/${id}`), id);
  await page.waitForFunction((id) => (window as any).tandem?.session?.id === id, id);
  await connected(page);
  expect(await kept(page)).toEqual([true, true]);

  // All this device knows after a reload is the project under its old id.
  await page.goto('about:blank');
  await page.goto(HOSTED);
  await expect(page.locator('.starter').first()).toBeAttached();
  expect((await list(page)).map((p) => p.id)).toEqual([old]);
  await open(page, old);
  expect(await titles(page)).toEqual(['One']);
  expect(await kept(page)).toEqual([true, true]);
});

test('a host stays on their own computer while the way in from outside comes and goes', async ({
  browser,
}) => {
  const outside = await freePort();
  const server = await startServer(undefined, undefined, `http://localhost:${outside}`);
  let tunnel = await startTunnel(outside, server.port);
  const owner = await shared(browser, server);
  const id = await idOf(owner);
  const link = await invite(owner);
  expect(link).toContain(`&s=${encodeURIComponent(tunnel.address)}&v=${server.id}`);
  const { page: friend } = await person(browser);
  await friend.goto(link);
  await connected(friend);
  expect((await list(friend))[0]).toMatchObject({ server: tunnel.address, serverId: server.id });

  // The host follows the link they sent, and is not led out of the house and in again.
  const wentOut: string[] = [];
  owner.on('request', (r) => r.url().startsWith(tunnel.address) && wentOut.push(r.url()));
  await owner.goto(link);
  await connected(owner);
  await expect.poll(() => hash(owner)).toBe(`#/p/${id}`);
  expect((await list(owner))[0]).toMatchObject({ role: 'owner', server: server.address });

  // The tunnel falls down. The host works on, and the friend does as well, for themselves.
  await tunnel.stop();
  await friend.waitForFunction(() => (window as any).tandem.session.getMeta().status !== 'connected');
  await addTitle(friend, 'Meanwhile, out there');
  await addTitle(owner, 'Meanwhile, at home');
  expect((await meta(owner)).status).toBe('connected');
  await friend.waitForFunction(() => (window as any).tandem.session.getMeta().away === 'silent');
  tunnel = await startTunnel(outside, server.port);
  for (const page of [owner, friend])
    await expect
      .poll(() => titles(page), { timeout: 40_000 })
      .toEqual(['First', 'Meanwhile, at home', 'Meanwhile, out there']);
  expect(wentOut).toEqual([]);
});

test('no server is asked with the link of another', async ({ browser }) => {
  const server = await startServer();
  const owner = await shared(browser, server);
  const { page: friend, context } = await person(browser);
  const link = await invite(owner);
  await friend.goto(link);
  await connected(friend);
  const id = await idOf(friend);
  const secret = 'c2VjcmV0.b3RoZXI';
  const sent: string[] = [];
  friend.on('request', (r) => {
    if (JSON.stringify([r.url(), r.headers()]).includes(secret)) sent.push(r.url());
  });

  // A link says which server its key is for, also when the address in it is of no use.
  await friend.goto(`${HOSTED}#/p/${id}?t=${secret}&s=http://192.168.0.7:8787&v=${'x'.repeat(22)}`);
  await connected(friend);
  await expect(
    friend.locator('.toast', { hasText: 'leads to another computer than the one this project' }),
  ).toBeVisible();
  await expect.poll(() => hash(friend)).toBe(`#/p/${id}`);
  expect(sent).toEqual([]);

  // Another tab goes over to another server while a dialog of this one asks for what the first has.
  const stranger = await startStranger();
  await friend.evaluate(() => (window as any).tandem.ui.setState({ dialog: 'versions' }));
  await expect(friend.getByRole('dialog', { name: 'Version history' })).toBeVisible();
  const other = await context.newPage();
  await other.goto(HOSTED);
  await other.evaluate(
    ([secret, server, serverId]) => {
      const [entry] = JSON.parse(localStorage.getItem('tandem.projects.v1')!);
      localStorage.setItem(
        'tandem.projects.v1',
        JSON.stringify([{ ...entry, token: secret, server, serverId }]),
      );
    },
    [secret, stranger.address, stranger.id],
  );
  await expect.poll(() => sent.length).toBeGreaterThan(0);
  await friend.waitForTimeout(1500);
  expect(sent.filter((url) => !url.replace(/^ws/, 'http').startsWith(stranger.address))).toEqual([]);
});

test('a project that was deleted from the device does not come back by a link that was being made', async ({
  browser,
}) => {
  const server = await startServer();
  const owner = await shared(browser, server);
  // Longer ago than the moment in which a new entry is put back (`registry.insist`).
  await owner.waitForTimeout(2200);
  const other = await owner.context().newPage();
  await other.goto(HOSTED);
  let go = (): void => {};
  const held = new Promise<void>((r) => (go = r));
  let asked = false;
  await owner.route('**/invites', async (route) => {
    asked = true;
    await held;
    await route.continue();
  });
  const made = invite(owner);
  await expect.poll(() => asked).toBe(true);
  await other.evaluate(() => localStorage.setItem('tandem.projects.v1', '[]'));
  await owner.waitForTimeout(300);
  go();
  expect(await made).toContain('?t=');
  await owner.waitForTimeout(1800);
  expect(await list(owner)).toEqual([]);
});

test('of two links that two tabs follow at once the better one is kept', async ({ browser }) => {
  const server = await startServer();
  const owner = await shared(browser, server);
  const [edit, view] = [await invite(owner, 'editor'), await invite(owner, 'viewer')];
  const { page, context } = await person(browser);
  let go = (): void => {};
  const held = new Promise<void>((r) => (go = r));
  let asked = false;
  await page.route(`${server.address}/api/projects/*`, async (route) => {
    asked = true;
    await held;
    await route.continue();
  });
  await page.goto(view);
  await expect.poll(() => asked).toBe(true);
  const other = await context.newPage();
  await other.goto(edit);
  await connected(other);
  // Only now does the server say what the lesser link is worth.
  go();
  await connected(page);
  await expect.poll(async () => (await meta(page)).role).toBe('editor');
  await page.waitForTimeout(500);
  expect((await list(page))[0]).toMatchObject({ role: 'editor', token: tokenIn(edit) });
  expect((await meta(other)).role).toBe('editor');
});

test('a no to the link that was used before does not cost the one that took its place', async ({
  browser,
}) => {
  const server = await startServer();
  const owner = await shared(browser, server);
  const [edit, view] = [await invite(owner, 'editor'), await invite(owner, 'viewer')];
  const { page, context } = await person(browser);
  await page.goto(view);
  await connected(page);
  let go = (): void => {};
  const held = new Promise<void>((r) => (go = r));
  let asked = false;
  await page.route(`${server.address}/api/projects/*`, async (route) => {
    if (route.request().headers()['authorization'] !== `Bearer ${tokenIn(view)}`) return route.continue();
    asked = true;
    await held;
    await route.fulfill({
      status: 401,
      headers: { 'Access-Control-Allow-Origin': '*' },
      json: { error: 'this link was taken back' },
    });
  });
  // What a room does that is turned away a few times: it has the server asked why.
  await page.evaluate(() => void (window as any).tandem.session.whyRefused('project'));
  await expect.poll(() => asked).toBe(true);
  const other = await context.newPage();
  await other.goto(edit);
  await connected(other);
  await expect.poll(async () => (await meta(page)).role).toBe('editor');
  await connected(page);
  go();
  await page.waitForTimeout(1500);
  expect(await meta(page)).toMatchObject({ shared: true, role: 'editor', status: 'connected' });
  expect((await list(page))[0]).toMatchObject({ role: 'editor', token: tokenIn(edit) });
});

test('contact with a server that has moved does not hang on its old address', async ({ browser }) => {
  const outside = await freePort();
  const server = await startServer(undefined, undefined, `http://localhost:${outside}`);
  const tunnel = await startTunnel(outside, server.port);
  const owner = await shared(browser, server);
  const { page, context } = await person(browser);
  await page.goto(await invite(owner));
  await connected(page);
  const contact = async (): Promise<boolean> => (await meta(page)).contact;
  const lose = (): Promise<void> => page.evaluate(() => (window as any).tandem.session.server.lose());
  const asked: string[] = [];
  page.on('request', (r) => r.url().endsWith('/api/identity') && asked.push(new URL(r.url()).origin));

  // Something goes wrong while the rooms are open, and nobody says there who they are.
  await page.route(`${tunnel.address}/api/identity`, (route) => route.abort());
  await lose();
  await expect.poll(contact).toBe(false);
  // Asked at once, and after one and two seconds. The next time is four seconds later.
  await expect.poll(() => asked.length).toBe(3);
  // Meanwhile another tab has reached the server at another address.
  const other = await context.newPage();
  await other.goto(HOSTED);
  await other.evaluate((server) => {
    const [entry] = JSON.parse(localStorage.getItem('tandem.projects.v1')!);
    localStorage.setItem('tandem.projects.v1', JSON.stringify([{ ...entry, server }]));
  }, server.address);
  await expect
    .poll(() => page.evaluate(() => (window as any).tandem.session.server?.base))
    .toBe(server.address);
  await connected(page);
  expect(await contact()).toBe(true);
  await page.waitForTimeout(5000);
  expect(asked.filter((origin) => origin === tunnel.address)).toHaveLength(3);
  // The same goes wrong there, and is over as soon as that server has answered.
  await lose();
  await expect.poll(contact, { timeout: 5000 }).toBe(true);
});

test('an error page in front of a server does not have everything asked for again without a pause', async ({
  browser,
}) => {
  const server = await startServer();
  const { page: owner } = await readyToShare(browser, server);
  await owner.evaluate(() => {
    const { session, cmd } = (window as any).tandem;
    for (const asset of Object.values(session.store.get().assets)) cmd.addAsset(asset);
  });
  await settled(owner);
  const id = await publish(owner);
  await owner.evaluate((id) => void (location.hash = `#/p/${id}`), id);
  await connected(owner);
  await owner.waitForFunction(() =>
    (Object.values((window as any).tandem.session.store.get().assets) as any[]).every((a) => a.uploaded),
  );
  const { page: friend } = await person(browser);
  let questions = 0;
  let files = 0;
  friend.on('request', (r) => {
    if (r.url().endsWith('/api/identity')) questions++;
  });
  await friend.route('**/api/projects/*/media/*', async (route) => {
    files++;
    await route.fulfill({
      status: 502,
      contentType: 'text/html',
      headers: { 'Access-Control-Allow-Origin': '*' },
      body: '<h1>Bad gateway</h1>',
    });
  });
  await friend.goto(await invite(owner));
  await connected(friend);
  await expect.poll(() => files).toBeGreaterThan(0);
  await friend.waitForTimeout(6000);
  // At once, and then after one, two and four seconds. Without a pause it is hundreds.
  expect(questions).toBeLessThan(12);
  expect(files).toBeLessThan(40);
  // What does not go through there goes on all the while.
  await addTitle(friend, 'All the same');
  await expect.poll(() => titles(owner)).toEqual(['All the same', 'One']);
  await friend.unroute('**/api/projects/*/media/*');
  await expect.poll(() => kept(friend), { timeout: 40_000 }).toEqual([true, true]);
});

test('a copy that is here is joined whole, or not at all', async ({ browser }) => {
  const server = await startServer();
  const owner = await shared(browser, server);
  const id = await idOf(owner);
  const link = await invite(owner);
  const { page: friend } = await person(browser);
  // The friend shares from a computer of their own.
  await connectTo(friend, await startServer());
  await friend.goto(link);
  await connected(friend);
  await importFixtures(friend, ['green.png']);
  await settled(friend);
  await letGo(friend, id);
  await open(friend, id);
  await addTitle(friend, 'Mine');
  await settled(friend);
  const follow = (): Promise<void> =>
    friend.evaluate((hash) => void (location.hash = hash), link.slice(link.indexOf('#')));
  const answer = (button: string): Promise<void> =>
    question(friend).getByRole('button', { name: button }).click();

  // Not joined, it is a project of this device as before, and can be shared from the own computer.
  await follow();
  await answer('Cancel');
  await expect.poll(() => hash(friend)).toBe(`#/p/${id}`);
  await expect.poll(() => meta(friend)).toMatchObject({ shared: false, place: 'ready', online: true });

  // The files of the copy would find room, and its documents do not.
  await fillUpFor(friend, id);
  await follow();
  await answer('Join');
  await expect(friend.locator('.toast', { hasText: 'There is no room on this device' })).toBeVisible();
  expect(await hash(friend)).toBe(`#/p/${id}`);
  expect(await list(friend)).toEqual([expect.objectContaining({ id, token: null })]);
  expect(await titles(owner)).toEqual(['First']);

  // Closed while the copy is being made, the tab still has the link to go on with.
  await friend.goto('about:blank');
  await friend.goto(link);
  await ready(friend);
  await friend.evaluate(() => {
    FileSystemFileHandle.prototype.createWritable = () => {
      (window as any).__halfway = true;
      return new Promise(() => {});
    };
  });
  await answer('Join');
  await friend.waitForFunction(() => (window as any).__halfway);
  expect(await hash(friend)).toContain('?t=');
  await friend.reload();
  await answer('Join');
  await connected(friend);
  await expect.poll(() => titles(owner)).toEqual(['First', 'Mine']);
  expect(await hash(friend)).toBe(`#/p/${id}`);
});

test('a link made at home carries the address other people reach that server at', async ({ page }) => {
  await noReloads(page);
  await newProject(page);
  await connected(page);
  await page.route('**/api/health', async (route) => {
    const answer = await (await route.fetch()).json();
    await route.fulfill({ json: { ...answer, publicUrl: 'https://quiet-lake.example' } });
  });
  // The server is the one the page came from, so the editor has the same path there.
  expect(await invite(page)).toMatch(/^https:\/\/quiet-lake\.example\/#\/p\/[\w-]+\?t=[^&]+$/);
  expect((await list(page))[0]).toMatchObject({ sharedAt: 'https://quiet-lake.example' });
  // A server that does not say one leaves the link as it always was.
  await page.route('**/api/health', async (route) => {
    const { ok, name, version } = await (await route.fetch()).json();
    await route.fulfill({ json: { ok, name, version } });
  });
  expect(new URL(await invite(page)).origin).toBe(new URL(page.url()).origin);
});

test('a pasted link to the hosted editor is asked about before anybody goes there', async ({ page }) => {
  await noReloads(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Join' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Join a project' });
  const field = dialog.getByLabel('Share link');
  const there = `https://editor.example/app/#/p/p1?t=a.b&s=https://quiet-lake.example&v=${'x'.repeat(22)}`;
  const asks = page.getByRole('dialog', { name: /opens at editor\.example/ });

  // The server may be slow to say its address. Whoever has closed the dialog by then is not asked.
  let go = (): void => {};
  const held = new Promise<void>((r) => (go = r));
  await page.route('**/api/health', async (route) => {
    await held;
    await route.continue();
  });
  await page.reload();
  await page.getByRole('button', { name: 'Join' }).first().click();
  await field.fill(there);
  await field.press('Enter');
  await field.press('Enter');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  go();
  await page.waitForTimeout(500);
  await expect(asks).toHaveCount(0);

  await page.getByRole('button', { name: 'Join' }).first().click();
  await field.fill(`Mia: ${there}`);
  await field.press('Enter');
  // The press that asks the question does not answer it.
  await expect(asks).toBeVisible();
  await asks.getByRole('button', { name: 'Cancel' }).click();
  await expect(asks).toHaveCount(0);
  expect(new URL(page.url()).host).not.toBe('editor.example');
  // One for this editor needs no question, and does not wait for anything.
  await field.fill('https://anywhere.example/app/#/p/p1?t=a.b');
  await field.press('Enter');
  await expect.poll(() => page.evaluate(() => location.hash)).toContain('#/p/p1');
});
