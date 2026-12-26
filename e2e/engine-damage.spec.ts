import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { damaged, packetsOf, rewritten, unreadable, unshown } from './damage';
import { FIXTURES, openLab } from './helpers';

/**
 * Files that are not whole, driven through the engine lab page: what is shown and heard of one with
 * damage in the middle and of one that was cut off, and what the engine says about it. The files are
 * made here from the fixtures. `testsrc` is four seconds at 30 frames a second with a key frame at
 * every second, and shows a counter, so that every one of its frames is a picture of its own.
 */

const FRAMES = 120;

const EXPORT = {
  container: 'webm',
  videoCodec: 'vp9',
  audioCodec: 'opus',
  width: 320,
  height: 180,
  fpsNum: 30,
  fpsDen: 1,
  videoBitrate: 300_000,
  audioBitrate: 96_000,
  range: null,
  includeVideo: true,
  includeAudio: true,
  dynamicRange: 'sdr',
  keyFrameInterval: 1,
  hardwareAcceleration: 'no-preference',
};

/**
 * Open the lab with the film as it should be (`good`) and as it is (`bad`), and on `window.kit` what
 * tells which frame of the good one a picture is.
 */
async function openWith(page: Page, name: string, bad: Buffer): Promise<void> {
  await openLab(page);
  await page.evaluate(
    async ([name, base64, frames]) => {
      const { lab } = window as any;
      const { core } = lab;
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const type = name.endsWith('webm') ? 'video/webm' : 'video/mp4';
      lab.init(320, 180);
      const assets = {
        good: await lab.addFile('good', `/fixtures/${name}`, name),
        bad: await lab.addFile('bad', URL.createObjectURL(new Blob([bytes], { type })), name),
      };
      const hash = (px: Uint8Array): number => {
        let h = 0;
        for (let i = 0; i < px.length; i += 41) h = (h * 31 + px[i]) | 0;
        return h;
      };
      const project = (assetId: 'good' | 'bad', props = {}) => {
        const v1 = core.makeTrack('video', 0);
        const a1 = core.makeTrack('audio', 0);
        const clip = { assetId, start: 0, duration: frames, ...props };
        return core.applyEdits(core.emptyProject({ width: 320, height: 180 }), [
          { op: 'addTrack', track: v1 },
          { op: 'addTrack', track: a1 },
          { op: 'addAsset', asset: assets[assetId] },
          { op: 'addClip', clip: core.makeClip('video', v1.id, clip) },
          { op: 'addClip', clip: core.makeClip('audio', a1.id, clip) },
        ]);
      };
      const want: number[] = [];
      lab.sources.sequential = true;
      for (let f = 0; f < frames; f++) want.push(hash((await lab.renderFrame(project('good'), f)).pixels));
      const kit = {
        project,
        /** Which frame of the good film this is: -1 for a picture that is none of them. */
        which: (px: Uint8Array): number => want.lastIndexOf(hash(px)),
        /** For every frame asked for, in that order, the one that is shown and what is said of it. */
        async look(asked: number[], sequential: boolean, direction = 1) {
          lab.init(320, 180);
          lab.sources.sequential = sequential;
          lab.sources.direction = direction;
          const p = project('bad');
          const shown: number[] = [];
          const said: (string | null)[] = [];
          const started = performance.now();
          let slowest = 0;
          for (const f of asked) {
            const before = performance.now();
            const desc = core.resolveFrame(p, f);
            const [problem] = await lab.sources.prepare(p, desc, true);
            lab.compositor.render(p, desc, lab.sources, {});
            slowest = Math.max(slowest, performance.now() - before);
            shown.push(kit.which(lab.compositor.readPixels()));
            said.push(problem ? `${problem.reason} ${problem.lost}${problem.cut ? ' cut' : ''}` : null);
          }
          const ms = performance.now() - started;
          return { shown, said, ms, slowest, losses: lab.sources.losses.of('bad') };
        },
      };
      (window as any).kit = kit;
    },
    [name, bad.toString('base64'), FRAMES] as const,
  );
}

const whole = (from = 0, to = FRAMES): number[] => Array.from({ length: to - from }, (_, i) => from + i);

test('a damaged stretch costs that stretch, and the picture is back at the next key frame', async ({
  page,
}) => {
  // The packets from frame 42 to 48 hold nothing but zeros.
  await openWith(page, 'testsrc.mp4', await damaged('testsrc.mp4', [[1.4, 1.6]]));
  const r = await page.evaluate(async (all) => {
    const { kit } = window as any;
    const seeks = [51, 52, 45, 62, 40, 3, 110, 75, 58, 119];
    return {
      played: await kit.look(all, true),
      seeks,
      sought: await kit.look(seeks, false),
      back: await kit.look([...all].reverse(), false),
    };
  }, whole());
  // Playing on: right up to a few frames in front of the damage, which a decoder that breaks off
  // takes with it, then the last good one, and right again from the key frame at two seconds on.
  const { shown, said, losses } = r.played;
  const last = shown.findIndex((f: number, i: number) => f !== i) - 1;
  expect(last).toBeGreaterThanOrEqual(36);
  expect(last).toBeLessThan(42);
  expect(shown).toEqual([...whole(0, last + 1), ...whole(last + 1, 60).map(() => last), ...whole(60)]);
  expect(said.map((s: string | null, i: number) => (s ? i : -1)).filter((i: number) => i >= 0)).toEqual(
    whole(last + 1, 60),
  );
  expect(new Set(said)).toEqual(new Set([null, 'decode-error stretch']));
  expect(losses).toHaveLength(1);
  expect(losses[0].from).toBeCloseTo((last + 1) / 30, 2);
  expect(losses[0].to).toBeCloseTo(2, 3);
  expect(losses[0].cause).toBeTruthy();
  // It is looked into once and not at every frame.
  expect(r.played.ms).toBeLessThan(8000);

  // Jumping about gives the same, in whatever order.
  r.seeks.forEach((f, i) => {
    if (f <= last || f >= 60) expect(r.sought.shown[i], `frame ${f}`).toBe(f);
    else {
      expect(r.sought.said[i], `frame ${f}`).toBe('decode-error stretch');
      expect(r.sought.shown[i], `frame ${f}`).toBeGreaterThanOrEqual(30);
      expect(r.sought.shown[i], `frame ${f}`).toBeLessThan(42);
    }
  });
  // And so does playing backwards.
  const backwards = [...r.back.shown].reverse();
  expect(backwards.slice(60)).toEqual(whole(60));
  expect(backwards.slice(0, 36)).toEqual(whole(0, 36));
});

test('a damaged key frame costs the time until the next one, at the front of the file as well', async ({
  page,
}) => {
  await openWith(page, 'testsrc.mp4', await damaged('testsrc.mp4', [[1, 1.01]]));
  const inside = await page.evaluate((all) => (window as any).kit.look(all, true), whole());
  expect(inside.shown.slice(60)).toEqual(whole(60));
  expect(inside.shown.slice(0, 26)).toEqual(whole(0, 26));
  // Held for the whole second: nothing of it can be decoded without the picture it builds on.
  expect(new Set(inside.shown.slice(30, 60)).size).toBe(1);
  expect(inside.losses).toHaveLength(1);
  expect(inside.losses[0].to).toBeCloseTo(2, 3);

  await openWith(page, 'testsrc.webm', await damaged('testsrc.webm', [[0, 0.01]]));
  const [front, sought] = await page.evaluate(async (all) => {
    const { kit } = window as any;
    return [await kit.look(all, true), await kit.look([100, 12, 31, 5, 100], false)];
  }, whole());
  expect(front.shown.slice(30)).toEqual(whole(30));
  // There is no good frame before it, so there is none to hold.
  expect(front.shown.slice(0, 30)).toEqual(whole(0, 30).map(() => -1));
  expect(front.losses).toMatchObject([{ from: 0 }]);
  expect(front.losses[0].to).toBeCloseTo(1, 3);
  // Nor is one from later in the film to be seen there, whatever was looked at before.
  expect(sought.shown).toEqual([100, -1, 31, -1, 100]);
});

test('damage to the file around the pictures costs no more than damage to a picture', async ({ page }) => {
  await openWith(page, 'testsrc.webm', await unreadable('testsrc.webm', 1.4));
  const r = await page.evaluate(
    async ([all, settings]) => {
      const { lab, kit } = window as any;
      const out = await lab.exportBase64(kit.project('bad'), settings);
      const bytes = await (await fetch(`data:video/webm;base64,${out.base64}`)).arrayBuffer();
      const heard = await new OfflineAudioContext(2, 1, 48000).decodeAudioData(bytes);
      return {
        played: await kit.look(all, true),
        rewound: await kit.look([...all].reverse(), false, -1),
        seeks: await kit.look([45, 70, 119, 45, 5], false),
        frames: out.frames,
        lost: out.warnings.map((w: any) => `${w.part} ${w.lost}`),
        end: heard
          .getChannelData(0)
          .slice(3.5 * 48000)
          .some((x: number) => Math.abs(x) > 0.02),
      };
    },
    [whole(), EXPORT] as const,
  );
  const { shown, losses } = r.played;
  // None of the pictures that lie together with that one can be got at, and those the decoder was still
  // at work on when that turned out are gone with them. What comes behind is there.
  const last = shown.findIndex((f: number, i: number) => f !== i) - 1;
  expect(last).toBeGreaterThanOrEqual(0);
  expect(last).toBeLessThan(30);
  expect(shown).toEqual([...whole(0, last + 1), ...whole(last + 1, 60).map(() => last), ...whole(60)]);
  expect([...r.rewound.shown].reverse().slice(60)).toEqual(whole(60));
  expect(r.seeks.shown.filter((_: number, i: number) => i !== 0 && i !== 3)).toEqual([70, 119, 5]);
  expect(losses).toHaveLength(1);
  expect(losses[0].to).toBeCloseTo(2, 2);
  expect(r.frames).toBe(FRAMES);
  expect(r.lost.sort()).toEqual(['audio stretch', 'video stretch']);
  expect(r.end).toBe(true);
});

test('a key frame in one second after the other that does not decode holds nobody up', async ({ page }) => {
  await openWith(
    page,
    'testsrc.mp4',
    await damaged('testsrc.mp4', [
      [1, 1.01],
      [2, 2.01],
    ]),
  );
  const r = await page.evaluate(async (all) => {
    const { kit } = window as any;
    const back = [...all].reverse();
    return {
      played: await kit.look(all, true),
      back: await kit.look(back, false),
      rewound: await kit.look(back, false, -1),
      sought: await kit.look([100, 40, 95, 65, 5, 70, 29, 91], false),
    };
  }, whole());
  for (const [way, { shown, said, slowest }] of Object.entries(r)) {
    // An engine that waits for what does not come gives up on a frame after eight seconds.
    expect(slowest, way).toBeLessThan(3000);
    expect(new Set(said), way).toEqual(new Set([null, 'decode-error stretch']));
    if (way === 'sought') continue;
    const frames = way === 'played' ? shown : [...shown].reverse();
    expect(frames.slice(90), way).toEqual(whole(90));
    expect(frames.slice(0, 26), way).toEqual(whole(0, 26));
  }
  expect(r.sought.shown.filter((_: number, i: number) => ![1, 3, 5, 6].includes(i))).toEqual([
    100, 95, 5, 91,
  ]);
  // In the damage it is the last good frame or none, and not what happened to be looked at before.
  for (const i of [1, 3, 5])
    expect(r.sought.shown[i] === -1 || Math.abs(r.sought.shown[i] - 28) < 4, `seek ${i}`).toBe(true);

  // Times in WebM are rounded: the last good frame of these ends a hair after the next is asked for.
  await openWith(page, 'testsrc.webm', await damaged('testsrc.webm', [[1.36, 1.38]]));
  for (const direction of [1, -1]) {
    const { shown, slowest } = await page.evaluate(
      ([back, direction]) => (window as any).kit.look(back, false, direction),
      [whole().reverse(), direction] as const,
    );
    expect(slowest).toBeLessThan(3000);
    expect(shown.reverse()).toEqual([...whole(0, 41), ...whole(41, 60).map(() => 40), ...whole(60)]);
  }
});

test('a picture the decoder leaves out without a word costs that picture and no other', async ({ page }) => {
  // One bit of the key frame at a second says now that it is not to be shown.
  const file = await rewritten('testsrc.webm', (p, part) => [
    part === 'video' && Math.abs(p.timestamp - 1) < 0.01 ? unshown(p) : p,
  ]);
  await openWith(page, 'testsrc.webm', file);
  const r = await page.evaluate(async (all) => {
    const { kit } = window as any;
    const back = [...all].reverse();
    const seeks = [30, 31, 29, 100, 30, 59];
    return {
      played: await kit.look(all, true),
      back: await kit.look(back, false),
      rewound: await kit.look(back, false, -1),
      seeks,
      sought: await kit.look(seeks, false),
    };
  }, whole());
  const right = whole().map((f) => (f === 30 ? 29 : f));
  expect(r.played.shown).toEqual(right);
  expect(r.played.said).toEqual(whole().map((f) => (f === 30 ? 'decode-error stretch' : null)));
  expect(r.played.losses).toEqual([{ from: expect.closeTo(1, 3), to: expect.closeTo(31 / 30, 2) }]);
  for (const way of [r.back, r.rewound]) {
    expect([...way.shown].reverse()).toEqual(right);
    expect([...way.said].reverse()).toEqual(r.played.said);
  }
  expect(r.sought.shown).toEqual(r.seeks.map((f) => right[f]));
});

test('where nothing comes of the last packets of a file the picture ends, and that is said', async ({
  page,
}) => {
  // The decoder takes them all and gives no picture and no error, as AV1's does with zeros.
  let key: Parameters<typeof unshown>[0];
  const file = await rewritten('testsrc.webm', (p, part) => {
    if (part === 'audio') return [p];
    if (p.type === 'key') key = p;
    return [p.timestamp < 3.39 ? p : unshown(key.clone({ timestamp: p.timestamp, type: 'delta' }))];
  });
  await openWith(page, 'testsrc.webm', file);
  const r = await page.evaluate(
    async ([all, settings]) => {
      const { lab, kit } = window as any;
      const out = await lab.exportBase64(kit.project('bad'), { ...settings, includeAudio: false });
      return {
        played: await kit.look(all, true),
        sought: await kit.look([110, 20, 119], false),
        frames: out.frames,
        warnings: out.warnings,
      };
    },
    [whole(), EXPORT] as const,
  );
  const ends = r.played.shown.findIndex((f: number, i: number) => f !== i);
  expect(ends).toBeGreaterThan(100);
  expect(ends).toBeLessThan(104);
  expect(r.played.said.slice(ends)).toEqual(whole(ends).map(() => 'decode-error rest'));
  expect(r.played.losses).toEqual([{ from: expect.closeTo(ends / 30, 2), to: Infinity }]);
  expect(r.sought.shown).toEqual([ends - 1, 20, ends - 1]);
  expect(r.sought.said).toEqual(['decode-error rest', null, 'decode-error rest']);
  expect(r.frames).toBe(FRAMES);
  // Not that the file was cut off: its packets are all there.
  expect(r.warnings).toMatchObject([{ part: 'video', lost: 'rest', frame: ends }]);
  expect(r.warnings[0].cut).toBeUndefined();
});

test('a stretch that is not in the file any more is told from a picture that stands still', async ({
  page,
}) => {
  // What is left of a damaged WebM: nothing from there to the next place at which it can be read.
  const between = (at: number) => at > 1.21 && at < 1.99;
  const gone = await rewritten('testsrc.webm', (p) => (between(p.timestamp) ? [] : [p]));
  await openWith(page, 'testsrc.webm', gone);
  const look = async (all: number[]) => {
    const { kit } = window as any;
    const back = [...all].reverse();
    return {
      played: await kit.look(all, true),
      back: await kit.look(back, false),
      rewound: await kit.look(back, false, -1),
      sought: await kit.look([100, 50, 10], false),
    };
  };
  const r = await page.evaluate(look, whole());
  const right = whole().map((f) => (f > 36 && f < 60 ? 36 : f));
  const said = whole().map((f) => (f > 36 && f < 60 ? 'decode-error stretch' : null));
  expect(r.played.shown).toEqual(right);
  expect(r.played.said).toEqual(said);
  expect(r.played.losses).toEqual([{ from: expect.closeTo(37 / 30, 2), to: expect.closeTo(2, 2) }]);
  for (const way of [r.back, r.rewound]) {
    expect([...way.shown].reverse()).toEqual(right);
    expect([...way.said].reverse()).toEqual(said);
  }
  expect(r.sought.shown).toEqual([100, 36, 10]);
  expect(r.sought.said).toEqual([null, 'decode-error stretch', null]);
  // Wherever the runs join in which a film is decoded that goes backwards: from 83 on, at frame 60.
  for (const from of [76, 82, 83, 84]) {
    const { said: told } = await page.evaluate(
      (frames) => (window as any).kit.look(frames, false, -1),
      whole(40, from + 1).reverse(),
    );
    expect([...told].reverse(), `from ${from}`).toEqual(said.slice(40, from + 1));
  }

  // Where a file holds its pictures in another order than they are shown in, sound lies ahead of them.
  const ahead = await rewritten('testsrc.webm', (p, part) =>
    p.timestamp > (part === 'audio' ? 1.01 : 1.21) && p.timestamp < 1.99 ? [] : [p],
  );
  await openWith(page, 'testsrc.webm', ahead);
  const { played } = await page.evaluate(look, whole());
  expect(played.shown).toEqual(right);
  expect(played.said).toEqual(said);

  // A recording of a screen on which nothing moves has no pictures for a while either. Its sound goes on,
  // or it is over at that very place.
  for (const [stillFrom, soundEnds] of [
    [1.21, 4],
    [1.72, 4],
    [1.21, 1.21],
  ]) {
    const still = await rewritten('testsrc.webm', (p, part) => {
      if (part === 'audio') return p.timestamp < soundEnds ? [p] : [];
      return p.timestamp > stillFrom && p.timestamp < 1.99 ? [] : [p];
    });
    await openWith(page, 'testsrc.webm', still);
    for (const way of Object.values(await page.evaluate(look, whole()))) {
      expect(new Set(way.said)).toEqual(new Set([null]));
      expect(way.losses).toEqual([]);
    }
  }
});

test('pictures a film holds only for others to build on do not put it out of step', async ({ page }) => {
  // As encoders write them that look ahead: a picture that is never shown, in a packet of its own.
  const file = await rewritten('testsrc.webm', (p, part) =>
    part === 'video' && p.type === 'key' ? [unshown(p), p] : [p],
  );
  await openWith(page, 'testsrc.webm', file);
  const r = await page.evaluate(async (all) => {
    const { kit } = window as any;
    return { played: await kit.look(all, true), sought: await kit.look([75, 0, 60, 119, 30, 31], false) };
  }, whole());
  expect(r.played.shown).toEqual(whole());
  expect(r.played.said).toEqual(whole().map(() => null));
  expect(r.played.losses).toEqual([]);
  expect(r.sought.shown).toEqual([75, 0, 60, 119, 30, 31]);
});

test('sound behind a gap in the file comes when the file says, in the page and from the worker', async ({
  page,
}) => {
  const file = await rewritten('testsrc.webm', (p, part) =>
    part === 'audio' && p.timestamp > 1.39 && p.timestamp < 1.999 ? [] : [p],
  );
  await openWith(page, 'testsrc.webm', file);
  const r = await page.evaluate(async (settings) => {
    const { lab, kit } = window as any;
    const out = await lab.exportBase64(kit.project('bad'), {
      ...settings,
      container: 'wav',
      audioCodec: 'pcm-s16',
      includeVideo: false,
    });
    const samples = await (await fetch(`data:audio/wav;base64,${out.base64}`)).arrayBuffer();
    const { length, sampleRate, ...heard } = await new OfflineAudioContext(2, 1, 48000)
      .decodeAudioData(samples)
      .then((b) => ({ length: b.length, sampleRate: b.sampleRate, left: b.getChannelData(0) }));
    const loud: boolean[] = [];
    for (let at = 0; at + sampleRate / 10 <= length; at += sampleRate / 10)
      loud.push(heard.left.subarray(at, at + sampleRate / 10).some((x) => Math.abs(x) > 0.02));

    const media = await lab.library.open('bad');
    const read = async (from: number, to?: number) => {
      const times: number[] = [];
      let end = 0;
      for await (const wb of media.offPage.buffers(from, to)) {
        times.push(wb.timestamp);
        end = wb.timestamp + wb.duration;
      }
      return { first: times[0], end, count: times.length };
    };
    return { loud, warnings: out.warnings, whole: await read(0), behind: await read(2.05, 2.3) };
  }, EXPORT);
  // Silent for as long as there is nothing, and heard to the end.
  expect(r.loud).toEqual(Array.from({ length: 40 }, (_, i) => i < 14 || i > 19));
  expect(r.warnings).toEqual([]);
  expect(r.whole.end).toBeCloseTo(4, 1);
  // A decoder starts on packets from in front of the gap there, and still knows where it is.
  expect(r.behind.first).toBeGreaterThan(2.02);
  expect(r.behind.first).toBeLessThanOrEqual(2.05);
  expect(r.behind.count).toBeGreaterThan(11);
});

test('the preview plays on past damage, knows where it is, and an export names it once', async ({ page }) => {
  await openWith(page, 'testsrc.mp4', await damaged('testsrc.mp4', [[1.4, 1.6]]));
  const r = await page.evaluate(async (settings) => {
    const { lab, kit } = window as any;
    const { engine } = lab;
    const project = kit.project('bad');

    const drawn: number[] = [];
    const compositor = engine.Compositor.prototype;
    const { render } = compositor;
    compositor.render = function (...args: unknown[]) {
      const stats = render.apply(this, args);
      drawn.push(kit.which(this.readPixels()));
      return stats;
    };
    const out = await lab.exportBase64(project, { ...settings, includeAudio: false });
    compositor.render = render;
    // Of a part of the film that ends within the damage, all of the rest is without a picture.
    const range = { in: 10, out: 50 };
    const part = await lab.exportBase64(project, { ...settings, includeAudio: false, range });

    let starts = 0;
    const sink = engine.VideoSampleSink.prototype;
    const { samples } = sink;
    sink.samples = function (...args: unknown[]) {
      starts++;
      return samples.apply(this, args);
    };
    const canvas = document.createElement('canvas');
    document.body.append(canvas);
    const player = new engine.Player(canvas, project, lab.resolver);
    player.setQuality(1);
    const told: string[] = [];
    player.pictureLosses.onChange = (id: string) => told.push(id);
    player.seek(20);
    await new Promise((res) => setTimeout(res, 500));
    player.play();
    const until = performance.now() + 20_000;
    while (performance.now() < until && player.getFrame() < 100)
      await new Promise((res) => requestAnimationFrame(res));
    player.pause();
    const played = { frame: player.getFrame(), starts, losses: player.pictureLosses.of('bad') };

    // The frame it stopped at is right, and stays right.
    await new Promise((res) => setTimeout(res, 500));
    const at = { frame: player.getFrame(), starts: starts - played.starts };
    player.dispose();
    canvas.remove();
    sink.samples = samples;
    return {
      drawn,
      frames: out.frames,
      warnings: out.warnings,
      reported: out.reported,
      part,
      played,
      told,
      at,
    };
  }, EXPORT);
  expect(r.frames).toBe(FRAMES);
  expect(r.drawn.slice(60)).toEqual(whole(60));
  expect(r.drawn.slice(0, 36)).toEqual(whole(0, 36));
  expect(r.warnings).toMatchObject([
    {
      part: 'video',
      reason: 'decode-error',
      lost: 'stretch',
      message:
        'A stretch of the picture in “testsrc.mp4” could not be decoded, so the export holds the last good frame there, or leaves it out where there is none.',
    },
  ]);
  expect(r.reported).toHaveLength(1);
  expect(r.warnings[0].frame).toBeGreaterThan(35);
  expect(r.warnings[0].frame).toBeLessThan(42);
  expect(r.part.frames).toBe(40);
  expect(r.part.warnings).toMatchObject([{ part: 'video', lost: 'rest', frame: r.warnings[0].frame }]);

  expect(r.played.frame).toBeGreaterThanOrEqual(100);
  expect(r.played.losses).toMatchObject([{ cause: expect.any(String) }]);
  expect(r.played.losses[0].to).toBeCloseTo(2, 3);
  expect(new Set(r.told)).toEqual(new Set(['bad']));
  // One start for where it was sought to, a few to find the edges of the damage, and no more.
  expect(r.played.starts).toBeLessThan(12);
  expect(r.at.starts).toBeLessThanOrEqual(1);
});

test('a part of a file that cannot be read costs that part, as damage does', async ({ page }) => {
  // The disk fails in the middle of the second second. Everything else on it can be read.
  const file = readFileSync(join(FIXTURES, 'testsrc.mp4'));
  const { offset } = (await packetsOf(file)).find((p) => p.part === 'video' && p.at > 1.45)!;
  await openWith(page, 'testsrc.mp4', file);
  const r = await page.evaluate(
    async ([all, bad, settings]) => {
      const { lab, kit } = window as any;
      const { engine } = lab;
      const fails = (from: number, to: number) => from <= bad && to > bad;
      const error = () => new DOMException('The file could not be read.', 'NotReadableError');
      class OnBadDisk extends Blob {
        constructor(
          readonly whole: Blob,
          readonly from = 0,
          readonly to = whole.size,
        ) {
          super([whole.slice(from, to)], { type: whole.type });
        }
        override slice(from = 0, to = this.size) {
          return new OnBadDisk(this.whole, this.from + from, Math.min(this.to, this.from + to)) as Blob;
        }
        override async arrayBuffer() {
          if (fails(this.from, this.to)) throw error();
          return this.whole.slice(this.from, this.to).arrayBuffer();
        }
        override stream(): ReadableStream<Uint8Array<ArrayBuffer>> {
          let pos = this.from;
          return new ReadableStream({
            pull: async (out) => {
              const next = Math.min(this.to, pos + 50_000);
              if (pos >= this.to) return out.close();
              if (fails(pos, next)) return out.error(error());
              out.enqueue(new Uint8Array(await this.whole.slice(pos, next).arrayBuffer()));
              pos = next;
            },
          });
        }
      }
      lab.files.set('bad', new OnBadDisk(lab.files.get('bad')));
      const gone: string[] = [];
      const played = await kit.look(all, true);
      const back = await kit.look([...all].reverse(), false, -1);
      const project = kit.project('bad');
      const out = await lab.exportBase64(project, settings);

      const canvas = document.createElement('canvas');
      const player = new engine.Player(canvas, project, lab.resolver);
      const { onGone } = player.library;
      player.library.onGone = (id: string) => (gone.push(id), onGone(id));
      player.seek(20);
      player.play();
      const until = performance.now() + 20_000;
      while (performance.now() < until && player.getFrame() < 100)
        await new Promise((res) => requestAnimationFrame(res));
      const preview = { frame: player.getFrame(), losses: player.pictureLosses.of('bad') };
      player.dispose();
      return { played, back, gone, preview, frames: out.frames, warnings: out.warnings };
    },
    [whole(), offset, EXPORT] as const,
  );
  const lost = r.played.said.indexOf('decode-error stretch');
  expect(lost).toBeGreaterThan(35);
  expect(lost).toBeLessThanOrEqual(45);
  // The last good frame stands until the next key frame, and that is said of the part it stands in.
  const right = whole().map((f) => (f >= lost && f < 60 ? lost - 1 : f));
  expect(r.played.shown).toEqual(right);
  expect(r.played.said).toEqual(whole().map((f) => (f >= lost && f < 60 ? 'decode-error stretch' : null)));
  expect(r.back.shown.slice(0, 60)).toEqual(whole(60).reverse());
  expect(r.preview.frame).toBeGreaterThanOrEqual(100);
  for (const [loss, ...others] of [r.played.losses, r.back.losses, r.preview.losses]) {
    expect(others).toEqual([]);
    expect(loss.from).toBeLessThanOrEqual(1.5);
    expect(loss.to).toBeCloseTo(2, 2);
  }
  expect(r.frames).toBe(FRAMES);
  expect(r.warnings.filter((w: any) => w.part === 'video')).toMatchObject([
    { reason: 'decode-error', lost: 'stretch', frame: lost },
  ]);
  // The file has not gone: no other copy of it is looked for.
  expect(r.gone).toEqual([]);
});

test('an export looks for another copy of a file that goes from the device meanwhile', async ({ page }) => {
  await openWith(page, 'testsrc.mp4', readFileSync(join(FIXTURES, 'testsrc.mp4')));
  const r = await page.evaluate(async (settings) => {
    const { lab, kit } = window as any;
    const { engine } = lab;
    const project = kit.project('bad');
    const whole: Blob = lab.files.get('bad');
    /** A file on a stick that is pulled out when `out` is set. */
    class OnStick extends Blob {
      constructor(
        readonly file: Blob,
        readonly stick: { out: boolean },
      ) {
        super([file], { type: file.type });
      }
      private there(): void {
        if (this.stick.out) throw new DOMException('It is not there any more.', 'NotFoundError');
      }
      override slice(from?: number, to?: number) {
        return new OnStick(this.file.slice(from, to), this.stick) as Blob;
      }
      override async arrayBuffer() {
        this.there();
        return this.file.arrayBuffer();
      }
      override stream(): ReadableStream<Uint8Array<ArrayBuffer>> {
        const { file } = this;
        let pos = 0;
        return new ReadableStream({
          pull: async (out) => {
            if (pos >= file.size) return out.close();
            this.there();
            const next = Math.min(file.size, pos + 20_000);
            out.enqueue(new Uint8Array(await file.slice(pos, next).arrayBuffer()));
            pos = next;
          },
        });
      }
    }
    /** The film exported while its file goes in the first frame: `then` is what there is of it afterwards. */
    const run = async (then: (() => unknown) | null, patch = {}) => {
      const stick = { out: false };
      const first = new OnStick(whole, stick);
      let asked = 0;
      const drawn: number[] = [];
      const compositor = engine.Compositor.prototype;
      const { render } = compositor;
      compositor.render = function (...args: unknown[]) {
        const stats = render.apply(this, args);
        drawn.push(kit.which(this.readPixels()));
        if (then) stick.out = true;
        return stats;
      };
      try {
        const out = await engine.exportProject(
          project,
          async () => (asked++, stick.out ? then!() : { blob: first }),
          { ...settings, ...patch },
          {},
        );
        const sound = await new AudioContext({ sampleRate: 48000 }).decodeAudioData(
          await out.blob.arrayBuffer(),
        );
        const samples = sound.getChannelData(0);
        // How loud each half second of it is.
        const loud = Array.from({ length: 8 }, (_, i) => {
          const part = samples.slice(i * 24000, (i + 1) * 24000);
          return Math.sqrt(part.reduce((sum, v) => sum + v * v, 0) / part.length);
        });
        const said = out.warnings.map((w: any) => `${w.part} ${w.reason} ${w.frame}`);
        return { drawn, loud, said, asked };
      } finally {
        compositor.render = render;
      }
    };
    return {
      stays: await run(null),
      other: await run(() => ({ blob: whole })),
      server: await run(() => ({ url: URL.createObjectURL(whole) })),
      none: await run(() => null),
    };
  }, EXPORT);
  expect(r.stays.drawn).toEqual(whole());
  expect(r.stays.loud.every((l: number) => l > 0.01)).toBe(true);
  // From another copy on this device or from the server: nothing of it is to be seen or heard.
  for (const way of [r.other, r.server]) {
    expect(way.drawn).toEqual(whole());
    expect(way.said).toEqual([]);
    way.loud.forEach((l: number, i: number) => expect(l, `half second ${i}`).toBeCloseTo(r.stays.loud[i], 2));
    expect(way.asked).toBe(2);
  }
  // And when there is none, that is what is said of it.
  expect(r.none.said).toEqual([expect.stringMatching(/^video missing [1-9]\d*$/), 'audio missing 0']);
});

test('a file that was cut off says where it ends, in the picture and in the sound', async ({ page }) => {
  const file = readFileSync(join(FIXTURES, 'testsrc.mp4'));
  const packets = await packetsOf(file);
  // Cut in the middle of the packet of frame 72.
  const broken = packets.find((p) => p.part === 'video' && p.at > 2.39)!;
  const at = broken.offset + Math.floor(broken.size / 2);
  const there = (part: 'video' | 'audio') =>
    packets.filter((p) => p.part === part && p.offset + p.size <= at).length;
  await openWith(page, 'testsrc.mp4', file.subarray(0, at));
  const r = await page.evaluate(
    async ([all, settings]) => {
      const { lab, kit } = window as any;
      const { engine } = lab;
      const project = kit.project('bad');
      const media = await lab.library.get('bad');
      const ends = { video: media.videoEnds, audio: media.audioEnds };
      const good = await lab.library.get('good');
      const played = await kit.look(all, true);
      const behind = await kit.look([110, 3, 100], false);
      const out = await lab.exportBase64(project, settings);

      const canvas = document.createElement('canvas');
      const player = new engine.Player(canvas, project, lab.resolver);
      const heard: any[] = [];
      player.onAudioProblem = (p: any) => heard.push({ lost: p.lost, at: p.at, cut: p.cut });
      // From before the place where the sound ends, and from behind it, where a machine that is late
      // begins in the first case as well.
      for (const [from, to] of [
        [60, 110],
        [80, 110],
      ]) {
        player.seek(from);
        player.play();
        const until = performance.now() + 15_000;
        while (performance.now() < until && player.getFrame() < to)
          await new Promise((res) => requestAnimationFrame(res));
        player.pause();
      }
      const losses = player.pictureLosses.of('bad');
      player.dispose();
      return {
        ends,
        whole: [good.videoEnds, good.audioEnds],
        played,
        behind,
        warnings: out.warnings,
        frames: out.frames,
        heard,
        losses,
      };
    },
    [whole(), EXPORT] as const,
  );
  expect(r.whole).toEqual([null, null]);
  // How much is there, by the packets that lie in front of the cut.
  const frames = there('video');
  expect(frames).toBeGreaterThan(60);
  expect(r.ends.video).toBeCloseTo(frames / 30, 2);
  expect(r.ends.audio).toBeGreaterThan(2);
  expect(r.ends.audio).toBeLessThan(2.6);

  // The last picture there is stands, and it is said from the first frame that is not in the file on.
  expect(r.played.shown).toEqual([...whole(0, frames), ...whole(frames).map(() => frames - 1)]);
  expect(r.played.said).toEqual(whole().map((f) => (f < frames ? null : 'decode-error rest cut')));
  expect(r.played.losses).toEqual([{ from: expect.closeTo(frames / 30, 2), to: Infinity, cut: true }]);
  expect(r.behind.shown).toEqual([frames - 1, 3, frames - 1]);

  expect(r.frames).toBe(FRAMES);
  expect(
    r.warnings.map((w: any) => ({ part: w.part, lost: w.lost, cut: w.cut, message: w.message })),
  ).toEqual([
    {
      part: 'video',
      lost: 'rest',
      cut: true,
      message:
        '“testsrc.mp4” is incomplete: its picture ends too early, so the export holds the last frame there is.',
    },
    {
      part: 'audio',
      lost: 'rest',
      cut: true,
      message: '“testsrc.mp4” is incomplete: its sound ends too early, so the export is silent from there.',
    },
  ]);
  const [video, audio] = r.warnings;
  expect(video.frame).toBe(frames);
  expect(audio.frame).toBeCloseTo(r.ends.audio * 30, -0.5);

  const end = { lost: 'rest', at: expect.closeTo(r.ends.audio, 2), cut: true };
  expect(r.heard).toEqual([end, end]);
  expect(r.losses).toMatchObject([{ cut: true }]);
});

test('a sound that breaks off is told of by all that make the finished sound, which the limiter holds', async ({
  page,
}) => {
  const file = readFileSync(join(FIXTURES, 'testsrc.mp4'));
  const packets = await packetsOf(file);
  const { offset } = packets.find((p) => p.part === 'video' && p.at > 2.39)!;
  await openWith(page, 'testsrc.mp4', file.subarray(0, offset + 10));
  const r = await page.evaluate(
    async ([settings, frames]) => {
      const { lab, kit } = window as any;
      const { core, engine } = lab;
      // The same sound whole on a second track, which goes down where somebody speaks on the first,
      // and all of it far too loud.
      const said = kit.project('bad');
      const [a1] = Object.values(said.tracks).filter((t: any) => t.kind === 'audio') as any[];
      const a2 = { ...core.makeTrack('audio', 1), duck: { ...core.DEFAULT_DUCK, enabled: true } };
      const music = core.makeClip('audio', a2.id, { assetId: 'good', start: 0, duration: frames });
      const project = core.applyEdits(said, [
        { op: 'addAsset', asset: kit.project('good').assets.good },
        { op: 'updateTrack', id: a1.id, patch: { speech: true } },
        { op: 'addTrack', track: a2 },
        { op: 'addClip', clip: music },
        { op: 'settings', patch: { masterVolume: 24 } },
      ]);
      const short = ({ lost, at, cut, key, clipId }: any) => ({ lost, at, cut, clip: key ?? clipId });

      const speech = new engine.SpeechFinder(lab.library);
      await speech.ready(core.speechFiles(project));
      const missed: any[] = [];
      const profile = await engine.measureMix(project, lab.library, {
        speech,
        onProblem: (p: any) => missed.push(short(p)),
      });
      const wav = { container: 'wav', audioCodec: 'pcm-s16', includeVideo: false };
      const out = await lab.exportBase64(project, { ...settings, ...wav });
      const bytes = Uint8Array.from(atob(out.base64), (c) => c.charCodeAt(0));
      const view = new DataView(bytes.buffer);
      let at = 12;
      while (view.getUint32(at, false) !== 0x64617461) at += 8 + view.getUint32(at + 4, true);
      const samples = view.getUint32(at + 4, true) / 4;
      const peaks = [0, 0];
      for (let i = 0; i < samples * 2; i++) {
        const half = i < samples ? 0 : 1;
        peaks[half] = Math.max(peaks[half], Math.abs(view.getInt16(at + 8 + i * 2, true)) / 32768);
      }

      const player = new engine.Player(document.createElement('canvas'), project, lab.resolver);
      player.speech = speech;
      const heard: any[] = [];
      player.onAudioProblem = (p: any) => heard.push(short(p));
      player.seek(45);
      player.play();
      const until = performance.now() + 15_000;
      let highest = 0;
      while (performance.now() < until && player.getFrame() < 110) {
        highest = Math.max(highest, ...player.levels().master);
        await new Promise((res) => requestAnimationFrame(res));
      }
      const played = { limits: player.limits, highest, seconds: player.loudness().seconds };
      player.dispose();
      speech.dispose();
      const { audioEnds } = await lab.library.get('bad');
      return {
        missed,
        listened: core.speechFiles(project),
        reduction: core.profileThrough(profile, project.settings).reduction,
        warnings: out.warnings.map(({ part, lost, cut, frame }: any) => ({ part, lost, cut, frame })),
        samples,
        peaks,
        heard,
        played,
        audioEnds,
      };
    },
    [EXPORT, FRAMES] as const,
  );
  const ceiling = 10 ** (-1 / 20);
  // Whoever measures is told of each stretch that is rendered, here of the one there is.
  expect(r.listened).toEqual(['bad']);
  expect(r.missed).toEqual([
    { lost: 'rest', at: expect.closeTo(r.audioEnds, 1), cut: true, clip: expect.any(String) },
  ]);
  expect(r.reduction).toBeGreaterThan(3);
  // The file is as long as the film, as loud as it may be to its end, and says once what is missing.
  expect(r.samples).toBe(4 * 48000);
  for (const peak of r.peaks) {
    expect(peak).toBeGreaterThan(ceiling / 2);
    expect(peak).toBeLessThan(ceiling + 0.01);
  }
  expect(r.warnings).toEqual([
    { part: 'audio', lost: 'rest', cut: true, frame: expect.closeTo(r.audioEnds * 30, -0.5) },
  ]);
  expect(r.heard).toEqual(r.missed);
  expect(r.played.limits).toBe(true);
  expect(r.played.highest).toBeGreaterThan(ceiling / 2);
  expect(r.played.highest).toBeLessThan(ceiling + 0.01);
  expect(r.played.seconds).toBeGreaterThan(1);
});
