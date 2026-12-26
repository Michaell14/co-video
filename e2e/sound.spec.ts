/** Sound by hand and by keyboard: crossfades, the master strip, ducking and the volume line of a track. */
import { expect, test, type Page } from '@playwright/test';
import { inPage, localProject, problems } from './compound-stage';
import { importFixtures, trackErrors } from './helpers';
import { joins, owner } from './people';
import { beat, importSounds, layOut, talk } from './sound-stage';

const clip = (page: Page, id: string): Promise<any> =>
  inPage(page, (t, id) => t.session.store.get().clips[id], id);
const lengths = (page: Page): Promise<Record<string, number>> =>
  inPage(page, (t) =>
    Object.fromEntries(
      (Object.values(t.session.store.get().clips) as any[])
        .filter((c) => c.transIn)
        .map((c) => [c.id, c.transIn.duration]),
    ),
  );
const selection = (page: Page): Promise<any> =>
  inPage(page, (t) => {
    const { selection, selectedTransition } = t.ui.getState();
    return selectedTransition ?? selection;
  });
const select = (page: Page, ids: string[]): Promise<void> =>
  inPage(page, (t, ids) => t.ui.getState().select(ids), ids);
const toast = (page: Page, text: string) => page.locator('.toast', { hasText: text });
const boxOf = async (page: Page, selector: string) => (await page.locator(selector).boundingBox())!;

/** Two shots with their sound, cut together at 60, over a song in two pieces that are cut at 90. */
async function film(page: Page): Promise<void> {
  await localProject(page);
  await importFixtures(page, ['testsrc-long.mp4']);
  const { 'Drums.wav': drums, 'Talk.wav': voice } = await importSounds(page, {
    'Drums.wav': beat(),
    'Talk.wav': talk(),
  });
  const shot: string = await inPage(
    page,
    (t) =>
      (Object.values(t.session.store.get().assets) as any[]).find((a) => a.name === 'testsrc-long.mp4').id,
  );
  const cut = (id: string, start: number, linkId: string, sourceIn: number) => ({
    id,
    assetId: shot,
    name: 'testsrc-long.mp4',
    start,
    duration: 60,
    sourceIn,
    linkId,
  });
  await layOut(
    page,
    [
      { id: 'a1', clips: [cut('s1', 0, 'A', 2), cut('s2', 60, 'B', 8)] },
      {
        id: 'a2',
        clips: [
          { id: 'm1', assetId: drums, name: 'Drums.wav', start: 0, duration: 90, sourceIn: 1 },
          { id: 'm2', assetId: voice, name: 'Talk.wav', start: 90, duration: 90, sourceIn: 1 },
          { id: 'm3', assetId: drums, name: 'Drums.wav', start: 240, duration: 60, sourceIn: 1 },
        ],
      },
    ],
    [cut('v1', 0, 'A', 2), cut('v2', 60, 'B', 8)],
  );
  await page.keyboard.press('Shift+z');
}

test.describe('crossfades', () => {
  test('are made with Shift+D: with their picture, on sounds alone, and on the nearest cut', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await film(page);

    // The picture is selected with its sound, which goes over in the same time.
    await select(page, ['v2', 's2']);
    await page.keyboard.press('Shift+d');
    const { v2 } = await lengths(page);
    expect(await lengths(page)).toEqual({ v2, s2: v2 });
    expect(await selection(page)).toEqual({ clipId: 'v2', side: 'in' });
    await expect(page.locator('.insp__title')).toHaveText('Transition');
    await expect(page.getByText('The crossfade of its sound changes with it')).toBeVisible();
    // Deleted together while linked selection is on, and given back together.
    await page.keyboard.press('Delete');
    expect(await lengths(page)).toEqual({});
    await page.keyboard.press('Control+z');
    expect(await lengths(page)).toEqual({ v2, s2: v2 });
    // With it off, the sound keeps its crossfade.
    await inPage(page, (t) => {
      t.ui.getState().set({ linkedSelection: false, selectedTransition: { clipId: 'v2', side: 'in' } });
    });
    await page.keyboard.press('Delete');
    expect(await lengths(page)).toEqual({ s2: v2 });
    await inPage(page, (t) => {
      t.ui.getState().set({ linkedSelection: true });
    });
    for (let i = 0; i < 2; i++) await page.keyboard.press('Control+z');
    expect(await lengths(page)).toEqual({});

    // Sounds alone: a fifth of a second on the cut, which is selected and can be made longer there.
    await select(page, ['m2']);
    await page.keyboard.press('Shift+d');
    expect(await lengths(page)).toEqual({ m2: 6 });
    expect(await selection(page)).toEqual({ clipId: 'm2', side: 'in' });
    await expect(page.locator('.insp__title')).toHaveText('Crossfade');
    await expect(page.getByText('One sound fades into the next at an even level.')).toBeVisible();
    await page.locator('.insp').getByRole('textbox').fill('1');
    await page.keyboard.press('Enter');
    expect(await lengths(page)).toEqual({ m2: 30 });
    await page.getByRole('button', { name: 'Remove crossfade' }).click();
    expect(await lengths(page)).toEqual({});
    expect(await selection(page)).toEqual(['m2']);

    // Nothing is selected: the cut of the picture, and without a picture the cut of the sounds, with
    // the length the last one was given.
    await page.keyboard.press('Escape');
    await inPage(page, (t) => t.cmd.seek(85));
    await page.keyboard.press('Shift+d');
    expect(Object.keys(await lengths(page)).sort()).toEqual(['s2', 'v2']);
    await page.keyboard.press('Control+z');
    await inPage(page, (t) => {
      t.session.store.commit(['v1', 'v2'].map((id) => ({ op: 'removeClip', id })));
      t.ui.getState().clearSelection();
    });
    await inPage(page, (t) => t.cmd.seek(85));
    await page.keyboard.press('Shift+d');
    expect(await lengths(page)).toEqual({ m2: 30 });

    // One that stands alone has no cut.
    await select(page, ['m3']);
    await page.keyboard.press('Shift+d');
    await expect(toast(page, 'A crossfade goes where two sound clips touch.')).toBeVisible();
    expect(problems(errors)).toEqual([]);
  });

  test('are dropped, pulled out of a fade, trimmed at their edge and taken off by the menu', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await film(page);

    // The tile goes onto a cut between two sounds, and onto nothing else.
    await page.getByRole('tab', { name: 'Transitions' }).click();
    await page.getByRole('button', { name: 'Sound', exact: true }).click();
    await expect(page.locator('.fx')).toHaveCount(1);
    await page.getByLabel('Search transitions').fill('smooth');
    const tile = await boxOf(page, '.fx');
    const from: [number, number] = [tile.x + tile.width / 2, tile.y + 20];
    const m1 = await boxOf(page, '[data-clip="m1"]');
    const v1 = await boxOf(page, '[data-clip="v1"]');
    await page.mouse.move(...from);
    await page.mouse.down();
    await page.mouse.move(v1.x + v1.width - 12, v1.y + 40, { steps: 8 });
    await expect(page.locator('.clip[data-hint]')).toHaveCount(0);
    await page.mouse.move(m1.x + m1.width - 12, m1.y + 30, { steps: 8 });
    await expect(page.locator('.clip[data-hint="in"]')).toHaveAttribute('data-clip', 'm2');
    await page.mouse.up();
    await expect.poll(() => lengths(page)).toEqual({ m2: 6 });

    // Its edge changes its length to both sides, and the value stands beside the pointer.
    const bar = page.locator('[data-clip="m2"] .clip__trans');
    await expect(bar).toHaveAttribute('data-sound', 'heard');
    const ppf: number = await inPage(page, (t) => t.ui.getState().ppf);
    let at = (await bar.boundingBox())!;
    const y = at.y + at.height / 2;
    await page.mouse.move(at.x + at.width - 2, y);
    await page.mouse.down();
    await page.mouse.move(at.x + at.width - 2 + 12 * ppf, y, { steps: 6 });
    await expect(page.locator('.drop-mode')).toHaveText('1.00 s');
    await page.mouse.up();
    expect(await lengths(page)).toEqual({ m2: 30 });
    at = (await bar.boundingBox())!;
    expect(at.width).toBeCloseTo(30 * ppf, 0);
    await expect(bar.locator('svg path')).toHaveCount(2);
    // At its edges there is no fade to take hold of.
    await expect(page.locator('[data-clip="m2"] .clip__fade--in')).toHaveCount(0);
    await expect(page.locator('[data-clip="m1"] .clip__fade--out')).toHaveCount(0);
    await expect(page.locator('[data-clip="m1"]')).toHaveAccessibleName(/^Drums\.wav, A2/);
    await expect(page.locator('[data-clip="m2"]')).toHaveAccessibleName(
      /crossfade of 1 second from the clip before/,
    );

    // The menu of the later sound takes it off.
    await page.locator('[data-clip="m2"]').click({ button: 'right', position: { x: 100, y: 25 } });
    await page.getByRole('menuitem', { name: 'Remove crossfade' }).click();
    expect(await lengths(page)).toEqual({});

    // The handle of the fade at the end of the first, taken over the cut and back, all in one step.
    await select(page, ['m1']);
    const handle = await boxOf(page, '[data-clip="m1"] .clip__fade--out');
    const h: [number, number] = [handle.x + handle.width / 2, handle.y + handle.height / 2];
    await page.mouse.move(...h);
    await page.mouse.down();
    await page.mouse.move(h[0] - 10 * ppf, h[1], { steps: 4 });
    expect((await clip(page, 'm1')).fadeOut).toBeGreaterThan(8);
    const cut = m1.x + 90 * ppf;
    await page.mouse.move(cut + 9 * ppf + (h[0] - cut) + 12 / ppf, h[1], { steps: 8 });
    await expect(page.locator('.drop-mode')).toHaveText(/^Crossfade 0\.\d\d s$/);
    expect((await clip(page, 'm1')).fadeOut).toBe(0);
    expect((await lengths(page)).m2).toBeGreaterThan(8);
    await page.mouse.move(h[0] - 8 * ppf, h[1], { steps: 6 });
    expect(await lengths(page)).toEqual({});
    await expect(page.locator('.drop-mode')).toHaveText(/^Fade 0\.\d\d s$/);
    await page.mouse.move(cut + 9 * ppf, h[1], { steps: 6 });
    await page.mouse.up();
    expect(Object.keys(await lengths(page))).toEqual(['m2']);
    expect(await selection(page)).toEqual({ clipId: 'm2', side: 'in' });
    await page.keyboard.press('Control+z');
    expect(await lengths(page)).toEqual({});
    expect((await clip(page, 'm1')).fadeOut).toBe(0);

    // One that nobody touches any more says so, and is not heard.
    await inPage(page, (t) => {
      t.cmd.addCrossfade('m2');
      t.session.store.commit([{ op: 'updateClip', id: 'm1', patch: { duration: 80 } }]);
    });
    await expect(bar).toHaveAttribute('data-sound', 'alone');
    await expect(page.getByText('No clip touches this one here, so there is no crossfade.')).toBeVisible();
    expect(problems(errors)).toEqual([]);
  });
});

/** A voice over drums, eight seconds of them, in a project of this browser alone, with the mixer open. */
async function mix(page: Page, music: Record<string, unknown> = {}): Promise<void> {
  await localProject(page);
  await layMix(page, music);
}
async function layMix(page: Page, music: Record<string, unknown> = {}): Promise<void> {
  const files = await importSounds(page, { 'Talk.wav': talk(), 'Drums.wav': beat() });
  const whole = { start: 0, duration: 240, sourceIn: 0 };
  await layOut(page, [
    {
      id: 'a1',
      track: { name: 'Voice' },
      clips: [{ id: 'voice', assetId: files['Talk.wav'], name: 'Talk.wav', ...whole }],
    },
    {
      id: 'a2',
      track: { name: 'Music', ...music },
      clips: [{ id: 'music', assetId: files['Drums.wav'], name: 'Drums.wav', ...whole }],
    },
  ]);
  await inPage(page, (t) => {
    t.ui.getState().set({ workspace: 'audio' });
  });
}
const settings = (page: Page): Promise<any> => inPage(page, (t) => t.session.store.get().settings);
const depth = (page: Page): Promise<number> =>
  inPage(page, (t) => t.session.store.undoManager.undoStack.length);
const drawer = (page: Page) => page.locator('.mixer__fx');

test.describe('the master', () => {
  test('has a fader, a limiter and a drawer that says how loud the video is and makes it right', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await mix(page);
    const master = page.locator('.strip--master');

    // The fader writes the setting, one step to undo for a drag, and the number goes with it.
    const before = await depth(page);
    const fader = (await master.locator('.fader').boundingBox())!;
    await page.mouse.move(fader.x + 10, fader.y + fader.height * 0.5);
    await page.mouse.down();
    await page.mouse.move(fader.x + 10, fader.y + fader.height * 0.7, { steps: 5 });
    await page.mouse.up();
    const { masterVolume } = await settings(page);
    expect(masterVolume).toBeLessThan(-8);
    expect(await depth(page)).toBe(before + 1);
    await expect(master.getByRole('textbox', { name: 'Volume, master' })).toHaveValue(
      masterVolume.toFixed(1),
    );
    await page.keyboard.press('Control+z');
    expect((await settings(page)).masterVolume).toBe(0);
    await master.getByRole('slider', { name: 'Volume, master' }).focus();
    await page.keyboard.press('ArrowDown');
    expect((await settings(page)).masterVolume).toBe(-0.5);
    await page.keyboard.press('Control+z');

    const limit = master.getByRole('button', { name: 'Limiter, master' });
    await expect(limit).toHaveAttribute('aria-pressed', 'true');
    await limit.click();
    expect((await settings(page)).limiter).toBe(false);
    await expect(limit).toHaveAttribute('aria-pressed', 'false');

    // The drawer opens in view, and Escape gives the keyboard back to its button.
    const lufs = master.getByRole('button', { name: 'Loudness and limiter' });
    await lufs.focus();
    await page.keyboard.press('Enter');
    await expect(drawer(page)).toHaveAccessibleName('Loudness and limiter');
    await expect(drawer(page)).toContainText('Not measured yet');
    await expect(drawer(page)).toContainText('Off: loud moments can crackle.');
    const ceiling = drawer(page).getByRole('group', { name: 'Limiter' });
    await expect(ceiling).toHaveAccessibleDescription('Switch it on first');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Escape');
    await expect(drawer(page)).toHaveCount(0);
    await expect(lufs).toBeFocused();
    await limit.click();
    await lufs.click();

    // Measured without a sound being played, and true until the sound changes.
    await drawer(page).getByRole('button', { name: 'Measure the whole video' }).click();
    await expect(drawer(page).getByText('whole video', { exact: true })).toBeVisible();
    await expect(toast(page, 'The whole video plays at')).toContainText('quieter than YouTube wants.');
    const target = drawer(page).getByRole('button', { name: /^Loud enough for/ });
    await expect(target).toContainText('YouTube · −14 LUFS');
    const steps = await depth(page);
    await drawer(page).getByRole('button', { name: 'Make it as loud as YouTube wants' }).click();
    await expect(drawer(page).getByText('Just right for YouTube.')).toBeVisible();
    await expect(toast(page, 'The video now plays at −14.0 LUFS.')).toBeVisible();
    expect((await settings(page)).masterVolume).toBeGreaterThan(1);
    expect(await depth(page)).toBe(steps + 1);
    await toast(page, 'The video now plays at −14.0 LUFS.').getByRole('button', { name: 'Undo' }).click();
    expect((await settings(page)).masterVolume).toBe(0);
    await expect(drawer(page).getByText(/quieter than YouTube wants/)).toBeVisible();

    await inPage(page, (t) => {
      t.session.store.commit([{ op: 'updateTrack', id: 'a2', patch: { muted: true } }]);
    });
    await expect(drawer(page).getByText('before your last change')).toBeVisible();
    await expect(drawer(page).getByRole('button', { name: 'Measure again' })).toBeVisible();

    // Another place wants another loudness.
    await target.click();
    await page.getByRole('option', { name: /^Television in Europe/ }).click();
    expect((await settings(page)).loudnessTarget).toBe('tv-eu');
    await expect(
      drawer(page).getByRole('button', { name: 'Make it as loud as television in Europe wants' }),
    ).toBeVisible();

    // One drawer at a time.
    await page.getByRole('button', { name: /^EQ/ }).first().click();
    await expect(drawer(page)).toHaveCount(1);
    await expect(drawer(page)).toHaveAccessibleName(/^EQ/);
    expect(problems(errors)).toEqual([]);
  });

  test('measures what plays, and tells whoever plays a project that is too loud, once', async ({ page }) => {
    const errors = trackErrors(page);
    await mix(page, { volume: 12 });
    const master = page.locator('.strip--master');
    const loud = master.locator('.strip__loud');
    await expect(loud).toHaveText('– LUFS');
    await master.getByRole('button', { name: 'Loudness and limiter' }).click();
    await page.evaluate(() => (window as any).tandem.cmd.togglePlay());

    const note = page.locator('.mixer__note', { hasText: 'Parts of this project are too loud.' });
    await expect(note).toBeVisible();
    const limit = master.getByRole('button', { name: 'Limiter, master' });
    await expect(limit).toHaveAttribute('data-working', 'true');
    await expect(drawer(page).getByText(/^Turning down by \d+\.\d dB now\.$/)).toBeVisible();
    await expect(loud).toHaveText(/^−\d+\.\d LUFS$/);
    await expect(drawer(page).getByText(/^of the 0:0\d played$/)).toBeVisible();
    await page.evaluate(() => (window as any).tandem.cmd.togglePlay());
    // At rest nothing is held back, and what was played can be forgotten.
    await expect(limit).toHaveAttribute('data-working', 'false');
    await expect(drawer(page).getByText('Not needed right now.')).toBeVisible();
    await drawer(page).getByRole('button', { name: 'Reset' }).click();
    await expect(drawer(page).getByText('Not measured yet')).toBeVisible();

    await note.getByRole('button', { name: 'Switch it off' }).click();
    expect((await settings(page)).limiter).toBe(false);
    await expect(note).toHaveCount(0);
    // Without it the bars go over the top, and say what to do about that.
    await page.evaluate(() => (window as any).tandem.cmd.togglePlay());
    await expect(master.locator('.meter__ch[title^="Too loud: this will crackle."]').first()).toBeVisible();
    await page.evaluate(() => (window as any).tandem.cmd.togglePlay());
    // Switched on again it holds back once more, and nobody is told twice.
    await limit.click();
    await page.evaluate(() => (window as any).tandem.cmd.togglePlay());
    await expect(limit).toHaveAttribute('data-working', 'true');
    await expect(note).toHaveCount(0);
    await page.evaluate(() => (window as any).tandem.cmd.togglePlay());
    expect(problems(errors)).toEqual([]);
  });

  test('is seen by everybody, and moved by those who may edit', async ({ browser }) => {
    const ada = await owner(browser);
    await layMix(ada.page);
    const vera = await joins(browser, ada.page, 'Vera', 'viewer');
    await inPage(vera.page, (t) => {
      t.ui.getState().set({ workspace: 'audio' });
    });
    const master = vera.page.locator('.strip--master');
    await master.getByRole('button', { name: 'Loudness and limiter' }).click();
    await inPage(ada.page, (t) => {
      t.session.store.commit([{ op: 'settings', patch: { masterVolume: -4, ceiling: -2 } }]);
    });
    await expect(master.locator('.num input')).toHaveValue('-4.0');
    await expect(drawer(vera.page).locator('.num input')).toHaveValue('-2.0');
    // She can measure and read it. Nothing that would change the project can be reached.
    await drawer(vera.page).getByRole('button', { name: 'Measure the whole video' }).click();
    await expect(drawer(vera.page).getByText('whole video', { exact: true })).toBeVisible({
      timeout: 60_000,
    });
    for (const locked of [
      master.locator('.fader'),
      master.locator('.num'),
      master.locator('.strip__btn', { hasText: 'LIMIT' }),
      drawer(vera.page).locator('.btn--primary'),
      drawer(vera.page).getByText('YouTube · −14 LUFS'),
      drawer(vera.page).locator('.switch'),
    ])
      expect(await locked.first().evaluate((el) => !!el.closest('[inert]'))).toBe(true);
    await expect(vera.page.locator('.mixer__note')).toHaveCount(0);
    expect((await settings(ada.page)).masterVolume).toBe(-4);
    expect([...ada.errors, ...vera.errors]).toEqual([]);
    await vera.leave();
    await ada.leave();
  });
});

test('an export that has to find out where somebody speaks says so, and can be cancelled meanwhile', async ({
  page,
}) => {
  const errors = trackErrors(page);
  await mix(page);
  await inPage(page, (t) => {
    const duck = { enabled: true, amount: -12, down: 0.3, up: 0.6 };
    t.session.store.commit([
      { op: 'updateTrack', id: 'a1', patch: { speech: true } },
      { op: 'updateTrack', id: 'a2', patch: { duck } },
      { op: 'settings', patch: { width: 320, height: 180 } },
    ]);
    t.ui.getState().set({ workspace: 'edit', dialog: 'export' });
  });
  const dialog = page.locator('.dialog', { hasText: 'Export' });
  const start = page.locator('.dialog__foot .btn--primary');
  await expect(start).toBeEnabled();
  // From here on files are read when the test lets them be.
  await page.evaluate(() => {
    const w = window as any;
    const gate = new Promise<void>((open) => (w.letRead = open));
    const read = Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer = async function () {
      await gate;
      return read.call(this);
    };
  });
  await start.click();
  await expect(dialog.getByText('Listening for speech')).toBeVisible();
  await expect(dialog.getByText('The music in this video goes down while somebody speaks.')).toBeVisible();
  await expect(dialog.getByRole('progressbar')).toHaveAttribute('aria-valuetext', /%, listening for speech$/);
  await dialog.getByRole('button', { name: 'Cancel export' }).click();
  await expect(dialog.getByText('Listening for speech')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Cancel export' })).toHaveCount(0);
  await page.evaluate(() => (window as any).letRead());
  expect(problems(errors)).toEqual([]);
});
