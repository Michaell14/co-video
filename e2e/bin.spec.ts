/**
 * “Deleted projects”, the bin at the foot of the home screen: a project that is only on this device can
 * be brought back whole for thirty days after somebody deleted it, and nothing takes it away earlier
 * but the person, or a device without room, which says so.
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { importFixtures, newProject, noReloads, trackErrors } from './helpers';

const DAY = 24 * 60 * 60_000;
const LIST = 'tandem.projects.v1';

const toast = (page: Page, text: string) => page.locator('.toast', { hasText: text }).last();
const ready = (page: Page) => page.waitForFunction(() => !!(window as any).tandem?.session?.player);
const card = (page: Page, name: string) => page.locator('.pcard', { hasText: name });
const head = (page: Page) => page.getByRole('button', { name: /^Deleted projects/ });
const row = (page: Page, name: string) => page.locator('.bin__row', { hasText: name });

/** A project that is only on this device, with a title and a file, that has a name. Its id. */
async function localProject(page: Page, name: string): Promise<string> {
  await noReloads(page);
  await page.context().route('**/api/health', (route) => route.abort());
  await page.goto('/');
  // A phone is told first that Tandem works on a computer.
  const anyway = page.getByRole('button', { name: 'Look around anyway' });
  await expect(page.locator('.starter').first().or(anyway)).toBeVisible();
  if (await anyway.isVisible()) await anyway.click();
  await page.locator('.starter').first().click();
  await ready(page);
  await page.evaluate((name) => {
    const { cmd } = (window as any).tandem;
    cmd.renameProject(name);
    cmd.addText({ content: `Title of ${name}` });
  }, name);
  await importFixtures(page, ['green.png']);
  await page.waitForFunction(() => {
    const { store, media } = (window as any).tandem.session;
    const [asset] = Object.values(store.get().assets) as any[];
    return asset && media.get(asset.id).unsaved === null;
  });
  await expect(page.locator('.topbar .conn')).toHaveText('Saved on this device');
  // The list has its name a moment later.
  await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), LIST)).toContain(`"${name}"`);
  return page.evaluate(() => (window as any).tandem.session.id);
}

/** What the open project holds: its titles, and its files as far as they are on this device. */
const holds = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const { store, media } = (window as any).tandem.session;
    const { clips, assets } = store.get();
    return [
      ...(Object.values(clips) as any[]).filter((c) => c.text).map((c) => c.text.content),
      ...(Object.values(assets) as any[]).map((a) => `${a.name}:${media.get(a.id).local}`),
    ].sort();
  });

/** What is left of a project on the device: its databases, and whether it has a folder of files. */
const left = (page: Page, id: string): Promise<string[]> =>
  page.evaluate(async (id) => {
    const names = (await indexedDB.databases()).map((db) => db.name!).filter((name) => name.includes(id));
    const app: any = await (
      await navigator.storage.getDirectory()
    )
      .getDirectoryHandle('tandem')
      .catch(() => null);
    const folder = await app?.getDirectoryHandle(id).catch(() => null);
    return [...names.sort(), ...(folder ? ['files'] : [])];
  }, id);
const whole = (id: string): string[] => [`tandem:${id}:project`, `tandem:${id}:review`, 'files'];

async function remove(page: Page, name: string): Promise<void> {
  await card(page, name)
    .getByRole('button', { name: /^Options for/ })
    .click();
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
}
async function goHome(page: Page): Promise<void> {
  await page.goto('/#/');
  await expect(page.locator('.home__hero')).toBeVisible();
}
/** Press Tab until `target` has the keyboard, as somebody does who cannot point at it. */
async function tabTo(page: Page, target: Locator): Promise<void> {
  for (let i = 0; i < 60; i++) {
    if (await target.evaluate((el) => el === document.activeElement).catch(() => false)) return;
    await page.keyboard.press('Tab');
  }
  await expect(target).toBeFocused();
}

test('a deleted project is brought back whole, and stays away once it is deleted for good', async ({
  page,
}) => {
  const errors = trackErrors(page);
  const id = await localProject(page, 'Holiday');
  await goHome(page);
  await expect(head(page)).toHaveCount(0);

  // Nothing is asked: it can be taken back, here at once.
  await remove(page, 'Holiday');
  await expect(card(page, 'Holiday')).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await toast(page, '“Holiday” is in “Deleted projects” now.').getByRole('button', { name: 'Undo' }).click();
  await expect(card(page, 'Holiday')).toHaveCount(1);
  await expect(head(page)).toHaveCount(0);

  // And here after the notice has gone, on another day.
  await remove(page, 'Holiday');
  await page.reload();
  await expect(card(page, 'Holiday')).toHaveCount(0);
  await expect(head(page)).toContainText('1');
  await head(page).click();
  await expect(row(page, 'Holiday')).toContainText(/Deleted just now · 30 days left · Under 1 MB/);
  expect(await left(page, id)).toEqual(whole(id));
  await row(page, 'Holiday').getByRole('button', { name: 'Bring back' }).click();
  await expect(card(page, 'Holiday')).toHaveCount(1);
  await toast(page, '“Holiday” is back among your projects.').getByRole('button', { name: 'Open' }).click();
  await ready(page);
  expect(await holds(page)).toEqual(['Title of Holiday', 'green.png:true']);

  await goHome(page);
  await remove(page, 'Holiday');
  await head(page).click();
  const question = page.getByRole('dialog', { name: 'Delete “Holiday” for good?' });
  await row(page, 'Holiday').getByRole('button', { name: 'Delete for good…' }).click();
  await expect(question).toContainText('It exists nowhere else, so this cannot be undone.');
  await question.getByRole('button', { name: 'Cancel' }).click();
  expect(await left(page, id)).toEqual(whole(id));
  await row(page, 'Holiday').getByRole('button', { name: 'Delete for good…' }).click();
  await question.getByRole('button', { name: 'Delete for good' }).click();
  await expect(head(page)).toHaveCount(0);
  await expect.poll(() => left(page, id)).toEqual([]);
  // The server that is not there is no fault.
  expect(errors.filter((e) => !e.includes('Failed to load resource'))).toEqual([]);
});

test('the bin is used with the keyboard alone, from the editor on', async ({ page }) => {
  await localProject(page, 'First');
  const second = await localProject(page, 'Second');
  await goHome(page);

  await tabTo(page, card(page, 'First').getByRole('button', { name: /^Options for/ }));
  await page.keyboard.press('Enter');
  await page.keyboard.press('End');
  await expect(page.getByRole('menuitem', { name: 'Delete', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(card(page, 'First')).toHaveCount(0);
  // The keyboard is with the project that took its place.
  await expect(card(page, 'Second').locator('.pcard__open')).toBeFocused();

  // From another project, by the command.
  await tabTo(page, card(page, 'Second').locator('.pcard__open'));
  await page.keyboard.press('Enter');
  await ready(page);
  await page.keyboard.press('Control+k');
  await page.keyboard.type('trash');
  await expect(page.getByRole('option').first()).toContainText('Deleted projects');
  await page.keyboard.press('Enter');
  await expect(head(page)).toBeFocused();
  await expect(head(page)).toHaveAttribute('aria-expanded', 'true');
  await expect(head(page)).toBeInViewport();
  await tabTo(page, row(page, 'First').getByRole('button', { name: 'Bring back' }));
  await page.keyboard.press('Enter');
  await expect(card(page, 'First')).toHaveCount(1);
  // The bin is empty and gone: the keyboard is with the projects, not nowhere.
  await expect(head(page)).toHaveCount(0);
  expect(await page.evaluate(() => document.activeElement?.className)).toContain('pcard__open');

  // Both go, and one after the other for good: the keyboard goes on in the next row.
  for (const name of ['First', 'Second']) {
    await tabTo(page, card(page, name).getByRole('button', { name: /^Options for/ }));
    await page.keyboard.press('Enter');
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
  }
  await tabTo(page, head(page));
  if ((await head(page).getAttribute('aria-expanded')) === 'false') await page.keyboard.press('Enter');
  await tabTo(page, row(page, 'Second').getByRole('button', { name: 'Delete for good…' }));
  await page.keyboard.press('Enter');
  await tabTo(page, page.getByRole('dialog').getByRole('button', { name: 'Delete for good' }));
  await page.keyboard.press('Enter');
  await expect(page.locator('.bin__row')).toHaveCount(1);
  await expect(row(page, 'First').getByRole('button', { name: 'Delete for good…' })).toBeFocused();
  await expect.poll(() => left(page, second)).toEqual([]);
});

test('all of them are deleted for good at once, and nothing else is', async ({ page }) => {
  const ids: string[] = [];
  for (const name of ['One', 'Two', 'Three']) ids.push(await localProject(page, name));
  await goHome(page);
  for (const name of ['One', 'Two']) await remove(page, name);
  await head(page).click();
  await page.getByRole('button', { name: 'Delete all for good…' }).click();
  await page
    .getByRole('dialog', { name: 'Delete all 2 projects for good?' })
    .getByRole('button', { name: 'Delete for good' })
    .click();
  await expect(head(page)).toHaveCount(0);
  for (const id of ids.slice(0, 2)) await expect.poll(() => left(page, id)).toEqual([]);
  expect(await left(page, ids[2])).toEqual(whole(ids[2]));
  await expect(card(page, 'Three')).toHaveCount(1);
});

test('of a project whose link was refused it does not say that it exists nowhere else', async ({ page }) => {
  const id = await localProject(page, 'Refused');
  // The link is kept aside, as the session leaves it after a refusal: the project is a local one for now.
  await page.evaluate(
    (id) =>
      localStorage.setItem(
        'tandem.links-aside.v1',
        JSON.stringify({ [id]: { token: 'a.b', role: 'editor', refusedAt: Date.now() } }),
      ),
    id,
  );
  await goHome(page);
  await page.reload();
  await remove(page, 'Refused');
  await head(page).click();
  const asked = page.getByRole('dialog', { name: 'Delete “Refused” for good?' });
  for (const press of ['Delete for good…', 'Delete all for good…']) {
    await page.getByRole('button', { name: press }).click();
    await expect(asked).toContainText('and so is any link that was refused. This cannot be undone.');
    await asked.getByRole('button', { name: 'Cancel' }).click();
  }
  // And brought back it still has the way to its server.
  await row(page, 'Refused').getByRole('button', { name: 'Bring back' }).click();
  await expect(card(page, 'Refused').locator('.pcard__refused')).toContainText('Link refused');
});

test('a project that is deleted while another tab works on it has that tab’s last changes', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (...args) {
      if ((window as any).__full) throw new DOMException('No room.', 'QuotaExceededError');
      return add.apply(this, args as any);
    };
  });
  const id = await localProject(page, 'Busy');
  const home = await page.context().newPage();
  await goHome(home);
  // A change that the device does not take, and then the deletion.
  await page.evaluate(() => {
    (window as any).__full = true;
    (window as any).tandem.cmd.addText({ content: 'At the last moment' });
  });
  await expect(page.locator('.topbar .conn')).toHaveText('Not saved on this device');
  await remove(home, 'Busy');
  await expect(page.getByText('This project is in “Deleted projects”')).toBeVisible();
  const only = page.getByText('only this tab has it, until you leave');
  await expect(only).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save project file' })).toBeVisible();
  // There is room again.
  await page.evaluate(() => ((window as any).__full = false));
  await expect(only).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'Save project file' })).toHaveCount(0);
  await page.close();
  await home.reload();
  await head(home).click();
  await row(home, 'Busy').getByRole('button', { name: 'Bring back' }).click();
  await home.goto(`/#/p/${id}`);
  await ready(home);
  expect(await holds(home)).toEqual(['At the last moment', 'Title of Busy', 'green.png:true']);
});

test('the address of a deleted project does not put it back, but offers to', async ({ page }) => {
  const id = await localProject(page, 'Bookmarked');
  await goHome(page);
  await remove(page, 'Bookmarked');
  await expect(card(page, 'Bookmarked')).toHaveCount(0);
  const again = await page.context().newPage();
  await again.goto(`/#/p/${id}`);
  await expect(again.getByText('This project is in “Deleted projects”')).toBeVisible();
  await expect(again.getByText('It can be brought back for another 30 days.')).toBeVisible();
  await again.getByRole('button', { name: 'Back to projects' }).click();
  await expect(head(again)).toContainText('1');
  await expect(card(again, 'Bookmarked')).toHaveCount(0);

  await again.goto(`/#/p/${id}`);
  await again.getByRole('button', { name: 'Bring back' }).click();
  await expect(again.locator('.tl')).toBeVisible();
  expect(await holds(again)).toEqual(['Title of Bookmarked', 'green.png:true']);
  // The other tab sees it at once.
  await expect(card(page, 'Bookmarked')).toHaveCount(1);
  await expect(head(page)).toHaveCount(0);
});

test('after thirty days it goes, but not at the first look, nor by a clock that was wrong', async ({
  page,
}) => {
  const id = await localProject(page, 'Old');
  const young = await localProject(page, 'Young');
  await goHome(page);
  for (const name of ['Old', 'Young']) await remove(page, name);
  /** Move the day on which it was deleted, and start the editor again. */
  const startWith = async (change: Record<string, number>): Promise<void> => {
    await page.evaluate(
      ([key, id, change]) => {
        const all = JSON.parse(localStorage.getItem(key)!);
        Object.assign(
          all.find((p: any) => p.id === id),
          change,
        );
        localStorage.setItem(key, JSON.stringify(all));
      },
      [LIST, id, change] as const,
    );
    await page.reload();
    await expect(page.locator('.home__hero')).toBeVisible();
    await page.waitForTimeout(1500);
  };
  const past = Date.now() - 31 * DAY;
  await startWith({ binnedAt: past, updatedAt: past });
  await head(page).click();
  await expect(row(page, 'Old')).toContainText('1 day left');
  expect(await left(page, id)).toEqual(whole(id));
  await startWith({ dueAt: Date.now() - DAY - 1000 });
  await expect(row(page, 'Old')).toHaveCount(0);
  await expect.poll(() => left(page, id)).toEqual([]);
  expect(await left(page, young)).toEqual(whole(young));
});

test('a device without room gives up the bin for what is being made, and says so', async ({ page }) => {
  const gone = await localProject(page, 'Given up');
  await goHome(page);
  await remove(page, 'Given up');
  await expect(head(page)).toContainText('1');
  // Nothing fits any more for as long as the deleted project is there.
  await page.context().addInitScript((id) => {
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (...args) {
      if ((localStorage.getItem('tandem.projects.v1') ?? '').includes(id))
        throw new DOMException('No room.', 'QuotaExceededError');
      return add.apply(this, args as any);
    };
  }, gone);
  await page.reload();
  await localProject(page, 'New work');
  await expect(
    toast(
      page,
      'There was no room left on this device, so “Given up” was deleted for good from “Deleted projects”.',
    ),
  ).toBeVisible();
  await expect(page.locator('.topbar .conn')).toHaveText('Saved on this device');
  await expect.poll(() => left(page, gone)).toEqual([]);
  await page.reload();
  await ready(page);
  expect(await holds(page)).toEqual(['Title of New work', 'green.png:true']);
});

test('a project that a server has is deleted as ever, with the question and for good', async ({ page }) => {
  await noReloads(page);
  await newProject(page);
  await expect(page.locator('.topbar .conn')).toHaveText('All changes synced');
  await goHome(page);
  await page
    .locator('.pcard')
    .getByRole('button', { name: /^Options for/ })
    .click();
  await expect(page.getByRole('menuitem', { name: 'Delete', exact: true })).toHaveCount(0);
  await page.getByRole('menuitem', { name: 'Delete from this device…' }).click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /^Delete/ })
    .click();
  await expect(page.locator('.pcard')).toHaveCount(0);
  await expect(head(page)).toHaveCount(0);
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true });

  test('a finger brings a project back, and every button is large enough for it', async ({ page }) => {
    await localProject(page, 'A long name that does not fit into one line of a phone');
    await goHome(page);
    await page.getByRole('button', { name: /^Options for/ }).tap();
    await page.getByRole('menuitem', { name: 'Delete', exact: true }).tap();
    await head(page).tap();
    const buttons = page.locator('.bin button');
    for (const button of await buttons.all()) {
      const { height } = (await button.boundingBox())!;
      const name = await button.innerText();
      expect(height, name).toBeGreaterThanOrEqual(44);
    }
    // Nothing is wider than the screen.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.locator('.bin__row').getByRole('button', { name: 'Bring back' }).tap();
    await expect(page.locator('.pcard')).toHaveCount(1);
    await expect(head(page)).toHaveCount(0);
  });
});
