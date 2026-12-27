/**
 * The first steps: what is shown to somebody who has never been here, and the guide. This suite is
 * the one that starts without having been through them (see `onboarded` in run.ts).
 *
 * The guide is read here and followed to the letter. A sentence that names a control is looked for
 * in the guide first (`says`), and then the control is used the way it says. Whoever changes the
 * sentence or the control finds out which one no longer fits.
 */
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  chooserOnKey,
  clips,
  dockTab,
  FIXTURES,
  importFixtures,
  newProject,
  noReloads,
  trackErrors,
} from './helpers';
import { localProject } from './compound-stage';
import {
  addTitle,
  connectTo,
  HOSTED,
  idOf,
  invite,
  person,
  putAwayAfterEach,
  settled,
  startServer,
  titles,
} from './own-servers';

const NOBODY = { cookies: [], origins: [] };
test.use({ storageState: NOBODY, viewport: { width: 1366, height: 650 } });
putAwayAfterEach();

const row = (page: Page): Locator => page.getByRole('region', { name: 'First edit' });
const step = (page: Page, name: string): Locator =>
  row(page).getByRole('listitem').getByRole('button', { name });
const says = (page: Page): Locator => row(page).getByRole('status');
/** The steps that are ticked off, in short. */
const ticked = (page: Page): Promise<string> =>
  row(page)
    .getByRole('listitem')
    .getByRole('button')
    .evaluateAll((all) => all.map((b) => ((b as HTMLElement).dataset.done ? 'x' : '.')).join(''));
const joined = (page: Page): Locator => page.getByRole('region', { name: 'About this project' });
const guide = (page: Page): Locator => page.getByRole('dialog', { name: 'Guide' });

const inPage = <T>(page: Page, body: string): Promise<T> =>
  page.evaluate((body) => new Function('t', body)((window as any).tandem), body) as Promise<T>;
const placeAll = (page: Page): Promise<void> =>
  inPage(page, 'for (const a of Object.values(t.session.store.get().assets)) t.cmd.addAsset(a);');
const connected = (page: Page): Promise<unknown> =>
  page.waitForFunction(() => {
    const meta = (window as any).tandem?.session?.getMeta();
    return meta?.status === 'connected' && meta.synced;
  });

/** Somebody else, with a browser of their own, who opens `link`. */
async function guest(browser: Browser, link: string): Promise<Page> {
  const context = await browser.newContext();
  await noReloads(context);
  const page = await context.newPage();
  await page.goto(link);
  await page.waitForFunction(() => !!(window as any).tandem?.session?.player);
  await connected(page);
  return page;
}

test.describe('the home screen of somebody who has no projects', () => {
  test('says how to begin in one row that fits the window, until they put it away', async ({ page }) => {
    const errors = trackErrors(page);
    await page.goto('/');
    const panel = page.getByRole('region', { name: 'New here?' });
    await expect(panel).toBeInViewport({ ratio: 1 });
    expect((await panel.boundingBox())!.height).toBeLessThanOrEqual(150);
    await expect(page.getByRole('heading', { name: 'Recent projects' })).toBeHidden();
    // Nothing is taken from somebody who knows what they want: neither the keyboard nor the shapes.
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    await expect(page.locator('.starter').first()).toBeInViewport({ ratio: 1 });

    await panel.getByRole('button', { name: 'Hide' }).focus();
    await page.keyboard.press('Enter');
    await expect(panel).toHaveCount(0);
    await expect(page.getByText('No projects yet')).toBeVisible();
    await expect(page.locator('.starter').first()).toBeFocused();
    await page.reload();
    await expect(page.getByText('No projects yet')).toBeVisible();
    await expect(panel).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('leads to the page of the guide that goes with each way, and to where a link is pasted', async ({
    page,
  }) => {
    await page.goto('/');
    const panel = page.getByRole('region', { name: 'New here?' });
    for (const [button, tab] of [
      ['How editing works', 'First edit'],
      ['Show the steps', 'Edit with friends'],
    ]) {
      await panel.getByRole('button', { name: button }).click();
      await expect(guide(page).getByRole('tab', { name: tab, selected: true })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(guide(page)).toHaveCount(0);
      await expect(panel.getByRole('button', { name: button })).toBeFocused();
    }
    await panel.getByRole('button', { name: 'Paste a link' }).click();
    await expect(page.getByRole('dialog').getByRole('textbox')).toBeFocused();
  });

  test('makes room for the project list with the first project', async ({ page }) => {
    await newProject(page);
    await page.goto('/#/');
    await expect(page.getByRole('heading', { name: 'Recent projects' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'New here?' })).toHaveCount(0);
    // The guide stays at hand.
    await page.getByRole('banner').getByRole('button', { name: 'Guide' }).click();
    await expect(guide(page)).toBeVisible();
  });
});

test.describe('the row of a first project', () => {
  test('ticks off what was really done, however it was done, and is in nobody’s way', async ({ page }) => {
    const errors = trackErrors(page);
    await newProject(page);
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    const place = () =>
      page.evaluate(() =>
        ['.guiderow', '.work__grid', '.panel--timeline'].map((s) => {
          const { top, height } = document.querySelector(s)!.getBoundingClientRect();
          return [Math.round(top), Math.round(height)];
        }),
      );
    const before = await place();
    // It stands above the panels, one line high.
    expect(before[0][1]).toBeLessThanOrEqual(36);
    expect(before[0][0] + before[0][1]).toBeLessThanOrEqual(before[1][0]);
    expect(await ticked(page)).toBe('......');
    await expect(step(page, 'Add a video')).toHaveAttribute('aria-current', 'step');

    // Sound alone is no video. A file that is dropped counts as one that was chosen.
    await importFixtures(page, ['tone.ogg']);
    await expect(says(page)).toHaveText('Choose videos, pictures or sound from this computer.');
    expect(await ticked(page)).toBe('......');
    await importFixtures(page, ['testsrc.mp4']);
    await expect(says(page)).toHaveText(
      'Press the + on a file, or drag it to the beginning of the timeline.',
    );
    expect(await ticked(page)).toBe('x.....');

    const card = (await page.locator('.asset', { hasText: 'testsrc.mp4' }).boundingBox())!;
    const lanes = (await page.locator('.tl__lanes').boundingBox())!;
    await page.mouse.move(card.x + 40, card.y + 30);
    await page.mouse.down();
    await page.mouse.move(card.x + 60, card.y + 80, { steps: 4 });
    await page.mouse.move(lanes.x + 20, lanes.y + 100, { steps: 6 });
    await page.mouse.up();
    await expect(says(page)).toHaveText('Press Space, or the round button under the picture.');
    expect(await ticked(page)).toBe('xx....');

    await page.keyboard.press('Space');
    await expect(says(page)).toHaveText('Press S to cut at the green line, or drag either end of a clip.');
    await page.keyboard.press('Space');
    expect(await ticked(page)).toBe('xxx...');

    // Another speed makes the clip shorter as well, and is no cut.
    await inPage(
      page,
      't.ui.getState().set({ selection: Object.keys(t.session.store.get().clips) }); t.cmd.seek(10);',
    );
    await inPage(page, 't.cmd.setSpeed(2);');
    expect(await ticked(page)).toBe('xxx...');
    await page.keyboard.press('Control+z');
    await page.keyboard.press('s');
    await expect(says(page)).toHaveText('Press Export at the top right. It makes a video file.');
    expect(await ticked(page)).toBe('xxxx..');
    // What was done stays done.
    await page.keyboard.press('Control+z');
    await expect.poll(() => clips(page).then((c) => c.length)).toBeLessThan(4);
    expect(await ticked(page)).toBe('xxxx..');

    // Nothing moved all the while.
    expect(await place()).toEqual(before);
    expect(errors).toEqual([]);
  });

  test('ticks off the export once there is a file, and does not come back after it', async ({ page }) => {
    await newProject(page);
    await importFixtures(page, ['red.webm']);
    await placeAll(page);
    await step(page, 'Export').click();
    const dialog = page.getByRole('dialog', { name: 'Export' });
    await page.keyboard.press('Escape');
    // To have looked at the window is not to have made a video.
    await expect(dialog).toHaveCount(0);
    expect(await ticked(page)).toBe('xx....');
    await page.locator('.topbar').getByRole('button', { name: 'Export', exact: true }).click();
    await dialog.getByRole('button', { name: 'Export', exact: true }).click();
    await expect(dialog.getByText('Export complete')).toBeVisible({ timeout: 60_000 });
    await page.keyboard.press('Escape');
    expect(await ticked(page)).toBe('xx..x.');

    await page.reload();
    await expect(page.locator('.tl')).toBeVisible();
    await expect(page.locator('.asset')).toBeVisible();
    await expect(row(page)).toHaveCount(0);
  });

  test('does each step when it is pressed, or shows how', async ({ page }) => {
    const errors = trackErrors(page);
    await noReloads(page);
    await newProject(page);
    // A step that cannot be done yet says what comes first, and does nothing.
    for (const [name, first] of [
      ['Drag it to the timeline', 'First add a video.'],
      ['Play', 'First put a video on the timeline.'],
      ['Split or trim', 'First put a video on the timeline.'],
      ['Export', 'First put a video on the timeline.'],
    ]) {
      await step(page, name).click();
      await expect(says(page)).toHaveText(first);
    }
    await expect(page.getByRole('dialog')).toHaveCount(0);

    const chooser = page.waitForEvent('filechooser');
    await step(page, 'Add a video').click();
    await (await chooser).setFiles(join(FIXTURES, 'testsrc.mp4'));
    await expect(page.locator('.asset')).toHaveCount(1);
    expect(await ticked(page)).toBe('x.....');

    // The file is marked, and the hint has a button for whoever cannot drag.
    await inPage(page, "t.ui.getState().set({ workspace: 'color' });");
    await step(page, 'Drag it to the timeline').click();
    await expect(page.locator('.asset[data-revealed]')).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Media', selected: true })).toBeVisible();
    await row(page).getByRole('button', { name: 'Do it for me' }).click();
    await expect.poll(() => clips(page).then((c) => c.length)).toBeGreaterThan(0);
    expect(await ticked(page)).toBe('xx....');

    await step(page, 'Play').click();
    await expect.poll(() => ticked(page)).toBe('xxx...');
    await step(page, 'Play').click();
    expect(await inPage(page, 'return t.session.player.getState().playing;')).toBe(false);

    // The green line is put on the clip where it stands on none.
    await inPage(page, 't.cmd.seek(0);');
    const whole = (await clips(page)).length;
    await step(page, 'Split or trim').click();
    expect(await inPage<number>(page, 'return t.session.player.getFrame();')).toBeGreaterThan(0);
    expect(await clips(page)).toHaveLength(whole);
    await row(page).getByRole('button', { name: 'Do it for me' }).click();
    expect((await clips(page)).length).toBeGreaterThan(whole);
    expect(await ticked(page)).toBe('xxxx..');

    await step(page, 'Export').click();
    await expect(page.getByRole('dialog', { name: 'Export' })).toBeVisible();
    await page.keyboard.press('Escape');
    await step(page, 'Edit with friends').click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    expect(await ticked(page)).toBe('xxxx..');
    expect(errors).toEqual([]);
  });

  test('has videos to try with, and goes when it is put away', async ({ page }) => {
    await newProject(page);
    const sample = row(page).getByRole('button', { name: 'Use sample videos' });
    await sample.click();
    await expect.poll(() => ticked(page), { timeout: 30_000 }).toBe('xx....');
    await expect(sample).toHaveCount(0);

    // Whoever uses the keyboard goes on from the first panel, and not from the top of the page.
    await row(page).getByRole('button', { name: 'Hide' }).focus();
    await page.keyboard.press('Enter');
    await expect(row(page)).toHaveCount(0);
    await expect(page.getByRole('tab', { name: 'Media', selected: true })).toBeFocused();
    await page.reload();
    await expect(page.locator('.tl')).toBeVisible();
    await expect(page.locator('.asset').first()).toBeVisible();
    await expect(row(page)).toHaveCount(0);
  });

  test('takes whoever uses the keyboard from each step it does to the next one', async ({ page }) => {
    await newProject(page);
    await importFixtures(page, ['testsrc.mp4']);
    const button = row(page).getByRole('button', { name: 'Do it for me' });
    await button.focus();
    await page.keyboard.press('Enter');
    await expect(step(page, 'Play')).toBeFocused();
    // Space plays, as the row says, and does so from here as well.
    await page.keyboard.press('Space');
    await expect.poll(() => ticked(page)).toBe('xxx...');
    await page.keyboard.press('Space');
    expect(await inPage(page, 'return t.session.player.getState().playing;')).toBe(false);
    await step(page, 'Split or trim').focus();
    await page.keyboard.press('Enter');
    await button.focus();
    await page.keyboard.press('Enter');
    await expect(step(page, 'Export')).toBeFocused();
    expect(await ticked(page)).toBe('xxxx..');
  });

  test('is not there for the second project, nor where a warning stands', async ({ page }) => {
    await localProject(page);
    await importFixtures(page, ['testsrc.mp4']);
    await expect(row(page)).toBeVisible();
    // The document says it is of a layout that only a later version writes.
    await inPage(page, "t.session.store.doc.getMap('meta').set('schema', 9999);");
    await expect(page.locator('.work__notice')).toBeVisible();
    await expect(row(page)).toHaveCount(0);

    await newProject(page);
    await expect(page.locator('.work__grid')).toBeVisible();
    await expect(row(page)).toHaveCount(0);
  });

  test('goes along when the project is shared, and a friend who comes is the last step', async ({
    page,
    browser,
  }) => {
    await noReloads(page);
    await newProject(page);
    await connected(page);
    await importFixtures(page, ['red.webm']);
    expect(await ticked(page)).toBe('x.....');
    const friend = await guest(browser, await inPage<string>(page, "return t.session.inviteLink('editor');"));
    await expect.poll(() => ticked(page)).toBe('x....x');
    // The friend has a row of their own, not this one, and only the one.
    await expect(joined(friend)).toBeVisible();
    await expect(friend.locator('.guiderow')).toHaveCount(1);
    await friend.context().close();
    expect(await ticked(page)).toBe('x....x');
  });
});

test.describe('somebody who comes through a link', () => {
  test('is told where they are and what they may do, in each role, and can put their name right', async ({
    page,
    browser,
  }) => {
    await noReloads(page);
    await newProject(page);
    await connected(page);
    await inPage(page, "t.session.renameUser('Mia'); t.cmd.renameProject('Holiday film');");
    for (const [role, may, first] of [
      ['editor', 'You can change everything, and everyone sees it at once.', 'First edit'],
      ['commenter', 'You can watch and write comments. You cannot change the edit.', 'Join a project'],
      ['viewer', 'You can watch it being made. You cannot change it or comment.', 'Join a project'],
    ]) {
      const theirs = await guest(
        browser,
        await inPage<string>(page, `return t.session.inviteLink('${role}');`),
      );
      await expect(joined(theirs)).toContainText(`You are in Holiday film, shared by Mia. ${may}`);
      expect(await theirs.evaluate(() => document.activeElement === document.body)).toBe(true);
      // What it says and asks takes one line, and on a phone the name, the button and the link share one.
      await theirs.setViewportSize({ width: 1024, height: 600 });
      await expect.poll(async () => (await joined(theirs).boundingBox())!.height).toBeLessThanOrEqual(36);
      for (const width of [390, 360]) {
        await theirs.setViewportSize({ width, height: 640 });
        await expect.poll(async () => (await joined(theirs).boundingBox())!.height).toBeLessThanOrEqual(75);
        const link = (await joined(theirs).getByRole('button', { name: 'See how it works' }).boundingBox())!;
        expect(link.x + link.width).toBeLessThanOrEqual(width);
      }
      await theirs.setViewportSize({ width: 1440, height: 900 });
      await joined(theirs).getByRole('button', { name: 'See how it works' }).click();
      await expect(guide(theirs).getByRole('tab', { name: first, selected: true })).toBeVisible();
      await theirs.keyboard.press('Escape');

      // The name that was made up for them is there as an example only, and in nobody's way.
      const name = joined(theirs).getByRole('textbox', { name: 'Your name' });
      await expect(name).toHaveValue('');
      await expect(name).toHaveAttribute('placeholder', /^\w+ \w+$/);
      await name.click();
      await theirs.keyboard.type(`Ben ${role}`);
      await joined(theirs).getByRole('button', { name: 'Got it' }).click();
      await expect(joined(theirs)).toHaveCount(0);
      await expect(page.locator('.topbar').getByRole('button', { name: `Follow Ben ${role}` })).toBeVisible();
      await theirs.reload();
      await expect(theirs.locator('.work__grid')).toBeVisible();
      await connected(theirs);
      await expect(joined(theirs)).toHaveCount(0);
      await theirs.context().close();
    }
  });

  test('is not told a name that nobody has typed', async ({ page, browser }) => {
    await noReloads(page);
    await newProject(page);
    await connected(page);
    const theirs = await guest(browser, await inPage<string>(page, "return t.session.inviteLink('editor');"));
    await expect(joined(theirs)).toContainText('You are in Untitled project. You can change everything');
    // It is said as soon as there is one, and stays when they have gone.
    await inPage(page, "t.session.renameUser('Mia');");
    await expect(joined(theirs)).toContainText('You are in Untitled project, shared by Mia.');
    await page.close();
    await expect(theirs.locator('.topbar').getByRole('button', { name: /^Follow/ })).toHaveCount(0);
    await expect(joined(theirs)).toContainText('shared by Mia.');
  });
});

/**
 * A page of the guide, to be checked off as it is read. A call takes a passage out of it, which has
 * to be there word for word; `left` is what nobody has looked into, and is nothing at the end.
 */
async function read(page: Page, tab: string): Promise<{ (passage: string): void; left(): string }> {
  await guide(page).getByRole('tab', { name: tab }).click();
  await expect(guide(page).getByRole('tab', { name: tab, selected: true })).toBeVisible();
  // Where a project would be shared from is asked for as the page is opened.
  await expect(guide(page).getByRole('tabpanel')).not.toHaveText('One moment…');
  let text = (await guide(page).getByRole('tabpanel').textContent())!.replace(/\s+/g, ' ');
  const take = (passage: string): void => {
    expect(text, 'what the guide says here').toContain(passage);
    text = text.replace(passage, '');
  };
  return Object.assign(take, { left: () => text.trim() });
}

/** Open the guide the way somebody does who is in a project, and close it again. */
async function openGuide(page: Page): Promise<void> {
  await page.locator('.topbar').getByRole('button', { name: 'Menu' }).click();
  await page.getByRole('menuitem', { name: 'Guide' }).click();
  await expect(guide(page)).toBeVisible();
}
const closeGuide = async (page: Page): Promise<void> => {
  await page.keyboard.press('Escape');
  await expect(guide(page)).toHaveCount(0);
};

/** Drop files of the fixtures at a place on the page, or else away from every panel's own list. */
async function dropOnWindow(page: Page, names: string[], place?: [number, number]): Promise<void> {
  const files = names.map((name) => ({ name, bytes: readFileSync(join(FIXTURES, name)).toString('base64') }));
  await page.evaluate(
    ({ files, place }) => {
      const data = new DataTransfer();
      for (const { name, bytes } of files) {
        const type =
          { png: 'image/png', ogg: 'audio/ogg', mp4: 'video/mp4' }[name.split('.').at(-1)!] ?? 'video/webm';
        data.items.add(new File([Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0))], name, { type }));
      }
      const at = place ? document.elementFromPoint(...place)! : document.querySelector('.topbar')!;
      const [clientX, clientY] = place ?? [0, 0];
      const init = { dataTransfer: data, clientX, clientY, bubbles: true, cancelable: true };
      for (const type of ['dragenter', 'dragover', 'drop']) at.dispatchEvent(new DragEvent(type, init));
    },
    { files, place },
  );
}

/** The colour in the middle of the picture. */
const middle = (page: Page): Promise<string> =>
  page.evaluate(async () => {
    const { data } = (await (window as any).tandem.session.player.readScope(9)) ?? { data: [] };
    const at = Math.floor(data.length / 8) * 4;
    const [r, g] = [data[at], data[at + 1]];
    return r > 150 && g < 90 ? 'red' : g > 90 && r < 90 ? 'green' : `${r},${g}`;
  });

const frame = (page: Page): Promise<number> => inPage(page, 'return t.session.player.getFrame();');
const playing = (page: Page): Promise<boolean> => inPage(page, 'return t.session.player.getState().playing;');

test.describe('the guide', () => {
  test('is opened from the menu, the palette and the home screen, and stands still while it is read', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await newProject(page);
    await openGuide(page);
    const tabs = guide(page).getByRole('tab');
    await expect(tabs).toHaveText(['First edit', 'Edit with friends', 'Join a project', 'Good to know']);
    await tabs.first().focus();
    // It comes up with a movement of its own, which ends.
    await expect.poll(() => guide(page).evaluate((el) => el.getAnimations().length)).toBe(0);
    const at = await tabs.first().boundingBox();
    for (const name of ['Edit with friends', 'Join a project', 'Good to know', 'First edit']) {
      await page.keyboard.press('ArrowRight');
      await expect(guide(page).getByRole('tab', { name, selected: true })).toBeFocused();
      await expect(guide(page).getByRole('tabpanel', { name })).toBeVisible();
      expect(await tabs.first().boundingBox()).toEqual(at);
    }
    await page.keyboard.press('End');
    await expect(tabs.last()).toBeFocused();
    await closeGuide(page);

    await page.keyboard.press('Control+k');
    await page.keyboard.type('how to');
    await page.getByRole('option', { name: /^Guide/ }).click();
    await expect(guide(page)).toBeVisible();
    // It is about where the person is, and goes when they go somewhere else.
    await page.evaluate(() => (location.hash = '#/'));
    await expect(page.locator('.starter').first()).toBeVisible();
    await expect(guide(page)).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('tells the truth about a first edit', async ({ page }) => {
    test.setTimeout(120_000);
    const errors = trackErrors(page);
    await noReloads(page);
    await page.goto('/');
    await page.getByRole('banner').getByRole('button', { name: 'Guide' }).click();
    const says = await read(page, 'First edit');
    await closeGuide(page);

    says('From a video on your computer to a finished one. Your own files are never changed.');
    says(
      'Begin a project. On the first page press a shape: Landscape for a television or a computer, Vertical for a phone, Square.',
    );
    for (const shape of ['Vertical', 'Square', 'Landscape'])
      await expect(
        page.getByRole('region', { name: 'New project' }).getByRole('button', { name: shape }),
      ).toBeVisible();
    await page
      .getByRole('region', { name: 'New project' })
      .getByRole('button', { name: 'Landscape' })
      .click();
    await page.waitForFunction(() => !!(window as any).tandem?.session?.player);
    says('You can change it later.');
    await expect(page.locator('[aria-label="Inspector"] .row', { hasText: 'Resolution' })).toBeVisible();
    says('To give the project a name, click Untitled project at the top.');
    const called = page.locator('.topbar').getByRole('textbox', { name: 'Project name' });
    await expect(called).toHaveValue('Untitled project');
    await called.click();
    await page.keyboard.press('Control+a');
    await page.keyboard.type('Holiday film');
    await page.keyboard.press('Enter');
    expect(await inPage(page, 'return t.session.store.get().settings.name;')).toBe('Holiday film');

    says('Add your videos. Press Import media on the left, or drop files anywhere in the window.');
    const left = page.locator('.panel', { has: page.getByRole('tablist', { name: 'Library' }) });
    await expect(left.getByRole('button', { name: 'Import media' })).toBeVisible();
    says('Pictures and sound work as well.');
    says('None at hand? Press Load a sample project there.');
    await expect(left.getByRole('button', { name: /Load a sample project$/ })).toBeVisible();
    await dropOnWindow(page, ['red.webm', 'green.png', 'tone.ogg']);
    await expect(page.locator('.asset')).toHaveCount(3);

    says('Put them on the timeline, the lower half of the window.');
    const timeline = (await page.locator('.panel--timeline').boundingBox())!;
    expect(timeline.y + timeline.height / 2).toBeGreaterThan(650 / 2);
    const lanes = (await page.locator('.tl__lanes').boundingBox())!;
    const lane = async (name: string): Promise<number> => {
      const head = page.locator('.tl__headers').getByText(name, { exact: true });
      // Four tracks are higher than a timeline is in a small window: they are scrolled to, as by hand.
      await head.scrollIntoViewIfNeeded();
      const { y, height } = (await head.boundingBox())!;
      return y + height / 2;
    };
    const drag = async (name: string, track: string): Promise<void> => {
      const y = await lane(track);
      const picture = page.locator('.asset', { hasText: name }).locator('.asset__thumb');
      await picture.scrollIntoViewIfNeeded();
      const card = (await picture.boundingBox())!;
      await page.mouse.move(card.x + 40, card.y + 30);
      await page.mouse.down();
      await page.mouse.move(card.x + 50, card.y + 60, { steps: 4 });
      await page.mouse.move(lanes.x + 3, y, { steps: 6 });
      await page.mouse.up();
    };
    says(
      'Point at a file and press the + in its corner: it goes to the green line (the playhead), and the next one behind it.',
    );
    const add = async (name: string): Promise<void> => {
      await page.locator('.asset', { hasText: name }).hover();
      const plus = page.getByRole('button', { name: `Add ${name} to timeline` });
      await expect(plus).toHaveCSS('opacity', '1');
      await plus.click();
    };
    await add('red.webm');
    await add('green.png');
    const [next, first] = await clips(page);
    expect(first).toMatch(/^video@0\+/);
    expect(next).toBe(`image@${first.split('+')[1]}+150`);
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');
    expect(await clips(page)).toEqual([]);
    says('Or drag it there, the first one to the far left. The timeline is played from left to right.');
    await drag('red.webm', 'V1');
    await expect.poll(() => clips(page)).toEqual([first]);
    await expect.poll(() => middle(page)).toBe('red');
    says('What is on a higher track covers what is below it.');
    await drag('green.png', 'V2');
    await expect.poll(() => clips(page)).toHaveLength(2);
    await expect.poll(() => middle(page)).toBe('green');
    says('Something went wrong? CtrlZ takes it back, one step at a time.');
    await page.keyboard.press('Control+z');
    await expect.poll(() => middle(page)).toBe('red');
    await expect(page.locator('.asset')).toHaveCount(3);

    says('Files can also be dropped straight onto it.');
    await dropOnWindow(page, ['green.png'], [lanes.x + 3, await lane('V2')]);
    await expect.poll(() => middle(page)).toBe('green');
    await expect(page.locator('.asset')).toHaveCount(4);
    await page.keyboard.press('Control+z');
    await expect.poll(() => middle(page)).toBe('red');
    await expect(page.locator('.asset')).toHaveCount(3);

    says('Watch it. Space plays and stops, and so does the round button under the picture.');
    await page.keyboard.press('Space');
    await expect.poll(() => playing(page)).toBe(true);
    await page.keyboard.press('Space');
    await expect.poll(() => playing(page)).toBe(false);
    const round = page.locator('.play');
    expect((await round.boundingBox())!.y).toBeGreaterThan(
      (await page.locator('.viewer canvas').first().boundingBox())!.y,
    );
    await round.click();
    await expect.poll(() => playing(page)).toBe(true);
    await round.click();
    says(
      'The green line shows where you are. Press on the row of times above the tracks to go somewhere else.',
    );
    const ruler = (await page.locator('.ruler').boundingBox())!;
    await page.mouse.click(ruler.x + 60, ruler.y + ruler.height / 2);
    const stood = await frame(page);
    expect(stood).toBeGreaterThan(0);

    says('Cut. Put the green line where you want the cut and press S.');
    const [whole] = await clips(page);
    const length = Number(whole.split('+')[1]);
    expect(stood).toBeLessThan(length);
    await page.keyboard.press('s');
    expect(await clips(page)).toEqual([`video@0+${stood}`, `video@${stood}+${length - stood}`]);
    says(
      'Press on the part you do not want, then ShiftDel: it goes, and what comes after it closes the gap.',
    );
    await page.mouse.click(lanes.x + 20, await lane('V1'));
    await page.keyboard.press('Shift+Delete');
    expect(await clips(page)).toEqual([`video@0+${length - stood}`]);
    says('Or drag either end of a clip to make it shorter.');
    const clip = (await page.locator('.clip').boundingBox())!;
    for (const [from, to] of [
      [clip.x + clip.width - 2, clip.x + clip.width - 30],
      [clip.x + 2, clip.x + 30],
    ]) {
      const before = Number((await clips(page))[0].split('+')[1]);
      await page.mouse.move(from, clip.y + clip.height / 2);
      await page.mouse.down();
      await page.mouse.move(to, clip.y + clip.height / 2, { steps: 4 });
      await page.mouse.up();
      expect(Number((await clips(page))[0].split('+')[1])).toBeLessThan(before);
    }

    says('Write on it. T puts a title at the green line. Type your words and press Esc.');
    const written = (): Promise<string[]> =>
      inPage(
        page,
        'return Object.values(t.session.store.get().clips).flatMap((c) => c.text?.content ?? []);',
      );
    await inPage(page, 't.cmd.seek(8);');
    await page.keyboard.press('t');
    await expect.poll(() => clips(page)).toContainEqual(expect.stringMatching(/^text@8\+/));
    await expect(page.getByRole('textbox', { name: 'Title text' })).toBeFocused();
    await page.keyboard.type('Our film');
    await page.keyboard.press('Escape');
    expect(await written()).toEqual(['Our film']);
    says('Double-click it in the picture to change it.');
    const picture = (await page.locator('.viewer canvas').first().boundingBox())!;
    await page.mouse.dblclick(picture.x + picture.width / 2, picture.y + picture.height / 2);
    await page.keyboard.press('Control+a');
    await page.keyboard.type('Our holiday');
    await page.keyboard.press('Escape');
    expect(await written()).toEqual(['Our holiday']);

    says('Put music under it. Drag a song to the track below the sound of your video.');
    // The video from before has no sound: one that has goes behind it.
    const behind = (await page.locator('.clip', { hasText: 'red' }).boundingBox())!;
    await dropOnWindow(page, ['testsrc.mp4'], [behind.x + behind.width + 60, await lane('V1')]);
    await expect.poll(async () => (await clips(page)).filter((c) => c.startsWith('audio@')).length).toBe(1);
    expect((await clips(page)).filter((c) => c.startsWith('video@'))).toHaveLength(2);
    await drag('tone.ogg', 'A2');
    await expect.poll(() => clips(page)).toContainEqual(expect.stringMatching(/^audio@0\+/));
    says(
      'If somebody speaks in the video, press on the song and switch on Lower this track while somebody speaks on the right.',
    );
    await page.mouse.click(lanes.x + 20, await lane('A2'));
    const lower = page
      .locator('[aria-label="Inspector"]')
      .getByRole('switch', { name: 'Lower this track while somebody speaks' });
    await lower.click();
    await expect(lower).toBeChecked();
    await expect(page.getByText('A2 goes down while somebody speaks on A1.')).toBeVisible();

    says('There is no need to save: every change is kept at once.');
    const made = await clips(page);
    await page.reload();
    await page.waitForFunction(() => !!(window as any).tandem?.session?.player);
    await expect.poll(() => clips(page)).toEqual(made);

    says('Make the video. Press Export at the top right, and Export again in the window that opens.');
    says('Your computer does the work. Nothing is uploaded for it.');
    const sent: string[] = [];
    page.on('request', (r) => r.method() !== 'GET' && sent.push(r.url()));
    const button = page.locator('.topbar').getByRole('button', { name: 'Export', exact: true });
    expect((await button.boundingBox())!.x).toBeGreaterThan(1366 * 0.8);
    await button.click();
    await page.getByRole('dialog').getByRole('button', { name: 'Export', exact: true }).click();
    await expect(page.getByRole('dialog').getByText('Export complete')).toBeVisible({ timeout: 60_000 });
    expect(sent).toEqual([]);
    await page.keyboard.press('Escape');

    says('All the keys are in the menu at the top left, under Keyboard shortcuts.');
    const menu = page.locator('.topbar').getByRole('button', { name: 'Menu' });
    expect((await menu.boundingBox())!.x).toBeLessThan(100);
    await menu.click();
    await page.getByRole('menuitem', { name: 'Keyboard shortcuts' }).click();
    await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible();
    expect(says.left()).toBe('');
    expect(errors).toEqual([]);
  });

  test('tells the truth about editing with friends, from an editor with a server', async ({
    page,
    browser,
    context,
  }) => {
    const errors = trackErrors(page);
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await noReloads(page);
    // Made while the server was away, a project is not shared yet.
    await page.route('**/api/health', (route) => route.abort());
    await newProject(page);
    await page.unroute('**/api/health');
    await page.reload();
    await page.waitForFunction(() => !!(window as any).tandem?.session?.player);
    await openGuide(page);
    const says = await read(page, 'Edit with friends');
    await closeGuide(page);

    says('Open your project and press Share at the top right. Press Publish and share, if it asks for that.');
    await page.locator('.topbar').getByRole('button', { name: 'Share', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Publish and share' }).click();
    await connected(page);
    says('Choose what your friends may do, press Copy link and send it to them.');
    const copy = page.getByRole('dialog').getByRole('button', { name: 'Copy link' });
    if (!(await copy.isVisible()))
      await page.locator('.topbar').getByRole('button', { name: 'Share', exact: true }).click();
    await page
      .getByRole('group', { name: 'People with the link' })
      .getByRole('button', { name: 'Can edit' })
      .click();
    await copy.click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('#/p/');
    const friend = await guest(browser, await page.evaluate(() => navigator.clipboard.readText()));
    says(
      'They open it in Chrome or Edge on a computer, or on a phone to watch and comment. They install nothing and need no account.',
    );
    await expect(friend.locator('.tl')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    says('Together in a project');
    says('Everybody sees every change at once.');
    await inPage(friend, "t.session.renameUser('Ben'); t.cmd.addText({ content: 'Theirs' });");
    await expect.poll(() => clips(page)).toHaveLength(1);
    says('On the timeline a line with a name shows where each of the others is.');
    await inPage(friend, 't.cmd.seek(30);');
    await expect(page.locator('.playhead--peer')).toHaveText('Ben');

    says('The round buttons at the top right are the people who are here.');
    const ben = page.locator('.topbar').getByRole('button', { name: 'Follow Ben' });
    expect((await ben.boundingBox())!.x).toBeGreaterThan(1366 * 0.75);
    says('Press one to see what they are looking at, and press it again to stop.');
    await ben.click();
    await inPage(friend, 't.cmd.seek(50);');
    await expect.poll(() => frame(page)).toBe(50);
    await ben.click();
    await inPage(friend, 't.cmd.seek(10);');
    await expect.poll(() => inPage(page, 'return t.session.peers.get()[0].playhead;')).toBe(10);
    expect(await frame(page)).toBe(50);

    says('CtrlZ takes back what you did yourself, never what somebody else did.');
    await page.keyboard.press('t');
    await expect.poll(() => clips(friend)).toHaveLength(2);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+z');
    await expect.poll(() => clips(friend)).toHaveLength(1);
    await page.keyboard.press('Control+z');
    expect(await inPage(page, 'return Object.values(t.session.store.get().clips)[0].text.content;')).toBe(
      'Theirs',
    );

    says('To say something about a moment, open Comments on the right and write what you think.');
    await dockTab(page, 'Comments').click();
    await page.getByRole('textbox', { name: 'Comment at the playhead' }).fill('Too long?');
    await page.keyboard.press('Enter');
    await dockTab(friend, 'Comments').click();
    await expect(friend.getByText('Too long?')).toBeVisible();
    expect(says.left()).toBe('');
    await friend.context().close();
    expect(errors.filter((e) => !e.includes('net::ERR_FAILED'))).toEqual([]);
  });

  test('says what is in the way where nothing can be shared', async ({ page }) => {
    await noReloads(page);
    const answers = async (health: object | null): Promise<void> => {
      await page.unroute('**/api/health');
      await page.route('**/api/health', (route) =>
        health
          ? route.fulfill({ json: { ok: true, name: 'tandem', version: '1', ...health } })
          : route.abort(),
      );
      await page.reload();
      await page.getByRole('banner').getByRole('button', { name: 'Guide' }).click();
      await guide(page).getByRole('tab', { name: 'Edit with friends' }).click();
    };
    await page.goto('/');
    const text = guide(page).getByRole('tabpanel');
    await answers({ create: 'closed' });
    await expect(text).toHaveText('The server this editor belongs to does not take new projects.');
    await answers({ create: 'key' });
    await expect(text).toHaveText('To share from here, open the link the command window shows.');
    // A copy of one's own whose server is not running is started with the steps.
    await answers(null);
    await expect(text.locator('.steps')).toContainText('pnpm share');
    await expect(text).toContainText('Your computer has to be on');

    // Under any other name it is somebody else's server.
    const elsewhere = new URL(page.url());
    elsewhere.hostname = 'friend.localhost';
    await page.goto(elsewhere.href);
    await answers(null);
    await expect(text).toHaveText(
      'The server this editor belongs to cannot be reached right now. Projects are shared from there.',
    );
    await answers({ create: 'key' });
    await expect(text).toHaveText(
      'Only the person who runs the server this editor belongs to can share new projects from it.',
    );
  });

  test('tells the truth about joining a project', async ({ page, browser }) => {
    await noReloads(page);
    await newProject(page);
    await connected(page);
    await inPage(page, "t.cmd.addText({ content: 'Hello' });");
    const link = await inPage<string>(page, "return t.session.inviteLink('editor');");

    const context = await browser.newContext({ storageState: NOBODY });
    await noReloads(context);
    const theirs = await context.newPage();
    await theirs.goto('/');
    await theirs.getByRole('banner').getByRole('button', { name: 'Guide' }).click();
    const says = await read(theirs, 'Join a project');
    says('Somebody sent you a link? Open it on a computer, in Chrome or Edge, or paste it here.');
    says('Join');
    const field = guide(theirs).getByRole('textbox', { name: 'Link to a project' });
    await field.fill('what?');
    await guide(theirs).getByRole('button', { name: 'Join', exact: true }).click();
    await expect(guide(theirs).getByText('That does not look like a Tandem share link.')).toBeVisible();
    await field.fill(link);
    await theirs.keyboard.press('Enter');
    await expect(guide(theirs)).toHaveCount(0);
    await theirs.waitForFunction(() => !!(window as any).tandem?.session?.player);
    await connected(theirs);
    says('You install nothing and need no account.');

    says('The link decides what you may do: change everything, write comments, or only watch.');
    says('To be allowed more, ask for another link.');
    says(
      'Got the link on your phone? Open it there to watch and write comments. For editing with everything there is, send yourself the message it came in and open the link on a computer.',
    );
    says(
      'Do not copy the address at the top of the page once the project is open: the part that lets you in has been taken out of it.',
    );
    expect(theirs.url()).toContain('#/p/');
    expect(theirs.url()).not.toContain('t=');

    says('Others see your name. To change it, press the round button with your initials at the top right.');
    await theirs.locator('.topbar .avatar--me').click();
    await theirs.getByRole('dialog').getByRole('textbox', { name: 'Display name' }).fill('Ben');
    await theirs.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
    await expect(page.locator('.topbar').getByRole('button', { name: 'Follow Ben' })).toBeVisible();

    says(
      'When you are not connectedA copy of the project stays in this browser. If your link lets you change things, you can go on while the server the project is on is off, and your changes arrive when you are connected again.',
    );
    // Without the server, from the start: what is there is the copy.
    await theirs.waitForTimeout(1200);
    await context.routeWebSocket(/\/ws\//, (ws) => ws.close());
    await context.route(/\/(api|ws)\//, (route) => route.abort());
    await theirs.reload();
    await theirs.waitForFunction(() => !!(window as any).tandem?.session?.player);
    await expect.poll(() => clips(theirs)).toHaveLength(1);
    await inPage(theirs, "t.cmd.seek(200); t.cmd.addText({ content: 'Meanwhile' });");
    await theirs.waitForTimeout(1200);
    expect(await clips(page)).toHaveLength(1);
    await context.unroute(/\/(api|ws)\//);
    await context.routeWebSocket(/\/ws\//, (ws) => void ws.connectToServer());
    await theirs.reload();
    await expect.poll(() => clips(page), { timeout: 30_000 }).toHaveLength(2);
    expect(says.left()).toBe('');
    await context.close();
  });

  test('tells the truth about where projects are and how to keep a copy', async ({ page, browser }) => {
    await noReloads(page);
    await newProject(page);
    await connected(page);
    await openGuide(page);
    const says = await read(page, 'Good to know');
    await closeGuide(page);
    await importFixtures(page, ['red.webm']);
    await placeAll(page);

    says(
      'Keep a copySave project file in the menu at the top left saves the edit as a file. The videos are not in it: keep them yourself.',
    );
    await page.locator('.topbar').getByRole('button', { name: 'Menu' }).click();
    const saving = page.waitForEvent('download');
    await page.getByRole('menuitem', { name: 'Save project file' }).click();
    const file = await (await saving).path();
    expect(JSON.stringify(JSON.parse(readFileSync(file, 'utf8')))).toContain('red.webm');

    says(
      'Where your projects areIn this browser, on this computer. They are not in another browser or on another computer',
    );
    const elsewhere = await browser.newContext({ storageState: NOBODY });
    await noReloads(elsewhere);
    const other = await elsewhere.newPage();
    await other.goto('/');
    await expect(other.getByRole('region', { name: 'New here?' })).toBeVisible();
    says('To go on from it, press Open project file… on the first page.');
    const [chooser] = await Promise.all([
      other.waitForEvent('filechooser'),
      other.getByRole('button', { name: 'Open project file…' }).click(),
    ]);
    await chooser.setFiles({ name: 'film.tandem', mimeType: 'application/json', buffer: readFileSync(file) });
    await other.waitForFunction(() => !!(window as any).tandem?.session?.player);
    await expect.poll(() => clips(other)).toHaveLength(1);
    // Whoever opens a file has edited before.
    await expect(row(other)).toHaveCount(0);
    says(
      'Where a video is missing, right-click it in the library on the left, press Relink media… and choose the file.',
    );
    const card = other.locator('.asset', { hasText: 'red.webm' });
    await expect(card).toHaveAttribute('data-offline', 'true');
    await card.click({ button: 'right' });
    const relink = other.waitForEvent('filechooser');
    await other.getByRole('menuitem', { name: 'Relink media…' }).click();
    await (await relink).setFiles(join(FIXTURES, 'red.webm'));
    await expect(card).not.toHaveAttribute('data-offline', 'true');
    await expect.poll(() => middle(other)).toBe('red');
    await elsewhere.close();

    says(', except for the ones that are shared: those are on the server as well.');
    const again = await guest(browser, await inPage<string>(page, "return t.session.inviteLink('viewer');"));
    await expect.poll(() => clips(again)).toHaveLength(1);
    await again.context().close();

    says(
      'A link is a keyWhoever has it gets in, also when somebody passed it on. One link alone cannot be taken back.',
    );
    says(
      'All of them are on the first page. To get there, press Back to projects in the menu at the top left.',
    );
    says(
      'To shut somebody out for good, go to the first page, press the three dots in the corner of the project and then Duplicate. Share the copy with the others, and press Delete for everyone… in the menu of the old one.',
    );
    // What becomes of the others then is what delete.spec.ts is about.
    await page.locator('.topbar').getByRole('button', { name: 'Menu' }).click();
    await page.getByRole('menuitem', { name: 'Back to projects' }).click();
    const cards = page.locator('.pcard');
    await cards
      .first()
      .getByRole('button', { name: /^Options for/ })
      .click();
    await page.getByRole('menuitem', { name: 'Duplicate' }).click();
    await expect(cards).toHaveCount(2);
    await cards
      .filter({ hasNotText: 'copy' })
      .getByRole('button', { name: /^Options for/ })
      .click();
    await page.getByRole('menuitem', { name: 'Delete for everyone…' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete for everyone' }).click();
    await expect(cards).toHaveCount(1);

    says(
      'If you clear your browsing data, projects that are only here are gone, and for a shared one you need a link to it again.',
    );
    await newProject(page);
    await connected(page);
    await inPage(page, "t.cmd.addText({ content: 'Shared' });");
    const link = await inPage<string>(page, "return t.session.inviteLink('editor');");
    const keeps = await guest(browser, link);
    await expect.poll(() => clips(keeps)).toHaveLength(1);
    await keeps.context().close();
    const devtools = await page.context().newCDPSession(page);
    await page.goto('about:blank');
    await devtools.send('Storage.clearDataForOrigin', {
      origin: new URL(test.info().project.use.baseURL!).origin,
      storageTypes: 'all',
    });
    await page.goto('/');
    await expect(page.locator('.starter').first()).toBeVisible();
    await expect(cards).toHaveCount(0);
    await page.goto(link);
    await page.waitForFunction(() => !!(window as any).tandem?.session?.player);
    await expect.poll(() => clips(page)).toHaveLength(1);

    // As the README has it: the suites run on Chromium, and on nothing else.
    says(
      'BrowsersChrome, Edge and others made from the same parts, such as Brave, on a computer. Safari and Firefox are not tested.',
    );
    expect(says.left()).toBe('');
  });
});

test.describe('the editor without a server of its own', () => {
  test('tells the truth about sharing from one’s own computer, and the first steps go along', async ({
    browser,
  }) => {
    test.setTimeout(150_000);
    const { page, errors } = await person(browser);
    await page.goto(HOSTED);
    await expect(
      page.getByText('Pick a shape to begin. It stays in this browser until you share it.'),
    ).toBeVisible();
    const panel = page.getByRole('region', { name: 'New here?' });
    await expect(panel).toContainText(
      'Your computer then runs a small free program while you work together.',
    );
    await panel.getByRole('button', { name: 'Show the steps' }).click();
    const says = await read(page, 'Edit with friends');
    // The steps are those of the Share dialog, and are tested with it.
    const steps = guide(page).locator('.steps');
    says((await steps.textContent())!.replace(/\s+/g, ' '));
    await expect(steps.getByRole('status')).toHaveText(/^Waiting for your computer/);
    await closeGuide(page);
    await newProject(page, HOSTED);
    await importFixtures(page, ['red.webm']);
    await placeAll(page);
    expect(await ticked(page)).toBe('xx....');
    const alone = await idOf(page);
    await settled(page);

    // The program is started, and its page opens beside this one.
    let server = await startServer();
    const beside = await page.context().newPage();
    await connectTo(beside, server);
    await beside.close();
    await openGuide(page);
    await guide(page).getByRole('tab', { name: 'Edit with friends' }).click();
    await expect(steps.getByRole('status')).toHaveText('Your computer is connected.');
    await closeGuide(page);

    says('When your computer is connected');
    says('Open your project and press Share at the top right. Press Share this project.');
    await page.locator('.topbar').getByRole('button', { name: 'Share', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Share this project' }).click();
    says('Choose what your friends may do, press Copy link and send it to them.');
    const copy = page.getByRole('dialog').getByRole('button', { name: 'Copy link' });
    await expect(copy).toBeVisible();
    await expect(page.getByRole('group', { name: 'People with the link' }).getByRole('button')).toHaveText([
      'Can edit',
      'Can comment',
      'Can view',
    ]);
    await page.keyboard.press('Escape');
    // It is another project from now on, and the first steps are the same.
    expect(await idOf(page)).not.toBe(alone);
    expect(await ticked(page)).toBe('xx....');
    says(
      'They open it in Chrome or Edge on a computer, or on a phone to watch and comment. They install nothing and need no account.',
    );
    const { page: friend } = await person(browser);
    await friend.goto(await invite(page));
    await connected(friend);
    await expect.poll(() => ticked(page)).toBe('xx...x');

    says('Your computer has to be on');
    says('Keep the command window open and the computer awake. The project comes from there.');
    await settled(friend);
    await server.stop();
    const gone = (p: Page): Promise<unknown> =>
      p.waitForFunction(() => (window as any).tandem?.session?.getMeta().status !== 'connected');
    await gone(friend);
    says('To stop, close the command window. The project stays in your browser and in your friends’.');
    for (const p of [page, friend]) {
      await p.reload();
      await p.waitForFunction(() => !!(window as any).tandem?.session?.player);
      await expect.poll(() => clips(p)).toHaveLength(1);
    }
    await addTitle(friend, 'Meanwhile');
    await settled(friend);

    says(
      'Another day, paste the same line again. Press Copy new link in the page that opens and send it to your friends: the old one has usually stopped working.',
    );
    says(
      'This link lets them change everything. For somebody who should only comment or watch, open the project, press Share and choose first.',
    );
    says('What they changed meanwhile arrives when they open it.');
    const project = await idOf(page);
    server = await startServer(server);
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    // It is the program of the last time, with its key: there is nothing to press before this.
    await page.goto(server.connect);
    await page.getByRole('button', { name: 'Copy new link' }).click();
    const link = (): Promise<string> => page.evaluate(() => navigator.clipboard.readText());
    await expect.poll(link).toContain(encodeURIComponent(server.address));
    await friend.goto(await link());
    await connected(friend);
    expect(await inPage(friend, 'return t.session.getMeta().role;')).toBe('editor');
    await page.goto(`${HOSTED}#/p/${project}`);
    await connected(page);
    await expect.poll(() => titles(page)).toEqual(['Meanwhile']);

    // What is left is the same as in an editor with a server.
    says('Together in a project');
    // The browser notes each request that got nowhere while there was no server, and the one that asks
    // a server whether it takes the key, which is meant to be refused.
    expect(errors.filter((e) => !e.includes('Failed to load resource'))).toEqual([]);
  });

  test('the row says whose computer a project comes from, also when it is one’s own', async ({ browser }) => {
    const server = await startServer();
    const { page: owner } = await person(browser);
    await connectTo(owner, server);
    await newProject(owner, HOSTED);
    await owner.locator('.topbar').getByRole('button', { name: 'Share', exact: true }).click();
    const dialog = owner.getByRole('dialog');
    await dialog.getByLabel('Your name, as friends see it').fill('Mia');
    await dialog.getByRole('button', { name: 'Share this project' }).click();
    await connected(owner);
    const link = await invite(owner);

    const { page: friend } = await person(browser);
    await friend.goto(link);
    await expect(joined(friend)).toContainText('You are in Untitled project, shared by Mia. You can change');
    // The host again, in a browser that has nothing yet but the way to their computer.
    const { page: again } = await person(browser);
    await connectTo(again, server);
    await again.goto(link);
    await expect(joined(again)).toContainText(
      'You are in Untitled project, shared from your computer. You can change',
    );
  });

  test('tells the truth about where projects are, and what they take up', async ({ browser }) => {
    const { page } = await person(browser);
    await page.goto(HOSTED);
    await page.getByRole('banner').getByRole('button', { name: 'Guide' }).click();
    const says = await read(page, 'Good to know');
    await closeGuide(page);
    says(
      'They are not in another browser or on another computer, except for the ones that are shared: those are on the computer they are shared from as well. If you clear',
    );
    says('When you share from your computer');
    // What a guest may do without the server, and how it comes together, is in the page on joining.
    says(
      'When it sleeps, your friends lose the connection. Those who may change things can go on, and it all comes together when it is awake.',
    );
    says('None of it costs anything.');

    const server = await startServer();
    await connectTo(page, server);
    await newProject(page, HOSTED);
    await importFixtures(page, ['red.webm']);
    await page.locator('.topbar').getByRole('button', { name: 'Share', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Share this project' }).click();
    await page.waitForFunction(() => {
      const { session } = (window as any).tandem ?? {};
      return (
        session?.getMeta().shared && Object.values(session.store.get().assets).every((a: any) => a.uploaded)
      );
    });
    says(
      'A second copy of every video in a shared project, also of those your friends add, is kept in the folder .tandem in your home folder.',
    );
    const project = join(server.dataDir, 'projects', await idOf(page));
    const media = (): string[] =>
      existsSync(join(project, 'media')) ? readdirSync(join(project, 'media')) : [];
    await expect.poll(media).not.toEqual([]);
    says('Delete for everyone… removes it again.');
    await page.goto(`${HOSTED}#/`);
    await page
      .getByRole('button', { name: /^Options for/ })
      .first()
      .click();
    await page.getByRole('menuitem', { name: 'Delete for everyone…' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete for everyone' }).click();
    await expect.poll(media).toEqual([]);
  });

  test('says on the page about joining that it is somebody’s computer', async ({ page }) => {
    await page.goto(HOSTED);
    await page.getByRole('banner').getByRole('button', { name: 'Guide' }).click();
    const says = await read(page, 'Join a project');
    // Followed in the first test of this group, and for all the rest in the editor with a server.
    says(
      'you can go on while the computer the project is on is off, and your changes arrive when you are connected again. You may be sent a new link for that: open it in this same browser.',
    );
  });
});
