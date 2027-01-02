/** Slow moves, and several pictures on one screen: the section "Arrange & Move", the menu and the palette. */
import { expect, test, type Page } from '@playwright/test';
import type { Clip } from '../packages/core/src/index';
import {
  another,
  commit,
  inPage,
  lay,
  localProject,
  open,
  section,
  seek,
  select,
  toast,
  unfold,
  where,
} from './compound-stage';
import { importFixtures, menuEntry, newProject, noReloads, submenu } from './helpers';
import { steps } from './see-stage';

const NAME = 'Arrange & Move';
const ways = (page: Page, row: 'Arrange' | 'Slow move') =>
  section(page, NAME).getByRole('group', { name: row, exact: true });
const way = (page: Page, row: 'Arrange' | 'Slow move', name: string) =>
  ways(page, row).getByRole('button', { name, exact: true });
/** The chosen ones of a row. */
const chosen = (page: Page, row: 'Arrange' | 'Slow move') =>
  ways(page, row)
    .locator('[aria-pressed="true"]')
    .evaluateAll((all) => all.map((e) => e.textContent));
const clip = async (page: Page, id: string): Promise<Clip> => (await open(page)).clips[id];
/** How a clip lies: where its middle is, how large it is, and what is cut off on the left and at the top. */
const lies = async (page: Page, id: string) => {
  const { x, y, scaleX, cropL, cropT } = await clip(page, id);
  return [x, y, scaleX, cropL, cropT].map((v) => Number(v.toFixed(2)));
};
const scales = async (page: Page, id: string) =>
  ((await clip(page, id)).keyframes.scaleX ?? []).map(({ t, v }) => [t, Number(v.toFixed(2))]);

/** Two films one after the other with nothing selected, and a title over the first. */
async function start(page: Page): Promise<void> {
  await localProject(page);
  await importFixtures(page, ['testsrc.mp4', 'green.png']);
  await lay(page, [
    { id: 'one', type: 'video', track: 'v1', start: 0, duration: 120, file: 'testsrc.mp4' },
    { id: 'two', type: 'video', track: 'v1', start: 120, duration: 120, file: 'testsrc.mp4' },
    { id: 'title', type: 'text', track: 'v2', start: 0, duration: 60 },
  ]);
  await select(page, []);
  await seek(page, 30);
}

test('a picture moves slowly, and stands still again', async ({ page }) => {
  await start(page);
  await select(page, ['one']);
  // With one clip selected the section is there and folded.
  await expect(section(page, NAME).locator('.section__head')).toHaveAttribute('aria-expanded', 'false');
  await unfold(page, NAME);
  expect(await chosen(page, 'Slow move')).toEqual(['Still']);
  await expect(section(page, NAME).getByRole('switch', { name: 'In turns' })).toHaveCount(0);

  const before = await steps(page);
  await way(page, 'Slow move', 'Zoom in').click();
  expect(await scales(page, 'one')).toEqual([
    [0, 1],
    [119, 1.12],
  ]);
  expect(await chosen(page, 'Slow move')).toEqual(['Zoom in']);
  expect(await steps(page)).toBe(before + 1);

  // The notice plays it, from where it begins to where it ends.
  const told = toast(page, /^The picture moves slowly now\./);
  await told.getByRole('button', { name: 'Play' }).click();
  await expect
    .poll(() => inPage(page, (t) => [t.session.player.getState().playing, t.session.player.getFrame()]))
    .toEqual([false, 119]);

  await way(page, 'Slow move', 'Left').click();
  expect(await chosen(page, 'Slow move')).toEqual(['Left']);
  const { keyframes } = await clip(page, 'one');
  expect(keyframes.x[0].v).toBeGreaterThan(keyframes.x[1].v);
  // What is chosen already takes no step more.
  const now = await steps(page);
  await way(page, 'Slow move', 'Left').click();
  expect(await steps(page)).toBe(now);

  await way(page, 'Slow move', 'Still').click();
  expect((await clip(page, 'one')).keyframes).toEqual({});
  expect(await chosen(page, 'Slow move')).toEqual(['Still']);
  await expect(toast(page, 'The picture stands still again.')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+z');
  expect(await chosen(page, 'Slow move')).toEqual(['Left']);
});

test('several pictures move in turns, or all the same way', async ({ page }) => {
  await start(page);
  await select(page, ['one', 'two']);
  // They are selected to be put together: the section is open.
  await way(page, 'Slow move', 'Zoom in').click();
  const grows = async () =>
    Promise.all(
      ['one', 'two'].map(async (id) => {
        const [[, from], [, to]] = await scales(page, id);
        return to > from;
      }),
    );
  expect(await grows()).toEqual([true, false]);
  const turns = section(page, NAME).getByRole('switch', { name: 'In turns' });
  await expect(turns).toHaveAttribute('aria-checked', 'true');
  await turns.click();
  expect(await grows()).toEqual([true, true]);
  expect(await chosen(page, 'Slow move')).toEqual(['Zoom in']);
  // It is remembered for the next pictures.
  await way(page, 'Slow move', 'Still').click();
  await expect(turns).toHaveAttribute('aria-checked', 'false');
  await way(page, 'Slow move', 'Zoom out').click();
  expect(await grows()).toEqual([false, false]);
});

test('two pictures share the screen, change places, and are whole again', async ({ page }) => {
  await start(page);
  await select(page, ['one', 'two']);
  expect(await chosen(page, 'Arrange')).toEqual(['Whole']);
  await expect(section(page, NAME).getByRole('button', { name: 'Change places' })).toHaveCount(0);

  await way(page, 'Arrange', 'Side by side').click();
  await expect(toast(page, '2 pictures are side by side now. They begin together now.')).toBeVisible();
  expect(await chosen(page, 'Arrange')).toEqual(['Side by side']);
  expect(await lies(page, 'one')).toEqual([-0.25, 0, 1, 0.25, 0]);
  expect(await lies(page, 'two')).toEqual([0.25, 0, 1, 0.25, 0]);
  // The second one begins with the first now, on a track under the title.
  const order = async () => {
    const p = await open(page);
    return ['one', 'two', 'title'].map((id) => p.tracks[p.clips[id].trackId].order);
  };
  expect((await clip(page, 'two')).start).toBe(0);
  const [a, b, c] = await order();
  expect(a < b && b < c).toBe(true);

  await section(page, NAME).getByRole('button', { name: 'Change places' }).click();
  expect((await lies(page, 'one'))[0]).toBe(0.25);
  expect((await lies(page, 'two'))[0]).toBe(-0.25);

  await way(page, 'Arrange', 'Top to bottom').click();
  expect((await lies(page, 'one')).slice(0, 2)).toEqual([0, -0.25]);
  await way(page, 'Arrange', 'Four').click();
  expect((await lies(page, 'one')).slice(0, 3)).toEqual([-0.25, -0.25, 0.5]);
  await way(page, 'Arrange', 'Whole').click();
  expect(await lies(page, 'one')).toEqual([0, 0, 1, 0, 0]);
  expect(await lies(page, 'two')).toEqual([0, 0, 1, 0, 0]);
});

test('what was arranged is on the screen, and a slow move leaves it where it is', async ({ page }) => {
  await start(page);
  await select(page, ['one', 'two']);
  await seek(page, 200);
  // Both begin at 0 now and are over at 120. The playhead goes to them.
  await way(page, 'Arrange', 'Side by side').click();
  expect((await where(page)).frame).toBe(30);
  await seek(page, 90);
  await way(page, 'Arrange', 'Top to bottom').click();
  expect((await where(page)).frame).toBe(90);
  await way(page, 'Arrange', 'Side by side').click();

  /** The left and the right edge of what is seen of a clip at the playhead, as shares of the film. */
  const seen = (id: string) =>
    inPage(
      page,
      (t, id) => {
        const c = t.session.store.get().clips[id];
        const local = t.session.player.getFrame() - c.start;
        const at = (path: string): number => {
          const keys = c.keyframes[path];
          return keys ? keys[local < 60 ? 0 : 1].v : c[path];
        };
        const [x, size] = [at('x'), at('scaleX')];
        return [x + size * (at('cropL') - 0.5), x + size * (0.5 - at('cropR'))].map((v) => +v.toFixed(3));
      },
      id,
    );
  await way(page, 'Slow move', 'Zoom in').click();
  await expect(toast(page, /^2 pictures move slowly now\./)).toBeVisible();
  for (const frame of [0, 119]) {
    await seek(page, frame);
    expect(await seen('one')).toEqual([-0.5, 0]);
    expect(await seen('two')).toEqual([0, 0.5]);
  }
  expect(await chosen(page, 'Arrange')).toEqual(['Side by side']);
  const { cropL } = (await clip(page, 'one')).keyframes;
  expect(cropL).toHaveLength(2);
  await way(page, 'Slow move', 'Still').click();
  expect((await clip(page, 'one')).keyframes).toEqual({});
  expect(await lies(page, 'one')).toEqual([-0.25, 0, 1, 0.25, 0]);
});

test('a picture goes into the corner one chooses, and the next one too', async ({ page }) => {
  await start(page);
  await select(page, ['one', 'two']);
  await way(page, 'Arrange', 'In the corner').click();
  await expect(
    toast(page, 'The picture is in the corner now. Both begin at the same time now.'),
  ).toBeVisible();
  const [x, y, size] = await lies(page, 'two');
  expect(x > 0.2 && y > 0.2 && size < 0.5).toBe(true);
  expect(await lies(page, 'one')).toEqual([0, 0, 1, 0, 0]);

  const corner = section(page, NAME).getByRole('group', { name: 'Corner', exact: true });
  await expect(corner.getByRole('button', { name: 'Bottom right' })).toHaveAttribute('aria-pressed', 'true');
  await corner.getByRole('button', { name: 'Top left' }).click();
  await expect(corner.getByRole('button', { name: 'Top left' })).toHaveAttribute('aria-pressed', 'true');
  expect((await lies(page, 'two')).slice(0, 2)).toEqual([-x, -y]);

  // The small one is the large one then, and no track more is needed for it.
  const tracks = async () => Object.keys((await open(page)).tracks).length;
  const before = await tracks();
  await section(page, NAME).getByRole('button', { name: 'Change places' }).click();
  expect(await lies(page, 'two')).toEqual([0, 0, 1, 0, 0]);
  expect((await lies(page, 'one')).slice(0, 2)).toEqual([-x, -y]);
  expect(await tracks()).toBe(before);

  // By itself one picture has two ways, and it goes where the last one went.
  await way(page, 'Arrange', 'Whole').click();
  await select(page, ['two']);
  await expect(ways(page, 'Arrange').getByRole('button')).toHaveText(['In the corner', 'Whole']);
  await way(page, 'Arrange', 'In the corner').click();
  expect((await lies(page, 'two')).slice(0, 2)).toEqual([-x, -y]);
});

test('it is all done with the keyboard, from the palette and in the section', async ({ page }) => {
  await start(page);
  const run = async (words: string, title: string) => {
    await page.keyboard.press('ControlOrMeta+k');
    await page.keyboard.type(words);
    await expect(page.getByRole('option').first()).toContainText(title);
    await page.keyboard.press('Enter');
  };
  // Nothing is selected: it is about the film under the playhead.
  await run('slow zoom', 'Slow zoom into the selected pictures');
  expect(await scales(page, 'one')).toHaveLength(2);
  await run('split screen', 'Show the selected pictures side by side');
  await expect(toast(page, 'Select two pictures or more first.')).toBeVisible();

  await select(page, ['one', 'two']);
  await run('side by side', 'Show the selected pictures side by side');
  expect(await chosen(page, 'Arrange')).toEqual(['Side by side']);
  await run('swap', 'Let the arranged pictures change places');
  expect((await lies(page, 'one'))[0]).toBe(0.25);

  // The palette leads to the row as well, with the keyboard on the way that is chosen.
  await run('ken burns', 'Let the selected pictures move slowly');
  await expect(way(page, 'Slow move', 'Still')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(way(page, 'Slow move', 'Zoom in')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  expect(await chosen(page, 'Slow move')).toEqual(['Zoom out']);
  await expect(way(page, 'Slow move', 'Zoom out')).toBeFocused();
});

test('the menu of a clip arranges what is selected, and says why something is off', async ({ page }) => {
  await start(page);
  const menu = async (id: string) => {
    await page.locator(`[data-clip="${id}"]`).click({ button: 'right', position: { x: 40, y: 12 } });
    return submenu(page, 'Picture');
  };
  let of = await menu('one');
  await expect(of.getByRole('menuitem', { name: 'Side by side' })).toHaveCount(0);
  const whole = of.getByRole('menuitem', { name: 'Whole again' });
  await expect(whole).toHaveAttribute('aria-disabled', 'true');
  await expect(whole).toHaveAccessibleDescription('It fills the screen already.');
  await menuEntry(page, 'In the corner').click();
  expect((await lies(page, 'one'))[2]).toBeLessThan(0.5);

  await page.keyboard.press('ControlOrMeta+z');
  await select(page, ['one', 'two']);
  of = await menu('two');
  await menuEntry(page, 'Side by side').click();
  expect((await lies(page, 'one'))[0]).toBe(-0.25);

  await menu('one');
  await menuEntry(page, 'Slow move…').click();
  await expect(way(page, 'Slow move', 'Still')).toBeInViewport();
});

test('more than four pictures do not fit on one screen, and it is said', async ({ page }) => {
  await start(page);
  const p = await open(page);
  await commit(
    page,
    [3, 4, 5].map((n) => ({
      op: 'addClip' as const,
      clip: { ...p.clips.two, id: `c${n}`, start: n * 120, duration: 120 },
    })),
  );
  await select(page, ['one', 'two', 'c3', 'c4', 'c5']);
  const beside = way(page, 'Arrange', 'Side by side');
  await expect(beside).toHaveAttribute('aria-disabled', 'true');
  await beside.hover();
  await expect(page.getByRole('tooltip')).toHaveText('Choose up to 4 clips for one screen.');
  const before = await steps(page);
  await beside.click({ force: true });
  expect(await steps(page)).toBe(before);
  await expect(way(page, 'Arrange', 'In the corner')).not.toHaveAttribute('aria-disabled', 'true');
});

test('somebody else sees it, and who may only look reads it', async ({ page, browser }) => {
  await noReloads(page);
  await newProject(page);
  await importFixtures(page, ['testsrc.mp4']);
  await lay(page, [
    { id: 'one', type: 'video', track: 'v1', start: 0, duration: 120, file: 'testsrc.mp4' },
    { id: 'two', type: 'video', track: 'v2', start: 0, duration: 120, file: 'testsrc.mp4' },
  ]);
  const { page: seen, context, errors } = await another(page, browser, 'viewer');
  await select(seen, ['one', 'two']);
  await expect.poll(() => chosen(seen, 'Arrange')).toEqual(['Whole']);

  await select(page, ['one', 'two']);
  await way(page, 'Arrange', 'Side by side').click();
  await way(page, 'Slow move', 'Zoom in').click();
  await expect.poll(() => chosen(seen, 'Arrange')).toEqual(['Side by side']);
  await expect.poll(() => chosen(seen, 'Slow move')).toEqual(['Zoom in']);
  // Its buttons are out of reach there.
  await expect(section(seen, NAME).locator('.section__body')).toHaveAttribute('inert', '');
  expect(errors).toEqual([]);
  await context.close();
});
