import { expect, test } from '@playwright/test';
import { RATE, recorded } from '../packages/engine/test/devices';
import { add, talk } from '../packages/engine/test/recording';
import { noReloads, trackErrors } from './helpers';
import { openSoundLab } from './sound-lab';

/**
 * Lining files up by their sound with the browser's own decoders and the worker, on recordings made
 * here: a recorder, a camera far away whose sound has been through a codec, and somebody else.
 */

const EVENT = add(talk(70, 5, RATE).sound, talk(70, 6, RATE, 200, 2).sound);
/** The second of the event at which the camera begins, and by how many millionths its clock is fast. */
const BEGINS = 12.3456;
const FAST = 100;

test('finds a camera in a recorder, out of the way of the page, and gives up when it is told to', async ({
  page,
}) => {
  const errors = trackErrors(page);
  const workers: string[] = [];
  page.on('worker', (w) => workers.push(w.url()));
  const sounds: Record<string, [Float32Array, number]> = {
    recorder: [recorded(EVENT, { from: 0, seconds: 70, rate: 48000, noise: 0.004 }), 48000],
    camera: [
      recorded(EVENT, { from: BEGINS, seconds: 50, rate: 44100, noise: 0.02, far: true, seed: 3, ppm: FAST }),
      44100,
    ],
    stranger: [talk(20, 90, RATE).sound, RATE],
  };
  await noReloads(page);
  for (const [name, [x]] of Object.entries(sounds))
    await page.route(`**/made/${name}.f32`, (route) =>
      route.fulfill({ body: Buffer.from(x.buffer), contentType: 'application/octet-stream' }),
    );
  await openSoundLab(page);
  const r = await page.evaluate(
    async (rates) => {
      const { lab, kit } = window as any;
      const { engine } = lab;
      lab.init(160, 90);
      const assets: Record<string, unknown> = {};
      for (const [name, rate] of Object.entries(rates)) {
        const x = new Float32Array(await (await fetch(`/made/${name}.f32`)).arrayBuffer());
        assets[name] = await lab.addFile(name, URL.createObjectURL(kit.floatWav([x], rate)), `${name}.wav`);
      }
      // The camera as a file of its own has it: Opus, which begins with some sound of the codec's own.
      const film = kit.project([assets.camera], [{}], [{ assetId: 'camera', start: 0, duration: 1500 }]);
      const out = await engine.exportProject(film, lab.resolver, {
        container: 'webm',
        videoCodec: 'vp9',
        audioCodec: 'opus',
        width: 160,
        height: 90,
        fpsNum: 30,
        fpsDen: 1,
        videoBitrate: 300_000,
        audioBitrate: 64_000,
        range: null,
        includeVideo: false,
        includeAudio: true,
        dynamicRange: 'sdr',
        keyFrameInterval: 1,
        hardwareAcceleration: 'no-preference',
      });
      await lab.addFile('coded', URL.createObjectURL(out.blob), 'coded.webm');
      await lab.addFile('again', URL.createObjectURL(out.blob), 'again.webm');

      let longest = 0;
      let last = performance.now();
      const { port1, port2 } = new MessageChannel();
      let over = false;
      port1.onmessage = () => {
        longest = Math.max(longest, performance.now() - last);
        last = performance.now();
        if (!over) port2.postMessage(null);
      };
      port2.postMessage(null);
      const parts: number[] = [];
      const began = performance.now();
      const aligned = await engine.alignFiles(lab.library, ['recorder', 'camera', 'coded', 'stranger'], {
        onProgress: (part: number) => parts.push(part),
      });
      const took = performance.now() - began;
      over = true;

      const given = new AbortController();
      const reason = await engine
        .alignFiles(lab.library, ['stranger', 'again'], {
          signal: given.signal,
          onProgress: (part: number) => part > 0.05 && given.abort('enough'),
        })
        .catch((err: unknown) => err);
      return { aligned, parts: parts.length, longest, took, reason };
    },
    Object.fromEntries(Object.entries(sounds).map(([name, [, rate]]) => [name, rate])),
  );
  const { groups, unsure } = r.aligned;
  expect(groups.map((group: { id: string }[]) => group.map(({ id }) => id))).toEqual([
    ['recorder', 'camera', 'coded'],
  ]);
  expect(unsure).toEqual([{ id: 'stranger', why: 'strange', maybe: null }]);
  const [camera, coded] = [1, 2].map((i) => {
    const [{ at, rate }] = groups[0][i].runs;
    return [0, 25, 50].map((t) => at + rate * t - (BEGINS + t / (1 + FAST * 1e-6)));
  });
  const ms = (list: number[]): string => list.map((s) => (1000 * s).toFixed(2)).join(', ');
  console.log(
    `[line up] off by ${ms(camera)} ms, as Opus by ${ms(coded)}, in ${Math.round(r.took)} ms, the page held for ${Math.round(r.longest)} ms at the most`,
  );
  for (const s of camera) expect(Math.abs(s)).toBeLessThan(0.0005);
  // What the browser decodes of Opus comes 312 samples late, the start of the codec, and is lined up so.
  for (const s of coded) expect(Math.abs(s + 312 / 48000)).toBeLessThan(0.001);
  expect(r.parts).toBeGreaterThan(5);
  expect(r.reason).toBe('enough');
  expect(workers.some((url) => url.includes('align.worker'))).toBe(true);
  expect(errors).toEqual([]);
});
