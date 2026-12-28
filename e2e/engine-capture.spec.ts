import { expect, test, type Page } from '@playwright/test';
import { trackErrors } from './helpers';
import { openKit } from './picture-kit';

/**
 * Recording the screen, a camera, a microphone and the sound of the computer (packages/engine/src/media/
 * capture.ts). The devices are those that Chromium makes up. Where a test has to know what was on the
 * screen, a canvas takes its place.
 */
async function prepare(page: Page): Promise<void> {
  await openKit(page, 640, 360);
  await page.evaluate(() => {
    const { lab, kit } = window as any;
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    /**
     * A screen that is a canvas, and the sound of a computer. `draw` is called for every frame until it
     * answers false, with the seconds that have gone by. `beep(at)` is heard at that second.
     */
    const share = (
      w: number,
      h: number,
      draw: (g: CanvasRenderingContext2D, t: number) => boolean | void,
    ) => {
      const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
      const g = canvas.getContext('2d')!;
      const sound = new AudioContext({ sampleRate: 48000 });
      const out = sound.createMediaStreamDestination();
      const hum = sound.createConstantSource();
      const quiet = sound.createGain();
      quiet.gain.value = 0;
      hum.connect(quiet).connect(out);
      hum.start();
      const stream = new MediaStream([
        ...canvas.captureStream().getVideoTracks(),
        ...out.stream.getAudioTracks(),
      ]);
      const begun = performance.now();
      const paint = () => {
        const more = draw(g, (performance.now() - begun) / 1000);
        if (more !== false) requestAnimationFrame(paint);
      };
      paint();
      navigator.mediaDevices.getDisplayMedia = async () => stream;
      const beep = () => {
        const tone = sound.createOscillator();
        tone.frequency.value = 1000;
        tone.connect(out);
        tone.start();
        tone.stop(sound.currentTime + 0.1);
      };
      return { stream, canvas, beep };
    };
    /** What of a recording can be seen by whoever reads its files. */
    const about = async (r: any) => ({
      said: r.said,
      seconds: r.seconds,
      files: await Promise.all(
        r.files.map(async (f: any) => {
          const id = `${f.kind}-${Math.random()}`;
          const asset = await lab.addFile(id, URL.createObjectURL(f.file), f.file.name);
          return {
            ...{ id, kind: f.kind, name: f.file.name, seconds: f.seconds, size: f.file.size },
            ...{ width: f.width, height: f.height, asset },
          };
        }),
      ),
    });
    /** A frame of a recorded film, `t` seconds in. */
    const frame = async (asset: any, t: number): Promise<Uint8Array> => {
      const p = kit.project([asset], [{ type: 'video', assetId: asset.id, duration: 9000 }], {
        ...{ fpsNum: 30, fpsDen: 1 },
      });
      return (await kit.shoot(p, Math.round(t * 30))).px;
    };
    const dot = (px: Uint8Array, x: number, y: number) => [
      ...px.slice((y * 640 + x) * 4, (y * 640 + x) * 4 + 3),
    ];
    Object.assign(window, { rec: { wait, share, about, frame, dot } });
  });
}
test.beforeEach(async ({ page }) => prepare(page));
test.setTimeout(90_000);

test('the made-up screen, camera and microphone become a file each, equally long, that opens like any other', async ({
  page,
}) => {
  const errors = trackErrors(page);
  const r = await page.evaluate(async () => {
    const { lab, rec } = window as any;
    const { Recording, captureDevices, canCapture, leftBehind, forgetRecording } = lab.engine;
    const it = await Recording.open({ screen: true, computerSound: true, camera: true, microphone: true });
    const kinds = [...it.kinds];
    const nows: any[] = [];
    it.onNow = (now: any) => nows.push(now);
    it.begin();
    await rec.wait(5000);
    const hidden = (await leftBehind()).length;
    const done = await it.stop();
    const about = await rec.about(done);
    const left = await leftBehind();
    await forgetRecording(done.id);
    return {
      ...{ kinds, about, hidden, left, missing: it.missing, can: canCapture() },
      ...{ devices: await captureDevices(), nows: nows.length, last: nows.at(-1), after: await leftBehind() },
      shown: it.picture('screen')?.getVideoTracks()[0].readyState,
    };
  });
  expect(Object.values(r.can)).toEqual([null, null, null, null]);
  expect(r.devices.cameras).toHaveLength(1);
  expect(r.missing).toEqual([]);
  expect(r.kinds).toEqual(['screen', 'computerSound', 'camera', 'microphone']);
  expect(r.about.said).toEqual([]);
  expect(r.about.files.map((f: any) => f.kind)).toEqual(r.kinds);
  for (const { seconds, asset, kind } of r.about.files) {
    expect(seconds).toBeGreaterThan(4.9);
    expect(seconds).toBeLessThan(5.6);
    expect(Math.abs(seconds - r.about.seconds)).toBeLessThan(0.05);
    // The file says the same of itself.
    expect(Math.abs(asset.duration - seconds)).toBeLessThan(0.05);
    expect(asset.kind).toBe(kind === 'screen' || kind === 'camera' ? 'video' : 'audio');
  }
  const [screen] = r.about.files;
  expect([screen.asset.width, screen.asset.height]).toEqual([screen.width, screen.height]);
  expect(screen.width).toBeGreaterThanOrEqual(1280);
  expect(r.nows).toBeGreaterThan(10);
  expect(r.last.left).toBeGreaterThan(60);
  expect(r.last.slow).toBe(false);
  // While it is made nobody takes it for one that was left behind, and afterwards it is there until it is let go.
  expect(r.hidden).toBe(0);
  expect(r.left).toHaveLength(1);
  expect(r.after).toEqual([]);
  // The browser has its devices back.
  expect(r.shown).toBe('ended');
  expect(errors).toEqual([]);
});

test('what is seen and what is heard at the same moment is at the same place of the two files', async ({
  page,
}) => {
  const r = await page.evaluate(async () => {
    const { lab, kit, rec } = window as any;
    let flash = -1;
    const { beep } = rec.share(640, 360, (g: CanvasRenderingContext2D, t: number) => {
      const on = t % 1.3 > 1.1;
      if (on && flash < 0) beep();
      flash = on ? t : -1;
      g.fillStyle = on ? '#fff' : `rgb(0 0 ${40 + Math.round(20 * Math.sin(t * 9))})`;
      g.fillRect(0, 0, 640, 360);
    });
    const it = await lab.engine.Recording.open({ screen: true, computerSound: true });
    it.begin();
    await rec.wait(6500);
    const done = await it.stop();
    const { files } = await rec.about(done);
    // Where the picture turns white.
    const p = kit.project([files[0].asset], [{ type: 'video', assetId: files[0].id, duration: 600 }], {
      ...{ fpsNum: 60, fpsDen: 1 },
    });
    const seen: number[] = [];
    let white = true;
    for (let n = 0; n < files[0].seconds * 60 - 2; n++) {
      const now = (await kit.shoot(p, n)).px[0] > 128;
      if (now && !white) seen.push(n / 60);
      white = now;
    }
    const wav = new Int16Array(await done.files[1].file.slice(44).arrayBuffer());
    const channels = new DataView(await done.files[1].file.slice(0, 44).arrayBuffer()).getUint16(22, true);
    const heard: number[] = [];
    let quiet = 0;
    for (let i = 0; i < wav.length; i += channels) {
      if (Math.abs(wav[i]) < 2000) quiet++;
      else {
        if (quiet > 12000) heard.push(i / channels / 48000);
        quiet = 0;
      }
    }
    return { seen, heard, files: files.map((f: any) => f.seconds) };
  });
  expect(r.seen.length).toBeGreaterThanOrEqual(4);
  const off = r.seen.map((t) => Math.min(...r.heard.map((h) => Math.abs(h - t))));
  // A frame is 33 ms, and the beep itself is begun a little after the picture was painted.
  expect(off.sort((a, b) => a - b)[off.length >> 1]).toBeLessThan(0.045);
  expect(Math.max(...off)).toBeLessThan(0.09);
});

test('a window that changes its size is whole in the first size, and a screen that stands still lasts to the end', async ({
  page,
}) => {
  const r = await page.evaluate(async () => {
    const { lab, rec } = window as any;
    let n = 0;
    rec.share(640, 360, (g: CanvasRenderingContext2D, t: number) => {
      const { canvas } = g;
      // Two seconds as it was, then a tall one with a green edge, and from the third second on nothing moves.
      if (t > 1.5 && canvas.width === 640) Object.assign(canvas, { width: 300, height: 600 });
      g.fillStyle = '#f00';
      g.fillRect(0, 0, canvas.width, canvas.height);
      g.fillStyle = canvas.width === 640 ? '#00f' : '#0f0';
      g.fillRect(0, 0, canvas.width, canvas.height / 10);
      g.fillRect(0, canvas.height * 0.9, canvas.width, canvas.height / 10);
      g.fillStyle = '#fff';
      g.fillRect((n++ * 7) % canvas.width, canvas.height / 2, 9, 9);
      return t < 2.5;
    });
    const it = await lab.engine.Recording.open({ screen: true });
    it.begin();
    await rec.wait(6000);
    const { files, said } = await rec.about(await it.stop());
    const { asset } = files[0];
    const [a, b, z] = [
      await rec.frame(asset, 0.3),
      await rec.frame(asset, 4),
      await rec.frame(asset, files[0].seconds - 0.05),
    ];
    return {
      ...{ said, seconds: files[0].seconds, own: asset.duration, size: [files[0].width, files[0].height] },
      first: [rec.dot(a, 5, 10), rec.dot(a, 5, 100)],
      // 300 by 600 in 640 by 360 is 180 wide, in the middle.
      then: [rec.dot(b, 320, 10), rec.dot(b, 320, 100), rec.dot(b, 320, 350), rec.dot(b, 100, 100)],
      last: [rec.dot(z, 320, 10), rec.dot(z, 320, 100)],
    };
  });
  expect(r.said).toEqual([]);
  expect(r.size).toEqual([640, 360]);
  expect(r.seconds).toBeGreaterThan(5.9);
  expect(Math.abs(r.own - r.seconds)).toBeLessThan(0.05);
  const near = (dot: number[], want: number[]) =>
    dot.forEach((v, i) => expect(Math.abs(v - want[i])).toBeLessThan(40));
  near(r.first[0], [0, 0, 255]);
  near(r.first[1], [255, 0, 0]);
  near(r.then[0], [0, 255, 0]);
  near(r.then[1], [255, 0, 0]);
  near(r.then[2], [0, 255, 0]);
  near(r.then[3], [0, 0, 0]);
  near(r.last[0], [0, 255, 0]);
  near(r.last[1], [255, 0, 0]);
});

test('a screen on which nothing has moved since it was shared is seen from the beginning', async ({
  page,
}) => {
  const r = await page.evaluate(async () => {
    const { lab, rec } = window as any;
    rec.share(640, 360, (g: CanvasRenderingContext2D) => {
      g.fillStyle = '#0f0';
      g.fillRect(0, 0, 640, 360);
      return false;
    });
    await rec.wait(500);
    const it = await lab.engine.Recording.open({ screen: true, microphone: true });
    it.begin();
    await rec.wait(2500);
    const { files, said } = await rec.about(await it.stop());
    const seen = files[0].kind === 'screen' && rec.dot(await rec.frame(files[0].asset, 1), 320, 180);
    return { kinds: files.map((f: any) => f.kind), said, seen, seconds: files[0].asset.duration };
  });
  expect(r.kinds).toEqual(['screen', 'microphone']);
  expect(r.said).toEqual([]);
  expect(r.seconds).toBeGreaterThan(2.3);
  expect(r.seen[0]).toBeLessThan(40);
  expect(r.seen[1]).toBeGreaterThan(200);
});

test('a recording is no slide show because the browser has lost a frame of the screen before', async ({
  page,
}) => {
  const r = await page.evaluate(async () => {
    const { lab, rec } = window as any;
    // It gives a page two at a time. One that was never closed is one that never comes back.
    const [track] = (await navigator.mediaDevices.getDisplayMedia({ video: true })).getVideoTracks();
    const frames = new (window as any).MediaStreamTrackProcessor({ track }).readable.getReader();
    (window as any).neverClosed = (await frames.read()).value;
    track.stop();
    await rec.wait(300);
    const it = await lab.engine.Recording.open({ screen: true });
    it.begin();
    await rec.wait(3000);
    return rec.about(await it.stop());
  });
  expect(r.files).toHaveLength(1);
  // The made-up screen gives twenty a second. One that stands still is written once a second.
  expect(r.files[0].asset.fps).toBeGreaterThan(10);
});

test('a camera that is pulled out ends its own file, and the end of the sharing ends the recording', async ({
  page,
}) => {
  const r = await page.evaluate(async () => {
    const { lab, rec } = window as any;
    const given: MediaStreamTrack[] = [];
    for (const name of ['getUserMedia', 'getDisplayMedia'] as const) {
      const real = navigator.mediaDevices[name].bind(navigator.mediaDevices);
      navigator.mediaDevices[name] = async (c: any) => {
        const stream = await real(c);
        given.push(...stream.getTracks());
        return stream;
      };
    }
    const it = await lab.engine.Recording.open({ screen: true, camera: true, microphone: true });
    const gone: string[] = [];
    it.onGone = (kind: string, said: string) => gone.push(kind, said);
    const ended = new Promise<any>((r) => (it.onEnd = r));
    it.begin();
    await rec.wait(2000);
    given.find((t) => t.label.startsWith('fake_device'))!.stop();
    await rec.wait(2000);
    const live = [...it.kinds];
    given.find((t) => t.label.startsWith('screen'))!.stop();
    const done = await ended;
    const again = await it.stop();
    return {
      gone,
      live,
      same: again.id === done.id,
      about: await rec.about(done),
      lights: given.map((t) => t.readyState),
    };
  });
  expect(r.gone).toEqual(['camera', 'The camera is not there any more. The rest is recorded on.']);
  expect(r.live).toEqual(['screen', 'microphone']);
  expect(r.about.said).toEqual([
    'The screen is not shared any more, so the recording has ended.',
    'The camera was there only for the first 2 seconds.',
  ]);
  const long = Object.fromEntries(r.about.files.map((f: any) => [f.kind, f.asset.duration]));
  expect(long.camera).toBeGreaterThan(1.7);
  expect(long.camera).toBeLessThan(2.4);
  expect(long.screen).toBeGreaterThan(3.8);
  expect(Math.abs(long.screen - long.microphone)).toBeLessThan(0.2);
  expect(r.same).toBe(true);
  expect(new Set(r.lights)).toEqual(new Set(['ended']));
});

test('a screen that is not shared any more before it was begun leaves nothing', async ({ page }) => {
  const r = await page.evaluate(async () => {
    const { lab, rec } = window as any;
    const { stream } = rec.share(320, 180, () => true);
    const it = await lab.engine.Recording.open({ screen: true, microphone: true });
    const ended = new Promise<any>((r) => (it.onEnd = r));
    stream.getVideoTracks()[0].stop();
    const done = await ended;
    it.begin();
    await rec.wait(300);
    return { done, left: await lab.engine.leftBehind(), again: (await it.stop()).files };
  });
  expect(r.done).toMatchObject({
    ...{ files: [], seconds: 0, said: ['The screen is not shared any more, so nothing was recorded.'] },
  });
  expect(r.left).toEqual([]);
  expect(r.again).toEqual([]);
});

test('what goes while the browser is still asking for the rest is not recorded without a word', async ({
  page,
}) => {
  const r = await page.evaluate(async () => {
    const { lab, rec } = window as any;
    const { Recording } = lab.engine;
    const devices = navigator.mediaDevices;
    const real = devices.getUserMedia.bind(devices);
    const { stream } = rec.share(320, 180, () => true);
    // Somebody ends the sharing, and is asked for the microphone meanwhile.
    devices.getUserMedia = async (c: any) => {
      const got = await real(c);
      stream.getVideoTracks()[0].stop();
      return got;
    };
    const screen = await Recording.open({ screen: true, microphone: true }).then(
      () => 'opened',
      (e: Error) => e.message,
    );
    rec.share(320, 180, () => true);
    devices.getUserMedia = async (c: any) => {
      const got = await real(c);
      got.getAudioTracks()[0].stop();
      return got;
    };
    const it = await Recording.open({ screen: true, microphone: true });
    const { missing, kinds } = it;
    await it.cancel();
    return { screen, missing, kinds, left: await lab.engine.leftBehind() };
  });
  expect(r.screen).toBe('The screen is not shared any more, so nothing was recorded.');
  expect(r.missing).toEqual([{ kind: 'microphone', said: 'The microphone is not there any more.' }]);
  expect(r.kinds).toEqual(['screen']);
  expect(r.left).toEqual([]);
});

test('a browser that crashes costs seconds, and the rest is found again', async ({ page, context }) => {
  const lost = await context.newPage();
  await prepare(lost);
  await lost.evaluate(async () => {
    const { lab, rec } = window as any;
    // A screen on which nothing moves any more after a second: that it stood still is not to be lost either.
    rec.share(640, 360, (g: CanvasRenderingContext2D, t: number) => {
      g.fillStyle = `rgb(200 200 ${Math.round(t * 90)})`;
      g.fillRect(0, 0, 640, 360);
      return t < 1;
    });
    const it = await lab.engine.Recording.open({ screen: true, camera: true, microphone: true });
    it.begin();
    (window as any).it = it;
  });
  await lost.waitForTimeout(9000);
  const seconds = await lost.evaluate(() => (window as any).it.seconds);
  expect(await page.evaluate(async () => (window as any).lab.engine.leftBehind())).toEqual([]);
  // The tab goes without a word to anybody.
  const cdp = await context.newCDPSession(lost);
  await Promise.race([cdp.send('Page.crash').catch(() => {}), page.waitForTimeout(500)]);
  await expect
    .poll(() => page.evaluate(async () => (await (window as any).lab.engine.leftBehind()).length), {
      timeout: 15_000,
    })
    .toBe(1);
  const r = await page.evaluate(async () => {
    const { lab, rec } = window as any;
    const { leftBehind, rescueRecording, forgetRecording } = lab.engine;
    const [left] = await leftBehind();
    const told: number[] = [];
    const saved = await rescueRecording(left.id, { onProgress: (k: number) => told.push(k) });
    const about = await rec.about(saved);
    // A frame out of the last second of it.
    const film = about.files[0];
    const px = await rec.frame(film.asset, film.seconds - 0.1);
    const again = await rescueRecording(left.id);
    await forgetRecording(left.id);
    return {
      ...{ left, about, told: told.at(-1), again: again.files.length, after: await leftBehind() },
      bright: (px as Uint8Array).reduce((a, b) => Math.max(a, b), 0),
    };
  });
  expect(r.left.kinds).toEqual(['screen', 'camera', 'microphone']);
  expect(Date.now() - r.left.begun).toBeLessThan(60_000);
  expect(r.about.said).toEqual(['The recording was broken off. Its last few seconds are missing.']);
  for (const f of r.about.files) {
    expect(f.asset.duration).toBeGreaterThan(seconds - 5);
    expect(Math.abs(f.asset.duration - f.seconds)).toBeLessThan(0.1);
  }
  expect(r.about.files[2].seconds).toBeGreaterThan(seconds - 1.6);
  expect(r.told).toBeCloseTo(1, 1);
  expect(r.bright).toBeGreaterThan(100);
  expect(r.again).toBe(3);
  expect(r.after).toEqual([]);
});

test('mending that is given up half way loses nothing of what was mended by then', async ({ page }) => {
  const r = await page.evaluate(async () => {
    const { lab, rec } = window as any;
    const { Recording, rescueRecording, leftBehind, forgetRecording } = lab.engine;
    rec.share(640, 360, (g: CanvasRenderingContext2D, t: number) => {
      g.fillStyle = `hsl(${(t * 90) % 360} 80% 50%)`;
      g.fillRect(0, 0, 640, 360);
    });
    const it = await Recording.open({ screen: true, camera: true, microphone: true });
    it.begin();
    await rec.wait(4500);
    // The worker goes as it does when a tab breaks down.
    it.worker.terminate();
    const { id } = it;
    const stop = new AbortController();
    const onProgress = (share: number) => share > 0.6 && stop.abort();
    const why = await rescueRecording(id, { signal: stop.signal, onProgress }).then(
      () => 'done',
      (e: Error) => e.name,
    );
    for (const track of it.tracks.values()) track.stop();
    let left: any[] = [];
    for (let n = 0; n < 50 && !left.length; n++) {
      await rec.wait(100);
      left = await leftBehind();
    }
    const { files } = await rescueRecording(id);
    const kinds = left.map((l: any) => l.kinds);
    await forgetRecording(id);
    return { why, kinds, files: files.map((f: any) => [f.kind, f.seconds > 1.5]) };
  });
  expect(r.why).toBe('AbortError');
  expect(r.kinds).toEqual([['screen', 'camera', 'microphone']]);
  expect(r.files).toEqual([
    ['screen', true],
    ['camera', true],
    ['microphone', true],
  ]);
});

test('a camera that takes its time is found again as well, and the film goes onto the device every second', async ({
  page,
}) => {
  // How often the worker asks the device to keep what it has written.
  const counted = page.waitForEvent('worker').then(async (worker) => {
    await worker.evaluate(() => {
      const files = (globalThis as any).FileSystemSyncAccessHandle.prototype;
      const { flush } = files;
      (globalThis as any).flushes = 0;
      files.flush = function () {
        (globalThis as any).flushes++;
        return flush.call(this);
      };
    });
    return worker;
  });
  await page.evaluate(async () => {
    const { lab, rec } = window as any;
    const canvas = document.createElement('canvas');
    canvas.getContext('2d');
    const camera = canvas.captureStream(0);
    navigator.mediaDevices.getUserMedia = async () => camera;
    rec.share(640, 360, (g: CanvasRenderingContext2D, t: number) => {
      g.fillStyle = `hsl(${(t * 90) % 360} 80% 50%)`;
      g.fillRect(0, 0, 640, 360);
    });
    const it = ((window as any).it = await lab.engine.Recording.open({ screen: true, camera: true }));
    it.begin();
    await rec.wait(500);
    // Only now has the camera a picture to give.
    const g = canvas.getContext('2d')!;
    (window as any).drawing = setInterval(() => {
      g.fillStyle = `hsl(${performance.now() % 360} 80% 50%)`;
      g.fillRect(0, 0, 300, 150);
      (camera.getVideoTracks()[0] as any).requestFrame();
    }, 33);
  });
  const worker = await counted;
  await page.waitForTimeout(5000);
  expect(await worker.evaluate(() => (globalThis as any).flushes)).toBeGreaterThan(6);
  const r = await page.evaluate(async () => {
    const { lab, rec, it, drawing } = window as any;
    const { id } = it;
    it.worker.terminate();
    clearInterval(drawing);
    for (const track of it.tracks.values()) track.stop();
    await rec.wait(500);
    const { files } = await lab.engine.rescueRecording(id);
    await lab.engine.forgetRecording(id);
    return files.map((f: any) => f.kind);
  });
  expect(r).toEqual(['screen', 'camera']);
});

test('nobody takes away what another tab is just beginning, and whoever gives it up while it ends does not wait for ever', async ({
  page,
}) => {
  const r = await page.evaluate(async () => {
    const { lab, rec } = window as any;
    const { Recording, leftBehind } = lab.engine;
    const root = await (
      await navigator.storage.getDirectory()
    ).getDirectoryHandle('tandem-recordings', { create: true });
    const there = async () => {
      const out: string[] = [];
      for await (const name of (root as any).keys()) out.push(name);
      return out;
    };
    // Another tab holds it and has written nothing yet. When the locks were asked for it did not hold it.
    let free = () => {};
    const { query } = LockManager.prototype;
    navigator.locks.query = async () => ({ held: [], pending: [] });
    await new Promise<void>((held) => {
      void navigator.locks.request('tandem-recording-new', async () => {
        await root.getDirectoryHandle('new', { create: true });
        held();
        await new Promise<void>((r) => (free = r));
      });
    });
    const out = { left: await leftBehind(), held: await there(), freed: [] as string[], stopped: '' };
    free();
    navigator.locks.query = query;
    await rec.wait(100);
    await leftBehind();
    out.freed = await there();
    // A recording whose worker does not answer any more.
    const it = await Recording.open({ microphone: true });
    it.begin();
    await rec.wait(500);
    it.worker.terminate();
    const stopped = it.stop();
    await it.cancel();
    out.stopped = await Promise.race([stopped.then((r: any) => r.said[0]), rec.wait(3000)]);
    return out;
  });
  expect(r).toEqual({ left: [], held: ['new'], freed: [], stopped: 'Nothing was recorded.' });
});

test('a device that gets full ends the recording and keeps it', async ({ page, context }) => {
  const refused = await page.evaluate(async () => {
    const { estimate } = StorageManager.prototype;
    navigator.storage.estimate = async () => ({ quota: 1e9, usage: 9e8 });
    const said = await (window as any).lab.engine.Recording.open({ microphone: true }).catch((e: Error) => [
      e.name,
      e.message,
    ]);
    navigator.storage.estimate = estimate;
    return said;
  });
  expect(refused).toEqual([
    'CaptureRefused',
    'There is hardly any room left on this device, so a recording would break off soon. Delete something first.',
  ]);
  await page.evaluate(async () => {
    const { lab } = window as any;
    const it = await lab.engine.Recording.open({ screen: true, microphone: true });
    (window as any).ended = new Promise((r) => (it.onEnd = r));
    it.begin();
  });
  await page.waitForTimeout(2500);
  // From now on nothing more goes onto it. The browser does not say so beforehand: only writing fails.
  const cdp = await context.newCDPSession(page);
  const { origin } = new URL(page.url());
  await cdp.send('Storage.overrideQuotaForOrigin', { origin, quotaSize: 1 });
  const r = await page.evaluate(async () => (window as any).rec.about(await (window as any).ended));
  expect(r.said).toEqual([
    'The recording has ended because this device is full. What was recorded until then is kept.',
  ]);
  expect(r.files).toHaveLength(2);
  for (const f of r.files) expect(f.asset.duration).toBeGreaterThan(2.4);
});

test('room that is made for it counts, before it begins and while it runs', async ({ page }) => {
  const asked = await page.evaluate(async () => {
    const { Recording } = (window as any).lab.engine;
    let usage = 9e8;
    navigator.storage.estimate = async () => ({ quota: 1e9, usage });
    const missing: number[] = [];
    const makeRoom = (made: boolean) => async (n: number) => {
      missing.push(n);
      if (made) usage -= n;
      return made;
    };
    const open = (made: boolean) =>
      Recording.open({ microphone: true, makeRoom: makeRoom(made) }).then(
        (it: any) => it.cancel().then(() => 'opened'),
        (e: Error) => e.name,
      );
    const out = [await open(false), await open(true), await open(true)];
    delete (navigator.storage as any).estimate;
    return { out, missing };
  });
  // The last one found the room that was made for the one before.
  expect(asked.out).toEqual(['CaptureRefused', 'opened', 'opened']);
  expect(asked.missing).toEqual([250 * 2 ** 20 - 1e8, 250 * 2 ** 20 - 1e8]);

  await page.evaluate(async () => {
    const it = await (window as any).lab.engine.Recording.open({ microphone: true });
    it.onNow = (now: any) => ((window as any).left = now.left);
    (window as any).it = it;
    it.begin();
  });
  // Chromium says the same of every device, so what it says is made up, where it is asked.
  const worker = page.workers().find((w) => w.url().includes('capture'))!;
  const free = (mb: number) =>
    worker.evaluate(
      (quota) => {
        navigator.storage.estimate = async () => ({ quota, usage: 0 });
      },
      mb * 2 ** 20,
    );
  const left = () => page.evaluate(() => (window as any).left as number | null);
  await expect.poll(left).toBeGreaterThan(20_000);
  await free(600);
  await expect.poll(left).toBeLessThan(10_000);
  const before = (await left())!;
  // That there is more all at once is not believed: others delete and write as well.
  await free(6000);
  await page.waitForTimeout(3000);
  expect(await left()).toBeLessThan(before * 1.5);
  await page.evaluate(() => (window as any).it.roomMade());
  await expect.poll(left).toBeGreaterThan(before * 5);
  await page.evaluate(() => (window as any).it.cancel());
});

test('whoever refuses is told so, and what else there is can be recorded', async ({ page }) => {
  const r = await page.evaluate(async () => {
    const { lab, rec } = window as any;
    const { Recording, leftBehind } = lab.engine;
    const devices = navigator.mediaDevices;
    const real = devices.getUserMedia.bind(devices);
    const no = (name: string, message = 'Permission denied') =>
      Promise.reject(new DOMException(message, name));
    const why = (ask: object) =>
      Recording.open(ask).then(
        () => 'opened',
        (e: Error) => e.message,
      );
    const out: Record<string, unknown> = {};
    out.nothing = await why({});
    devices.getDisplayMedia = () => no('NotAllowedError');
    out.screen = await why({ screen: true, microphone: true });
    devices.getDisplayMedia = () => no('NotAllowedError', 'Permission denied by system');
    out.system = await why({ screen: true });
    devices.getUserMedia = () => no('NotReadableError');
    out.busy = await why({ camera: true });
    devices.getUserMedia = () => no('NotAllowedError');
    out.both = await why({ camera: true, microphone: true });
    // There is no camera, and a microphone there is.
    devices.getUserMedia = (c: any) => (c.video ? no('NotFoundError') : real(c));
    const { stream } = rec.share(320, 180, () => false);
    stream.removeTrack(stream.getAudioTracks()[0]);
    const it = await Recording.open({ screen: true, computerSound: true, camera: true, microphone: true });
    Object.assign(out, { missing: it.missing, kinds: it.kinds });
    it.begin();
    await rec.wait(600);
    await it.cancel();
    out.left = await leftBehind();
    (devices as any).getDisplayMedia = undefined;
    out.phone = lab.engine.canCapture();
    return out;
  });
  expect(r.nothing).toBe('Choose what is to be recorded first.');
  expect(r.screen).toBe('Nothing was shared, so nothing is recorded.');
  expect(r.system).toMatch(/^Your computer does not let the browser see the screen\./);
  expect(r.busy).toBe(
    'The camera cannot be used now. Another program may be using it: close that, then try again.',
  );
  expect(r.both).toBe(
    'The camera is blocked. Allow it for this page in the browser, then try again. ' +
      'The microphone is blocked. Allow it for this page in the browser, then try again.',
  );
  expect(r.missing).toEqual([
    { kind: 'computerSound', said: expect.stringMatching(/^The sound of the computer was not shared\./) },
    { kind: 'camera', said: 'No camera was found. Connect one, then try again.' },
  ]);
  expect(r.kinds).toEqual(['screen', 'microphone']);
  expect(r.left).toEqual([]);
  expect(r.phone).toMatchObject({ camera: null, screen: expect.stringContaining('Chrome and Edge') });
});
