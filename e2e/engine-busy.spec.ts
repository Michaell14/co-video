import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test, type Page } from '@playwright/test';
import { noReloads, openLab, trackErrors } from './helpers';

/**
 * Sound on a page that is short of time, driven through the engine lab page: what a preview plays,
 * and what a microphone is recorded as. A browser's decoder is told of its next packet once between
 * two frames, and hands over a microphone's sound at the same pace: a page that has always the next
 * frame to draw gives neither more turns than that. Here every frame is made to take 40 ms, twice
 * as long as the packets of the sample's music last.
 *
 * How late a clip is then heard is up to the machine. That it comes to be heard, and goes on, is
 * not: what the mixer has its sources play is looked at until there is enough of it.
 */

let errors: string[];
test.beforeEach(async ({ page }) => {
  errors = trackErrors(page);
  await noReloads(page);
  await openLab(page);
  await page.evaluate(() => void (window as any).lab.init(160, 90));
});
test.afterEach(() => {
  expect(errors).toEqual([]);
});

interface Heard {
  /** The longest stretch that was heard without a break, and the loudest the mix was (seconds, amplitude). */
  longest: number;
  level: number;
}

/**
 * Plays a clip of the sample's music, eleven seconds long, twice over, while every frame of the
 * page takes `frame` ms. A play is over once `enough` seconds were heard without a break.
 */
function playBusy(page: Page, change: object, rate: number, frame = 40, enough = 2): Promise<Heard[]> {
  return page.evaluate(
    async ({ change, rate, frame, enough }) => {
      const { lab } = window as any;
      const { core, engine } = lab;
      const asset = await lab.addFile('music', '/samples/pulse.ogg', 'pulse.ogg');
      const track = core.makeTrack('audio', 0);
      const clip = core.makeClip('audio', track.id, { assetId: 'music', duration: 330, ...change });
      const project = core.applyEdits(core.emptyProject({ sampleRate: rate }), [
        { op: 'addTrack', track },
        { op: 'addAsset', asset },
        { op: 'addClip', clip },
      ]);
      const ctx = new AudioContext({ sampleRate: rate });
      await ctx.resume();

      /** What the sources play, as stretches of the context's time. */
      let played: [number, number][] = [];
      const { start } = AudioBufferSourceNode.prototype;
      AudioBufferSourceNode.prototype.start = function (when = 0, offset = 0, duration = 0) {
        const from = Math.max(when, this.context.currentTime);
        played.push([from, when + duration / this.playbackRate.value]);
        return start.call(this, when, offset, duration);
      };
      /** The longest stretch without a break that is over by now. */
      const longest = (): number => {
        let [best, from, to] = [0, 0, 0];
        for (const [a, b] of [...played].sort((x, y) => x[0] - y[0])) {
          if (a - to > 0.002) from = a;
          to = Math.max(to, b);
          best = Math.max(best, Math.min(to, ctx.currentTime) - from);
        }
        return best;
      };

      let busy = true;
      const draw = (): void => {
        const began = performance.now();
        while (performance.now() - began < frame);
        if (busy) requestAnimationFrame(draw);
      };
      requestAnimationFrame(draw);

      const graph = new engine.AudioGraph(ctx, lab.library, true);
      const heard = [];
      for (let play = 0; play < 2; play++) {
        played = [];
        let level = 0;
        const t0 = ctx.currentTime;
        graph.start(project, { startSec: 0, t0, rate: 1, endSec: 11 });
        void graph.pump();
        const pump = setInterval(() => void graph.pump(), 200);
        while (ctx.currentTime < t0 + 11 && longest() < enough) {
          await new Promise((next) => setTimeout(next, 50));
          level = Math.max(level, ...graph.masterLevels());
        }
        clearInterval(pump);
        heard.push({ longest: longest(), level });
        graph.stop();
      }
      busy = false;
      AudioBufferSourceNode.prototype.start = start;
      graph.dispose();
      await ctx.close();
      return heard;
    },
    { change, rate, frame, enough },
  );
}

const WAYS: [name: string, change: object, rate: number][] = [
  ['as it is', {}, 48000],
  ['converted to the rate of the mix', {}, 44100],
  [
    'on a speed ramp',
    {
      ramp: [
        { m: 0, v: 0.8 },
        { m: 4, v: 1.2 },
      ],
    },
    48000,
  ],
  ['slower with its pitch kept', { speed: 0.9, keepPitch: true }, 48000],
  ['backwards', { reverse: true }, 48000],
];

for (const [name, change, rate] of WAYS) {
  test(`a clip is heard on a page that draws without a pause, played ${name}`, async ({ page }) => {
    for (const { longest, level } of await playBusy(page, change, rate)) {
      expect(longest).toBeGreaterThanOrEqual(2);
      expect(level).toBeGreaterThan(0.01);
    }
  });
}

test('a clip is heard on a page that takes a third of a second over each frame', async ({ page }) => {
  // The page's decoder takes some twenty turns to give its first: most of the clip is over by then.
  for (const { longest, level } of await playBusy(page, {}, 48000, 350)) {
    expect(longest).toBeGreaterThanOrEqual(2);
    expect(level).toBeGreaterThan(0.01);
  }
});

/** A minute of a mono tone as a WAV file. */
function minute(): Buffer {
  const rate = 48000;
  const samples = Buffer.alloc(60 * rate * 2);
  for (let i = 0; i < samples.length / 2; i++)
    samples.writeInt16LE(Math.round(8000 * Math.sin((i * 2 * Math.PI * 440) / rate)), i * 2);
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + samples.length, 4);
  head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36);
  head.writeUInt32LE(samples.length, 40);
  return Buffer.concat([head, samples]);
}

test('sound that a slow server sends is waited for, and not asked for once more', async ({ page }) => {
  // Every answer begins after 400 ms and brings a megabyte a second: ten times what is heard.
  const file = minute();
  const server = createServer((request, answer) => {
    const [, from, to] = /bytes=(\d+)-(\d*)/.exec(request.headers.range ?? 'bytes=0-')!;
    const end = to ? Math.min(file.length, Number(to) + 1) : file.length;
    let sent = Number(from);
    const cors = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': '*',
      'access-control-expose-headers': '*',
    };
    if (request.method === 'OPTIONS') return void answer.writeHead(204, cors).end();
    let sending: ReturnType<typeof setInterval>;
    const waiting = setTimeout(() => {
      answer.writeHead(206, {
        ...cors,
        'content-type': 'audio/wav',
        'content-range': `bytes ${from}-${end - 1}/${file.length}`,
        'content-length': end - sent,
      });
      sending = setInterval(() => {
        if (answer.writableLength > 1e5) return;
        answer.write(file.subarray(sent, (sent = Math.min(end, sent + 5e4))));
        if (sent < end) return;
        clearInterval(sending);
        answer.end();
      }, 50);
    }, 400);
    answer.on('close', () => {
      clearTimeout(waiting);
      clearInterval(sending);
    });
  });
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  let workers: string[] = [];
  page.on('worker', (worker) => workers.push(worker.url()));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/tone.wav`;
  /** How late a play from the start is heard, and then one from a place far on. */
  const plays = () =>
    page.evaluate(async (url) => {
      const { core, engine } = (window as any).lab;
      const track = core.makeTrack('audio', 0);
      const project = core.applyEdits(core.emptyProject({ sampleRate: 48000 }), [
        { op: 'addTrack', track },
        {
          op: 'addAsset',
          asset: {
            ...core.ASSET_DEFAULTS,
            id: 'tone',
            name: 'tone.wav',
            kind: 'audio',
            duration: 60,
            hasAudio: true,
          },
        },
        { op: 'addClip', clip: core.makeClip('audio', track.id, { assetId: 'tone', duration: 1800 }) },
      ]);
      const player = new engine.Player(document.createElement('canvas'), project, async () => ({ url }));
      player.play();
      /** How long after `began` the mix is first heard (seconds), which is ten at the most. */
      const heard = async (began: number): Promise<number> => {
        const { graph, audioCtx } = player;
        while (Math.max(...graph.masterLevels()) < 0.01 && audioCtx.currentTime < began + 10)
          await new Promise((next) => setTimeout(next, 10));
        return audioCtx.currentTime - began;
      };
      while (player.audioCtx?.state !== 'running') await new Promise((next) => setTimeout(next, 10));
      const late = [await heard(player.audioCtx.currentTime)];
      // On to a place that has not come yet, while it plays.
      await new Promise((next) => setTimeout(next, 1000));
      player.seek(1200);
      const began = player.audioCtx.currentTime;
      // What was heard up to then has left the meter.
      await new Promise((next) => setTimeout(next, 150));
      late.push(await heard(began));
      player.dispose();
      return late;
    }, url);
  try {
    // A machine that has much else to do can keep the page itself back, and then the worker is
    // right to get ready. So one play of a few has to go as they all do on one that has not.
    await expect(async () => {
      await openLab(page);
      workers = [];
      for (const seconds of await plays()) expect(seconds).toBeLessThan(2);
      // The mixer's one for sound is not started, which would read the file from its start again.
      expect(workers.filter((at) => at.includes('offpage'))).toEqual([]);
    }).toPass({ timeout: 60_000 });
  } finally {
    server.close();
  }
});

test('a voiceover recorded on a page that draws without a pause, and then stands still, is whole', async ({
  page,
}) => {
  // Chromium's fake microphone beeps every half second.
  const take = await page.evaluate(async () => {
    const { engine } = (window as any).lab;
    let busy = true;
    const hold = (ms: number): void => {
      const began = performance.now();
      while (performance.now() - began < ms);
    };
    const draw = (): void => {
      hold(40);
      if (busy) requestAnimationFrame(draw);
    };
    requestAnimationFrame(draw);
    const recorder = await engine.VoiceRecorder.start();
    await new Promise((next) => setTimeout(next, 2000));
    hold(1000);
    await new Promise((next) => setTimeout(next, 1000));
    const elapsed = recorder.elapsed();
    const file: Blob = await recorder.stop();
    busy = false;
    const sound = await new OfflineAudioContext(1, 1, 48000).decodeAudioData(await file.arrayBuffer());
    const beeps: number[] = [];
    let last = -1;
    sound.getChannelData(0).forEach((v, i) => {
      if (Math.abs(v) < 0.05) return;
      if (last < 0 || i - last > 4800) beeps.push(i / 48000);
      last = i;
    });
    return { elapsed, seconds: sound.duration, beeps };
  });
  expect(Math.abs(take.seconds - take.elapsed)).toBeLessThan(0.1);
  expect(take.beeps[0]).toBeLessThan(0.6);
  expect(take.seconds - take.beeps.at(-1)!).toBeLessThan(0.6);
  const apart = take.beeps.slice(1).map((at, i) => at - take.beeps[i]);
  for (const seconds of apart) expect(Math.abs(seconds - 0.5)).toBeLessThan(0.1);
});

test('sound decoded by a worker is, sample for sample, what the page decodes', async ({ page }) => {
  const files = [
    '/samples/pulse.ogg',
    '/fixtures/stereo-441.mp4',
    '/fixtures/sweep-vorbis.webm',
    '/fixtures/beat-vorbis.ogg',
  ];
  const found = await page.evaluate(async (files) => {
    const { lab } = window as any;
    const found = [];
    for (const [i, url] of files.entries()) {
      await lab.addFile(`file${i}`, url, url.split('/').pop());
      const { audio, offPage } = await lab.library.get(`file${i}`);
      const sound = new lab.engine.Sound(`alone${i}`, audio);
      for (const range of [
        [undefined, undefined],
        [1.234, 3.21],
      ]) {
        const page = [];
        for await (const wb of sound.buffers(...range, () => {})) page.push(wb);
        let n = 0;
        let apart = 0;
        for await (const { buffer, timestamp, duration } of offPage.buffers(...range)) {
          const other = page[n++];
          const same =
            other?.timestamp === timestamp &&
            Math.abs(other.duration - duration) < 1e-9 &&
            other.buffer.sampleRate === buffer.sampleRate &&
            other.buffer.numberOfChannels === buffer.numberOfChannels &&
            other.buffer.length === buffer.length;
          if (!same) {
            apart = Infinity;
            continue;
          }
          for (let c = 0; c < buffer.numberOfChannels; c++) {
            const [a, b] = [other.buffer.getChannelData(c), buffer.getChannelData(c)];
            for (let s = 0; s < a.length; s++) apart = Math.max(apart, Math.abs(a[s] - b[s]));
          }
        }
        found.push({ url, more: page.length > 10, missing: page.length - n, apart });
      }
    }
    return found;
  }, files);
  expect(found).toEqual(files.flatMap((url) => Array(2).fill({ url, more: true, missing: 0, apart: 0 })));
});
