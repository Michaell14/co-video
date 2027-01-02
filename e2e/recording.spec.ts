import { expect, test, type Page } from '@playwright/test';
import { newProject, trackErrors } from './helpers';

/**
 * A recording that goes into the open project (apps/editor/src/state/recording.ts), with the devices that
 * Chromium makes up. What the screens call is called here; the screens are in recorder.spec.ts.
 */
test.setTimeout(90_000);

const project = (page: Page) =>
  page.evaluate(() => {
    const { session } = (window as any).tandem;
    const p = session.store.get();
    return {
      assets: Object.values(p.assets).map((a: any) => ({
        ...{ name: a.name, kind: a.kind, duration: a.duration, status: session.media.get(a.id) },
      })),
      clips: Object.values(p.clips).map((c: any) => ({ name: p.assets[c.assetId].name, start: c.start })),
      steps: session.store.undoManager.undoStack.length,
    };
  });

test('screen, camera and microphone are on the timeline after stopping, and on the device after a reload', async ({
  page,
}) => {
  const errors = trackErrors(page);
  await newProject(page);
  const r = await page.evaluate(async () => {
    const path = '/src/state/recording.ts';
    const { openRecording, recordingsLeft } = await import(/* @vite-ignore */ path);
    const { session } = (window as any).tandem;
    const open = await openRecording(session, { screen: true, camera: true, microphone: true });
    if (open.said) throw new Error(open.said);
    open.begin({ frame: 24 });
    await new Promise((r) => setTimeout(r, 3000));
    const kept = await open.stop();
    return { said: kept.said, stays: kept.stays, left: await recordingsLeft() };
  });
  expect(r).toEqual({ said: 'The recording is on the timeline.', stays: false, left: [] });
  const now = await project(page);
  expect(now.assets.map((a) => a.name).sort()).toEqual([
    expect.stringMatching(/^Camera 1\.(mkv|webm)$/),
    'Microphone 1.wav',
    expect.stringMatching(/^Screen 1\.(mkv|webm)$/),
  ]);
  for (const a of now.assets) {
    expect(a.duration).toBeGreaterThan(2.9);
    expect(a.duration).toBeLessThan(4);
    expect(a.status).toMatchObject({ local: true, unsaved: null });
  }
  expect(now.clips.map((c) => c.start)).toEqual([24, 24, 24]);
  expect(now.steps).toBe(1);

  await page.reload();
  await page.waitForFunction(() => (window as any).tandem?.session?.getMeta().synced !== undefined);
  await expect
    .poll(async () => (await project(page)).assets.map((a) => a.status.local))
    .toEqual([true, true, true]);
  // The files are read from there: a frame of the screen can be drawn.
  await expect.poll(async () => (await project(page)).clips.length).toBe(3);
  expect(errors).toEqual([]);
});

test('a recording that was cut off by a crash is taken in later', async ({ page, context }) => {
  const lost = await context.newPage();
  await newProject(lost);
  await lost.evaluate(async () => {
    const path = '/src/state/recording.ts';
    const { openRecording } = await import(/* @vite-ignore */ path);
    const open = await openRecording((window as any).tandem.session, { screen: true, microphone: true });
    open.begin({ frame: 0 });
  });
  await lost.waitForTimeout(7000);
  const cdp = await context.newCDPSession(lost);
  await Promise.race([cdp.send('Page.crash').catch(() => {}), page.waitForTimeout(500)]);

  await newProject(page);
  const left = () =>
    page.evaluate(async () => {
      const path = '/src/state/recording.ts';
      return (await import(/* @vite-ignore */ path)).recordingsLeft();
    });
  await expect.poll(async () => (await left()).length, { timeout: 15_000 }).toBe(1);
  const said = await page.evaluate(async () => {
    const path = '/src/state/recording.ts';
    const { recordingsLeft, bringBack } = await import(/* @vite-ignore */ path);
    const [{ id }] = await recordingsLeft();
    return (await bringBack((window as any).tandem.session, id, { frame: 0 })).said;
  });
  expect(said).toBe(
    'The recording was broken off. Its last few seconds are missing. The recording is on the timeline.',
  );
  const now = await project(page);
  expect(now.clips).toHaveLength(2);
  for (const a of now.assets) expect(a.duration).toBeGreaterThan(2);
  expect(await left()).toEqual([]);
});
