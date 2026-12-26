import { expect, test, type Page } from '@playwright/test';
import { noReloads, openLab, trackErrors } from './helpers';

/**
 * The sound of compound clips, driven through the engine lab page. Nobody listens to a test, so
 * what the mixer renders is compared sample by sample: a compound clip against the clips it was
 * made of, against what it shows of them once it is trimmed, moved or given a level of its own,
 * and a render made in chunks against the same render made in one go. Every sound is noise made
 * here: each sample is its own, so one that is read from elsewhere, or a sample late, shows.
 */

/** Open the lab with a few tools for building projects and comparing renders on `window.kit`. */
async function openSoundLab(page: Page): Promise<void> {
  await openLab(page);
  await page.evaluate(() => {
    const { lab } = window as any;
    const { core, engine } = lab;
    const kit = {
      /** A 32-bit float WAV file, one array per channel: nothing is rounded on the way in. */
      floatWav(channels: Float32Array[], rate: number): Blob {
        const n = channels[0].length;
        const size = n * channels.length * 4;
        const buf = new ArrayBuffer(44 + size);
        const v = new DataView(buf);
        const text = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
        text(0, 'RIFF');
        v.setUint32(4, 36 + size, true);
        text(8, 'WAVEfmt ');
        v.setUint32(16, 16, true);
        v.setUint16(20, 3, true);
        v.setUint16(22, channels.length, true);
        v.setUint32(24, rate, true);
        v.setUint32(28, rate * channels.length * 4, true);
        v.setUint16(32, channels.length * 4, true);
        v.setUint16(34, 32, true);
        text(36, 'data');
        v.setUint32(40, size, true);
        for (let i = 0; i < n; i++)
          for (let c = 0; c < channels.length; c++)
            v.setFloat32(44 + (i * channels.length + c) * 4, channels[c][i], true);
        return new Blob([buf], { type: 'audio/wav' });
      },
      /** `seconds` of noise, never silent: every sample is its own, so anything read otherwise shows. */
      noise(rate: number, seconds: number, seed: number): Float32Array {
        return Float32Array.from({ length: Math.round(rate * seconds) }, () => {
          seed = (seed * 1103515245 + 12345) & 0x7fffffff;
          return ((seed % 16001) + 0.5) / 16001 - 0.5;
        });
      },
      /**
       * Three files of noise for a project at `rate`, as its assets: `mono` and `stereo` at the
       * project's rate, which the mixer plays sample for sample, and `other` at the other common
       * rate, which it converts.
       */
      async files(rate: number, seconds = 8) {
        const add = (id: string, channels: Float32Array[], at: number) =>
          lab.addFile(id, URL.createObjectURL(kit.floatWav(channels, at)), `${id}.wav`);
        return [
          await add('mono', [kit.noise(rate, seconds, 1)], rate),
          await add('stereo', [kit.noise(rate, seconds, 2), kit.noise(rate, seconds, 3)], rate),
          await add(
            'other',
            [kit.noise(rate === 48000 ? 44100 : 48000, seconds, 4)],
            rate === 48000 ? 44100 : 48000,
          ),
        ];
      },
      /**
       * A project with one picture track and the sound tracks `lanes` (what each differs in from a
       * plain track), named `a0`, `a1` and so on, holding the sound clips `clips`: props for
       * `makeClip`, with `lane` for the track.
       */
      project(assets: unknown[], lanes: object[], clips: any[], settings = {}) {
        const v1 = core.makeTrack('video', 0);
        const tracks = lanes.map((init, i) => ({ ...core.makeTrack('audio', i), id: `a${i}`, ...init }));
        const made = clips.map(({ lane = 0, ...props }) => core.makeClip('audio', `a${lane}`, props));
        return core.applyEdits(core.emptyProject({ width: 160, height: 90, ...settings }), [
          { op: 'addTrack', track: v1 },
          ...tracks.map((track) => ({ op: 'addTrack', track })),
          ...assets.map((asset) => ({ op: 'addAsset', asset })),
          ...made.map((clip: unknown) => ({ op: 'addClip', clip })),
        ]);
      },
      /** `p` with the clips `ids` made into one compound clip: the project, the clip's sound and its sequence. */
      make(p: any, ids: string[]) {
        const r = core.makeCompound(p, ids, { now: 1 });
        if (core.isRefused(r)) throw new Error(r.refused);
        const q = core.applyEdits(p, r.edits);
        const C: string = r.created.find((id: string) => q.clips[id].type === 'audio');
        return { q, C, seq: r.seq as string, tracks: Object.keys(core.sequenceOf(q, r.seq).tracks) };
      },
      /**
       * `seconds` of the project's sound from `start`, rendered as an export renders a chunk: the
       * left channel, then the right. `problems` gets what the mixer reports.
       */
      async render(project: any, start: number, seconds: number, runs?: unknown, problems?: unknown[]) {
        const out: AudioBuffer = await engine.renderAudioChunk(
          project,
          lab.library,
          start,
          seconds,
          project.settings.sampleRate,
          undefined,
          problems ? (problem: unknown) => problems.push(problem) : undefined,
          runs,
        );
        const both = new Float32Array(2 * out.length);
        both.set(out.getChannelData(0), 0);
        both.set(out.getChannelData(1), out.length);
        return both;
      },
      /** `seconds` from the start, rendered `each` seconds at a time as an export does, and joined. */
      async chunked(project: any, seconds: number, each: number, carry: boolean) {
        const rate = project.settings.sampleRate;
        const runs = carry ? new engine.AudioRuns(seconds) : undefined;
        const joined = new Float32Array(2 * Math.round(seconds * rate));
        const half = joined.length / 2;
        for (let at = 0; at < seconds - 1e-9; at += each) {
          const part = await kit.render(project, at, Math.min(each, seconds - at), runs);
          const n = part.length / 2;
          joined.set(part.subarray(0, n), Math.round(at * rate));
          joined.set(part.subarray(n), half + Math.round(at * rate));
        }
        runs?.dispose();
        return joined;
      },
      /** The largest difference between two renders, over the samples `[from, to)` of each channel when given. */
      apart(a: Float32Array, b: Float32Array, from = 0, to = a.length / 2): number {
        if (a.length !== b.length) return Infinity;
        const half = a.length / 2;
        let most = 0;
        for (const base of [0, half])
          for (let i = base + from; i < base + to; i++) most = Math.max(most, Math.abs(a[i] - b[i]));
        return most;
      },
      peak(x: Float32Array, from = 0, to = x.length / 2): number {
        const half = x.length / 2;
        let most = 0;
        for (const base of [0, half])
          for (let i = base + from; i < base + to; i++) most = Math.max(most, Math.abs(x[i]));
        return most;
      },
      /** A render with everything outside the samples `[from, to)` of each channel silent, moved `by` samples later. */
      only(x: Float32Array, from: number, to: number, by = 0): Float32Array {
        const half = x.length / 2;
        const out = new Float32Array(x.length);
        for (const base of [0, half])
          for (let i = Math.max(0, from); i < Math.min(half - by, to); i++) out[base + i + by] = x[base + i];
        return out;
      },
      /**
       * `p` with the compound clip `id` cut at each of `frames`, by the operation an editor cuts
       * with: the project, and the pieces from first to last.
       */
      pieces(p: any, id: string, frames: number[]) {
        let cut = p;
        const ids = [id];
        for (const frame of frames) {
          const r = core.splitClips(cut, [ids[ids.length - 1]], frame);
          cut = core.applyEdits(cut, r.edits);
          ids.push(r.created[0]);
        }
        return { cut, ids: ids as string[] };
      },
      /** The first output sample at or after the time frame `frame` begins at, counted in whole numbers. */
      sampleOf(frame: number, settings: { sampleRate: number; fpsNum: number; fpsDen: number }): number {
        const num = frame * settings.fpsDen * settings.sampleRate;
        const rest = num % settings.fpsNum;
        return (num - rest) / settings.fpsNum + (rest ? 1 : 0);
      },
      edit: (p: any, edits: unknown[]) => core.applyEdits(p, edits),
      patch: (p: any, id: string, patch: object) => core.applyEdits(p, [{ op: 'updateClip', id, patch }]),
      /** A track's EQ and compressor, switched on and set to be heard. */
      eq: { ...core.DEFAULT_EQ, enabled: true, low: 4, mid: -3, high: 2 },
      comp: { ...core.DEFAULT_COMPRESSOR, enabled: true, threshold: -30, makeup: 3 },
    };
    (window as any).kit = kit;
  });
}

/** A difference in decibels below full scale, for reading a measurement; nothing for none. */
const db = (x: number): string => (x === 0 ? 'none' : `${(20 * Math.log10(x)).toFixed(1)} dB`);

const RATES = [48000, 44100] as const;
const FRAMES = [
  [30, 1],
  [30000, 1001],
] as const;

test.describe('the sound of compound clips', () => {
  test('clips made into a compound clip sound as they did, to the sample', async ({ page }, info) => {
    const errors = trackErrors(page);
    await noReloads(page);
    const measured: Record<string, { peak: number; apart: number }> = {};
    for (const rate of RATES) {
      // A page of its own for each rate: the files are named alike and are not the same files.
      await openSoundLab(page);
      const r = await page.evaluate(
        async ([rate, frames]) => {
          const { lab, kit } = window as any;
          const { core } = lab;
          const out: Record<string, { peak: number; apart: number }> = {};
          lab.init(160, 90);
          const assets = await kit.files(rate);
          for (const [fpsNum, fpsDen] of frames) {
            const settings = { sampleRate: rate, fpsNum, fpsDen };
            // Each project sounds on all its tracks up to frame 110, and is rendered up to there.
            // What an EQ rings out after the last clip of its track is not the same from one
            // render to the next, compound clips or none: a browser ends it at one of two times.
            const seconds = (110 * fpsDen) / fpsNum;
            const say = async (name: string, flat: any, q: any) => {
              const [a, b] = [await kit.render(flat, 0, seconds), await kit.render(q, 0, seconds)];
              out[`${name} at ${rate} Hz, ${fpsNum}/${fpsDen}`] = {
                peak: kit.peak(a),
                apart: kit.apart(a, b),
              };
            };
            const keys = {
              volume: [
                { t: 5, v: -9, e: 'linear' },
                { t: 20, v: 2, e: 'linear' },
              ],
              pan: [
                { t: 0, v: -1, e: 'linear' },
                { t: 30, v: 1, e: 'linear' },
              ],
            };
            // One track with everything on it set, and three clips each shaped its own way, the
            // last of them from a file at another rate: the compound clip goes back on that
            // track, which goes on shaping the sound.
            const lane = { volume: -4, pan: 0.3, eq: kit.eq, compressor: kit.comp };
            const fades = { fadeIn: 10, fadeOut: 6, volume: -2, pan: -0.5 };
            const one = [
              { id: 'a', assetId: 'mono', start: 5, duration: 40, sourceIn: 0.25, ...fades },
              { id: 'b', assetId: 'stereo', start: 45, duration: 35, sourceIn: 1, keyframes: keys },
              { id: 'c', assetId: 'other', start: 80, duration: 30, sourceIn: 0.5, fadeOut: 12 },
            ];
            const flat = kit.project(assets, [lane], one, settings);
            const inner = kit.make(flat, ['a', 'b', 'c']);
            await say('one track', flat, inner.q);
            // Made into a compound clip once more, around the first.
            await say('two deep', flat, kit.make(inner.q, [inner.C]).q);
            // Two tracks that sound at once, each with its own fader, pan and inserts, and among
            // the clips one at another speed and one on a speed ramp: the tracks of the sequence
            // take the settings over, and the compound clip lies on a new plain track.
            const lanes = [
              { volume: -3, pan: -0.4, eq: kit.eq },
              { volume: 2, compressor: kit.comp },
            ];
            const ramp = core.shapeRamp('rampUp', 1, 4, false);
            const two = [
              { id: 'a', lane: 0, assetId: 'mono', start: 0, duration: 50, fadeIn: 8 },
              { id: 'b', lane: 0, assetId: 'other', start: 50, duration: 60, speed: 1.5, fadeOut: 5 },
              { id: 'c', lane: 1, assetId: 'stereo', start: 10, duration: 45, pan: 0.7, keyframes: keys },
              { id: 'd', lane: 1, assetId: 'mono', start: 60, duration: 50, sourceIn: 1, ramp },
            ];
            const wide = kit.project(assets, lanes, two, settings);
            await say('two tracks', wide, kit.make(wide, ['a', 'b', 'c', 'd']).q);
          }
          return out;
        },
        [rate, FRAMES] as const,
      );
      Object.assign(measured, r);
    }
    await info.attach('measured', {
      body: JSON.stringify(measured, null, 1),
      contentType: 'application/json',
    });
    expect(Object.keys(measured).length).toBe(12);
    for (const [name, m] of Object.entries(measured)) {
      expect(m.peak, name).toBeGreaterThan(0.1);
      expect(m.apart, `${name}: ${db(m.apart)}`).toBe(0);
    }
    expect(errors).toEqual([]);
  });

  test('a compound clip of three tracks and more is the same tracks added up, as closely as a browser adds', async ({
    page,
  }, info) => {
    const errors = trackErrors(page);
    await noReloads(page);
    await openSoundLab(page);
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      lab.init(160, 90);
      const assets = await kit.files(48000);
      const settings = { sampleRate: 48000 };
      const clips = (count: number) =>
        Array.from({ length: count }, (_, i) => ({
          id: `c${i}`,
          lane: i,
          assetId: i % 2 ? 'stereo' : 'mono',
          start: 3 * i,
          duration: 60,
          sourceIn: i / 2,
        }));
      /** Tracks that all sound at once, the first `inside` of them made into a compound clip. */
      const measure = async (lanes: object[], inside: number) => {
        const flat = kit.project(assets, lanes, clips(lanes.length), settings);
        const ids = clips(inside).map((c) => c.id);
        const [a, again, b] = [
          await kit.render(flat, 0, 3),
          await kit.render(flat, 0, 3),
          await kit.render(kit.make(flat, ids).q, 0, 3),
        ];
        return { peak: kit.peak(a), itself: kit.apart(a, again), apart: kit.apart(a, b) };
      };
      const set = { volume: -3, pan: -0.4 };
      return {
        three: await measure([set, { volume: 1 }, { pan: -0.2 }, { volume: -1 }], 3),
        four: await measure([set, { volume: 1 }, { pan: -0.2 }, { volume: -1 }, {}], 4),
        right: await measure([{ pan: 0.6 }, {}], 2),
        hardLeft: await measure([{ pan: -1 }, {}], 2),
        hardRight: await measure([{ pan: 1 }, {}], 2),
      };
    });
    await info.attach('measured', { body: JSON.stringify(r, null, 1), contentType: 'application/json' });
    for (const m of Object.values(r)) expect(m.peak).toBeGreaterThan(0.1);
    // Where three tracks and more sound at once a browser adds them in an order of its own, which
    // is not the same from one render to the next: two renders of the clips themselves differ in
    // the last bit of a sample here and there. The compound clip is as close to them as that.
    const lastBit = (peak: number) => 2 ** (Math.floor(Math.log2(peak)) - 23);
    for (const m of [r.three, r.four]) {
      expect(m.itself).toBeLessThanOrEqual(2 * lastBit(m.peak));
      expect(m.apart, db(m.apart)).toBeLessThanOrEqual(2 * lastBit(m.peak));
    }
    // Two tracks are added one way only.
    for (const m of [r.right, r.hardLeft, r.hardRight]) expect(m.itself).toBe(0);
    expect(r.right.apart).toBe(0);
    expect(r.hardLeft.apart).toBe(0);
    // A track panned all the way to the right leaves the left channel at the cosine of a quarter
    // turn, some 6e-17 of the sound, and not at nothing. The track the compound clip lies on has
    // its panner in the middle, as every track of the timeline has, and that adds the same again:
    // the left channel differs by that, 324 dB below the sound.
    expect(r.hardRight.apart, db(r.hardRight.apart)).toBeLessThan(1e-16);
    expect(errors).toEqual([]);
  });

  test('a trimmed compound clip sounds as what it shows of its clips, fades and all', async ({
    page,
  }, info) => {
    const errors = trackErrors(page);
    await noReloads(page);
    const measured: Record<string, any> = {};
    for (const rate of RATES) {
      await openSoundLab(page);
      measured[`${rate} Hz`] = await page.evaluate(async (rate) => {
        const { lab, kit } = window as any;
        const { core } = lab;
        lab.init(160, 90);
        const assets = await kit.files(rate);
        const clips = [
          { id: 'a', assetId: 'mono', start: 30, duration: 60, sourceIn: 0.5, fadeIn: 30, fadeOut: 20 },
          { id: 'b', assetId: 'stereo', start: 90, duration: 30, fadeIn: 10, volume: -3 },
        ];
        // At 30 frames a second a frame is a whole number of samples at both rates.
        let flat = kit.project(assets, [{}], clips, { sampleRate: rate });
        const per = rate / 30;
        const whole = await kit.render(flat, 0, 6);
        const { q, C } = kit.make(flat, ['a', 'b']);
        // Into the middle of the first clip's fade in, and of the second clip.
        let t = kit.edit(q, core.trimClips(q, [C], 'start', 12));
        t = kit.edit(t, core.trimClips(t, [C], 'end', -7));
        const trimmed = await kit.render(t, 0, 6);
        const moved = kit.edit(t, core.placeClips(t, [{ id: C, start: 75, trackId: 'a0' }]));
        const later = await kit.render(moved, 0, 6);
        const there = kit.only(whole, 42 * per, 113 * per, 33 * per);
        const even = {
          shown: [t.clips[C].start, core.clipEnd(t.clips[C])],
          peak: kit.peak(trimmed),
          apart: kit.apart(trimmed, kit.only(whole, 42 * per, 113 * per)),
          moved: kit.apart(later, there),
          // Frames 60 to 70 of the first clip, between its fades, 33 frames later.
          movedSteady: kit.apart(later, there, 94 * per, 102 * per),
        };
        // At 29.97 a frame begins between two samples, and each clip stays on the samples it
        // was on: the cut falls within a sample of the frame.
        flat = kit.project(assets, [{}], clips, { sampleRate: rate, fpsNum: 30000, fpsDen: 1001 });
        const made = kit.make(flat, ['a', 'b']);
        let u = kit.edit(made.q, core.trimClips(made.q, [made.C], 'start', 12));
        u = kit.edit(u, core.trimClips(u, [made.C], 'end', -7));
        const [all, cut] = [await kit.render(flat, 0, 6), await kit.render(u, 0, 6)];
        const frame = (rate * 1001) / 30000;
        const [from, to] = [42 * frame, 113 * frame];
        const odd = {
          peak: kit.peak(cut, Math.ceil(from) + 1, Math.floor(to) - 1),
          apart: kit.apart(cut, all, Math.ceil(from) + 1, Math.floor(to) - 1),
          before: kit.peak(cut, 0, Math.floor(from) - 1),
          after: kit.peak(cut, Math.ceil(to) + 1),
        };
        return { even, odd };
      }, rate);
    }
    await info.attach('measured', {
      body: JSON.stringify(measured, null, 1),
      contentType: 'application/json',
    });
    for (const rate of RATES) {
      const { even, odd } = measured[`${rate} Hz`];
      expect(even.shown).toEqual([42, 113]);
      expect(even.peak).toBeGreaterThan(0.1);
      expect(even.apart, `${rate}: ${db(even.apart)}`).toBe(0);
      // Moved, it plays the same samples that much later. Under a fade each is the sample times
      // a level the browser works out from the time, and at another time that comes out a last
      // bit or two apart; between the fades it is the same number.
      expect(even.movedSteady, `${rate}: ${db(even.movedSteady)}`).toBe(0);
      expect(even.moved, `${rate}: ${db(even.moved)}`).toBeLessThan(1e-6);
      expect(odd.peak).toBeGreaterThan(0.1);
      expect([odd.apart, odd.before, odd.after], `${rate} at 29.97`).toEqual([0, 0, 0]);
    }
    expect(errors).toEqual([]);
  });

  test('a compound clip’s own volume, keyframes, fades and pan shape the sound of all that is in it', async ({
    page,
  }, info) => {
    const errors = trackErrors(page);
    await noReloads(page);
    await openSoundLab(page);
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const { core } = lab;
      lab.init(160, 90);
      const assets = await kit.files(48000);
      const settings = { sampleRate: 48000 };
      const own = {
        volume: -5,
        fadeIn: 15,
        fadeOut: 10,
        pan: 0.4,
        keyframes: {
          volume: [
            { t: 20, v: -5, e: 'linear' },
            { t: 50, v: -14, e: 'linear' },
          ],
          pan: [
            { t: 0, v: 0.4, e: 'linear' },
            { t: 70, v: -0.8, e: 'linear' },
          ],
        },
      };
      // One clip inside: the compound clip with a level of its own is that clip with that level.
      const clip = { id: 'a', assetId: 'mono', start: 20, duration: 80, sourceIn: 0.5 };
      const flat = kit.project(assets, [{ volume: -2, pan: -0.3 }], [clip], settings);
      const made = kit.make(flat, ['a']);
      const single = kit.apart(
        await kit.render(kit.patch(flat, 'a', own), 0, 4),
        await kit.render(kit.patch(made.q, made.C, own), 0, 4),
      );
      // Two tracks inside: at a level, the compound clip is the mix of them times that level.
      const two = kit.project(
        assets,
        [{ volume: -3, pan: -0.4 }, { compressor: kit.comp }],
        [clip, { id: 'b', lane: 1, assetId: 'stereo', start: 30, duration: 60 }],
        settings,
      );
      const both = kit.make(two, ['a', 'b']);
      const mix: Float32Array = await kit.render(both.q, 0, 4);
      const quiet: Float32Array = await kit.render(kit.patch(both.q, both.C, { volume: -6 }), 0, 4);
      const level = Math.fround(core.dbToGain(-6));
      const scaled = kit.apart(
        quiet,
        mix.map((x) => Math.fround(x * level)),
      );
      return { single, scaled, peak: kit.peak(quiet) };
    });
    await info.attach('measured', { body: JSON.stringify(r, null, 1), contentType: 'application/json' });
    expect(r.peak).toBeGreaterThan(0.1);
    expect(r.single, db(r.single)).toBe(0);
    expect(r.scaled, db(r.scaled)).toBe(0);
    expect(errors).toEqual([]);
  });

  test('two compound clips of one sequence that overlap are their sum, each at its own time, in chunks as in one go', async ({
    page,
  }, info) => {
    const errors = trackErrors(page);
    await noReloads(page);
    await openSoundLab(page);
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      lab.init(160, 90);
      const assets = await kit.files(48000);
      const flat = kit.project(
        assets,
        [{}, { volume: -2 }],
        [
          { id: 'a', assetId: 'mono', start: 30, duration: 40 },
          { id: 'b', assetId: 'other', start: 70, duration: 30, sourceIn: 1 },
        ],
        { sampleRate: 48000 },
      );
      // `C` over frames 30 to 100 on the first track, and the same again from 75 on the second.
      const { q, C } = kit.make(flat, ['a', 'b']);
      const twice = kit.edit(q, [
        { op: 'addClip', clip: { ...q.clips[C], id: 'D', start: 75, trackId: 'a1' } },
      ]);
      const first = kit.edit(twice, [{ op: 'removeClip', id: 'D' }]);
      const second = kit.edit(twice, [{ op: 'removeClip', id: C }]);
      const [both, one, two]: Float32Array[] = [
        await kit.render(twice, 0, 6),
        await kit.render(first, 0, 6),
        await kit.render(second, 0, 6),
      ];
      const per = 1600;
      // The second plays what the first plays 45 frames later, 2 dB down with its track: the
      // clip at the project's rate sample for sample, the converted one as close as two
      // conversions that begin at different times are.
      const level = Math.fround(lab.core.dbToGain(-2));
      const shifted = kit.only(one, 0, one.length / 2, 45 * per).map((x: number) => Math.fround(x * level));
      const joins: Record<string, number> = {};
      for (const [each, carry] of [
        [2, true],
        [2, false],
        [1.5, true],
      ] as const)
        joins[`${each} s${carry ? ', carried' : ''}`] = kit.apart(
          await kit.chunked(twice, 6, each, carry),
          both,
        );
      return {
        peak: kit.peak(both),
        sum: kit.apart(
          both,
          both.map((_, i) => Math.fround(one[i] + two[i])),
        ),
        passed: kit.apart(two, shifted, 75 * per, 115 * per),
        converted: kit.apart(two, shifted, 115 * per, 145 * per),
        elsewhere: Math.max(kit.peak(two, 0, 75 * per), kit.peak(two, 145 * per)),
        joins,
      };
    });
    await info.attach('measured', { body: JSON.stringify(r, null, 1), contentType: 'application/json' });
    expect(r.peak).toBeGreaterThan(0.1);
    expect(r.sum, db(r.sum)).toBe(0);
    // The same samples 45 frames later, but for the last bit of one here and there that is next
    // to nothing itself: a browser places a buffer by its time in seconds, and that is not quite
    // a whole sample at every time (see the test of the chunks below).
    expect(r.passed, db(r.passed)).toBeLessThan(1e-10);
    expect(r.converted, db(r.converted)).toBeLessThan(1e-6);
    expect(r.elsewhere).toBe(0);
    // A chunk border at 3 s lies in both of them, in the converted clip of the first.
    for (const [name, apart] of Object.entries(r.joins))
      expect(apart, `${name}: ${db(apart)}`).toBeLessThan(1e-6);
    expect(errors).toEqual([]);
  });

  test('the chunks of a render join at the edges of a compound clip and inside it', async ({
    page,
  }, info) => {
    const errors = trackErrors(page);
    await noReloads(page);
    await openSoundLab(page);
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const { core } = lab;
      lab.init(160, 90);
      const assets = await kit.files(48000);
      const flat = kit.project(
        assets,
        [{ volume: -2 }],
        [
          { id: 'a', assetId: 'mono', start: 20, duration: 70, sourceIn: 0.5 },
          { id: 'b', assetId: 'other', start: 90, duration: 60, sourceIn: 0.25 },
        ],
        { sampleRate: 48000 },
      );
      const { q, C } = kit.make(flat, ['a', 'b']);
      // Shown from 1.5 s to 4.5 s: it begins and ends in the middle of a clip.
      let t = kit.edit(q, core.trimClips(q, [C], 'start', 25));
      t = kit.edit(t, core.trimClips(t, [C], 'end', -15));
      const whole: Float32Array = await kit.render(t, 0, 6);
      const out: Record<string, object> = {};
      // Chunks that meet at its edges, chunks that meet inside it, and both without the decodes
      // carried along.
      for (const [each, carry] of [
        [1.5, true],
        [1, true],
        [1.5, false],
        [1, false],
      ] as const) {
        const joined = await kit.chunked(t, 6, each, carry);
        out[`${each} s${carry ? ', carried' : ''}`] = {
          // The clip at the project's rate plays up to 3 s, the converted one from there.
          passed: kit.apart(joined, whole, 0, 3 * 48000),
          converted: kit.apart(joined, whole, 3 * 48000),
          // The same chunks of the clips themselves and of the compound clip made of them.
          made: kit.apart(await kit.chunked(q, 6, each, carry), await kit.chunked(flat, 6, each, carry)),
        };
      }
      return {
        shown: [t.clips[C].start, core.clipEnd(t.clips[C])],
        peak: kit.peak(whole),
        outside: Math.max(kit.peak(whole, 0, 1.5 * 48000), kit.peak(whole, 4.5 * 48000)),
        // What a seam costs the clips themselves, where sound passes as it is.
        plain: kit.apart(await kit.chunked(flat, 6, 1.5, true), await kit.render(flat, 0, 6), 0, 3 * 48000),
        out,
      };
    });
    await info.attach('measured', { body: JSON.stringify(r, null, 1), contentType: 'application/json' });
    expect(r.shown).toEqual([45, 135]);
    expect(r.peak).toBeGreaterThan(0.1);
    expect(r.outside).toBe(0);
    for (const [name, m] of Object.entries(r.out) as [string, Record<string, number>][]) {
      // Chunk for chunk, the compound clip is the clips it was made of.
      expect(m.made, `${name}: ${db(m.made)}`).toBe(0);
      // Sound that passes as it is joins as it does without a compound clip: the same samples,
      // but for the last bit of one in tens of thousands that is next to nothing itself. A browser
      // places a buffer by its time in seconds, which is not quite a whole sample at every time,
      // and a chunk begins its buffers at other times than the whole render does (the clips
      // themselves differ so from one way of rendering to the other: `plain`). A seam that
      // clicked would be eight orders of magnitude above that.
      expect(m.passed, `${name}: ${db(m.passed)}`).toBeLessThan(1e-10);
      expect(m.converted, `${name}: ${db(m.converted)}`).toBeLessThan(1e-6);
    }
    expect(r.plain).toBeLessThan(1e-10);
    expect(errors).toEqual([]);
  });

  test('solo and mute inside a compound clip stay inside it, and one off its clock is silent', async ({
    page,
  }, info) => {
    const errors = trackErrors(page);
    await noReloads(page);
    await openSoundLab(page);
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      lab.init(160, 90);
      const assets = await kit.files(48000);
      const lanes = [{ volume: -3, pan: -0.4 }, { volume: 1 }, {}];
      const clips = [
        { id: 'a', lane: 0, assetId: 'mono', start: 10, duration: 60 },
        { id: 'b', lane: 1, assetId: 'stereo', start: 20, duration: 60 },
        { id: 'z', lane: 2, assetId: 'mono', start: 0, duration: 90, sourceIn: 3 },
      ];
      const flat = kit.project(assets, lanes, clips, { sampleRate: 48000 });
      const { q, C, tracks } = kit.make(flat, ['a', 'b']);
      const without = (...ids: string[]) =>
        kit.render(
          kit.edit(
            flat,
            ids.map((id) => ({ op: 'removeClip', id })),
          ),
          0,
          3,
        );
      const track = (id: string, patch: object) =>
        kit.render(kit.edit(q, [{ op: 'updateTrack', id, patch }]), 0, 3);
      const [onlyA, onlyB, neither]: Float32Array[] = [
        await without('b'),
        await without('a'),
        await without('a', 'b'),
      ];
      return {
        peak: kit.peak(neither),
        tracks: tracks.length,
        // A track inside on solo silences the other track inside, and nothing outside.
        solo: kit.apart(await track(tracks[0], { solo: true }), onlyA),
        soloOther: kit.apart(await track(tracks[1], { solo: true }), onlyB),
        mute: kit.apart(await track(tracks[0], { muted: true }), onlyB),
        // A track outside on solo silences the compound clip with its track, whatever is on solo inside.
        outside: kit.apart(
          await kit.render(
            kit.edit(q, [
              { op: 'updateTrack', id: 'a2', patch: { solo: true } },
              { op: 'updateTrack', id: tracks[0], patch: { solo: true } },
            ]),
            0,
            3,
          ),
          neither,
        ),
        // At another speed, backwards or on a ramp its sound is not played.
        fast: kit.apart(await kit.render(kit.patch(q, C, { speed: 2 }), 0, 3), neither),
        backwards: kit.apart(await kit.render(kit.patch(q, C, { reverse: true }), 0, 3), neither),
        ramped: kit.apart(
          await kit.render(kit.patch(q, C, { ramp: lab.core.shapeRamp('rampUp', 0, 2, false) }), 0, 3),
          neither,
        ),
      };
    });
    await info.attach('measured', { body: JSON.stringify(r, null, 1), contentType: 'application/json' });
    expect(r.peak).toBeGreaterThan(0.1);
    expect(r).toMatchObject({
      tracks: 2,
      solo: 0,
      soloOther: 0,
      mute: 0,
      outside: 0,
      fast: 0,
      backwards: 0,
      ramped: 0,
    });
    expect(errors).toEqual([]);
  });

  test('a project whose compound clips show one another renders, and the loop is silent', async ({
    page,
  }, info) => {
    const errors = trackErrors(page);
    await noReloads(page);
    await openSoundLab(page);
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const { core, engine } = lab;
      lab.init(160, 90);
      const [mono] = await kit.files(48000);
      const base = core.emptyProject({ width: 160, height: 90, sampleRate: 48000 });
      const track = (id: string, seq: string) => ({ ...core.makeTrack('audio', 0, undefined, seq), id });
      const sequence = (id: string, clips: any[]) => ({
        id,
        name: id,
        createdAt: 0,
        tracks: { [`t-${id}`]: track(`t-${id}`, id) },
        clips: Object.fromEntries(clips.map((c) => [c.id, core.makeClip('audio', `t-${id}`, c)])),
        markers: {},
      });
      // No operation makes such a project; a file from elsewhere can hold one.
      const project = (sequences: any[]) => {
        const all = Object.fromEntries(sequences.map((s) => [s.id, s]));
        const { tracks, clips, markers } = all.main;
        return { ...base, assets: { mono }, tracks, clips, markers, sequences: all, seq: 'main' };
      };
      // The timeline shows A, A shows B and B shows A again: each is played once, and A inside B
      // not at all. A plays `x`; B plays `y`, which A shows from its frame 60 on.
      const x = { id: 'x', assetId: 'mono', start: 10, duration: 40 };
      const y = { id: 'y', assetId: 'mono', start: 20, duration: 20, sourceIn: 3 };
      const round = project([
        sequence('main', [{ id: 'top', seqId: 'A', start: 0, duration: 150 }]),
        sequence('A', [x, { id: 'AB', seqId: 'B', start: 60, duration: 60 }]),
        sequence('B', [y, { id: 'BA', seqId: 'A', start: 0, duration: 200 }]),
      ]);
      const flat = kit.project([mono], [{}], [x, { ...y, start: 80 }], { sampleRate: 48000 });
      // The timeline shows itself.
      const self = project([
        sequence('main', [
          { id: 'self', seqId: 'main', start: 0, duration: 100 },
          { ...x, start: 120 },
        ]),
      ]);
      const silent = project([sequence('main', [{ id: 'self', seqId: 'main', start: 0, duration: 100 }])]);
      const heard: Float32Array = await kit.render(round, 0, 5);
      const own: Float32Array = await kit.render(self, 0, 6);
      return {
        peak: kit.peak(heard),
        round: kit.apart(heard, await kit.render(flat, 0, 5)),
        self: [kit.peak(own, 0, 4 * 48000), kit.peak(own, 4 * 48000)],
        silent: kit.peak(await kit.render(silent, 0, 4)),
        sounds: [engine.hasAudibleAudio(round), engine.hasAudibleAudio(self), engine.hasAudibleAudio(silent)],
      };
    });
    await info.attach('measured', { body: JSON.stringify(r, null, 1), contentType: 'application/json' });
    expect(r.peak).toBeGreaterThan(0.1);
    expect(r.round).toBe(0);
    expect(r.self[0]).toBe(0);
    expect(r.self[1]).toBeGreaterThan(0.1);
    expect(r.silent).toBe(0);
    expect(r.sounds).toEqual([true, true, false]);
    expect(errors).toEqual([]);
  });

  test('a file that is missing inside a compound clip is reported under that clip, and the rest sounds', async ({
    page,
  }, info) => {
    const errors = trackErrors(page);
    await noReloads(page);
    await openSoundLab(page);
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      lab.init(160, 90);
      const assets = await kit.files(48000);
      // An asset of the project with no file behind it.
      const ghost = { ...assets[0], id: 'ghost', name: 'ghost.wav' };
      const clips = [
        { id: 'a', assetId: 'mono', start: 10, duration: 50 },
        { id: 'g', assetId: 'ghost', start: 60, duration: 30 },
        { id: 'b', assetId: 'stereo', start: 90, duration: 30 },
      ];
      const flat = kit.project([...assets, ghost], [{ volume: -2 }], clips, { sampleRate: 48000 });
      const { q, C } = kit.make(flat, ['a', 'g', 'b']);
      const outer = kit.make(q, [C]);
      const [plain, inside, deep]: unknown[][] = [[], [], []];
      const rest = await kit.render(kit.edit(flat, [{ op: 'removeClip', id: 'g' }]), 0, 5);
      const before = await kit.render(flat, 0, 5, undefined, plain);
      const made = await kit.render(q, 0, 5, undefined, inside);
      const twice = await kit.render(outer.q, 0, 5, undefined, deep);
      // A chunk that ends before the clip without a file begins has nothing to report.
      const early: unknown[] = [];
      await kit.render(q, 0, 1.5, undefined, early);
      return {
        C,
        D: outer.C,
        peak: kit.peak(made),
        apart: [kit.apart(before, rest), kit.apart(made, rest), kit.apart(twice, rest)],
        plain,
        inside,
        deep,
        early,
      };
    });
    await info.attach('measured', { body: JSON.stringify(r, null, 1), contentType: 'application/json' });
    expect(r.peak).toBeGreaterThan(0.1);
    expect(r.apart).toEqual([0, 0, 0]);
    expect(r.plain).toEqual([{ clipId: 'g', assetId: 'ghost', reason: 'missing' }]);
    expect(r.inside).toEqual([{ clipId: r.C, key: `${r.C}/g`, assetId: 'ghost', reason: 'missing' }]);
    expect(r.deep).toEqual([{ clipId: r.D, key: `${r.D}/${r.C}/g`, assetId: 'ghost', reason: 'missing' }]);
    expect(r.early).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('a change of a fader inside, of the volume of a clip inside and of the compound clip’s own does not begin the mix anew while it plays', async ({
    page,
  }, info) => {
    const errors = trackErrors(page);
    await noReloads(page);
    await openSoundLab(page);
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const { core, engine } = lab;
      lab.init(160, 90);
      const assets = await kit.files(48000, 30);
      const flat = kit.project(
        assets,
        [{}, { volume: -2 }],
        [
          { id: 'a', lane: 0, assetId: 'mono', start: 0, duration: 800 },
          { id: 'b', lane: 1, assetId: 'stereo', start: 0, duration: 800 },
        ],
        { sampleRate: 48000 },
      );
      const made = kit.make(flat, ['a', 'b']);
      let project = made.q;
      // Every time the player begins its mix anew, every stretch of sound it hands to the browser
      // and every one it takes back.
      const count = { restarts: 0, started: 0, stopped: 0 };
      let ctx: BaseAudioContext | null = null;
      const mixer = engine.AudioGraph.prototype;
      const source = AudioBufferSourceNode.prototype;
      const [begin, start, stop] = [mixer.start, source.start, source.stop];
      mixer.start = function (...args: unknown[]) {
        count.restarts++;
        return begin.apply(this, args);
      };
      source.start = function (...args: any[]) {
        count.started++;
        ctx = this.context;
        return start.apply(this, args as []);
      };
      source.stop = function (...args: any[]) {
        count.stopped++;
        return stop.apply(this, args as []);
      };
      const canvas = document.createElement('canvas');
      document.body.append(canvas);
      const player = new engine.Player(canvas, project, lab.resolver);
      player.play();
      const flowing = performance.now() + 15_000;
      while (performance.now() < flowing && !count.started) await new Promise((res) => setTimeout(res, 50));
      const until = async (time: number) => {
        while (ctx!.currentTime < time) await new Promise((res) => setTimeout(res, 50));
      };
      await until(ctx!.currentTime + 0.7);
      /** Make an edit, and say what the mixer did in the 0.8 s after it. */
      const change = async (edits: unknown[]) => {
        const was = { ...count };
        project = core.applyEdits(project, edits);
        player.setProject(project);
        await until(ctx!.currentTime + 0.8);
        return {
          restarted: count.restarts - was.restarts,
          stopped: count.stopped - was.stopped,
          fed: count.started > was.started,
        };
      };
      const track = (id: string, patch: object) => [{ op: 'updateTrack', id, patch }];
      const clip = (id: string, patch: object) => [{ op: 'updateClip', id, patch }];
      const steps = {
        'a fader inside': await change(track(made.tracks[0], { volume: -9 })),
        'a pan inside': await change(track(made.tracks[1], { pan: 0.5 })),
        'an EQ inside': await change(track(made.tracks[0], { eq: kit.eq })),
        'the volume of a clip inside': await change(clip('a', { volume: -6 })),
        'its own volume': await change(clip(made.C, { volume: -4 })),
        'its own pan': await change(clip(made.C, { pan: -0.3 })),
        // What does need the mix anew, to show that the count counts.
        'another stretch of a clip inside': await change(clip('a', { sourceIn: 2 })),
      };
      player.dispose();
      canvas.remove();
      Object.assign(mixer, { start: begin });
      Object.assign(source, { start, stop });
      return steps;
    });
    await info.attach('measured', { body: JSON.stringify(r, null, 1), contentType: 'application/json' });
    for (const [name, step] of Object.entries(r)) {
      const anew = name === 'another stretch of a clip inside';
      expect(step.restarted, name).toBe(anew ? 1 : 0);
      if (!anew) expect(step.stopped, name).toBe(0);
      else expect(step.stopped, name).toBeGreaterThan(0);
      // It goes on playing either way.
      expect(step.fed, name).toBe(true);
    }
    expect(errors).toEqual([]);
  });

  test('a cut, a cut of a piece, a cut that is moved and one that is taken back do not begin the mix anew while it plays', async ({
    page,
  }, info) => {
    const errors = trackErrors(page);
    await noReloads(page);
    await openSoundLab(page);
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const { core, engine } = lab;
      lab.init(160, 90);
      const assets = await kit.files(48000, 30);
      const flat = kit.project(
        assets,
        [{ compressor: kit.comp }, { volume: -2, eq: kit.eq }],
        [
          { id: 'a', lane: 0, assetId: 'mono', start: 0, duration: 800 },
          { id: 'b', lane: 1, assetId: 'stereo', start: 0, duration: 800 },
        ],
        { sampleRate: 48000 },
      );
      const made = kit.make(flat, ['a', 'b']);
      let project = made.q;
      // Every time the player begins its mix anew, every stretch of sound it hands to the browser
      // and every one it takes back, and every gain and panner it makes.
      const count = { restarts: 0, started: 0, stopped: 0, gains: 0, panners: 0 };
      let ctx: BaseAudioContext | null = null;
      const mixer = engine.AudioGraph.prototype;
      const source = AudioBufferSourceNode.prototype;
      const context = BaseAudioContext.prototype;
      const [begin, start, stop] = [mixer.start, source.start, source.stop];
      const [gain, panner] = [context.createGain, context.createStereoPanner];
      mixer.start = function (...args: unknown[]) {
        count.restarts++;
        return begin.apply(this, args);
      };
      source.start = function (...args: any[]) {
        count.started++;
        ctx = this.context;
        return start.apply(this, args as []);
      };
      source.stop = function (...args: any[]) {
        count.stopped++;
        return stop.apply(this, args as []);
      };
      context.createGain = function () {
        count.gains++;
        return gain.call(this);
      };
      context.createStereoPanner = function () {
        count.panners++;
        return panner.call(this);
      };
      const canvas = document.createElement('canvas');
      document.body.append(canvas);
      const player = new engine.Player(canvas, project, lab.resolver);
      player.play();
      const flowing = performance.now() + 15_000;
      while (performance.now() < flowing && !count.started) await new Promise((res) => setTimeout(res, 50));
      const until = async (time: number) => {
        while (ctx!.currentTime < time) await new Promise((res) => setTimeout(res, 50));
      };
      await until(ctx!.currentTime + 0.7);
      /** Make an edit, and say what the mixer did in the 0.8 s after it. */
      const change = async (edits: unknown[]) => {
        const was = { ...count };
        project = core.applyEdits(project, edits);
        player.setProject(project);
        await until(ctx!.currentTime + 0.8);
        return {
          restarted: count.restarts - was.restarts,
          stopped: count.stopped - was.stopped,
          fed: count.started > was.started,
          made: [count.gains - was.gains, count.panners - was.panners],
          pieces: core.audioPlan(project).sends.filter((send: any) => send.mix === made.C).length,
        };
      };
      const cut = (id: string, frame: number) => {
        const r = core.splitClips(project, [id], frame);
        return { edits: r.edits, piece: r.created[0] as string };
      };
      const steps: Record<string, object> = {};
      // Far ahead of where it plays, then behind it, then a piece cut again.
      const ahead = cut(made.C, 500);
      steps['a cut ahead'] = await change(ahead.edits);
      const behind = cut(made.C, 6);
      steps['a cut behind'] = await change(behind.edits);
      const again = cut(ahead.piece, 650);
      steps['a piece cut again'] = await change(again.edits);
      // The two pieces are one clip again, as an undo leaves them, and then a redo.
      const { duration } = project.clips[ahead.piece];
      const longer = duration + project.clips[again.piece].duration;
      steps['a cut taken back'] = await change([
        { op: 'removeClip', id: again.piece },
        { op: 'updateClip', id: ahead.piece, patch: { duration: longer } },
      ]);
      steps['a cut made again'] = await change([
        { op: 'updateClip', id: ahead.piece, patch: { duration } },
        ...again.edits.filter((e: any) => e.op === 'addClip'),
      ]);
      steps['a cut moved'] = await change(core.rollEdit(project, behind.piece, ahead.piece, -60));
      steps['the level of a piece'] = await change([
        { op: 'updateClip', id: behind.piece, patch: { volume: -5 } },
      ]);
      // What does need the mix anew, to show that the count counts: the piece that plays shows
      // another frame of the sequence, and is a run of its own.
      steps['a piece that carries on nothing any more'] = await change(
        core.slipClips(project, [behind.piece], 20),
      );
      // The last piece gone: what it played through is let go of, and the rest plays on.
      steps['a piece deleted'] = await change([{ op: 'removeClip', id: again.piece }]);
      player.dispose();
      canvas.remove();
      Object.assign(mixer, { start: begin });
      Object.assign(source, { start, stop });
      Object.assign(context, { createGain: gain, createStereoPanner: panner });
      return steps as Record<
        string,
        { restarted: number; stopped: number; fed: boolean; made: number[]; pieces: number }
      >;
    });
    await info.attach('measured', { body: JSON.stringify(r, null, 1), contentType: 'application/json' });
    const made: Record<string, number[]> = {
      'a cut ahead': [1, 1],
      'a cut behind': [1, 1],
      'a piece cut again': [1, 1],
      'a cut taken back': [0, 0],
      'a cut made again': [1, 1],
      'a cut moved': [0, 0],
      'the level of a piece': [0, 0],
      'a piece deleted': [0, 0],
    };
    expect(Object.entries(r).map(([name, step]) => [name, step.pieces])).toEqual([
      ['a cut ahead', 2],
      ['a cut behind', 3],
      ['a piece cut again', 4],
      ['a cut taken back', 3],
      ['a cut made again', 4],
      ['a cut moved', 4],
      ['the level of a piece', 4],
      ['a piece that carries on nothing any more', 0],
      ['a piece deleted', 0],
    ]);
    for (const [name, step] of Object.entries(r)) {
      // It goes on playing whatever is done.
      expect(step.fed, name).toBe(true);
      if (name === 'a piece that carries on nothing any more') {
        expect(step.restarted, name).toBe(1);
        expect(step.stopped, name).toBeGreaterThan(0);
        continue;
      }
      expect(step.restarted, name).toBe(0);
      expect(step.stopped, name).toBe(0);
      // A gain and a panner for a new piece, and nothing for anything else.
      expect(step.made, name).toEqual(made[name]);
    }
    expect(errors).toEqual([]);
  });

  test('a long compound clip in hundreds of pieces plays on with only those around it in the mix', async ({
    page,
  }, info) => {
    const errors = trackErrors(page);
    await noReloads(page);
    await openSoundLab(page);
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const { core, engine } = lab;
      lab.init(160, 90);
      const [mono] = await kit.files(48000, 26);
      // A hundred seconds: one file four times over, in a compound clip cut every ten frames.
      const clips = [0, 1, 2, 3].map((i) => ({
        id: `c${i}`,
        assetId: 'mono',
        start: i * 750,
        duration: 750,
      }));
      const flat = kit.project([mono], [{ compressor: kit.comp }], clips, { sampleRate: 48000 });
      const { q, C } = kit.make(
        flat,
        clips.map((c) => c.id),
      );
      const { cut, ids } = kit.pieces(
        q,
        C,
        Array.from({ length: 299 }, (_, i) => (i + 1) * 10),
      );
      const count = { restarts: 0, stopped: 0 };
      const mixer = engine.AudioGraph.prototype;
      const source = AudioBufferSourceNode.prototype;
      const [begin, stop] = [mixer.start, source.stop];
      let graph: any = null;
      mixer.start = function (...args: unknown[]) {
        graph = this;
        count.restarts++;
        return begin.apply(this, args);
      };
      source.stop = function (...args: any[]) {
        count.stopped++;
        return stop.apply(this, args as []);
      };
      const canvas = document.createElement('canvas');
      document.body.append(canvas);
      const player = new engine.Player(canvas, cut, lab.resolver);
      player.seek(40 * 30);
      player.play();
      /** The pieces that are in the mix, by their number: the first, the last and how many. */
      const near = (): number[] => {
        const at: number[] = [];
        ids.forEach((id: string, i: number) => graph.sends.has(id) && at.push(i));
        return [at[0], at[at.length - 1], at.length];
      };
      const loud = (): number => Math.max(...(Object.values(player.levels().tracks) as number[]));
      const wait = async (until: () => boolean): Promise<void> => {
        for (const end = performance.now() + 30_000; !until() && performance.now() < end;)
          await new Promise((res) => setTimeout(res, 20));
      };
      await wait(() => loud() > 0);
      const early = near();
      const { currentTime: from } = graph.ctx;
      // Heard all the time, from the first sound on until well past the next look around.
      let quietest = Infinity;
      await wait(() => {
        quietest = Math.min(quietest, loud());
        return graph.ctx.currentTime > from + 6.5;
      });
      const late = near();
      const { restarts, stopped } = count;
      player.dispose();
      canvas.remove();
      Object.assign(mixer, { start: begin });
      Object.assign(source, { stop });
      return { early, late, quietest, pieces: core.audioPlan(cut).sends.length, restarts, stopped };
    });
    await info.attach('measured', { body: JSON.stringify(r, null, 1), contentType: 'application/json' });
    expect(r.pieces).toBe(300);
    // Three pieces to a second, half a minute to either side of second 40, and then further on.
    expect(r.early).toEqual([30, 209, 180]);
    expect(r.late[0]).toBeGreaterThanOrEqual(45);
    expect(r.late[1]).toBeGreaterThanOrEqual(224);
    expect(r.late[2]).toBeLessThanOrEqual(181);
    expect(r.late[1] - r.late[0]).toBe(r.late[2] - 1);
    // It is heard on and on, and nothing is stopped or begun anew for it.
    expect(r.quietest).toBeGreaterThan(0.001);
    expect([r.restarts, r.stopped]).toEqual([1, 0]);
    expect(errors).toEqual([]);
  });

  test('a compound clip cut into pieces sounds as it did in one piece', async ({ page }, info) => {
    const errors = trackErrors(page);
    await noReloads(page);
    const measured: Record<string, { pieces: number; peak: number; apart: number; chunks: number }> = {};
    for (const rate of RATES) {
      await openSoundLab(page);
      const r = await page.evaluate(
        async ([rate, frames]) => {
          const { lab, kit } = window as any;
          const { core } = lab;
          lab.init(160, 90);
          const assets = await kit.files(rate);
          const out: Record<string, object> = {};
          for (const [fpsNum, fpsDen] of frames) {
            const settings = { sampleRate: rate, fpsNum, fpsDen };
            const seconds = Math.ceil((125 * fpsDen) / fpsNum);
            const compound = (q: any): string[] =>
              Object.values(q.clips)
                .filter((c: any) => c.seqId != null)
                .map((c: any) => c.id);
            const say = async (name: string, clips: any[]) => {
              // Two tracks with a fader and a pan each, which the tracks of the sequence take over.
              const flat = kit.project(assets, [{ volume: -3, pan: -0.4 }, { volume: 1 }], clips, settings);
              const made = kit.make(
                flat,
                clips.map((c) => c.id),
              );
              const whole = kit.patch(made.q, made.C, { volume: -4, pan: 0.2 });
              // Cut twice a frame apart and once more. At 29.97 each cut falls between two samples.
              let cut = whole;
              for (const frame of [47, 48, 83])
                cut = kit.edit(cut, core.splitClips(cut, compound(cut), frame).edits);
              out[`${name} at ${rate} Hz, ${fpsNum}/${fpsDen}`] = {
                pieces: compound(cut).length,
                peak: kit.peak(await kit.render(whole, 0, seconds)),
                apart: kit.apart(await kit.render(whole, 0, seconds), await kit.render(cut, 0, seconds)),
                // In chunks as an export makes them, with borders inside the pieces.
                chunks: kit.apart(
                  await kit.chunked(whole, seconds, 1, true),
                  await kit.chunked(cut, seconds, 1, true),
                ),
              };
            };
            const keys = {
              volume: [
                { t: 30, v: -9, e: 'linear' },
                { t: 70, v: 2, e: 'linear' },
              ],
            };
            const a = { id: 'a', lane: 0, start: 10, duration: 100 };
            const b = { id: 'b', lane: 1, start: 20, duration: 90 };
            // The cuts fall in the fade in of the first clip and in its fade out, and between
            // the volume keyframes of the second.
            await say('as it is', [
              { ...a, assetId: 'mono', sourceIn: 0.25, fadeIn: 60, fadeOut: 50 },
              { ...b, assetId: 'stereo', sourceIn: 1, pan: 0.4, keyframes: keys },
            ]);
            await say('backwards', [
              { ...a, assetId: 'mono', sourceIn: 0.25, reverse: true, fadeIn: 60 },
              { ...b, assetId: 'stereo', sourceIn: 1, reverse: true },
            ]);
            await say('on a ramp', [
              { ...a, assetId: 'mono', sourceIn: 1, ramp: core.shapeRamp('rampUp', 1, 4, false) },
            ]);
            await say('with its pitch kept', [
              { ...a, assetId: 'mono', sourceIn: 1, speed: 1.5, keepPitch: true },
            ]);
            await say('converted', [
              { ...a, assetId: 'other', sourceIn: 0.5, fadeIn: 60 },
              { ...b, assetId: 'mono', speed: 1.5 },
            ]);
            await say('converted backwards', [
              { ...a, assetId: 'other', sourceIn: 0.5, reverse: true },
              { ...b, assetId: 'stereo', speed: 0.5, reverse: true },
            ]);
          }
          return out;
        },
        [rate, FRAMES] as const,
      );
      Object.assign(measured, r);
    }
    await info.attach('measured', {
      body: JSON.stringify(measured, null, 1),
      contentType: 'application/json',
    });
    expect(Object.keys(measured).length).toBe(24);
    for (const [name, m] of Object.entries(measured)) {
      expect(m.pieces, name).toBe(4);
      expect(m.peak, name).toBeGreaterThan(0.1);
      // The pieces carry on one another, and play the sequence once: each clip inside is one
      // voice across every cut, read, converted and retimed as for the clip that was not cut. So
      // it is the same samples however its sound is made, in one go and chunk for chunk.
      expect(m.apart, `${name}: ${db(m.apart)}`).toBe(0);
      expect(m.chunks, `${name} in chunks: ${db(m.chunks)}`).toBe(0);
    }
    expect(errors).toEqual([]);
  });

  test('a compound clip with a compressor and an EQ inside sounds the same cut in two and in four', async ({
    page,
  }, info) => {
    const errors = trackErrors(page);
    await noReloads(page);
    const measured: Record<string, Record<string, number>> = {};
    for (const rate of RATES) {
      await openSoundLab(page);
      const r = await page.evaluate(
        async ([rate, frames]) => {
          const { lab, kit } = window as any;
          const { core } = lab;
          lab.init(160, 90);
          const assets = await kit.files(rate);
          const out: Record<string, Record<string, number>> = {};
          for (const [fpsNum, fpsDen] of frames) {
            const settings = { sampleRate: rate, fpsNum, fpsDen };
            // Two tracks that sound all the while, loud enough for the compressor to work: it is
            // on the one, an EQ on the other. A compressor that began afresh at a cut would let
            // the sound through at full level there, and an EQ would click.
            const flat = kit.project(
              assets,
              [
                { volume: -2, pan: -0.3, compressor: kit.comp },
                { volume: 1, eq: kit.eq },
              ],
              [
                { id: 'a', lane: 0, assetId: 'mono', start: 10, duration: 140, sourceIn: 0.25 },
                { id: 'b', lane: 1, assetId: 'stereo', start: 10, duration: 140, sourceIn: 1 },
              ],
              settings,
            );
            const made = kit.make(flat, ['a', 'b']);
            const whole = kit.patch(made.q, made.C, { volume: -4, pan: 0.2 });
            const two = kit.pieces(whole, made.C, [70]);
            // Twice a frame apart and once more. At 29.97 each cut falls between two samples.
            const four = kit.pieces(whole, made.C, [47, 48, 83]);
            const runs = (p: any): number =>
              core.audioPlan(p).sends.filter((send: any) => send.mix === made.C).length;
            // Up to frame 135, while both clips still sound: what a compressor and an EQ give out
            // after the last clip of their track is not the same from one render to the next.
            const seconds = (135 * fpsDen) / fpsNum;
            const once: Float32Array = await kit.render(whole, 0, seconds);
            const chunks: Float32Array = await kit.chunked(whole, seconds, 1, true);
            const loose: Float32Array = await kit.chunked(whole, seconds, 1.5, false);
            // And on over the end of the clips at frame 150, for what is left of the sound there.
            const long = (170 * fpsDen) / fpsNum;
            const ended = kit.sampleOf(150, settings);
            const over: Float32Array = await kit.render(whole, 0, long);
            const overFour: Float32Array = await kit.render(four.cut, 0, long);
            out[`${rate} Hz, ${fpsNum}/${fpsDen}`] = {
              pieces: runs(two.cut) * 10 + runs(four.cut),
              peak: kit.peak(once),
              squeezed: kit.peak(once) / kit.peak(await kit.render(flat, 0, seconds)),
              itself: kit.apart(once, await kit.render(whole, 0, seconds)),
              two: kit.apart(once, await kit.render(two.cut, 0, seconds)),
              four: kit.apart(once, await kit.render(four.cut, 0, seconds)),
              // In chunks as an export makes them, chunks against chunks: with the decodes
              // carried along, and each chunk decoding for itself.
              chunksItself: kit.apart(chunks, await kit.chunked(whole, seconds, 1, true)),
              chunksTwo: kit.apart(chunks, await kit.chunked(two.cut, seconds, 1, true)),
              chunksFour: kit.apart(chunks, await kit.chunked(four.cut, seconds, 1, true)),
              looseFour: kit.apart(loose, await kit.chunked(four.cut, seconds, 1.5, false)),
              after: kit.peak(over, ended),
              afterFour: kit.peak(overFour, ended),
              // Measured and not held to anything: see below.
              afterItselfApart: kit.apart(over, await kit.render(whole, 0, long), ended),
              afterFourApart: kit.apart(over, overFour, ended),
            };
          }
          return out;
        },
        [rate, FRAMES] as const,
      );
      Object.assign(measured, r);
    }
    await info.attach('measured', {
      body: JSON.stringify(measured, null, 1),
      contentType: 'application/json',
    });
    expect(Object.keys(measured).length).toBe(4);
    for (const [name, m] of Object.entries(measured)) {
      // One run of two pieces and one of four.
      expect(m.pieces, name).toBe(24);
      expect(m.peak, name).toBeGreaterThan(0.1);
      // Not a sample is another: in one go, and chunk for chunk.
      expect(m.itself, name).toBe(0);
      expect(m.two, `${name}, in two: ${db(m.two)}`).toBe(0);
      expect(m.four, `${name}, in four: ${db(m.four)}`).toBe(0);
      expect(m.chunksItself, name).toBe(0);
      expect(m.chunksTwo, `${name}, in two, in chunks: ${db(m.chunksTwo)}`).toBe(0);
      expect(m.chunksFour, `${name}, in four, in chunks: ${db(m.chunksFour)}`).toBe(0);
      expect(m.looseFour, `${name}, in four, each chunk for itself: ${db(m.looseFour)}`).toBe(0);
      // What the compressor still holds when the clips end, and what the EQ rings out, is heard
      // after the last piece as it is after the clip that was not cut: the last piece is not
      // closed where it ends. The two are not held against each other sample for sample there,
      // where a browser does not render the same thing twice.
      expect(m.after, name).toBeGreaterThan(0.01);
      expect(m.afterFour, name).toBeGreaterThan(0.01);
    }
    expect(errors).toEqual([]);
  });

  test('the pieces of a cut compound clip are its mix, each at its own level, pan and fades', async ({
    page,
  }, info) => {
    const errors = trackErrors(page);
    await noReloads(page);
    const measured: Record<string, Record<string, number>> = {};
    for (const rate of RATES) {
      await openSoundLab(page);
      const r = await page.evaluate(
        async ([rate, frames]) => {
          const { lab, kit } = window as any;
          const { core } = lab;
          lab.init(160, 90);
          const assets = await kit.files(rate);
          const out: Record<string, Record<string, number>> = {};
          for (const [fpsNum, fpsDen] of frames) {
            const settings = { sampleRate: rate, fpsNum, fpsDen };
            const flat = kit.project(
              assets,
              [
                { volume: -2, pan: -0.3, compressor: kit.comp },
                { volume: 1, eq: kit.eq },
              ],
              [
                { id: 'a', lane: 0, assetId: 'mono', start: 10, duration: 140, sourceIn: 0.25 },
                { id: 'b', lane: 1, assetId: 'stereo', start: 10, duration: 140, sourceIn: 1 },
              ],
              settings,
            );
            const { q, C } = kit.make(flat, ['a', 'b']);
            const { cut, ids } = kit.pieces(q, C, [47, 48, 83]);
            // The first quieter and faded in, the second to the right, the third at another
            // level, the fourth faded out.
            const own = [{ volume: -6, fadeIn: 20 }, { pan: 0.5 }, { volume: -3 }, { fadeOut: 15 }];
            let shaped = cut;
            ids.forEach((id: string, i: number) => (shaped = kit.patch(shaped, id, own[i])));
            // To just before the clips end: frames 10 to 149.
            const seconds = (149 * fpsDen) / fpsNum;
            const got: Float32Array = await kit.render(shaped, 0, seconds);
            const mix: Float32Array = await kit.render(q, 0, seconds);
            // The clip that was not cut, with what one piece has, is that piece over its frames:
            // a fade in lies where the clip begins and a fade out where it ends, cut or not.
            const as = (change: object): Promise<Float32Array> =>
              kit.render(kit.patch(q, C, change), 0, seconds);
            const level = Math.fround(core.dbToGain(-3));
            const at = [47, 48, 83].map((frame) => kit.sampleOf(frame, settings));
            const end = got.length / 2;
            // The fade out is over the last fifteen frames: it begins a little after frame 134.
            const fades = kit.sampleOf(134, settings);
            const faded: Float32Array = await as(own[3]);
            out[`${rate} Hz, ${fpsNum}/${fpsDen}`] = {
              peak: kit.peak(got),
              first: kit.apart(got, await as(own[0]), 0, at[0]),
              second: kit.apart(got, await as(own[1]), at[0], at[1]),
              // At a level, the mix times that level.
              third: kit.apart(
                got,
                mix.map((x) => Math.fround(x * level)),
                at[1],
                at[2],
              ),
              fourth: kit.apart(got, faded, at[2], fades),
              fading: kit.apart(got, faded, fades, end),
              fade: kit.apart(mix, faded, fades, end),
              // Each of them really is another sound than the mix as it is: by a sample to
              // either side of a cut, the piece on the other side of it would be far off.
              plain: Math.min(
                kit.apart(got, mix, at[0] - 1000, at[0]),
                kit.apart(got, mix, at[0], at[1]),
                kit.apart(got, mix, at[1], at[2]),
                kit.apart(got, mix, end - 1000, end),
              ),
              early: kit.apart(got, await as(own[1]), at[0] - 1, at[0]),
              late: kit.apart(
                got,
                mix.map((x) => Math.fround(x * level)),
                at[2],
                at[2] + 1,
              ),
            };
          }
          return out;
        },
        [rate, FRAMES] as const,
      );
      Object.assign(measured, r);
    }
    await info.attach('measured', {
      body: JSON.stringify(measured, null, 1),
      contentType: 'application/json',
    });
    expect(Object.keys(measured).length).toBe(4);
    for (const [name, m] of Object.entries(measured)) {
      expect(m.peak, name).toBeGreaterThan(0.1);
      expect(m.plain, name).toBeGreaterThan(0.01);
      // Each piece from its first sample to its last, with nothing of its neighbour in either.
      expect(m.first, `${name}, the first: ${db(m.first)}`).toBe(0);
      expect(m.second, `${name}, the second: ${db(m.second)}`).toBe(0);
      expect(m.third, `${name}, the third: ${db(m.third)}`).toBe(0);
      expect(m.fourth, `${name}, the fourth: ${db(m.fourth)}`).toBe(0);
      // A fade out is written from where its clip begins, which for the piece is another frame
      // than for the clip that was not cut: the same curve at times that differ in their last
      // digits, which a browser's ramps turn into a last bit or two of a sample.
      expect(m.fade, name).toBeGreaterThan(0.1);
      expect(m.fading, `${name}, the fade out: ${db(m.fading)}`).toBeLessThan(2e-6);
      // The sample before the second piece is not the second piece's, nor is the first sample
      // of the fourth the third's.
      expect(m.early, name).toBeGreaterThan(1e-4);
      expect(m.late, name).toBeGreaterThan(1e-4);
    }
    expect(errors).toEqual([]);
  });

  test('every sample of a cut compound clip is heard through one piece, wherever between two samples a cut falls', async ({
    page,
  }, info) => {
    const errors = trackErrors(page);
    await noReloads(page);
    const measured: Record<string, { cuts: number; between: number; go: number[]; chunks: number[] }> = {};
    for (const rate of RATES) {
      await openSoundLab(page);
      const r = await page.evaluate(
        async ([rate, frames]) => {
          const { lab, kit } = window as any;
          lab.init(160, 90);
          // The same value all along: what is heard of it says which pieces let it through.
          const flat = new Float32Array(rate * 8).fill(0.25);
          const asset = await lab.addFile(
            'flat',
            URL.createObjectURL(kit.floatWav([flat], rate)),
            'flat.wav',
          );
          const out: Record<string, unknown> = {};
          for (const [fpsNum, fpsDen] of [...frames, [24000, 1001]]) {
            const settings = { sampleRate: rate, fpsNum, fpsDen };
            const p = kit.project(
              [asset],
              [{}],
              [{ id: 'a', assetId: 'flat', start: 3, duration: 180 }],
              settings,
            );
            const { q, C } = kit.make(p, ['a']);
            const cuts: number[] = [];
            for (let frame = 5; frame < 180; frame += 1 + (frame % 9)) cuts.push(frame);
            const { cut, ids } = kit.pieces(q, C, cuts);
            // To the left and to the right by turns, so that every sample says whose it is.
            let turns = cut;
            ids.forEach((id: string, i: number) => (turns = kit.patch(turns, id, { pan: i % 2 ? 1 : -1 })));
            const edges = [3, ...cuts].map((frame) => kit.sampleOf(frame, settings));
            // The clip ends at frame 183. A render that stops between two samples has nothing on
            // its last one, whatever is in it, so the samples are counted up to a frame before.
            const last = kit.sampleOf(181, settings);
            // How many samples are heard through the piece they are in and through no other, how
            // many through another as well or instead, and how many through none.
            const count = (x: Float32Array): number[] => {
              const half = x.length / 2;
              const found = [0, 0, 0];
              let i = edges[0];
              edges.forEach((_, n) => {
                for (const end = edges[n + 1] ?? last; i < end; i++) {
                  const both = [Math.abs(x[i]) > 1e-9, Math.abs(x[half + i]) > 1e-9];
                  const [its, other] = n % 2 ? both.reverse() : both;
                  found[other ? 1 : its ? 0 : 2]++;
                }
              });
              return found;
            };
            const seconds = (182 * fpsDen) / fpsNum;
            out[`${rate} Hz, ${fpsNum}/${fpsDen}`] = {
              cuts: cuts.length,
              between: cuts.filter((frame) => (frame * fpsDen * rate) % fpsNum).length,
              go: count(await kit.render(turns, 0, seconds)),
              chunks: count(await kit.chunked(turns, seconds, 0.7, true)),
            };
          }
          return out as Record<string, { cuts: number; between: number; go: number[]; chunks: number[] }>;
        },
        [rate, FRAMES] as const,
      );
      Object.assign(measured, r);
    }
    await info.attach('measured', {
      body: JSON.stringify(measured, null, 1),
      contentType: 'application/json',
    });
    expect(Object.keys(measured).length).toBe(6);
    for (const [name, m] of Object.entries(measured)) {
      expect(m.cuts, name).toBeGreaterThan(30);
      for (const [its, others, none] of [m.go, m.chunks]) {
        expect(its, name).toBeGreaterThan(5 * 44100);
        expect([others, none], name).toEqual([0, 0]);
      }
    }
    // At 44100 samples and 29.97 frames a second a cut almost never falls on a sample.
    expect(measured['44100 Hz, 30000/1001'].between).toBeGreaterThan(30);
    expect(errors).toEqual([]);
  });

  test('without its middle piece a cut compound clip plays the piece before as if it were there, and the one after anew', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await noReloads(page);
    await openSoundLab(page);
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const { core } = lab;
      lab.init(160, 90);
      const assets = await kit.files(48000);
      const settings = { sampleRate: 48000, fpsNum: 30000, fpsDen: 1001 };
      const flat = kit.project(
        assets,
        [{ compressor: kit.comp, eq: kit.eq }, { volume: -4 }],
        [
          { id: 'a', lane: 0, assetId: 'mono', start: 4, duration: 170 },
          { id: 'b', lane: 1, assetId: 'stereo', start: 4, duration: 170 },
        ],
        settings,
      );
      const { q, C } = kit.make(flat, ['a', 'b']);
      const { cut, ids } = kit.pieces(q, C, [60, 100]);
      const [first, middle, last] = ids;
      const gone = kit.edit(cut, [{ op: 'removeClip', id: middle }]);
      const alone = kit.edit(gone, [{ op: 'removeClip', id: first }]);
      const [out, back] = [60, 100].map((frame) => kit.sampleOf(frame, settings));
      const render = (p: any): Promise<Float32Array> => kit.render(p, 0, (170 * 1001) / 30000);
      const [whole, without, by] = [await render(q), await render(gone), await render(alone)];
      const same: Record<string, number> = {};
      for (const [name, p] of [
        ['switched off', kit.patch(cut, middle, { enabled: false })],
        ['muted', kit.patch(cut, middle, { audioMuted: true })],
      ])
        same[name] = kit.apart(without, await render(p));
      return {
        last: !!gone.clips[last],
        runs: core.audioPlan(gone).sends.filter((s: any) => s.mix !== undefined).length,
        before: kit.apart(whole, without, 0, out),
        after: kit.apart(by, without, back),
        // The compressor has not heard what came before, so this is not what the whole clip plays.
        anew: kit.apart(whole, without, back, back + 2000),
        // The compressor gives everything out 6 ms late, 288 samples. What comes after that, once the
        // first piece has ended, is the EQ ringing on.
        ringing: kit.peak(without, out + 340, out + 600),
        // By half a second later the EQ and the compressor have nothing left to give.
        between: kit.peak(without, out + 24000, back),
        peak: kit.peak(without, back),
        same,
      };
    });
    expect(r.last).toBe(true);
    expect(r.runs).toBe(0);
    expect(r.peak).toBeGreaterThan(0.1);
    expect(r.before).toBe(0);
    expect(r.after).toBe(0);
    expect(r.anew).toBeGreaterThan(0.01);
    expect(r.between).toBeLessThan(1e-3);
    expect(r.ringing).toBeGreaterThan(1e-3);
    // The browser stops a filter that has nothing more to do, at the one moment or a few hundredths
    // of a second later, when what it still gives is about 80 dB below full level.
    for (const [name, apart] of Object.entries(r.same)) expect(apart, name).toBeLessThan(2e-4);
    expect(errors).toEqual([]);
  });

  test('a compound clip cut into pieces inside another sounds as it did in one piece, and so does the other cut over it', async ({
    page,
  }, info) => {
    const errors = trackErrors(page);
    await noReloads(page);
    const measured: Record<string, Record<string, number>> = {};
    for (const [rate, fps] of [
      [48000, FRAMES[1]],
      [44100, FRAMES[0]],
      [44100, FRAMES[1]],
    ] as const) {
      await openSoundLab(page);
      const r = await page.evaluate(
        async ([rate, fpsNum, fpsDen]) => {
          const { lab, kit } = window as any;
          const { core } = lab;
          lab.init(160, 90);
          const assets = await kit.files(rate);
          const settings = { sampleRate: rate, fpsNum, fpsDen };
          const flat = kit.project(
            assets,
            [
              { volume: -2, pan: -0.3, compressor: kit.comp },
              { volume: 1, eq: kit.eq },
            ],
            [
              { id: 'a', lane: 0, assetId: 'mono', start: 10, duration: 140, sourceIn: 0.25 },
              { id: 'b', lane: 1, assetId: 'stereo', start: 10, duration: 140, sourceIn: 1 },
            ],
            settings,
          );
          const inner = kit.make(flat, ['a', 'b']);
          // The clip in one piece inside another compound clip, and its four pieces inside one.
          const whole = kit.make(inner.q, [inner.C]);
          const cut = kit.pieces(inner.q, inner.C, [47, 48, 83]);
          const around = kit.make(cut.cut, cut.ids);
          // And that one cut as well, across the pieces inside it.
          const both = kit.pieces(around.q, around.C, [60, 100]);
          const sends = (p: any): string[] =>
            core.audioPlan(p).sends.map((send: any) => `${send.key.split('/').length}${send.mix ? 'r' : ''}`);
          const seconds = (135 * fpsDen) / fpsNum;
          const once: Float32Array = await kit.render(whole.q, 0, seconds);
          const chunks: Float32Array = await kit.chunked(whole.q, seconds, 1, true);
          return {
            [`${rate} Hz, ${fpsNum}/${fpsDen}`]: {
              // Four pieces of a run one level down; then three of a run on the timeline as well.
              inside: sends(around.q).filter((x) => x === '2r').length,
              outside: sends(both.cut).filter((x) => x === '1r').length,
              insideStill: sends(both.cut).filter((x) => x === '2r').length,
              peak: kit.peak(once),
              flat: kit.apart(once, await kit.render(inner.q, 0, seconds)),
              itself: kit.apart(once, await kit.render(whole.q, 0, seconds)),
              cutInside: kit.apart(once, await kit.render(around.q, 0, seconds)),
              cutBoth: kit.apart(once, await kit.render(both.cut, 0, seconds)),
              chunksInside: kit.apart(chunks, await kit.chunked(around.q, seconds, 1, true)),
              chunksBoth: kit.apart(chunks, await kit.chunked(both.cut, seconds, 1, true)),
            },
          };
        },
        [rate, fps[0], fps[1]] as const,
      );
      Object.assign(measured, r);
    }
    await info.attach('measured', {
      body: JSON.stringify(measured, null, 1),
      contentType: 'application/json',
    });
    expect(Object.keys(measured).length).toBe(3);
    for (const [name, m] of Object.entries(measured)) {
      expect([m.inside, m.outside, m.insideStill], name).toEqual([4, 3, 4]);
      expect(m.peak, name).toBeGreaterThan(0.1);
      expect(m.itself, name).toBe(0);
      expect(m.cutInside, `${name}, cut inside: ${db(m.cutInside)}`).toBe(0);
      expect(m.cutBoth, `${name}, cut inside and outside: ${db(m.cutBoth)}`).toBe(0);
      expect(m.chunksInside, `${name}, cut inside, in chunks: ${db(m.chunksInside)}`).toBe(0);
      expect(m.chunksBoth, `${name}, cut inside and outside, in chunks: ${db(m.chunksBoth)}`).toBe(0);
    }
    expect(errors).toEqual([]);
  });

  test('a trimmed compound clip shows the same stretch of a clip that plays backwards, at another speed or on a ramp', async ({
    page,
  }, info) => {
    const errors = trackErrors(page);
    await noReloads(page);
    const measured: Record<string, Record<string, any>> = {};
    for (const rate of RATES) {
      await openSoundLab(page);
      const r = await page.evaluate(async (rate) => {
        const { lab, kit } = window as any;
        const { core } = lab;
        lab.init(160, 90);
        const assets = await kit.files(rate);
        const per = rate / 30;
        const out: Record<string, object> = {};
        const say = async (name: string, props: object) => {
          const clip = { id: 'a', start: 30, duration: 60, sourceIn: 0.5, ...props };
          const flat = kit.project(assets, [{ volume: -2 }], [clip], { sampleRate: rate });
          const { q, C } = kit.make(flat, ['a']);
          const trim = (p: any, id: string) => {
            const t = kit.edit(p, core.trimClips(p, [id], 'start', 12));
            return kit.edit(t, core.trimClips(t, [id], 'end', -7));
          };
          const t = trim(q, C);
          const trimmed = await kit.render(t, 0, 4);
          out[`${name} at ${rate} Hz`] = {
            shown: [t.clips[C].start, core.clipEnd(t.clips[C])],
            peak: kit.peak(trimmed),
            // Against that stretch of the clip as it sounded before, and against the clip itself
            // trimmed as much.
            apart: kit.apart(trimmed, kit.only(await kit.render(flat, 0, 4), 42 * per, 83 * per)),
            itself: kit.apart(trimmed, await kit.render(trim(flat, 'a'), 0, 4)),
            outside: Math.max(kit.peak(trimmed, 0, 42 * per), kit.peak(trimmed, 83 * per)),
            // In chunks with borders at 2 s, inside what is shown, with the decodes carried along
            // and without.
            carried: kit.apart(await kit.chunked(t, 4, 1, true), trimmed),
            chunks: kit.apart(await kit.chunked(t, 4, 1, false), trimmed),
          };
        };
        await say('backwards', { assetId: 'mono', reverse: true });
        await say('on a ramp', { assetId: 'mono', sourceIn: 1, ramp: core.shapeRamp('rampUp', 1, 4, false) });
        await say('with its pitch kept', { assetId: 'mono', speed: 1.5, keepPitch: true });
        await say('backwards with its pitch kept', {
          assetId: 'mono',
          speed: 0.5,
          keepPitch: true,
          reverse: true,
        });
        await say('converted', { assetId: 'other' });
        await say('converted backwards', { assetId: 'other', reverse: true });
        await say('converted, faster', { assetId: 'mono', speed: 1.5 });
        await say('converted, slower and backwards', { assetId: 'stereo', speed: 0.5, reverse: true });
        return out;
      }, rate);
      Object.assign(measured, r);
    }
    await info.attach('measured', {
      body: JSON.stringify(measured, null, 1),
      contentType: 'application/json',
    });
    expect(Object.keys(measured).length).toBe(16);
    for (const [name, m] of Object.entries(measured)) {
      expect(m.shown, name).toEqual([42, 83]);
      expect(m.peak, name).toBeGreaterThan(0.1);
      expect(m.outside, name).toBe(0);
      // As in the test of the pieces above: the same samples where nothing is converted, a last
      // bit or two apart where every sample is worked out from where the sound begins.
      const converted = name.startsWith('converted');
      if (converted) expect(m.apart, `${name}: ${db(m.apart)}`).toBeLessThan(5e-7);
      else expect(m.apart, `${name}: ${db(m.apart)}`).toBe(0);
      expect(m.itself, `${name}, the clip itself: ${db(m.itself)}`).toBeLessThan(converted ? 5e-7 : 1e-10);
      // Chunks join as they do without a compound clip (see the test of the chunks above).
      for (const apart of [m.carried, m.chunks])
        expect(apart, `${name} in chunks: ${db(apart)}`).toBeLessThan(converted ? 5e-7 : 1e-10);
    }
    expect(errors).toEqual([]);
  });

  test('a compound clip that plays moves the meter of the track it lies on', async ({ page }, info) => {
    const errors = trackErrors(page);
    await noReloads(page);
    await openSoundLab(page);
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const { engine } = lab;
      lab.init(160, 90);
      const assets = await kit.files(48000, 30);
      const flat = kit.project(
        assets,
        [{}, { volume: -2 }, {}],
        [
          { id: 'a', lane: 0, assetId: 'mono', start: 0, duration: 800 },
          { id: 'b', lane: 1, assetId: 'stereo', start: 0, duration: 800 },
        ],
        { sampleRate: 48000 },
      );
      // The compound clip lies on the first track its clips were on, and the second is left empty.
      const { q, C } = kit.make(flat, ['a', 'b']);
      const home: string = q.clips[C].trackId;
      const canvas = document.createElement('canvas');
      document.body.append(canvas);
      const player = new engine.Player(canvas, q, lab.resolver);
      player.play();
      // The loudest each meter shows in the first second after sound has reached the master.
      const most: Record<string, number> = { master: 0 };
      const until = performance.now() + 20_000;
      let heardAt = 0;
      while (performance.now() < until && (!heardAt || performance.now() < heardAt + 1000)) {
        const { master, tracks } = player.levels();
        most.master = Math.max(most.master, ...master);
        for (const [id, level] of Object.entries(tracks) as [string, number][])
          most[id] = Math.max(most[id] ?? 0, level);
        if (!heardAt && most.master > 0.05) heardAt = performance.now();
        await new Promise((res) => setTimeout(res, 30));
      }
      player.dispose();
      canvas.remove();
      const { master, [home]: own, ...others } = most;
      return { master, own, others, metered: Object.keys(most).length };
    });
    await info.attach('measured', { body: JSON.stringify(r, null, 1), contentType: 'application/json' });
    expect(r.master).toBeGreaterThan(0.05);
    expect(r.own).toBeGreaterThan(0.05);
    // The master, the track of the compound clip and the two other tracks of the timeline, which
    // have nothing on them: no track inside the compound clip has a meter of its own out here.
    expect(r.metered).toBe(4);
    expect(Object.values(r.others)).toEqual([0, 0]);
    expect(errors).toEqual([]);
  });
});
