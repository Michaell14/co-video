import { expect, test, type Page } from '@playwright/test';
import { importFixtures, newProject, noReloads, source } from './helpers';

/** The viewer panel: the source monitor and three-point editing from it, and the layout handles. */

// A page that reloads because someone saved a file comes back with the monitor closed.
test.beforeEach(({ page }) => noReloads(page));

/** `track:type@start+duration<sourceIn` for every clip, sorted, with tracks named V1, A1, … */
function cut(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const p = (window as any).tandem.session.store.get();
    const name = (id: string) => `${p.tracks[id].kind === 'video' ? 'V' : 'A'}${p.tracks[id].order + 1}`;
    return (Object.values(p.clips) as any[])
      .map((c) => `${name(c.trackId)}:${c.type}@${c.start}+${c.duration}<${Math.round(c.sourceIn * 30)}`)
      .sort();
  });
}

/** What the editor holds around the monitor: playhead, selection, and what is kept per file. */
const state = (page: Page): Promise<{ frame: number; selection: number; open: string | null; kept: any }> =>
  page.evaluate(() => {
    const { ui, session } = (window as any).tandem;
    const s = ui.getState();
    const assets = session.store.get().assets;
    return {
      frame: Math.floor(session.player.getFrame()),
      selection: s.selection.length,
      open: s.sourceAsset ? assets[s.sourceAsset].name : null,
      kept: Object.fromEntries(
        Object.entries(s.sourceMarks).map(([id, marks]) => [assets[id]?.name ?? id, marks]),
      ),
    };
  });

async function open(page: Page, name: string): Promise<void> {
  await page.locator('.asset', { hasText: name }).dblclick();
  await expect(page.locator('.source__name')).toHaveText(name);
  await expect.poll(() => source(page)).not.toBeNull();
}

/**
 * Note, from now on, where a file in the monitor stands each time it starts to play. Looking at it
 * afterwards would miss a short file that has played out by then.
 */
async function notePlaying(page: Page): Promise<void> {
  await page.evaluate(() => {
    const started: number[] = ((window as any).playedFrom = []);
    const { monitor } = (window as any).tandem.session.getMeta();
    let was = false;
    monitor.subscribe(() => {
      const { playing } = monitor.getState();
      if (playing && !was) started.push(Math.floor(monitor.getFrame()));
      was = playing;
    });
  });
}

/** The frame the file in the monitor first played from since `notePlaying`, once it has. */
const playedFrom = (page: Page): Promise<number> =>
  page.evaluate(() => ((window as any).playedFrom as number[])[0] ?? -1);

/** Hold the file in the monitor on its frame `seconds` in: whole seconds only. */
async function holdAt(page: Page, seconds: number): Promise<void> {
  await page.keyboard.press('k');
  await page.keyboard.press('Home');
  for (let i = 0; i < seconds; i++) await page.keyboard.press('Shift+ArrowRight');
  await expect.poll(() => source(page)).toEqual({ frame: seconds * 30, paused: true });
}

const markIn = (page: Page) => page.locator('.source__foot button', { hasText: 'Mark in' });
const markOut = (page: Page) => page.locator('.source__foot button', { hasText: 'Mark out' });
const clearMarks = (page: Page) => page.getByRole('button', { name: 'Clear in and out' });
const toast = (page: Page, text: string) => page.locator('.toast', { hasText: text });

/** The loudest that has come out of the preview since this was last asked, from the next call on. */
const loudest = (page: Page): Promise<number> =>
  page.evaluate(() => {
    const w = window as any;
    const was = w.loudest ?? 0;
    w.loudest = 0;
    if (w.loudest === was && w.ear) return was;
    w.ear ??= (() => {
      const { graph, audioCtx } = w.tandem.session.player;
      const ear = audioCtx.createScriptProcessor(1024, 2, 1);
      ear.onaudioprocess = (e: AudioProcessingEvent) => {
        for (const ch of [0, 1])
          for (const v of e.inputBuffer.getChannelData(ch)) w.loudest = Math.max(w.loudest, Math.abs(v));
      };
      graph.monitor.connect(ear);
      ear.connect(audioCtx.destination);
      return ear;
    })();
    return was;
  });
const playhead = (page: Page): Promise<number> =>
  page.evaluate(() => (window as any).tandem.session.player.getFrame());
const playing = (page: Page): Promise<{ playing: boolean; rate: number }> =>
  page.evaluate(() => {
    const { playing, rate } = (window as any).tandem.session.player.getState();
    return { playing, rate };
  });

test.describe('the sound of a playhead that does not just play', () => {
  /** A tone of `times` three seconds on the timeline, the playhead in it, and an ear at the preview's sound. */
  async function tone(page: Page, times = 1): Promise<void> {
    await newProject(page);
    await importFixtures(page, ['tone.ogg']);
    await page.locator('.asset', { hasText: 'tone.ogg' }).press('Enter');
    for (let laid = 1; laid <= times; laid++) {
      await page.keyboard.press('Period');
      await expect.poll(async () => (await cut(page)).length).toBe(laid);
    }
    await page.keyboard.press('Escape');
    await page.evaluate(() => (window as any).tandem.cmd.seek(60));
    // The first sound of all makes the audio context, and with it something to listen to.
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => (window as any).tandem.session.player.graph?.isReady);
    await loudest(page);
    await expect(page.locator('.tc')).toHaveValue('00:00:02:01');
  }

  test('a step is heard, and backwards at every speed, and the switch is for steps alone', async ({
    page,
  }) => {
    await tone(page, 7);
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => loudest(page)).toBeGreaterThan(0.05);
    // A single frame, and then it is over.
    await expect.poll(() => loudest(page)).toBe(0);
    // At four times the speed three seconds would be over before a busy machine has drawn any sound.
    await page.evaluate(() => (window as any).tandem.cmd.seek(615));
    for (const presses of [1, 3]) {
      for (let i = 0; i < presses; i++) await page.keyboard.press('j');
      expect((await playing(page)).playing).toBe(true);
      await expect.poll(() => loudest(page)).toBeGreaterThan(0.05);
      await page.keyboard.press('k');
      await page.evaluate(() => (window as any).tandem.cmd.seek(615));
      await expect.poll(() => loudest(page)).toBe(0);
    }
    // Under the picture there is a switch for it, and it is there again after a reload.
    await page.getByRole('button', { name: 'View options' }).click();
    const entry = page.getByRole('menuitemcheckbox', { name: 'Sound while stepping and dragging' });
    await expect(entry.locator('.menu-item__check svg')).toHaveCount(1);
    await entry.click();
    const drawn = () => page.evaluate(() => (window as any).tandem.session.player.pieces.renders as number);
    const before = await drawn();
    await page.evaluate(() => (window as any).tandem.cmd.seek(5));
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
    await expect.poll(() => playhead(page)).toBe(8);
    expect(await drawn()).toBe(before);
    await expect
      .poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('tandem.ui.v1') ?? '{}').stepSound))
      .toBe(false);
  });

  test('K held with L or J creeps, and a tap of it is one frame', async ({ page }) => {
    await tone(page);
    const from = await playhead(page);
    await page.keyboard.down('k');
    await page.keyboard.press('l');
    await page.keyboard.press('l');
    await page.keyboard.press('j');
    expect(await playhead(page)).toBe(from + 1);
    await page.keyboard.down('l');
    await expect.poll(() => playing(page)).toEqual({ playing: true, rate: 0.25 });
    await expect(page.locator('.transport__left .badge')).toHaveText('0.25×');
    await expect.poll(() => playhead(page)).toBeGreaterThan(from + 5);
    await expect.poll(() => loudest(page)).toBeGreaterThan(0.05);
    await page.keyboard.up('l');
    expect((await playing(page)).playing).toBe(false);
    const stood = await playhead(page);
    expect(stood).toBe(Math.floor(stood));
    await page.keyboard.down('j');
    await expect(page.locator('.transport__left .badge')).toHaveText('−0.25×');
    await page.keyboard.up('k');
    expect((await playing(page)).playing).toBe(false);
    await page.keyboard.up('j');
    // L by itself is what it always was.
    await page.keyboard.press('l');
    expect(await playing(page)).toEqual({ playing: true, rate: 1 });
    await page.keyboard.press('k');
  });

  test('dragging the playhead is heard, holds what plays, and lets it go on', async ({ page }) => {
    await tone(page);
    const ruler = (await page.locator('.ruler').boundingBox())!;
    const y = ruler.y + ruler.height - 6;
    const x = (frame: number) =>
      page.evaluate((f) => {
        const { ppf, scrollX } = (window as any).tandem.ui.getState();
        return f * ppf - scrollX;
      }, frame);
    // A click is silent, as it always was.
    await expect.poll(() => loudest(page)).toBe(0);
    await page.mouse.click(ruler.x + (await x(30)), y);
    await expect.poll(async () => Math.abs((await playhead(page)) - 30)).toBeLessThanOrEqual(1);
    expect((await playing(page)).playing).toBe(false);
    await page.mouse.move(ruler.x + (await x(30)), y);
    await page.mouse.down();
    for (let f = 32; f <= 70; f += 2) await page.mouse.move(ruler.x + (await x(f)), y);
    expect(await page.evaluate(() => (window as any).tandem.session.player.getState().scrubbing)).toBe(true);
    await expect.poll(() => loudest(page)).toBeGreaterThan(0.05);
    // The hand rests, and it is quiet.
    await expect.poll(() => loudest(page)).toBe(0);
    await page.mouse.up();
    expect(await page.evaluate(() => (window as any).tandem.session.player.getState().scrubbing)).toBe(false);
  });
});

test.describe('source monitor', () => {
  test('selects are pulled from one file without leaving the keyboard or the monitor', async ({ page }) => {
    await newProject(page);
    await importFixtures(page, ['testsrc.mp4', 'tone.ogg']);
    await open(page, 'testsrc.mp4');

    // The second second, inserted with the comma key. The frame that is seen is the last one in it.
    await expect(markIn(page)).toHaveText('Mark in');
    await holdAt(page, 1);
    await page.keyboard.press('i');
    await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('o');
    await expect(markIn(page)).toContainText('00:00:01:00');
    await expect(markOut(page)).toContainText('00:00:01:29');
    await expect(page.locator('.source__length')).toHaveText('1 s marked');
    await page.keyboard.press('Comma');
    await expect.poll(() => cut(page)).toEqual(['A1:audio@0+30<30', 'V1:video@0+30<30']);
    // The monitor is still there with its marks, the playhead stands after the new clip, and the
    // clip is not selected behind the monitor: Delete, pressed with the file in mind, removes nothing.
    await expect(page.locator('.source')).toBeVisible();
    await expect(markIn(page)).toContainText('00:00:01:00');
    expect(await state(page)).toMatchObject({ frame: 30, selection: 0, open: 'testsrc.mp4' });
    await page.keyboard.press('Delete');
    expect(await cut(page)).toHaveLength(2);

    // The next select from the same file: from where the last one ended, to three seconds in.
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('i');
    await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('o');
    await expect(markIn(page)).toContainText('00:00:02:00');
    await expect(markOut(page)).toContainText('00:00:02:29');
    await page.keyboard.press('Period');
    await expect
      .poll(() => cut(page))
      .toEqual(['A1:audio@0+30<30', 'A1:audio@30+30<60', 'V1:video@0+30<30', 'V1:video@30+30<60']);
    expect((await state(page)).frame).toBe(60);

    // A key held down adds once.
    await page.keyboard.down('Period');
    await page.keyboard.down('Period');
    await page.keyboard.down('Period');
    await page.keyboard.up('Period');
    await expect.poll(async () => (await cut(page)).length).toBe(6);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(async () => (await cut(page)).length).toBe(4);
    expect(await state(page)).toMatchObject({ open: 'testsrc.mp4' });

    // F9 inserts and F10 overwrites, as the buttons do: at the playhead, which is put on the cut here.
    await page.evaluate(() => (window as any).tandem.cmd.seek(30));
    await page.keyboard.press('F9');
    await expect
      .poll(() => cut(page))
      .toEqual([
        'A1:audio@0+30<30',
        'A1:audio@30+30<60',
        'A1:audio@60+30<60',
        'V1:video@0+30<30',
        'V1:video@30+30<60',
        'V1:video@60+30<60',
      ]);
    expect((await state(page)).frame).toBe(60);
    await page.evaluate(() => (window as any).tandem.cmd.seek(90));
    await page.keyboard.press('F10');
    await expect.poll(async () => (await cut(page)).filter((c) => c.endsWith('@90+30<60')).length).toBe(2);
    await page.locator('.source__foot button', { hasText: 'Insert' }).click();
    await expect.poll(async () => (await cut(page)).filter((c) => c.endsWith('@120+30<60')).length).toBe(2);
    await expect(page.locator('.source')).toBeVisible();
    expect(await state(page)).toMatchObject({ frame: 150, selection: 0 });

    // Closed and opened again, the file has its marks and plays on from where it was left.
    await holdAt(page, 1);
    await page.keyboard.press('Escape');
    await expect(page.locator('.source')).toHaveCount(0);
    expect((await state(page)).kept).toEqual({ 'testsrc.mp4': { in: 2, out: 3, at: 1 } });
    await notePlaying(page);
    await open(page, 'testsrc.mp4');
    await expect(markIn(page)).toContainText('00:00:02:00');
    await expect(markOut(page)).toContainText('00:00:02:29');
    await expect.poll(() => playedFrom(page)).toBeGreaterThanOrEqual(30);
    expect(await playedFrom(page)).toBeLessThan(60);
    await page.keyboard.press('k');

    // Shift+I and Shift+O go to the marks, and the marks are cleared by key or by button.
    await page.keyboard.press('Shift+o');
    await expect.poll(() => source(page)).toEqual({ frame: 89, paused: true });
    await page.keyboard.press('Shift+i');
    await expect.poll(() => source(page)).toEqual({ frame: 60, paused: true });
    await expect(clearMarks(page)).toBeVisible();
    await page.keyboard.press('Alt+x');
    // A mark that is not set has no time.
    await expect(markIn(page)).not.toContainText('00:');
    await expect(markOut(page)).not.toContainText('00:');
    await expect(clearMarks(page)).toHaveCount(0);
    await page.keyboard.press('i');
    await expect(markIn(page)).toContainText('00:00:02:00');
    await clearMarks(page).click();
    await expect(markIn(page)).not.toContainText('00:');
    await expect(clearMarks(page)).toHaveCount(0);
    // X marks all of it, and what is marked is said to whoever cannot see it.
    await page.keyboard.press('x');
    await expect(markIn(page)).toHaveAccessibleName('Mark in 00:00:00:00');
    await expect(markOut(page)).toHaveAccessibleName('Mark out 00:00:03:29');
    await page.keyboard.press('Alt+x');
    await expect(page.locator('.viewer > [role=status].sr-only')).toHaveText('In and out cleared');

    // Another file has marks and a place of its own, and the first one keeps its own meanwhile.
    await holdAt(page, 3);
    await page.keyboard.press('i');
    await open(page, 'tone.ogg');
    await expect(markIn(page)).not.toContainText('00:');
    await holdAt(page, 1);
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('o');
    await open(page, 'testsrc.mp4');
    await expect(markIn(page)).toContainText('00:00:03:00');
    expect((await state(page)).kept).toEqual({
      'testsrc.mp4': { in: 3, out: null, at: 3 },
      'tone.ogg': { in: null, out: 1, at: 29 / 30 },
    });

    // With nothing in the monitor the keys say so, and comma and period are the nudge keys again.
    await page.keyboard.press('Escape');
    const before = await cut(page);
    await page.keyboard.press('F9');
    await expect(toast(page, 'Nothing is open in the source monitor.')).toBeVisible();
    await page.keyboard.press('Comma');
    expect(await cut(page)).toEqual(before);

    // The shortcut sheet lists both keys.
    await page.keyboard.press('Shift+?');
    const sheet = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
    const keysOf = (title: string) =>
      sheet.locator('.shortcut', { has: page.getByText(title, { exact: true }) }).locator('.kbd');
    await expect(keysOf('Insert from the source monitor')).toHaveText(['F9']);
    await expect(keysOf('Overwrite from the source monitor')).toHaveText(['F10']);
    await page.keyboard.press('Escape');

    // A file that leaves the project takes what was kept of it along.
    await page.locator('.asset', { hasText: 'tone.ogg' }).click({ button: 'right' });
    await page.locator('[role="menu"] .menu-item', { hasText: /^Remove/ }).click();
    await expect.poll(async () => Object.keys((await state(page)).kept)).toEqual(['testsrc.mp4']);
  });

  test('match frame opens the file with its marks around the clip', async ({ page }) => {
    await newProject(page);
    await importFixtures(page, ['testsrc.mp4']);
    // Two seconds of the file from its second second, and after a gap the same slowed to half speed.
    await page.evaluate(() => {
      const { cmd, session } = (window as any).tandem;
      const [asset] = Object.values(session.store.get().assets);
      cmd.addAsset(asset, { frame: 0, sourceIn: 1, sourceOut: 3 });
      cmd.addAsset(asset, { frame: 90, sourceIn: 2, sourceOut: 3 });
      cmd.setSpeed(0.5);
    });
    await expect.poll(() => cut(page)).toContain('V1:video@90+60<60');
    await page.evaluate(() => {
      const { cmd, ui } = (window as any).tandem;
      ui.getState().clearSelection();
      cmd.seek(45);
    });

    await page.keyboard.press('f');
    await expect(page.locator('.source__name')).toHaveText('testsrc.mp4');
    await expect.poll(() => source(page)).toEqual({ frame: 75, paused: true });
    await expect(markIn(page)).toContainText('00:00:01:00');
    await expect(markOut(page)).toContainText('00:00:02:29');
    // Laid in again as it is, the stretch is as long as the clip it was matched from.
    await page.evaluate(() => (window as any).tandem.cmd.seek(150));
    await page.keyboard.press('Period');
    await expect.poll(() => cut(page)).toContain('V1:video@150+60<30');

    // Matched again from the slowed clip while the monitor is open: the marks follow what that
    // clip uses of the file, which is one second of it.
    await page.evaluate(() => (window as any).tandem.cmd.seek(110));
    await page.keyboard.press('f');
    await expect.poll(() => source(page)).toEqual({ frame: 70, paused: true });
    await expect(markIn(page)).toContainText('00:00:02:00');
    await expect(markOut(page)).toContainText('00:00:02:29');
    // The match is used up by showing it: opened from the pool later, the file plays on from there.
    await page.keyboard.press('Escape');
    await notePlaying(page);
    await open(page, 'testsrc.mp4');
    await expect.poll(() => playedFrom(page)).toBeGreaterThanOrEqual(70);
    expect(await playedFrom(page)).toBeLessThan(90);
  });

  test('a control the keyboard is working keeps its keys while the monitor is open', async ({ page }) => {
    await newProject(page);
    await importFixtures(page, ['testsrc.mp4']);
    await open(page, 'testsrc.mp4');
    await holdAt(page, 1);

    // A button that was clicked leaves Space to the monitor's transport.
    await markIn(page).click();
    await expect(markIn(page)).toContainText('00:00:01:00');
    await page.keyboard.press('Space');
    await expect.poll(async () => (await source(page))?.paused).toBe(false);
    await page.keyboard.press('Space');
    await expect.poll(async () => (await source(page))?.paused).toBe(true);

    // One that Tab has reached is pressed by it: Mark out here, with the file left as it stands.
    await holdAt(page, 2);
    await page.keyboard.press('Tab');
    await expect(markOut(page)).toBeFocused();
    await page.keyboard.press('Space');
    await expect(markOut(page)).toContainText('00:00:02:00');
    expect(await source(page)).toEqual({ frame: 60, paused: true });
    // The button that clears the marks goes with them, and hands the keyboard on to Mark in.
    await page.keyboard.press('Tab');
    await expect(clearMarks(page)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(markIn(page)).not.toContainText('00:');
    await expect(markOut(page)).not.toContainText('00:');
    await expect(markIn(page)).toBeFocused();

    // The volume slider is named, says its value, and is moved by the arrow keys while it has the
    // keyboard: the file in the monitor does not step. Space on it is still the monitor's.
    const volume = page.getByRole('slider', { name: 'Volume', exact: true });
    await volume.focus();
    await expect(volume).toHaveAttribute('aria-valuetext', '100%');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Shift+ArrowLeft');
    await expect(volume).toHaveAttribute('aria-valuetext', '89%');
    expect(await source(page)).toEqual({ frame: 60, paused: true });
    await page.keyboard.press('Space');
    await expect.poll(async () => (await source(page))?.paused).toBe(false);
    expect(await page.evaluate(() => (window as any).tandem.session.player.getState().playing)).toBe(false);
    await page.keyboard.press('k');
    // Off the slider the same keys step the file again.
    await volume.blur();
    await holdAt(page, 2);
    await page.keyboard.press('ArrowLeft');
    await expect.poll(() => source(page)).toEqual({ frame: 59, paused: true });
  });

  test('in a narrow viewer every button of the monitor stays in sight', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 700 });
    await newProject(page);
    await importFixtures(page, ['testsrc.mp4']);
    await open(page, 'testsrc.mp4');
    await holdAt(page, 1);
    await page.keyboard.press('i');
    await expect(clearMarks(page)).toBeVisible();
    const inside = () =>
      page.evaluate(() => {
        const monitor = document.querySelector('.source')!.getBoundingClientRect();
        const picture = document.querySelector('.source__screen')!.getBoundingClientRect();
        const buttons = [...document.querySelectorAll('.source__foot button')].map((b) =>
          b.getBoundingClientRect(),
        );
        return {
          buttons: buttons.length,
          outside: buttons.filter(
            (r) => r.left < monitor.left || r.right > monitor.right || r.bottom > monitor.bottom,
          ).length,
          over: buttons.filter((a, i) =>
            buttons
              .slice(i + 1)
              .some((b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom),
          ).length,
          // The picture ends where the line to drag through the file begins.
          clear: picture.bottom - document.querySelector('.scrub')!.getBoundingClientRect().top < 0.5,
          picture: picture.height > 90,
        };
      });
    // What plays the file lies over the monitor's shadow: in it, the buttons look as if they were off.
    const layer = (sel: string) => page.locator(sel).evaluate((el) => Number(getComputedStyle(el).zIndex));
    expect(await layer('.transport')).toBeGreaterThan(await layer('.source'));
    const fits = { buttons: 6, outside: 0, over: 0, clear: true, picture: true };
    await expect.poll(inside).toEqual(fits);
    await expect(page.locator('.source__foot button', { hasText: 'Overwrite' })).toBeInViewport({ ratio: 1 });
    // With both marks set, all of it has its place in every window, down to that of a phone.
    await page.keyboard.press('i');
    await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('o');
    for (const [width, height] of [
      [1024, 700],
      [1024, 600],
      [1100, 600],
      [1366, 650],
      [911, 433],
      [700, 600],
      [390, 664],
    ]) {
      await page.setViewportSize({ width, height });
      await expect.poll(inside, `${width}x${height}`).toEqual(fits);
    }
  });

  test('a marked shot is replaced from a file, by keys alone, and the button says before what it does', async ({
    page,
  }) => {
    await newProject(page);
    await importFixtures(page, ['testsrc.mp4']);
    await page.evaluate(() => {
      const { cmd, session } = (window as any).tandem;
      const [asset] = Object.values(session.store.get().assets) as any[];
      for (const frame of [0, 60, 120]) cmd.addAsset(asset, { frame, sourceIn: 0, sourceOut: 2 });
      (window as any).tandem.ui.getState().clearSelection();
      cmd.seek(90);
    });
    const shots = (await cut(page)).length;
    expect(shots).toBe(6);
    const button = page.locator('.source__foot button', { hasText: 'Overwrite' });

    // Two and a half seconds of the file, from its first second on.
    await open(page, 'testsrc.mp4');
    await page.keyboard.press('k');
    await page.keyboard.press('Home');
    await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('i');
    for (let i = 0; i < 2; i++) await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('o');
    await expect(button).toHaveAccessibleDescription('Overwrite on V1 from the playhead.');
    await page.keyboard.press('Escape');

    // X marks the shot in the middle, and the file goes exactly there.
    await page.keyboard.press('x');
    await open(page, 'testsrc.mp4');
    await page.keyboard.press('k');
    await expect(button).toHaveAccessibleDescription('Overwrite on V1 between in and out.');
    const insert = page.locator('.source__foot button', { hasText: 'Insert' });
    await expect(insert).toHaveAccessibleDescription('Insert at the in point. What follows moves along.');
    await page.keyboard.press('F10');
    await expect
      .poll(() => cut(page))
      .toEqual([
        'A1:audio@0+60<0',
        'A1:audio@120+60<0',
        'A1:audio@60+60<30',
        'V1:video@0+60<0',
        'V1:video@120+60<0',
        'V1:video@60+60<30',
      ]);
    await expect(toast(page, '“testsrc.mp4” was replaced.')).toBeVisible();
    await expect(toast(page, '1 frame was left off at the end to fit the marked range.')).toBeVisible();
    // The marks of the timeline are used up, and those of the file are still there.
    await expect(button).toHaveAccessibleDescription('Overwrite on V1 from the playhead.');
    await expect(markIn(page)).toContainText('00:00:01:00');
    await toast(page, 'was replaced.').getByRole('button', { name: 'Undo' }).click();
    await expect.poll(async () => (await cut(page)).filter((c) => c.endsWith('<30'))).toEqual([]);
    await expect(button).toHaveAccessibleDescription('Overwrite on V1 between in and out.');

    // With Shift the key adds on a free track, and nothing is replaced.
    await page.keyboard.press('Shift+Period');
    await expect.poll(async () => (await cut(page)).length).toBe(shots + 2);
    expect((await cut(page)).filter((c) => /^(A1|V1)/.test(c))).toHaveLength(6);
  });

  test('with the monitor open, the nudge keys leave the clips behind it where they are', async ({ page }) => {
    await newProject(page);
    await importFixtures(page, ['testsrc.mp4']);
    await page.evaluate(() => {
      const { cmd, session } = (window as any).tandem;
      const [asset] = Object.values(session.store.get().assets);
      cmd.addAsset(asset, { frame: 60 });
    });
    const placed = ['A1:audio@60+120<0', 'V1:video@60+120<0'];
    await expect.poll(() => cut(page)).toEqual(placed);
    // What was just added is selected, and stays so behind the monitor.
    await open(page, 'testsrc.mp4');
    await page.keyboard.press('k');
    expect(await state(page)).toMatchObject({ selection: 2, open: 'testsrc.mp4' });
    for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+Comma');
    expect(await cut(page)).toEqual(placed);
    // With the monitor closed the same keys are the nudge by ten frames again.
    await page.keyboard.press('Escape');
    await expect(page.locator('.source')).toHaveCount(0);
    await page.keyboard.press('Shift+Period');
    await expect.poll(() => cut(page)).toEqual(['A1:audio@70+120<0', 'V1:video@70+120<0']);
    await page.keyboard.press('Shift+Comma');
    await expect.poll(() => cut(page)).toEqual(placed);
  });

  test('what a button of the monitor would do is said of where the playhead stands now', async ({ page }) => {
    await newProject(page);
    await importFixtures(page, ['testsrc.mp4', 'tone.ogg']);
    await page.locator('.asset', { hasText: 'tone.ogg' }).press('Enter');
    await page.keyboard.press('Period');
    await page.keyboard.press('Escape');
    await expect.poll(async () => (await cut(page)).length).toBe(1);
    const seek = (frame: number) => page.evaluate((f) => (window as any).tandem.cmd.seek(f), frame);
    await seek(30);
    await open(page, 'testsrc.mp4');
    const insert = page.locator('.source__foot button', { hasText: 'Insert' });
    await expect(insert).toHaveAccessibleDescription(/^Insert at the playhead\./);
    // The first picture of all begins with the sound that is there, from the start and from the end.
    for (const end of [0, 90]) {
      await seek(end);
      await expect(insert).toHaveAccessibleDescription(/^Put it over the sound, from the start\./);
      await seek(30);
      await expect(insert).toHaveAccessibleDescription(/^Insert at the playhead\./);
    }
  });

  test('what is marked in the monitor is dragged to the timeline by the name of the file', async ({
    page,
  }) => {
    await newProject(page);
    await importFixtures(page, ['testsrc.mp4']);
    await open(page, 'testsrc.mp4');
    await holdAt(page, 1);
    await page.keyboard.press('i');
    await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('o');
    await expect(markOut(page)).toContainText('00:00:01:29');

    const v1 = (await page.locator('.lane').nth(1).boundingBox())!;
    const ppf: number = await page.evaluate(() => (window as any).tandem.ui.getState().ppf);
    const frameAt = (x: number) => Math.round((x - v1.x) / ppf);
    const middle = v1.y + v1.height / 2;
    /** Take the file by its name in the monitor, or by its card in the pool, to `x` on V1. */
    const carry = async (selector: string, x: number) => {
      const from = (await page.locator(selector).boundingBox())!;
      await page.mouse.move(from.x + 20, from.y + from.height / 2);
      await page.mouse.down();
      await page.mouse.move(from.x + 40, from.y + from.height / 2 + 30, { steps: 3 });
      await page.mouse.move(x, middle, { steps: 8 });
    };
    const ghost = () =>
      page.evaluate(() => {
        const preview = (window as any).tandem.ui.getState().preview;
        if (!preview) return null;
        return (Object.values(preview.clips) as any[]).map((c) => c.duration).sort((a, b) => a - b);
      });

    // The second second of the file, to V1: what shows in the lane while it is carried is as
    // long as what is marked, and so is what lands there, picture and sound.
    await expect(page.locator('.source__grip')).toHaveAttribute('data-live', 'true');
    // The first thing on an empty timeline begins at its start, wherever it is let go of.
    const first = 0;
    await carry('.source__grip', v1.x + 200);
    await expect.poll(ghost).toEqual([30, 30]);
    await page.mouse.up();
    await expect.poll(() => cut(page)).toEqual([`A1:audio@${first}+30<30`, `V1:video@${first}+30<30`]);
    // The monitor stays as it was, and the drop is one step to undo.
    await expect(page.locator('.source')).toBeVisible();
    await expect(markIn(page)).toContainText('00:00:01:00');
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => cut(page)).toEqual([]);
    await page.evaluate(() => (window as any).tandem.cmd.redo());
    await expect.poll(async () => (await cut(page)).length).toBe(2);

    // With Alt on a clip of its kind it takes the clip's place from its in point, which is now
    // the third second: the clip keeps its length and shows that second.
    await holdAt(page, 3);
    await page.keyboard.press('i');
    await expect(markIn(page)).toContainText('00:00:03:00');
    const onClip = v1.x + (first + 15) * ppf;
    await carry('.source__grip', onClip);
    await page.keyboard.down('Alt');
    await page.mouse.move(onClip + 2, middle);
    await page.mouse.up();
    await page.keyboard.up('Alt');
    await expect.poll(() => cut(page)).toEqual([`A1:audio@${first}+30<90`, `V1:video@${first}+30<90`]);
    await expect(toast(page, 'ends earlier')).toHaveCount(0);

    // Half a second further in, less of the file is left than the clip is long: the clip ends where
    // the file does, and what is said names the in point, since the file itself is long enough.
    for (let i = 0; i < 15; i++) await page.keyboard.press('ArrowRight');
    await expect.poll(() => source(page)).toEqual({ frame: 105, paused: true });
    await page.keyboard.press('i');
    await expect(markIn(page)).toContainText('00:00:03:15');
    // Carried without Alt it would overwrite the second half of the clip, picture and sound, and is
    // drawn there, under the pointer. Alt pressed with the pointer at rest still finds the clip that
    // is to be replaced.
    await carry('.source__grip', onClip);
    await expect.poll(ghost).toEqual([15, 15, 15, 15]);
    await page.keyboard.down('Alt');
    await expect(page.locator('.drop-mode')).toBeVisible();
    await expect(page.locator('.drop-mode')).toHaveText('Replace');
    await page.mouse.up();
    await page.keyboard.up('Alt');
    await expect.poll(() => cut(page)).toEqual([`A1:audio@${first}+15<105`, `V1:video@${first}+15<105`]);
    await expect(toast(page, 'ends earlier')).toHaveText(
      'What is left of “testsrc.mp4” after its in point is shorter than the clip was, so the clip now ends earlier.',
    );
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => cut(page)).toEqual([`A1:audio@${first}+30<90`, `V1:video@${first}+30<90`]);

    // From the pool the same file still goes to the timeline whole.
    await page.keyboard.press('Escape');
    await expect(page.locator('.source')).toHaveCount(0);
    const second = frameAt(v1.x + 900);
    await carry('.asset[aria-label="testsrc.mp4"]', v1.x + 900);
    await expect.poll(ghost).toEqual([30, 30, 120, 120]);
    await page.mouse.up();
    await expect
      .poll(() => cut(page))
      .toEqual(
        [
          `A1:audio@${first}+30<90`,
          `A1:audio@${second}+120<0`,
          `V1:video@${first}+30<90`,
          `V1:video@${second}+120<0`,
        ].sort(),
      );
  });
});

test.describe('missing media', () => {
  test('the viewer says why the picture under the playhead is black', async ({ page }) => {
    await newProject(page);
    await importFixtures(page, ['testsrc.mp4']);
    // The file on V1 for four seconds. Over its second and third second, on V2, a clip of a file
    // the project lists but that is on neither this device nor a server; and after both, a clip
    // of a file the project no longer lists at all.
    await page.evaluate(() => {
      const { cmd, session, ui } = (window as any).tandem;
      const [asset] = Object.values(session.store.get().assets) as any[];
      cmd.addAsset(asset, { frame: 0 });
      const p = session.store.get();
      const shot = (Object.values(p.clips) as any[]).find((c) => c.type === 'video');
      const v2 = (Object.values(p.tracks) as any[]).find((t) => t.kind === 'video' && t.order === 1);
      const over = { ...shot, trackId: v2.id, linkId: null };
      session.store.commit([
        { op: 'addAsset', asset: { ...asset, id: 'away', name: 'away.mp4', uploaded: false } },
        { op: 'addClip', clip: { ...over, id: 'away-clip', assetId: 'away', start: 30, duration: 60 } },
        { op: 'addClip', clip: { ...over, id: 'lost-clip', assetId: 'gone', start: 150, duration: 30 } },
      ]);
      ui.getState().clearSelection();
    });
    const seek = (frame: number) =>
      page.evaluate((frame) => (window as any).tandem.cmd.seek(frame, false), frame);
    const notice = page.locator('.viewer__media');

    // The timeline marks the two clips; the viewer speaks for the one the playhead is on.
    await expect(page.locator('.clip[data-missing="true"]')).toHaveCount(2);
    await seek(10);
    await expect(notice).toHaveCount(0);
    await seek(40);
    await expect(notice).toHaveText('Media offline: away.mp4');
    await expect(notice).toHaveAttribute('role', 'status');
    await seek(160);
    await expect(notice).toHaveText('Media offline: testsrc.mp4');
    await seek(100);
    await expect(notice).toHaveCount(0);

    // The line is not in the way of the pointer: a press on it reaches the picture under it.
    await seek(40);
    const line = (await notice.boundingBox())!;
    const frame = (await page.locator('.viewer__frame').boundingBox())!;
    expect(Math.abs(line.x + line.width / 2 - (frame.x + frame.width / 2))).toBeLessThan(1);
    await page.mouse.click(line.x + line.width / 2, line.y + line.height / 2);
    expect(await page.evaluate(() => (window as any).tandem.ui.getState().selection)).toEqual(['away-clip']);
    await expect(page.locator('.gizmo__body')).toBeVisible();
    await expect(notice).toBeVisible();

    // A track that is hidden shows nothing, so there is nothing to explain.
    const hide = page.getByRole('button', { name: /^Hide, V/ }).first();
    await hide.click();
    await expect(notice).toHaveCount(0);
    await hide.click();
    await expect(notice).toHaveText('Media offline: away.mp4');

    // It follows the playhead while it runs: there over the clip, gone after it.
    await seek(20);
    await expect(notice).toHaveCount(0);
    await page.evaluate(() => {
      const said: (string | null)[] = ((window as any).said = []);
      new MutationObserver(() => {
        const now = document.querySelector('.viewer__media')?.textContent ?? null;
        if (said[said.length - 1] !== now) said.push(now);
      }).observe(document.querySelector('.viewer__frame')!, { childList: true, subtree: true });
      (window as any).tandem.session.player.play();
    });
    await page.waitForFunction(() => (window as any).tandem.session.player.getFrame() >= 100);
    await page.evaluate(() => (window as any).tandem.session.player.pause());
    await expect(notice).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).said)).toEqual(['Media offline: away.mp4', null]);
  });
});

test.describe('layout handles', () => {
  test('with several clips selected under the playhead, the handles are on the one selected first', async ({
    page,
  }) => {
    await newProject(page);
    // A small rectangle on V2 over a solid that fills the frame on V1.
    await page.evaluate(() => {
      const { cmd } = (window as any).tandem;
      cmd.addSolid();
      cmd.addShape({ kind: 'rect' });
    });
    const ids = await page.evaluate(() => {
      const clips = Object.values((window as any).tandem.session.store.get().clips) as any[];
      return {
        solid: clips.find((c) => c.type === 'solid').id,
        shape: clips.find((c) => c.type === 'shape').id,
      };
    });
    const select = (order: string[]) =>
      page.evaluate((order) => (window as any).tandem.ui.getState().select(order), order);
    /** Width of the outlined box as a share of the frame. */
    const outlined = () =>
      page.evaluate(() => {
        const body = document.querySelector('.gizmo__body');
        const frame = document.querySelector('.viewer__frame');
        if (!body || !frame) return null;
        return Math.round((body.getBoundingClientRect().width / frame.getBoundingClientRect().width) * 100);
      });

    await select([ids.solid, ids.shape]);
    await expect.poll(outlined).toBeGreaterThan(95);
    await select([ids.shape, ids.solid]);
    await expect.poll(outlined).toBeLessThan(50);
    // On the end the last frame is still on show. Past it there is nothing to take hold of.
    await page.evaluate(() => (window as any).tandem.cmd.goEnd());
    await expect.poll(outlined).toBeLessThan(50);
    await page.evaluate(() => (window as any).tandem.cmd.step(1));
    await expect(page.locator('.gizmo__body')).toHaveCount(0);
  });

  test('someone who may only view sees what is selected outlined, with nothing to move it by', async ({
    page,
    browser,
  }) => {
    await newProject(page);
    const meta = await page.evaluate(() => (window as any).tandem.session.getMeta());
    test.skip(!meta.online || !meta.shared, 'no collaboration server, or it is not taking new projects');
    // A title over a solid that fills the frame.
    const ids = await page.evaluate(() => {
      const { cmd, session } = (window as any).tandem;
      cmd.addSolid();
      cmd.addText({ content: 'Opening' });
      const clips = Object.values(session.store.get().clips) as any[];
      return {
        solid: clips.find((c) => c.type === 'solid').id as string,
        title: clips.find((c) => c.type === 'text').id as string,
      };
    });
    await expect(page.locator('.conn')).toContainText('All changes synced');
    const link: string = await page.evaluate(() => (window as any).tandem.session.inviteLink('viewer'));
    const context = await browser.newContext();
    await noReloads(context);
    const guest = await context.newPage();
    await guest.goto(link);
    await guest.waitForFunction(
      () => Object.keys((window as any).tandem?.session?.store.get().clips ?? {}).length === 2,
    );
    expect(await guest.evaluate(() => (window as any).tandem.session.getMeta().role)).toBe('viewer');

    const selection = (of: Page): Promise<string[]> =>
      of.evaluate(() => (window as any).tandem.ui.getState().selection);
    /** Where the title stands and how it is turned and sized. */
    const placed = (of: Page): Promise<number[]> =>
      of.evaluate((id) => {
        const c = (window as any).tandem.session.store.get().clips[id];
        return [c.x, c.y, c.scaleX, c.scaleY, c.rotation];
      }, ids.title);
    /** What is drawn on the selected layer, and the pointer its outline shows. */
    const drawn = (of: Page) =>
      of.evaluate(() => {
        const count = (selector: string) => document.querySelectorAll(selector).length;
        const body = document.querySelector('.gizmo__body');
        return {
          outline: count('.gizmo__body'),
          handles: count('.gizmo__handle'),
          rotate: count('.gizmo__rotate') + count('.gizmo__stem'),
          cursor: body ? getComputedStyle(body).cursor : null,
        };
      });
    const OUTLINED = { outline: 1, handles: 0, rotate: 0, cursor: 'auto' };
    const HELD = { outline: 1, handles: 8, rotate: 2, cursor: 'move' };
    const refusals = toast(guest, 'You have view-only access to this project.');
    const frame = (await guest.locator('.viewer__frame').boundingBox())!;
    const centre: [number, number] = [frame.x + frame.width / 2, frame.y + frame.height / 2];
    const corner: [number, number] = [frame.x + 30, frame.y + 30];

    // Looking is not editing: a press on the picture selects the layer under it, and the layer is
    // outlined. The outline has no handles, and its pointer does not promise a move.
    await guest.mouse.click(...centre);
    await expect.poll(() => selection(guest)).toEqual([ids.title]);
    await expect.poll(() => drawn(guest)).toEqual(OUTLINED);
    const before = await placed(guest);
    await guest.mouse.move(...centre);
    await guest.mouse.down();
    await guest.mouse.move(centre[0] + 60, centre[1] + 40, { steps: 5 });
    await guest.mouse.up();
    expect(await placed(guest)).toEqual(before);
    expect(await selection(guest)).toEqual([ids.title]);
    // Inside the outline of the solid, which reaches everywhere, a press still selects what is
    // under the pointer.
    await guest.mouse.click(...corner);
    await expect.poll(() => selection(guest)).toEqual([ids.solid]);
    await expect.poll(() => drawn(guest)).toEqual(OUTLINED);
    await guest.mouse.click(...centre);
    await expect.poll(() => selection(guest)).toEqual([ids.title]);
    // A double-click takes whoever may edit to the text of a title. Here it selects, and nothing
    // is refused because nothing was offered.
    await guest.mouse.click(...corner);
    await guest.mouse.dblclick(...centre);
    await expect.poll(() => selection(guest)).toEqual([ids.title]);
    await expect.poll(() => drawn(guest)).toEqual(OUTLINED);
    await expect(refusals).toHaveCount(0);

    // Access can change while the project is open, and the handles come and go with it. A layer
    // that is held when the access goes is let go of: the pointer that passes over it once the
    // handles are back does not move it.
    const access = (role: string) =>
      guest.evaluate((role) => (window as any).tandem.session.applyRole(role), role);
    await access('editor');
    await expect.poll(() => drawn(guest)).toEqual(HELD);
    await guest.mouse.move(...centre);
    await guest.mouse.down();
    await access('viewer');
    await expect.poll(() => drawn(guest)).toEqual(OUTLINED);
    await guest.mouse.up();
    await access('editor');
    await expect.poll(() => drawn(guest)).toEqual(HELD);
    await guest.mouse.move(centre[0] + 20, centre[1] + 10, { steps: 4 });
    expect(await placed(guest)).toEqual(before);
    await access('viewer');
    await expect.poll(() => drawn(guest)).toEqual(OUTLINED);
    await expect(refusals).toHaveCount(0);
    await context.close();

    // Whoever may edit takes the layer by its handles or its body, as before. Playback that starts
    // under a held layer takes the handles away as well, and ends the drag the same way.
    await page.evaluate((id) => (window as any).tandem.ui.getState().select([id]), ids.title);
    await expect.poll(() => drawn(page)).toEqual(HELD);
    const body = (await page.locator('.gizmo__body').boundingBox())!;
    const middle: [number, number] = [body.x + body.width / 2, body.y + body.height / 2];
    await page.mouse.move(...middle);
    await page.mouse.down();
    await page.mouse.move(middle[0] + 20, middle[1] + 10, { steps: 4 });
    const moved = await placed(page);
    expect(moved[0]).toBeGreaterThan(0);
    expect(moved[1]).toBeGreaterThan(0);
    await page.keyboard.press('Space');
    await expect(page.locator('.gizmo__body')).toHaveCount(0);
    await page.mouse.up();
    await page.evaluate(() => {
      const { cmd, session } = (window as any).tandem;
      session.player.pause();
      cmd.seek(0, false);
    });
    await expect.poll(() => drawn(page)).toEqual(HELD);
    await page.mouse.move(middle[0] + 30, middle[1] + 20, { steps: 4 });
    expect(await placed(page)).toEqual(moved);
  });
});

test('Tab goes on from the timecode, also before the page has drawn it', async ({ page }) => {
  await newProject(page);
  const focused = () => page.evaluate(() => document.activeElement?.getAttribute('aria-label'));
  await page.getByLabel('Current timecode').focus();
  // Two keys within one frame of the page, as a held Tab gives them on a machine that is busy.
  await page.evaluate(() => {
    const row = document.querySelector('.transport')!;
    row.querySelector('input')!.blur();
    row.querySelector('input')!.focus();
    row.querySelector<HTMLElement>('[aria-label="Previous edit"]')!.focus();
  });
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  expect(await focused()).toBe('Previous edit');
});
