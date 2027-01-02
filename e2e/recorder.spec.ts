/**
 * “Record…”: the screen, a camera, a microphone and the sound of the computer into the open project, with
 * what is asked before, what is shown meanwhile, and what is offered after the browser went down under it.
 * What is recorded comes from the devices that Chromium makes up. The works are in recording.spec.ts.
 */
import { expect, test, type Page } from '@playwright/test';
import { dockTab, importFixtures, newProject, noReloads, trackErrors } from './helpers';
import { joins, owner } from './people';

test.setTimeout(120_000);

const NAME = 'Record screen, camera or sound…';
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Record', exact: true });
const part = (page: Page, name: string) => dialog(page).getByRole('switch', { name });
const press = (page: Page, name: string) => dialog(page).getByRole('button', { name }).click();
const bar = (page: Page) => page.getByRole('region', { name: 'Recording' });
const toast = (page: Page, text: string | RegExp) => page.locator('.toast', { hasText: text });
const left = (page: Page) => page.locator('.left-recording');

/** Remember every track the browser gives, so that a test can take one away as the browser would. */
const watchTracks = (page: Page) =>
  page.addInitScript(() => {
    const given: MediaStreamTrack[] = ((window as any).given = []);
    for (const name of ['getUserMedia', 'getDisplayMedia'] as const) {
      const real = navigator.mediaDevices[name].bind(navigator.mediaDevices);
      navigator.mediaDevices[name] = async (c: any) => {
        const refuse = (window as any).refuse?.(name, c);
        if (refuse) throw new DOMException('no', refuse);
        const stream = await real(c);
        given.push(...stream.getTracks());
        return stream;
      };
    }
  });
/** The track is gone: the camera was pulled out, or the button of the browser was pressed. */
const takeAway = (page: Page, label: string) =>
  page.evaluate((label) => {
    const track = ((window as any).given as MediaStreamTrack[]).findLast((t) => t.label.startsWith(label))!;
    track.stop();
    track.dispatchEvent(new Event('ended'));
  }, label);

const project = (page: Page) =>
  page.evaluate(() => {
    const { store } = (window as any).tandem.session;
    const p = store.get();
    return {
      names: (Object.values(p.assets) as any[]).map((a) => a.name.replace(/\.(mkv|webm)$/, '')).sort(),
      starts: (Object.values(p.clips) as any[]).map((c) => c.start).sort((a, b) => a - b),
      steps: store.undoManager.undoStack.length,
    };
  });
const playhead = (page: Page, frame: number) =>
  page.evaluate((frame) => (window as any).tandem.session.player.seek(frame), frame);
/** How many recordings are on the device and in no project. */
const onDevice = (page: Page) =>
  page.evaluate(async () => {
    const path = '/src/state/recording.ts';
    return (await (await import(/* @vite-ignore */ path)).recordingsLeft()).length;
  });

test('from the empty project to the timeline, with the mouse', async ({ page }) => {
  const errors = trackErrors(page);
  await newProject(page);
  await page.evaluate(() => (window as any).tandem.cmd.addText({ content: 'Title' }));
  await playhead(page, 12);
  await page.getByRole('button', { name: 'Record…' }).click();
  await expect(part(page, 'Screen')).toBeChecked();
  await expect(part(page, 'Microphone')).toBeChecked();
  await expect(part(page, 'Camera')).not.toBeChecked();
  await expect(part(page, 'Computer sound')).not.toBeChecked();
  await part(page, 'Camera').click();
  await press(page, 'Start');

  // Who is in the picture sees it before it counts, and it can be seen from another tab.
  await expect(dialog(page).getByRole('timer')).toHaveText('3');
  await expect(dialog(page).getByLabel('Your camera')).toBeVisible();
  await expect(dialog(page)).toContainText('Screen, camera, microphone');
  expect(await page.title()).toBe('3… · Untitled project — Tandem');
  await expect(dialog(page)).toHaveCount(0, { timeout: 8000 });
  await expect(bar(page).getByRole('timer')).toHaveText('0:02', { timeout: 8000 });
  expect(await page.title()).toMatch(/^● 0:0\d · Untitled project — Tandem$/);
  // The editor is free meanwhile, and the buttons that began it end it.
  await expect(page.locator('.empty').getByRole('button', { name: 'Stop the recording' })).toBeEnabled();
  await playhead(page, 60);

  await bar(page).getByRole('button', { name: 'Stop' }).click();
  await expect(toast(page, 'The recording is on the timeline.')).toBeVisible({ timeout: 20_000 });
  await expect(bar(page)).toHaveCount(0);
  expect(await page.title()).toBe('Untitled project — Tandem');
  // Where the playhead was as it began, and in one step.
  expect(await project(page)).toEqual({
    names: ['Camera 1', 'Microphone 1.wav', 'Screen 1'],
    starts: [0, 12, 12, 12],
    steps: 2,
  });
  expect(await page.evaluate(() => (window as any).tandem.ui.getState().selection.length)).toBe(3);
  expect(await onDevice(page)).toBe(0);

  // The library has its button now, which knows what was chosen the last time.
  await page.locator('.lib__bar').getByRole('button', { name: NAME }).click();
  await expect(part(page, 'Camera')).toBeChecked();
  await press(page, 'Cancel');
  await expect(dialog(page)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('with the keyboard alone, from the palette to the clip on the timeline', async ({ page }) => {
  await newProject(page);
  await page.keyboard.press('ControlOrMeta+k');
  await page.keyboard.type('screencast');
  await expect(page.getByRole('option', { selected: true })).toContainText(NAME);
  await page.keyboard.press('Enter');
  await expect(part(page, 'Screen')).toBeFocused();
  await page.keyboard.press('Space');
  await expect(part(page, 'Screen')).not.toBeChecked();
  for (let n = 0; n < 8; n++) {
    if (
      await dialog(page)
        .getByRole('button', { name: 'Start' })
        .evaluate((el) => el === document.activeElement)
    )
      break;
    await page.keyboard.press('Tab');
  }
  await page.keyboard.press('Enter');
  await expect(dialog(page).getByRole('timer')).toBeVisible();
  // Escape gives it up while it is counted, and nothing is left of it.
  await expect(dialog(page).getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await page.waitForTimeout(3500);
  await expect(bar(page)).toHaveCount(0);
  expect(await page.title()).toBe('Untitled project — Tandem');
  expect(await onDevice(page)).toBe(0);

  await page.keyboard.press('ControlOrMeta+k');
  await page.keyboard.type('screencast');
  await page.keyboard.press('Enter');
  await dialog(page).getByRole('button', { name: 'Start' }).focus();
  await page.keyboard.press('Enter');
  await expect(bar(page).getByRole('timer')).toHaveText('0:02', { timeout: 10_000 });
  await page.keyboard.press('ControlOrMeta+k');
  await page.keyboard.type('stop the recording');
  await page.keyboard.press('Enter');
  await expect(toast(page, 'The recording is on the timeline.')).toBeVisible({ timeout: 20_000 });
  expect((await project(page)).names).toEqual(['Microphone 1.wav']);

  // Stopped at the bar, which goes with that, the keyboard goes on at the timeline.
  await page.locator('.lib__bar').getByRole('button', { name: NAME }).focus();
  await page.keyboard.press('Enter');
  await dialog(page).getByRole('button', { name: 'Start' }).focus();
  await page.keyboard.press('Enter');
  await expect(bar(page).getByRole('timer')).toHaveText('0:01', { timeout: 10_000 });
  // In the library the same button ends it.
  await expect(page.locator('.lib__bar').getByRole('button', { name: 'Stop the recording' })).toBeFocused();
  await bar(page).getByRole('button', { name: 'Stop' }).focus();
  await page.keyboard.press('Enter');
  await expect(bar(page)).toHaveCount(0);
  expect(
    await page.evaluate(() => document.activeElement?.closest('[data-part]')?.getAttribute('data-part')),
  ).toBe('timeline');
  await expect.poll(async () => (await project(page)).names.length, { timeout: 20_000 }).toBe(2);
});

test('what the browser refuses, or does not have, is said where it was pressed', async ({ page }) => {
  await watchTracks(page);
  await newProject(page);
  await page.getByRole('button', { name: 'Record…' }).click();
  await page.evaluate(() => {
    (window as any).refuse = (name: string) => name === 'getDisplayMedia' && 'NotAllowedError';
  });
  await press(page, 'Start');
  await expect(dialog(page).getByRole('alert')).toHaveText('Nothing was shared, so nothing is recorded.');
  // It can be pressed again at once.
  await page.evaluate(() => {
    (window as any).refuse = (_: string, c: any) => c.audio && !c.video && 'NotFoundError';
  });
  await press(page, 'Start');
  await expect(dialog(page).getByRole('alert')).toHaveText(/^No microphone was found\./);
  // The browser may have gone to what is shared, from where only the title is seen.
  expect(await page.title()).toBe('Not recording yet · Untitled project — Tandem');
  await page.evaluate(() => ((window as any).refuse = null));
  await press(page, 'Try again');
  await expect(dialog(page).getByRole('timer')).toBeVisible();
  await press(page, 'Cancel');

  await page.evaluate(() => {
    (window as any).refuse = (_: string, c: any) => c.audio && !c.video && 'NotFoundError';
  });
  await page.getByRole('button', { name: 'Record…' }).click();
  await press(page, 'Start');
  await press(page, 'Record without it');
  // What it counts down to is what will be there, and no microphone is.
  await expect(dialog(page).locator('.record-count .dialog__message')).toHaveText('Screen');
  await expect(bar(page)).toBeVisible({ timeout: 8000 });
  // No sound is recorded, so no level is shown.
  await expect(bar(page).locator('.recorder__level')).toHaveCount(0);
  await expect(bar(page).getByRole('timer')).toHaveText('0:01', { timeout: 8000 });
  await bar(page).getByRole('button', { name: 'Throw away…' }).click();
  const ask = page.getByRole('dialog', { name: 'Throw the recording away?' });
  await ask.getByRole('button', { name: 'Go on recording' }).click();
  await expect(bar(page)).toBeVisible();
  await bar(page).getByRole('button', { name: 'Throw away…' }).click();
  await ask.getByRole('button', { name: 'Throw away' }).click();
  await expect(bar(page)).toHaveCount(0);
  await expect.poll(() => onDevice(page)).toBe(0);
  expect((await project(page)).names).toEqual([]);

  // Nothing chosen is nothing to begin.
  await page.getByRole('button', { name: 'Record…' }).click();
  await part(page, 'Screen').click();
  await part(page, 'Microphone').click();
  await expect(dialog(page).getByRole('button', { name: 'Start' })).toHaveAccessibleDescription(
    'Choose what is to be recorded first.',
  );
});

test('a camera that is pulled out is said until the end, and the button of the browser ends it', async ({
  page,
}) => {
  await watchTracks(page);
  await newProject(page);
  await page.getByRole('button', { name: 'Record…' }).click();
  await part(page, 'Camera').click();
  await press(page, 'Start');
  await expect(bar(page).getByRole('timer')).toHaveText('0:02', { timeout: 12_000 });
  await takeAway(page, 'fake_device');
  await expect(bar(page).locator('.recorder__note')).toContainText('camera');
  await page.waitForTimeout(2500);
  await expect(bar(page).locator('.recorder__note')).toContainText('camera');
  await takeAway(page, 'screen');
  await expect(toast(page, 'The recording is on the timeline.')).toBeVisible({ timeout: 20_000 });
  await expect(bar(page)).toHaveCount(0);
  expect((await project(page)).names).toEqual(['Camera 1', 'Microphone 1.wav', 'Screen 1']);

  // Before it was begun, that is the same as taking it back.
  await page.locator('.lib__bar').getByRole('button', { name: NAME }).click();
  await press(page, 'Start');
  await expect(dialog(page).getByRole('timer')).toBeVisible();
  await takeAway(page, 'screen');
  await expect(toast(page, 'The screen is not shared any more, so nothing was recorded.')).toBeVisible();
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.locator('.lib__bar').getByRole('button', { name: NAME })).toBeEnabled();
});

test('it lies where the playhead was when it was asked for, and the next one has its pictures too', async ({
  page,
}) => {
  await newProject(page);
  await page.evaluate(() => (window as any).tandem.cmd.loadSample());
  await expect.poll(async () => (await project(page)).starts.length).toBe(5);
  const at = () => page.evaluate(() => Math.round((window as any).tandem.session.player.getFrame()));
  const lies = () =>
    page.evaluate(() => {
      const { assets, clips } = (window as any).tandem.session.store.get();
      return (Object.values(clips) as any[])
        .filter((c) => assets[c.assetId]?.name.startsWith('Screen'))
        .map((c) => [c.start, assets[c.assetId].fps]);
    });
  const record = async (n: number, meanwhile = async () => {}) => {
    await press(page, 'Start');
    await expect(bar(page).getByRole('timer')).toHaveText('0:01', { timeout: 20_000 });
    await meanwhile();
    await page.waitForTimeout(3000);
    await bar(page).getByRole('button', { name: 'Stop' }).click();
    await expect.poll(async () => (await lies()).length, { timeout: 30_000 }).toBe(n);
    await expect(page.locator('.lib__bar').getByRole('button', { name: NAME })).toBeEnabled();
  };
  const playing = () => page.evaluate(() => (window as any).tandem.session.player.getState().playing);
  const play = page.locator('.transport').getByRole('button', { name: /^Play/ });
  // Asked for while the film plays, which then waits: the film would go on for seconds under the countdown.
  await play.click();
  await page.waitForTimeout(500);
  await page.locator('.lib__bar').getByRole('button', { name: NAME }).click();
  await expect(dialog(page)).toBeVisible();
  expect(await playing()).toBe(false);
  const frame = await at();
  expect(frame).toBeGreaterThan(0);
  // A computer that plays the film as well is behind with the frames of the screen as it ends.
  await record(1, () => play.click());
  expect((await lies())[0][0]).toBe(frame);
  await page.evaluate(() => (window as any).tandem.session.player.pause());
  await page.locator('.lib__bar').getByRole('button', { name: NAME }).click();
  await record(2);
  // The made-up screen gives twenty frames a second. One that stands still is written once a second.
  for (const [, fps] of await lies()) expect(fps).toBeGreaterThan(5);
});

test('leaving the project ends it, and it is in the project afterwards', async ({ page }) => {
  await newProject(page);
  await page.evaluate(() => (window as any).tandem.cmd.renameProject('Holiday'));
  const id = await page.evaluate(() => (window as any).tandem.session.id);
  await page.getByRole('button', { name: 'Record…' }).click();
  await press(page, 'Start');
  await expect(bar(page).getByRole('timer')).toHaveText('0:02', { timeout: 12_000 });
  await page.goto('/#/');
  await expect(toast(page, 'The recording is in “Holiday”.')).toBeVisible({ timeout: 20_000 });
  await expect(bar(page)).toHaveCount(0);
  expect(await page.title()).toBe('Tandem');
  await page.goto(`/#/p/${id}`);
  await expect
    .poll(async () => (await project(page).catch(() => null))?.names, { timeout: 20_000 })
    .toEqual(['Microphone 1.wav', 'Screen 1']);
});

test('a crash loses nothing: it is offered in its project, and elsewhere it says where it belongs', async ({
  page,
  context,
}) => {
  await noReloads(context);
  const errors = trackErrors(page);
  const lost = await context.newPage();
  await newProject(lost);
  await lost.evaluate(() => (window as any).tandem.cmd.renameProject('Holiday'));
  const id = await lost.evaluate(() => (window as any).tandem.session.id);
  await importFixtures(lost, ['green.png']);
  await lost.evaluate(() => (window as any).tandem.cmd.addText({ content: 'Stays' }));
  await playhead(lost, 45);
  await lost.locator('.lib__bar').getByRole('button', { name: NAME }).click();
  await press(lost, 'Start');
  await expect(bar(lost).getByRole('timer')).toHaveText('0:07', { timeout: 20_000 });
  // While it runs, another tab does not take it for one that was left behind.
  await newProject(page);
  await page.waitForTimeout(500);
  await expect(left(page)).toHaveCount(0);
  const cdp = await context.newCDPSession(lost);
  await Promise.race([cdp.send('Page.crash').catch(() => {}), page.waitForTimeout(500)]);
  await expect.poll(() => onDevice(page), { timeout: 15_000 }).toBe(1);

  await page.reload();
  await expect(left(page)).toContainText(
    /^A recording from \d+ \w+, \d+:\d\d.* was not saved\. It was made in “Holiday”\./,
  );
  await expect(left(page).getByRole('button', { name: 'Take it in here' })).toBeVisible();
  await left(page).getByRole('button', { name: 'Not now' }).click();
  await expect(left(page)).toHaveCount(0);

  // In its own project it goes to where it would have gone.
  await page.goto(`/#/p/${id}`);
  await page.reload();
  await expect(left(page)).toContainText('was not saved.');
  await expect(left(page)).not.toContainText('It was made in');
  await left(page).getByRole('button', { name: 'Take it in', exact: true }).click();
  await expect(
    toast(page, 'Its last few seconds are missing. The recording is on the timeline.'),
  ).toBeVisible({
    timeout: 20_000,
  });
  await expect(left(page)).toHaveCount(0);
  const now = await project(page);
  expect(now.names).toEqual(['Microphone 1.wav', 'Screen 1', 'green.png']);
  expect(now.starts.filter((at) => at === 45)).toHaveLength(2);
  await expect.poll(() => onDevice(page)).toBe(0);
  expect(errors).toEqual([]);
});

test('one that was left behind can be thrown away, with the keyboard', async ({ page, context }) => {
  const lost = await context.newPage();
  await newProject(lost);
  await lost.getByRole('button', { name: 'Record…' }).click();
  await press(lost, 'Start');
  await expect(bar(lost).getByRole('timer')).toHaveText('0:05', { timeout: 20_000 });
  const cdp = await context.newCDPSession(lost);
  await Promise.race([cdp.send('Page.crash').catch(() => {}), page.waitForTimeout(500)]);
  await newProject(page);
  await expect.poll(() => onDevice(page), { timeout: 15_000 }).toBe(1);
  await page.reload();
  await left(page).getByRole('button', { name: 'Throw away…' }).focus();
  await page.keyboard.press('Enter');
  const ask = page.getByRole('dialog', { name: 'Throw the recording away?' });
  await expect(ask.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(left(page).getByRole('button', { name: 'Throw away…' })).toBeFocused();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(left(page)).toHaveCount(0);
  await expect.poll(() => onDevice(page)).toBe(0);
  await expect(page.locator('.empty').getByRole('button', { name: 'Import media' })).toBeFocused();
});

test('a browser that cannot record says so before anything is pressed', async ({ page }) => {
  await page.addInitScript(() => {
    (navigator.mediaDevices as any).getDisplayMedia = undefined;
  });
  await newProject(page);
  await page.getByRole('button', { name: 'Record…' }).click();
  await expect(part(page, 'Screen')).toHaveCount(0);
  await expect(dialog(page)).toContainText(
    'The screen cannot be recorded on this device. Chrome and Edge on a computer can.',
  );
  await press(page, 'Cancel');
  // Without anything it can record, the button is off and says why.
  await page.addInitScript(() => {
    (window as any).MediaStreamTrackProcessor = undefined;
  });
  await page.reload();
  const off = page.getByRole('button', { name: 'Record…' });
  await expect(off).toHaveAttribute('aria-disabled', 'true');
  await expect(off).toHaveAccessibleDescription(/^This browser cannot do that\./);
  await page.keyboard.press('ControlOrMeta+k');
  await page.keyboard.type('webcam');
  await page.keyboard.press('Enter');
  await expect(toast(page, 'This browser cannot do that.')).toBeVisible();
  await expect(dialog(page)).toHaveCount(0);
});

test('who may only watch is told why, and what one records the others have', async ({ browser }) => {
  const ada = await owner(browser);
  const bob = await joins(browser, ada.page, 'Bob', 'viewer');
  await importFixtures(ada.page, ['green.png']);
  const off = bob.page.locator('.lib__bar').getByRole('button', { name: NAME });
  await expect(off).toHaveAttribute('aria-disabled', 'true');
  await expect(off).toHaveAccessibleDescription(/view/i);

  await ada.page.locator('.lib__bar').getByRole('button', { name: NAME }).click();
  await press(ada.page, 'Start');
  await expect(bar(ada.page).getByRole('timer')).toHaveText('0:02', { timeout: 12_000 });
  await ada.page.locator('.lib__bar').getByRole('button', { name: 'Stop the recording' }).click();
  await expect(toast(ada.page, 'The recording is on the timeline.')).toBeVisible({ timeout: 20_000 });
  await expect
    .poll(async () => (await project(bob.page)).names, { timeout: 20_000 })
    .toEqual(['Microphone 1.wav', 'Screen 1', 'green.png']);
  expect([...ada.errors, ...bob.errors]).toEqual([]);
  await ada.leave();
  await bob.leave();
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true });
  test('nothing offers it', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Look around anyway' }).click();
    await page.locator('.starter').first().click();
    await dockTab(page, 'Library').tap();
    await expect(page.getByRole('button', { name: 'Import media' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Record…' })).toHaveCount(0);
  });
});
