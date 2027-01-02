/** The panel "Remove pauses": by hand, by keyboard, on a phone, with others in the project, and in a long film. */
import { expect, test, type Page } from '@playwright/test';
import { makeClip, makeTrack, type Edit } from '../packages/core/src/index';
import { inPage, problems } from './compound-stage';
import { dockTab, importFixtures, menuEntry, submenu, trackErrors } from './helpers';
import { joins, owner } from './people';
import { beat, importSounds, layOut } from './sound-stage';
import { interview, layInterview, onPhone, quietFile } from './spoken-stage';

const panel = (page: Page) => page.getByRole('group', { name: 'Remove pauses', exact: true });
const found = (page: Page) => panel(page).getByRole('status');
const rows = (page: Page) => panel(page).getByRole('option');
const remove = (page: Page) => panel(page).locator('.pauses__foot button');
const lying = (page: Page, id: string) => page.locator(`[data-clip="${id}"]`);
const toast = (page: Page, text: string | RegExp) => page.locator('.toast', { hasText: text });
/** Whatever is looked for by name in the rest of the panel. */
const button = (page: Page, name: string) => panel(page).getByRole('button', { name, exact: true });

/** How many clips there are on the tracks of a kind but for the song, and where the last of them ends. */
const lane = (page: Page, type: 'video' | 'audio'): Promise<{ clips: number; end: number }> =>
  inPage(
    page,
    (t, type) => {
      const clips = (Object.values(t.session.store.get().clips) as any[]).filter(
        (c) => c.type === type && c.name !== 'Song.wav',
      );
      return { clips: clips.length, end: Math.max(0, ...clips.map((c) => c.start + c.duration)) };
    },
    type,
  );
/** The pauses as they stand, from the start of the film. */
const pauses = (page: Page): Promise<{ from: number; to: number }[]> =>
  rows(page).evaluateAll((all) =>
    all.map((row) => {
      const [, minutes, seconds, lasts] = /^(\d+):([\d.]+), ([\d.]+) seconds?/.exec(
        row.getAttribute('aria-label')!,
      )!;
      const from = Number(minutes) * 60 + Number(seconds);
      return { from, to: from + Number(lasts) };
    }),
  );
/** A place on the clip `s1`, which begins with the film, at a time in seconds. */
const placeOf = (page: Page, seconds: number): Promise<{ x: number; y: number }> =>
  inPage(page, (t, at) => ({ x: at * 30 * t.ui.getState().ppf, y: 38 }), seconds);
const select = (page: Page, ids: string[]): Promise<void> =>
  inPage(page, (t, ids) => t.ui.getState().select(ids), ids);
const playing = (page: Page): Promise<string | null> =>
  inPage(page, (t) => t.session.player.getState().playing && t.session.player.getState().within);
/** What the lane of the voice shows between two times: the middle of the brightness that is there. */
const painted = (page: Page, from: number, to: number): Promise<number> =>
  inPage(
    page,
    (t, [from, to]) => {
      const canvas = document.querySelector<HTMLCanvasElement>('[data-track="a1"] .lane__canvas')!;
      const dpr = canvas.width / canvas.clientWidth;
      const at = (s: number): number => Math.round(s * 30 * t.ui.getState().ppf * dpr);
      const { data } = canvas
        .getContext('2d')!
        .getImageData(at(from) + 3, 30 * dpr, at(to) - at(from) - 6, 6 * dpr);
      let sum = 0;
      for (let i = 0; i < data.length; i += 4) sum += data[i] + data[i + 1] + data[i + 2];
      return sum / data.length;
    },
    [from, to] as const,
  );

test('pauses are looked through, heard, left and taken out by hand', async ({ page }) => {
  const errors = trackErrors(page);
  const { file, spans } = quietFile();
  await interview(page, file);
  await lying(page, 'v1').click({ button: 'right', position: { x: 40, y: 30 } });
  const menu = await submenu(page, 'Sound');
  await menu.getByRole('menuitem', { name: 'Remove pauses…' }).click();
  await expect(panel(page)).toBeVisible();
  await expect(panel(page)).toContainText('1 clip');
  await expect(found(page)).toHaveText(/^\d+ pauses, \d\.\d seconds in all\.$/);
  // Each lies between two sentences, with a little room beside the words.
  const all = await pauses(page);
  const quiet = spans.map(([from], i) => [spans[i - 1]?.[1] ?? 0, from]);
  expect(all.length).toBeGreaterThan(2);
  for (const { from, to } of all) {
    const hole = quiet.find(([a, b]) => from > a - 0.1 && to < b + 0.1);
    expect(hole, `a pause from ${from} to ${to}`).toBeTruthy();
  }
  // The other shots are not asked about, and the film is not cut yet.
  expect(all.at(-1)!.to).toBeLessThan(290 / 30 + 0.1);
  expect(await lane(page, 'audio')).toEqual({ clips: 3, end: 870 });

  // Fewer of them are longer than a second.
  const longer = panel(page).getByRole('textbox', { name: 'Pauses longer than' });
  await longer.fill('1');
  await longer.press('Enter');
  await expect.poll(async () => (await pauses(page)).length).toBeLessThan(all.length);
  await longer.fill('0.6');
  await longer.press('Enter');
  await expect.poll(async () => (await pauses(page)).length).toBe(all.length);

  // A press on one plays what is said around it, and the next press is silence.
  const second = all[1];
  await rows(page).nth(1).click();
  await expect.poll(() => playing(page)).toBe('around');
  await rows(page).nth(1).click();
  await expect.poll(() => playing(page)).toBe(false);
  // The same where it is marked on the lane, which holds the clip still.
  const middle = await placeOf(page, (second.from + second.to) / 2);
  await lying(page, 's1').click({ position: middle });
  await expect.poll(() => playing(page)).toBe('around');
  expect(await inPage(page, (t) => Math.round(t.session.player.getFrame()))).toBeGreaterThan(0);

  // Marked it is darker than without the mark, and one that stays is not.
  const marked = await painted(page, second.from, second.to);
  await lying(page, 's1').click({ position: middle, modifiers: ['Alt'] });
  await expect(rows(page).nth(1)).not.toBeChecked();
  // What goes has a minus before how much shorter it makes the film, and what stays has none.
  await expect(rows(page).nth(0)).toContainText(/−\d\.\d s$/);
  await expect(rows(page).nth(1)).not.toContainText('−');
  await expect(found(page)).toHaveText(new RegExp(`^${all.length - 1} of ${all.length} pauses, `));
  await expect.poll(() => painted(page, second.from, second.to)).not.toBeCloseTo(marked, 0);
  await rows(page).nth(1).locator('.pauses__keep').click();
  await expect(rows(page).nth(1)).toBeChecked();
  await rows(page).nth(1).locator('.pauses__keep').click();

  // The others go in one step, picture and sound alike, and what follows closes up.
  await expect(remove(page)).toHaveText(`Remove ${all.length - 1} pauses`);
  await remove(page).click();
  await expect(panel(page)).toHaveCount(0);
  await expect(
    toast(page, new RegExp(`^Removed ${all.length - 1} pauses, \\d\\.\\d seconds shorter\\.`)),
  ).toBeVisible();
  const [voice, picture] = [await lane(page, 'audio'), await lane(page, 'video')];
  expect(voice).toEqual(picture);
  expect(voice.clips).toBeGreaterThan(all.length);
  const gone = all.reduce((sum, { from, to }) => sum + to - from, 0) - (second.to - second.from);
  expect(Math.abs((870 - voice.end) / 30 - gone)).toBeLessThan(0.6);
  // Nothing is marked any more.
  await toast(page, 'Removed').getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => lane(page, 'audio')).toEqual({ clips: 3, end: 870 });
  expect(problems(errors)).toEqual([]);
});

test('is found, looked through and carried out with the keyboard alone', async ({ page }) => {
  const errors = trackErrors(page);
  await interview(page, quietFile().file);
  await inPage(page, (t) => t.ui.getState().select(['v1', 's1', 'v2', 's2']));
  for (const word of ['silence', 'dead air', 'jump cut']) {
    await page.keyboard.press('Control+k');
    await page.keyboard.type(word);
    await expect(page.locator('.palette [aria-selected="true"]')).toContainText('Remove pauses');
    if (word !== 'jump cut') await page.keyboard.press('Escape');
  }
  await page.keyboard.press('Enter');
  // The keyboard is in the panel, where Escape gives it up.
  await expect(panel(page)).toBeFocused();
  await expect(found(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel(page)).toHaveCount(0);
  await expect(dockTab(page, 'Inspector')).toBeFocused();
  // What was selected still is.
  expect(await inPage(page, (t) => t.ui.getState().selection)).toEqual(['v1', 's1', 'v2', 's2']);

  await page.keyboard.press('Control+k');
  await page.keyboard.type('silence');
  await expect(page.locator('.palette [aria-selected="true"]')).toContainText('Remove pauses');
  await page.keyboard.press('Enter');
  await expect(found(page)).toBeVisible();
  const list = panel(page).getByRole('listbox', { name: 'Pauses' });
  for (let i = 0; i < 12 && !(await list.evaluate((el) => el === document.activeElement)); i++)
    await page.keyboard.press('Tab');
  await expect(list).toBeFocused();
  const count = await rows(page).count();
  const active = () =>
    list.evaluate((el) => document.getElementById(el.getAttribute('aria-activedescendant')!)?.ariaPosInSet);
  await expect.poll(active).toBe('1');
  await page.keyboard.press('ArrowDown');
  await expect.poll(active).toBe('2');
  await page.keyboard.press('Space');
  await expect(rows(page).nth(1)).not.toBeChecked();
  await page.keyboard.press('Enter');
  await expect.poll(() => playing(page)).toBe('around');
  await page.keyboard.press('Enter');
  await expect.poll(() => playing(page)).toBe(false);
  await page.keyboard.press('End');
  await expect.poll(active).toBe(String(count));
  await page.keyboard.press('Tab');
  await expect(remove(page)).toBeFocused();
  await expect(remove(page)).toHaveText(`Remove ${count - 1} pauses`);
  await page.keyboard.press('Enter');
  await expect(toast(page, `Removed ${count - 1} pauses`)).toBeVisible();
  await expect(dockTab(page, 'Inspector')).toBeFocused();
  await page.keyboard.press('Control+z');
  await expect.poll(() => lane(page, 'audio')).toEqual({ clips: 3, end: 870 });
  expect(problems(errors)).toEqual([]);
});

test('says what stays, what is locked, and that nobody speaks until a track is ticked', async ({ page }) => {
  test.setTimeout(90_000);
  await interview(page, quietFile().file);
  const said = (text: string) => panel(page).getByText(text);
  // From the head of the track, where whatever is put there meanwhile counts.
  await page.locator('.th', { hasText: 'Voice' }).click({ button: 'right', position: { x: 60, y: 14 } });
  await menuEntry(page, 'Remove pauses…').click();
  await expect(panel(page)).toContainText('Voice');
  await expect(found(page)).toHaveText(/^\d+ pauses/);

  // A locked track does not move, and with that of the voice there is nothing to do.
  const lock = (id: string, locked: boolean) =>
    inPage(
      page,
      (t, [id, locked]) => t.session.store.commit([{ op: 'updateTrack', id, patch: { locked } }]),
      [id, locked] as const,
    );
  await lock('a2', true);
  await expect(said('Music is locked and will not move.')).toBeVisible();
  await lock('a1', true);
  await expect(found(page)).toHaveText('Unlock Voice to remove its pauses.');
  await expect(remove(page)).toHaveAttribute('aria-disabled', 'true');
  await lock('a1', false);
  await lock('a2', false);
  await expect(remove(page)).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(panel(page)).toHaveCount(0);

  // Another voice that lies by itself is taken for music beside the sound of a camera, until somebody says
  // that they speak there: then nobody is cut into.
  const film: string = await inPage(page, (t) => t.session.store.get().clips.v1.assetId);
  const { 'Voice.wav': voice } = await importSounds(page, { 'Voice.wav': quietFile(30, 9).file });
  const by = { id: 'by', assetId: voice, name: 'Voice.wav', start: 0, duration: 870 };
  await inPage(page, (t, edits) => t.session.store.commit(edits), [
    { op: 'addTrack', track: { ...makeTrack('audio', 2), id: 'a3', name: 'Guest' } },
    { op: 'addClip', clip: makeClip('audio', 'a3', by) },
  ] satisfies Edit[]);
  await inPage(page, (t) => t.cmd.removePauses());
  await expect(found(page)).toHaveText(/^\d+ pauses/);
  const without = (await found(page).textContent())!;
  await button(page, 'Somebody speaks on A1').click();
  const speaks = (name: string) => panel(page).getByRole('checkbox', { name });
  await expect(speaks('Voice')).toBeChecked();
  await expect(speaks('Voice')).toHaveAccessibleDescription(/^The sound of a picture always counts/);
  await expect(speaks('Music')).not.toBeChecked();
  // Hardly anybody names a track in a first film. What lies on it tells which one it is.
  await inPage(page, (t) => t.session.store.commit([{ op: 'updateTrack', id: 'a2', patch: { name: '' } }]));
  await expect(speaks('Song.wav')).toBeVisible();
  await speaks('Guest').click();
  await expect(speaks('Guest')).toBeChecked();
  await expect(button(page, 'Somebody speaks on A1 and A3')).toBeVisible();
  await expect(found(page)).not.toHaveText(without);
  await page.keyboard.press('Escape');

  // There is nothing to take out of the music, and why there can be fewer than one hears is said.
  await select(page, ['m']);
  await inPage(page, (t) => t.cmd.removePauses());
  await expect(found(page)).toHaveText('No pause here is longer than 0.6 seconds.');
  await expect(said('With music or loud noise in the recording it finds little.')).toBeVisible();
  await expect(remove(page)).toHaveAccessibleDescription('There is nothing to remove.');
  await page.keyboard.press('Escape');

  // A picture that nothing links to the voice stays whole, or is cut with it.
  await layOut(
    page,
    [{ id: 'a3', clips: [by] }],
    [{ id: 'p', assetId: film, name: 'Picture', start: 0, duration: 800 }],
  );
  await inPage(page, (t) => t.cmd.removePauses());
  await expect(said('1 picture without sound stays whole.')).toBeVisible();
  await button(page, 'Cut it too').click();
  await expect(said('1 picture without sound is cut as well.')).toBeVisible();
  await button(page, 'Leave it whole').click();
  await button(page, 'Cut it too').click();
  await remove(page).click();
  await expect(toast(page, /^Removed/)).toBeVisible();
  // Both were one clip.
  expect((await lane(page, 'audio')).clips).toBeGreaterThan(3);
  expect((await lane(page, 'video')).clips).toBeGreaterThan(3);

  // Without any sound the command says so.
  await inPage(page, (t) => {
    const p = t.session.store.get();
    t.session.store.commit(Object.keys(p.clips).map((id) => ({ op: 'removeClip', id })));
    t.cmd.removePauses();
  });
  await expect(toast(page, 'There is no sound on the timeline yet.')).toBeVisible();
  await expect(panel(page)).toHaveCount(0);
});

test('a compound clip in which somebody talks is cut as any clip is, and what is in it stays', async ({
  page,
}) => {
  const errors = trackErrors(page);
  await interview(page, quietFile().file);
  await select(page, ['v1', 's1', 'v2', 's2', 'v3', 's3']);
  await inPage(page, (t) => t.cmd.makeCompound());
  // Not the clips inside, which the project has as well.
  const outside = (): Promise<{ type: string; id: string; start: number; duration: number }[]> =>
    inPage(page, (t) =>
      (Object.values(t.session.store.get().clips) as any[])
        .filter((c) => c.name !== 'Song.wav')
        .map(({ type, id, start, duration }) => ({ type, id, start, duration }))
        .sort((a, b) => a.start - b.start),
    );
  const [whole] = (await outside()).filter((c) => c.type === 'audio');
  const ends = whole.start + whole.duration;
  await lying(page, whole.id).click({ button: 'right', position: { x: 80, y: 38 } });
  const menu = await submenu(page, 'Sound');
  await menu.getByRole('menuitem', { name: 'Remove pauses…' }).click();
  await expect(found(page)).toHaveText(/^\d+ pauses/);
  const count = await rows(page).count();
  await remove(page).click();
  await expect(toast(page, `Removed ${count} pauses`)).toBeVisible();
  const pieces = (await outside()).filter((c) => c.type === 'audio');
  expect(pieces.length).toBeGreaterThan(2);
  // Picture and sound were cut at the same frames, and what is left closes up.
  const lies = (type: string, all: typeof pieces) =>
    all.filter((c) => c.type === type).map(({ start, duration }) => [start, duration]);
  expect(lies('video', await outside())).toEqual(lies('audio', pieces));
  expect(pieces.at(-1)!.start + pieces.at(-1)!.duration).toBeLessThan(ends);
  // Inside there are still the three shots.
  await inPage(page, (t, id) => t.cmd.openCompound(id), pieces[0].id);
  await expect.poll(async () => lies('audio', await outside())).toHaveLength(3);
  expect(problems(errors)).toEqual([]);
});

test('listening can be stopped and begun again, and closing the panel ends it', async ({ page }) => {
  await interview(page, quietFile().file);
  // Nobody hears anything until `hear` is called.
  await inPage(page, (t) => {
    const { speech } = t.session;
    const listen = speech.listen.bind(speech);
    const until = new Promise<void>((go) => ((window as any).hear = go));
    speech.listen = async (id: string, stopped: () => boolean) => {
      await until;
      return stopped() ? null : listen(id, stopped);
    };
    t.cmd.removePauses();
  });
  const listening = panel(page).getByRole('progressbar');
  await expect(listening).toBeVisible();
  // It stands in the panel, and in no notice beside it.
  await expect(page.locator('.toast--working')).toHaveCount(0);
  await panel(page).getByRole('button', { name: 'Stop' }).click();
  await expect(listening).toHaveCount(0);
  await expect(remove(page)).toHaveAccessibleDescription('The sound has not been listened to yet.');
  await button(page, 'Listen').click();
  await expect(listening).toBeVisible();
  // Behind another tab the bar over the timeline has it, and in front again it has not.
  const inBar = page.locator('.tl__toolbar').getByRole('progressbar');
  await expect(inBar).toHaveCount(0);
  await dockTab(page, 'Comments').click();
  await expect(inBar).toBeVisible();
  await expect(page.locator('.toast--working')).toHaveCount(0);
  await dockTab(page, 'Inspector').click();
  await expect(inBar).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(panel(page)).toHaveCount(0);
  await expect(page.locator('.working')).toHaveCount(0);
  // Given up it goes no further by itself, whatever is drawn anew meanwhile.
  await inPage(page, (t) => t.cmd.removePauses());
  await panel(page).getByRole('button', { name: 'Stop' }).click();
  await expect(button(page, 'Listen')).toBeVisible();
  await page.evaluate(() => (window as any).hear());
  await inPage(page, (t) => t.session.store.commit([{ op: 'updateClip', id: 'm', patch: { gain: 0.5 } }]));
  await expect.poll(() => inPage(page, (t) => t.session.speech.running)).toBe(false);
  expect(await inPage(page, (t) => t.session.speech.heard.size)).toBe(0);
  await button(page, 'Listen').click();
  await expect(found(page)).toHaveText(/^\d+ pauses/);
});

test('a file that somebody is still sending is waited for, and listened to when it is here', async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const ada = await owner(browser);
  // Nothing leaves Ada's device until `send` is called.
  let send = (): void => {};
  const sent = new Promise<void>((go) => (send = go));
  await ada.page.route('**/media/**', async (route) => {
    if (route.request().method() === 'PUT') await sent;
    await route.continue();
  });
  await importFixtures(ada.page, ['testsrc-long.mp4']);
  await layInterview(ada.page);
  const bo = await joins(browser, ada.page, 'Bo');
  await select(bo.page, ['s1']);
  await inPage(bo.page, (t) => t.cmd.setClearVoice(50, ['s1']));
  const noise = bo.page.locator('.insp__line', { hasText: 'noise' });
  await expect(noise).toHaveText(
    /^Ada is uploading “Interview\.wav”, \d+%\. Its noise is listened to as soon as the file is here\.$/,
  );
  await inPage(bo.page, (t) => t.cmd.removePauses());
  await expect(found(bo.page)).toHaveText(
    /^Ada is uploading “Interview\.wav”, \d+%\. Its pauses are looked for as soon as the file is here\.$/,
  );
  await expect(remove(bo.page)).toHaveAccessibleDescription(/^Ada is uploading “Interview\.wav”/);
  send();
  await expect(found(bo.page)).toHaveText(/^\d+ pauses/, { timeout: 30_000 });
  await bo.page.keyboard.press('Escape');
  await expect(noise).toHaveText('Takes out the 50 Hz hum and turns down the steady noise.');
  for (const one of [ada, bo]) {
    expect(one.errors).toEqual([]);
    await one.leave();
  }
});

test('of a file that cannot be read it is not said that nobody speaks in it', async ({ browser }) => {
  test.setTimeout(90_000);
  const ada = await owner(browser);
  await importFixtures(ada.page, ['testsrc-long.mp4']);
  await layInterview(ada.page);
  const voice: string = await inPage(ada.page, (t) => t.session.store.get().clips.s1.assetId);
  await expect
    .poll(() => inPage(ada.page, (t, id) => !!t.session.store.get().assets[id].uploaded, voice), {
      timeout: 30_000,
    })
    .toBe(true);
  const link: string = await inPage(ada.page, (t) => t.session.inviteLink('editor'));
  const context = await browser.newContext();
  // What Bo gets of it is nothing but rubbish.
  await context.route(`**/*${voice}*`, (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ contentType: 'audio/wav', body: Buffer.alloc(4000, 7) })
      : route.continue(),
  );
  const bo = await context.newPage();
  await bo.goto(link);
  await bo.waitForFunction(() => {
    const { session } = (window as any).tandem ?? {};
    return session?.player && session.getMeta().synced;
  });
  await select(bo, ['s1']);
  await inPage(bo, (t) => t.cmd.removePauses());
  await expect(found(bo)).toHaveText('“Interview.wav” cannot be read, so its pauses are not known.');
  await bo.keyboard.press('Escape');
  await inPage(bo, (t) => t.cmd.setClearVoice(50, ['s1']));
  await expect(bo.locator('.insp__line', { hasText: 'noise' })).toHaveText(
    '“Interview.wav” cannot be read, so its noise is not known.',
  );
  await context.close();
  await ada.leave();
});

test('stays open while others edit, and goes by what is there', async ({ browser }) => {
  test.setTimeout(90_000);
  const ada = await owner(browser);
  await importFixtures(ada.page, ['testsrc-long.mp4']);
  await layInterview(ada.page, quietFile().file);
  const bo = await joins(browser, ada.page, 'Bo');
  await inPage(ada.page, (t) => t.cmd.removePauses({ tracks: ['a1'] }));
  await expect(found(ada.page)).toHaveText(/^\d+ pauses/);
  const count = await rows(ada.page).count();
  await rows(ada.page).nth(0).locator('.pauses__keep').click();
  await expect(found(ada.page)).toHaveText(new RegExp(`^${count - 1} of ${count} pauses`));
  // Bo takes the last shot away: its pauses are gone, and the one that stays still does.
  await inPage(bo.page, (t) =>
    t.session.store.commit([
      { op: 'removeClip', id: 'v3' },
      { op: 'removeClip', id: 's3' },
    ]),
  );
  await expect.poll(() => rows(ada.page).count()).toBeLessThan(count);
  await expect(rows(ada.page).nth(0)).not.toBeChecked();
  const left = await rows(ada.page).count();
  await expect(remove(ada.page)).toHaveText(`Remove ${left - 1} pauses`);
  await remove(ada.page).click();
  await expect.poll(async () => (await lane(bo.page, 'audio')).clips).toBeGreaterThan(left - 1);
  // The last of what was asked about goes away with the panel open.
  await inPage(ada.page, (t) => t.cmd.removePauses({ tracks: ['a1'] }));
  await inPage(bo.page, (t) => {
    const p = t.session.store.get();
    t.session.store.commit(Object.keys(p.clips).map((id) => ({ op: 'removeClip', id })));
  });
  await expect(found(ada.page)).toHaveText('There is no clip here to remove pauses from.');
  for (const one of [ada, bo]) {
    expect(one.errors).toEqual([]);
    await one.leave();
  }
});

test('a talk of an hour has more than a thousand pauses, and only those in view are there', async ({
  page,
}) => {
  await interview(page, quietFile().file);
  // The first shot over and over: an hour of it. The pauses of one are those of all.
  await inPage(page, (t) => {
    const p = t.session.store.get();
    const edits: unknown[] = [];
    for (let i = 3; i < 372; i++)
      for (const id of ['v1', 's1']) {
        const c = p.clips[id];
        edits.push({
          op: 'addClip',
          clip: { ...structuredClone(c), id: `${id}-${i}`, start: i * 290, linkId: `l${i}` },
        });
      }
    t.session.store.commit(edits);
    t.cmd.removePauses({ tracks: ['a1'] });
  });
  await expect(found(page)).toHaveText(/^1\d\d\d pauses, /, { timeout: 30_000 });
  expect(await rows(page).count()).toBeLessThan(60);
  const list = panel(page).getByRole('listbox', { name: 'Pauses' });
  const all = Number(await rows(page).first().getAttribute('aria-setsize'));
  await list.focus();
  await page.keyboard.press('End');
  const last = panel(page).locator(`[aria-posinset="${all}"]`);
  await expect(last).toBeInViewport();
  await page.keyboard.press('Space');
  await expect(last).not.toBeChecked();
  await expect(found(page)).toHaveText(new RegExp(`^${all - 1} of ${all} pauses, `));
  expect(await rows(page).count()).toBeLessThan(60);
  // At rest it asks for no frame of the display.
  const framesAsked = () =>
    page.evaluate(async () => {
      const real = window.requestAnimationFrame;
      let asked = 0;
      window.requestAnimationFrame = (fn) => (asked++, real(fn));
      await new Promise((done) => setTimeout(done, 1000));
      window.requestAnimationFrame = real;
      return asked;
    });
  await expect.poll(framesAsked, { timeout: 30_000 }).toBe(0);
});

test.describe('in a low window', () => {
  // The first steps stand above everything here, as they do for whoever is there for the first time.
  test.use({ viewport: { width: 1366, height: 650 }, storageState: { cookies: [], origins: [] } });
  test('the first of the pauses is seen, and not only that there are some', async ({ page }) => {
    await interview(page, quietFile().file);
    await expect(page.getByText('First edit')).toBeVisible();
    await inPage(page, (t) => t.cmd.removePauses());
    await expect(found(page)).toHaveText(/^\d+ pauses/);
    const body = (await page.locator('.pauses__body').boundingBox())!;
    const first = (await rows(page).first().boundingBox())!;
    expect(first.y + first.height).toBeLessThanOrEqual(body.y + body.height);
  });
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true });
  test('pauses are looked through with a finger', async ({ page }) => {
    await onPhone(page, quietFile().file);
    await lying(page, 'v1').tap({ position: { x: 20, y: 20 } });
    await dockTab(page, 'Inspector').tap();
    const open = page.locator('.insp').getByRole('button', { name: 'Remove pauses…' });
    await open.scrollIntoViewIfNeeded();
    await open.tap();
    await expect(found(page)).toHaveText(/^\d+ pauses/);
    const count = await rows(page).count();
    const row = rows(page).nth(1);
    await row.scrollIntoViewIfNeeded();
    expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect((await row.locator('.pauses__keep').boundingBox())!.width).toBeGreaterThanOrEqual(44);
    const second = (await pauses(page))[1];
    await row.locator('.pauses__keep').tap();
    await expect(remove(page)).toHaveText(`Remove ${count - 1} pauses`);
    // On the timeline a tap on one is heard as well, and it is still open behind it.
    await dockTab(page, 'Timeline').tap();
    await lying(page, 's1').tap({ position: await placeOf(page, (second.from + second.to) / 2) });
    await expect.poll(() => playing(page)).toBe('around');
    await dockTab(page, 'Inspector').tap();
    expect((await remove(page).boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await remove(page).tap();
    await expect(toast(page, `Removed ${count - 1} pauses`)).toBeVisible();
  });
});
