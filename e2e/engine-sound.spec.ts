import { expect, test, type Page } from '@playwright/test';
import { noReloads, trackErrors } from './helpers';
import { db, openSoundLab } from './sound-lab';

/**
 * Crossfades, music that goes down for a voice, and the master, driven through the engine lab page
 * on sound that is made here. What is promised is that an export sounds as the preview does,
 * wherever either of them begins, so most of it is a comparison of samples; and that a crossfade
 * and a voice are heard as they are drawn, which is one of levels.
 */

/** The sound lab with a few more sounds and measures. */
async function open(page: Page): Promise<void> {
  await noReloads(page);
  await openSoundLab(page);
  await page.evaluate(() => {
    const { lab, kit } = window as any;
    const { core, engine } = lab;
    lab.init(160, 90);
    Object.assign(kit, {
      /** Noise like that of the sea: no two seeds have anything in common. `level` is its RMS. */
      hiss(rate: number, seconds: number, seed: number, level: number): Float32Array {
        let a = seed * 7919 + 1;
        const next = (): number => {
          a = (a + 0x6d2b79f5) | 0;
          let t = Math.imul(a ^ (a >>> 15), 1 | a);
          t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
          return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
        return Float32Array.from(
          { length: Math.round(rate * seconds) },
          () => level * Math.sqrt(-2 * Math.log(next() + 1e-12)) * Math.cos(2 * Math.PI * next()),
        );
      },
      /** A voice that says "aah" over each of `words` (seconds), at 140 Hz with its overtones. */
      voice(rate: number, seconds: number, words: [number, number][], level = 0.3): Float32Array {
        const out = new Float32Array(Math.round(rate * seconds));
        for (const [from, to] of words)
          for (let i = Math.round(from * rate); i < to * rate; i++) {
            const t = i / rate;
            const phase = 2 * Math.PI * (140 * t + 0.6 * Math.sin(2 * Math.PI * 5 * t));
            const swell = Math.min(1, (t - from) / 0.02, (to - t) / 0.02);
            let v = 0;
            for (let k = 1; k <= 12; k++) v += Math.sin(k * phase) / k;
            out[i] = level * swell * v * 0.5;
          }
        return out;
      },
      /** A file of these channels, as an asset of the lab. */
      add: (id: string, channels: Float32Array[], rate = 48000) =>
        lab.addFile(id, URL.createObjectURL(kit.floatWav(channels, rate)), `${id}.wav`),
      /** The level in dB of both channels of a render between two samples. */
      level(x: Float32Array, from: number, to: number): number {
        const half = x.length / 2;
        let sum = 0;
        for (const base of [0, half]) for (let i = base + from; i < base + to; i++) sum += x[i] * x[i];
        return 10 * Math.log10(sum / (2 * (to - from)) + 1e-20);
      },
      /** What an export makes of a mix: the fader and the limiter over it, in one go. */
      master(mix: Float32Array, project: any): Float32Array {
        const half = mix.length / 2;
        const buffer = new AudioBuffer({
          numberOfChannels: 2,
          length: half,
          sampleRate: project.settings.sampleRate,
        });
        buffer.copyToChannel(mix.slice(0, half), 0);
        buffer.copyToChannel(mix.slice(half), 1);
        const out = new engine.Mastering(project, project.settings.sampleRate).pass(buffer, true);
        const both = new Float32Array(mix.length);
        both.set(out.getChannelData(0), 0);
        both.set(out.getChannelData(1), half);
        return both;
      },
      cross: (duration: number) => ({ type: 'crossfade', duration, params: {} }),
      duck: { ...core.DEFAULT_DUCK, enabled: true },
    });
  });
}

/** What rounding of 32-bit numbers leaves, and nothing that anybody could hear: −120 dB. */
const SAME = 1e-6;

test.describe('crossfades', () => {
  test('keep the level where two sounds cross, whatever each of them is played like', async ({ page }) => {
    const errors = trackErrors(page);
    await open(page);
    const measured: Record<string, number[]> = await page.evaluate(async () => {
      const { kit } = window as any;
      const rate = 48000;
      const assets = [
        await kit.add('A', [kit.hiss(rate, 14, 1, 0.1), kit.hiss(rate, 14, 2, 0.1)]),
        await kit.add('B', [kit.hiss(rate, 14, 3, 0.1), kit.hiss(rate, 14, 4, 0.1)]),
        await kit.add('M', [kit.hiss(44100, 14, 5, 0.1)], 44100),
      ];
      const out: Record<string, number[]> = {};
      /** The level over the cut at two seconds, a tenth of a second at a time, against that beside it. */
      const say = async (name: string, one: object, other: object, cross: unknown = kit.cross(18)) => {
        const p = kit.project(
          assets,
          [{}],
          [
            { id: 'a', assetId: 'A', start: 0, duration: 60, sourceIn: 3, ...one },
            { id: 'b', assetId: 'B', start: 60, duration: 60, sourceIn: 5, transIn: cross, ...other },
          ],
        );
        const x = await kit.render(p, 0.5, 3);
        // Each side against its own level: a file of one channel is as loud on both.
        const before = kit.level(x, 0.1 * rate, 1.1 * rate);
        const after = kit.level(x, 1.9 * rate, 2.9 * rate);
        out[name] = [];
        for (let t = 1.15; t < 1.8 - 1e-9; t += 0.05) {
          const share = Math.max(0, Math.min(1, (t + 0.05 - 1.2) / 0.6));
          const power = 10 ** (before / 10) * (1 - share) + 10 ** (after / 10) * share;
          // At equal power the levels of the two sides cross on a sine: near enough for sides that are alike.
          const at = kit.level(x, Math.round(t * rate), Math.round((t + 0.1) * rate));
          out[name].push(at - (Math.abs(before - after) < 0.3 ? 10 * Math.log10(power) : before));
        }
      };
      await say('no crossfade', {}, {}, null);
      await say('plain', {}, {});
      await say('150 %', { speed: 1.5 }, { speed: 1.5 });
      await say('80 %, pitch kept', { speed: 0.8, keepPitch: true }, { speed: 0.8, keepPitch: true });
      await say('the first backwards', { reverse: true }, {});
      await say('the second backwards', {}, { reverse: true });
      await say('one channel at another rate', { assetId: 'M' }, { assetId: 'M', sourceIn: 9 });
      await say('four frames of sound beyond the cut', {}, { sourceIn: 4 / 30 });
      return out;
    });
    for (const [name, levels] of Object.entries(measured)) {
      console.log(`[crossfade] ${name}: ${levels.map((x) => x.toFixed(2)).join(' ')}`);
      for (const x of levels)
        expect(Math.abs(x), `${name}: ${levels.map((v) => v.toFixed(2))}`).toBeLessThan(0.5);
    }
    expect(Object.keys(measured)).toHaveLength(8);
    expect(errors).toEqual([]);
  });

  test('leave a take that was only cut as it is', async ({ page }) => {
    const errors = trackErrors(page);
    await open(page);
    const measured: Record<string, { peak: number; apart: number }> = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const { core } = lab;
      const assets = await kit.files(48000, 14);
      const out: Record<string, { peak: number; apart: number }> = {};
      const say = async (name: string, take: object) => {
        const whole = kit.project(assets, [{}], [{ id: 'a', start: 0, duration: 110, sourceIn: 1, ...take }]);
        const { cut, ids } = kit.pieces(whole, 'a', [47, 53]);
        const p = kit.edit(
          cut,
          ids.slice(1).map((id: string) => ({ op: 'updateClip', id, patch: { transIn: kit.cross(18) } })),
        );
        const [a, b] = [await kit.render(whole, 0, 3.5), await kit.render(p, 0, 3.5)];
        out[name] = { peak: kit.peak(a), apart: kit.apart(a, b) };
      };
      await say('plain', { assetId: 'stereo' });
      await say('at another rate', { assetId: 'other' });
      await say('150 %', { assetId: 'stereo', speed: 1.5 });
      await say('80 %, pitch kept', { assetId: 'mono', speed: 0.8, keepPitch: true });
      await say('backwards', { assetId: 'stereo', reverse: true });
      await say('on a ramp', { assetId: 'stereo', ramp: core.shapeRamp('rampUp', 1, 4, false) });
      return out;
    });
    for (const [name, { peak, apart }] of Object.entries(measured)) {
      console.log(`[one take] ${name}: ${db(apart)}`);
      expect(peak, name).toBeGreaterThan(0.3);
      expect(apart, name).toBeLessThan(SAME);
    }
    expect(errors).toEqual([]);
  });

  test('sound at the edges of a compound clip as between the clips it was made of', async ({ page }) => {
    const errors = trackErrors(page);
    await open(page);
    const measured: Record<string, { peak: number; apart: number }> = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const assets = await kit.files(48000, 14);
      const out: Record<string, { peak: number; apart: number }> = {};
      /** Three sounds: the middle one is shown by a compound clip that is trimmed at both ends. */
      const clips = (id: string) => [
        { id: 'a', assetId: 'stereo', start: 0, duration: 40, sourceIn: 1 },
        { id, assetId: 'mono', start: 40, duration: 30, sourceIn: 3, transIn: kit.cross(12) },
        { id: 'c', assetId: 'other', start: 70, duration: 40, sourceIn: 2, transIn: kit.cross(16) },
      ];
      const flat = kit.project(assets, [{}], clips('m'));
      const wide = kit.project(
        assets,
        [{}, {}],
        [
          ...clips('m').filter((c) => c.id !== 'm'),
          // The whole of it on a track of its own, from two seconds before to one behind what is shown.
          { id: 'm', lane: 1, assetId: 'mono', start: 160, duration: 120, sourceIn: 1 },
        ],
      );
      const { q, C } = kit.make(wide, ['m']);
      const nested = kit.edit(q, [
        {
          op: 'updateClip',
          id: C,
          patch: {
            trackId: 'a0',
            start: 40,
            duration: 30,
            sourceIn: q.clips[C].sourceIn + 2,
            transIn: kit.cross(12),
          },
        },
      ]);
      const [a, b] = [await kit.render(flat, 0, 3.5), await kit.render(nested, 0, 3.5)];
      out['trimmed'] = { peak: kit.peak(a), apart: kit.apart(a, b) };
      out['trimmed, in chunks'] = {
        peak: kit.peak(b),
        apart: kit.apart(await kit.chunked(nested, 3.5, 1.3, true), b),
      };
      return out;
    });
    for (const [name, { peak, apart }] of Object.entries(measured)) {
      console.log(`[compound clip] ${name}: ${db(apart)}`);
      expect(peak, name).toBeGreaterThan(0.3);
      expect(apart, name).toBeLessThan(SAME);
    }
    expect(errors).toEqual([]);
  });
});

test.describe('a sound that breaks off', () => {
  test('does not click, and is itself to the last few milliseconds', async ({ page }) => {
    const errors = trackErrors(page);
    await open(page);
    const m: Record<string, Record<string, number>> = await page.evaluate(async () => {
      const { core, kit } = window as any;
      const rate = 48000;
      const tone = (hz: number) =>
        Float32Array.from({ length: 8 * rate }, (_, i) => 0.5 * Math.cos((2 * Math.PI * hz * i) / rate));
      const assets = [
        await kit.add('low', [tone(110)]),
        await kit.add('high', [tone(523)]),
        await kit.add('drum', [
          Float32Array.from({ length: 8 * rate }, (_, i) => 0.8 * Math.exp(-i / 900) * (i % 3 ? 1 : -1)),
        ]),
      ];
      /** How sharply the sound bends at the most between two samples: hardly for a low tone, and a lot at a click. */
      const click = (x: Float32Array, from: number, to: number): number => {
        let most = 0;
        for (let i = from; i < to; i++) most = Math.max(most, Math.abs(x[i - 1] - 2 * x[i] + x[i + 1]));
        return most;
      };
      const clip = (id: string, assetId: string, start: number, duration: number, more = {}) => ({
        id,
        assetId,
        start,
        duration,
        ...more,
      });
      const out: Record<string, Record<string, number>> = {};
      // The tone ends at its crest after one second, with nothing behind it.
      const end = rate;
      const soft = Math.round(0.005 * rate);
      for (const [name, id] of [
        ['a low tone', 'low'],
        ['a higher tone', 'high'],
      ]) {
        const alone = kit.project(assets, [{}], [clip('a', id, 0, 30)]);
        const on = kit.project(assets, [{}], [clip('a', id, 0, 60)]);
        const x = await kit.render(alone, 0, 2);
        const whole = await kit.render(on, 0, 2);
        const cut = whole.slice();
        cut.fill(0, end, 2 * rate);
        out[name] = {
          click: click(x, end - 1000, end + 1000),
          tone: click(whole, end - 1000, end + 1000),
          asItWas: click(cut, end - 1000, end + 1000),
          kept: kit.apart(x, whole, 0, end - soft - 2),
          after: kit.peak(x, end),
          chunks: kit.apart(await kit.chunked(alone, 2, 0.4985, true), x),
        };
      }
      // Two sounds that touch are cut as hard as they were made to be, and a beat begins with all it has.
      const beat = kit.project(assets, [{}], [clip('a', 'low', 0, 30), clip('b', 'drum', 30, 30)]);
      const x = await kit.render(beat, 0, 2);
      const low = await kit.render(kit.project(assets, [{}], [clip('a', 'low', 0, 60)]), 0, 2);
      const drum = await kit.render(kit.project(assets, [{}], [clip('b', 'drum', 30, 60)]), 0, 2);
      out['a cut to a beat'] = {
        before: kit.apart(x, low, 0, end),
        beat: kit.apart(x, drum, end, end + rate / 2),
        attack: kit.peak(drum, end, end + 4),
      };
      return out;
    });
    for (const [name, say] of Object.entries(m))
      console.log(
        `[breaks off] ${name}: ${Object.entries(say)
          .map(([k, v]) => `${k} ${db(v)}`)
          .join(', ')}`,
      );
    for (const name of ['a low tone', 'a higher tone']) {
      const { click, tone, asItWas, kept, after, chunks } = m[name];
      expect(asItWas, name).toBeGreaterThan(0.05);
      // The corners of a line that goes down in 5 ms, against a step to nothing.
      expect(click, name).toBeLessThan(Math.max(0.01, 1.5 * tone));
      expect(kept, name).toBeLessThan(SAME);
      expect(after, name).toBeLessThan(SAME);
      expect(chunks, name).toBeLessThan(SAME);
    }
    const cut = m['a cut to a beat'];
    expect(cut.before).toBeLessThan(SAME);
    expect(cut.beat).toBeLessThan(SAME);
    expect(cut.attack).toBeGreaterThan(0.79);
    expect(errors).toEqual([]);
  });
});

test.describe('a voice that is cut', () => {
  test('does not click at any of its cuts, and is itself but for three milliseconds on either side', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await open(page);
    const m: Record<string, number> = await page.evaluate(async () => {
      const { kit } = window as any;
      const rate = 48000;
      const tone = Float32Array.from(
        { length: 20 * rate },
        (_, i) => 0.5 * Math.cos((2 * Math.PI * 110 * i) / rate),
      );
      const assets = [await kit.add('said', [tone])];
      const PIECES = 11;
      const LENGTH = 12;
      /** Eleven pieces of the tone, one after another. Of each cut `gap` seconds of the file are left out. */
      const film = (gap: number, speech: boolean, id = 'c') =>
        kit.project(
          assets,
          [{ speech }],
          Array.from({ length: PIECES }, (_, i) => ({
            id: `${id}${i}`,
            assetId: 'said',
            start: i * LENGTH,
            duration: LENGTH,
            sourceIn: 1 + i * (LENGTH / 30 + gap),
          })),
        );
      const seconds = (PIECES * LENGTH) / 30;
      const cuts = Array.from({ length: PIECES - 1 }, (_, i) => ((i + 1) * LENGTH * rate) / 30);
      const near = Math.round(0.003 * rate) + 2;
      /** How sharply the sound bends at the most between two samples near a cut: a lot at a click. */
      const click = (x: Float32Array): number => {
        let most = 0;
        for (const cut of cuts)
          for (let i = cut - near; i < cut + near; i++)
            most = Math.max(most, Math.abs(x[i - 1] - 2 * x[i] + x[i + 1]));
        return most;
      };
      // Half a wave more than a round number of them is gone at every cut, so the sound jumps at each.
      const gap = 0.3 + 0.5 / 110;
      const voice = await kit.render(film(gap, true), 0, seconds);
      const music = await kit.render(film(gap, false), 0, seconds);
      let away = 0;
      for (let i = 0; i <= cuts.length; i++) {
        const from = (cuts[i - 1] ?? 0) + near;
        away = Math.max(away, kit.apart(voice, music, from, (cuts[i] ?? seconds * rate) - near));
      }
      // The same take with nothing left out at its cuts, and in one piece.
      const on = await kit.render(film(0, true), 0, seconds);
      const whole = await kit.render(
        kit.project(
          assets,
          [{ speech: true }],
          [{ id: 'w', assetId: 'said', start: 0, duration: PIECES * LENGTH, sourceIn: 1 }],
        ),
        0,
        seconds,
      );
      const ids = Array.from({ length: PIECES }, (_, i) => `c${i}`);
      const { q } = kit.make(film(gap, true), ids);
      return {
        eased: click(voice),
        asItWas: click(music),
        tone: click(whole),
        away,
        silent: Math.max(...cuts.map((cut) => Math.abs(voice[cut]))),
        goesOn: kit.apart(on, whole),
        chunks: kit.apart(await kit.chunked(film(gap, true), seconds, 0.4015, true), voice),
        compound: kit.apart(await kit.render(q, 0, seconds), voice),
      };
    });
    console.log(
      `[cut voice] ${Object.entries(m)
        .map(([k, v]) => `${k} ${db(v)}`)
        .join(', ')}`,
    );
    expect(m.asItWas).toBeGreaterThan(0.5);
    // The corners of a line that goes down in 3 ms and up again, against a jump over the whole wave.
    expect(m.eased).toBeLessThan(0.015);
    expect(m.silent).toBeLessThan(SAME);
    expect(m.away).toBeLessThan(SAME);
    expect(m.goesOn).toBeLessThan(SAME);
    expect(m.chunks).toBeLessThan(SAME);
    expect(m.compound).toBeLessThan(SAME);
    expect(errors).toEqual([]);
  });
});

test.describe('music that goes down while somebody speaks', () => {
  test('goes by the line that is drawn, from wherever it is rendered', async ({ page }) => {
    const errors = trackErrors(page);
    await open(page);
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const { core, engine } = lab;
      const rate = 48000;
      const seconds = 14;
      const silence = new Float32Array(20 * rate);
      const words: [number, number][] = [
        [2, 3.2],
        [3.4, 4.5],
        [7, 7.8],
        [11, 13],
      ];
      // The voice is on the left alone and the music on the right alone, so that each can be measured.
      const assets = [
        await kit.add('voice', [kit.voice(rate, 20, words), silence]),
        await kit.add('music', [silence, kit.noise(rate, 20, 5)]),
      ];
      const make = (duck: unknown) =>
        kit.project(
          assets,
          [{ speech: true }, { duck, eq: kit.eq, volume: -3 }],
          [
            { id: 'v', assetId: 'voice', start: 15, duration: 500, sourceIn: 0 },
            { id: 'm', lane: 1, assetId: 'music', start: 0, duration: 450, sourceIn: 1 },
          ],
        );
      const p = make(kit.duck);
      const finder = new engine.SpeechFinder(lab.library);
      const before = core.duckingOnTrack(p, 'a1', finder).dips.length;
      await finder.ready(core.speechFiles(p));
      const { dips, line } = core.duckingOnTrack(p, 'a1', finder);
      const whole = await kit.render(p, 0, seconds, undefined, undefined, finder);
      const flat = await kit.render(make(null), 0, seconds);
      const right = whole.length / 2;
      let beside = 0;
      let places = 0;
      for (let i = 0; i < seconds * rate; i += 997) {
        // The gain of one sample: that of the music with the line over that without.
        const [a, b] = [whole[right + i], flat[right + i]];
        if (Math.abs(b) < 0.01) continue;
        places++;
        beside = Math.max(beside, Math.abs(20 * Math.log10(a / b) - line.at(i / rate)));
      }
      const starts: Record<string, number> = {};
      for (const from of [1.75, 1.9, 5, 7.5, 9.123]) {
        // On a sample, or the two would be read at different places.
        const at = Math.round(from * rate) / rate;
        const part = await kit.render(p, at, 3, undefined, undefined, finder);
        let apart = 0;
        const n = part.length / 2;
        for (const c of [0, 1])
          for (let i = 0; i < n; i++)
            apart = Math.max(apart, Math.abs(part[c * n + i] - whole[c * right + Math.round(at * rate) + i]));
        starts[`from ${from} s`] = apart;
      }
      starts['in chunks of 4 s'] = kit.apart(await kit.chunked(p, seconds, 4, true, finder), whole);
      return { before, dips, beside, places, starts, voice: kit.peak(whole.slice(0)) };
    });
    console.log(
      `[ducking] ${r.places} places, at most ${r.beside.toFixed(3)} dB beside the line; ${Object.entries(
        r.starts,
      )
        .map(([name, apart]) => `${name}: ${db(apart)}`)
        .join(', ')}`,
    );
    expect(r.before).toBe(0);
    // Half a second later than in the file: that is where the clip lies. The short pause is no pause.
    const wanted = [
      [2.5, 5],
      [7.5, 8.3],
      [11.5, 13.5],
    ];
    expect(r.dips).toHaveLength(3);
    r.dips.forEach((dip: { from: number; to: number }, i: number) => {
      expect(Math.abs(dip.from + 0.08 - wanted[i][0]), JSON.stringify(r.dips)).toBeLessThan(0.08);
      expect(Math.abs(dip.to - 0.16 - wanted[i][1]), JSON.stringify(r.dips)).toBeLessThan(0.08);
    });
    expect(r.places).toBeGreaterThan(500);
    expect(r.beside).toBeLessThan(0.3);
    // There is an EQ on the music, and what a browser's EQ gives hangs in the sixth digit on where it began.
    for (const [name, apart] of Object.entries(r.starts)) expect(apart, name).toBeLessThan(1e-5);
    expect(errors).toEqual([]);
  });
});

/** A film with all of it: two sounds that cross, music with points that goes down, and 9 dB too loud. */
const FILM = `async (kit) => {
  const rate = 48000;
  const words = [[1, 2.2], [3.5, 4.2]];
  const assets = [
    await kit.add('A', [kit.hiss(rate, 12, 1, 0.12), kit.hiss(rate, 12, 2, 0.12)]),
    await kit.add('B', [kit.hiss(rate, 12, 3, 0.12), kit.hiss(rate, 12, 4, 0.12)]),
    await kit.add('voice', [kit.voice(rate, 12, words, 0.9)]),
  ];
  return kit.project(
    assets,
    [
      { speech: true },
      {
        duck: kit.duck,
        volumeKeys: [{ t: 0.5, v: -6, e: 'linear' }, { t: 3, v: 2, e: 'ease' }, { t: 5, v: -3, e: 'linear' }],
      },
    ],
    [
      { id: 'v', assetId: 'voice', start: 0, duration: 200, sourceIn: 0 },
      { id: 'a', lane: 1, assetId: 'A', start: 0, duration: 75, sourceIn: 1 },
      { id: 'b', lane: 1, assetId: 'B', start: 75, duration: 125, sourceIn: 2, transIn: kit.cross(18),
        keyframes: { pan: [{ t: 10, v: -0.8, e: 'ease' }, { t: 90, v: 0.8, e: 'linear' }] } },
    ],
    { masterVolume: 9 },
  );
}`;

test.describe('the master', () => {
  test('gives a preview the samples an export has', async ({ page }) => {
    const errors = trackErrors(page);
    await open(page);
    const r = await page.evaluate(async (film) => {
      const { lab, kit } = window as any;
      const { core, engine } = lab;
      const p = await (0, eval)(`(${film})`)(kit);
      const rate = 48000;
      const seconds = 6;
      const finder = new engine.SpeechFinder(lab.library);
      await finder.ready(core.speechFiles(p));
      const mix = await kit.render(p, 0, seconds, undefined, undefined, finder);
      const file = kit.master(mix, p);
      // The mixer of the player, as the player has it, on a context that does not drop blocks when
      // the machine is busy, which a live one does.
      const late = new core.MasterChain(rate).latency;
      const ctx = new OfflineAudioContext(2, seconds * rate + late, rate);
      const graph = new engine.AudioGraph(ctx, lab.library, true);
      graph.hearing = finder;
      await graph.ready;
      const limits = graph.limits;
      const latency = Math.round(graph.latency * rate);
      graph.start(p, { startSec: 0, t0: 0, rate: 1, endSec: seconds });
      const done = (): boolean => {
        const voices = [...graph.voices.values()];
        return voices.length === 3 && voices.every((v: any) => v.done && !v.feeding);
      };
      for (let i = 0; i < 200 && !done(); i++) {
        await graph.pump(20);
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      if (!done()) throw new Error('the voices were not decoded');
      const played: AudioBuffer = await ctx.startRendering();
      graph.dispose();
      const heard = new Float32Array(mix.length);
      heard.set(played.getChannelData(0).subarray(late), 0);
      heard.set(played.getChannelData(1).subarray(late), mix.length / 2);
      return {
        limits,
        latency,
        late,
        apart: kit.apart(heard, file),
        loudest: kit.peak(file),
        mix: kit.peak(mix),
      };
    }, FILM);
    console.log(
      `[preview against export] ${db(r.apart)}; the mix goes up to ${db(r.mix * 10 ** (9 / 20))}, the file to ${db(r.loudest)}`,
    );
    expect(r.limits).toBe(true);
    expect(r.latency).toBe(r.late);
    // It had to turn down by 6 dB and more, or this would say nothing of the limiter.
    expect(20 * Math.log10(r.mix) + 9).toBeGreaterThan(5);
    expect(r.loudest).toBeLessThan(10 ** (-0.9 / 20));
    expect(r.apart).toBeLessThan(SAME);
    expect(errors).toEqual([]);
  });

  test('is what a player plays through, and measures', async ({ page }) => {
    const errors = trackErrors(page);
    await open(page);
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const { core, engine } = lab;
      const rate = 48000;
      const assets = [await kit.add('A', [kit.hiss(rate, 14, 1, 0.1), kit.hiss(rate, 14, 2, 0.1)])];
      const p = kit.project(assets, [{}], [{ id: 'a', assetId: 'A', start: 0, duration: 400 }], {
        masterVolume: -6,
      });
      const mix = await kit.render(p, 0, 3);
      const meter = new core.LoudnessMeter(rate, 2);
      meter.push([mix.slice(0, 3 * rate), mix.slice(3 * rate)]);
      const player = new engine.Player(new OffscreenCanvas(160, 90), p, lab.resolver);
      // How loud somebody listens is nobody's business but theirs.
      player.setVolume(0.2);
      const before = { limits: player.limits, integrated: player.loudness().integrated };
      player.play();
      const began = performance.now();
      while (player.loudness().seconds < 2 && performance.now() - began < 30_000)
        await new Promise((resolve) => setTimeout(resolve, 50));
      const level = Math.max(...player.levels().master);
      const loudness = player.loudness();
      player.pause();
      const out = { before, limits: player.limits, level, loudness, mix: meter.result().lufs };
      player.dispose();
      return out;
    });
    console.log(`[player] ${JSON.stringify(r)}`);
    expect(r.before).toEqual({ limits: null, integrated: null });
    expect(r.limits).toBe(true);
    expect(r.level).toBeGreaterThan(0.05);
    expect(r.loudness.seconds).toBeGreaterThanOrEqual(2);
    // Blocks a busy machine drops are silence in it: it may be a little lower, and not higher.
    expect(r.loudness.integrated!).toBeLessThan(r.mix - 6 + 0.3);
    expect(r.loudness.integrated!).toBeGreaterThan(r.mix - 6 - 1);
    expect(errors).toEqual([]);
  });

  test('has the level of the line again after a stretch without a sound', async ({ page }) => {
    const errors = trackErrors(page);
    await open(page);
    // The line of the track comes down while nothing is on it, and longer than a preview schedules
    // ahead: a browser leaves out what is written to a gain that nothing plays into.
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const { engine } = lab;
      const rate = 48000;
      const assets = [await kit.add('A', [kit.hiss(rate, 8, 1, 0.1), kit.hiss(rate, 8, 2, 0.1)])];
      const volumeKeys = [
        { t: 0.5, v: 0, e: 'linear' },
        { t: 2, v: -20, e: 'linear' },
      ];
      const p = kit.project(
        assets,
        [{ volumeKeys }],
        [
          { id: 'a', assetId: 'A', start: 0, duration: 30 },
          { id: 'b', assetId: 'A', start: 132, duration: 90, sourceIn: 4 },
        ],
      );
      const mix = await kit.render(p, 0, 6);
      const player = new engine.Player(new OffscreenCanvas(160, 90), p, lab.resolver);
      const fader = () => [...player.graph.tracks.values()][0].fader.gain.value;
      player.play();
      const began = performance.now();
      while (player.frame < 155 && performance.now() - began < 30_000)
        await new Promise((resolve) => setTimeout(resolve, 20));
      const heard = fader();
      player.pause();
      player.dispose();
      const loud = (from: number, to: number): number =>
        kit.level(mix, Math.round(from * rate), Math.round(to * rate));
      return { heard, file: 10 ** ((loud(4.6, 5.6) - loud(0, 0.5)) / 20) };
    });
    expect(r.file).toBeCloseTo(0.1, 2);
    expect(r.heard).toBeCloseTo(0.1, 3);
    expect(errors).toEqual([]);
  });

  test('holds a file under the ceiling, as loud as it was measured to be', async ({ page }) => {
    const errors = trackErrors(page);
    await open(page);
    const r = await page.evaluate(async (film) => {
      const { lab, kit } = window as any;
      const { core, engine } = lab;
      const p = await (0, eval)(`(${film})`)(kit);
      const rate = 48000;
      const steps: number[] = [];
      const profile = await engine.measureMix(p, lab.library, { onProgress: (x: number) => steps.push(x) });
      const said = core.profileThrough(profile, p.settings);
      const target = core.loudnessTarget('youtube');
      const place = core.faderFor(profile, target, p.settings.ceiling);
      const wav = async (q: any) => {
        const file = await lab.exportBase64(q, {
          container: 'wav',
          videoCodec: 'avc',
          audioCodec: 'pcm-s16',
          width: 160,
          height: 90,
          fpsNum: 30,
          fpsDen: 1,
          videoBitrate: 1e6,
          audioBitrate: 192000,
          range: null,
          includeVideo: false,
          includeAudio: true,
          dynamicRange: 'sdr',
          keyFrameInterval: 2,
          hardwareAcceleration: 'no-preference',
        });
        const bytes = Uint8Array.from(atob(file.base64), (c) => c.charCodeAt(0));
        const view = new DataView(bytes.buffer);
        let at = 12;
        while (view.getUint32(at, false) !== 0x64617461) at += 8 + view.getUint32(at + 4, true);
        const n = view.getUint32(at + 4, true) / 4;
        const planes = [0, 1].map((c) =>
          Float32Array.from({ length: n }, (_, i) => view.getInt16(at + 8 + (i * 2 + c) * 2, true) / 32768),
        );
        const meter = new core.LoudnessMeter(rate, 2);
        meter.push(planes);
        let highest = 0;
        for (const plane of planes) {
          const peak = new core.TruePeak();
          for (const x of plane) highest = Math.max(highest, peak.push(x));
        }
        return { n, lufs: meter.result().lufs, truePeak: 20 * Math.log10(highest) };
      };
      const loud = await wav(p);
      const asked = await wav(kit.edit(p, [{ op: 'settings', patch: { masterVolume: place.volume } }]));
      return { steps, said, loud, place, asked, target: target.lufs };
    }, FILM);
    console.log(`[file] ${JSON.stringify(r)}`);
    expect(r.steps[0]).toBe(0);
    expect(r.steps.at(-1)).toBe(1);
    expect(r.loud.n).toBe(Math.round((200 / 30) * 48000));
    expect(r.said.reduction).toBeGreaterThan(3);
    for (const file of [r.loud, r.asked]) expect(file.truePeak).toBeLessThan(-0.9);
    expect(Math.abs(r.loud.lufs - r.said.lufs)).toBeLessThan(0.1);
    expect(Math.abs(r.asked.lufs - r.place.lufs)).toBeLessThan(0.1);
    expect(Math.abs(r.place.lufs - r.target)).toBeLessThan(0.06);
    expect(errors).toEqual([]);
  });
});

test('a compressor goes on over the seams of an export, at either sample rate', async ({ page }) => {
  await open(page);
  const apart = await page.evaluate(async () => {
    const { kit } = window as any;
    const { core } = (window as any).lab;
    const out: Record<number, number[]> = {};
    for (const rate of [44100, 48000]) {
      const assets = await kit.files(rate, 7);
      // Loud and quiet in turn, so that it is always on its way to another gain.
      const clips = Array.from({ length: 14 }, (_, i) => ({
        id: `c${i}`,
        assetId: 'stereo',
        start: 15 * i,
        duration: 15,
        sourceIn: i / 2,
        volume: i % 2 ? -18 : 6,
      }));
      const compressor = {
        ...core.DEFAULT_COMPRESSOR,
        enabled: true,
        threshold: -35,
        ratio: 12,
        attack: 0.003,
        release: 0.1,
        makeup: 9,
      };
      const p = kit.project(assets, [{ compressor }], clips, { sampleRate: rate, fpsNum: 30, fpsDen: 1 });
      const whole = await kit.render(p, 0, 7);
      out[rate] = [];
      for (const each of [4, 1.7]) out[rate].push(kit.apart(await kit.chunked(p, 7, each, true), whole));
    }
    return out;
  });
  for (const [rate, most] of Object.entries(apart))
    for (const each of most) expect(each, `at ${rate}`).toBeLessThan(5e-4);
});
