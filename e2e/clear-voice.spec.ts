/** Clear voice by hand, by keyboard, in the menus, on the phone and with others in the project. */
import { expect, test, type Page } from '@playwright/test';
import { voice } from '../packages/core/test/signals';
import { add, noise } from '../packages/engine/test/recording';
import { group, inPage, problems } from './compound-stage';
import { dockTab, importFixtures, submenu, trackErrors } from './helpers';
import { joins, owner } from './people';
import { wav } from './sound-stage';
import { interview, intoClips, layInterview, onPhone, RATE } from './spoken-stage';

const strengths = (page: Page): Promise<number[]> =>
  inPage(page, (t) => ['s1', 's2', 's3'].map((id) => t.session.store.get().clips[id].clearVoice));
const steps = (page: Page): Promise<number> =>
  inPage(page, (t) => t.session.store.undoManager.undoStack.length);
const select = (page: Page, ids: string[]): Promise<void> =>
  inPage(page, (t, ids) => t.ui.getState().select(ids), ids);
const toggle = (page: Page) => page.locator('.insp').getByRole('switch', { name: 'Clear voice' });
const strength = (page: Page) =>
  page.locator('.insp').getByRole('slider', { name: 'Clear voice, how strong' });
/** What is said under the switch: other switches, such as the one for a steady picture, have a line as well. */
const line = (page: Page) =>
  page
    .locator('.insp .section')
    .filter({ has: page.getByRole('switch', { name: 'Clear voice' }) })
    .locator('.insp__line');
const lying = (page: Page, id: string) => page.locator(`[data-clip="${id}"]`);
const toast = (page: Page, text: string) => page.locator('.toast', { hasText: text });

/** Nothing is heard on this page until its `hear` is called. */
const hearsNothing = (page: Page): Promise<void> =>
  inPage(page, (t) => {
    const { speech } = t.session;
    const listen = speech.listen.bind(speech);
    const until = new Promise<void>((go) => ((window as any).hear = go));
    speech.listen = async (id: string, stopped: () => boolean) => {
      await until;
      return stopped() ? null : listen(id, stopped);
    };
  });

test('is switched on in the inspector, says what it does, and goes on all pieces of the take', async ({
  page,
}) => {
  const errors = trackErrors(page);
  await interview(page);
  // Press the picture: its sound is selected with it.
  await lying(page, 'v1').click({ position: { x: 40, y: 30 } });
  await expect(toggle(page)).not.toBeChecked();
  await expect(line(page)).toHaveText('Takes out a fan, hiss and hum. Music, people and traffic stay.');
  await expect(strength(page)).toHaveCount(0);
  await toggle(page).click();
  await expect(toggle(page)).toBeChecked();
  expect(await strengths(page)).toEqual([50, 0, 0]);
  await expect(line(page)).toHaveText('Takes out the 50 Hz hum and turns down the steady noise.');

  // The strength is set once, where the slider is let go of.
  const before = await steps(page);
  const box = (await strength(page).locator('..').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.7, box.y + box.height / 2, { steps: 4 });
  await page.mouse.move(box.x + box.width + 20, box.y + box.height / 2, { steps: 4 });
  await expect(strength(page)).toHaveAttribute('aria-valuenow', '100');
  expect(await strengths(page)).toEqual([50, 0, 0]);
  await page.mouse.up();
  expect(await strengths(page)).toEqual([100, 0, 0]);
  expect(await steps(page)).toBe(before + 1);

  // The noise would come and go at the cuts: one press has it gone everywhere.
  const all = page.getByRole('button', { name: 'Use for all 3 pieces of this take' });
  await all.click();
  expect(await strengths(page)).toEqual([100, 100, 100]);
  await expect(all).toHaveCount(0);
  await toast(page, 'Clear voice is at 100 in 3 clips.').getByRole('button', { name: 'Undo' }).click();
  expect(await strengths(page)).toEqual([100, 0, 0]);
  await toggle(page).click();
  expect(await strengths(page)).toEqual([0, 0, 0]);

  // Several clips of different strengths: the number says neither.
  await inPage(page, (t) => {
    t.cmd.setClearVoice(20, ['s1']);
    t.cmd.setClearVoice(70, ['s2']);
  });
  await select(page, ['s1', 's2']);
  await expect(toggle(page)).toBeChecked();
  await expect(page.locator('.insp').getByRole('textbox', { name: 'Clear voice, how strong' })).toHaveValue(
    '—',
  );
  expect(problems(errors)).toEqual([]);
});

test('the listening shows how far it is and can be stopped, and does not begin again by itself', async ({
  page,
}) => {
  await interview(page);
  await hearsNothing(page);
  await select(page, ['s1']);
  await toggle(page).click();
  const inspector = page.locator('.insp');
  const inBar = page.locator('.tl__toolbar').getByRole('progressbar');
  await expect(inspector.getByRole('progressbar')).toBeVisible();
  await expect(inBar).toHaveCount(0);
  await expect(page.locator('.toast--working')).toHaveCount(0);
  // It goes on while somebody works elsewhere, and the bar over the timeline has it then.
  await select(page, []);
  await expect(inBar).toBeVisible();
  await select(page, ['s1']);
  await expect(inBar).toHaveCount(0);
  await inspector.getByRole('button', { name: 'Stop' }).click();
  await expect(inspector.getByRole('progressbar')).toHaveCount(0);
  await expect(line(page)).toContainText('The noise is not taken out yet.');
  // What plays the clip would want to know the noise. It goes without.
  await inPage(page, (t) => t.cmd.togglePlay());
  await expect.poll(() => inPage(page, (t) => t.session.player.getFrame())).toBeGreaterThan(10);
  await inPage(page, (t) => t.cmd.togglePlay());
  expect(await inPage(page, (t) => t.session.speech.waiting.size)).toBe(0);
  await expect(page.locator('.working')).toHaveCount(0);

  // Switched off, there is nothing left to listen for.
  await inspector.getByRole('button', { name: 'Listen to it' }).click();
  await expect(inspector.getByRole('progressbar')).toBeVisible();
  await toggle(page).click();
  await expect(page.locator('.working')).toHaveCount(0);
  await toggle(page).click();
  await expect(inspector.getByRole('progressbar')).toBeVisible();
  await page.evaluate(() => (window as any).hear());
  await expect(line(page)).toHaveText('Takes out the 50 Hz hum and turns down the steady noise.');
});

test('an export says where some of the noise is still there, and does not call that a gap', async ({
  page,
}) => {
  // Somebody who talks beside a fan for fourteen seconds and never stops.
  const sound = add(voice(14, [[0, 14]], RATE), noise(14 * RATE, 3, 0.01));
  await interview(page, wav(sound, RATE));
  await inPage(page, (t) => {
    const without = ['v2', 'v3', 's2', 's3'];
    t.session.store.commit(without.map((id) => ({ op: 'removeClip', id })));
    t.cmd.setClearVoice(50, ['s1']);
  });
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByText('Audio only').click();
  await dialog.getByRole('button', { name: 'Export', exact: true }).click();
  await expect(dialog.getByRole('heading', { name: 'Export complete' })).toBeVisible({ timeout: 30_000 });
  await expect(dialog).toContainText('Everything is in the file, and some noise is still there.');
  await expect(dialog).toContainText(
    'Nobody pauses in “Interview.wav”, so Clear voice has taken out less of its noise.',
  );
  // It leads to the clip.
  await dialog.locator('.exp__place').click();
  await expect(dialog).toHaveCount(0);
  expect(await inPage(page, (t) => t.ui.getState().selection)).toContain('s1');
});

test('is found and set with the keyboard alone', async ({ page }) => {
  await interview(page);
  await intoClips(page);
  await page.keyboard.press('ArrowRight');
  await expect(lying(page, 's2')).toHaveAttribute('data-selected', 'true');
  for (const word of ['hum', 'hiss', 'background noise', 'noise reduction']) {
    await page.keyboard.press('Control+k');
    await page.keyboard.type(word);
    await expect(page.getByRole('option').first(), word).toHaveText(/^Clear voice: on or off/);
    if (word !== 'noise reduction') await page.keyboard.press('Escape');
  }
  await page.keyboard.press('Enter');
  await expect(toast(page, 'Clear voice is at 50.')).toBeVisible();
  expect(await strengths(page)).toEqual([0, 50, 0]);
  await toggle(page).focus();
  await page.keyboard.press('Tab');
  await expect(strength(page)).toBeFocused();
  const before = await steps(page);
  for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+ArrowRight');
  await expect(strength(page)).toHaveAttribute('aria-valuenow', '80');
  await expect.poll(() => strengths(page)).toEqual([0, 80, 0]);
  expect(await steps(page)).toBe(before + 1);
  await page.keyboard.press('Tab');
  await page.keyboard.type('35');
  await page.keyboard.press('Enter');
  expect(await strengths(page)).toEqual([0, 35, 0]);
});

test('stands in the menu of a picture, and says why where it cannot be used', async ({ page }) => {
  await interview(page);
  // The picture alone: what is done goes to the sound that is linked to it.
  await inPage(page, (t) => t.ui.getState().set({ linkedSelection: false }));
  await lying(page, 'v1').click({ button: 'right', position: { x: 40, y: 30 } });
  await submenu(page, 'Sound');
  const entry = page.getByRole('menuitemcheckbox', { name: 'Clear voice' });
  await expect(entry).toHaveAttribute('aria-checked', 'false');
  await entry.click();
  expect(await strengths(page)).toEqual([50, 0, 0]);
  await expect(page.locator('.insp').getByRole('button', { name: 'Audio' })).toBeVisible();
  await expect(toggle(page)).toBeChecked();
  await expect(page.locator('.insp').getByText('Volume')).toHaveCount(0);

  // On a locked track, and on a compound clip.
  await inPage(page, (t) => {
    t.session.store.commit([{ op: 'updateTrack', id: 'a1', patch: { locked: true } }]);
  });
  await lying(page, 'v1').click({ button: 'right', position: { x: 40, y: 30 } });
  await submenu(page, 'Sound');
  await expect(entry).toHaveAttribute('aria-description', 'Unlock Voice to change the sound there.');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(page.locator('.insp').getByRole('group', { name: 'Clear voice' })).toHaveAccessibleDescription(
    'Unlock Voice to change the sound there.',
  );
  await inPage(page, (t) => {
    t.session.store.commit([{ op: 'updateTrack', id: 'a1', patch: { locked: false } }]);
  });
  const made = await group(page, ['v2', 's2'], 'Answer');
  await select(page, [made.snd!]);
  await expect(page.locator('.insp').getByRole('group', { name: 'Clear voice' })).toHaveAccessibleDescription(
    'Open the compound clip to set Clear voice on the clips inside.',
  );
  // Nothing selected: the command says what it wants.
  await select(page, []);
  await inPage(page, (t) => t.cmd.toggleClearVoice());
  await expect(toast(page, 'Select a clip with sound.')).toBeVisible();
});

test('is seen by the others, who set it as well, and only read by somebody who may look', async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const ada = await owner(browser);
  await importFixtures(ada.page, ['testsrc-long.mp4']);
  await layInterview(ada.page);
  const bo = await joins(browser, ada.page, 'Bo');
  const cy = await joins(browser, ada.page, 'Cy', 'viewer');
  for (const { page } of [ada, bo, cy]) await select(page, ['s1']);
  await hearsNothing(cy.page);
  await toggle(ada.page).click();
  // Somebody who may look has the noise listened to as well. The bar over the timeline has the "Stop".
  await expect(line(cy.page)).toHaveText('Listening to the noise…');
  await expect(cy.page.locator('.tl__toolbar').getByRole('progressbar')).toBeVisible();
  await cy.page.evaluate(() => (window as any).hear());
  await expect(line(cy.page)).toHaveText('Takes out the 50 Hz hum and turns down the steady noise.');
  await expect(toggle(bo.page)).toBeChecked();
  await expect(line(bo.page)).toHaveText('Takes out the 50 Hz hum and turns down the steady noise.', {
    timeout: 20_000,
  });
  await bo.page.getByRole('button', { name: 'Use for all 3 pieces of this take' }).click();
  await expect.poll(() => strengths(ada.page)).toEqual([50, 50, 50]);
  // Undo takes back what this person did, and nothing of the other's.
  await ada.page.keyboard.press('Control+z');
  await expect.poll(() => strengths(bo.page)).toEqual([0, 50, 50]);
  await expect(toggle(cy.page)).not.toBeChecked();
  expect(await toggle(cy.page).evaluate((el) => !!el.closest('[inert]'))).toBe(true);
  for (const one of [ada, bo, cy]) {
    expect(one.errors).toEqual([]);
    await one.leave();
  }
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true });
  test('is switched on with a finger', async ({ page }) => {
    await onPhone(page);
    await lying(page, 'v1').tap({ position: { x: 20, y: 20 } });
    await dockTab(page, 'Inspector').tap();
    await toggle(page).scrollIntoViewIfNeeded();
    await toggle(page).tap();
    await expect(line(page)).toHaveText('Takes out the 50 Hz hum and turns down the steady noise.', {
      timeout: 20_000,
    });
    expect(await strengths(page)).toEqual([50, 0, 0]);
  });
});
