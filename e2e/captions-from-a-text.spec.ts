/**
 * Captions from a text, with their screens: made in the window, put right one by one and by tapping along
 * with the film, by mouse, by keyboard alone, on the phone and with others.
 */
import { expect, test, type Page } from '@playwright/test';
import { add, noise, voice } from '../packages/core/test/signals';
import { inPage, localProject, open, problems } from './compound-stage';
import { importFixtures, menuEntry, noReloads, submenu, trackErrors } from './helpers';
import { joins, owner } from './people';
import { importSounds, layOut, wav } from './sound-stage';

const SENTENCES = [
  'Hello and welcome to my kitchen.',
  'Today we bake a very simple bread.',
  'You need flour, water and salt.',
  'Nothing else belongs in it.',
  'Put it all in a bowl and stir.',
  'Then wait for about an hour.',
  'After that it goes into the oven.',
  'And now you can cut the first slice.',
];
/** Nobody says this: what comes near it is in the wrong place. */
const NOT_SAID =
  'This was cut out of the film, and so was the rest of the long paragraph about the history of ovens in the south of the country.';
const TEXT = SENTENCES.join(' ');
const LONGER = [...SENTENCES.slice(0, 4), NOT_SAID, ...SENTENCES.slice(4)].join(' ');

/** The seconds in which each sentence is said. */
const SAID = ((at) =>
  SENTENCES.map((text, i): [number, number] => {
    const from = at;
    const to = from + 0.2 * text.match(/[aeiouy]+/gi)!.length;
    at = to + 0.8 + (i % 3) * 0.3;
    return [from, to];
  }))(1);
const RATE = 16000;
const LASTS = Math.ceil(SAID.at(-1)![1] + 1);
const begins = (i: number): number => Math.round(30 * SAID[i][0]);

async function lay(page: Page): Promise<void> {
  await importFixtures(page, ['testsrc-long.mp4']);
  const film: string = await inPage(
    page,
    (t) => (Object.values(t.session.store.get().assets) as any[]).find((a) => a.kind === 'video').id,
  );
  const { 'Voice.wav': assetId } = await importSounds(page, {
    'Voice.wav': wav(add(voice(LASTS, SAID, RATE), noise(LASTS * RATE, 5, 0.01)), RATE),
  });
  const duration = 30 * LASTS;
  await layOut(
    page,
    [{ id: 'a1', track: { name: 'Voice' }, clips: [{ id: 'said', assetId, start: 0, duration }] }],
    [{ id: 'v1c', assetId: film, name: 'Kitchen', start: 0, duration: Math.min(duration, 780) }],
  );
  await inPage(page, (t) => t.cmd.zoomFit());
}

interface Caption {
  id: string;
  text: string;
  start: number;
  words: [number, string][] | null;
}
const captions = async (page: Page): Promise<Caption[]> =>
  Object.values((await open(page)).clips)
    .filter((c) => c.type === 'text')
    .sort((a, b) => a.start - b.start)
    .map((c) => ({
      id: c.id,
      text: c.text!.content.replace(/\n/g, ' '),
      start: c.start,
      words: c.text!.words as Caption['words'],
    }));
const startOf = async (page: Page, text: string): Promise<number> =>
  (await captions(page)).find((c) => c.text.startsWith(text))!.start;
const toast = (page: Page, text: string | RegExp) => page.locator('.toast', { hasText: text });
const check = (page: Page) => page.getByRole('group', { name: 'Check the captions' });
const tapping = (page: Page) => page.getByRole('group', { name: 'Tap along' });
const steps = (page: Page): Promise<number> =>
  inPage(page, (t) => t.session.store.undoManager.undoStack.length);
const seek = (page: Page, frame: number): Promise<void> =>
  inPage(page, (t, frame) => t.session.player.seek(frame), frame);
const playing = (page: Page): Promise<boolean> => inPage(page, (t) => t.session.player.getState().playing);
/** The film has come a little further than `frame`: somebody hears a word and presses. */
const heard = (page: Page, frame: number): Promise<unknown> =>
  page.waitForFunction((at) => (window as any).tandem.session.player.getFrame() >= at, frame + 5, {
    polling: 'raf',
  });
/** Have nothing be heard until `(window).hear()` is called, or it is given up. */
const hold = (page: Page): Promise<void> =>
  inPage(page, (t) => {
    const { library } = t.session.thumbs;
    const open = library.open.bind(library);
    const w = window as any;
    const until = new Promise<void>((go) => (w.hear = go));
    library.open = async (...args: unknown[]) => {
      await until;
      return open(...args);
    };
  });
async function fromText(page: Page, text: string): Promise<void> {
  await page.getByRole('tab', { name: 'Titles' }).click();
  await page.getByRole('button', { name: 'From a text…' }).click();
  await page.getByRole('textbox', { name: 'What is said' }).fill(text);
  await page.getByRole('button', { name: 'Make captions' }).click();
}

test('a pasted text becomes captions, and those that may be off are put right one by one', async ({
  page,
}) => {
  const errors = trackErrors(page);
  await localProject(page);
  await lay(page);
  await hold(page);
  await page.getByRole('tab', { name: 'Titles' }).click();
  await page.getByRole('button', { name: 'From a text…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Captions from a text' });
  const make = dialog.getByRole('button', { name: 'Make captions' });
  await expect(make).toHaveAccessibleDescription('Paste the text first.');
  const field = dialog.getByRole('textbox', { name: 'What is said' });
  await expect(field).toBeFocused();
  await field.fill(LONGER);
  await make.click();

  // It can be given up, and what was pasted is still there.
  const bar = page.locator('.tl__toolbar');
  await expect(bar.getByRole('progressbar', { name: 'Making the captions…' })).toBeVisible();
  await bar.getByRole('button', { name: 'Stop' }).click();
  await expect(bar.getByRole('progressbar')).toHaveCount(0);
  expect(await captions(page)).toEqual([]);
  await page.getByRole('button', { name: 'From a text…' }).click();
  await expect(field).toHaveValue(LONGER);
  const before = await steps(page);
  await make.click();
  await page.evaluate(() => (window as any).hear());
  await expect(toast(page, /^Added \d+ captions, lined up roughly with the voice\./)).toBeVisible();
  expect(await steps(page)).toBe(before + 1);
  const made = await captions(page);
  expect(made.map((c) => c.text).join(' ')).toBe(LONGER);
  expect(Math.abs(made[0].start - begins(0))).toBeLessThan(6);
  // The words are written with the frames they are said at, for a style in which they light up.
  for (const { text, words } of made) expect(words!.map(([, word]) => word).join(' ')).toBe(text);

  // The first that may be off is shown at once, and each has a mark on its lane.
  const line = check(page);
  await expect(line).toContainText(/1 of \d+ to check/);
  const marks = page.locator('[data-chip="check"]');
  const many = Number(/1 of (\d+)/.exec(await line.innerText())![1]);
  await expect(marks).toHaveCount(many);
  const at = await inPage(page, (t) => t.ui.getState().selection[0]);
  const first = made.find((c) => c.id === at)!;
  await expect(line).toContainText(first.text);
  expect(await inPage(page, (t) => t.session.player.getFrame())).toBe(first.start);

  // It begins where the playhead is put, and those behind it are lined up anew, all in one step.
  await seek(page, first.start - 12);
  await line.getByRole('button', { name: 'It begins here' }).click();
  await expect(toast(page, /^Moved the caption and lined up \d+ others? anew\./)).toBeVisible();
  const moved = await captions(page);
  expect(moved.find((c) => c.id === at)!.start).toBe(first.start - 12);
  expect(await steps(page)).toBe(before + 2);
  await expect(page.locator(`[data-clip="${at}"] [data-chip="check"]`)).toHaveCount(0);
  await toast(page, 'Moved the caption').getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => captions(page)).toEqual(made);
  // Undone, it is to be looked at again.
  await expect(page.locator(`[data-clip="${at}"] [data-chip="check"]`)).toHaveCount(1);

  await line.getByRole('button', { name: 'Hear it' }).click();
  await expect.poll(() => playing(page)).toBe(true);
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  // Round they go, one after the other, and one that is right is not come to again.
  await line.getByRole('button', { name: 'Previous caption to check' }).click();
  await expect(line).toContainText(`${many} of ${many} to check`);
  await line.getByRole('button', { name: 'Next caption to check' }).click();
  await expect(line).toContainText(`1 of ${many} to check`);
  // While the frame of a zoom is over the picture, its line is the only one, and this one is back after it.
  await page.getByRole('button', { name: 'Zoom', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Zoom here' })).toBeVisible();
  await expect(line).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(line).toContainText(`1 of ${many} to check`);
  // Whoever presses another on its lane means that one, and goes on from there.
  await page.locator(`[data-clip="${made[1].id}"]`).click({ position: { x: 8, y: 30 } });
  await expect(line).toContainText(made[1].text);
  await expect(line).toContainText(`${many} to check`);
  await line.getByRole('button', { name: 'Next caption to check' }).click();
  await expect(line).toContainText(`1 of ${many} to check`);
  await expect(line).toContainText(first.text);
  await line.getByRole('button', { name: 'It is right' }).click();
  await expect(marks).toHaveCount(many - 1);
  await expect(line).toContainText(`1 of ${many - 1} to check`);
  await expect(line).not.toContainText(first.text);
  // In a narrow window it is no higher than its text and one row of buttons.
  await page.setViewportSize({ width: 800, height: 500 });
  await expect.poll(async () => (await line.boundingBox())!.height).toBeLessThan(90);
  await line.getByRole('button', { name: 'Close' }).click();
  await expect(line).toHaveCount(0);
  await expect(marks).toHaveCount(0);
  expect(problems(errors)).toEqual([]);
});

test('tapping along puts each caption where the space bar was pressed', async ({ page }) => {
  const errors = trackErrors(page);
  await localProject(page);
  await lay(page);
  await fromText(page, LONGER);
  await expect(toast(page, /^Added \d+ captions/)).toBeVisible();
  const made = await captions(page);
  const before = await steps(page);
  // From the menu of one: the first that nobody says is where it goes wrong.
  const from = made.findIndex((c) => c.text.startsWith('Put it all'));
  const [bowl, wait] = [begins(4), begins(5)];
  expect(from).toBeGreaterThan(3);
  await page.locator(`[data-clip="${made[from].id}"]`).click({ button: 'right', position: { x: 8, y: 30 } });
  await (await submenu(page, 'Captions')).getByRole('menuitem', { name: 'Tap along from this one' }).click();

  const line = tapping(page);
  await expect(line).toContainText('Press the space bar when you hear:');
  await expect(line).toContainText(made[from].text);
  await expect(line).toContainText(`0 of ${made.length - from}`);
  await expect(line.getByRole('button', { name: 'Done' })).toHaveAccessibleDescription(
    'No caption has been tapped yet.',
  );
  // Whoever wants to hear something before it goes back a little.
  await seek(page, bowl - 40);
  await heard(page, bowl);
  await page.keyboard.press('Space');
  await expect(line).toContainText(`1 of ${made.length - from}`);
  await expect(line).toContainText(made[from + 1].text);
  // Pressed once too often: back, and the film goes back as well.
  await page.keyboard.press('Space');
  await expect(line).toContainText(`2 of ${made.length - from}`);
  await page.keyboard.press('Backspace');
  await expect(line).toContainText(`1 of ${made.length - from}`);
  // Undo means the press as well, and not the captions.
  await page.keyboard.press('Space');
  await expect(line).toContainText(`2 of ${made.length - from}`);
  await page.keyboard.press('Control+z');
  await expect(line).toContainText(`1 of ${made.length - from}`);
  expect(await captions(page)).toEqual(made);
  await heard(page, wait);
  await page.keyboard.press('Space');
  // Nothing has changed yet, and the space bar has not stopped the film.
  expect(await playing(page)).toBe(true);
  expect(await captions(page)).toEqual(made);
  await page.keyboard.press('Enter');
  await expect(toast(page, /^Put 2 captions where you tapped and lined up \d others? anew\./)).toBeVisible();
  expect(await steps(page)).toBe(before + 1);
  expect(await playing(page)).toBe(false);
  expect(Math.abs((await startOf(page, 'Put it all')) - bowl)).toBeLessThan(9);
  expect(Math.abs((await startOf(page, made[from + 1].text)) - wait)).toBeLessThan(9);
  const tapped = await captions(page);
  expect(tapped.slice(0, from).map((c) => c.start)).toEqual(made.slice(0, from).map((c) => c.start));
  await toast(page, 'where you tapped').getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => captions(page)).toEqual(made);
  expect(await steps(page)).toBe(before);

  // Escape leaves everything as it was, and what was tapped is not lost for that.
  await inPage(page, (t, id) => void t.cmd.tapCaptions(id), made[from].id);
  await heard(page, made[from].start - 20);
  await page.keyboard.press('Space');
  await expect(line).toContainText(`1 of ${made.length - from}`);
  await page.keyboard.press('Escape');
  await expect(line).toHaveCount(0);
  expect(await captions(page)).toEqual(made);
  await toast(page, 'The captions are as they were.').getByRole('button', { name: 'Go on tapping' }).click();
  await expect(line).toContainText(`1 of ${made.length - from}`);
  await expect(line).toContainText('Paused. Press the space bar to go on.');
  await page.keyboard.press('Space');
  await expect.poll(() => playing(page)).toBe(true);
  await line.getByRole('button', { name: 'Cancel' }).click();
  // The space bar is the one that plays again.
  await expect(line).toHaveCount(0);
  await page.keyboard.press('Space');
  await expect.poll(() => playing(page)).toBe(true);
  await page.keyboard.press('Space');
  await expect.poll(() => playing(page)).toBe(false);

  // Leaving the project ends it, and the space bar is free again.
  await inPage(page, (t) => void t.cmd.tapCaptions());
  await expect(line).toBeVisible();
  await page.getByRole('button', { name: 'All projects' }).click();
  await expect(page.locator('.tl')).toHaveCount(0);
  await page.goBack();
  await expect(page.locator('.tl')).toBeVisible();
  await expect.poll(async () => (await captions(page)).length).toBe(made.length);
  await expect(line).toHaveCount(0);
  expect(problems(errors)).toEqual([]);
});

test('the picture is not zoomed while somebody taps along: Enter and Escape are for one of them', async ({
  page,
}) => {
  const errors = trackErrors(page);
  await localProject(page);
  await lay(page);
  await fromText(page, TEXT);
  await expect(toast(page, /^Added \d+ captions/)).toBeVisible();
  await inPage(page, (t) => void t.cmd.tapCaptions());
  const line = tapping(page);
  await expect(line).toContainText('Press the space bar when you hear:');
  await heard(page, 30);
  await page.keyboard.press('Space');
  await expect(line).toContainText('1 of');

  const why = 'Captions are being tapped. Press Done or Cancel under the picture first.';
  const button = page.locator('.transport [data-zoom]');
  const bar = page.getByRole('group', { name: 'Zoom in' });
  await expect(button).toHaveAccessibleDescription(new RegExp(why));
  await button.click({ force: true });
  await expect(bar).toHaveCount(0);
  await expect(line).toContainText('1 of');

  // Given up, the picture can be zoomed again, and going on with tapping takes that frame away.
  await page.keyboard.press('Escape');
  await expect(line).toHaveCount(0);
  await button.click();
  await expect(bar).toBeVisible();
  await toast(page, 'The captions are as they were.').getByRole('button', { name: 'Go on tapping' }).click();
  await expect(line).toContainText('1 of');
  await expect(bar).toHaveCount(0);
  expect(problems(errors)).toEqual([]);
});

test('the captions of an hour are lined up while the page goes on, and that can be stopped', async ({
  page,
}) => {
  const errors = trackErrors(page);
  await localProject(page);
  await lay(page);
  // Somebody who speaks for an hour, as if it had been listened to.
  const text: string = await inPage(page, (t) => {
    const { store, speech } = t.session;
    const { assetId } = store.get().clips.said;
    store.commit([
      { op: 'updateAsset', id: assetId, patch: { duration: 3600 } },
      { op: 'updateClip', id: 'said', patch: { duration: 30 * 3600 } },
    ]);
    const said: [number, number][] = [];
    for (let at = 1, i = 0; at < 3590; i++) {
      said.push([at, at + 1.5 + ((i * 7) % 11) / 3]);
      at = said[i][1] + 0.3 + ((i * 5) % 7) / 6;
    }
    Object.assign(speech, {
      known: () => said,
      said: () => said,
      unheard: () => false,
      ready: async () => {},
    });
    const words = 'then we went along the river and somebody told a long story about boats'.split(' ');
    return Array.from({ length: 9000 }, (_, i) => words[(i * 5) % 14] + (i % 11 === 10 ? '.' : '')).join(' ');
  });
  const bar = page.locator('.tl__work');
  await fromText(page, text);
  await expect(bar).toContainText(/Making the captions….*[1-9]\d? %/s);
  await expect(toast(page, /^Added \d+ captions/)).toBeVisible({ timeout: 60_000 });
  const made = await captions(page);
  expect(made.length).toBeGreaterThan(400);

  // "It begins here" on an early one lines up all the others. Stopped, it has changed nothing.
  await inPage(page, (t, id) => t.ui.getState().select([id]), made[4].id);
  await seek(page, made[4].start + 30);
  const before = await steps(page);
  const here = check(page).getByRole('button', { name: 'It begins here' });
  await here.click();
  await expect(bar).toContainText(/Lining up the captions….*[1-9]\d? %/s);
  await bar.getByRole('button', { name: 'Stop' }).click();
  await expect(bar).toHaveCount(0);
  expect(await captions(page)).toEqual(made);
  await here.click();
  await expect(toast(page, /^Moved the caption and lined up \d+ others anew\./)).toBeVisible({
    timeout: 60_000,
  });
  expect((await captions(page))[4].start).toBe(made[4].start + 30);
  expect(await steps(page)).toBe(before + 1);

  // What was tapped is still there when the lining up after it was stopped.
  await inPage(page, (t, id) => void t.cmd.tapCaptions(id), made[4].id);
  await heard(page, made[4].start);
  await page.keyboard.press('Space');
  await expect(tapping(page)).toContainText(/1 of \d+/);
  await page.keyboard.press('Enter');
  await bar.getByRole('button', { name: 'Stop' }).click();
  await expect(tapping(page)).toContainText(/1 of \d+/);
  await page.keyboard.press('Enter');
  await expect(toast(page, /^Put 1 caption where you tapped/)).toBeVisible({ timeout: 60_000 });
  await expect(tapping(page)).toHaveCount(0);
  expect(await steps(page)).toBe(before + 2);
  expect(problems(errors)).toEqual([]);
});

test('a window that opens stops the film, and the line is there afterwards as it was', async ({ page }) => {
  const errors = trackErrors(page);
  await localProject(page);
  await lay(page);
  await fromText(page, LONGER);
  const plays = async (): Promise<void> => {
    const at = await inPage(page, (t) => t.session.player.getFrame());
    await heard(page, at);
    expect(await playing(page)).toBe(true);
  };
  /** Open a window and close it again. The film stops with it and does not go on by itself. */
  const aside = async (open: () => Promise<void>): Promise<void> => {
    await plays();
    await open();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect.poll(() => playing(page)).toBe(false);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(await playing(page)).toBe(false);
  };
  const press = (name: string) => () => page.getByRole('button', { name, exact: true }).first().click();

  await check(page).getByRole('button', { name: 'Hear it' }).click();
  await aside(press('Export'));
  await expect(check(page)).toContainText(/1 of \d+ to check/);

  await check(page).getByRole('button', { name: 'Tap along' }).click();
  await plays();
  await page.keyboard.press('Space');
  await expect(tapping(page)).toContainText('1 of');
  for (const open of [press('Share'), press('Export'), () => page.keyboard.press('Shift+/')]) {
    await aside(open);
    // Escape was for the window. What was tapped is still there, and the space bar goes on from it.
    await expect(tapping(page)).toContainText('Paused. Press the space bar to go on.');
    await expect(tapping(page)).toContainText('1 of');
    await page.keyboard.press('Space');
  }
  // What is done from the palette is done to the film behind it, which goes on.
  await plays();
  await page.keyboard.press('Control+k');
  await expect(page.getByRole('combobox')).toBeFocused();
  await plays();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('combobox')).toHaveCount(0);

  // The source monitor lies over the line: the keys are for the file then, and Escape puts it away.
  await inPage(page, (t) => {
    const { assets } = t.session.store.get();
    t.cmd.openSource(Object.keys(assets).find((id) => assets[id].kind === 'video'));
  });
  const file = page.locator('.source__screen');
  await expect(file).toBeVisible();
  const button = (name: string) => page.locator('.transport').getByRole('button', { name, exact: true });
  await expect(button('Pause')).toBeVisible();
  const count = (await tapping(page).textContent())!;
  await page.keyboard.press('Space');
  await expect(button('Play')).toBeVisible();
  expect(await playing(page)).toBe(false);
  await page.keyboard.press('Escape');
  await expect(file).toHaveCount(0);
  await expect(tapping(page)).toHaveText(count);
  expect(problems(errors)).toEqual([]);
});

test('no notice lies on the line under the picture, in the smallest window', async ({ page }) => {
  const errors = trackErrors(page);
  await localProject(page);
  await lay(page);
  await fromText(page, LONGER);
  await expect(check(page)).toBeVisible();
  await page.setViewportSize({ width: 640, height: 400 });
  /** Something to say, and how much of the line is under what is said. */
  const covered = async (): Promise<number> => {
    await inPage(page, (t) => {
      t.ui.getState().select(Object.keys(t.session.store.get().clips).slice(0, 1));
      t.cmd.copy();
    });
    await expect(toast(page, 'Copied 1 clip').last()).toBeVisible();
    return page.evaluate(() => {
      const line = document.querySelector('.capbar')!.getBoundingClientRect();
      return [...document.querySelectorAll('.toast')]
        .map((el) => el.getBoundingClientRect())
        .filter((n) => n.height && n.left < line.right && n.right > line.left)
        .filter((n) => n.top < line.bottom && n.bottom > line.top).length;
    });
  };
  await expect.poll(covered).toBe(0);
  await check(page).getByRole('button', { name: 'Tap along' }).click();
  await expect(tapping(page)).toBeVisible();
  await expect.poll(covered).toBe(0);
  expect(problems(errors)).toEqual([]);
});

test('the keyboard alone makes captions, taps along and leaves them', async ({ page }) => {
  const errors = trackErrors(page);
  await localProject(page);
  await lay(page);
  const palette = async (query: string): Promise<void> => {
    await page.keyboard.press('Control+k');
    await page.getByRole('combobox').fill(query);
    await page.keyboard.press('Enter');
  };
  await palette('tap along');
  await expect(toast(page, 'There are no captions on the timeline.')).toBeVisible();
  await palette('next caption to check');
  await expect(toast(page, 'Only captions you have just made from a text are checked.')).toBeVisible();
  await palette('auto captions');
  await expect(page.getByRole('textbox', { name: 'What is said' })).toBeFocused();
  await page.keyboard.insertText(TEXT);
  await page.keyboard.press('Control+Enter');
  await expect(toast(page, /^Added 8 captions, lined up roughly with the voice\./)).toBeVisible();
  const made = await captions(page);
  made.forEach((c, i) => expect(Math.abs(c.start - begins(i)), c.text).toBeLessThan(9));

  // The caption that is seen at the playhead is the one that is meant.
  await seek(page, made[2].start + 10);
  await palette('it begins here');
  await expect(toast(page, 'Moved the caption')).toBeVisible();
  expect((await captions(page))[2].start).toBe(made[2].start + 10);
  await page.keyboard.press('Control+z');
  await expect.poll(() => captions(page)).toEqual(made);

  // A locked track is said at once, and not to somebody who has tapped for a while.
  await seek(page, 0);
  const lock = (locked: boolean): Promise<void> =>
    inPage(
      page,
      (t, locked) => {
        const { tracks } = t.session.store.get();
        const { id } = (Object.values(tracks) as any[]).find((one) => one.name === 'Captions');
        t.session.store.commit([{ op: 'updateTrack', id, patch: { locked } }]);
      },
      locked,
    );
  const line = tapping(page);
  await lock(true);
  await palette('tap along');
  await expect(toast(page, 'Captions is locked. Unlock it to move its captions.')).toBeVisible();
  await expect(line).toHaveCount(0);
  await lock(false);

  await palette('tap along');
  await expect(line).toContainText('0 of 8');
  await page.keyboard.press('Enter');
  await expect(toast(page, 'No caption has been tapped yet.')).toBeVisible();
  await expect(line).toContainText('0 of 8');
  await heard(page, begins(0));
  await page.keyboard.press('Space');
  // A window over it has the keys for itself.
  await page.keyboard.press('Control+k');
  await page.getByRole('combobox').press('Escape');
  await expect(page.getByRole('combobox')).toHaveCount(0);
  await expect(line).toContainText('1 of 8');
  // Locked by somebody meanwhile: what was tapped is still there when it is open again.
  await lock(true);
  await page.keyboard.press('Enter');
  await expect(toast(page, 'Captions is locked.')).toBeVisible();
  await expect(line).toContainText('1 of 8');
  await lock(false);
  await line.getByRole('button', { name: 'One back' }).focus();
  await page.keyboard.press('Enter');
  await expect(line).toContainText('0 of 8');
  await page.keyboard.press('Escape');
  await expect(line).toHaveCount(0);
  expect(await captions(page)).toEqual(made);
  expect(problems(errors)).toEqual([]);
});

test('captions that have their times out of a file keep them when one is moved', async ({ page }) => {
  const errors = trackErrors(page);
  await localProject(page);
  await lay(page);
  await page.getByRole('tab', { name: 'Titles' }).click();
  // Whoever looks for it in the library finds both ways.
  await page.getByRole('textbox', { name: 'Search titles and shapes' }).fill('srt');
  await expect(page.getByRole('button', { name: 'From a file…' })).toBeVisible();
  await page.getByRole('textbox', { name: 'Search titles and shapes' }).fill('');
  await page.getByRole('button', { name: 'From a text…' }).click();
  const at = (s: number): string => `00:00:${String(s).padStart(2, '0')},000`;
  const srt = SENTENCES.slice(0, 5)
    .map((text, i) => `${i + 1}\n${at(1 + 4 * i)} --> ${at(4 + 4 * i)}\n${text}\n`)
    .join('\n');
  await page.getByRole('textbox', { name: 'What is said' }).fill(srt);
  const dialog = page.getByRole('dialog', { name: 'Captions from a text' });
  await expect(dialog).toContainText('This text has times in it. They are kept as they are.');
  await dialog.getByRole('button', { name: 'Add captions' }).click();
  await expect.poll(async () => (await captions(page)).map((c) => c.start)).toEqual([30, 150, 270, 390, 510]);

  const [, second] = await captions(page);
  await seek(page, 140);
  await page.locator(`[data-clip="${second.id}"]`).click({ button: 'right', position: { x: 8, y: 30 } });
  const menu = await submenu(page, 'Captions');
  await expect(menu.getByRole('menuitem', { name: 'Next one to check' })).toHaveAccessibleDescription(
    'Only captions you have just made from a text are checked.',
  );
  await menu.getByRole('menuitem', { name: 'It begins here, at the playhead' }).click();
  await expect(toast(page, /^Moved the caption\./)).toBeVisible();
  expect((await captions(page)).map((c) => c.start)).toEqual([30, 140, 270, 390, 510]);
  // A title is none of them.
  await page.locator('[data-clip="v1c"]').click({ button: 'right' });
  await expect(menuEntry(page, 'Copy')).toBeVisible();
  await expect(menuEntry(page, 'Captions')).toHaveCount(0);
  expect(problems(errors)).toEqual([]);
});

test('a text that is read from the right is read from the right in the line as well', async ({ page }) => {
  await localProject(page);
  await lay(page);
  await fromText(page, 'مرحبا بكم في مطبخي. اليوم نخبز خبزا بسيطا جدا.');
  await expect(toast(page, /^Added \d+ captions/)).toBeVisible();
  await inPage(page, (t) => void t.cmd.tapCaptions());
  const line = tapping(page);
  await expect(line.getByText(/[\u0600-\u06ff]/)).toHaveCSS('direction', 'rtl');
  // The line around it is not.
  await expect(line.locator('p').first()).toHaveCSS('direction', 'ltr');
});

test('others see the captions come, and may take them away while somebody taps along', async ({
  browser,
}) => {
  const ada = await owner(browser);
  await lay(ada.page);
  const ben = await joins(browser, ada.page, 'Ben');
  await fromText(ada.page, TEXT);
  await expect(toast(ada.page, /^Added 8 captions/)).toBeVisible();
  const made = await captions(ada.page);
  await expect.poll(() => captions(ben.page)).toEqual(made);
  // What somebody has not made has no marks and no line.
  await expect(check(ben.page)).toHaveCount(0);

  await seek(ada.page, 0);
  await inPage(ada.page, (t) => void t.cmd.tapCaptions());
  const line = tapping(ada.page);
  await heard(ada.page, begins(0));
  await ada.page.keyboard.press('Space');
  await expect(line).toContainText('Today we bake');
  await inPage(ben.page, (t, id) => t.session.store.commit([{ op: 'removeClip', id }]), made[1].id);
  await expect(line).toContainText('You need flour');
  await ada.page.keyboard.press('Enter');
  await expect(toast(ada.page, /^Put 1 caption where you tapped/)).toBeVisible();
  await expect.poll(async () => (await captions(ben.page)).length).toBe(7);

  // Who may only look is told so, and not asked for a text.
  const cy = await joins(browser, ada.page, 'Cy', 'viewer');
  await cy.page.getByRole('tab', { name: 'Titles' }).click();
  await cy.page.getByRole('button', { name: 'From a text…' }).click();
  await expect(cy.page.locator('.toast')).toBeVisible();
  await expect(cy.page.getByRole('dialog')).toHaveCount(0);
  await inPage(cy.page, (t) => void t.cmd.tapCaptions());
  await expect(tapping(cy.page)).toHaveCount(0);

  // Everybody else takes the captions away: there is nothing left that the line could be about.
  await inPage(ada.page, (t) => void t.cmd.tapCaptions());
  await expect(line).toBeVisible();
  await inPage(ben.page, (t) => {
    const { tracks } = t.session.store.get();
    const { id } = (Object.values(tracks) as any[]).find((one) => one.name === 'Captions');
    t.session.store.commit([{ op: 'removeTrack', id }]);
  });
  await expect(line).toHaveCount(0);
  for (const one of [ada, ben, cy]) {
    expect(problems(one.errors)).toEqual([]);
    await one.leave();
  }
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true });

  test('the captions are made, checked and tapped with buttons that a finger meets', async ({ page }) => {
    const errors = trackErrors(page);
    await noReloads(page);
    await page.route('**/api/health', (route) => route.abort());
    await page.goto('/');
    await page.getByRole('button', { name: 'Look around anyway' }).tap();
    await page.locator('.starter').first().tap();
    await page.waitForFunction(() => !!(window as any).tandem?.session?.player);
    await lay(page);
    await page
      .getByRole('button', { name: 'Library' })
      .or(page.getByRole('tab', { name: 'Library' }))
      .tap();
    await page.getByRole('tab', { name: 'Titles' }).tap();
    await page.getByRole('button', { name: 'From a text…' }).tap();
    await page.getByRole('textbox', { name: 'What is said' }).fill(LONGER);
    await page.getByRole('button', { name: 'Make captions' }).tap();
    const line = check(page);
    await expect(line).toContainText(/1 of \d+ to check/);
    // Upright, and on its side, where the line has half of the window.
    const fits = async (names: string[]): Promise<void> => {
      for (const size of [
        { width: 640, height: 360 },
        { width: 390, height: 664 },
      ]) {
        await page.setViewportSize(size);
        await expect(page.locator('.app')).toHaveAttribute('data-form', size.width > 500 ? 'beside' : 'one');
        const line = (await page.locator('.capbar').boundingBox())!;
        for (const name of names) {
          const box = (await page
            .locator('.capbar')
            .getByRole('button', { name, exact: true })
            .boundingBox())!;
          expect(box.height, name).toBeGreaterThanOrEqual(44);
          expect(box.x, name).toBeGreaterThanOrEqual(line.x);
          expect(box.x + box.width, `${name}, ${size.width}`).toBeLessThanOrEqual(line.x + line.width);
        }
        // There is still a picture over it.
        const box = (await page.locator('.viewer canvas').first().boundingBox())!;
        expect(box.height).toBeGreaterThan(100);
      }
    };
    await fits(['Hear it', 'It begins here', 'It is right', 'Tap along', 'Close']);
    await line.getByRole('button', { name: 'Tap along' }).tap();
    await expect(tapping(page)).toContainText('Press the button when you hear:');
    await fits(['It begins now', 'One back', 'Done', 'Cancel']);
    await tapping(page).getByRole('button', { name: 'It begins now' }).tap();
    await expect(tapping(page)).toContainText('1 of');
    await tapping(page).getByRole('button', { name: 'Done' }).tap();
    await expect(toast(page, 'Put 1 caption where you tapped')).toBeVisible();
    expect(problems(errors)).toEqual([]);
  });
});
