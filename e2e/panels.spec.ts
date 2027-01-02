import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { countDrawings, drawings, drawingsAtRest } from './drawings';
import { clips, ffprobe, FIXTURES, hasFfprobe, importFixtures, newProject, markRange } from './helpers';

const SAMPLE = ['audio@0+360', 'text@18+90', 'video@0+120', 'video@120+120', 'video@240+120'];

/**
 * A project that lives in this browser only, holding the bundled sample edit: dusk, fractal and
 * aurora (four seconds each) on V1, a title on V2, music on A1 and the playhead on frame 45.
 */
async function sample(page: Page): Promise<void> {
  await newLocal(page);
  await page.evaluate(() => void (window as any).tandem.cmd.loadSample());
  await expect.poll(() => clips(page), { timeout: 60_000 }).toEqual(SAMPLE);
  await expect(page.locator('.clip')).toHaveCount(5);
}

async function newLocal(page: Page): Promise<void> {
  await page.route('**/api/health', (route) => route.abort());
  await newProject(page);
}

/** The earliest clip that shows the media file `name`, or is a `title`. */
const clip = (page: Page, name: string): Promise<any> =>
  page.evaluate(
    (name) =>
      (Object.values((window as any).tandem.session.store.get().clips) as any[])
        .sort((a, b) => a.start - b.start)
        .find((c) => (name === 'title' ? c.type === 'text' : c.name === name)),
    name,
  );

const select = (page: Page, ids: string[]): Promise<void> =>
  page.evaluate((ids) => (window as any).tandem.ui.getState().select(ids), ids);

const seek = async (page: Page, frame: number): Promise<void> => {
  await page.evaluate((f) => (window as any).tandem.cmd.seek(f), frame);
  // The inspector reads animated values a few times a second.
  await page.waitForTimeout(250);
};

const undoDepth = (page: Page): Promise<number> =>
  page.evaluate(() => (window as any).tandem.session.store.undoManager.undoStack.length);

const undo = (page: Page): Promise<void> => page.evaluate(() => (window as any).tandem.cmd.undo());

const set = (page: Page, patch: Record<string, unknown>): Promise<void> =>
  page.evaluate((patch) => (window as any).tandem.ui.getState().set(patch), patch);

/** `V1:name@start+duration` for every clip, sorted. */
const layout = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const p = (window as any).tandem.session.store.get();
    const track = (id: string) => `${p.tracks[id].kind === 'video' ? 'V' : 'A'}${p.tracks[id].order + 1}`;
    return (Object.values(p.clips) as any[])
      .map((c) => `${track(c.trackId)}:${c.name || c.type}@${c.start}+${c.duration}`)
      .sort();
  });

async function box(target: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  const b = await target.boundingBox();
  if (!b) throw new Error('not on screen');
  return b;
}

/** Type into a field of the inspector and confirm with Enter. */
async function enter(field: Locator, text: string): Promise<void> {
  await field.click();
  await field.press('Control+a');
  await field.pressSequentially(text);
  await field.press('Enter');
}

const inspector = (page: Page) => page.locator('[aria-label="Inspector"]');

/** The colour a design token stands for, as computed styles report it. */
const token = (page: Page, name: string): Promise<string> =>
  page.evaluate((name) => {
    const probe = document.body.appendChild(document.createElement('span'));
    probe.style.backgroundColor = `var(${name})`;
    const colour = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return colour;
  }, name);

const toast = (page: Page, text: string) => page.locator('.toast', { hasText: text }).first();

/**
 * Keys pressed on the focused control one straight after the other, as a held key repeats: each in
 * a turn of its own, with nothing but the page's own work between them. A run of presses is told
 * from the next by a rest of over half a second, and presses sent one by one to a busy page can
 * lie further apart than that.
 */
const burst = (page: Page, keys: string[]): Promise<void> =>
  page.evaluate(async (keys) => {
    for (const name of keys) {
      const shiftKey = name.startsWith('Shift+');
      const ctrlKey = name.startsWith('Control+');
      const key = name.slice(name.indexOf('+') + 1);
      document.activeElement!.dispatchEvent(
        new KeyboardEvent('keydown', { key, shiftKey, ctrlKey, bubbles: true, cancelable: true }),
      );
      await new Promise((turn) => setTimeout(turn));
    }
  }, keys);

// A file saved while the suite runs makes the dev server reload the page under the test; its
// socket is left unanswered so that cannot happen.
test.beforeEach(async ({ context }) => {
  await context.routeWebSocket(/\/\?token=/, () => {});
});

test.describe('inspector', () => {
  test('a speed gesture is one undo step, measured from where it began', async ({ page }) => {
    await sample(page);
    const dusk = await clip(page, 'dusk.mp4');
    const fractal = await clip(page, 'fractal.mp4');
    await select(page, [dusk.id]);
    await inspector(page).locator('.section__head', { hasText: 'Speed' }).click();
    const speed = inspector(page).locator('.section', { hasText: 'Presets' });
    const field = speed.getByRole('textbox', { name: 'Speed', exact: true });
    await speed.getByText('Length at this speed').scrollIntoViewIfNeeded();
    const depth = await undoDepth(page);

    // Scrub the number down to 70% and back in one drag. The next clip holds dusk at 120 frames
    // on the way down; back at 100% it has to be the clip it was.
    const b = await box(field);
    const y = b.y + b.height / 2;
    const scrub = async (meanwhile: (dx: number) => Promise<void> = async () => {}) => {
      await page.mouse.move(b.x + b.width / 2, y);
      await page.mouse.down();
      for (let dx = 3; dx <= 30; dx += 3) {
        await page.mouse.move(b.x + b.width / 2 - dx, y);
        await meanwhile(dx);
      }
      expect(await clip(page, 'dusk.mp4')).toMatchObject({ speed: 0.7, duration: 120 });
      for (let dx = 27; dx >= 0; dx -= 3) {
        await page.mouse.move(b.x + b.width / 2 - dx, y);
        await meanwhile(dx);
      }
      await page.mouse.up();
    };
    await scrub();
    expect(await clip(page, 'dusk.mp4')).toEqual(dusk);
    expect(await undoDepth(page)).toBe(depth + 1);
    await undo(page);

    // The same drag while somebody else is at work: between any two moves an edit of theirs
    // arrives, to the title and to the look of dusk itself. It stays one gesture.
    const title = await clip(page, 'title');
    await scrub((dx) =>
      page.evaluate(
        ([ids, opacity]) => {
          const { doc } = (window as any).tandem.session.store;
          doc.transact(() => {
            for (const id of ids) doc.getMap('clips').get(id).set('opacity', opacity);
          }, 'peer');
        },
        [[title.id, dusk.id], 0.5 + dx / 100] as const,
      ),
    );
    expect(await clip(page, 'title')).toEqual({ ...title, opacity: 0.5 });
    expect(await clip(page, 'dusk.mp4')).toEqual({ ...dusk, opacity: 0.5 });
    expect(await undoDepth(page)).toBe(depth + 1);
    await undo(page);
    expect(await clip(page, 'dusk.mp4')).toEqual({ ...dusk, opacity: 0.5 });

    // A double-click on the slider resets the speed: one step, and nothing lost on the way.
    await page.evaluate(() => (window as any).tandem.cmd.setSpeed(0.5));
    const slowed = await clip(page, 'dusk.mp4');
    expect(slowed).toMatchObject({ speed: 0.5, duration: 120 });
    const slider = await box(speed.locator('.slider').first());
    await page.mouse.dblclick(slider.x + slider.width * 0.9, slider.y + slider.height / 2);
    // Half speed showed 60 frames' worth of source; at full speed that is 60 frames.
    expect(await clip(page, 'dusk.mp4')).toMatchObject({ speed: 1, duration: 60 });
    expect(await undoDepth(page)).toBe(depth + 2);
    await undo(page);
    expect(await clip(page, 'dusk.mp4')).toEqual(slowed);
    await undo(page);

    // Reverse changes the direction of each clip and leaves its speed alone.
    await select(page, [fractal.id]);
    await page.evaluate(() => (window as any).tandem.cmd.setSpeed(2));
    await select(page, [dusk.id, fractal.id]);
    await page.getByRole('switch', { name: 'Reverse' }).click();
    expect(await clip(page, 'dusk.mp4')).toMatchObject({ speed: 1, duration: 120, reverse: true });
    expect(await clip(page, 'fractal.mp4')).toMatchObject({ speed: 2, duration: 60, reverse: true });
  });

  test('the keyframe diamond offers the interpolation, for every selected clip with a key there', async ({
    page,
  }) => {
    await sample(page);
    const dusk = await clip(page, 'dusk.mp4');
    const title = await clip(page, 'title');
    await select(page, [title.id, dusk.id]);
    const diamond = inspector(page).getByRole('button', { name: 'Toggle keyframe for Position X' });
    const x = inspector(page).getByLabel('Position X', { exact: true });
    await seek(page, 30);
    await diamond.click();
    await seek(page, 60);
    await enter(x, '400');
    const easings = async () =>
      Promise.all(
        ['title', 'dusk.mp4'].map(async (n) => (await clip(page, n)).keyframes.x.map((k: any) => k.e)),
      );
    expect(await easings()).toEqual([
      ['easeInOut', 'easeInOut'],
      ['easeInOut', 'easeInOut'],
    ]);

    // A quarter of the way from one key to the next an eased move lags behind a linear one.
    await seek(page, 37);
    expect(Number(await x.inputValue())).toBeLessThan(80);

    await seek(page, 30);
    const depth = await undoDepth(page);
    const checked = page.getByRole('menuitemradio', { checked: true });
    await diamond.click({ button: 'right' });
    await expect(page.getByRole('menu')).toContainText('From this keyframe to the next');
    await expect(checked).toHaveText('Ease in-out');
    await page.getByRole('menuitemradio', { name: 'Linear' }).click();
    expect(await easings()).toEqual([
      ['linear', 'easeInOut'],
      ['linear', 'easeInOut'],
    ]);
    expect(await undoDepth(page)).toBe(depth + 1);
    await seek(page, 37);
    expect(Number(await x.inputValue())).toBeCloseTo((400 * 7) / 30, 0);

    // The menu shows what is set now; Hold keeps the value until the next key.
    await seek(page, 30);
    await diamond.click({ button: 'right' });
    await expect(checked).toHaveText('Linear');
    await page.getByRole('menuitemradio', { name: 'Hold' }).click();
    await seek(page, 59);
    expect(Number(await x.inputValue())).toBe(0);

    // Away from a keyframe there is nothing to set, and clearing is still on offer.
    await diamond.click({ button: 'right' });
    await expect(page.getByRole('menu')).toContainText('No keyframe at the playhead');
    await expect(page.getByRole('menuitemradio', { name: 'Linear' })).toBeDisabled();
    await expect(page.getByRole('menuitem', { name: 'Clear all keyframes' })).toBeEnabled();
    await page.keyboard.press('Escape');

    await undo(page);
    await undo(page);
    expect(await easings()).toEqual([
      ['easeInOut', 'easeInOut'],
      ['easeInOut', 'easeInOut'],
    ]);
  });

  test('a clip is named, placed and given a length by typing', async ({ page }) => {
    await sample(page);
    const dusk = await clip(page, 'dusk.mp4');
    const fractal = await clip(page, 'fractal.mp4');
    const aurora = await clip(page, 'aurora.mp4');
    const start = inspector(page).getByLabel('Start', { exact: true });
    const duration = inspector(page).getByLabel('Duration', { exact: true });
    const depth = await undoDepth(page);

    await select(page, [dusk.id]);
    await expect(duration).toHaveValue('00:00:04:00');
    // Longer is not possible: fractal follows straight on. That is said, and nothing is overwritten.
    await enter(duration, '6:00');
    await expect(toast(page, 'Stopped at the end of the media or at the next clip.')).toBeVisible();
    expect(await layout(page)).toContain('V1:dusk.mp4@0+120');
    expect(await undoDepth(page)).toBe(depth);
    // Shorter leaves a gap, unless ripple mode closes it.
    await enter(duration, '2:00');
    expect(await layout(page)).toEqual(
      expect.arrayContaining(['V1:dusk.mp4@0+60', 'V1:fractal.mp4@120+120', 'V1:aurora.mp4@240+120']),
    );
    await undo(page);
    await set(page, { rippleMode: true });
    await enter(duration, '2:00');
    expect(await layout(page)).toEqual(
      expect.arrayContaining(['V1:dusk.mp4@0+60', 'V1:fractal.mp4@60+120', 'V1:aurora.mp4@180+120']),
    );
    await undo(page);
    await set(page, { rippleMode: false });

    // Start: a place that is taken moves the clip no further than its neighbour, a free one is taken.
    await select(page, [aurora.id]);
    await enter(start, '2:00');
    await expect(toast(page, 'Another clip is in the way')).toBeVisible();
    expect((await clip(page, 'aurora.mp4')).start).toBe(240);
    await enter(start, '+60');
    expect((await clip(page, 'aurora.mp4')).start).toBe(300);
    await expect(start).toHaveValue('00:00:10:00');
    await undo(page);

    // Several clips take one length in one step.
    await select(page, [dusk.id, fractal.id, aurora.id]);
    // They begin and end at different places. That is said as of every other value they do not share.
    await expect(duration).toHaveValue('00:00:04:00');
    await expect(start).toHaveValue('—');
    const end = inspector(page).locator('.row', { hasText: 'End' }).locator('.insp__read');
    await expect(end).toHaveText('—');
    await enter(duration, '3:00');
    expect(await layout(page)).toEqual(
      expect.arrayContaining(['V1:dusk.mp4@0+90', 'V1:fractal.mp4@120+90', 'V1:aurora.mp4@240+90']),
    );
    expect(await undoDepth(page)).toBe(depth + 1);
    await undo(page);

    // An entry is for the clip it was typed for, also when the click that ends it selects another.
    await select(page, [aurora.id]);
    for (const [field, text, result] of [
      [duration, '1:00', 'V1:aurora.mp4@240+30'],
      [start, '20:00', 'V1:aurora.mp4@600+120'],
    ] as const) {
      await field.click();
      await field.press('Control+a');
      await field.pressSequentially(text);
      await page.locator(`.clip[data-clip="${dusk.id}"]`).click();
      expect(await layout(page)).toEqual(expect.arrayContaining(['V1:dusk.mp4@0+120', result]));
      expect(await page.evaluate(() => (window as any).tandem.ui.getState().selection)).toEqual([dusk.id]);
      expect(await undoDepth(page)).toBe(depth + 1);
      await undo(page);
      await page.locator(`.clip[data-clip="${aurora.id}"]`).click();
    }

    // The name shows wherever the clip is named.
    await select(page, [dusk.id]);
    const name = inspector(page).getByLabel('Clip name');
    await name.fill('Opening shot');
    await expect(page.locator('.insp__title')).toHaveText('Opening shot');
    await expect(page.locator(`.clip[data-clip="${dusk.id}"]`)).toContainText('Opening shot');
    expect(await undoDepth(page)).toBe(depth + 1);
  });

  test('rows keep one label edge and one column of fields', async ({ page }) => {
    await sample(page);
    const dusk = await clip(page, 'dusk.mp4');
    const title = await clip(page, 'title');
    await select(page, [dusk.id]);
    const insp = inspector(page);
    const field = async (label: string) =>
      box(insp.getByRole('textbox', { name: label, exact: true }).locator('..'));
    // The linked Scale row has its link toggle in the label, so its field lines up with the rest.
    const scale = await field('Scale');
    const rotation = await field('Rotation');
    expect(scale.x).toBe(rotation.x);
    expect(scale.width).toBe(rotation.width);
    await expect(
      insp.locator('.row__label').getByRole('button', { name: 'Unlink scale axes' }),
    ).toBeVisible();

    // Labels of rows without a keyframe diamond start where the others do.
    const textLeft = (label: string) =>
      insp
        .locator('.row__label', { hasText: label })
        .first()
        .evaluate((el) => {
          const range = document.createRange();
          range.selectNodeContents(el.querySelector('span') ?? el);
          return Math.round(range.getBoundingClientRect().left);
        });
    const edge = await textLeft('Rotation');
    expect(await textLeft('Fit')).toBe(edge);
    expect(await textLeft('Flip')).toBe(edge);

    // A value that is only shown starts where the text inside the fields around it does.
    const typed = await insp
      .getByLabel('Start', { exact: true })
      .evaluate((el) =>
        Math.round(el.getBoundingClientRect().left + parseFloat(getComputedStyle(el).paddingLeft)),
      );
    const shown = await insp
      .locator('.row', { hasText: 'End' })
      .locator('.insp__read')
      .evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return Math.round(range.getBoundingClientRect().left);
      });
    expect(shown).toBe(typed);

    // A property that is animated gains its keyframe arrows without its number leaving the column.
    const still = { opacity: await field('Opacity'), y: await field('Position Y') };
    await page.evaluate((id) => {
      const key = (t: number, v: number) => ({ t, v, e: 'linear' });
      (window as any).tandem.session.store.commit([
        {
          op: 'updateClip',
          id,
          patch: {
            keyframes: {
              opacity: [key(0, 0.2), key(60, 1)],
              x: [key(0, -0.1), key(60, 0.1)],
              scaleX: [key(0, 1), key(60, 1.2)],
              scaleY: [key(0, 1), key(60, 1.2)],
            },
          },
        },
      ]);
    }, dusk.id);
    await expect(insp.getByRole('button', { name: 'Next keyframe' })).toHaveCount(3);
    const moving = {
      opacity: await field('Opacity'),
      x: await field('Position X'),
      scale: await field('Scale'),
    };
    expect([moving.opacity.x, moving.opacity.width]).toEqual([still.opacity.x, still.opacity.width]);
    expect([moving.scale.x, moving.scale.width]).toEqual([scale.x, scale.width]);
    expect(moving.x.x + moving.x.width).toBe(still.y.x + still.y.width);
    // The arrows step from key to key, on the linked scale as on any other row.
    await insp.locator('.row', { hasText: 'Scale' }).getByRole('button', { name: 'Next keyframe' }).click();
    expect(await page.evaluate(() => (window as any).tandem.session.player.getFrame())).toBe(60);
    await insp
      .locator('.row', { hasText: 'Opacity' })
      .getByRole('button', { name: 'Previous keyframe' })
      .click();
    expect(await page.evaluate(() => (window as any).tandem.session.player.getFrame())).toBe(0);

    // What a switch of the text style turns on is set off under it, in the same control column.
    await select(page, [title.id]);
    // And a number a switch turns on stands in the column of the numbers above it.
    const wrap = insp.locator('.row', { hasText: 'Wrap width' });
    if ((await wrap.getByRole('switch').getAttribute('aria-checked')) === 'false')
      await wrap.getByRole('switch').click();
    const wrapped = await box(wrap.locator('.num'));
    const tracking = await box(insp.locator('.row', { hasText: 'Tracking' }).locator('.num'));
    expect([wrapped.x, wrapped.width]).toEqual([tracking.x, tracking.width]);
    await insp.locator('.section__head', { hasText: 'Text style' }).click();
    await page.getByRole('switch', { name: 'Outline' }).click();
    const outline = insp.locator('.subrows').first();
    // Read out, each row carries the name of its group; on screen only its own words show.
    await expect(outline.locator('.row__label')).toHaveText(['Outline Colour', 'Outline Width']);
    await expect(outline.locator('.row__label .sr-only')).toHaveText(['Outline', 'Outline']);
    const inner = await box(outline.locator('.row__ctrl').first());
    const outer = await box(insp.locator('.row', { hasText: 'Outline' }).first().locator('.row__ctrl'));
    expect(inner.x).toBe(outer.x);

    // Width and height of the project share their row in two halves.
    await set(page, { selection: [] });
    const w = await box(insp.locator('.row', { hasText: 'Size' }).locator('.num').first());
    const h = await box(insp.locator('.row', { hasText: 'Size' }).locator('.num').last());
    const rate = await box(insp.locator('.row', { hasText: 'Frame rate' }).locator('.select'));
    expect(Math.abs(w.width - h.width)).toBeLessThanOrEqual(1);
    expect(Math.round(h.x + h.width)).toBe(Math.round(rate.x + rate.width));
  });

  test('controls take their names from the rows they stand in', async ({ page }) => {
    await sample(page);
    const dusk = await clip(page, 'dusk.mp4');
    const title = await clip(page, 'title');
    const insp = inspector(page);
    const one = (role: 'button' | 'textbox' | 'slider' | 'group' | 'switch', name: string) =>
      expect(page.getByRole(role, { name, exact: true })).toHaveCount(1);

    await select(page, [dusk.id]);
    await one('button', 'Blend mode Normal');
    await one('slider', 'Scale');
    await one('textbox', 'Scale');
    // A slider says its value the way the field beside it shows it.
    await insp.locator('.section__head', { hasText: 'Speed' }).click();
    await expect(insp.getByRole('slider', { name: 'Speed', exact: true })).toHaveAttribute(
      'aria-valuetext',
      '100 percent',
    );

    // A title has a colour of its own, and one for each part of its style that is switched on.
    await select(page, [title.id]);
    await one('group', 'Align');
    await insp.locator('.section__head', { hasText: 'Text style' }).click();
    for (const name of ['Outline', 'Shadow']) {
      const part = page.getByRole('switch', { name, exact: true });
      if ((await part.getAttribute('aria-checked')) === 'false') await part.click();
    }
    await one('textbox', 'Colour hex');
    await one('textbox', 'Outline Colour hex');
    await one('textbox', 'Shadow Colour hex');
    await one('slider', 'Shadow Opacity');

    await set(page, { selection: [] });
    await one('textbox', 'Size W');
    await one('textbox', 'Size H');

    await set(page, { workspace: 'color', selection: [dusk.id] });
    for (const name of ['Temp', 'Lift master', 'Lift colour balance']) await one('slider', name);

    await set(page, { workspace: 'audio' });
    for (const name of ['Pan, A1', 'Volume, A1']) await one('slider', name);
    await one('textbox', 'Volume, A1');
    await expect(page.getByRole('slider', { name: 'Pan, A1' })).toHaveAttribute('aria-valuetext', 'Centre');
    // The strip's buttons show a letter and say what they do, and to which track.
    for (const [name, shown, state] of [
      ['Mute, A1', 'M', 'aria-pressed'],
      ['Solo, A1', 'S', 'aria-pressed'],
      ['EQ, compressor and ducking, A1', 'FX', 'aria-expanded'],
    ]) {
      // In the timeline the track has two of them again, in its head.
      const button = page.locator('.mixer').getByRole('button', { name, exact: true });
      await expect(button).toHaveCount(1);
      await expect(button).toHaveText(shown);
      await expect(button).toHaveAttribute(state, 'false');
    }
    const fx = page.getByRole('button', { name: 'EQ, compressor and ducking, A1' });
    // It is lit while something behind it is at work, and says what, for who does not see that.
    await expect(fx).toHaveAttribute('aria-description', 'All off');
    await page.evaluate(() => {
      const { store } = (window as any).tandem.session;
      const track = (Object.values(store.get().tracks) as any[]).find((t) => t.kind === 'audio');
      const patch = {
        compressor: {
          enabled: true,
          threshold: -20,
          ratio: 3,
          attack: 0.01,
          release: 0.2,
          knee: 6,
          makeup: 0,
        },
      };
      store.commit([{ op: 'updateTrack', id: track.id, patch }]);
    });
    await expect(fx).toHaveAttribute('aria-description', 'On: compressor');
    await fx.click();
    for (const name of ['EQ high', 'Compressor threshold', 'Compressor make-up gain'])
      await one('slider', name);

    await set(page, { workspace: 'edit', dialog: 'export' });
    await expect(page.locator('.exp .spinner')).toHaveCount(0);
    await one('button', 'Codec H.264 (AVC)');
    await one('group', 'Quality');
    // The other group of choices stands under the row label 'Export', which says too little by itself.
    await one('group', 'Export range');
    await expect(page.getByRole('option', { name: /· project$/ })).toHaveCount(0);
    await page.locator('.exp .row', { hasText: 'Resolution' }).locator('.select').click();
    await expect(page.getByRole('option', { name: '1920×1080 · project' })).toHaveCount(1);
  });

  test('the speed controls ripple with ripple editing, and offer room without it', async ({ page }) => {
    await sample(page);
    const dusk = await clip(page, 'dusk.mp4');
    await select(page, [dusk.id]);
    await inspector(page).locator('.section__head', { hasText: 'Speed' }).click();
    const speed = inspector(page).locator('.section', { hasText: 'Presets' });
    const field = speed.getByRole('textbox', { name: 'Speed', exact: true });
    const places = async () => (await layout(page)).filter((c) => c.startsWith('V1:'));
    const before = await places();
    expect(before).toEqual(['V1:aurora.mp4@240+120', 'V1:dusk.mp4@0+120', 'V1:fractal.mp4@120+120']);
    const depth = await undoDepth(page);

    // Without ripple editing the next clip holds dusk at its length: the panel says so, as the
    // presets do, and offers to make the room.
    await enter(field, '50');
    expect(await clip(page, 'dusk.mp4')).toMatchObject({ speed: 0.5, duration: 120 });
    const offer = toast(page, 'The next clip is in the way');
    await expect(offer).toBeVisible();
    await offer.getByRole('button', { name: 'Make room' }).click();
    expect(await places()).toEqual(['V1:aurora.mp4@360+120', 'V1:dusk.mp4@0+240', 'V1:fractal.mp4@240+120']);
    await undo(page);
    await undo(page);
    expect(await places()).toEqual(before);
    expect(await undoDepth(page)).toBe(depth);

    // With it, what follows moves with the end of the clip, from the field and from the slider.
    await set(page, { rippleMode: true });
    await enter(field, '50');
    expect(await places()).toEqual(['V1:aurora.mp4@360+120', 'V1:dusk.mp4@0+240', 'V1:fractal.mp4@240+120']);
    expect(await undoDepth(page)).toBe(depth + 1);
    const slider = speed.getByRole('slider', { name: 'Speed', exact: true });
    await slider.focus();
    await page.keyboard.press('Delete');
    expect(await clip(page, 'dusk.mp4')).toMatchObject({ speed: 1, duration: 120 });
    expect(await places()).toEqual(before);
    await page.waitForTimeout(900);
    await expect(toast(page, 'The next clip is in the way')).toHaveCount(0);

    // Where what follows cannot move, the clip stops at the next one as it does without ripple
    // editing, and the panel says why: once, when the gesture has ended. Here the next clip has
    // its sound on a locked track, and the two would be parted.
    await page.evaluate(() => {
      const { session, cmd } = (window as any).tandem;
      cmd.addTrack('audio');
      const p = session.store.get();
      const all = Object.values(p.clips) as any[];
      const a2 = (Object.values(p.tracks) as any[]).find((t) => t.kind === 'audio' && t.order === 1);
      const music = all.find((c) => c.type === 'audio');
      const fractal = all.find((c) => c.name === 'fractal.mp4');
      const sound = { ...music, id: 'sound', trackId: a2.id, start: 120, duration: 120, linkId: 'pair' };
      session.store.commit([
        { op: 'addClip', clip: sound },
        { op: 'updateClip', id: fractal.id, patch: { linkId: 'pair' } },
        { op: 'updateTrack', id: a2.id, patch: { locked: true } },
      ]);
    });
    const refusal = page.locator('.toast', { hasText: 'Unlock A2 to ripple' });
    const track = await box(speed.locator('.slider').first());
    const y = track.y + track.height / 2;
    // 100% lies three sevenths along the slider, which runs from an eighth of the speed to 16 times.
    await page.mouse.move(track.x + (track.width * 3) / 7, y);
    await page.mouse.down();
    for (let step = 1; step <= 8; step++) {
      await page.mouse.move(track.x + track.width * (3 / 7 - step * 0.02), y);
      await expect(refusal).toHaveCount(0);
    }
    await page.mouse.up();
    await expect(refusal).toHaveCount(1);
    await expect(refusal).toHaveText('Unlock A2 to ripple: a linked clip on it has to move too.');
    const slowed = await clip(page, 'dusk.mp4');
    expect(slowed.speed).toBeLessThan(0.6);
    expect(slowed.duration).toBe(120);
    expect(await places()).toEqual(before);
    // The same gesture, now that the track can follow, says nothing.
    await undo(page);
    await expect(refusal).toHaveCount(0, { timeout: 10_000 });
    await page.evaluate(() => {
      const { session } = (window as any).tandem;
      const a2 = (Object.values(session.store.get().tracks) as any[]).find(
        (t) => t.kind === 'audio' && t.order === 1,
      );
      session.store.commit([{ op: 'updateTrack', id: a2.id, patch: { locked: false } }]);
    });
    await enter(field, '50');
    expect(await places()).toEqual(['V1:aurora.mp4@360+120', 'V1:dusk.mp4@0+240', 'V1:fractal.mp4@240+120']);
    await page.waitForTimeout(900);
    await expect(refusal).toHaveCount(0);
  });

  test('an effect added by hand is brought into view, and removing one keeps the keyboard in the list', async ({
    page,
  }) => {
    await sample(page);
    const dusk = await clip(page, 'dusk.mp4');
    await select(page, [dusk.id]);
    const insp = inspector(page);
    const body = insp.locator('.panel__body');
    const effects = insp.locator('.section', { has: page.locator('.section__head', { hasText: 'Effects' }) });
    await expect(effects.locator('.fxitem')).toHaveCount(dusk.effects.length);
    expect(await body.evaluate((el) => el.scrollTop)).toBe(0);
    await expect(effects.locator('.fxitem').last()).not.toBeInViewport();

    // From the library: the section is the last of the panel, and the new effect is shown.
    await page.getByRole('tab', { name: 'Effects' }).click();
    await page.getByLabel('Search effects').fill('invert');
    await page.locator('.fx', { hasText: 'Invert' }).click();
    const added = effects.locator('.fxitem', { hasText: 'Invert' });
    await expect(added).toBeInViewport({ ratio: 1 });

    // An effect that arrives from someone else leaves the panel where the person has it.
    await body.evaluate((el) => (el.scrollTop = 0));
    await page.evaluate((id) => {
      const { store } = (window as any).tandem.session;
      const effects = store.get().clips[id].effects;
      store.commit([
        {
          op: 'updateClip',
          id,
          patch: { effects: [...effects, { id: 'theirs', type: 'sepia', enabled: true, params: {} }] },
        },
      ]);
    }, dusk.id);
    await expect(effects.locator('.fxitem')).toHaveCount(dusk.effects.length + 2);
    expect(await body.evaluate((el) => el.scrollTop)).toBe(0);

    // A folded section is opened for the effect it is given.
    const head = effects.locator('.section__head');
    await head.click();
    await expect(head).toHaveAttribute('aria-expanded', 'false');
    await page.getByLabel('Search effects').fill('vignette');
    await page.locator('.fx', { hasText: 'Vignette' }).first().click();
    await expect(head).toHaveAttribute('aria-expanded', 'true');
    await expect(effects.locator('.fxitem', { hasText: 'Vignette' }).last()).toBeInViewport({ ratio: 1 });

    // Remove them one by one from the keyboard: the focus moves to the next, then to where
    // effects come from.
    const count = await effects.locator('.fxitem').count();
    const remove = effects.getByRole('button', { name: /^Remove / });
    await remove.first().focus();
    for (let left = count; left > 1; left--) {
      await page.keyboard.press('Enter');
      await expect(effects.locator('.fxitem')).toHaveCount(left - 1);
      await expect(remove.first()).toBeFocused();
    }
    await page.keyboard.press('Enter');
    await expect(effects.locator('.fxitem')).toHaveCount(0);
    await expect(effects.getByRole('button', { name: 'Browse effects', exact: true })).toBeFocused();
    expect((await clip(page, 'dusk.mp4')).effects).toEqual([]);
  });

  test('a typed timecode goes to the clip as it is when applied, and goes with a clip that leaves', async ({
    page,
  }) => {
    await sample(page);
    const aurora = await clip(page, 'aurora.mp4');
    const fractal = await clip(page, 'fractal.mp4');
    await select(page, [aurora.id]);
    const start = inspector(page).getByLabel('Start', { exact: true });

    // Twelve frames on, typed while someone else moves the clip: twelve on from where it is now.
    await start.click();
    await start.pressSequentially('+12');
    await page.evaluate((id) => {
      const { doc } = (window as any).tandem.session.store;
      doc.transact(() => doc.getMap('clips').get(id).set('start', 400), 'peer');
    }, aurora.id);
    await start.press('Enter');
    expect((await clip(page, 'aurora.mp4')).start).toBe(412);

    // An entry whose clip leaves the panel by other means than a press is not applied to anything.
    await start.click();
    await start.pressSequentially('100');
    await select(page, [fractal.id]);
    await expect(start).toHaveValue('00:00:04:00');
    expect((await clip(page, 'aurora.mp4')).start).toBe(412);
    expect((await clip(page, 'fractal.mp4')).start).toBe(120);

    // A press on another clip ends the entry first: it goes to the clip it was typed for.
    await select(page, [aurora.id]);
    await start.click();
    await start.pressSequentially('+5');
    await page.locator(`[data-clip="${fractal.id}"]`).click();
    expect((await clip(page, 'aurora.mp4')).start).toBe(417);
    expect((await clip(page, 'fractal.mp4')).start).toBe(120);
  });

  test('a number typed and not applied stays with the clip it was typed for', async ({ page }) => {
    await sample(page);
    const dusk = await clip(page, 'dusk.mp4');
    const fractal = await clip(page, 'fractal.mp4');
    const title = inspector(page).locator('.insp__title');
    const opacity = inspector(page).getByRole('textbox', { name: 'Opacity', exact: true });
    const opacities = async () => [
      (await clip(page, 'dusk.mp4')).opacity,
      (await clip(page, 'fractal.mp4')).opacity,
    ];
    const depth = await undoDepth(page);

    // The panel comes to show the next clip without a press of the pointer, here by the command
    // that Ctrl+Down runs (pressed in the field itself, the key is the field's). What was typed
    // for the first clip goes to neither: the field is the next clip's, and nobody is typing in it.
    await select(page, [dusk.id]);
    await opacity.click();
    await opacity.pressSequentially('37');
    await page.evaluate(() => (window as any).tandem.cmd.selectClip(1));
    await expect(title).toHaveText('fractal.mp4');
    await expect(opacity).toHaveValue('100');
    await expect(opacity).not.toBeFocused();
    await page.keyboard.press('Tab');
    expect(await opacities()).toEqual([1, 1]);
    expect(await undoDepth(page)).toBe(depth);

    // Only the fields are new with the selection. A slider that has the keyboard keeps it, and
    // goes on to work on the clip the key selected.
    await select(page, [dusk.id]);
    const slider = inspector(page).getByRole('slider', { name: 'Opacity', exact: true });
    await slider.focus();
    await page.keyboard.press('Control+ArrowDown');
    await expect(title).toHaveText('fractal.mp4');
    await expect(slider).toBeFocused();
    await page.keyboard.press('Home');
    await expect.poll(opacities).toEqual([1, 0]);
    await undo(page);

    // A press that selects another clip ends the entry first, for the clip it was typed for.
    await select(page, [dusk.id]);
    await opacity.click();
    await opacity.pressSequentially('50');
    await page.locator(`[data-clip="${fractal.id}"]`).click();
    expect(await opacities()).toEqual([0.5, 1]);
    await undo(page);

    // With nothing selected the Colour panel is on the clip under the playhead, and moves on to
    // the next shot as the playhead does. A number typed for the first shot is not the second's.
    const temperatures = async () =>
      [await clip(page, 'dusk.mp4'), await clip(page, 'fractal.mp4')].map((c) => c.grade?.temperature ?? 0);
    await set(page, { selection: [], workspace: 'color' });
    await seek(page, 110);
    const shown = page.locator('.color__clip');
    await expect(shown).toContainText('dusk.mp4');
    const temp = page.getByRole('textbox', { name: 'Temp', exact: true });
    await temp.click();
    await temp.pressSequentially('0.5');
    await seek(page, 150);
    await expect(shown).toContainText('fractal.mp4');
    await expect(temp).toHaveValue('0.00');
    await expect(temp).not.toBeFocused();
    await page.keyboard.press('Tab');
    expect(await temperatures()).toEqual([0, 0]);
    // Typed and applied while the panel stays on its clip, it is that clip's.
    await enter(temp, '0.5');
    expect(await temperatures()).toEqual([0, 0.5]);
  });

  test('the panel says when the file of what is selected is offline or cannot be decoded', async ({
    page,
  }) => {
    await sample(page);
    await importFixtures(page, ['testsrc.webm']);
    const card = page.locator('.asset', { hasText: 'testsrc.webm' });
    await expect(card).toBeVisible();
    const dusk = await clip(page, 'dusk.mp4');
    const trouble = inspector(page).locator('.insp__trouble');
    // A clip of a file the project lists but that is on neither this device nor a server, and one
    // of a file the project no longer has.
    await page.evaluate(() => {
      const { session } = (window as any).tandem;
      const p = session.store.get();
      const dusk = (Object.values(p.clips) as any[]).find((c) => c.name === 'dusk.mp4');
      const spare = { ...dusk, transIn: null, transOut: null, effects: [] };
      session.store.commit([
        {
          op: 'addAsset',
          asset: { ...p.assets[dusk.assetId], id: 'away', name: 'away.mp4', uploaded: false },
        },
        { op: 'addClip', clip: { ...spare, id: 'away', assetId: 'away', name: 'away.mp4', start: 400 } },
        { op: 'addClip', clip: { ...spare, id: 'gone', assetId: 'gone', name: 'gone.mp4', start: 540 } },
      ]);
    });

    await select(page, [dusk.id]);
    await expect(inspector(page).locator('.insp__title')).toHaveText('dusk.mp4');
    await expect(trouble).toHaveCount(0);
    // The line stands under the clip's name, and says what the pool says of the same file.
    await select(page, ['away']);
    await expect(trouble).toHaveText('Media offline: not on this device or the server');
    const name = await box(inspector(page).getByRole('textbox', { name: 'Clip name' }));
    const start = await box(inspector(page).getByLabel('Start', { exact: true }));
    const line = await box(trouble);
    expect(line.y).toBeGreaterThanOrEqual(name.y + name.height);
    expect(line.y + line.height).toBeLessThanOrEqual(start.y);
    await expect(page.locator('.asset[aria-label="away.mp4"]')).toHaveAttribute('data-offline', 'true');
    await select(page, ['gone']);
    await expect(trouble).toHaveText('Media offline: its file is no longer in the project');
    // Clips of different files have no one file to speak of.
    await select(page, ['away', dusk.id]);
    await expect(inspector(page).locator('.insp__title')).toHaveText('2 clips');
    await expect(trouble).toHaveCount(0);

    // From here on this browser decodes no picture. A shot selected with its linked sound is
    // told about the picture; the sound by itself has nothing the matter with it.
    await page.evaluate(() => {
      VideoDecoder.isConfigSupported = async (config) => ({ supported: false, config });
    });
    await seek(page, 700);
    await card.locator('.asset__add').click();
    await expect(inspector(page).locator('.insp__title')).toHaveText('2 clips');
    await expect(page.locator('.clip__chip', { hasText: 'Unsupported' })).toBeVisible();
    await expect(trouble).toHaveText(/^This browser cannot decode the picture of this file \(vp0?9/);
    const sound = await page.evaluate(
      () =>
        (Object.values((window as any).tandem.session.store.get().clips) as any[]).find(
          (c) => c.type === 'audio' && c.name === 'testsrc.webm',
        ).id,
    );
    await select(page, [sound]);
    await expect(inspector(page).locator('.insp__title')).toHaveText('testsrc.webm');
    await expect(trouble).toHaveCount(0);
  });

  test('headings and labels are spelt the way the rest of the interface is', async ({ page }) => {
    await sample(page);
    const fractal = await clip(page, 'fractal.mp4');
    await set(page, { selection: [], selectedTransition: { clipId: fractal.id, side: 'in' } });
    await inspector(page).locator('.row', { hasText: 'Type' }).locator('.select').click();
    await expect(page.locator('.popover .menu-label')).toHaveText(['Dissolve', 'Wipe', 'Motion', 'Stylise']);
    await page.keyboard.press('Escape');

    const music = await clip(page, 'pulse.ogg');
    await select(page, [music.id]);
    await expect(inspector(page).getByRole('button', { name: 'Normalise loudness' })).toHaveText(
      'Normalise…',
    );
    await set(page, { dialog: 'palette' });
    await page.keyboard.type('normali');
    await expect(page.getByRole('option', { name: /Normalise loudness to −14 LUFS/ })).toBeVisible();
    await expect(page.getByText('Normalize')).toHaveCount(0);
  });

  test('the ring of a button in a row’s label is not cut off, and a long label ends in an ellipsis', async ({
    page,
  }) => {
    await sample(page);
    const dusk = await clip(page, 'dusk.mp4');
    await select(page, [dusk.id]);
    const diamond = inspector(page).getByRole('button', { name: 'Toggle keyframe for Position X' });
    // The ring is drawn four pixels out from the button: nothing between it and the panel clips.
    const clipped = await diamond.evaluate((el) => {
      const own = el.getBoundingClientRect();
      const body = el.closest('.panel__body')!;
      for (let up = el.parentElement!; up !== body; up = up.parentElement!) {
        if (getComputedStyle(up).overflow === 'visible') continue;
        const r = up.getBoundingClientRect();
        if (own.left - 4 < r.left || own.top - 4 < r.top || own.bottom + 4 > r.bottom) return up.className;
      }
      return null;
    });
    expect(clipped).toBeNull();
    const words = inspector(page).locator('.row__label > span').first();
    await expect(words).toHaveCSS('text-overflow', 'ellipsis');
    await expect(words).toHaveCSS('overflow', 'hidden');
  });

  test('a new frame rate takes comments, the marked range and the playhead with it', async ({ page }) => {
    await sample(page);
    await page.evaluate(() => {
      const { session, cmd } = (window as any).tandem;
      for (const frame of [7, 90, 301])
        session.review.add({
          frame,
          text: 'note',
          authorId: 'me',
          authorName: 'Me',
          authorColor: '#ff0000',
          x: null,
          y: null,
        });
      session.player.setRange({ in: 60, out: 300 });
      cmd.seek(331);
    });
    const state = () =>
      page.evaluate(() => {
        const { session } = (window as any).tandem;
        const s = session.store.get().settings;
        return {
          fps: s.fpsNum / s.fpsDen,
          comments: session.review.get().map((c: any) => c.frame),
          range: session.player.getState().range,
          frame: session.player.getFrame(),
        };
      });
    const at30 = { fps: 30, comments: [7, 90, 301], range: { in: 60, out: 300 }, frame: 331 };
    const at24 = { fps: 24, comments: [6, 72, 241], range: { in: 48, out: 240 }, frame: 265 };
    expect(await state()).toEqual(at30);

    await inspector(page).locator('.row', { hasText: 'Frame rate' }).locator('.select').click();
    await page.getByRole('option', { name: '24 fps', exact: true }).click();
    expect(await state()).toEqual(at24);
    // Undo and redo carry them along, back to the very frames they came from: 6 × 1.25 would
    // round to 8, the comment was on 7.
    await undo(page);
    expect(await state()).toEqual(at30);
    await page.evaluate(() => (window as any).tandem.cmd.redo());
    expect(await state()).toEqual(at24);
    // So does choosing the old rate again by hand.
    await inspector(page).locator('.row', { hasText: 'Frame rate' }).locator('.select').click();
    await page.getByRole('option', { name: '30 fps', exact: true }).click();
    expect(await state()).toEqual(at30);
  });

  test('the panel is about nothing that has been taken back, until it comes again', async ({ page }) => {
    await sample(page);
    const heading = page.locator('.insp__title');
    const nothing = async (): Promise<void> => {
      await expect(heading).toHaveText('Project');
      await expect(page.locator('.insp__project')).toContainText('Select a clip to see its properties.');
      // Nor is anything offered that would be done to it.
      await expect(page.getByRole('button', { name: 'Delete', exact: true })).toBeDisabled();
      await expect(page.getByRole('button', { name: 'Ripple delete' })).toBeDisabled();
    };
    const there = async (title: string): Promise<void> => {
      await expect(heading).toHaveText(title);
      await expect(page.getByRole('button', { name: 'Delete', exact: true })).toBeEnabled();
    };
    const redo = () => page.evaluate(() => (window as any).tandem.cmd.redo());
    // A transition, where there is none before it.
    await page.evaluate(
      (id) => {
        const { cmd, ui } = (window as any).tandem;
        cmd.removeTransition(id, 'out');
        cmd.applyTransition('crossDissolve', id, 'out');
        ui.getState().set({ selection: [], selectedTransition: { clipId: id, side: 'out' } });
      },
      (await clip(page, 'aurora.mp4')).id,
    );
    await there('Transition');
    await undo(page);
    await nothing();
    await redo();
    await there('Transition');

    // A crossfade between two sounds.
    await set(page, { selectedTransition: null });
    await page.evaluate(() => {
      const { session, ui, cmd } = (window as any).tandem;
      const sound = (Object.values(session.store.get().clips) as any[]).find((c) => c.type === 'audio');
      cmd.seek(sound.start + 180);
      ui.getState().select([sound.id]);
      cmd.split();
      const [, second] = (Object.values(session.store.get().clips) as any[])
        .filter((c) => c.type === 'audio')
        .sort((a, b) => a.start - b.start);
      ui.getState().select([second.id]);
      cmd.addCrossfade();
    });
    await there('Crossfade');
    await undo(page);
    await expect(heading).not.toHaveText('Crossfade');
    await redo();
    await there('Crossfade');

    // A clip.
    await page.evaluate(() => (window as any).tandem.cmd.addTitle());
    await there('Title');
    await page.keyboard.press('Escape');
    await undo(page);
    await nothing();
    await redo();
    await there('Title');
  });

  test('the panel follows the selection without moving, also under a drag in the timeline', async ({
    page,
  }) => {
    await sample(page);
    await set(page, { selection: [] });
    await page.evaluate(() => {
      const started: string[] = ((window as any).started = []);
      const note = (e: AnimationEvent): void => {
        if ((e.target as Element).closest('[aria-label="Inspector"]')) started.push(e.animationName);
      };
      document.addEventListener('animationstart', note, true);
    });
    /** The animations that began inside the panel since this was last asked. */
    const started = (): Promise<string[]> => page.evaluate(() => (window as any).started.splice(0));
    const selected = (): Promise<number> =>
      page.evaluate(() => (window as any).tandem.ui.getState().selection.length);
    const sections = inspector(page).locator('.section');
    const dusk = await clip(page, 'dusk.mp4');
    const onDusk = await box(page.locator(`[data-clip="${dusk.id}"]`));
    const middle = [onDusk.x + onDusk.width / 2, onDusk.y + onDusk.height / 2] as const;
    const free = await box(page.locator('.lane').last());

    // A marquee selects and lets go again while it is dragged: the panel shows the clips, then
    // the project, with the pointer down throughout.
    await page.mouse.move(free.x + 40, free.y + free.height / 2);
    await page.mouse.down();
    await page.mouse.move(...middle, { steps: 6 });
    await expect.poll(selected).toBeGreaterThan(0);
    await expect(sections.first()).toBeVisible();
    await page.mouse.move(free.x + 50, free.y + free.height / 2, { steps: 6 });
    await expect.poll(selected).toBe(0);
    await expect(sections).toHaveCount(0);
    await page.mouse.up();
    // The press that picks up a clip selects it: its sections and its effect are there at once.
    await page.mouse.move(...middle);
    await page.mouse.down();
    await expect(inspector(page).locator('.fxitem')).toHaveCount(dusk.effects.length);
    await page.waitForTimeout(200);
    await page.mouse.up();
    expect(dusk.effects.length).toBeGreaterThan(0);
    expect(await started()).toEqual([]);

    // What a person opens or adds in the panel does move: a section under its head, a new effect
    // into the list. And the panel itself fades in when the workspace brings it back.
    const transform = inspector(page).locator('.section__head', { hasText: 'Transform' });
    await transform.click();
    await expect(transform).toHaveAttribute('aria-expanded', 'false');
    await transform.click();
    await expect.poll(started).toEqual(['section-open']);
    await page.evaluate(() => (window as any).tandem.cmd.applyEffect('invert'));
    await expect.poll(started).toEqual(['slide-up']);
    await set(page, { workspace: 'color' });
    await set(page, { workspace: 'edit' });
    await expect(inspector(page).locator('.panel__body')).toHaveCSS('animation-name', 'fade-in');
  });
});

test.describe('colour', () => {
  test('grades are copied from and pasted onto the clip the panel shows', async ({ page }) => {
    await sample(page);
    await set(page, { workspace: 'color', selection: [] });
    await seek(page, 150);
    await expect(page.locator('.color__clip')).toContainText('fractal.mp4');
    const paste = page.getByRole('button', { name: 'Paste grade' });
    await expect(paste).toBeDisabled();
    await enter(page.locator('.gslider', { hasText: 'Temp' }).getByRole('textbox'), '0.4');
    await page.getByRole('button', { name: 'Copy grade' }).click();
    await expect(toast(page, 'Attributes copied')).toBeVisible();
    await expect(paste).toBeEnabled();

    await seek(page, 300);
    await expect(page.locator('.color__clip')).toContainText('aurora.mp4');
    await paste.click();
    expect((await clip(page, 'aurora.mp4')).grade.temperature).toBe(0.4);

    // With several selected it goes onto all of them, and the button says so. Onto a single selected
    // clip it is the plain paste.
    const dusk0 = await clip(page, 'dusk.mp4');
    const next = await clip(page, 'fractal.mp4');
    await set(page, { selection: [next.id] });
    await page.getByRole('button', { name: 'Reset grade' }).click();
    expect((await clip(page, 'fractal.mp4')).grade).toBeNull();
    await select(page, [dusk0.id]);
    await expect(page.locator('.color__clip')).toContainText('dusk.mp4');
    await expect(paste).toHaveCount(1);
    await select(page, [dusk0.id, next.id]);
    const pasteAll = page.getByRole('button', { name: 'Paste grade onto the selected clips' });
    await pasteAll.click();
    await expect(toast(page, 'pasted onto 2 clips')).toBeVisible();
    expect((await clip(page, 'dusk.mp4')).grade.temperature).toBe(0.4);
    expect((await clip(page, 'fractal.mp4')).grade.temperature).toBe(0.4);
    // What was copied from a sound clip holds no look: there is nothing to paste as a grade.
    const music = await clip(page, 'pulse.ogg');
    await page.evaluate((id) => (window as any).tandem.cmd.copyAttributes(id), music.id);
    await expect(pasteAll).toBeDisabled();
    await page.evaluate((id) => (window as any).tandem.cmd.copyAttributes(id), dusk0.id);
    await expect(pasteAll).toBeEnabled();
    await set(page, { selection: [] });
    await seek(page, 300);
    await expect(page.locator('.color__clip')).toContainText('aurora.mp4');

    // A lock covers the clip under the playhead too, and the panel says why nothing moves.
    await page.evaluate(() => {
      const { session } = (window as any).tandem;
      const p = session.store.get();
      const v1 = (Object.values(p.clips) as any[]).find((c) => c.type === 'video').trackId;
      session.store.commit([{ op: 'updateTrack', id: v1, patch: { locked: true } }]);
    });
    await expect(page.locator('.color__locked')).toHaveText(
      'V1 is locked. Unlock the track to grade this clip.',
    );
    await expect(paste).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Reset grade' })).toBeDisabled();
    const graded = (await clip(page, 'aurora.mp4')).grade;
    const dusk = await clip(page, 'dusk.mp4');
    await page.evaluate((id) => (window as any).tandem.cmd.pasteAttributes(undefined, [id]), dusk.id);
    await expect(toast(page, 'That track is locked')).toBeVisible();
    expect(await clip(page, 'dusk.mp4')).toEqual(dusk);
    expect((await clip(page, 'aurora.mp4')).grade).toEqual(graded);
  });

  test('the panel changes every selected shot, says when it is not in the picture, and the playhead goes along', async ({
    page,
  }) => {
    await sample(page);
    const [dusk, fractal, aurora] = [
      await clip(page, 'dusk.mp4'),
      await clip(page, 'fractal.mp4'),
      await clip(page, 'aurora.mp4'),
    ];
    const title = await clip(page, 'title');
    const frame = () => page.evaluate(() => (window as any).tandem.session.player.getFrame());
    const chip = page.locator('.color__clip');
    const exposures = async () =>
      [
        await clip(page, 'dusk.mp4'),
        await clip(page, 'fractal.mp4'),
        await clip(page, 'aurora.mp4'),
        await clip(page, 'title'),
      ].map((c) => c.grade?.exposure ?? 0);
    const press = async (id: string) => {
      const at = await box(page.locator(`[data-clip="${id}"]`));
      // In the lower part of the clip, off its name and off the marks at its edges.
      await page.mouse.click(at.x + at.width / 2, at.y + at.height * 0.6);
    };

    // In the Edit workspace a click on a shot only selects it.
    await seek(page, 20);
    await press(aurora.id);
    expect(await frame()).toBe(20);
    // In Colour the shot that is clicked is the one to look at. Where it is seen already, the
    // playhead stays, and so it does when more shots are selected along with it.
    await set(page, { workspace: 'color', selection: [] });
    await expect(chip).toHaveText('dusk.mp4');
    await press(aurora.id);
    const stood = await frame();
    expect(stood).toBeGreaterThan(aurora.start);
    expect(stood).toBeLessThan(aurora.start + aurora.duration);
    await expect(chip).toHaveText('aurora.mp4');
    await expect(chip).not.toHaveAttribute('data-away');
    await press(aurora.id);
    expect(await frame()).toBe(stood);
    await page.keyboard.down('Shift');
    await press(fractal.id);
    await page.keyboard.up('Shift');
    expect(await frame()).toBe(stood);
    await expect(chip).toHaveText('aurora.mp4 and 1 more2 clips');

    // Everything is selected, and it is the shots that are meant. All of them change by one drag,
    // which is one undo step, and the one that is seen is the one that is shown.
    await select(page, [title.id, dusk.id, fractal.id, aurora.id]);
    await expect(chip).toHaveText('aurora.mp4 and 2 more3 clips');
    const depth = await undoDepth(page);
    await enter(page.locator('.gslider', { hasText: 'Exposure' }).getByRole('textbox'), '0.5');
    expect(await exposures()).toEqual([0.5, 0.5, 0.5, 0]);
    expect(await undoDepth(page)).toBe(depth + 1);
    await undo(page);
    expect(await exposures()).toEqual([0, 0, 0, 0]);

    // From edit to edit the shots are selected one after the other.
    await seek(page, 0);
    await select(page, [dusk.id]);
    await chip.focus();
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    for (let i = 0; i < 6 && (await frame()) < fractal.start; i++) await page.keyboard.press('ArrowDown');
    expect(await frame()).toBe(fractal.start);
    await expect(chip).toHaveText('fractal.mp4');

    // Frame by frame the selection stays. Once the shot has left the picture the panel says so, and
    // a click goes back to its middle. The row is as high as before.
    const high = (await box(chip)).height;
    await seek(page, fractal.start + fractal.duration - 1);
    await expect(chip).not.toHaveAttribute('data-away');
    await page.keyboard.press('ArrowRight');
    await expect(chip).toHaveText('fractal.mp4Not in the picture: go to it');
    await expect(chip.locator('small')).toHaveCSS('color', await token(page, '--amber'));
    expect((await box(chip)).height).toBe(high);
    await page.getByRole('button', { name: 'fractal.mp4 Not in the picture: go to it' }).click();
    expect(await frame()).toBe(fractal.start + Math.floor(fractal.duration / 2));
    await expect(chip).toHaveText('fractal.mp4');

    // On a hidden track there is nothing to go to: the track is named.
    const patch = (id: string, change: object) =>
      page.evaluate(
        ([id, patch]) => (window as any).tandem.session.store.commit([{ op: 'updateTrack', id, patch }]),
        [id, change] as const,
      );
    await patch(fractal.trackId, { hidden: true });
    await expect(chip).toHaveText('fractal.mp4Not in the picture: V1 is hidden');
    await patch(fractal.trackId, { hidden: false });
  });

  test('the panel is drawn again when the playhead comes to another shot, and not on the way there', async ({
    page,
  }) => {
    await countDrawings(page, 'ColorPanel');
    await sample(page);
    await set(page, { workspace: 'color', selection: [] });
    const [first, second] = [await clip(page, 'dusk.mp4'), await clip(page, 'fractal.mp4')];
    /** Go through the frames from `from` on, each long enough to be drawn. */
    const walk = (from: number, frames: number): Promise<void> =>
      page.evaluate(
        async ([from, frames]) => {
          const { player } = (window as any).tandem.session;
          for (let f = from; f < from + frames; f++) {
            player.seek(f);
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          }
        },
        [from, frames],
      );
    // Past the title that lies over the beginning, so that there is nothing but the one shot.
    const title = await clip(page, 'title');
    const from = Math.max(first.start, title.start + title.duration);
    expect(second.start - from).toBeGreaterThan(5);
    await walk(from, 1);
    await expect(page.locator('.color__clip')).toContainText('dusk.mp4');
    const was = await drawingsAtRest(page);
    expect(was).toBeGreaterThan(0);
    await walk(from + 1, second.start - from - 1);
    expect(await drawings(page)).toBe(was);
    await walk(second.start, 5);
    await expect(page.locator('.color__clip')).toContainText('fractal.mp4');
    expect(await drawings(page)).toBe(was + 1);
  });

  test('a control that is held stays on the shot it was taken hold of over', async ({ page }) => {
    await sample(page);
    const fractal = await clip(page, 'fractal.mp4');
    await set(page, { workspace: 'color', selection: [] });
    await seek(page, fractal.start - 1);
    const chip = page.locator('.color__clip');
    await expect(chip).toContainText('dusk.mp4');
    const exposures = async () =>
      [await clip(page, 'dusk.mp4'), await clip(page, 'fractal.mp4')].map((c) => c.grade?.exposure ?? 0);
    const slider = await box(page.locator('.gslider', { hasText: 'Exposure' }).getByRole('slider'));
    const y = slider.y + slider.height / 2;
    await page.mouse.move(slider.x + slider.width / 2, y);
    await page.mouse.down();
    await page.mouse.move(slider.x + slider.width * 0.6, y);
    // The film goes on over the cut meanwhile.
    await seek(page, fractal.start + 5);
    await page.mouse.move(slider.x + slider.width * 0.7, y);
    await expect(chip).toContainText('dusk.mp4');
    const [first, second] = await exposures();
    expect(first).toBeGreaterThan(0);
    expect(second).toBe(0);
    await page.mouse.up();
    await expect(chip).toContainText('fractal.mp4');
    expect(await exposures()).toEqual([first, 0]);
    // Another button takes hold of nothing: the panel goes on being about what is in the picture.
    await page.mouse.down({ button: 'right' });
    await seek(page, fractal.start - 1);
    await expect(chip).toContainText('dusk.mp4');
    await page.mouse.up({ button: 'right' });
  });

  test('wheel readouts stay under their wheel and the curve fits its panel', async ({ page }) => {
    await sample(page);
    const dusk = await clip(page, 'dusk.mp4');
    await set(page, { workspace: 'color' });
    await select(page, [dusk.id]);
    // The widest case: every channel of every wheel negative.
    await page.evaluate((id) => {
      const { session } = (window as any).tandem;
      const wheel = [-0.4, -0.3, -0.5, -1];
      const grade = { lift: wheel, gamma: wheel, gain: wheel, offset: wheel };
      session.store.commit([{ op: 'updateClip', id, patch: { grade: { ...grade, enabled: true } } }]);
    }, dusk.id);
    await expect(page.locator('.wheel__read').first()).toHaveText('-1.4-1.3-1.5');
    const spill = await page.locator('.wheel').evaluateAll((wheels) =>
      wheels.map((w) => {
        const own = w.getBoundingClientRect();
        return [...w.querySelectorAll('.wheel__read span')].some((s) => {
          const range = document.createRange();
          range.selectNodeContents(s);
          const text = range.getBoundingClientRect();
          return text.left < own.left - 0.5 || text.right > own.right + 0.5;
        });
      }),
    );
    expect(spill).toEqual([false, false, false, false]);

    await page.getByRole('tab', { name: 'Curves' }).click();
    const fit = await page.locator('.panel__body.color').evaluate((body) => {
      const bottom = (sel: string) => body.querySelector(sel)!.getBoundingClientRect().bottom;
      const tabs = body.querySelector('.curve__tabs')!;
      return {
        scrolls: body.scrollHeight > body.clientHeight,
        inside: bottom('.curve__foot') <= body.getBoundingClientRect().bottom,
        chipRows: new Set([...tabs.children].map((c) => Math.round(c.getBoundingClientRect().top))).size,
        chipsCut: tabs.scrollWidth > tabs.clientWidth,
      };
    });
    expect(fit).toEqual({ scrolls: false, inside: true, chipRows: 1, chipsCut: false });

    // A zone fader resets on double-click in one undo step.
    await page.getByRole('tab', { name: 'HDR' }).click();
    const depth = await undoDepth(page);
    const fader = await box(page.locator('.vfader').nth(2));
    await page.mouse.dblclick(fader.x + fader.width / 2, fader.y + fader.height * 0.2);
    expect((await clip(page, 'dusk.mp4')).grade.zones.mid).toBe(0);
    expect(await undoDepth(page)).toBe(depth + 1);
  });

  test('wheels, curve points and zone faders are worked from the keyboard', async ({ page }) => {
    await sample(page);
    const dusk = await clip(page, 'dusk.mp4');
    await set(page, { workspace: 'color' });
    await select(page, [dusk.id]);
    const grade = async () => (await clip(page, 'dusk.mp4')).grade;
    const frame = () => page.evaluate(() => (window as any).tandem.session.player.getFrame());
    const at = await frame();
    const clipCount = (await clips(page)).length;

    // The tabs: arrows move through them once the keyboard is on one.
    const tabs = page.locator('.dock__body [role="tab"]');
    const pages = page.locator('.dock__body').getByRole('tabpanel');
    await expect(pages).toHaveAccessibleName('Wheels');
    await page.locator('.color__clip').focus();
    await page.keyboard.press('Shift+Tab');
    for (let i = 0; i < 6 && !(await tabs.first().evaluate((el) => el === document.activeElement)); i++)
      await page.keyboard.press('Shift+Tab');
    await expect(tabs.first()).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(tabs.nth(1)).toBeFocused();
    await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
    await expect(pages).toHaveAccessibleName('Curves');
    await page.keyboard.press('End');
    await expect(tabs.nth(3)).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Home');
    await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
    // A tab that was only clicked leaves the arrows to the playhead.
    await tabs.first().click();
    await page.keyboard.press('ArrowRight');
    await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
    expect(await frame()).toBe(at + 1);
    await page.keyboard.press('ArrowLeft');

    // A wheel: Tab reaches its puck and the arrows move it across the wheel.
    const lift = page.getByRole('slider', { name: 'Lift colour balance' });
    await expect(lift).toHaveAttribute('aria-valuetext', 'Neutral');
    await page.locator('.color__clip').focus();
    await page.keyboard.press('Tab');
    await expect(lift).toBeFocused();
    for (const key of ['ArrowRight', 'ArrowRight', 'Shift+ArrowUp']) await page.keyboard.press(key);
    await expect(lift).toHaveAttribute('aria-valuetext', '20% toward red');
    expect((await grade()).lift[0]).toBeGreaterThan(0.09);
    // End takes it to the rim along its hue, Page Down a tenth of the way back.
    await page.keyboard.press('End');
    await expect(lift).toHaveAttribute('aria-valuetext', '100% toward red');
    await page.keyboard.press('PageDown');
    await expect(lift).toHaveAttribute('aria-valuetext', '90% toward red');
    // Delete puts the puck back, and is the wheel's: no clip is deleted, the playhead stays.
    await page.keyboard.press('Delete');
    await expect(lift).toHaveAttribute('aria-valuetext', 'Neutral');
    expect((await grade()).lift).toEqual([0, 0, 0, 0]);
    expect((await clips(page)).length).toBe(clipCount);
    expect(await frame()).toBe(at);
    // A run of presses is one undo step, as one drag is; after a rest the next press begins another.
    await page.waitForTimeout(800);
    const depth = await undoDepth(page);
    await burst(page, ['ArrowLeft', 'ArrowLeft', 'ArrowDown', 'Shift+ArrowLeft']);
    await expect(lift).toHaveAttribute('aria-valuetext', '24% toward blue');
    expect(await undoDepth(page)).toBe(depth + 1);
    await page.waitForTimeout(800);
    await page.keyboard.press('ArrowLeft');
    expect(await undoDepth(page)).toBe(depth + 2);
    await undo(page);
    await undo(page);
    expect((await grade()).lift).toEqual([0, 0, 0, 0]);
    // A drag leaves the keyboard where it was: the arrows are the playhead's again.
    const disc = await box(page.locator('.wheel__disc').first());
    await page.mouse.move(disc.x + disc.width / 2, disc.y + disc.height / 2);
    await page.mouse.down();
    await page.mouse.move(disc.x + disc.width / 2 + 12, disc.y + disc.height / 2, { steps: 3 });
    await page.mouse.up();
    await expect(lift).not.toBeFocused();
    await page.keyboard.press('ArrowRight');
    expect(await frame()).toBe(at + 1);
    await page.keyboard.press('ArrowLeft');

    // A curve: a point is added from the keyboard, moved with the arrows and removed with Delete.
    await page.getByRole('tab', { name: 'Curves' }).click();
    await expect(page.getByRole('group', { name: 'Master curve' })).toBeVisible();
    await page.getByRole('button', { name: 'Add point' }).focus();
    await page.keyboard.press('Enter');
    const point = page.getByRole('slider', { name: 'Point 2 of 3' });
    await expect(point).toBeFocused();
    await expect(point).toHaveAttribute('aria-valuetext', 'Input 50%, output 50%');
    const before = await undoDepth(page);
    await burst(page, ['ArrowUp', 'ArrowUp', 'Shift+ArrowLeft']);
    await expect(point).toHaveAttribute('aria-valuetext', 'Input 40%, output 52%');
    expect((await grade()).curves.m).toEqual([
      [0, 0],
      [0.4, 0.52],
      [1, 1],
    ]);
    expect(await undoDepth(page)).toBe(before + 1);
    // An end of the curve is not removed; a point between the ends is.
    await page.keyboard.press('Shift+Tab');
    await expect(page.getByRole('slider', { name: 'Point 1 of 3' })).toBeFocused();
    await page.keyboard.press('Delete');
    expect((await grade()).curves.m).toHaveLength(3);
    await page.keyboard.press('Tab');
    await page.keyboard.press('Delete');
    expect((await grade()).curves.m).toEqual([
      [0, 0],
      [1, 1],
    ]);
    expect((await clips(page)).length).toBe(clipCount);
    // A press on a point drags it and leaves the keyboard alone.
    const dot = await box(page.locator('.curve__pt').last());
    await page.mouse.click(dot.x + dot.width / 2, dot.y + dot.height / 2);
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);

    // A zone fader: a vertical slider in stops.
    await page.getByRole('tab', { name: 'HDR' }).click();
    const mid = page.getByRole('slider', { name: 'Mid zone' });
    await expect(mid).toHaveAttribute('aria-orientation', 'vertical');
    await mid.focus();
    const zones = await undoDepth(page);
    await burst(page, ['ArrowUp', 'ArrowUp', 'Shift+ArrowUp', 'PageDown']);
    // Two steps of 0.05 and one of 0.5 up, then a tenth of the eight stops down.
    expect((await grade()).zones.mid).toBe(-0.2);
    await expect(mid).toHaveAttribute('aria-valuetext', '−0.20 stops');
    expect(await undoDepth(page)).toBe(zones + 1);
    await page.keyboard.press('Home');
    expect((await grade()).zones.mid).toBe(-4);
    await page.keyboard.press('Delete');
    expect((await grade()).zones.mid).toBe(0);
    expect(await frame()).toBe(at);
  });

  test('a run of key presses on a wheel ends with the clip it was made on', async ({ page }) => {
    await sample(page);
    const dusk = await clip(page, 'dusk.mp4');
    await set(page, { workspace: 'color', selection: [dusk.id] });
    const lifts = async () =>
      [await clip(page, 'dusk.mp4'), await clip(page, 'fractal.mp4')].map((c) => c.grade?.lift ?? null);
    const puck = page.getByRole('slider', { name: 'Lift colour balance', exact: true });
    await puck.focus();
    const depth = await undoDepth(page);
    // Two presses on the first shot, the key that selects the next clip, and two more: all within
    // the time that makes presses one run, and the wheel keeps the keyboard throughout.
    await burst(page, ['ArrowRight', 'ArrowRight', 'Control+ArrowDown', 'ArrowRight', 'ArrowRight']);
    await expect(page.locator('.color__clip')).toContainText('fractal.mp4');
    await expect(puck).toBeFocused();
    const [first, second] = await lifts();
    expect(first).not.toBeNull();
    expect(second).toEqual(first);
    // Each shot has its own undo step: taking back the second leaves the first as it was graded.
    expect(await undoDepth(page)).toBe(depth + 2);
    await undo(page);
    expect(await lifts()).toEqual([first, null]);
  });

  test('what is printed on the band of tonal zones is readable to its light end', async ({ page }) => {
    await sample(page);
    await set(page, { workspace: 'color' });
    await page.getByRole('tab', { name: 'HDR' }).click();
    await expect(page.locator('.zone')).toHaveCount(6);
    // The band is a gradient that gets lighter to the right. Each text is measured against the
    // lightest ground it could ever stand on, the band's far end, in the colour it is printed in.
    const ratios = await page.locator('.zones').evaluate((zones) => {
      const stops = Array.from(
        getComputedStyle(zones).backgroundImage.matchAll(/rgba?\(([^)]+)\)(?:\s+([\d.]+)%)?/g),
        (stop) => ({ colour: `rgb(${stop[1]})`, at: stop[2] === undefined ? null : Number(stop[2]) / 100 }),
      );
      const band = document.createElement('canvas');
      band.width = 256;
      band.height = 1;
      const paint = band.getContext('2d', { willReadFrequently: true })!;
      const gradient = paint.createLinearGradient(0, 0, band.width, 0);
      stops.forEach((stop, i) => gradient.addColorStop(stop.at ?? (i === 0 ? 0 : 1), stop.colour));
      paint.fillStyle = gradient;
      paint.fillRect(0, 0, band.width, 1);
      const ground = Array.from(paint.getImageData(band.width - 1, 0, 1, 1).data.slice(0, 3));
      const luminance = (rgb: number[]): number => {
        const [r, g, b] = rgb.map((v) =>
          v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4,
        );
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      return ['.zone__val', '.zone__label', '.zone__stops'].map((selector) => {
        const [r, g, b, alpha = 1] = getComputedStyle(zones.querySelector(selector)!)
          .color.match(/[\d.]+/g)!
          .map(Number);
        const ink = [r, g, b].map((v, i) => v * alpha + ground[i] * (1 - alpha));
        return (luminance(ink) + 0.05) / (luminance(ground) + 0.05);
      });
    });
    expect(ratios).toHaveLength(3);
    for (const ratio of ratios) expect(ratio).toBeGreaterThanOrEqual(4.5);
  });

  test('scopes are read again only when the viewer has drawn a frame', async ({ page }) => {
    await sample(page);
    await set(page, { workspace: 'color' });
    await expect(page.locator('.scope canvas').first()).toBeVisible();
    // Count the frames the scopes read back, and note which drawn frame each belongs to.
    await page.evaluate(() => {
      const { player } = (window as any).tandem.session;
      const read = player.readScope.bind(player);
      const seen = ((window as any).reads = { count: 0, drawn: -1 });
      player.readScope = async (...args: unknown[]) => {
        const drawn = player.drawnFrames;
        const frame = await read(...args);
        if (frame) Object.assign(seen, { count: seen.count + 1, drawn });
        return frame;
      };
    });
    // Everything drawn until now may have been read before the counting began.
    await seek(page, 100);
    // Once the frame that was drawn last has been read, a viewer at rest costs the scopes nothing:
    // no read-back, and with it none of the work each scope does on a frame.
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as any).reads.drawn === (window as any).tandem.session.player.drawnFrames,
        ),
      )
      .toBe(true);
    const rest = await page.evaluate(async () => {
      const { player } = (window as any).tandem.session;
      // A frame that was drawn since the question above is still to be read, and counts as well.
      const before = { reads: (window as any).reads.count, drawn: (window as any).reads.drawn };
      await new Promise((done) => setTimeout(done, 1500));
      return { reads: (window as any).reads.count - before.reads, drawn: player.drawnFrames - before.drawn };
    });
    expect(rest.reads).toBeLessThanOrEqual(rest.drawn);
    // A new frame is read at the next beat.
    const read = await page.evaluate(() => (window as any).reads.count);
    await seek(page, 200);
    await expect.poll(() => page.evaluate(() => (window as any).reads.count)).toBeGreaterThan(read);
    // And a scope that is switched on is drawn from the frame that is held.
    await page.getByRole('button', { name: 'Choose scopes' }).click();
    await page.getByRole('menuitemcheckbox', { name: 'Histogram' }).click();
    const histogram = page.locator('.scope[data-kind="histogram"] canvas');
    await expect
      .poll(() =>
        histogram.evaluate((canvas: HTMLCanvasElement) => {
          const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
          return data.some((v) => v > 0);
        }),
      )
      .toBe(true);
  });
});

test.describe('mixer', () => {
  test('the master meter stays in view and every fader keeps its travel', async ({ page }) => {
    await sample(page);
    await page.evaluate(() => (window as any).tandem.cmd.addTrack('audio'));
    await set(page, { workspace: 'audio' });
    // One for each track, and the master's.
    await expect(page.locator('.fader')).toHaveCount(4);
    const strips = page.locator('.mixer__strips');
    const heights = () => page.locator('.fader').evaluateAll((els) => els.map((e) => e.clientHeight));
    const masterInView = async () => {
      const panel = await box(page.locator('.panel__body.mixer'));
      const master = await box(page.locator('.strip--master'));
      return master.x >= panel.x && master.x + master.width <= panel.x + panel.width + 0.5;
    };
    // Three tracks need more room than the panel has: the strips scroll, the master does not.
    expect(await strips.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    expect(await masterInView()).toBe(true);
    await strips.evaluate((el) => (el.scrollLeft = el.scrollWidth));
    expect(await masterInView()).toBe(true);
    await strips.evaluate((el) => (el.scrollLeft = 0));

    // What is done to the sound of a track opens under the strips, inside the panel, and acts on it.
    const before = await heights();
    await page.getByRole('button', { name: 'EQ, compressor and ducking, A1' }).click();
    const drawer = page.locator('.mixer__fx');
    await expect(drawer).toContainText('A1');
    const open = await heights();
    expect(new Set(open).size).toBe(1);
    expect(open[0]).toBeLessThan(before[0]);
    // It is brought into view from its head on, whatever of the strips has to go out at the top.
    const [body, opened] = [await box(page.locator('.panel__body.mixer')), await box(drawer)];
    expect(opened.y).toBeGreaterThanOrEqual(body.y - 1);
    expect(opened.y).toBeLessThan(body.y + body.height / 2);
    await drawer.getByRole('switch', { name: 'Enable compressor' }).click();
    const a1 = () =>
      page.evaluate(() => {
        const p = (window as any).tandem.session.store.get();
        return (Object.values(p.tracks) as any[]).find((t) => t.kind === 'audio' && t.order === 0);
      });
    expect((await a1()).compressor.enabled).toBe(true);
    await drawer.getByRole('button', { name: 'Close' }).click();
    await expect(drawer).toHaveCount(0);
    expect(await heights()).toEqual(before);

    // A double-click on a fader is one undo step back to 0 dB.
    await page.evaluate(() => {
      const { session } = (window as any).tandem;
      const t = (Object.values(session.store.get().tracks) as any[]).find(
        (t) => t.kind === 'audio' && t.order === 0,
      );
      session.store.commit([{ op: 'updateTrack', id: t.id, patch: { volume: -9 } }]);
    });
    const depth = await undoDepth(page);
    const fader = await box(page.locator('.fader').first());
    await page.mouse.dblclick(fader.x + 10, fader.y + fader.height * 0.8);
    expect((await a1()).volume).toBe(0);
    expect(await undoDepth(page)).toBe(depth + 1);
    await undo(page);
    expect((await a1()).volume).toBe(-9);

    // Solo and mute show what they are switched to while the pointer is still on the button, in
    // the colours the track's header has for them.
    for (const [name, colour] of [
      ['Solo, A1', '--track-solo'],
      ['Mute, A1', '--track-mute'],
    ]) {
      const button = page.locator('.mixer').getByRole('button', { name, exact: true });
      await button.click();
      await expect(button).toHaveAttribute('aria-pressed', 'true');
      expect(await button.evaluate((el) => el.matches(':hover'))).toBe(true);
      await expect(button).toHaveCSS('background-color', await token(page, colour));
      await button.click();
      await expect(button).toHaveAttribute('aria-pressed', 'false');
    }
  });

  test('all meters share one reading of the levels a frame, and none is taken at rest', async ({ page }) => {
    await sample(page);
    await page.evaluate(() => (window as any).tandem.cmd.addTrack('audio'));
    await set(page, { workspace: 'audio' });
    // Three strips and the mix, and the headers of the same tracks in the timeline below them.
    await expect(page.locator('.strip')).toHaveCount(4);
    /** How often the levels were read during `ms`, and how many frames the page drew meanwhile. */
    const reads = (ms: number): Promise<{ calls: number; frames: number }> =>
      page.evaluate(async (ms) => {
        const { player } = (window as any).tandem.session;
        const count = { calls: 0, frames: 0 };
        const read = player.levels;
        player.levels = function (this: unknown) {
          count.calls++;
          return read.call(this);
        };
        let counting = true;
        const frame = (): void => {
          if (!counting) return;
          count.frames++;
          requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
        await new Promise((done) => setTimeout(done, ms));
        counting = false;
        delete player.levels;
        return count;
      }, ms);
    const shown = () =>
      page.evaluate(() => ({
        bars: Array.from(document.querySelectorAll<HTMLElement>('.meter__bar'), (el) => el.style.transform),
        peaks: Array.from(document.querySelectorAll<HTMLElement>('.meter__peak'), (el) => el.style.bottom),
      }));
    const moving = (bar: string): boolean => bar !== '' && bar !== 'scaleY(0)';

    expect((await reads(1000)).calls).toBe(0);

    await seek(page, 0);
    await page.evaluate(() => (window as any).tandem.session.player.play());
    // The music plays on A1: its bar and both bars of the mix move, the empty tracks' do not.
    await expect.poll(async () => (await shown()).bars.map(moving)).toEqual([true, false, false, true, true]);
    const playing = await reads(1000);
    expect(playing.calls).toBeGreaterThan(0);
    expect(playing.calls).toBeLessThanOrEqual(playing.frames + 1);

    // Stopped, the bars fall back and the peak marks let go. The levels are read for a moment
    // longer than that takes, and then not at all. That moment is over when a frame is drawn
    // without them being read: while it lasts they are read on every frame. Time without a
    // reading does not show it, as a busy machine can let half a second pass between two frames.
    await page.evaluate(() => (window as any).tandem.session.player.pause());
    await expect.poll(shown).toEqual({ bars: Array(5).fill('scaleY(0)'), peaks: Array(5).fill('0%') });
    await expect
      .poll(async () => {
        const quiet = await reads(500);
        return quiet.calls === 0 && quiet.frames > 0;
      })
      .toBe(true);
    expect((await reads(1000)).calls).toBe(0);
    expect(await shown()).toEqual({ bars: Array(5).fill('scaleY(0)'), peaks: Array(5).fill('0%') });
  });

  test('a fader is a slider for the keyboard, in decibels', async ({ page }) => {
    await sample(page);
    await set(page, { workspace: 'audio' });
    const a1 = () =>
      page.evaluate(() => {
        const p = (window as any).tandem.session.store.get();
        return (Object.values(p.tracks) as any[]).find((t) => t.kind === 'audio' && t.order === 0);
      });
    const frame = () => page.evaluate(() => (window as any).tandem.session.player.getFrame());
    const at = await frame();
    const fader = page.getByRole('slider', { name: 'Volume, A1' });
    await expect(fader).toHaveAttribute('aria-orientation', 'vertical');
    await expect(fader).toHaveAttribute('aria-valuetext', '0.0 dB');
    await fader.focus();
    const depth = await undoDepth(page);
    for (const key of ['ArrowDown', 'ArrowDown', 'Shift+ArrowDown']) await page.keyboard.press(key);
    expect((await a1()).volume).toBe(-6);
    await expect(fader).toHaveAttribute('aria-valuetext', '−6.0 dB');
    await page.keyboard.press('End');
    expect((await a1()).volume).toBe(12);
    // A run of presses is one undo step.
    await page.waitForTimeout(800);
    const run = await undoDepth(page);
    await burst(page, ['ArrowDown', 'ArrowDown', 'PageDown']);
    expect((await a1()).volume).toBe(4);
    expect(await undoDepth(page)).toBe(run + 1);
    await undo(page);
    expect((await a1()).volume).toBe(12);
    await page.keyboard.press('Delete');
    expect((await a1()).volume).toBe(0);
    expect(await frame()).toBe(at);
    for (let steps = await undoDepth(page); steps > depth; steps--) await undo(page);
    expect((await a1()).volume).toBe(0);
    // A drag on the fader does not leave the keyboard on it.
    const track = await box(page.locator('.fader').first());
    await page.mouse.click(track.x + 10, track.y + track.height * 0.5);
    await expect(fader).not.toBeFocused();
    await page.keyboard.press('ArrowRight');
    expect(await frame()).toBe(at + 1);
  });
});

/**
 * Make the page's decoders fail for the sound of a file with AAC at `rate` (`stereo-441.mp4` by
 * default): the WebCodecs one on its first chunk, and with `both` the one behind
 * `decodeAudioData` as well, when it is given what the engine makes of the file for it (an ADTS
 * stream, or an MP4 file of sound alone). With `both: 'adts'` only an ADTS stream is turned down,
 * so that the browser's own decoder is given AAC as MP4. The decoder an export sets up to measure
 * its own encoder is another one, and works.
 *
 * With `only`, the WebCodecs decoder fails on nothing but the chunks whose times lie between
 * `from` and `to` (microseconds), and as a decoder does: after what it was given before them has
 * come out.
 */
async function failingSoundDecoders(
  page: Page,
  both: boolean | 'adts',
  only: { from: number; to?: number } | null = null,
  rate = 44100,
): Promise<void> {
  await page.addInitScript(
    ({ both, only, rate }) => {
      const failing = (only: { from: number; to?: number } | null, rate: number): void => {
        class Failing extends AudioDecoder {
          private ours = false;
          private failing = false;
          private readonly failed: (error: DOMException) => void;
          constructor(init: AudioDecoderInit) {
            super(init);
            this.failed = init.error;
          }
          override configure(config: AudioDecoderConfig): void {
            this.ours = config.codec.startsWith('mp4a') && config.sampleRate === rate;
            super.configure(config);
          }
          override decode(chunk: EncodedAudioChunk): void {
            if (!this.ours) return super.decode(chunk);
            if (this.failing || this.state === 'closed') return;
            const error = new DOMException('Decoding error.', 'EncodingError');
            if (!only) {
              this.close();
              queueMicrotask(() => this.failed(error));
            } else if (chunk.timestamp < only.from || chunk.timestamp >= (only.to ?? Infinity)) {
              super.decode(chunk);
            } else {
              this.failing = true;
              const fail = (): void => {
                if (this.state !== 'closed') this.close();
                this.failed(error);
              };
              void this.flush().then(fail, fail);
            }
          }
        }
        self.AudioDecoder = Failing;
      };
      failing(only, rate);
      // A worker that decodes for the page has a decoder of its own, which fails in the same way.
      const script = (code: string): string =>
        URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
      const first = script(`(${failing})(${JSON.stringify(only)}, ${rate})`);
      window.Worker = class extends Worker {
        constructor(url: string | URL, options?: WorkerOptions) {
          super(script(`import '${first}'; import '${new URL(url, location.href)}';`), options);
        }
      };
      if (!both) return;
      /** Whether `bytes` are what the engine makes of a file for the browser's own decoder, and which. */
      const madeFor = (bytes: Uint8Array): 'adts' | 'mp4' | null => {
        if (bytes[0] === 0xff && bytes[1] === 0xf1) return 'adts';
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const type = (at: number) => String.fromCharCode(...bytes.subarray(at + 4, at + 8));
        if (bytes.length < 16 || type(0) !== 'ftyp') return null;
        const moov = view.getUint32(0);
        if (type(moov) !== 'moov') return null;
        const header = new TextDecoder('latin1').decode(bytes.subarray(moov, moov + view.getUint32(moov)));
        return header.includes('soun') && !header.includes('vide') ? 'mp4' : null;
      };
      const decode = OfflineAudioContext.prototype.decodeAudioData;
      OfflineAudioContext.prototype.decodeAudioData = function (
        this: OfflineAudioContext,
        bytes: ArrayBuffer,
      ) {
        const made = madeFor(new Uint8Array(bytes));
        return made && (both === true || made === both)
          ? Promise.reject(new DOMException('Unable to decode audio data', 'EncodingError'))
          : decode.call(this, bytes);
      } as typeof decode;
    },
    { both, only, rate },
  );
}

/**
 * A project of 320×180 with `stereo-441.mp4` (or another recording of six seconds) on its
 * timeline: six seconds of picture and of sound.
 */
async function recording(page: Page, file = 'stereo-441.mp4'): Promise<{ assetId: string; sound: Locator }> {
  await newLocal(page);
  await importFixtures(page, [file]);
  const assetId = await page.evaluate(() => {
    const { session, cmd } = (window as any).tandem;
    session.store.commit([{ op: 'settings', patch: { width: 320, height: 180 } }]);
    const asset = Object.values(session.store.get().assets)[0] as any;
    cmd.addAsset(asset);
    return asset.id as string;
  });
  await expect.poll(() => clips(page)).toEqual(['audio@0+180', 'video@0+180']);
  return { assetId, sound: page.locator('.clip[aria-label*=", A1,"]') };
}

/** The loudest point of the file's waveform, once all of it has been read. */
const waveform = async (page: Page, assetId: string): Promise<number> => {
  const read = () =>
    page.evaluate((assetId) => {
      const { session } = (window as any).tandem;
      const wave = session.thumbs.wave.get(assetId, session.store.get().assets[assetId].duration);
      return wave.done ? Math.max(...wave.peaks) : null;
    }, assetId);
  await expect.poll(read).not.toBeNull();
  return (await read())!;
};

/** The highest level the master meter reaches in a few seconds of playing from the start. */
async function played(page: Page): Promise<number> {
  await page.evaluate(() => {
    const { player } = (window as any).tandem.session;
    player.seek(0);
    player.play();
  });
  const level = () =>
    page.evaluate(() => Math.max(...((window as any).tandem.session.player.levels().master as number[])));
  let most = 0;
  await expect
    .poll(async () => (most = Math.max(most, await level())), { timeout: 8000, intervals: [50] })
    .toBeGreaterThan(0.05)
    .catch(() => {});
  await page.evaluate(() => (window as any).tandem.session.player.pause());
  return most;
}

test.describe('export', () => {
  const codec = (page: Page) => page.locator('.exp .row', { hasText: 'Codec' }).first().locator('.row__ctrl');
  const range = (page: Page) => page.locator('.exp .row', { hasText: 'Dynamic range' }).locator('.row__ctrl');
  const exportButton = (page: Page) => page.locator('.dialog__foot .btn--primary');
  const probed = (page: Page) => expect(page.locator('.exp .spinner')).toHaveCount(0);

  test('no preset leaves an HDR export on a codec that cannot carry it', async ({ page }, info) => {
    await newLocal(page);
    await page.evaluate(() => {
      const { session, cmd, ui } = (window as any).tandem;
      session.store.commit([
        { op: 'settings', patch: { colorMode: 'hdr-pq', toneMap: 'bt2390', width: 320, height: 180 } },
      ]);
      cmd.addSolid('#c04020');
      const solid = Object.values(session.store.get().clips)[0] as any;
      session.store.commit([{ op: 'updateClip', id: solid.id, patch: { duration: 12 } }]);
      ui.getState().set({ dialog: 'export' });
    });
    await expect(page.locator('.exp')).toBeVisible();
    await probed(page);
    test.skip(
      (await codec(page).innerText()).includes('No encoder'),
      'this browser has no 10-bit encoder for MP4',
    );

    const choose = async (name: string) => {
      const preset = page.locator('.exp__preset', { hasText: name });
      await preset.click();
      await probed(page);
      await expect(preset).toHaveAttribute('aria-pressed', 'true');
    };
    // What is made to be watched anywhere is SDR: the timeline is tone-mapped rather than tagged as HDR.
    const everywhere = ['Web 180p', 'Small file'];
    // Every other preset is the project's own HDR on a codec the browser has in 10-bit, also when
    // it is chosen straight after an SDR one.
    const order = ['Web 180p', '4K master', 'Small file', 'HDR10', 'Web 180p', 'Match project'];
    for (const name of order) {
      await choose(name);
      if (everywhere.includes(name)) {
        await expect(range(page)).toContainText('SDR');
        await expect(codec(page)).toHaveText(/H\.264|HEVC|VP9|AV1|VP8/);
        continue;
      }
      await expect(range(page)).toContainText('HDR10');
      await expect(codec(page)).toHaveText(/HEVC|VP9|AV1/);
      await expect(exportButton(page)).toBeEnabled();
    }

    // A dynamic range picked by hand is no longer what the preset stands for.
    await choose('Web 180p');
    await range(page).locator('.select').click();
    await page.getByRole('option', { name: /HDR10/ }).click();
    await probed(page);
    await expect(page.locator('.exp__preset', { hasText: 'Web' })).toHaveAttribute('aria-pressed', 'false');
    await expect(codec(page)).toHaveText(/HEVC|VP9|AV1/);
    await choose('Match project');
    await expect(range(page)).toContainText('HDR10');

    const download = page.waitForEvent('download');
    await exportButton(page).click();
    const file = await download;
    await expect(page.getByText('Export complete')).toBeVisible({ timeout: 100_000 });
    const path = info.outputPath(file.suggestedFilename());
    await file.saveAs(path);
    test.skip(!hasFfprobe(), 'ffprobe not installed');
    const video = ffprobe(path).streams.find((s) => s.codec_type === 'video')!;
    expect(video.pix_fmt).toMatch(/10/);
    expect(video.color_transfer).toBe('smpte2084');
  });

  test('missing media is listed before exporting and reported with the file', async ({ page }) => {
    await sample(page);
    // Two clips of a file that is neither on this device nor on a server.
    await page.evaluate(() => {
      const { session, ui } = (window as any).tandem;
      const p = session.store.get();
      const dusk = (Object.values(p.clips) as any[]).find((c) => c.name === 'dusk.mp4');
      const lost = {
        ...dusk,
        assetId: 'lost',
        name: 'holiday.mp4',
        transIn: null,
        effects: [],
        duration: 15,
      };
      session.store.commit([
        { op: 'settings', patch: { width: 320, height: 180 } },
        {
          op: 'addAsset',
          asset: { ...p.assets[dusk.assetId], id: 'lost', name: 'holiday.mp4', uploaded: false },
        },
        { op: 'addClip', clip: { ...lost, id: 'lost1', start: 360 } },
        { op: 'addClip', clip: { ...lost, id: 'lost2', start: 390 } },
      ]);
    });
    await markRange(page, { in: 350, out: 410 });
    await set(page, { dialog: 'export' });
    const warning = page.locator('.exp .callout--warn');
    await expect(warning).toContainText('Not everything can be exported.');
    await expect(warning.locator('.exp__problems li')).toHaveCount(1);
    await expect(warning).toContainText(
      '“holiday.mp4” is not on this device or the server, so it is missing from the export.',
    );
    await expect(warning.locator('.exp__place')).toHaveText(['00:00:12:00', '00:00:13:00']);
    await expect(exportButton(page)).toHaveText('Export anyway');

    // A timecode leads to its clip.
    await warning.locator('.exp__place').nth(1).click();
    await expect(page.locator('.exp')).toHaveCount(0);
    expect(
      await page.evaluate(() => {
        const { session, ui } = (window as any).tandem;
        return { selection: ui.getState().selection, frame: session.player.getFrame() };
      }),
    ).toEqual({ selection: ['lost2'], frame: 390 });

    // Exporting anyway says what is missing in the result, next to the file.
    await set(page, { dialog: 'export' });
    await expect(exportButton(page)).toHaveText('Export anyway');
    const download = page.waitForEvent('download');
    await exportButton(page).click();
    await download;
    const done = page.locator('.dialog');
    await expect(done).toContainText('Exported with gaps', { timeout: 100_000 });
    await expect(done.locator('.exp__problems')).toContainText('“holiday.mp4” is not on this device');
    await expect(done.locator('.exp__place')).toHaveText(['00:00:12:00', '00:00:13:00']);
    // Somebody deletes the clip while the list is still there: its place is shown, and nothing is selected.
    await page.evaluate(() =>
      (window as any).tandem.session.store.commit([{ op: 'removeClip', id: 'lost2' }], { undoable: false }),
    );
    await done.locator('.exp__place').nth(1).click();
    await expect(done).toHaveCount(0);
    expect(
      await page.evaluate(() => {
        const { session, ui } = (window as any).tandem;
        return { selection: ui.getState().selection, frame: session.player.getFrame() };
      }),
    ).toEqual({ selection: [], frame: 390 });

    // A range that needs nothing but what is there exports without a warning.
    await markRange(page, { in: 100, out: 110 });
    await set(page, { dialog: 'export' });
    await expect(page.locator('.exp')).toBeVisible();
    await probed(page);
    await expect(exportButton(page)).toHaveText('Export');
    const clean = page.waitForEvent('download');
    await exportButton(page).click();
    await clean;
    await expect(page.locator('.dialog')).toContainText('Export complete', { timeout: 100_000 });
    await expect(page.locator('.exp__problems')).toHaveCount(0);
  });

  test('a running export has one way out, and a failed one is shown as a failure', async ({ page }) => {
    await sample(page);
    await page.evaluate(() => {
      const { session, ui } = (window as any).tandem;
      session.store.commit([{ op: 'settings', patch: { width: 320, height: 180 } }]);
      ui.getState().set({ dialog: 'export' });
    });
    await expect(page.locator('.exp')).toBeVisible();
    await probed(page);
    const dialog = page.locator('.dialog');
    const close = dialog.getByRole('button', { name: 'Close' });
    await expect(close).toBeVisible();
    // The dialog scales in: its title row has its own height once that is over.
    await dialog.evaluate((el) => Promise.all(el.getAnimations().map((entrance) => entrance.finished)));
    const head = (await box(dialog.locator('.dialog__head'))).height;

    // The whole sample takes this renderer far longer than the checks below.
    await exportButton(page).click();
    const running = page.locator('.exp__run');
    await expect(running).toBeVisible();
    // "Cancel export" is the only button: none beside the title that would do nothing, and the
    // title stays where it was without it.
    await expect(dialog.getByRole('button')).toHaveText(['Cancel export']);
    expect((await box(dialog.locator('.dialog__head'))).height).toBe(head);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    await expect(running).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel export' }).click();
    await expect(dialog.locator('.exp__preset').first()).toBeVisible();
    await expect(close).toBeVisible();
    await expect(dialog.getByRole('alert')).toHaveCount(0);

    // An encoder that will not start is a failure, and looks like one: not like a warning.
    await page.evaluate(() => {
      (window as any).VideoEncoder = class {
        static isConfigSupported = () => Promise.resolve({ supported: true });
        constructor() {
          throw new Error('The video encoder could not be started.');
        }
      };
    });
    await exportButton(page).click();
    const failed = dialog.getByRole('alert');
    await expect(failed).toHaveText('Export failed. The video encoder could not be started.');
    await expect(failed).not.toHaveClass(/callout--warn/);
    await expect(failed.locator('svg')).toHaveCSS('color', await token(page, '--red'));
    // The settings are still there to be changed and tried again.
    await expect(exportButton(page)).toBeEnabled();
    await expect(close).toBeVisible();
  });
  test('an export of sound alone shows how far it is', async ({ page }) => {
    await newLocal(page);
    await page.evaluate(() => {
      const { session, cmd, ui } = (window as any).tandem;
      cmd.addSolid('#c04020');
      const solid = Object.values(session.store.get().clips)[0] as any;
      session.store.commit([{ op: 'updateClip', id: solid.id, patch: { duration: 360 } }]);
      ui.getState().set({ dialog: 'export' });
      // Twelve seconds, mixed four at a time: hold the last of them.
      const real = OfflineAudioContext.prototype.startRendering;
      const hold = new Promise<void>((go) => ((window as any).letGo = go));
      let mixed = 0;
      OfflineAudioContext.prototype.startRendering = async function () {
        if (++mixed === 3) await hold;
        return real.call(this);
      };
    });
    await expect(page.locator('.exp')).toBeVisible();
    await probed(page);
    await page.locator('.exp__preset', { hasText: 'Audio only' }).click();
    const download = page.waitForEvent('download');
    await exportButton(page).click();
    const bar = page.getByRole('progressbar', { name: 'Export progress' });
    await expect(bar).toHaveAttribute('aria-valuetext', '67%, mixing audio');
    await expect(page.locator('.exp__pct')).toHaveText('67%');
    await page.evaluate(() => (window as any).letGo());
    await download;
    await expect(page.getByText('Export complete')).toBeVisible();
  });

  test('the keyboard stays in the dialog from the first press to Done', async ({ page }) => {
    await newLocal(page);
    await page.evaluate(() => {
      const { session, cmd, ui } = (window as any).tandem;
      session.store.commit([{ op: 'settings', patch: { width: 320, height: 180 } }]);
      cmd.addSolid('#c04020');
      const solid = Object.values(session.store.get().clips)[0] as any;
      session.store.commit([{ op: 'updateClip', id: solid.id, patch: { duration: 12 } }]);
      ui.getState().set({ dialog: 'export' });
    });
    await expect(page.locator('.exp')).toBeVisible();
    await probed(page);
    const dialog = page.getByRole('dialog');
    const inside = () => dialog.evaluate((el) => el.contains(document.activeElement));
    // Hold the export in its first frames, to look at the dialog while it runs.
    await page.evaluate(() => {
      const Real = (window as any).VideoEncoder;
      const hold = new Promise<void>((go) => ((window as any).letGo = go));
      (window as any).VideoEncoder = class extends Real {
        async flush() {
          await hold;
          return super.flush();
        }
      };
    });
    const download = page.waitForEvent('download');
    await exportButton(page).focus();
    await page.keyboard.press('Enter');

    await expect(page.locator('.exp__run')).toBeVisible();
    // The button that was pressed is gone. The keyboard rests on the dialog, where a second Enter
    // or a Space cancels nothing, and Cancel is the next stop.
    expect(await inside()).toBe(true);
    await expect(dialog).toBeFocused();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    await expect(page.locator('.exp__run')).toBeVisible();
    const bar = dialog.getByRole('progressbar', { name: 'Export progress' });
    await expect(bar).toHaveAttribute('aria-valuemax', '100');
    await expect(bar).toHaveAttribute('aria-valuenow', /^\d+$/);
    await expect(bar).toHaveAttribute('aria-valuetext', /%, (preparing|rendering|writing file)$/);
    await page.keyboard.press('Tab');
    await expect(dialog.getByRole('button', { name: 'Cancel export' })).toBeFocused();

    await page.evaluate(() => (window as any).letGo());
    await download;
    await expect(page.getByText('Export complete')).toBeVisible({ timeout: 100_000 });
    // The result is announced, Done has the keyboard and says what was made, and Enter closes.
    const done = dialog.getByRole('button', { name: 'Done' });
    await expect(done).toBeFocused();
    await expect(dialog.getByRole('status')).toContainText('Untitled project.mp4');
    await expect(done).toHaveAccessibleDescription(/Untitled project\.mp4.*rendered in/);
    await page.keyboard.press('Enter');
    await expect(dialog).toHaveCount(0);
  });

  test('the key that cancels an export does not go on to start it again', async ({ page }) => {
    await newLocal(page);
    await page.evaluate(() => {
      const { session, cmd, ui } = (window as any).tandem;
      session.store.commit([{ op: 'settings', patch: { width: 320, height: 180 } }]);
      cmd.addSolid('#c04020');
      const solid = Object.values(session.store.get().clips)[0] as any;
      session.store.commit([{ op: 'updateClip', id: solid.id, patch: { duration: 12 } }]);
      ui.getState().set({ dialog: 'export' });
    });
    await expect(page.locator('.exp')).toBeVisible();
    await probed(page);
    const dialog = page.getByRole('dialog');
    // Hold the export in its first frames: stopping it then takes as long as the test says.
    await page.evaluate(() => {
      const Real = (window as any).VideoEncoder;
      const hold = new Promise<void>((go) => ((window as any).letGo = go));
      (window as any).VideoEncoder = class extends Real {
        async flush() {
          await hold;
          return super.flush();
        }
      };
    });
    await exportButton(page).focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('.exp__run')).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(dialog.getByRole('button', { name: 'Cancel export' })).toBeFocused();

    // Enter goes down on Cancel and stays down while the export winds up.
    await page.keyboard.down('Enter');
    await page.evaluate(() => (window as any).letGo());
    await expect(page.locator('.exp__presets')).toBeVisible({ timeout: 60_000 });
    // The keyboard is in the dialog and not on Export: neither the key that is still held nor an
    // impatient second press starts the render again.
    await expect(dialog).toBeFocused();
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    await expect(exportButton(page)).toHaveText('Export');
    await expect(page.locator('.exp__run')).toHaveCount(0);
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Shift+Tab');
    await expect(exportButton(page)).toBeFocused();

    // After a failure the next thing to do is to try again, and Export has the keyboard.
    await page.evaluate(() => {
      (window as any).VideoEncoder = class {
        static isConfigSupported = () => Promise.resolve({ supported: true });
        constructor() {
          throw new Error('No encoder to be had');
        }
      };
    });
    await page.keyboard.press('Enter');
    await expect(dialog.getByText('Export failed.')).toBeVisible({ timeout: 60_000 });
    await expect(exportButton(page)).toBeFocused();
  });

  test('Export keeps the keyboard while it looks at the media, and is not pressed twice', async ({
    page,
  }) => {
    const thrown: string[] = [];
    page.on('pageerror', (e) => thrown.push(e.message));
    let downloads = 0;
    page.on('download', () => downloads++);
    await newLocal(page);
    await importFixtures(page, ['green.png']);
    await page.evaluate(() => {
      const { session, cmd } = (window as any).tandem;
      session.store.commit([{ op: 'settings', patch: { width: 320, height: 180 } }]);
      cmd.addAsset(Object.values(session.store.get().assets)[0]);
    });
    await expect.poll(async () => (await clips(page)).length).toBe(1);
    // The look at the media asks for the still's file. That answer is held back, so Export is
    // pressed before the dialog knows what it would export, and has to look first.
    await page.evaluate(() => {
      const { session, ui } = (window as any).tandem;
      const still = Object.values(session.store.get().clips)[0] as any;
      session.store.commit([{ op: 'updateClip', id: still.id, patch: { duration: 12 } }]);
      const real = session.exportResolver.bind(session);
      const gate = new Promise<void>((go) => ((window as any).letGo = go));
      session.exportResolver = () => {
        const resolve = real();
        return async (id: string) => {
          await gate;
          return resolve(id);
        };
      };
      ui.getState().set({ dialog: 'export' });
    });
    await expect(page.locator('.exp')).toBeVisible();
    await probed(page);
    const button = exportButton(page);
    await button.focus();
    await page.keyboard.press('Enter');
    await expect(button).toHaveText('Checking media…');
    // It is at work on its own press and says so. Switched off instead, it would drop the keyboard
    // to the page.
    await expect(button).toBeFocused();
    await expect(button).toHaveAttribute('aria-busy', 'true');
    await expect(button).toHaveAttribute('aria-disabled', 'true');
    // Pressed again while it looks, by either key, it starts nothing more.
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    await expect(button).toHaveText('Checking media…');
    await expect(button).toBeFocused();

    await page.evaluate(() => (window as any).letGo());
    await expect(page.getByText('Export complete')).toBeVisible({ timeout: 100_000 });
    expect(downloads).toBe(1);
    expect(thrown).toEqual([]);
  });

  /**
   * A local project of one small solid clip, `frames` long, with the export dialog open on it.
   * `project` is what its settings have besides the small size.
   */
  async function smallExport(
    page: Page,
    frames: number,
    project: Record<string, unknown> = {},
  ): Promise<void> {
    await newLocal(page);
    await page.evaluate(
      ({ frames, project }) => {
        const { session, cmd, ui } = (window as any).tandem;
        session.store.commit([{ op: 'settings', patch: { ...project, width: 320, height: 180 } }]);
        cmd.addSolid('#c04020');
        const solid = Object.values(session.store.get().clips)[0] as any;
        session.store.commit([{ op: 'updateClip', id: solid.id, patch: { duration: frames } }]);
        ui.getState().set({ dialog: 'export' });
      },
      { frames, project },
    );
    await expect(page.locator('.exp')).toBeVisible();
    await probed(page);
  }

  test('settings the encoder will not take are said before anything is written', async ({ page }) => {
    await smallExport(page, 12);
    const dialog = page.getByRole('dialog');
    const refused = dialog.locator('.exp__refused');
    const bitrate = dialog.getByRole('textbox', { name: 'Bitrate', exact: true });
    const started = async () =>
      (await page.locator('.exp__run').count()) + (await page.locator('.exp__failed').count());
    await expect(codec(page)).toHaveText(/H\.264/);
    await expect(refused).toHaveCount(0);

    // The field takes more than the software H.264 encoder does at this size. The dialog names
    // the ceiling for this codec and size, and does not offer the export.
    await enter(bitrate, '400');
    await expect(refused).toHaveText(
      /^H\.264 \(AVC\) at 320×180 takes at most [\d.]+ Mbps in this browser\. Lower the bitrate, or choose another codec\.$/,
    );
    await expect(dialog.getByRole('alert')).toHaveText(/takes at most/);
    await expect(exportButton(page)).toBeDisabled();
    // The ceiling is one: at it the export is offered again, a step above it is not.
    const limit = Number(/at most ([\d.]+) Mbps/.exec(await refused.innerText())![1]);
    expect(limit).toBeGreaterThanOrEqual(100);
    expect(limit).toBeLessThan(400);
    await enter(bitrate, (limit + 0.1).toFixed(1));
    await expect(bitrate).toHaveValue((limit + 0.1).toFixed(1));
    await expect(refused).toHaveText(new RegExp(`at most ${limit} Mbps`));
    await enter(bitrate, String(limit));
    await expect(refused).toHaveCount(0);
    await expect(exportButton(page)).toBeEnabled();

    // Typed and not applied, with Export pressed straight away: the press applies the number, and
    // the answer to it comes before anything is started.
    await bitrate.click();
    await bitrate.press('Control+a');
    await bitrate.pressSequentially('400');
    const button = await box(exportButton(page));
    await page.mouse.click(button.x + button.width / 2, button.y + button.height / 2);
    await expect(refused).toBeVisible();
    await expect(exportButton(page)).toBeDisabled();
    expect(await started()).toBe(0);

    // A kind of encoder this browser does not have for the codec is said the same way.
    await enter(bitrate, '8');
    await expect(refused).toHaveCount(0);
    await page.evaluate(() => {
      const real = VideoEncoder.isConfigSupported.bind(VideoEncoder);
      VideoEncoder.isConfigSupported = (config) =>
        config.hardwareAcceleration === 'prefer-hardware'
          ? Promise.resolve({ supported: false, config })
          : real(config);
    });
    const acceleration = dialog.locator('.row', { hasText: 'Acceleration' }).locator('.select');
    await acceleration.click();
    await page.getByRole('option', { name: 'Prefer GPU encoder' }).click();
    await expect(refused).toHaveText(
      'This browser has no GPU encoder for H.264 (AVC) at 320×180. Set Acceleration to Automatic.',
    );
    await expect(exportButton(page)).toBeDisabled();
    await acceleration.click();
    await page.getByRole('option', { name: 'Automatic' }).click();
    await expect(refused).toHaveCount(0);
    expect(await started()).toBe(0);

    // Export pressed twice while the answer for a number just typed is still out: one export is
    // started, and Cancel stops all there is of it. What the encoder is asked is kept back to see
    // that: the dialog's question until both presses are in, and then the question every export
    // puts at its first frame, where it is neither over nor past stopping when Cancel is pressed.
    const downloads: string[] = [];
    page.on('download', (file) => downloads.push(file.suggestedFilename()));
    await page.evaluate(() => {
      const real = VideoEncoder.isConfigSupported.bind(VideoEncoder);
      const asking = ((window as any).asking = {
        kept: 0,
        until: Promise.resolve(),
        letGo: () => {},
        /** Answer what has been kept back, and keep back what is asked from now on. */
        keepNext() {
          const letGo = asking.letGo;
          asking.kept = 0;
          asking.until = new Promise<void>((go) => (asking.letGo = go));
          letGo();
        },
      });
      asking.keepNext();
      VideoEncoder.isConfigSupported = async (config) => {
        asking.kept++;
        await asking.until;
        return real(config);
      };
    });
    const kept = (): Promise<number> => page.evaluate(() => (window as any).asking.kept);
    await bitrate.click();
    await bitrate.press('Control+a');
    await bitrate.pressSequentially('7.3');
    const twice = await box(exportButton(page));
    await page.mouse.click(twice.x + twice.width / 2, twice.y + twice.height / 2);
    await page.mouse.click(twice.x + twice.width / 2, twice.y + twice.height / 2);
    // The dialog's question is the one that is out, and nothing was started without its answer.
    expect(await kept()).toBe(1);
    expect(await started()).toBe(0);
    await page.evaluate(() => (window as any).asking.keepNext());
    await expect(page.locator('.exp__run')).toBeVisible();
    // One export has come to its first frame: a second one would be asking beside it.
    await expect.poll(kept).toBe(1);
    await dialog.getByRole('button', { name: 'Cancel export' }).click();
    await page.evaluate(() => (window as any).asking.letGo());
    await expect(page.locator('.exp__presets')).toBeVisible({ timeout: 60_000 });
    await expect(bitrate).toHaveValue('7.3');

    // A bitrate that is not a whole number of bits once multiplied out is exported like any other.
    // Its file is the only one there is: nothing of the cancelled export was left running to
    // write one of its own.
    await enter(bitrate, '4.1');
    const download = page.waitForEvent('download');
    await exportButton(page).click();
    await download;
    await expect(page.getByText('Export complete')).toBeVisible({ timeout: 100_000 });
    expect(downloads).toEqual(['Untitled project.mp4']);
  });

  test('a save prompt that fails is said with its reason, and the export is downloaded instead', async ({
    page,
  }) => {
    await smallExport(page, 90);
    const dialog = page.getByRole('dialog');
    const said = toast(page, 'cannot be written straight to a file');
    // Three seconds at this bitrate are estimated above the size up to which an export is built
    // in memory without asking.
    await enter(dialog.getByRole('textbox', { name: 'Bitrate', exact: true }), '200');
    await expect
      .poll(async () => Number(/≈ ([\d.]+) MB/.exec(await page.locator('.exp__est').innerText())?.[1]))
      .toBeGreaterThan(64);
    const prompt = (fails: string): Promise<void> =>
      page.evaluate((fails) => {
        (window as any).showSaveFilePicker = () =>
          Promise.reject(new DOMException('No prompt can be shown here.', fails));
      }, fails);

    // Closed by the person, the prompt is "not now": nothing starts, and there is nothing to say.
    await prompt('AbortError');
    await exportButton(page).click();
    await page.waitForTimeout(300);
    await expect(page.locator('.exp__run')).toHaveCount(0);
    await expect(said).toHaveCount(0);

    // Refused by the browser, it is no reason to lose the export, and no secret either.
    await prompt('SecurityError');
    await exportButton(page).click();
    await expect(page.locator('.exp__run')).toBeVisible();
    await expect(said).toHaveText(
      'This export cannot be written straight to a file, so it will be downloaded when it is done. The browser’s reason: No prompt can be shown here.',
    );
    await dialog.getByRole('button', { name: 'Cancel export' }).click();
    await expect(page.locator('.exp__presets')).toBeVisible({ timeout: 60_000 });
  });

  test('Cancel pressed when every frame is drawn still cancels, and nothing is downloaded', async ({
    page,
  }) => {
    await smallExport(page, 12);
    const dialog = page.getByRole('dialog');
    const downloads: string[] = [];
    page.on('download', (file) => downloads.push(file.suggestedFilename()));
    // The encoder is flushed once the last frame has gone to it: the export is held there, where
    // the file is being finished and there is nothing left to draw.
    await page.evaluate(() => {
      const Real = (window as any).VideoEncoder;
      const held = ((window as any).held = { flushes: 0, letGo: () => {} });
      const hold = new Promise<void>((go) => (held.letGo = go));
      (window as any).VideoEncoder = class extends Real {
        async flush() {
          held.flushes++;
          await hold;
          return super.flush();
        }
      };
    });
    await exportButton(page).click();
    await expect
      .poll(() => page.evaluate(() => (window as any).held.flushes), { timeout: 60_000 })
      .toBeGreaterThan(0);
    await expect(dialog.locator('.exp__run .kv dd').first()).toHaveText('Writing file');

    // Cancel is offered there as before, and is no less a cancel: the settings come back, and
    // neither a file nor word of one follows.
    await dialog.getByRole('button', { name: 'Cancel export' }).click();
    await page.evaluate(() => (window as any).held.letGo());
    await expect(page.locator('.exp__presets')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText('Export complete')).toHaveCount(0);
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    expect(downloads).toEqual([]);

    // The export after it makes the only file there is.
    const download = page.waitForEvent('download');
    await exportButton(page).click();
    await download;
    await expect(page.getByText('Export complete')).toBeVisible({ timeout: 100_000 });
    expect(downloads).toEqual(['Untitled project.mp4']);
  });

  test('an export ends with its dialog when the project is left, and no file follows', async ({ page }) => {
    await smallExport(page, 12);
    const downloads: string[] = [];
    page.on('download', (file) => downloads.push(file.suggestedFilename()));
    const finished: string[] = [];
    page.on('console', (message) => {
      if (message.text().includes('[export] finished')) finished.push(message.text());
    });
    // Held where its encoder is flushed, and seen to let go of the encoder: that is the last an
    // export does before it hands its file over, or does not.
    await page.evaluate(() => {
      const Real = (window as any).VideoEncoder;
      const held = ((window as any).held = { flushes: 0, closed: 0, letGo: () => {} });
      const hold = new Promise<void>((go) => (held.letGo = go));
      (window as any).VideoEncoder = class extends Real {
        async flush() {
          held.flushes++;
          await hold;
          return super.flush();
        }
        close() {
          held.closed++;
          super.close();
        }
      };
    });
    await exportButton(page).click();
    await expect
      .poll(() => page.evaluate(() => (window as any).held.flushes), { timeout: 60_000 })
      .toBeGreaterThan(0);

    // Back in the browser leaves the project once the person has said that the export may end, and
    // the dialog goes with it.
    await page.goBack();
    await page
      .getByRole('dialog', { name: 'Stop the export?' })
      .getByRole('button', { name: 'Stop and leave' })
      .click();
    await expect(page.locator('.home__hero')).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.evaluate(() => (window as any).held.letGo());
    await expect.poll(() => page.evaluate(() => (window as any).held.closed)).toBeGreaterThan(0);
    // An export that went on would download its file in the turn after the encoder is closed.
    await page.waitForTimeout(1000);
    expect(downloads).toEqual([]);
    expect(finished).toEqual([]);
  });

  test('a 10-bit export is asked about under its own codec string, before the save prompt', async ({
    page,
  }) => {
    // Three seconds: at the bitrates below the export is estimated above the size up to which it
    // is built in memory, so one that started would ask where to save first.
    await smallExport(page, 90, { colorMode: 'hdr-pq', toneMap: 'bt2390' });
    const dialog = page.getByRole('dialog');
    const refused = dialog.locator('.exp__refused');
    const bitrate = dialog.getByRole('textbox', { name: 'Bitrate', exact: true });
    const started = async () =>
      (await page.locator('.exp__run').count()) + (await page.locator('.exp__failed').count());
    await expect(range(page)).toContainText('HDR10');
    if ((await codec(page).innerText()).includes('No encoder')) {
      // A browser with no 10-bit encoder for MP4 at all has nothing to be asked about: that is
      // what stands in the way there, and what the dialog names.
      await expect(codec(page)).toHaveText('No encoder available for this format in 10-bit');
      await expect(exportButton(page)).toBeDisabled();
      await expect(refused).toHaveCount(0);
      return;
    }
    await expect(codec(page)).toHaveText(/HEVC|VP9|AV1/);
    await expect(refused).toHaveCount(0);
    await expect(exportButton(page)).toBeEnabled();

    // An encoder that takes a 10-bit picture up to 200 Mbps and has no GPU version for one, and a
    // save prompt that notes it was shown and is closed again. An 8-bit picture is not affected,
    // so a question put under an 8-bit codec string would find nothing to say.
    await page.evaluate(() => {
      const real = VideoEncoder.isConfigSupported.bind(VideoEncoder);
      VideoEncoder.isConfigSupported = (config) =>
        /^vp09\.02\.|^av01\.0\.\d\dM\.10\.|^hvc1\.2\./.test(config.codec)
          ? Promise.resolve({
              supported: (config.bitrate ?? 0) <= 200e6 && config.hardwareAcceleration !== 'prefer-hardware',
              config,
            })
          : real(config);
      (window as any).prompts = 0;
      (window as any).showSaveFilePicker = () => {
        (window as any).prompts++;
        return Promise.reject(new DOMException('Closed.', 'AbortError'));
      };
    });
    const prompts = (): Promise<number> => page.evaluate(() => (window as any).prompts);

    // Typed and not applied, with Export pressed straight away: the ceiling is named for the
    // 10-bit picture, and neither the export nor the question where to save it has begun.
    await bitrate.click();
    await bitrate.press('Control+a');
    await bitrate.pressSequentially('400');
    const button = await box(exportButton(page));
    await page.mouse.click(button.x + button.width / 2, button.y + button.height / 2);
    await expect(refused).toHaveText(
      /^10-bit (H\.265 \(HEVC\)|VP9|AV1) at 320×180 takes at most 200 Mbps in this browser\. Lower the bitrate, or choose another codec\.$/,
    );
    await expect(exportButton(page)).toBeDisabled();
    expect(await started()).toBe(0);
    expect(await prompts()).toBe(0);

    // The kind of encoder is found to be in the way the same.
    await enter(bitrate, '200');
    await expect(refused).toHaveCount(0);
    const acceleration = dialog.locator('.row', { hasText: 'Acceleration' }).locator('.select');
    await acceleration.click();
    await page.getByRole('option', { name: 'Prefer GPU encoder' }).click();
    await expect(refused).toHaveText(
      /^This browser has no GPU encoder for 10-bit (H\.265 \(HEVC\)|VP9|AV1) at 320×180\. Set Acceleration to Automatic\.$/,
    );
    await expect(exportButton(page)).toBeDisabled();
    await acceleration.click();
    await page.getByRole('option', { name: 'Automatic' }).click();
    await expect(refused).toHaveCount(0);
    expect(await prompts()).toBe(0);

    // At the ceiling the export is offered, and pressing it gets as far as the save prompt.
    await exportButton(page).click();
    await expect.poll(prompts).toBe(1);
    expect(await started()).toBe(0);
  });

  /** Export through the dialog as it opens: the file that comes of it, in base 64. */
  async function downloaded(page: Page): Promise<string> {
    await set(page, { dialog: 'export' });
    await expect(page.locator('.exp')).toBeVisible();
    await probed(page);
    await expect(exportButton(page)).toHaveText('Export');
    const download = page.waitForEvent('download');
    await exportButton(page).click();
    const file = readFileSync(await (await download).path()).toString('base64');
    await expect(page.locator('.dialog')).toContainText(/Export complete|Exported with gaps/, {
      timeout: 100_000,
    });
    return file;
  }

  /**
   * How far the sound of the export `other` lies from that of `one`, both in base 64: the offset
   * (in samples at 48 kHz) at which they match best, within a tenth of a second, and the largest
   * difference there; and the loudest sample of `one`.
   */
  const apart = (page: Page, one: string, other: string) =>
    page.evaluate(
      async ([one, other]) => {
        const rate = 48000;
        const sound = async (file: string) => {
          const bytes = Uint8Array.from(atob(file), (c) => c.charCodeAt(0));
          return (await new OfflineAudioContext(2, 1, rate).decodeAudioData(bytes.buffer)).getChannelData(0);
        };
        const [a, b] = [await sound(one), await sound(other)];
        const n = Math.min(a.length, b.length);
        const reach = rate / 10;
        let offset = 0;
        let best = -Infinity;
        for (let lag = -reach; lag <= reach; lag++) {
          let sum = 0;
          for (let i = reach; i < n - reach; i += 7) sum += a[i] * b[i + lag];
          if (sum > best) [best, offset] = [sum, lag];
        }
        let most = 0;
        for (let i = reach; i < n - reach; i++) most = Math.max(most, Math.abs(a[i] - b[i + offset]));
        return { offset, most, loudest: a.reduce((m, v) => Math.max(m, Math.abs(v)), 0) };
      },
      [one, other],
    );

  /**
   * Export through the dialog as it opens, and measure the sound of the file that comes of it: on
   * the right the pitch of the tone and where it falls silent, on the left the pitch of the sweep
   * a second and four seconds in, which says where on the timeline it is.
   */
  async function exported(page: Page) {
    const file = await downloaded(page);
    return page.evaluate(async (file) => {
      const rate = 48000;
      const bytes = Uint8Array.from(atob(file), (c) => c.charCodeAt(0));
      const sound = await new OfflineAudioContext(2, 1, rate).decodeAudioData(bytes.buffer);
      const [left, right] = [sound.getChannelData(0), sound.getChannelData(1)];
      /** Upward zero crossings a second between `from` and `to` (seconds). */
      const pitch = (x: Float32Array, from: number, to: number): number => {
        const crossings: number[] = [];
        for (let i = Math.round(from * rate) + 1; i < to * rate; i++)
          if (x[i - 1] < 0 && x[i] >= 0) crossings.push(i - 1 + x[i - 1] / (x[i - 1] - x[i]));
        return ((crossings.length - 1) * rate) / (crossings[crossings.length - 1] - crossings[0]);
      };
      /** Stretches of a twentieth of a second or more in which `x` stays under 0.03. */
      const silent: number[][] = [];
      let start = -1;
      for (let i = 0; i <= right.length; i++) {
        if (i < right.length && Math.abs(right[i]) < 0.03) {
          if (start < 0) start = i;
        } else {
          if (start >= 0 && i - start >= rate / 20) silent.push([start / rate, i / rate]);
          start = -1;
        }
      }
      return {
        seconds: sound.length / rate,
        loudest: left.reduce((most, v) => Math.max(most, Math.abs(v)), 0),
        tone: right.length > 3 * rate ? pitch(right, 0.5, 2.4) : 0,
        // Without what a codec leaves quiet at the very start and end of a file.
        silent: silent.filter(([from, to]) => from > 0.1 && to < sound.length / rate - 0.1),
        sweep: [pitch(left, 0.95, 1.05), pitch(left, 3.95, 4.05)],
      };
    }, file);
  }

  /** What `exported` measures in an export that has the file's sound where it belongs. */
  function expectSoundInPlace(sound: Awaited<ReturnType<typeof exported>>): void {
    expect(sound.seconds).toBeGreaterThan(5.9);
    expect(sound.loudest).toBeGreaterThan(0.3);
    expect(Math.abs(sound.tone - 440)).toBeLessThan(0.5);
    // Silent from 2.5 s to 2.6 s, give or take what two lossy codecs smear.
    expect(sound.silent).toHaveLength(1);
    expect(Math.abs(sound.silent[0][0] - 2.5)).toBeLessThan(0.02);
    expect(Math.abs(sound.silent[0][1] - 2.6)).toBeLessThan(0.02);
    // The sweep rises by 200 Hz a second from 300 Hz: 2 Hz out is a hundredth of a second out.
    expect(Math.abs(sound.sweep[0] - 500)).toBeLessThan(3);
    expect(Math.abs(sound.sweep[1] - 1100)).toBeLessThan(3);
  }

  // `stereo-441.mp4`: see where `e2e/engine-media.spec.ts` describes how it was made.
  test('a recording with stereo AAC at 44.1 kHz is drawn, heard and exported with its sound in place', async ({
    page,
  }) => {
    const { assetId, sound } = await recording(page);
    expect(await waveform(page, assetId)).toBeGreaterThan(0.3);
    await expect(sound.locator('.clip__chip')).toHaveCount(0);
    expect(await played(page)).toBeGreaterThan(0.05);
    expectSoundInPlace(await exported(page));
    await expect(page.locator('.dialog')).toContainText('Export complete');
    await expect(page.locator('.exp__problems')).toHaveCount(0);
  });

  test('sound the WebCodecs decoder fails on is drawn, heard and exported through the browser’s own decoder', async ({
    page,
  }) => {
    const warned: string[] = [];
    page.on('console', (m) => {
      if (m.type() === 'warning' && m.text().startsWith('[audio]')) warned.push(m.text().split('\n')[0]);
    });
    await failingSoundDecoders(page, false);
    const { assetId, sound } = await recording(page);
    expect(await waveform(page, assetId)).toBeGreaterThan(0.3);
    await expect(sound.locator('.clip__chip')).toHaveCount(0);
    await expect(sound).toHaveAttribute('aria-label', 'stereo-441.mp4, A1, 0:00.00 to 0:06.00');
    expect(await played(page)).toBeGreaterThan(0.05);
    expectSoundInPlace(await exported(page));
    await expect(page.locator('.dialog')).toContainText('Export complete');
    await expect(page.locator('.exp__problems')).toHaveCount(0);
    // The console says which decoder the file is on, and what the other one said: once.
    expect(warned.filter((line) => line.includes('own decoder instead'))).toEqual([
      `[audio] ${assetId}: the WebCodecs decoder failed (EncodingError: Decoding error.); its sound is decoded by the browser’s own decoder instead`,
    ]);
  });

  // `mono-2205.mp4`: see where `e2e/engine-media.spec.ts` describes how it was made.
  for (const [what, file, rate, both] of [
    ['AAC-LC at 22.05 kHz in mono', 'mono-2205.mp4', 22050, false],
    ['AAC-LC at 44.1 kHz in stereo, as MP4', 'stereo-441.mp4', 44100, 'adts'],
  ] as const)
    test(`sound the WebCodecs decoder fails on, ${what}, is drawn, heard and exported by the browser’s own decoder as by the WebCodecs one`, async ({
      page,
    }) => {
      // What the export is with the decoders as they are, in a page of its own.
      const plain = await page.context().newPage();
      const ordinary = await recording(plain, file);
      expect(await waveform(plain, ordinary.assetId)).toBeGreaterThan(0.3);
      const expected = await downloaded(plain);
      await plain.close();

      const warned: string[] = [];
      page.on('console', (m) => {
        if (m.type() === 'warning' && m.text().startsWith('[audio]')) warned.push(m.text().split('\n')[0]);
      });
      await failingSoundDecoders(page, both, null, rate);
      const { assetId, sound } = await recording(page, file);
      expect(await waveform(page, assetId)).toBeGreaterThan(0.3);
      await expect(sound.locator('.clip__chip')).toHaveCount(0);
      await expect(sound).toHaveAttribute('aria-label', `${file}, A1, 0:00.00 to 0:06.00`);
      expect(await played(page)).toBeGreaterThan(0.05);
      const got = await downloaded(page);
      await expect(page.locator('.dialog')).toContainText('Export complete');
      await expect(page.locator('.exp__problems')).toHaveCount(0);
      // The same sound in the same place: what one decoder gives the other gives, to the sample.
      const { offset, most, loudest } = await apart(page, expected, got);
      expect(loudest).toBeGreaterThan(0.3);
      expect(offset).toBe(0);
      expect(most).toBeLessThan(1e-4);
      expect(warned.filter((line) => line.includes('own decoder instead'))).toEqual([
        `[audio] ${assetId}: the WebCodecs decoder failed (EncodingError: Decoding error.); its sound is decoded by the browser’s own decoder instead`,
      ]);
    });

  test('Normalise loudness measures a file the WebCodecs decoder fails on by the decoder it plays through', async ({
    page,
  }) => {
    /** What Normalise loudness makes of the volume of the recording's sound clip. */
    const normalised = async (page: Page): Promise<number> => {
      const { assetId } = await recording(page);
      await waveform(page, assetId);
      const volume = () =>
        page.evaluate(() => {
          const { session } = (window as any).tandem;
          const sound = (Object.values(session.store.get().clips) as any[]).find((c) => c.type === 'audio');
          return { id: sound.id as string, volume: sound.volume as number };
        });
      const before = await volume();
      expect(before.volume).toBe(0);
      await select(page, [before.id]);
      await page.evaluate(() => (window as any).tandem.cmd.normalizeLoudness());
      await expect(toast(page, 'Normalised the clip to -14 LUFS.')).toBeVisible();
      return (await volume()).volume;
    };
    const plain = await normalised(page);
    // The tone and the sweep of the file are well above the target: the clip is turned down.
    expect(plain).toBeLessThan(-3);
    expect(plain).toBeGreaterThan(-7);

    // The same file in a page whose WebCodecs decoder gives nothing of it: measured all the same,
    // and to the same level.
    const other = await page.context().newPage();
    await failingSoundDecoders(other, false);
    const fallen = await normalised(other);
    expect(Math.abs(fallen - plain)).toBeLessThanOrEqual(0.1);
    await other.close();
  });

  test('a clip whose sound no decoder gives says so, and its export says what the decoder said', async ({
    page,
  }) => {
    await failingSoundDecoders(page, true);
    const { assetId, sound } = await recording(page);
    // Its waveform is flat, and the clip, the inspector and the card in the pool say why.
    expect(await waveform(page, assetId)).toBe(0);
    await expect(sound.locator('.clip__chip')).toHaveText('Unsupported');
    await expect(sound).toHaveAttribute('aria-label', /, cannot be decoded in this browser$/);
    await sound.click();
    const said = inspector(page).locator('.insp__trouble');
    await expect(said).toContainText('This browser cannot decode the sound of this file (mp4a.40.2)');
    await expect(said.locator('.insp__cause')).toHaveText('Cause: EncodingError: Decoding error.');
    expect(await played(page)).toBe(0);
    // Played, the clip says the same and nothing more: sound of which nothing decodes is the
    // matter of the file, and is not also put down to the clip as sound it lost while playing.
    await expect(sound.locator('.clip__chip')).toHaveText('Unsupported');
    await expect(sound).toHaveAttribute('aria-label', /, cannot be decoded in this browser$/);
    await expect(said).toHaveCount(1);

    const heard = await exported(page);
    expect(heard.loudest).toBeLessThan(1e-4);
    const done = page.locator('.dialog');
    await expect(done).toContainText('Exported with gaps');
    await expect(done.locator('.exp__problems li')).toHaveCount(1);
    await expect(done.locator('.exp__problems li > span').first()).toHaveText(
      'The audio in “stereo-441.mp4” could not be decoded, so it is missing from the export.',
    );
    // Under the sentence, what the decoder said: small, and text that can be selected and copied.
    const cause = done.locator('.exp__cause');
    await expect(cause).toHaveText('Cause: EncodingError: Decoding error.');
    expect(
      await cause.evaluate((el) => {
        const sentence = el.previousElementSibling!;
        return {
          select: getComputedStyle(el).userSelect,
          smaller:
            parseFloat(getComputedStyle(el).fontSize) < parseFloat(getComputedStyle(sentence).fontSize),
          below: el.getBoundingClientRect().top >= sentence.getBoundingClientRect().bottom,
        };
      }),
    ).toEqual({ select: 'text', smaller: true, below: true });
    await expect(done.locator('.exp__place')).toHaveText(['00:00:00:00']);
  });

  test('a file whose decoder gives what lies in front of its sound and none of the sound is one this browser cannot decode the sound of', async ({
    page,
  }) => {
    // From 0 on every chunk fails, after the packet of priming in front of it has come out, and
    // no other decoder stands in.
    await failingSoundDecoders(page, true, { from: 0 });
    const { assetId, sound } = await recording(page);
    const said = inspector(page).locator('.insp__trouble');
    /** What the clip, the inspector and the media pool say of the file. */
    const unsupported = async () => {
      await expect(sound.locator('.clip__chip')).toHaveText(['Unsupported']);
      await expect(sound).toHaveAttribute('aria-label', /, cannot be decoded in this browser$/);
      await sound.click();
      await expect(said).toHaveCount(1);
      await expect(said).toContainText('This browser cannot decode the sound of this file (mp4a.40.2)');
      await expect(said.locator('.insp__cause')).toHaveText('Cause: EncodingError: Decoding error.');
      await expect(page.locator('[data-sound-lost]')).toHaveCount(0);
    };
    expect(await waveform(page, assetId)).toBe(0);
    await unsupported();
    // Played from the start: not a stretch of the clip at 00:00:00:00, nor its sound stopping.
    expect(await played(page)).toBe(0);
    await unsupported();
    await expect(page.locator('.clip__chip', { hasText: /Sound gap|Sound stops/ })).toHaveCount(0);

    const done = page.locator('.dialog');
    expect((await exported(page)).loudest).toBeLessThan(1e-4);
    await expect(done).toContainText('Exported with gaps');
    await expect(done.locator('.exp__problems li')).toHaveCount(1);
    await expect(done.locator('.exp__problems li > span').first()).toHaveText(
      'The audio in “stereo-441.mp4” could not be decoded, so it is missing from the export.',
    );
    await expect(done.locator('.exp__cause')).toHaveText('Cause: EncodingError: Decoding error.');
  });
});

test.describe('sound that decodes in part', () => {
  /** Everything the preview's mixer tells the session from now on is also kept in `window.heard`. */
  const listen = (page: Page): Promise<void> =>
    page.evaluate(() => {
      const { thumbs } = (window as any).tandem.session;
      const heard = thumbs.heard.bind(thumbs);
      (window as any).heard = [];
      thumbs.heard = (problem: unknown, project: unknown) => {
        (window as any).heard.push(problem);
        heard(problem, project);
      };
    });
  const heard = (page: Page): Promise<any[]> => page.evaluate(() => (window as any).heard);
  const frame = (page: Page): Promise<number> =>
    page.evaluate(() => (window as any).tandem.session.player.getFrame());

  /**
   * Play from `from` until the playhead has passed `past`, and stop there. With `seen`, not before that
   * holds as well: on a busy machine a decoder can take longer over its answer than the play does.
   */
  async function playOver(
    page: Page,
    from: number,
    past: number,
    seen?: () => Promise<boolean>,
  ): Promise<void> {
    await page.evaluate((from) => {
      const { player } = (window as any).tandem.session;
      player.seek(from);
      player.play();
    }, from);
    await expect.poll(() => frame(page), { timeout: 30_000, intervals: [50] }).toBeGreaterThan(past);
    if (seen) await expect.poll(seen, { timeout: 30_000, intervals: [50] }).toBe(true);
    await page.evaluate(() => (window as any).tandem.session.player.pause());
  }

  test('a clip that plays without a stretch of its sound says so where it lies: once, however often it is played, and until its file is read anew', async ({
    page,
  }) => {
    // Packet 60 of the file, at 1.37 s, and no other decoder to turn to.
    await failingSoundDecoders(page, true, { from: 1_369_000, to: 1_371_000 });
    const { assetId, sound } = await recording(page);
    await listen(page);
    const mark = sound.locator('.clip__chip');
    const said = inspector(page).locator('.insp__trouble');
    // All but a twentieth of a second of the file decodes: it is drawn, it is not “Unsupported”,
    // and nothing is said of the clip before the preview has played it.
    expect(await waveform(page, assetId)).toBeGreaterThan(0.3);
    await expect(mark).toHaveCount(0);
    await expect(sound).toHaveAttribute('aria-label', 'stereo-441.mp4, A1, 0:00.00 to 0:06.00');

    // Looped over a range that ends in the packet before the bad one, the clip plays all it has
    // to play there: the decoder reads a little ahead and fails behind the range, which costs
    // nothing.
    await seek(page, 40);
    await page.evaluate(() => {
      const { cmd, session } = (window as any).tandem;
      cmd.markOut();
      cmd.toggleLoop();
      session.player.seek(0);
      session.player.play();
    });
    await expect.poll(() => frame(page), { timeout: 30_000, intervals: [50] }).toBeGreaterThan(30);
    await expect.poll(() => frame(page), { timeout: 30_000, intervals: [50] }).toBeLessThan(10);
    await expect.poll(() => frame(page), { timeout: 30_000, intervals: [50] }).toBeGreaterThan(30);
    await page.evaluate(() => {
      const { cmd, session } = (window as any).tandem;
      session.player.pause();
      cmd.toggleLoop();
      cmd.clearRange();
    });
    expect(await heard(page)).toEqual([]);
    await expect(mark).toHaveCount(0);

    // Played: a warning on the clip, as an overlap is one, and the same in its read-out.
    await playOver(page, 0, 50);
    await expect(mark).toHaveText('Sound gap');
    await expect(mark).toHaveClass(/clip__chip--warn/);
    await expect(sound).toHaveAttribute(
      'aria-label',
      'stereo-441.mp4, A1, 0:00.00 to 0:06.00, a stretch of its sound from 0:01.11 could not be decoded',
    );
    // The picture of the same file decodes, and says nothing.
    await expect(page.locator('.clip[aria-label*=", V1,"] .clip__chip')).toHaveCount(0);

    // The inspector says it in a sentence, and under it where and why: smaller, and as text that
    // can be selected and copied.
    await sound.click();
    await expect(said).toHaveCount(1);
    await expect(said).toContainText(
      'A stretch of the sound of this clip could not be decoded and is silent.',
    );
    const details = said.locator('.insp__cause');
    await expect(details).toHaveText(['At 00:00:01:11', 'Cause: EncodingError: Decoding error.']);
    expect(
      await details.last().evaluate((el) => {
        const line = el.closest('.insp__trouble')!;
        return {
          select: getComputedStyle(el).userSelect,
          smaller: parseFloat(getComputedStyle(el).fontSize) < parseFloat(getComputedStyle(line).fontSize),
          below: el.getBoundingClientRect().top > line.getBoundingClientRect().top + 10,
        };
      }),
    ).toEqual({ select: 'text', smaller: true, below: true });

    // Played twice more, the mixer says it twice more, and it is still said once.
    await playOver(page, 0, 50);
    await playOver(page, 20, 50);
    const told = await heard(page);
    expect(told.length).toBeGreaterThanOrEqual(3);
    expect(new Set(told.map((problem) => `${problem.reason} ${problem.lost}`))).toEqual(
      new Set(['decode-error stretch']),
    );
    await expect(mark).toHaveCount(1);
    await expect(said).toHaveCount(1);
    await expect(details).toHaveCount(2);

    // The place takes the playhead there, and goes with the clip when the clip is moved.
    await said.getByRole('button', { name: 'Move the playhead to 00:00:01:11' }).click();
    expect(await frame(page)).toBe(41);
    await page.evaluate(() => {
      const { store } = (window as any).tandem.session;
      const moved = (Object.values(store.get().clips) as any[]).map((c) => ({
        op: 'updateClip',
        id: c.id,
        patch: { start: c.start + 30 },
      }));
      store.commit(moved);
    });
    await expect(details.first()).toHaveText('At 00:00:02:11');
    await expect(sound).toHaveAttribute(
      'aria-label',
      'stereo-441.mp4, A1, 0:01.00 to 0:07.00, a stretch of its sound from 0:02.11 could not be decoded',
    );
    // Cut short before the place, the clip no longer plays it, and no longer says it.
    await page.evaluate(() => {
      const { store } = (window as any).tandem.session;
      const cut = (Object.values(store.get().clips) as any[]).map((c) => ({
        op: 'updateClip',
        id: c.id,
        patch: { duration: 30 },
      }));
      store.commit(cut);
    });
    await expect(mark).toHaveCount(0);
    await expect(said).toHaveCount(0);
    await undo(page);
    await undo(page);
    // Found again when the clip is played as it was: it is as true as before.
    await expect(mark).toHaveCount(0);
    await playOver(page, 0, 50);
    await expect(mark).toHaveText('Sound gap');
    await expect(details.first()).toHaveText('At 00:00:01:11');

    // Cut in two before the place and played, with the sound of both halves selected: the
    // sentence says which of the two it is about.
    await seek(page, 30);
    await page.evaluate(() => {
      const { cmd, ui } = (window as any).tandem;
      ui.getState().select([]);
      cmd.split();
    });
    await expect(sound).toHaveCount(2);
    await playOver(page, 0, 50);
    await page.evaluate(() => {
      const { session, ui } = (window as any).tandem;
      const halves = (Object.values(session.store.get().clips) as any[]).filter((c) => c.type === 'audio');
      ui.getState().select(halves.map((c) => c.id));
    });
    await expect(said).toHaveCount(1);
    await expect(said).toContainText(
      'A stretch of the sound of “stereo-441.mp4” could not be decoded and is silent.',
    );
    await expect(details.first()).toHaveText('At 00:00:01:11');
    await undo(page);
    await expect(sound).toHaveCount(1);
    await sound.click();
    await playOver(page, 0, 50);
    await expect(mark).toHaveText('Sound gap');
    await expect(said).toContainText(
      'A stretch of the sound of this clip could not be decoded and is silent.',
    );

    // The file read anew, as when it has finished downloading: what was heard of the old bytes
    // is forgotten, by the clip and by the inspector.
    await page.evaluate((id) => (window as any).tandem.session.thumbs.refresh(id), assetId);
    await expect(mark).toHaveCount(0);
    await expect(said).toHaveCount(0);
    await expect(sound).toHaveAttribute('aria-label', 'stereo-441.mp4, A1, 0:00.00 to 0:06.00');
    await playOver(page, 0, 50);
    await expect(mark).toHaveText('Sound gap');

    // Another file put in its place: the clip is of that file now, which nobody has played yet.
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.evaluate((id) => void (window as any).tandem.cmd.replaceMedia(id), assetId),
    ]);
    await chooser.setFiles(join(FIXTURES, 'stereo-441.mp4'));
    await expect(toast(page, 'Replaced “stereo-441.mp4”')).toBeVisible();
    await expect(mark).toHaveCount(0);
    await expect(said).toHaveCount(0);
  });

  test('a clip whose sound gives nothing from some place on says that it stops, and from where it was found to', async ({
    page,
  }) => {
    // Everything from three seconds in. The first half of the file decodes, so the file is not
    // “Unsupported”; a play that begins behind that place gets nothing at all for the clip.
    await failingSoundDecoders(page, true, { from: 3_000_000 });
    const { assetId, sound } = await recording(page);
    const mark = sound.locator('.clip__chip');
    expect(await waveform(page, assetId)).toBeGreaterThan(0.3);
    await expect(mark).toHaveCount(0);

    await playOver(page, 120, 135, () => mark.isVisible());
    await expect(mark).toHaveText('Sound stops');
    await expect(mark).toHaveClass(/clip__chip--warn/);
    await expect(sound).toHaveAttribute(
      'aria-label',
      /^stereo-441\.mp4, A1, 0:00\.00 to 0:06\.00, its sound stopped decoding at 0:0\d\.\d\d$/,
    );
    await sound.click();
    const said = inspector(page).locator('.insp__trouble[data-sound-lost="rest"]');
    await expect(said).toContainText(
      'The sound of this clip stopped decoding part-way through and is silent from there.',
    );
    const details = said.locator('.insp__cause');
    await expect(details).toHaveText([/^At 00:00:0\d:\d\d$/, 'Cause: EncodingError: Decoding error.']);
    /** The frame the inspector names. */
    const place = async (): Promise<number> => {
      const [, seconds, frames] = /^At 00:00:(\d\d):(\d\d)$/.exec((await details.first().textContent())!)!;
      return Number(seconds) * 30 + Number(frames);
    };
    // Silent from where that play took the clip up: four seconds in, and as much later as its
    // sound was in starting, which is a frame or two.
    const first = await place();
    expect(first).toBeGreaterThanOrEqual(120);
    expect(first).toBeLessThan(135);
    // The read-out names the same place, as it is read out.
    const readOut = (frame: number) =>
      `stereo-441.mp4, A1, 0:00.00 to 0:06.00, its sound stopped decoding at 0:${String(Math.floor(frame / 30)).padStart(2, '0')}.${String(frame % 30).padStart(2, '0')}`;
    await expect(sound).toHaveAttribute('aria-label', readOut(first));
    // A play from further on changes nothing; one from further back finds it silent from there.
    await playOver(page, 150, 160);
    expect(await place()).toBe(first);
    await playOver(page, 105, 115, async () => (await place()) < first);
    expect(await place()).toBeLessThan(115);
    expect(await place()).toBeGreaterThanOrEqual(105);
    await expect(sound).toHaveAttribute('aria-label', readOut(await place()));
    await expect(mark).toHaveCount(1);
    await expect(inspector(page).locator('.insp__trouble')).toHaveCount(1);
  });

  test('nothing is said of a clip whose sound decodes, whatever ends its sound early: a jump, a scrub, an edit under the playhead', async ({
    page,
  }) => {
    const warned: string[] = [];
    page.on('console', (m) => {
      if (m.type() === 'warning' && m.text().startsWith('[audio]')) warned.push(m.text().split('\n')[0]);
    });
    const { assetId, sound } = await recording(page);
    expect(await waveform(page, assetId)).toBeGreaterThan(0.3);
    await listen(page);
    const playing = (): Promise<boolean> =>
      page.evaluate(() => (window as any).tandem.session.player.getState().playing);

    await page.evaluate(() => (window as any).tandem.session.player.play());
    await expect.poll(() => frame(page)).toBeGreaterThan(5);
    // Jumps, each of which starts the clip's sound over while the last start is still decoding.
    for (const to of [30, 90, 12, 150, 60, 61, 62, 100, 5]) await seek(page, to);
    // A scrub along the ruler, begun while it plays.
    const ruler = await box(page.locator('.ruler'));
    const ppf = await page.evaluate(() => (window as any).tandem.ui.getState().ppf as number);
    await page.mouse.move(ruler.x + 20 * ppf, ruler.y + 15);
    await page.mouse.down();
    for (let f = 20; f <= 140; f += 4) await page.mouse.move(ruler.x + f * ppf, ruler.y + 15);
    await page.mouse.up();
    // A scrub is made at rest: taking hold of the ruler stops the playback.
    expect(await playing()).toBe(false);
    expect(await frame(page)).toBeGreaterThan(130);
    // The clip cut short under the playhead, cut in two there, and given back.
    await page.evaluate(() => (window as any).tandem.session.player.play());
    await seek(page, 30);
    expect(await playing()).toBe(true);
    await page.evaluate(() => {
      const { store } = (window as any).tandem.session;
      const cut = (Object.values(store.get().clips) as any[]).map((c) => ({
        op: 'updateClip',
        id: c.id,
        patch: { duration: 40 },
      }));
      store.commit(cut);
    });
    await page.waitForTimeout(500);
    await undo(page);
    await seek(page, 60);
    await page.evaluate(() => (window as any).tandem.cmd.split());
    await expect(page.locator('.clip[aria-label*=", A1,"]')).toHaveCount(2);
    await page.waitForTimeout(500);
    await undo(page);
    await expect(page.locator('.clip')).toHaveCount(2);
    // And played out to its end.
    await seek(page, 150);
    await expect.poll(playing, { timeout: 15_000 }).toBe(false);

    expect(await heard(page)).toEqual([]);
    await expect(page.locator('.clip__chip')).toHaveCount(0);
    await expect(sound).toHaveAttribute('aria-label', 'stereo-441.mp4, A1, 0:00.00 to 0:06.00');
    await sound.click();
    await expect(inspector(page).locator('.insp__trouble')).toHaveCount(0);
    expect(warned).toEqual([]);
  });
});
