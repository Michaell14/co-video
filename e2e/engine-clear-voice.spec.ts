import { expect, test, type Page } from '@playwright/test';
import { add, hum, noise, talk } from '../packages/engine/test/recording';
import { noReloads, trackErrors } from './helpers';
import { db, openSoundLab } from './sound-lab';

/**
 * Clear voice with the browser's own decoders, workers and mixer, on a recording that is made here:
 * somebody who talks beside a fan, with the hum of the mains. Whatever is done with the clip, and in
 * whichever pieces it is rendered, its samples have to be the same ones.
 */

const RATE = 48000;
const SECONDS = 12;

/** The recording as a file of 32-bit floats, and where nobody makes a sound in it. */
function recorded(): { wav: Buffer; still: [number, number][] } {
  const own = talk(SECONDS, 5, RATE);
  const n = own.sound.length;
  const x = add(own.sound, hum(n, RATE, 50, 0.02), noise(n, 3, 0.01));
  const wav = Buffer.alloc(44 + 4 * n);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + 4 * n, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(3, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(RATE, 24);
  wav.writeUInt32LE(4 * RATE, 28);
  wav.writeUInt16LE(4, 32);
  wav.writeUInt16LE(32, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(4 * n, 40);
  Buffer.from(x.buffer).copy(wav, 44);
  const still = own.spans.slice(1).map(([a], i): [number, number] => [own.spans[i][1] + 0.12, a - 0.4]);
  return { wav, still: still.filter(([a, b]) => b - a > 0.05) };
}

async function open(page: Page): Promise<[number, number][]> {
  const { wav, still } = recorded();
  await noReloads(page);
  await page.route('**/made/talk.wav', (route) => route.fulfill({ body: wav, contentType: 'audio/wav' }));
  await openSoundLab(page);
  await page.evaluate(async () => {
    const { lab, kit } = window as any;
    lab.init(160, 90);
    const blob = await (await fetch('/made/talk.wav')).blob();
    const asset = await lab.addFile('talk', URL.createObjectURL(blob), 'talk.wav');
    /** Ten seconds of it from a second into it, from second 1 of the timeline on. */
    kit.film = (change: object = {}) =>
      kit.project(
        [asset],
        [{}],
        [{ id: 'x', assetId: 'talk', start: 30, duration: 300, sourceIn: 1, clearVoice: 50, ...change }],
      );
    /** The level in dB of the left channel of a render between two seconds of it. */
    kit.levelAt = (x: Float32Array, rate: number, stretches: [number, number][]): number => {
      let sum = 0;
      let count = 0;
      for (const [from, to] of stretches)
        for (let i = Math.ceil(from * rate); i < to * rate; i++, count++) sum += x[i] * x[i];
      return 10 * Math.log10(sum / count + 1e-20);
    };
  });
  return still;
}

test('has a worker listen to the noise, and an export and a measure of the mix wait for it', async ({
  page,
}) => {
  const errors = trackErrors(page);
  const workers: string[] = [];
  page.on('worker', (w) => workers.push(w.url()));
  const still = await open(page);
  const r = await page.evaluate(async (stretches) => {
    const { lab, kit } = window as any;
    const { engine } = lab;
    const heard: [string, number][] = [];
    const settings = {
      container: 'wav',
      videoCodec: 'avc',
      audioCodec: 'pcm-f32',
      width: 160,
      height: 90,
      fpsNum: 30,
      fpsDen: 1,
      videoBitrate: 300_000,
      audioBitrate: 96_000,
      range: null,
      includeVideo: false,
      includeAudio: true,
      dynamicRange: 'sdr',
      keyFrameInterval: 1,
      hardwareAcceleration: 'no-preference',
    };
    const levels: number[] = [];
    const sizes: number[] = [];
    for (const clearVoice of [0, 50, 100]) {
      const out = await engine.exportProject(kit.film({ clearVoice }), lab.resolver, settings);
      const id = `out-${clearVoice}`;
      lab.files.set(id, out.blob);
      const media = await lab.library.open(id);
      const x = new Float32Array(12 * 48000);
      for await (const { buffer, timestamp } of new engine.Sound(id, media.audio).buffers(
        undefined,
        undefined,
        () => {},
      ))
        x.set(buffer.getChannelData(0), Math.round(timestamp * 48000));
      sizes.push(out.blob.size);
      levels.push(kit.levelAt(x, 48000, stretches));
    }
    const finder = new engine.SpeechFinder(lab.library);
    const profile = await engine.measureMix(kit.film(), lab.library, {
      speech: finder,
      onProgress: (part: number, phase: string) => heard.push([phase, part]),
    });
    const print = finder.knownPrint('talk');
    return {
      levels,
      sizes,
      heard,
      profile: !!profile,
      found: engine.noiseFound(print, 1, 11),
      words: engine.clearVoiceWords(engine.noiseFound(print, 1, 11)),
    };
  }, still);
  console.log(
    `[clear voice] the pauses of an export at 0, 50 and 100: ${r.levels.map((l) => l.toFixed(1))} dB`,
  );
  expect(workers.filter((url) => url.includes('noise.worker')).length).toBeGreaterThanOrEqual(3);
  // Fifteen and thirty decibels less noise; of the hum, more.
  expect(r.levels[1]).toBeLessThan(r.levels[0] - 14.5);
  expect(r.levels[2]).toBeLessThan(r.levels[0] - 28);
  expect(r.sizes[1]).toBe(r.sizes[0]);
  expect(r.found).toEqual({ kind: 'steady', hum: 50, guessed: false });
  expect(r.words).toContain('50 Hz hum');
  expect(r.profile).toBe(true);
  expect(r.heard.some(([phase]) => phase === 'listening')).toBe(true);
  expect(r.heard.at(-1)).toEqual(['measuring', 1]);
  expect(errors).toEqual([]);
});

const WAYS: [string, object][] = [
  ['at normal speed', {}],
  ['faster with its pitch kept', { speed: 1.25, keepPitch: true, sourceIn: 0, duration: 250 }],
  [
    'on a ramp',
    {
      ramp: [
        { m: 2, v: 0.6 },
        { m: 7, v: 2 },
      ],
      duration: 200,
    },
  ],
  ['backwards', { reverse: true }],
];
for (const [what, change] of WAYS)
  test(`gives the same samples wherever a render begins, ${what}`, async ({ page }) => {
    const errors = trackErrors(page);
    await open(page);
    const r = await page.evaluate(async (props) => {
      const { lab, kit } = window as any;
      const { core, engine } = lab;
      const rate = 48000;
      const seconds = 8;
      const p = kit.film(props);
      const finder = new engine.SpeechFinder(lab.library);
      await finder.ready([], undefined, core.clearVoiceFiles(p));
      const whole = await kit.render(p, 0, seconds, undefined, undefined, finder);
      const plain = await kit.render(
        kit.film({ ...props, clearVoice: 0 }),
        0,
        seconds,
        undefined,
        undefined,
        finder,
      );
      const apart: Record<string, number> = {};
      const half = whole.length / 2;
      const beside = (part: Float32Array, at: number): number => {
        const n = part.length / 2;
        let most = 0;
        for (const c of [0, 1])
          for (let i = 0; i < n; i++)
            most = Math.max(most, Math.abs(part[c * n + i] - whole[c * half + at + i]));
        return most;
      };
      for (const from of [1.4, 3.123, 5]) {
        const at = Math.round(from * rate);
        apart[`from ${from} s`] = beside(await kit.render(p, at / rate, 2, undefined, undefined, finder), at);
      }
      apart['in chunks of 4 s'] = kit.apart(await kit.chunked(p, seconds, 4, true, finder), whole);
      const cut = core.applyEdits(p, core.splitClips(p, ['x'], 121).edits);
      apart['cut in two'] = kit.apart(await kit.render(cut, 0, seconds, undefined, undefined, finder), whole);
      const { q } = kit.make(p, ['x']);
      apart['in a compound clip'] = kit.apart(
        await kit.render(q, 0, seconds, undefined, undefined, finder),
        whole,
      );
      // The mixer of a preview, on a context that does not drop blocks when the machine is busy.
      const ctx = new OfflineAudioContext(2, seconds * rate, rate);
      const graph = new engine.AudioGraph(ctx, lab.library, true);
      graph.hearing = finder;
      await graph.ready;
      const late = Math.round(graph.latency * rate);
      graph.start(p, { startSec: 0, t0: 0, rate: 1, endSec: seconds });
      const done = (): boolean => {
        const voices = [...graph.voices.values()];
        return voices.length > 0 && voices.every((v: any) => v.done && !v.feeding);
      };
      for (let i = 0; i < 400 && !done(); i++) {
        await graph.pump(20);
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      const played = (await ctx.startRendering()).getChannelData(0);
      graph.dispose();
      let most = 0;
      // Up to the last few milliseconds, which a preview fades.
      for (let i = 0; i < (seconds - 0.1) * rate - late; i++)
        most = Math.max(most, Math.abs(played[i + late] - whole[i]));
      return { apart, preview: most, late, changes: kit.apart(plain, whole), peak: kit.peak(whole) };
    }, change);
    console.log(
      `[clear voice] ${what}: ${Object.entries(r.apart)
        .map(([k, v]) => `${k} ${db(v)}`)
        .join(', ')}, a preview ${db(r.preview)}`,
    );
    expect(r.changes).toBeGreaterThan(0.005);
    for (const [where, most] of Object.entries(r.apart)) expect(most, where).toBeLessThan(2e-6);
    // Its limiter does nothing to a voice this quiet but hold it back a little.
    expect(r.preview).toBeLessThan(2e-6);
    expect(errors).toEqual([]);
  });

test('a player plays the file as it is until the noise is known, and then without it', async ({ page }) => {
  const errors = trackErrors(page);
  await open(page);
  const r = await page.evaluate(async () => {
    const { lab, kit } = window as any;
    const { engine } = lab;
    const canvas = document.createElement('canvas');
    const player = new engine.Player(canvas, kit.film({ start: 0 }), lab.resolver);
    const { speech } = player;
    const seen: [known: boolean, noisy: boolean][] = [];
    await player.play();
    const until = performance.now() + 20_000;
    const look = (): [boolean, boolean] | null => {
      const voice = [...(player.graph?.voices.values() ?? [])][0] as any;
      return voice?.sources.size ? [!!speech.knownPrint('talk'), voice.noisy] : null;
    };
    while (performance.now() < until) {
      const now = look();
      if (now && String(now) !== String(seen.at(-1))) seen.push(now);
      if (now?.[0] && !now[1]) break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const playing = player.state.playing;
    player.dispose();
    return { seen, playing };
  });
  expect(r.playing).toBe(true);
  expect(r.seen[0]).toEqual([false, true]);
  expect(r.seen.at(-1)).toEqual([true, false]);
  expect(errors).toEqual([]);
});
