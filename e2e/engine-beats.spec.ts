import { expect, test } from '@playwright/test';
import { song } from '../packages/engine/test/songs';
import { noReloads, trackErrors } from './helpers';
import { openSoundLab } from './sound-lab';

/** Finding the beats of a song with the browser's own decoders and the worker, on a song made here. */

const SONG = song({ seconds: 30, bpm: 121.7, drums: true, rate: 44100 });

test('finds the beats of a song, as it is and through a codec, out of the way of the page', async ({
  page,
}) => {
  const errors = trackErrors(page);
  const workers: string[] = [];
  page.on('worker', (w) => workers.push(w.url()));
  await noReloads(page);
  await page.route('**/made/song.f32', (route) =>
    route.fulfill({ body: Buffer.from(SONG.sound.buffer), contentType: 'application/octet-stream' }),
  );
  await openSoundLab(page);
  const { made, coded } = await page.evaluate(async () => {
    const { lab, kit } = window as any;
    const { engine } = lab;
    lab.init(160, 90);
    const x = new Float32Array(await (await fetch('/made/song.f32')).arrayBuffer());
    const asset = await lab.addFile('song', URL.createObjectURL(kit.floatWav([x], 44100)), 'song.wav');
    const film = kit.project([asset], [{}], [{ assetId: 'song', start: 0, duration: 900 }]);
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
    const listen = async (id: string) => {
      const began = performance.now();
      const { beats } = await engine.findBeats(lab.library, id);
      return { beats, took: performance.now() - began };
    };
    return { made: await listen('song'), coded: await listen('coded') };
  });
  const nearest = (ms: number, list: number[]): number =>
    Math.min(...list.map((s) => Math.abs(1000 * s - ms)));
  for (const { beats, took } of [made, coded]) {
    const off = beats.at.map((ms: number) => nearest(ms, SONG.beats));
    console.log(
      `[beats] ${beats.at.length} of ${SONG.beats.length} beats in ${Math.round(took)} ms, the furthest off by ${Math.round(Math.max(...off))} ms`,
    );
    expect(beats.at.length).toBeGreaterThan(SONG.beats.length - 3);
    expect(Math.max(...off)).toBeLessThan(25);
    expect(beats.ones.length).toBeGreaterThan(12);
    for (const k of beats.ones) expect(nearest(beats.at[k], SONG.ones)).toBeLessThan(25);
  }
  expect(workers.some((url) => url.includes('align.worker'))).toBe(true);
  expect(errors).toEqual([]);
});
