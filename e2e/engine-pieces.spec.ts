import { expect, test } from '@playwright/test';
import { noReloads } from './helpers';
import { openSoundLab } from './sound-lab';

/**
 * The pieces of the mix that are heard while stepping, dragging and going backwards
 * (`SoundPieces`), with the browser's own decoder and mixer. Into an offline context: what a machine
 * under load does to the output of a live one says nothing about them.
 */

const db = (v: number): number => 20 * Math.log10(Math.max(v, 1e-9));

test.beforeEach(async ({ page }) => {
  await noReloads(page);
  await openSoundLab(page);
});

test('a tone goes on without a break backwards, slowed down and at double speed', async ({ page }) => {
  const rests = await page.evaluate(async () => {
    const { lab, kit } = window as any;
    const { engine } = lab;
    lab.init(160, 90);
    const rate = 48000;
    const tone = Float32Array.from(
      { length: rate * 6 },
      (_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * i) / rate),
    );
    const asset = await lab.addFile('tone', URL.createObjectURL(kit.floatWav([tone], rate)), 'tone.wav');
    const project = kit.project([asset], [{}], [{ assetId: 'tone', start: 0, duration: 180 }]);
    const out: Record<string, { rest: number; peak: number; renders: number }> = {};
    for (const speed of [1, -1, -2, 0.25, -0.25]) {
      const seconds = 1.6 / Math.max(0.5, Math.abs(speed));
      const ctx = new OfflineAudioContext(1, Math.round((seconds + 0.1) * rate), rate);
      const pieces = new engine.SoundPieces(ctx, lab.library, ctx.destination);
      pieces.setProject(project);
      pieces.ahead = Infinity;
      const from = 3.013;
      pieces.run(from, 0.05, speed, from + seconds * speed);
      while (pieces.until < 0.05 + seconds - 1e-3) await new Promise((r) => setTimeout(r, 5));
      const x = (await ctx.startRendering()).getChannelData(0);
      // A pure tone can be told from the two samples before each: what is left over is a break in it.
      const c = 2 * Math.cos((2 * Math.PI * 440 * Math.abs(speed)) / rate);
      let [rest, peak] = [0, 0];
      const [a, b] = [Math.round(0.06 * rate), Math.round((0.05 + seconds - 0.06) * rate)];
      for (let i = a; i < b; i++) {
        rest = Math.max(rest, Math.abs(x[i] - c * x[i - 1] + x[i - 2]));
        peak = Math.max(peak, Math.abs(x[i]));
      }
      out[speed] = { rest, peak, renders: pieces.renders };
      pieces.dispose();
    }
    return out;
  });
  for (const [speed, { rest, peak, renders }] of Object.entries(rests)) {
    // Mono in the middle, by the mixer's own law.
    expect(peak, speed).toBeGreaterThan(0.3);
    expect(peak, speed).toBeLessThan(0.51);
    expect(db(rest / peak), speed).toBeLessThan(-60);
    expect(renders, speed).toBeGreaterThan(1);
  }
});

test('one frame is the same stretch of the whole mix, with a compressor and beside other clips', async ({
  page,
}) => {
  const apart = await page.evaluate(async () => {
    const { lab, kit } = window as any;
    const { engine } = lab;
    lab.init(160, 90);
    const rate = 48000;
    const files = await kit.files(rate, 8);
    const clips = [
      { assetId: 'stereo', start: 0, duration: 200, fadeIn: 30 },
      { lane: 1, assetId: 'other', start: 20, duration: 90, volume: -6 },
      { lane: 2, assetId: 'mono', start: 0, duration: 200, muted: true },
    ];
    const compressor = { ...lab.core.DEFAULT_COMPRESSOR, enabled: true };
    const plain = kit.project(files, [{}, {}, { muted: true }], clips);
    const squeezed = kit.project(files, [{ compressor }, {}, { muted: true }], clips);
    const out: Record<string, number> = {};
    for (const [name, project] of Object.entries({ plain, squeezed })) {
      const whole = await kit.render(project, 0, 5);
      const half = whole.length / 2;
      let most = 0;
      // Frames in the middle of a block, and one that lies in two of them.
      for (const frame of [3, 7, 22, 64, 100]) {
        const ctx = new OfflineAudioContext(2, 4800, rate);
        const pieces = new engine.SoundPieces(ctx, lab.library, ctx.destination);
        pieces.setProject(project);
        pieces.once(frame / 30, 1 / 30);
        while (!pieces.until) await new Promise((r) => setTimeout(r, 5));
        const heard = await ctx.startRendering();
        const [begins, at] = [0.003 * rate, Math.round((frame / 30) * rate)];
        // Inside the fades.
        for (let c = 0; c < 2; c++) {
          const x = heard.getChannelData(c);
          for (let i = 145; i < 1600 - 145; i++)
            most = Math.max(most, Math.abs(x[begins + i] - whole[c * half + at + i]));
        }
        pieces.dispose();
      }
      out[name] = most / kit.peak(whole);
    }
    return out;
  });
  expect(db(apart.plain)).toBeLessThan(-80);
  // How far a compressor has gone depends on all that came before. A tenth of a decibel is not heard.
  expect(db(apart.squeezed)).toBeLessThan(-38);
});
