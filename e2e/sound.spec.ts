/** Sound by hand and by keyboard: crossfades, the master strip, ducking and the volume line of a track. */
import { expect, test, type Page } from '@playwright/test';
import { inPage, localProject, problems } from './compound-stage';
import { importFixtures, submenu, timelineHeight, trackErrors } from './helpers';
import { joins, owner } from './people';
import { beat, importSounds, layOut, talk } from './sound-stage';

const clip = (page: Page, id: string): Promise<any> =>
  inPage(page, (t, id) => t.session.store.get().clips[id], id);
const lying = (page: Page, id: string) => page.locator(`[data-clip="${id}"]`);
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
  await timelineHeight(page, 340);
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

/** A voice over drums, fourteen seconds of them, in a project of this browser alone, with the mixer open. */
async function mix(page: Page, music: Record<string, unknown> = {}): Promise<void> {
  await localProject(page);
  await layMix(page, music);
}
async function layMix(page: Page, music: Record<string, unknown> = {}): Promise<void> {
  const files = await importSounds(page, { 'Talk.wav': talk(), 'Drums.wav': beat() });
  const whole = { start: 0, duration: 420, sourceIn: 0 };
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
    // From the drawer itself: on a button with a tip the first Escape would only take the tip away.
    await expect(drawer(page)).toBeFocused();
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
    await expect(drawer(page).getByText('before the last change')).toBeVisible();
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
    // So with a track: who speaks on which, and what comes of it.
    await inPage(ada.page, (t) => {
      t.cmd.setSpeaking('a1', true, 'a2');
      t.cmd.setDucking('a2', true);
    });
    await vera.page.getByRole('button', { name: 'EQ, compressor and ducking, A2 Music' }).click();
    await expect(drawer(vera.page).getByText('Goes down 3 times.')).toBeVisible();
    const tick = drawer(vera.page).getByText('Voice', { exact: true });
    expect(await tick.evaluate((el) => !!el.closest('[inert]'))).toBe(true);
    await expect(drawer(vera.page).locator('.num input').last()).toHaveValue('0.60');
    await expect(lying(vera.page, 'music')).toHaveAccessibleName(/, goes down while somebody speaks$/);
    expect((await settings(ada.page)).masterVolume).toBe(-4);
    expect([...ada.errors, ...vera.errors]).toEqual([]);
    await vera.leave();
    await ada.leave();
  });
});

/** How light the lane of `track` is at some seconds of the timeline, a little under the names of its clips. */
const light = (page: Page, track: string, seconds: number[]): Promise<number[]> =>
  page.evaluate(
    ([track, seconds]) => {
      const { session, ui } = (window as any).tandem;
      const p = session.store.get();
      const clip = Object.values(p.clips).find((c: any) => c.trackId === track) as any;
      const canvas = document
        .querySelector(`[data-clip="${clip.id}"]`)!
        .closest('.lane')!
        .querySelector('canvas')!;
      const scale = canvas.width / canvas.clientWidth;
      const { ppf, scrollX } = ui.getState();
      const ctx = canvas.getContext('2d')!;
      return seconds.map((s) => {
        const [r, g, b] = ctx.getImageData((s * 30 * ppf - scrollX) * scale, 27 * scale, 1, 1).data;
        return r + g + b;
      });
    },
    [track, seconds] as const,
  );
const tracks = (page: Page): Promise<Record<string, any>> =>
  inPage(page, (t) => t.session.store.get().tracks);

test.describe('music that goes down while somebody speaks', () => {
  test('asks who speaks where it cannot know, and shows where the music goes down', async ({ page }) => {
    const errors = trackErrors(page);
    await mix(page);
    await inPage(page, (t) => {
      t.ui.getState().set({ workspace: 'edit' });
    });
    const music = lying(page, 'music');
    const [talking, resting] = [3, 5.7];
    const [one, other] = await light(page, 'a2', [talking, resting]);
    expect(Math.abs(one - other)).toBeLessThan(6);
    const before = await depth(page);

    await select(page, ['music']);
    await music.focus();
    await page.keyboard.press('ContextMenu');
    await page.getByRole('menuitem', { name: 'Sound', exact: true }).press('Enter');
    await page.getByRole('menuitemcheckbox', { name: 'Lower while somebody speaks' }).press('Enter');
    // The drawer is open at the question, in view, with the keyboard on the first tick.
    await expect(toast(page, 'Tick the tracks somebody speaks on.')).toBeVisible();
    await expect(drawer(page)).toHaveAccessibleName('EQ, compressor and ducking for A2 Music');
    const voice = drawer(page).getByRole('checkbox', { name: 'A1 Voice' });
    await expect(voice).toBeFocused();
    await expect(voice).toBeInViewport({ ratio: 1 });
    expect(await depth(page)).toBe(before);
    expect((await tracks(page)).a2.duck).toBeNull();
    await page.keyboard.press('Enter');
    await expect(voice).toBeChecked();
    const lower = drawer(page).getByRole('switch', { name: 'Lower this track while somebody speaks' });
    await expect(lower).toBeChecked();
    expect(await depth(page)).toBe(before + 1);

    await expect(drawer(page).getByText('Goes down 3 times.')).toBeVisible();
    await expect(music).toHaveAccessibleName(/, goes down while somebody speaks$/);
    await expect
      .poll(async () => {
        const [down, level] = await light(page, 'a2', [talking, resting]);
        return level - down;
      })
      .toBeGreaterThan(15);
    await expect(page.getByRole('button', { name: 'EQ, compressor and ducking, A2 Music' })).toHaveClass(
      /strip__btn--fx/,
    );

    // How far it goes down is one step for a drag, and is what the lane shows.
    const amount = drawer(page).getByRole('slider', { name: 'How far it goes down' });
    await amount.press('Home');
    expect((await tracks(page)).a2.duck.amount).toBe(-40);
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');
    expect((await tracks(page)).a2.duck).toBeNull();
    expect((await tracks(page)).a1.speech).toBe(false);
    await expect
      .poll(async () => {
        const [down, level] = await light(page, 'a2', [talking, resting]);
        return Math.abs(level - down);
      })
      .toBeLessThan(6);
    expect(problems(errors)).toEqual([]);
  });

  test('takes one press where a voiceover was recorded, from the clip, its row or the palette', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await localProject(page);
    const files = await importSounds(page, { 'Voiceover 1.wav': talk(), 'Drums.wav': beat() });
    const whole = { start: 0, duration: 420, sourceIn: 0 };
    await layOut(page, [
      {
        id: 'a1',
        clips: [{ id: 'voice', assetId: files['Voiceover 1.wav'], name: 'Voiceover 1', ...whole }],
      },
      { id: 'a2', clips: [{ id: 'music', assetId: files['Drums.wav'], name: 'Drums', ...whole }] },
    ]);
    // On the clip of the one who speaks it is about the music, and says so.
    await lying(page, 'voice').click({ button: 'right' });
    const entry = page.getByRole('menuitemcheckbox', { name: 'Lower the music while this is speaking' });
    await submenu(page, 'Sound');
    await entry.click();
    const done = toast(page, 'A2 goes down while somebody speaks on A1.');
    await expect(done).toBeVisible();
    expect((await tracks(page)).a2.duck.enabled).toBe(true);
    await lying(page, 'voice').click({ button: 'right' });
    await submenu(page, 'Sound');
    await expect(entry).toBeChecked();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');

    // The row of the music says what has come of it, and leads to where it is set.
    await select(page, ['music']);
    const row = page.locator('.insp .row', { hasText: 'Speech' });
    const lower = row.getByRole('switch', { name: 'Lower this track while somebody speaks' });
    await expect(lower).toBeChecked();
    await expect(row).toContainText('Goes down 3 times');
    await lower.click();
    await expect(toast(page, 'A2 stays at its level now.')).toBeVisible();
    await expect(row).toContainText('Lower while somebody speaks');
    await expect(done).toHaveCount(0);
    await lower.click();
    await row.getByRole('button', { name: 'Change…' }).click();
    await expect(
      drawer(page).getByRole('switch', { name: 'Lower this track while somebody speaks' }),
    ).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'EQ, compressor and ducking, A2' })).toBeFocused();

    // From the palette, with nothing selected, it means the only music there is.
    await select(page, []);
    await page.keyboard.press('Control+k');
    await page.keyboard.type('lower a track while');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await tracks(page)).a2.duck.enabled).toBe(false);
    expect(problems(errors)).toEqual([]);
  });

  for (const [width, height] of [
    [1366, 650],
    [1440, 900],
    [1024, 600],
  ])
    test(`has the question in view at ${width}x${height}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await mix(page);
      await inPage(page, (t) => {
        t.ui.getState().set({ workspace: 'edit' });
        t.cmd.toggleDucking(['a2']);
      });
      const voice = drawer(page).getByRole('checkbox', { name: 'A1 Voice' });
      await expect(voice).toBeInViewport({ ratio: 1 });
      // Answered from the keyboard, which is there: a click of Playwright's may scroll by itself.
      await expect(voice).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(drawer(page).getByText('Goes down 3 times.')).toBeInViewport({ ratio: 1 });
      // Nothing in the drawer is cut off at the side or written over something else.
      const wide = await drawer(page).evaluate((el) =>
        Array.from(el.querySelectorAll<HTMLElement>('*'))
          .filter((x) => x.scrollWidth > x.clientWidth + 1 && getComputedStyle(x).overflowX === 'hidden')
          .map((x) => x.className),
      );
      expect(wide).toEqual([]);
    });
});

/** The volume points of the music, as `frame: level`, and its fader. */
const points = (page: Page): Promise<string[]> =>
  inPage(page, (t) =>
    (t.session.store.get().tracks.a2.volumeKeys ?? []).map(
      (k: any) => `${Math.round(k.t * 30 * 100) / 100}: ${k.v}`,
    ),
  );
const drawnPoints = (page: Page) => page.locator('.track-line__point');
const diamond = (page: Page, does: 'Add a' | 'Remove the') =>
  page.getByRole('button', { name: `${does} volume point at the playhead, A2 Music` });
const musicFader = (page: Page) => page.getByRole('slider', { name: /^Volume, A\d Music$/ });
const goTo = (page: Page, frame: number): Promise<void> =>
  inPage(page, (t, frame) => t.cmd.seek(frame, false), frame);
/** Where a frame of the timeline and a level are on the lane of the music, on the page. */
async function onLine(page: Page, frame: number, db: number): Promise<{ x: number; y: number }> {
  const lane = await page.locator('.lane', { has: page.locator('[data-clip="music"]') }).boundingBox();
  const { ppf, scrollX }: { ppf: number; scrollX: number } = await inPage(page, (t) => {
    const { ppf, scrollX } = t.ui.getState();
    return { ppf, scrollX };
  });
  const body = lane!.height - 17;
  return {
    x: lane!.x + frame * ppf - scrollX,
    y: lane!.y + 17 + 2 + (body - 4) * (1 - (db + 48) / 60),
  };
}
/** Press at one place, go to the other in steps, and let go. */
async function pull(page: Page, from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 3 });
  await page.mouse.move(to.x, to.y, { steps: 3 });
  await page.mouse.up();
}

test.describe('the volume of a track that changes', () => {
  test('gets its points in the mixer and takes them along on the lane, for everybody', async ({
    browser,
  }) => {
    test.setTimeout(120_000);
    const ada = await owner(browser);
    await layMix(ada.page);
    const bo = await joins(browser, ada.page, 'Bo');
    for (const { page } of [ada, bo]) await inPage(page, (t) => t.ui.getState().set({ workspace: 'audio' }));
    const { page } = ada;
    await timelineHeight(page, 340);

    await goTo(page, 60);
    await diamond(page, 'Add a').click();
    await expect(diamond(page, 'Remove the')).toBeVisible();
    await expect(drawnPoints(page)).toHaveCount(1);
    // Elsewhere the number makes a point of its own.
    await goTo(page, 120);
    await expect(diamond(page, 'Add a')).toBeVisible();
    const number = page.getByRole('textbox', { name: /^Volume, A\d Music$/ });
    await number.fill('-12');
    await number.press('Enter');
    expect(await points(page)).toEqual(['60: 0', '120: -12']);
    // The strip shows the level at the playhead, on every screen where that screen is.
    await goTo(page, 90);
    await expect(musicFader(page)).toHaveAttribute('aria-valuetext', '−6.0 dB');
    await expect(number).toHaveValue('-6.0');
    await goTo(bo.page, 100);
    await expect(musicFader(bo.page)).toHaveAttribute('aria-valuetext', '−8.0 dB');
    await expect(bo.page.getByRole('textbox', { name: /^Volume, A\d Music$/ })).toHaveValue('-8.0');

    // The line is for whoever asks for it.
    await expect(bo.page.locator('.track-line')).toHaveCount(0);
    await bo.page.locator('.th', { hasText: 'Music' }).click({ button: 'right', position: { x: 40, y: 10 } });
    await bo.page.getByText('Show the volume line of this track').click();
    await expect(drawnPoints(bo.page)).toHaveCount(2);

    // A drag moves a point in time and level, in one step to take back.
    await pull(page, await onLine(page, 120, -12), await onLine(page, 180, -24));
    const moved = await points(page);
    expect(moved[0]).toBe('60: 0');
    const [frame, level] = moved[1].split(': ').map(Number);
    expect(Math.abs(frame - 180)).toBeLessThanOrEqual(2);
    expect(Math.abs(level + 24)).toBeLessThanOrEqual(2);
    expect(Number.isInteger(frame)).toBe(true);
    await expect.poll(() => points(bo.page)).toEqual(moved);
    await expect(drawnPoints(page).and(page.locator('[data-selected]'))).toHaveCount(1);
    await page.keyboard.press('Control+z');
    expect(await points(page)).toEqual(['60: 0', '120: -12']);

    // Taking all away gives the track the volume again that it had.
    await musicFader(page).focus();
    await page.keyboard.press('Shift+F10');
    await expect(page.getByRole('menuitem', { name: 'Remove all volume points' })).toBeVisible();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    expect(await points(page)).toEqual([]);
    await expect(number).toHaveValue('0.0');
    await expect(musicFader(page)).toBeFocused();
    expect([...ada.errors, ...bo.errors]).toEqual([]);
    await bo.leave();
    await ada.leave();
  });

  test('is a line that leaves the clips under it alone', async ({ page }) => {
    const errors = trackErrors(page);
    await mix(page);
    await timelineHeight(page, 340);
    await inPage(page, (t) => {
      t.cmd.showTrackLine('a2', true);
      t.ui.getState().clearSelection();
    });
    const volume = () => tracks(page).then((all) => all.a2.volume);

    // Up and down it is the volume of the track, and says so. Nothing is selected by that.
    const at = await onLine(page, 100, 0);
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.mouse.move(at.x, (await onLine(page, 100, -12)).y, { steps: 4 });
    await expect(page.locator('.drop-mode')).toHaveText(/^−1[0-4]\.\d dB$/);
    await expect(page.locator('.drop-mode')).toBeInViewport({ ratio: 0.99 });
    await page.keyboard.press('Escape');
    await page.mouse.up();
    expect(await volume()).toBe(0);
    await pull(page, at, await onLine(page, 100, -12));
    const down = await volume();
    expect(Math.abs(down + 12)).toBeLessThanOrEqual(2);
    expect(await selection(page)).toEqual([]);

    // A click is for the clip under it, and so is a drag that goes sideways.
    const line = await onLine(page, 100, down);
    await page.mouse.click(line.x, line.y);
    expect(await selection(page)).toEqual(['music']);
    await pull(page, line, { x: line.x + 80, y: line.y + 3 });
    expect((await clip(page, 'music')).start).toBeGreaterThan(5);
    expect(await volume()).toBe(down);
    await page.keyboard.press('Control+z');

    // Ctrl makes a point on it. A double-click takes one away, and Delete the one that is selected.
    for (const frame of [60, 150]) {
      const spot = await onLine(page, frame, down);
      await page.keyboard.down('Control');
      await page.mouse.click(spot.x, spot.y);
      await page.keyboard.up('Control');
    }
    expect((await points(page)).map((k) => k.split(':')[0])).toEqual(['60', '150']);
    await page.keyboard.press('Delete');
    expect((await points(page)).map((k) => k.split(':')[0])).toEqual(['60']);
    const rest = await onLine(page, 60, down);
    await page.mouse.dblclick(rest.x, rest.y);
    expect(await points(page)).toEqual([]);
    expect(await volume()).toBe(down);
    expect(Object.keys(await inPage(page, (t) => t.session.store.get().clips))).toHaveLength(2);

    // On a locked track it is seen, and stays where it is.
    await inPage(page, (t) =>
      t.session.store.commit([{ op: 'updateTrack', id: 'a2', patch: { locked: true } }]),
    );
    await pull(page, line, await onLine(page, 100, -30));
    expect(await volume()).toBe(down);
    await expect(page.locator('.track-line')).toHaveCount(1);
    expect(problems(errors)).toEqual([]);
  });

  test('moves the fader while it plays, and a hand on the fader makes one point', async ({ page }) => {
    const errors = trackErrors(page);
    await mix(page);
    await inPage(page, (t) => {
      const k = (f: number, v: number) => ({ t: f / 30, v, e: 'linear' });
      t.ui.getState().set({ workspace: 'audio' });
      t.session.store.commit([
        { op: 'updateTrack', id: 'a2', patch: { volumeKeys: [k(0, 0), k(400, -40)] } },
      ]);
    });
    const cap = page.locator('.strip', { hasText: 'Music' }).locator('.fader__cap');
    const height = () => cap.boundingBox().then((b) => b!.y);
    const rest = await height();
    await page.keyboard.press('Space');
    await expect.poll(height).toBeGreaterThan(rest + 8);
    // Held, it stays under the hand, and what it writes goes to where it was taken hold of.
    const box = (await page.locator('.strip', { hasText: 'Music' }).locator('.fader').boundingBox())!;
    await page.mouse.move(box.x + 10, box.y + box.height * 0.3);
    await page.mouse.down();
    await page.mouse.move(box.x + 10, box.y + box.height * 0.25, { steps: 3 });
    const held = await height();
    const from = await inPage(page, (t) => t.session.player.getFrame());
    await page.waitForFunction((f) => (window as any).tandem.session.player.getFrame() > f + 12, from);
    expect(Math.abs((await height()) - held)).toBeLessThan(1);
    await page.mouse.move(box.x + 10, box.y + box.height * 0.2, { steps: 3 });
    await page.mouse.up();
    await page.keyboard.press('Space');
    const now = await points(page);
    expect(now).toHaveLength(3);
    expect(Number(now[1].split(': ')[0])).toBeLessThanOrEqual(from);
    expect(problems(errors)).toEqual([]);
  });

  for (const [width, height] of [
    [1366, 650],
    [1440, 900],
    [1024, 600],
  ]) {
    test(`has room in the strips and the lane at ${width}x${height}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await mix(page);
      await inPage(page, (t) => {
        t.ui.getState().set({ workspace: 'audio' });
        t.cmd.toggleVolumePoint('a2');
      });
      await goTo(page, 40);
      const number = page.getByRole('textbox', { name: /^Volume, A\d Music$/ });
      await number.fill('-47.5');
      await number.press('Enter');
      await expect(number).toHaveValue('-47.5');
      expect(await number.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
      await diamond(page, 'Remove the').scrollIntoViewIfNeeded();
      const strip = (await page.locator('.strip', { hasText: 'Music' }).boundingBox())!;
      const button = (await diamond(page, 'Remove the').boundingBox())!;
      expect(button.width).toBeGreaterThanOrEqual(24);
      expect(button.x + button.width).toBeLessThanOrEqual(strip.x + strip.width);
      // Two tracks and the master stand beside each other, without a bar to scroll them by.
      const strips = page.locator('.mixer__strips');
      expect(await strips.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
      // The point at the edge of the lane is half of one, the other is whole.
      await drawnPoints(page).last().scrollIntoViewIfNeeded();
      await expect(drawnPoints(page).last()).toBeInViewport({ ratio: 0.99 });
    });
  }
});

test('an export that has to find out where somebody speaks says so, and can be cancelled meanwhile', async ({
  page,
}) => {
  const errors = trackErrors(page);
  await mix(page);
  await inPage(page, (t) => {
    t.session.store.commit([{ op: 'settings', patch: { width: 320, height: 180 } }]);
    t.cmd.setSpeaking('a1', true, 'a2');
    t.cmd.setDucking('a2', true);
  });
  await expect(lying(page, 'music')).toHaveAccessibleName(/goes down/);
  await page.waitForFunction(() => {
    const { session } = (window as any).tandem;
    return session.speech.known(session.store.get().clips.voice.assetId)?.length === 3;
  });
  await inPage(page, (t) => {
    t.ui.getState().set({ workspace: 'edit', dialog: 'export' });
  });
  const dialog = page.locator('.dialog', { hasText: 'Export' });
  const start = page.locator('.dialog__foot .btn--primary');
  await expect(start).toBeEnabled();
  // The open project knows where somebody speaks. Here it says that it does not, and from the moment
  // the export has asked, no file is read until the test lets it be.
  await page.evaluate(() => {
    const w = window as any;
    const { speech } = w.tandem.session;
    const spans = speech.of(w.tandem.session.store.get().clips.voice.assetId);
    let held = false;
    const gate = new Promise<void>((open) => (w.letRead = open));
    const read = Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer = async function () {
      if (held) await gate;
      return read.call(this);
    };
    speech.of = () => spans;
    speech.known = () => {
      held = true;
      return null;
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
