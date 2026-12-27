import { expect, test, type Page } from '@playwright/test';
import { MAIN, SOUND_AT_NORMAL_SPEED, type Clip, type ID } from '../packages/core/src/index';
import {
  another,
  commit,
  group,
  inPage,
  inspector,
  lay,
  localProject,
  open,
  problems,
  root,
  row,
  section,
  seek,
  select,
  toast,
  unfold,
  where,
  type Made,
} from './compound-stage';
import { importFixtures, newProject, noReloads, submenu, trackErrors } from './helpers';

/**
 * The panels around the viewer while a compound clip is selected or open: the inspector's section
 * about it, the mixer, the comments, the menu of the top bar, the export dialog, the colour panel,
 * and what a build that is too old for the project says. Driven with the pointer and the keys.
 */

const MAIN_ONLY = 'Markers and comments live on the main timeline. Go back to add one.';
const NEEDS_NEWER = 'This project needs a newer version of Tandem. Reload the page.';

/** Go to another workspace by its button in the top bar. */
const workspace = (page: Page, name: string): Promise<void> =>
  page.getByRole('group', { name: 'Workspace' }).getByRole('button', { name }).click();

/** A take with its sound over a solid, made into the compound clip “Opening”. */
async function stage(page: Page): Promise<Made & { snd: ID }> {
  await importFixtures(page, ['testsrc.mp4']);
  await lay(page, [
    { id: 'back', type: 'solid', track: 'v1', start: 0, duration: 120, fill: '#1f3a5f' },
    { id: 'film', type: 'video', track: 'v2', start: 0, duration: 60, file: 'testsrc.mp4', link: 'lk' },
    { id: 'sound', type: 'audio', track: 'a1', start: 0, duration: 60, file: 'testsrc.mp4', link: 'lk' },
  ]);
  const made = await group(page, ['film', 'sound'], 'Opening');
  return made as Made & { snd: ID };
}

/** Lay a second clip of the compound clip `made` on the timeline, its two halves linked. */
async function again(page: Page, made: Made & { snd: ID }, start: number): Promise<{ pic: ID; snd: ID }> {
  const { clips } = await open(page);
  const copy = (id: ID, as: ID): Clip => ({ ...clips[id], id: as, start, linkId: 'again' });
  await commit(page, [
    { op: 'addClip', clip: copy(made.pic, 'pic2') },
    { op: 'addClip', clip: copy(made.snd, 'snd2') },
  ]);
  return { pic: 'pic2', snd: 'snd2' };
}

test.describe('the inspector of a compound clip', () => {
  test('names it, renames it for every clip that shows it, and says how often it is used and how long it is', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await localProject(page);
    const made = await stage(page);
    await select(page, [made.pic, made.snd]);

    // The picture and the sound of it are one compound clip.
    await expect(inspector(page).locator('.insp__title')).toHaveText('Opening');
    await expect(inspector(page).locator('.badge')).toHaveText('compound');
    await expect(row(page, 'In project').locator('.row__ctrl')).toHaveText('Used once');
    await expect(row(page, 'Length').locator('.row__ctrl')).toHaveText('00:00:02:00');
    const two = await again(page, made, 60);
    await expect(row(page, 'In project').locator('.row__ctrl')).toHaveText('Used 2 times');

    const field = page.getByRole('textbox', { name: 'Compound clip name' });
    const called = async () => (await root(page)).sequences[made.seq].name;
    // Enter takes a name.
    await field.fill('Harbour');
    expect(await called()).toBe('Opening');
    await field.press('Enter');
    expect(await called()).toBe('Harbour');
    await expect(inspector(page).locator('.insp__title')).toHaveText('Harbour');
    // So does leaving the field.
    await field.fill('Harbour at dawn');
    await inspector(page).locator('.insp__title').click();
    await expect.poll(called).toBe('Harbour at dawn');
    // Escape gives up what was typed, and a name with nothing in it is no name.
    await field.fill('No');
    await field.press('Escape');
    await expect(field).toHaveValue('Harbour at dawn');
    await field.fill('   ');
    await field.press('Enter');
    await expect(field).toHaveValue('Harbour at dawn');
    expect(await called()).toBe('Harbour at dawn');
    // One step each for the two names that were taken.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('Control+z');
    expect(await called()).toBe('Harbour');
    await page.keyboard.press('Control+Shift+z');
    expect(await called()).toBe('Harbour at dawn');

    // The other clip of it goes by the same name.
    await select(page, [two.pic, two.snd]);
    await expect(inspector(page).locator('.insp__title')).toHaveText('Harbour at dawn');

    // What a compound clip has no use for is not offered; what it has in common with a film is.
    await unfold(page, 'Audio');
    await expect(section(page, 'Transform').locator('.row', { hasText: 'Fit' })).toHaveCount(0);
    await expect(section(page, 'Audio').locator('.row', { hasText: 'Volume' })).toBeVisible();
    await expect(section(page, 'Audio').locator('.row', { hasText: 'Loudness' })).toHaveCount(0);
    // Selected with an ordinary clip, it is one of several clips and has no section of its own.
    await select(page, ['back', made.pic, made.snd]);
    await expect(section(page, 'Compound clip')).toHaveCount(0);
    await expect(section(page, 'Audio').locator('.row', { hasText: 'Loudness' })).toHaveCount(0);
    expect(problems(errors)).toEqual([]);
  });

  test('takes the name that is being typed before a press on another clip selects that', async ({ page }) => {
    const errors = trackErrors(page);
    await localProject(page);
    const made = await stage(page);
    const field = page.getByRole('textbox', { name: 'Compound clip name' });
    const called = async () => (await root(page)).sequences[made.seq].name;

    await select(page, [made.pic, made.snd]);
    await field.fill('Harbour');
    await page.locator('[data-clip="back"]').click();
    expect(await called()).toBe('Harbour');
    await expect(field).toHaveCount(0);

    // Dragging the pointer over the field itself is no press elsewhere.
    await select(page, [made.pic, made.snd]);
    await field.fill('Harbour at dawn');
    await field.click();
    expect(await called()).toBe('Harbour');
    await inspector(page).getByRole('button', { name: 'Open', exact: true }).click();
    expect(await called()).toBe('Harbour at dawn');
    await expect(page.locator('.inside')).toHaveAccessibleName('Inside “Harbour at dawn”');
    expect(problems(errors)).toEqual([]);
  });

  test('opens it, copies it for one clip alone, and takes it apart after asking', async ({ page }) => {
    const errors = trackErrors(page);
    await localProject(page);
    const made = await stage(page);
    const two = await again(page, made, 60);
    await select(page, [made.pic, made.snd]);
    const button = (name: string) => section(page, 'Compound clip').getByRole('button', { name });

    // Opened from the keyboard, which goes on to the way back out.
    await button('Open').focus();
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await where(page)).looking).toBe(made.seq);
    await expect(page.locator('.inside__back')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await where(page)).looking).toBe(MAIN);

    // A copy of its own: the other clip keeps what it showed.
    await select(page, [two.pic, two.snd]);
    await button('Make independent copy').click();
    await expect(row(page, 'In project').locator('.row__ctrl')).toHaveText('Used once');
    const { clips, sequences } = await root(page);
    const own = clips[two.pic].seqId as ID;
    expect(own).not.toBe(made.seq);
    expect(clips[two.snd].seqId).toBe(own);
    expect(clips[made.pic].seqId).toBe(made.seq);
    await expect(inspector(page).locator('.insp__title')).toHaveText(sequences[own].name);
    await expect(toast(page, `This clip now shows its own copy, “${sequences[own].name}”.`)).toBeVisible();

    // Taking it apart asks first when something of the clip itself would be lost.
    await commit(page, [{ op: 'updateClip', id: two.pic, patch: { opacity: 0.5 } }]);
    await button('Take apart').focus();
    await page.keyboard.press('Enter');
    const question = page.getByRole('dialog', { name: `Take apart “${sequences[own].name}”?` });
    await expect(question).toContainText('This compound clip has its own opacity.');
    await page.keyboard.press('Escape');
    await expect(question).toHaveCount(0);
    await expect(button('Take apart')).toBeFocused();
    expect(Object.keys((await root(page)).clips)).toContain(two.pic);
    await page.keyboard.press('Enter');
    await question.getByRole('button', { name: 'Take apart' }).click();
    await expect(question).toHaveCount(0);
    await expect
      .poll(async () =>
        Object.values((await root(page)).clips)
          .map((c) => `${c.seqId ? 'compound ' : ''}${c.type}@${c.start}+${c.duration}`)
          .sort(),
      )
      .toEqual(['audio@60+60', 'compound audio@0+60', 'compound video@0+60', 'solid@0+120', 'video@60+60']);
    // What came out is selected, and the panel is about that.
    await expect(section(page, 'Compound clip')).toHaveCount(0);

    // With nothing to lose it asks nothing; the keyboard is not left nowhere.
    await select(page, [made.pic, made.snd]);
    await button('Take apart').focus();
    await page.keyboard.press('Enter');
    await expect(section(page, 'Compound clip')).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(inspector(page).locator('.section__head').first()).toBeFocused();
    expect(Object.values((await root(page)).clips).some((c) => c.seqId)).toBe(false);
    expect(problems(errors)).toEqual([]);
  });

  test('keeps the speed out of reach while its sound is in the selection, and says why', async ({ page }) => {
    const errors = trackErrors(page);
    await localProject(page);
    const { pic, snd } = await stage(page);
    await select(page, [pic, snd]);
    await unfold(page, 'Speed');
    const speed = section(page, 'Speed');
    const tooltip = page.locator('.tooltip');

    // Each of the rows says the reason to the pointer and to the keyboard, and has it as description.
    for (const name of ['Speed', 'Reverse']) {
      const held = speed.getByRole('group', { name, exact: true });
      await expect(held).toHaveAttribute('aria-disabled', 'true');
      await expect(held).toHaveAccessibleDescription(SOUND_AT_NORMAL_SPEED);
      await held.scrollIntoViewIfNeeded();
      const box = (await held.boundingBox())!;
      await page.mouse.move(box.x + 30, box.y + box.height / 2);
      await expect(tooltip).toHaveText(SOUND_AT_NORMAL_SPEED);
      await page.mouse.move(700, 850);
      await expect(tooltip).toHaveCount(0);
    }
    await speed.locator('.section__head').focus();
    await page.keyboard.press('Tab');
    await expect(speed.getByRole('group', { name: 'Speed', exact: true })).toBeFocused();
    await expect(tooltip).toHaveText(SOUND_AT_NORMAL_SPEED);
    // The controls in the row are out of the keyboard's way: next come the presets.
    await page.keyboard.press('Tab');
    const twice = speed.getByRole('button', { name: '2×', exact: true });
    await expect(speed.getByRole('button', { name: '0.25×', exact: true })).toBeFocused();
    await expect(twice).toHaveAttribute('aria-disabled', 'true');
    await expect(twice).toHaveAccessibleDescription(SOUND_AT_NORMAL_SPEED);
    for (const name of ['Custom', 'Ramp up']) {
      const shape = speed.getByRole('button', { name, exact: true });
      await expect(shape).toHaveAttribute('aria-disabled', 'true');
      await expect(shape).toHaveAccessibleDescription(SOUND_AT_NORMAL_SPEED);
    }
    // Back to normal speed is never refused, and neither is having no ramp.
    await expect(speed.getByRole('button', { name: '1×', exact: true })).not.toHaveAttribute('aria-disabled');
    await expect(speed.getByRole('button', { name: 'None', exact: true })).not.toHaveAttribute(
      'aria-disabled',
    );

    // Pressed all the same, by either hand, they do nothing.
    const before = (await root(page)).clips;
    await twice.click({ force: true });
    await twice.focus();
    await page.keyboard.press('Enter');
    await speed.getByRole('button', { name: 'Ramp up' }).click({ force: true });
    const box = (await speed.getByRole('switch', { name: 'Reverse', includeHidden: true }).boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    expect((await root(page)).clips).toEqual(before);
    await expect(speed.locator('.row', { hasText: 'Keep pitch' })).toHaveCount(0);

    // Without its sound the picture takes any speed.
    await page.mouse.move(700, 850);
    await commit(page, [{ op: 'removeClip', id: snd }]);
    await select(page, [pic]);
    await expect(speed.getByRole('group', { name: 'Speed', exact: true })).toHaveCount(0);
    await expect(twice).not.toHaveAttribute('aria-disabled');
    await twice.click();
    expect((await root(page)).clips[pic]).toMatchObject({ speed: 2, duration: 30 });
    await speed.getByRole('switch', { name: 'Reverse' }).click();
    expect((await root(page)).clips[pic].reverse).toBe(true);
    expect(problems(errors)).toEqual([]);
  });

  test('says what is the matter with one that shows nothing or is silent', async ({ page }) => {
    const errors = trackErrors(page);
    await localProject(page);
    const { seq, pic, snd } = await stage(page);
    await select(page, [pic, snd]);
    const trouble = section(page, 'Compound clip').locator('.insp__trouble');
    await expect(section(page, 'Compound clip')).toBeVisible();
    await expect(trouble).toHaveCount(0);

    await commit(page, [{ op: 'updateClip', id: snd, patch: { speed: 2 } }]);
    await expect(trouble).toHaveText(
      'No sound at this speed: the sound of a compound clip plays at normal speed only.',
    );
    await commit(page, [
      { op: 'updateClip', id: snd, patch: { speed: 1 } },
      { op: 'removeClip', id: 'film' },
      { op: 'removeClip', id: 'sound' },
    ]);
    await expect(trouble).toHaveText('Empty: there is nothing inside yet. Open it to add clips.');
    await commit(page, [{ op: 'removeSequence', id: seq }]);
    await expect(trouble).toHaveText('Missing: the compound clip this shows no longer exists.');
    // There is nothing to open, to copy or to take apart, and no name to change.
    await expect(section(page, 'Compound clip').getByRole('button')).toHaveCount(1);
    await expect(page.getByRole('textbox', { name: 'Compound clip name' })).toHaveCount(0);
    await expect(inspector(page).locator('.insp__title')).toHaveText('Compound clip');
    await select(page, [snd]);
    await expect(page.getByRole('textbox', { name: 'Clip name' })).toHaveAttribute(
      'placeholder',
      'Compound clip',
    );
    expect(problems(errors)).toEqual([]);
  });
});

test.describe('the one name of a compound clip', () => {
  test('is changed in the inspector or from the menu, and is the same wherever it is shown', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await localProject(page);
    const made = await stage(page);
    // A name of its own, as an earlier version could give it, is not what it is called by.
    await commit(page, [{ op: 'updateClip', id: made.pic, patch: { name: 'Mine' } }]);
    const clip = page.locator(`.clip[data-clip="${made.pic}"]`);
    const everywhere = async (name: string) => {
      await expect(clip.locator('.clip__name')).toHaveText(name);
      await expect(inspector(page).locator('.insp__title')).toHaveText(name);
      await expect(page.locator(`.pool .compound[aria-label="${name}, compound clip"]`)).toHaveCount(1);
    };
    // One half of it selected, there is one field with its name, and not a second one for the clip.
    await select(page, [made.pic]);
    await everywhere('Opening');
    await expect(inspector(page).getByRole('textbox', { name: /name$/i })).toHaveCount(1);
    const field = page.getByRole('textbox', { name: 'Compound clip name' });
    await field.fill('Harbour');
    await field.press('Enter');
    await everywhere('Harbour');
    await clip.click({ button: 'right', position: { x: 30, y: 34 } });
    await (await submenu(page, 'Compound clip')).getByRole('menuitem', { name: 'Rename…' }).click();
    await page.getByRole('textbox', { name: 'Name of the compound clip' }).fill('Dawn');
    await page.keyboard.press('Enter');
    await everywhere('Dawn');
    // Gone, it is called by what is left: its own name, which can be changed as any clip's can.
    await commit(page, [{ op: 'removeSequence', id: made.seq }]);
    await select(page, [made.pic]);
    await expect(inspector(page).locator('.insp__title')).toHaveText('Mine');
    await expect(page.getByRole('textbox', { name: 'Clip name' })).toHaveValue('Mine');
    expect(problems(errors)).toEqual([]);
  });
});

test.describe('a sound inside that is not heard outside', () => {
  test('is promised by nobody, said by the mixer and the inspector, and added with a button', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await localProject(page);
    await importFixtures(page, ['tone.ogg']);
    await lay(page, [{ id: 'back', type: 'solid', track: 'v1', start: 0, duration: 60, fill: '#1f3a5f' }]);
    const { pic, seq } = await group(page, ['back'], 'Backdrop');
    await workspace(page, 'Audio');
    const mixer = page.locator('.panel', { has: page.locator('.mixer') });
    const note = mixer.locator('.mixer__note');
    const trouble = inspector(page).locator('[data-trouble="unheard"]');
    await inPage(page, (t, id) => t.cmd.openCompound(id), pic);
    // Before there is a sound, what it takes for one to be heard outside.
    await expect(mixer.locator('.empty')).toContainText(
      'To hear it outside too, go back afterwards, right-click the clip and choose “Compound clip”, then “Add its sound”.',
    );
    await expect(note).toHaveCount(0);
    await inPage(page, (t) => {
      const tone = Object.values(t.session.store.get().assets as Record<string, { id: string }>)[0];
      t.cmd.addAsset(tone);
    });
    await expect(note).toHaveText(
      'The clip you opened does not play this sound. Go back, right-click it and choose “Add its sound”.',
    );
    // What it says to do can be done from here, where the mixer is in the place of the inspector.
    await page.keyboard.press('u');
    await expect(page.locator('.insp')).toHaveCount(0);
    await page.locator(`.clip[data-clip="${pic}"]`).click({ button: 'right', position: { x: 30, y: 34 } });
    await submenu(page, 'Compound clip');
    await expect(page.getByRole('menuitem', { name: 'Add its sound' })).toBeEnabled();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await inPage(page, (t, id) => t.cmd.openCompound(id), pic);
    await expect(note).toBeVisible();
    // Opened by its name, through no clip, there is none to speak of.
    await page.keyboard.press('u');
    await inPage(page, (t, seq) => t.cmd.openSequence(seq), seq);
    await expect(mixer.locator('.panel__title')).toContainText('inside');
    await expect(note).toHaveCount(0);
    await page.keyboard.press('u');

    await workspace(page, 'Edit');
    await select(page, [pic]);
    await expect(trouble).toContainText('Sound inside not heard: this clip has a picture only.');
    const add = trouble.getByRole('button', { name: 'Add its sound' });
    // At another speed it cannot be, which is said in place of doing it.
    await commit(page, [{ op: 'updateClip', id: pic, patch: { speed: 2 } }]);
    await expect(trouble).toContainText('Set it to normal speed to add its sound.');
    await add.click();
    await expect(toast(page, 'Set “Backdrop” to normal speed first.')).toBeVisible();
    await commit(page, [{ op: 'updateClip', id: pic, patch: { speed: 1 } }]);
    await add.click();
    await expect(trouble).toHaveCount(0);
    const sounds = Object.values((await root(page)).clips).filter((c) => c.type === 'audio');
    expect(sounds.map((c) => [c.seqId, c.start, c.duration])).toEqual([[seq, 0, 60]]);
    await expect(inspector(page).locator('.insp__title')).toHaveText('Backdrop');
    await workspace(page, 'Audio');
    await inPage(page, (t, id) => t.cmd.openCompound(id), pic);
    await expect(mixer.locator('.panel__title')).toContainText('inside');
    await expect(note).toHaveCount(0);
    // Two deep it is the clip on the timeline in between that it goes by.
    await page.keyboard.press('u');
    await commit(page, [{ op: 'removeClip', id: sounds[0].id }]);
    const outer = await group(page, [pic], 'Outer');
    await inPage(page, (t, id) => t.cmd.openCompound(id), outer.pic);
    await expect(note).toHaveCount(0);
    await inPage(page, (t, id) => t.cmd.openCompound(id), pic);
    await expect(note).toBeVisible();
    expect(problems(errors)).toEqual([]);
  });

  test('and a part that is not shown are both said in the inspector', async ({ page }) => {
    const errors = trackErrors(page);
    await localProject(page);
    const made = await stage(page);
    const film = Object.values((await root(page)).sequences[made.seq].clips).find((c) => c.id === 'film')!;
    await commit(page, [
      { op: 'updateClip', id: 'film', patch: { duration: 30 } },
      {
        op: 'addClip',
        clip: { ...film, id: 'hole', assetId: null, linkId: null, seqId: 'gone', start: 30, duration: 30 },
      },
      { op: 'removeClip', id: made.snd },
    ]);
    await select(page, [made.pic]);
    await expect(inspector(page).locator('[data-trouble="part"]')).toHaveText(
      'Part not shown: a compound clip inside “Opening” has been deleted, so that part shows nothing; open “Opening” and delete the clip that is left.',
    );
    await expect(inspector(page).locator('[data-trouble="unheard"]')).toBeVisible();
    expect(problems(errors)).toEqual([]);
  });
});

test.describe('the panels while a compound clip is open', () => {
  test('the mixer has the tracks that are open and says which they are', async ({ page }) => {
    const errors = trackErrors(page);
    await localProject(page);
    const made = await stage(page);
    const silent = await group(page, ['back'], 'Backdrop');
    await workspace(page, 'Audio');
    const mixer = page.locator('.panel', { has: page.locator('.mixer') });
    const strips = mixer.locator('.strip:not(.strip--master)');
    await expect(mixer.locator('.panel__title')).toHaveText('Mixer');
    const onMain = await strips.count();
    const tracks = Object.values((await root(page)).tracks).filter((t) => t.kind === 'audio');
    expect(onMain).toBe(tracks.length);

    await inPage(page, (t, id) => t.cmd.openCompound(id), made.pic);
    await expect(mixer.locator('.panel__title')).toHaveText('Mixer — inside “Opening”');
    await expect(strips).toHaveCount(1);
    // A fader in here is that of the track inside.
    await strips.getByRole('button', { name: /^Mute/ }).click();
    const inner = Object.values((await open(page)).tracks).find((t) => t.kind === 'audio')!;
    expect(inner.muted).toBe(true);
    expect(Object.values((await root(page)).tracks).some((t) => t.muted)).toBe(false);
    await strips.getByRole('button', { name: /^Mute/ }).click();
    await page.keyboard.press('u');
    await expect(mixer.locator('.panel__title')).toHaveText('Mixer');
    await expect(strips).toHaveCount(onMain);

    // One without sound has no strips, which is said; the output is still metered.
    await inPage(page, (t, id) => t.cmd.openCompound(id), silent.pic);
    await expect(mixer.locator('.panel__title')).toHaveText('Mixer — inside “Backdrop”');
    await expect(strips).toHaveCount(0);
    await expect(mixer.locator('.empty')).toContainText('No sound in here');
    await expect(mixer.getByText('Master')).toBeVisible();
    expect(problems(errors)).toEqual([]);
  });

  test('comments are kept on the main timeline, and lead back to it', async ({ page }) => {
    const errors = trackErrors(page);
    await localProject(page);
    const { seq, pic } = await stage(page);
    await page.locator('.topbar').getByRole('button', { name: 'Comments' }).click();
    const box = page.locator('.composer textarea');
    const card = (text: string) => page.locator('.comment', { hasText: text });
    const post = page.locator('.composer').getByRole('button', { name: 'Comment', exact: true });
    await seek(page, 20);
    await box.fill('More of the harbour');
    await post.click();
    await seek(page, 90);
    await box.fill('Too dark');
    await post.click();
    await expect(card('Too dark')).toHaveAttribute('data-current', 'true');
    await expect(card('More of the harbour')).toHaveAttribute('data-current', 'false');

    // Inside, frame 20 is another moment than the one the first is pinned to.
    await seek(page, 20);
    await expect(card('More of the harbour')).toHaveAttribute('data-current', 'true');
    await inPage(page, (t, id) => t.cmd.openCompound(id), pic);
    expect(await where(page)).toMatchObject({ looking: seq, frame: 20 });
    await expect(page.locator('.comment[data-current="true"]')).toHaveCount(0);

    // The box says so before a word is typed, and there is nothing to press that would be refused.
    await expect(box).toHaveAttribute('placeholder', MAIN_ONLY);
    await expect(box).toHaveAccessibleDescription(MAIN_ONLY);
    await box.fill('Hold this longer');
    await expect(post).toBeDisabled();
    await box.press('Enter');
    await expect(toast(page, MAIN_ONLY)).toBeVisible();
    await expect(page.locator('.comment')).toHaveCount(2);

    // The way back takes along what was written, and the keyboard is in the box to go on.
    await page.locator('.composer').getByRole('button', { name: 'Back to the main timeline' }).click();
    expect((await where(page)).looking).toBe(MAIN);
    await expect(box).toBeFocused();
    await expect(box).toHaveValue('Hold this longer');
    await box.press('Enter');
    await expect(page.locator('.comment')).toHaveCount(3);

    // A comment chosen from inside leads to the main timeline and to its frame there.
    await inPage(page, (t, id) => t.cmd.openCompound(id), pic);
    expect((await where(page)).looking).toBe(seq);
    await card('Too dark').locator('.comment__tc').click();
    await expect.poll(() => where(page)).toMatchObject({ looking: MAIN, frame: 90 });
    await expect(card('Too dark')).toHaveAttribute('data-current', 'true');

    // Two deep, the way back is all the way to the main timeline.
    await inPage(page, (t, id) => t.cmd.openCompound(id), pic);
    const inner = await group(page, ['film', 'sound'], 'Take');
    await inPage(page, (t, id) => t.cmd.openCompound(id), inner.pic);
    expect((await where(page)).looking).toBe(inner.seq);
    await page.locator('.composer').getByRole('button', { name: 'Back to the main timeline' }).click();
    expect((await where(page)).looking).toBe(MAIN);
    expect(problems(errors)).toEqual([]);
  });

  test('the export is of the main timeline, and a problem inside leads to the clip there', async ({
    page,
  }) => {
    await localProject(page);
    await importFixtures(page, ['testsrc.mp4']);
    const [file] = Object.values((await root(page)).assets);
    await commit(page, [
      { op: 'addAsset', asset: { ...file, id: 'away', name: 'away.mp4', uploaded: false } },
    ]);
    await lay(page, [
      { id: 'back', type: 'solid', track: 'v1', start: 0, duration: 120, fill: '#1f3a5f' },
      { id: 'film', type: 'video', track: 'v2', start: 30, duration: 60, file: 'away.mp4' },
    ]);
    const { seq, pic } = await group(page, ['film'], 'Opening');
    await inPage(page, (t, id) => t.cmd.openCompound(id), pic);
    expect((await where(page)).looking).toBe(seq);

    await page.keyboard.press('Control+e');
    const dialog = page.getByRole('dialog', { name: 'Export' });
    await expect(dialog).toContainText('Exports the main timeline.');
    await expect(dialog).toContainText('Press I and O there to mark a range.');
    await expect(dialog).toContainText('0:04.0');
    await expect(dialog).toContainText('“away.mp4” is not on this device or the server');
    const place = dialog.getByRole('button', { name: '00:00:01:00 in “Opening”' });
    await expect(place).toBeVisible();
    await place.click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => where(page)).toEqual({ looking: MAIN, frame: 30, path: [], selection: [pic] });
    await expect(inspector(page).locator('.insp__title')).toHaveText('Opening');
  });

  test('the menu of edit commands has those of compound clips, each where it can be used', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await localProject(page);
    const { seq, pic, snd } = await stage(page);
    const item = (name: string) => page.getByRole('menuitem', { name: new RegExp(`^${name}`) });
    const show = async () => {
      await page.getByRole('button', { name: 'Edit commands' }).click();
      await submenu(page, 'Compound clip');
    };
    const off = async (): Promise<string[]> => {
      const names = [
        'Make compound clip',
        'Open compound clip',
        'Back to the timeline outside',
        'Make independent copy',
        'Take apart compound clip',
      ];
      const out: string[] = [];
      for (const name of names) if (await item(name).isDisabled()) out.push(name);
      return out;
    };

    await show();
    expect(await off()).toEqual([
      'Make compound clip',
      'Open compound clip',
      'Back to the timeline outside',
      'Make independent copy',
      'Take apart compound clip',
    ]);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');

    await select(page, [pic, snd]);
    await show();
    expect(await off()).toEqual(['Back to the timeline outside']);
    await item('Open compound clip').click();
    await expect.poll(async () => (await where(page)).looking).toBe(seq);
    await show();
    expect(await off()).toEqual([
      'Make compound clip',
      'Open compound clip',
      'Make independent copy',
      'Take apart compound clip',
    ]);
    await item('Back to the timeline outside').click();
    await expect.poll(async () => (await where(page)).looking).toBe(MAIN);

    // The colour panel goes by the same name, and says where the files inside are looked after.
    await select(page, [pic, snd]);
    await workspace(page, 'Colour');
    const colour = page.locator('.panel', { has: page.getByRole('tab', { name: 'LUT & Input' }) });
    await expect(colour).toContainText('Opening');
    await page.getByRole('tab', { name: 'LUT & Input' }).click();
    await expect(colour).toContainText('Open the compound clip to set them.');

    // The sheet of shortcuts has the keys of the menu, and the one that the viewer takes itself.
    await page.keyboard.press('Shift+Slash');
    const sheet = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
    const line = (text: string) => sheet.locator('.shortcut', { hasText: text });
    await expect(line('Open the selected compound clip').locator('.kbd')).toHaveText('↵');
    await expect(line('Back to the timeline outside').locator('.kbd')).toHaveText('U');
    await expect(line('Open a compound clip')).toContainText('Double-click it');
    await page.keyboard.press('Escape');

    // The palette finds every one of them by the word for what they are about.
    await page.keyboard.press('Control+k');
    await page.locator('.palette input').fill('compound');
    const found = page.locator('.palette__item');
    for (const name of [
      'Make compound clip',
      'Open compound clip',
      'Back to the timeline outside',
      'Make independent copy',
      'Take apart compound clip',
      'Delete unused compound clips',
    ])
      await expect(found.filter({ hasText: name })).toHaveCount(1);
    expect(problems(errors)).toEqual([]);
  });
});

test.describe('people who may only look, and builds that are too old', () => {
  test('someone with view-only access goes in and changes nothing', async ({ page, browser }) => {
    await noReloads(page);
    await newProject(page);
    const meta = await inPage(page, (t) => t.session.getMeta());
    test.skip(!meta.online || !meta.shared, 'collaboration server not reachable');
    await lay(page, [{ id: 'back', type: 'solid', track: 'v1', start: 0, duration: 120, fill: '#1f3a5f' }]);
    const { seq, pic } = await group(page, ['back'], 'Backdrop');
    const { page: viewer, context, errors } = await another(page, browser, 'viewer');
    await select(viewer, [pic]);
    const compound = section(viewer, 'Compound clip');
    await expect(viewer.locator('.insp__name')).toHaveAttribute('inert', '');
    await expect(compound.getByRole('button', { name: 'Take apart' })).toBeDisabled();
    await expect(compound.getByRole('button', { name: 'Make independent copy' })).toBeDisabled();
    await compound.getByRole('button', { name: 'Open' }).click();
    await expect.poll(async () => (await where(viewer)).looking).toBe(seq);
    await expect(viewer.locator('.inside')).toHaveAccessibleName('Inside “Backdrop”');
    await viewer.keyboard.press('u');
    await expect.poll(async () => (await where(viewer)).looking).toBe(MAIN);
    expect(errors).toEqual([]);
    await context.close();
  });

  test('a project that a newer version has changed says so where it otherwise says it is saved', async ({
    page,
  }) => {
    await localProject(page);
    await expect(page.locator('.conn')).toHaveText('Saved on this device');
    await page.evaluate(() => (window as any).tandem.session.store.doc.getMap('meta').set('schema', 9999));
    await expect(page.locator('.conn')).toHaveText('Newer version: view only');
    await page.locator('.conn').hover();
    await expect(page.locator('.tooltip')).toHaveText(
      'This project was changed by a newer version of Tandem. Reload to edit it.',
    );
  });

  test('a page that is too old to be shown the project says that and offers to load itself anew', async ({
    page,
    browser,
  }) => {
    await noReloads(page);
    await newProject(page);
    const meta = await inPage(page, (t) => t.session.getMeta());
    test.skip(!meta.online || !meta.shared, 'collaboration server not reachable');
    await lay(page, [{ id: 'back', type: 'solid', track: 'v1', start: 0, duration: 120, fill: '#1f3a5f' }]);
    await group(page, ['back'], 'Backdrop');
    await expect(page.locator('.conn')).toHaveText('All changes synced');
    const link: string = await inPage(page, (t) => t.session.inviteLink('editor'));

    // A page that knocks at the server as a build from before compound clips does, until it is
    // told to be one of today: then the next load is.
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.addInitScript(() => {
      window.WebSocket = new Proxy(window.WebSocket, {
        construct(target, args) {
          const url = new URL(String(args[0]), location.href);
          if (!url.pathname.startsWith('/ws/')) {
            return Object.assign(new EventTarget(), { readyState: 0, send() {}, close() {} });
          }
          if (localStorage.getItem('today') !== '1') url.searchParams.set('schema', '1');
          return new target(url.href);
        },
      });
    });
    const old = await context.newPage();
    await old.goto(link);
    const splash = old.locator('.splash');
    await expect(splash).toContainText('This project is not available');
    await expect(splash).toContainText(NEEDS_NEWER);
    await expect(splash).not.toContainText('expired');
    await expect(splash).not.toContainText('Still trying');
    const reload = splash.getByRole('button', { name: 'Reload' });
    await expect(reload).toBeVisible();

    await old.evaluate(() => {
      localStorage.setItem('today', '1');
      (window as any).__before = true;
    });
    await reload.click();
    await expect(old.locator('.tl')).toBeVisible();
    expect(await old.evaluate(() => (window as any).__before)).toBeUndefined();
    await expect.poll(async () => Object.keys((await root(old)).clips).length).toBe(1);
    await expect(old.locator('.conn')).toHaveText('All changes synced');
    await context.close();
  });
});
