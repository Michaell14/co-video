import { expect, test, type Page } from '@playwright/test';
import { rewritten } from './damage';
import { importFixtures, newProject, noReloads, source } from './helpers';

/**
 * The source monitor as a player of its own: every frame of a file, whatever its rate, the line that is
 * dragged through it, and one of the two pictures sounding at a time. What is put on the timeline from
 * it is tested with the viewer (`viewer.spec.ts`).
 */

test.beforeEach(({ page }) => noReloads(page));

/**
 * The 120 frames of the test picture at another rate, the first of them `late` seconds after the sound
 * begins: the packets as they are, with other times.
 */
async function atRate(fps: number, late = 0): Promise<{ name: string; mimeType: string; buffer: Buffer }> {
  let n = 0;
  const buffer = await rewritten('testsrc.webm', (packet, part) =>
    part === 'audio' ? [packet] : [packet.clone({ timestamp: late + n++ / fps, duration: 1 / fps })],
  );
  return { name: `at-${fps}${late ? '-late' : ''}.webm`, mimeType: 'video/webm', buffer };
}

async function bring(page: Page, files: { name: string; mimeType: string; buffer: Buffer }[]): Promise<void> {
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.evaluate(() => void (window as any).tandem.cmd.importMedia()),
  ]);
  await chooser.setFiles(files);
  await expect(page.locator('.asset')).toHaveCount(files.length);
}

/** Open a file from the pool, and hold it as soon as its picture is there. */
async function openStill(page: Page, name: string): Promise<void> {
  await page.locator('.asset', { hasText: name }).dblclick();
  await expect(page.locator('.source__name')).toHaveText(name);
  await expect.poll(() => source(page)).not.toBeNull();
  await page.keyboard.press('k');
  await expect.poll(async () => (await source(page))?.paused).toBe(true);
}

/**
 * Press → `times` times from the frame `from`, and tell the pictures apart: a number for each that has
 * been seen since the page was loaded, the same for the same picture.
 */
const walk = (page: Page, from: number, times: number): Promise<{ frames: number[]; pictures: number[] }> =>
  page.evaluate(
    async ([from, times]) => {
      const w = window as any;
      const { monitor } = w.tandem.session.getMeta();
      const seen: Map<string, number> = (w.seenPictures ??= new Map());
      const next = () => new Promise(requestAnimationFrame);
      const picture = async (): Promise<number> => {
        // The frame has been decoded and drawn once the picture has stood still for a while.
        let [last, same] = ['', 0];
        for (let i = 0; i < 200 && same < 4; i++) {
          await next();
          const d: Uint8Array = monitor.compositor.readPixels();
          let sum = '';
          for (let at = 0; at < d.length; at += 4 * 997)
            sum += String.fromCharCode(d[at], d[at + 1], d[at + 2]);
          same = sum === last ? same + 1 : 0;
          last = sum;
        }
        if (!seen.has(last)) seen.set(last, seen.size);
        return seen.get(last)!;
      };
      monitor.seek(from);
      const frames = [Math.floor(monitor.getFrame())];
      const pictures = [await picture()];
      for (let i = 0; i < times; i++) {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight' }));
        frames.push(Math.floor(monitor.getFrame()));
        pictures.push(await picture());
      }
      return { frames, pictures };
    },
    [from, times] as const,
  );

test('each press of an arrow is one frame of the file, whatever its rate', async ({ page }) => {
  test.slow();
  await newProject(page);
  await bring(page, [
    ...(await Promise.all([24, 25, 30, 50, 60].map((fps) => atRate(fps)))),
    await atRate(25, 0.52),
  ]);
  const upTo = (n: number) => Array.from({ length: n + 1 }, (_, i) => i);
  // The first one shows forty pictures, each another one, and the same forty come in every file.
  for (const fps of [24, 25, 30, 50, 60]) {
    await openStill(page, `at-${fps}.webm`);
    expect(await walk(page, 0, 40), `${fps} fps`).toEqual({ frames: upTo(40), pictures: upTo(40) });
  }
  // The picture of this one begins half a second after the sound. Its first frame is the first all
  // the same, as it is on the timeline.
  await openStill(page, 'at-25-late.webm');
  expect(await walk(page, 0, 40)).toEqual({ frames: upTo(40), pictures: upTo(40) });
});

test('what is marked is what goes to the timeline, the frame that was seen last included', async ({
  page,
}) => {
  await newProject(page);
  await bring(page, [await atRate(25)]);
  await openStill(page, 'at-25.webm');
  await expect(page.locator('.transport__dur')).toHaveText('/ 00:00:04:20');
  await expect(page.locator('.transport')).toHaveAccessibleName('Playback of “at-25.webm”');
  // Typed into the field under the picture, a time is one of the file.
  const field = page.getByRole('textbox', { name: 'Current timecode' });
  await field.fill('10');
  await field.press('Enter');
  await expect.poll(() => source(page)).toEqual({ frame: 10, paused: true });
  await page.keyboard.press('i');
  await page.evaluate(() => (window as any).tandem.session.getMeta().monitor.seek(20));
  await page.keyboard.press('o');
  await expect(page.locator('.source__length')).toHaveText('11 frames marked');
  // The buttons that go to the edits of the timeline go to the marks of the file here.
  await page.getByRole('button', { name: 'Go to in' }).click();
  await expect.poll(() => source(page)).toEqual({ frame: 10, paused: true });
  await page.getByRole('button', { name: 'Go to out' }).click();
  await expect.poll(() => source(page)).toEqual({ frame: 20, paused: true });
  // Played once from in to out, it stands on the last frame that is in it.
  await page.keyboard.press('p');
  await expect.poll(async () => (await source(page))?.paused).toBe(false);
  await expect.poll(() => source(page)).toEqual({ frame: 20, paused: true });

  await page.keyboard.press('Period');
  const placed = () =>
    page.evaluate(() => {
      const { session } = (window as any).tandem;
      const clip = (Object.values(session.store.get().clips) as any[]).find((c) => c.type === 'video');
      return clip && { from: clip.sourceIn, frames: clip.duration };
    });
  // Eleven frames of twenty-five in a second are thirteen of thirty.
  await expect.poll(placed).toEqual({ from: 10 / 25, frames: 13 });
  await page.keyboard.press('Escape');
  await expect(page.locator('.transport')).toHaveAccessibleName('Playback of the timeline');
  await expect(page.getByRole('button', { name: 'Previous edit' })).toBeVisible();
});

test('one of the two pictures sounds at a time, and the keys and buttons are for the one that is seen', async ({
  page,
}) => {
  await newProject(page);
  await importFixtures(page, ['testsrc.mp4', 'tone.ogg']);
  await page.evaluate(() => {
    const { cmd, session } = (window as any).tandem;
    const file = (Object.values(session.store.get().assets) as any[]).find((a) => a.kind === 'video');
    cmd.addAsset(file, { frame: 0 });
    cmd.seek(0);
  });
  const playing = () =>
    page.evaluate(() => {
      const { player, monitor } = (window as any).tandem.session.getMeta();
      return [player, monitor].map((p) => !!p?.getState().playing);
    });
  await page.keyboard.press('Space');
  await expect.poll(playing).toEqual([true, false]);
  // A file that is opened plays, and what played stops.
  await page.locator('.asset', { hasText: 'testsrc.mp4' }).dblclick();
  await expect.poll(playing).toEqual([false, true]);
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  await expect.poll(playing).toEqual([false, false]);
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect.poll(playing).toEqual([false, true]);
  // A click on the picture does the same, and so does K. A file is not moved by the timeline's own keys.
  await page.locator('.source__stage').click();
  await expect.poll(playing).toEqual([false, false]);
  await page.locator('.source__stage').click();
  await expect.poll(playing).toEqual([false, true]);
  await page.keyboard.press('k');
  await expect.poll(playing).toEqual([false, false]);
  // The volume is that of both.
  await page.getByRole('button', { name: 'Mute', exact: true }).click();
  expect(
    await page.evaluate(() => (window as any).tandem.session.players().map((p: any) => p.getState().muted)),
  ).toEqual([true, true]);

  // A file of sound shows its wave, from end to end over the line that is dragged through it.
  await page.locator('.asset', { hasText: 'tone.ogg' }).dblclick();
  await expect(page.locator('.source__sound[data-read] canvas')).toBeVisible();
  await expect.poll(playing).toEqual([false, true]);
  // Closed, it says nothing any more, and Space is for the timeline.
  await page.keyboard.press('Escape');
  await expect.poll(playing).toEqual([false, false]);
  await page.keyboard.press('Space');
  await expect.poll(playing).toEqual([true, false]);
});

test('however often it is opened, one picture is made for it, and the timeline keeps its own', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const made = ((window as any).contexts = new Set());
    const real = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...args: unknown[]) {
      const ctx = (real as any).apply(this, args);
      if (args[0] === 'webgl2' && ctx && !made.has(ctx)) made.add(ctx);
      return ctx;
    } as typeof real;
  });
  await newProject(page);
  await importFixtures(page, ['testsrc.mp4', 'green.png']);
  const first: number = await page.evaluate(() => (window as any).contexts.size);
  for (let i = 0; i < 20; i++) {
    const name = i % 2 ? 'green.png' : 'testsrc.mp4';
    await page.locator('.asset', { hasText: name }).dblclick();
    await expect.poll(() => source(page)).not.toBeNull();
    // From one file to the next without closing it, and closing it, in turns.
    if (i % 3) await page.keyboard.press('Escape');
  }
  const { contexts, lost, connected } = await page.evaluate(() => {
    const { player, monitor } = (window as any).tandem.session.getMeta();
    return {
      contexts: (window as any).contexts.size as number,
      lost: [player.contextLost, monitor.contextLost],
      connected: document.querySelectorAll('.source canvas').length,
    };
  });
  expect(contexts - first).toBe(1);
  expect(lost).toEqual([false, false]);
  expect(connected).toBeLessThanOrEqual(1);
});

test('the line under the picture goes anywhere in the file, and holds its marks', async ({ page }) => {
  await newProject(page);
  await importFixtures(page, ['testsrc.mp4']);
  await openStill(page, 'testsrc.mp4');
  const line = (await page.locator('.scrub__line').boundingBox())!;
  const y = line.y + line.height / 2;
  /** Where on the screen the frame `f` of the 120 begins. */
  const x = (f: number) => line.x + (f / 120) * line.width;
  const slider = page.getByRole('slider', { name: 'Position in the file' });
  const marks = () =>
    page.evaluate(() => {
      const [m] = Object.values((window as any).tandem.ui.getState().sourceMarks) as any[];
      return m && [m.in, m.out].map((s) => (s === null ? null : Math.round(s * 30)));
    });

  // A press goes there, and a drag goes on from there. It says where it is to whoever cannot see it.
  // Only the drag is heard.
  const heardUntil = () =>
    page.evaluate(() => (window as any).tandem.session.getMeta().monitor.soundUntil() as number);
  const before = await heardUntil();
  await page.mouse.move(x(30.5), y);
  await page.mouse.down();
  await expect.poll(async () => (await source(page))?.frame).toBe(30);
  await page.waitForTimeout(300);
  expect(await heardUntil()).toBe(before);
  await page.mouse.move(x(60.5), y, { steps: 4 });
  await expect.poll(heardUntil).toBeGreaterThan(before);
  await page.mouse.up();
  await expect.poll(() => source(page)).toEqual({ frame: 60, paused: true });
  await expect(slider).toHaveAttribute('aria-valuetext', '00:00:02:00');
  // Escape puts it back, and the monitor stays open: the next one closes that.
  await page.mouse.move(x(90.5), y);
  await page.mouse.down();
  await page.mouse.move(x(100.5), y, { steps: 3 });
  await page.keyboard.press('Escape');
  await page.mouse.move(x(110.5), y, { steps: 2 });
  await page.mouse.up();
  await expect.poll(() => source(page)).toEqual({ frame: 60, paused: true });
  await expect(page.locator('.source')).toBeVisible();

  // The marks are dragged by their ends, and the frame that is marked is the one that is seen.
  await page.keyboard.press('i');
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('o');
  await expect.poll(marks).toEqual([60, 91]);
  await expect(slider).toHaveAttribute('aria-valuetext', '00:00:03:00, between in and out');
  const carry = async (from: number, to: number) => {
    await page.mouse.move(from, y);
    await page.mouse.down();
    await page.mouse.move(to, y, { steps: 5 });
  };
  await carry(x(60) - 1, x(20) - 1);
  await expect.poll(marks).toEqual([20, 91]);
  await expect.poll(async () => (await source(page))?.frame).toBe(20);
  await page.mouse.up();
  await carry(x(91) + 1, x(41) + 1);
  await expect.poll(marks).toEqual([20, 41]);
  await expect.poll(async () => (await source(page))?.frame).toBe(40);
  // Not past the other one, and back to where it was with Escape.
  await page.mouse.move(x(5), y, { steps: 3 });
  await expect.poll(marks).toEqual([20, 21]);
  await page.keyboard.press('Escape');
  await expect.poll(marks).toEqual([20, 91]);
  await page.mouse.up();

  // What is done with marks is in its menu too, and ten seconds are a key away.
  await page.mouse.click(x(100), y, { button: 'right' });
  await page.getByRole('menuitem', { name: 'Go to out' }).click();
  await expect.poll(() => source(page)).toEqual({ frame: 90, paused: true });
  await slider.focus();
  await page.keyboard.press('PageDown');
  await expect.poll(() => source(page)).toEqual({ frame: 0, paused: true });
  await page.mouse.click(x(100), y, { button: 'right' });
  await page.getByRole('menuitem', { name: 'Clear in and out' }).click();
  await expect.poll(marks).toEqual([null, null]);
  await expect(page.locator('.scrub__marked, .scrub__end')).toHaveCount(0);
});

test('the playhead of a file moves without the monitor being drawn for every frame', async ({ page }) => {
  // Counts, by name, the components React renders again in each commit, as in `ui-kit.spec.ts`.
  await page.addInitScript(() => {
    const renders: Record<string, number> = ((window as any).__renders = {});
    const walk = (fiber: any, mounting: boolean): void => {
      const was = fiber.alternate;
      const mount = mounting || !was;
      const type = typeof fiber.type === 'object' && fiber.type ? fiber.type.type : fiber.type;
      if (!mount && fiber.flags & 1 && typeof type === 'function') {
        renders[type.name] = (renders[type.name] ?? 0) + 1;
      }
      if (mount || fiber.child !== was.child) {
        for (let child = fiber.child; child; child = child.sibling) walk(child, mount);
      }
    };
    (window as any).__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      supportsFiber: true,
      isDisabled: false,
      renderers: new Map(),
      inject: () => 1,
      onCommitFiberRoot: (_id: number, root: any) => walk(root.current, false),
      onCommitFiberUnmount: () => {},
      onPostCommitFiberRoot: () => {},
    };
  });
  await newProject(page);
  await importFixtures(page, ['testsrc.mp4', 'tone.ogg']);
  for (const name of ['testsrc.mp4', 'tone.ogg']) {
    await openStill(page, name);
    if (name === 'tone.ogg') await expect(page.locator('.source__sound[data-read]')).toBeVisible();
    const seen = await page.evaluate(async () => {
      const w = window as any;
      const { monitor } = w.tandem.session.getMeta();
      const touched = new Set<string>();
      const watch = new MutationObserver((records) => {
        for (const r of records)
          touched.add(`${(r.target as Element).className} ${r.attributeName ?? r.type}`);
      });
      const time = document.querySelector('.transport [aria-label="Current timecode"]') as HTMLInputElement;
      const told = () => time.value ?? time.textContent;
      const drawn = () => new Promise((done) => requestAnimationFrame(() => setTimeout(done, 0)));
      monitor.seek(9);
      for (let i = 0; i < 10; i++) await drawn();
      for (const key of Object.keys(w.__renders)) delete w.__renders[key];
      watch.observe(document.querySelector('.source')!, { attributes: true, childList: true, subtree: true });
      for (let f = 10; f < 40; f++) {
        const before = told();
        monitor.seek(f);
        await drawn();
        // On a busy machine React can take up two steps in one go: the next waits for this one.
        while (told() === before) await drawn();
      }
      watch.disconnect();
      return { renders: { ...w.__renders }, touched: [...touched].sort() };
    });
    // Under the picture React writes the time, and in the monitor only what shows the place is moved.
    expect(seen.renders.Timecode).toBeGreaterThanOrEqual(30);
    const parts = ['OpenMonitor', 'Stage', 'Marks', 'Scrubber', 'SourceWave', 'MediaNotice', 'Transport'];
    expect(parts.filter((part) => seen.renders[part])).toEqual([]);
    expect(seen.touched).toEqual([
      'scrub aria-valuenow',
      'scrub aria-valuetext',
      'scrub__head style',
      ...(name === 'tone.ogg' ? ['source__sound-head style'] : []),
    ]);
  }
});
