/** What a title, a shape and a solid look like, set for several at once, and for all captions of a track. */
import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  another,
  at,
  commit,
  inPage,
  lay,
  localProject,
  open,
  seek,
  select,
  toast,
  unfold,
  watchToasts,
} from './compound-stage';
import { newProject, noReloads, timelineHeight, trackErrors } from './helpers';
import { addCaptions, captions, setting, steps } from './see-stage';

const undo = (page: Page): Promise<void> => page.keyboard.press('Control+z');
const all = (page: Page): Locator => page.getByRole('switch', { name: /^All \d+ captions$/ });

/** Choose from the list of a row. */
async function choose(row: Locator, option: string): Promise<void> {
  await row.locator('.select').click();
  await row.page().getByRole('option', { name: option, exact: true }).click();
}

test.describe('with one caption selected', () => {
  test('letters, colours, box and place change in all of them, and the words in this one', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await localProject(page);
    await timelineHeight(page, 260);
    const ids = await addCaptions(page, 5);
    await select(page, [ids[1]]);
    await seek(page, 70);

    // The switch is there without being asked for, on, and says how many there are.
    await expect(all(page)).toBeChecked();
    await expect(page.locator('.insp__all')).toContainText('All 5 captions');
    const before = await steps(page);
    await choose(setting(page, 'Text', 'Font'), 'Anton');
    expect(await steps(page)).toBe(before + 1);
    // Anton has one weight, and every caption goes to that.
    for (const { text } of await captions(page)) expect(text).toMatchObject({ font: 'Anton', weight: 400 });
    await undo(page);
    for (const { text } of await captions(page)) expect(text).toMatchObject({ font: 'Inter' });

    // A drag of the slider is one step as well, however many it is for.
    const slider = setting(page, 'Text', 'Size').locator('.slider');
    const box = (await slider.boundingBox())!;
    await page.mouse.move(box.x + 20, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 60, box.y + box.height / 2, { steps: 4 });
    await page.mouse.up();
    const sizes = new Set((await captions(page)).map((c) => c.text!.size));
    expect(sizes.size).toBe(1);
    expect([...sizes][0]).toBeGreaterThan(0.1);
    expect(await steps(page)).toBe(before + 1);
    await undo(page);
    expect((await captions(page)).map((c) => c.text!.size)).toEqual(Array(5).fill(0.05));

    // The words are those of the one that is selected.
    await page.getByLabel('Text content').fill('Only here');
    expect((await captions(page)).filter((c) => c.text!.content === 'Only here')).toHaveLength(1);

    // The sections that are for all of them say so, and the others do not.
    const heads = page.locator('.insp .section__head');
    await expect(heads.filter({ hasText: 'all 5 captions' })).toHaveCount(4);
    await expect(heads.filter({ hasText: 'Mask' })).toHaveText('Mask');

    // Turned off, it is this caption alone.
    await all(page).click();
    await expect(heads.filter({ hasText: 'all 5 captions' })).toHaveCount(0);
    await setting(page, 'Text', 'Align').getByRole('button', { name: 'Align left' }).click();
    expect((await captions(page)).map((c) => c.text!.align)).toEqual([
      'center',
      'left',
      'center',
      'center',
      'center',
    ]);
    // On again, what they differ in is not shown as if they had it in common.
    await all(page).click();
    await expect(setting(page, 'Text', 'Align').locator('[aria-pressed="true"]')).toHaveCount(0);
    expect(errors.filter((e) => !e.includes('ERR_FAILED'))).toEqual([]);
  });

  test('a drag in the picture takes the others along, and says so once', async ({ page }) => {
    await localProject(page);
    const ids = await addCaptions(page, 3);
    await select(page, [ids[0]]);
    await seek(page, 20);
    const ys = async () => (await captions(page)).map((c) => Math.round(c.y * 100) / 100);
    const were = await ys();
    await expect(page.locator('.gizmo__handle').first()).toBeVisible();
    const drag = async (from: number, to: number) => {
      await page.mouse.move(...(await at(page, 0.5, from)));
      await page.mouse.down();
      await page.mouse.move(...(await at(page, 0.5, (from + to) / 2)));
      await page.mouse.move(...(await at(page, 0.5, to)));
      await page.mouse.up();
    };
    await drag(0.9, 0.6);
    const went = await ys();
    expect(went[0]).toBeLessThan(were[0] - 0.2);
    expect(new Set(went).size).toBe(1);
    const notice = toast(page, 'All 3 captions went along.');
    await notice.getByRole('button', { name: 'Only this one' }).click();
    await expect.poll(ys).toEqual([went[0], were[1], were[2]]);
    await expect(all(page)).not.toBeChecked();
  });

  test('all of it by keyboard alone', async ({ page }) => {
    await localProject(page);
    const ids = await addCaptions(page, 3);
    await select(page, [ids[0]]);
    await page.getByLabel('Text content').focus();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Show all captions as a list' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(all(page)).toBeFocused();
    await page.keyboard.press('Space');
    await expect(all(page)).not.toBeChecked();
    await page.keyboard.press('Space');
    await expect(all(page)).toBeChecked();
    // On to the font, which is chosen by typing its name.
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await page.keyboard.type('pacif');
    await page.keyboard.press('Enter');
    await expect
      .poll(async () => (await captions(page)).map((c) => c.text!.font))
      .toEqual(Array(3).fill('Pacifico'));
    // The weight, then Italic.
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Italic' })).toBeFocused();
    await page.keyboard.press('Enter');
    expect((await captions(page)).map((c) => c.text!.italic)).toEqual([true, true, true]);
  });

  test('there is no switch for the only caption, for a title, or for several of them', async ({ page }) => {
    await localProject(page);
    const ids = await addCaptions(page, 2);
    await lay(page, [{ id: 'title', type: 'text', track: 'v1', start: 0, duration: 60 }]);
    await select(page, ['title']);
    await expect(page.getByLabel('Text content')).toBeVisible();
    await expect(all(page)).toHaveCount(0);
    await select(page, ids);
    await expect(setting(page, 'Text', 'Font')).toBeVisible();
    await expect(all(page)).toHaveCount(0);
    await commit(page, [{ op: 'removeClip', id: ids[1] }]);
    await select(page, [ids[0]]);
    await expect(all(page)).toHaveCount(0);
  });
});

test.describe('with several selected', () => {
  test('titles are set together, and what they differ in is said', async ({ page }) => {
    await localProject(page);
    await timelineHeight(page, 220);
    await lay(page, [
      { id: 'one', type: 'text', track: 'v1', start: 0, duration: 20, content: 'One' },
      { id: 'two', type: 'text', track: 'v1', start: 20, duration: 90, content: 'Two' },
    ]);
    await inPage(page, (t) => {
      const { store } = t.session;
      const { text } = store.get().clips.two;
      store.commit([
        {
          op: 'updateClip',
          id: 'two',
          patch: {
            text: {
              ...text,
              font: 'Anton',
              weight: 400,
              size: 0.2,
              color: '#ff0000',
              italic: true,
              stroke: { ...text.stroke, enabled: true, color: '#00ff00' },
            },
          },
        },
      ]);
      t.ui.getState().select(['one', 'two']);
    });
    // The words are of one title: there is no field for them here.
    await expect(setting(page, 'Text', 'Font').locator('.select')).toHaveText('—');
    await expect(page.getByLabel('Text content')).toHaveCount(0);
    await expect(setting(page, 'Text', 'Size').locator('input')).toHaveValue('—');
    await expect(setting(page, 'Text', 'Colour').locator('.mono')).toHaveValue('—');
    const italic = page.getByRole('button', { name: 'Italic' });
    await expect(italic).toHaveAttribute('aria-pressed', 'mixed');

    // A press turns on for both what one of them has.
    const were = await steps(page);
    await italic.click();
    await expect(italic).toHaveAttribute('aria-pressed', 'true');
    expect(await steps(page)).toBe(were + 1);
    await setting(page, 'Text', 'Colour').locator('.mono').fill('#123456');
    await page.keyboard.press('Enter');
    await unfold(page, 'Text style');
    const outline = page.getByRole('switch', { name: 'Outline' });
    await expect(outline).not.toBeChecked();
    await expect(outline).toHaveAttribute('aria-description', 'On for some of them.');
    // Its rows say what the one that has it looks like.
    await expect(setting(page, 'Text style', 'Outline Colour').locator('.mono')).toHaveValue('#00FF00');
    await outline.click();
    await expect(outline).toBeChecked();

    const text = async (id: string) => (await open(page)).clips[id].text!;
    for (const id of ['one', 'two']) {
      expect(await text(id)).toMatchObject({ italic: true, color: '#123456', stroke: { enabled: true } });
    }
    // What was not touched is each their own still.
    expect((await text('one')).size).not.toBe(0.2);
    expect((await text('two')).size).toBe(0.2);

    // None takes longer to come in than it is there.
    const length = setting(page, 'Animation', 'In').getByRole('textbox');
    await length.fill('60');
    await length.press('Enter');
    expect((await text('one')).animIn.duration).toBe(20);
    expect((await text('two')).animIn.duration).toBe(60);
  });

  test('so are shapes and solids, each kind for itself', async ({ page }) => {
    await localProject(page);
    await timelineHeight(page, 220);
    await lay(page, [
      { id: 'red', type: 'solid', track: 'v1', start: 0, duration: 30, fill: '#ff0000' },
      { id: 'blue', type: 'solid', track: 'v1', start: 30, duration: 30, fill: '#0000ff' },
      { id: 'title', type: 'text', track: 'v2', start: 0, duration: 30 },
    ]);
    const id = await inPage(page, (t) => {
      const { store } = t.session;
      const { video } = {
        video: Object.values(store.get().tracks as Record<string, any>).find(
          (x: any) => x.id === store.get().clips.title.trackId,
        ),
      };
      const make = (id: string, start: number, kind: string) => ({
        ...store.get().clips.red,
        id,
        type: 'shape',
        name: 'Shape',
        trackId: (video as any).id,
        start,
        fit: 'none',
        shape: { ...store.get().clips.red.shape, kind, w: 0.3, h: 0.3, radius: 0.2 },
      });
      store.commit([
        { op: 'addClip', clip: make('box', 40, 'rect') },
        { op: 'addClip', clip: make('star', 80, 'star') },
      ]);
      t.ui.getState().select(['red', 'blue', 'title', 'box', 'star']);
      return 'box';
    });
    expect(id).toBe('box');
    const p = async () => (await open(page)).clips;
    const heads = page.locator('.insp .section__head');
    for (const name of ['Text', 'Shape', 'Solid'])
      await expect(heads.getByText(name, { exact: true })).toBeVisible();

    const colour = setting(page, 'Solid', 'Colour').locator('.mono');
    await expect(colour).toHaveValue('—');
    await colour.fill('#00ff00');
    await colour.press('Enter');
    expect([(await p()).red.shape!.fill, (await p()).blue.shape!.fill]).toEqual(['#00ff00', '#00ff00']);
    expect((await p()).box.shape!.fill).toBe('#ff0000');

    await expect(setting(page, 'Shape', 'Type').locator('.select')).toHaveText('—');
    // A row that means something for one of them is there: a star has points, a rectangle corners.
    await expect(setting(page, 'Shape', 'Points')).toBeVisible();
    await expect(setting(page, 'Shape', 'Corners').getByRole('textbox')).toHaveValue('20');
    await choose(setting(page, 'Shape', 'Type'), 'Ellipse');
    expect([(await p()).box.shape!.kind, (await p()).star.shape!.kind]).toEqual(['ellipse', 'ellipse']);
    await expect(setting(page, 'Shape', 'Points')).toHaveCount(0);
    await undo(page);
    expect([(await p()).box.shape!.kind, (await p()).star.shape!.kind]).toEqual(['rect', 'star']);
  });
});

test.describe('the style of a title, copied', () => {
  /** A title with letters of its own, and `n` captions. */
  async function stage(page: Page, n: number): Promise<string[]> {
    await localProject(page);
    await timelineHeight(page, 260);
    const ids = await addCaptions(page, n);
    await lay(page, [
      { id: 'title', type: 'text', track: 'v1', start: 0, duration: 60, content: 'Harbour' },
      { id: 'red', type: 'solid', track: 'v1', start: 60, duration: 60, fill: '#ff0000' },
    ]);
    await inPage(page, (t) => {
      const { store } = t.session;
      const { text } = store.get().clips.title;
      const style = { ...text, font: 'Anton', weight: 400, color: '#ffd60a' };
      store.commit([{ op: 'updateClip', id: 'title', patch: { text: style, y: -0.3 } }]);
    });
    return ids;
  }
  const fonts = async (page: Page) => (await captions(page)).map((c) => c.text!.font);
  const from = (page: Page, id: string, entry: string | RegExp) =>
    (async () => {
      await page.locator(`.clip[data-clip="${id}"]`).click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Attributes' }).click();
      await page.getByRole('menuitem', { name: entry }).click();
    })();

  test('goes from a title onto a caption, and from there onto all of them', async ({ page }) => {
    const ids = await stage(page, 3);
    const were = await captions(page);
    // Before there is anything to paste, the entry says what is missing.
    await page.locator('.clip[data-clip="title"]').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Attributes' }).click();
    const only = page.getByRole('menuitem', { name: 'Text style only' });
    await expect(only).toHaveAttribute('aria-disabled', 'true');
    await expect(only).toHaveAccessibleDescription('Copy the attributes of a title first.');
    await page.getByRole('menuitem', { name: /^Copy attributes/ }).click();

    await from(page, ids[1], 'Text style only');
    expect(await fonts(page)).toEqual(['Inter', 'Anton', 'Inter']);
    const notice = toast(page, 'Text style pasted onto 1 clip');
    const before = await steps(page);
    await notice.getByRole('button', { name: 'All 3 captions' }).click();
    expect(await fonts(page)).toEqual(['Anton', 'Anton', 'Anton']);
    expect(await steps(page)).toBe(before + 1);
    // Their words are their own. They grow from their middle now, and are seen where they were.
    const now = await captions(page);
    expect(now.map((c) => c.text!.content)).toEqual(were.map((c) => c.text!.content));
    for (const [i, c] of now.entries()) {
      expect([c.text!.grow, were[i].text!.grow]).toEqual(['middle', 'up']);
      expect(c.y).toBeGreaterThan(0.3);
      expect(c.y).toBeLessThan(were[i].y);
    }
    await undo(page);
    expect(await fonts(page)).toEqual(['Inter', 'Anton', 'Inter']);
  });

  test('is one of the parts to choose from, by keyboard alone, and only where there is a title', async ({
    page,
  }) => {
    const ids = await stage(page, 2);
    await select(page, ['title']);
    await page.keyboard.press('Control+Alt+c');
    // On something that is no title it is not offered.
    await select(page, ['red']);
    await page.keyboard.press('Control+Alt+Shift+v');
    const dialog = page.getByRole('dialog', { name: 'Paste attributes' });
    await expect(dialog.getByRole('switch', { name: 'Transform' })).toBeVisible();
    await expect(dialog.getByRole('switch', { name: 'Text style' })).toHaveCount(0);
    await page.keyboard.press('Escape');

    await select(page, ids);
    await page.keyboard.press('Control+Alt+Shift+v');
    const style = dialog.getByRole('switch', { name: 'Text style' });
    await expect(style).toBeChecked();
    // Everything but that is turned off, one after the other.
    for (const other of await dialog.getByRole('switch').all()) {
      if ((await other.getAttribute('aria-checked')) !== 'true') continue;
      if (await other.evaluate((el, own) => el === own, await style.elementHandle())) continue;
      await other.focus();
      await page.keyboard.press('Space');
    }
    await expect(dialog.locator('[role="switch"][aria-checked="true"]')).toHaveCount(1);
    await dialog.getByRole('button', { name: 'Paste' }).focus();
    await page.keyboard.press('Enter');
    await expect(dialog).toHaveCount(0);
    expect(await fonts(page)).toEqual(['Anton', 'Anton']);
    for (const c of await captions(page)) expect(c.y).toBeGreaterThan(0);

    // From the search, onto a clip that is none.
    await select(page, ['red']);
    await page.keyboard.press('Control+k');
    await page.keyboard.type('copy text style');
    await expect(page.getByRole('option').first()).toBeVisible();
    await page.keyboard.press('Escape');
    await inPage(page, (t) => t.cmd.pasteAttributes(['text']));
    await expect(toast(page, 'Select titles or captions to paste the text style onto.')).toBeVisible();
  });
});

test('a caption that somebody else adds or takes away counts at once', async ({ page, browser }) => {
  test.setTimeout(90_000);
  await noReloads(page);
  await newProject(page);
  await watchToasts(page);
  const ids = await addCaptions(page, 3);
  const { page: other, context } = await another(page, browser);
  await select(page, [ids[0]]);
  await expect(page.locator('.insp__all')).toContainText('All 3 captions');
  await commit(other, [{ op: 'removeClip', id: ids[2] }]);
  await expect(page.locator('.insp__all')).toContainText('All 2 captions');
  await inPage(
    other,
    (t, id) => {
      const clip = t.session.store.get().clips[id];
      t.session.store.commit([
        { op: 'addClip', clip: { ...clip, id: 'new', start: 600 } },
        { op: 'addClip', clip: { ...clip, id: 'last', start: 700 } },
      ]);
    },
    ids[0],
  );
  await expect(page.locator('.insp__all')).toContainText('All 4 captions');
  // What is set now is set for the one that has just come as well, and both of them see it.
  await page.getByRole('button', { name: 'Uppercase' }).click();
  await expect
    .poll(async () => (await captions(other)).map((c) => c.text!.uppercase))
    .toEqual([true, true, true, true]);
  // The one that is being looked at goes: the panel is the project's again.
  await commit(other, [{ op: 'removeClip', id: ids[0] }]);
  await expect(page.locator('.insp__all')).toHaveCount(0);
  await context.close();
});
