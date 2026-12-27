import { beforeAll, describe, expect, it } from 'vitest';
import type { WrappedAudioBuffer } from 'mediabunny';
import { type Spans } from '@tandem/core';
import { Cleaned, Cleaner, cleanAhead, cleanReach } from '../src/audio/clean';
import { type NoisePrint, looks, noisesIn, quietOf } from '../src/audio/noise';
import type { Sounding } from '../src/audio/retimed';
import type { SoundTrouble } from '../src/audio/sound';
import { costOf } from './cost';
import {
  type Stretch,
  type Talk,
  add,
  against,
  apartFrom,
  chirps,
  crowd,
  hum,
  kept,
  noise,
  scaled,
  talk,
  tune,
  usualGate,
} from './recording';

const RATE = 48000;
const SECONDS = 12;
const LENGTH = SECONDS * RATE;

/** The print of a sound in which somebody speaks in `spans`. */
function printOf(x: readonly Float32Array[], spans: Spans, rate = RATE): NoisePrint {
  const { places, guessed } = quietOf(spans, 0, x[0].length / rate);
  const all = places.flatMap((quiet) => {
    const cut = quiet.map(([a, b]) => x.map((c) => c.subarray(Math.round(a * rate), Math.round(b * rate))));
    return noisesIn(quiet, cut, rate, guessed);
  });
  return { rate, channels: x.length, places: all, guessed };
}

/** Samples `[from, to)` of a sound, cleaned, which is handed over in pieces of `block`. */
function clean(
  x: readonly Float32Array[],
  print: NoisePrint,
  strength: number,
  { from = 0, to = x[0].length, block = 1024 } = {},
): Float32Array[] {
  const out = x.map(() => new Float32Array(to - from));
  const cleaner = new Cleaner(print, strength, from, to);
  const [lo, hi] = cleaner.span;
  let given = from;
  const take = (): void => {
    for (let got = cleaner.take(); got; got = cleaner.take()) {
      expect(got.first).toBeLessThanOrEqual(given);
      given = got.first + got.data[0].length;
      got.data.forEach((data, c) => {
        for (let i = Math.max(from, got.first); i < Math.min(to, given); i++)
          out[c][i - from] = data[i - got.first];
      });
    }
  };
  for (let i = Math.max(0, lo); i < Math.min(x[0].length, hi); i += block) {
    cleaner.push(
      i,
      x.map((c) => c.subarray(i, Math.min(x[0].length, hi, i + block))),
    );
    take();
  }
  cleaner.finish();
  take();
  expect(given).toBeGreaterThanOrEqual(to);
  return out;
}

/** What of a cleaned sound is not the voice. */
const rest = (y: Float32Array, voice: Float32Array): Float32Array => y.map((s, i) => s - voice[i]);

describe('Cleaner', () => {
  let voice: Talk;
  /** Where there is nobody, not even a breath; and all of the vowels and what is between them. */
  let quiet: Stretch[];
  beforeAll(() => {
    voice = talk(SECONDS, 5, RATE);
    quiet = apartFrom([...voice.spans, ...voice.breaths], SECONDS, 0.2);
  });

  it('puts a steady noise down by the same all the time, where the usual gate makes it chirp', () => {
    const din = noise(LENGTH, 3, 0.01);
    const x = add(voice.sound, din);
    const print = printOf([x], voice.spans);
    for (const [strength, depth] of [
      [50, -15],
      [100, -30],
    ]) {
      const [y] = clean([x], print, strength);
      expect(Math.abs(against(y, x, RATE, quiet) - depth), `${strength}`).toBeLessThan(0.3);
      expect(chirps(y, x, RATE, quiet), `${strength}`).toBeLessThan(strength > 50 ? 1.3 : 1.05);
      const usual = chirps(usualGate(x, RATE, quiet, depth), x, RATE, quiet);
      expect(usual, `${strength}`).toBeGreaterThan(strength > 50 ? 3 : 1.3);
    }
  });

  it('leaves the voice what is its own: the vowels, and of an s more than the usual gate does', () => {
    const din = noise(LENGTH, 3, 0.02);
    const x = add(voice.sound, din);
    const [y] = clean([x], printOf([x], voice.spans), 50);
    const usual = usualGate(x, RATE, quiet, -15);
    for (const band of [
      [80, 400],
      [400, 1500],
      [1500, 4500],
    ] as [number, number][]) {
      const own = kept(y, voice.sound, RATE, voice.spans, band);
      expect(own, `${band}`).toBeGreaterThan(-0.4);
      expect(own, `${band}`).toBeGreaterThan(kept(usual, voice.sound, RATE, voice.spans, band));
    }
    const s = kept(y, voice.sound, RATE, voice.hisses, [4000, 16000]);
    expect(s).toBeGreaterThan(kept(usual, voice.sound, RATE, voice.hisses, [4000, 16000]) + 3);
    // With less noise, there is next to nothing that it takes from an s.
    const soft = add(voice.sound, scaled(din, 0.2));
    const [z] = clean([soft], printOf([soft], voice.spans), 50);
    expect(kept(z, voice.sound, RATE, voice.hisses, [4000, 16000])).toBeGreaterThan(-0.5);
  });

  for (const mains of [50, 60])
    it(`takes a hum of ${mains} hertz out from under the voice as well`, () => {
      const buzz = hum(LENGTH, RATE, mains, 0.03);
      const x = add(voice.sound, buzz, noise(LENGTH, 3, 0.002));
      const [y] = clean([x], printOf([x], voice.spans), 50);
      const usual = usualGate(x, RATE, quiet, -15);
      const under = (z: Float32Array): number =>
        against(rest(z, voice.sound), buzz, RATE, voice.spans, [40, 1000]);
      expect(under(y), `${mains}`).toBeLessThan(-18);
      expect(under(usual), `${mains}`).toBeGreaterThan(-14);
      expect(kept(y, voice.sound, RATE, voice.spans, [80, 1000]), `${mains}`).toBeGreaterThan(-0.05);
    });

  for (const [what, other] of [
    ['other people', () => crowd(SECONDS, 40, RATE, 0.12)],
    ['music', () => tune(LENGTH, RATE, 8, 0.05)],
  ] as const)
    it(`leaves ${what} under a voice as it is, and the voice with it`, () => {
      const x = add(voice.sound, other(), noise(LENGTH, 3, 0.001));
      const [y] = clean([x], printOf([x], voice.spans), 50);
      expect(against(rest(y, x), x, RATE, voice.spans), what).toBeLessThan(-25);
      expect(chirps(y, x, RATE, quiet, [200, 3000]), what).toBeLessThan(1.3);
    });

  it('finds the noise under somebody who never stops', () => {
    const din = noise(LENGTH, 3, 0.01);
    const never = talk(SECONDS, 5, RATE, 120, 0.05);
    const x = add(never.sound, din);
    const print = printOf([x], [[0, SECONDS]]);
    expect(print.guessed).toBe(true);
    const [y] = clean([x], print, 50);
    expect(kept(y, never.sound, RATE, never.spans, [80, 4500])).toBeGreaterThan(-0.2);
    // High up, where a vowel has nothing, there is less of the noise.
    const still = apartFrom(never.hisses, SECONDS, 0.1);
    expect(against(y, x, RATE, still, [12000, 20000])).toBeLessThan(-8);
  });

  it('follows a noise that changes along the file', () => {
    const long = talk(40, 5, RATE);
    const n = 40 * RATE;
    // From the middle on it is six times as loud.
    const din = noise(n, 3, 0.003).map((s, i) => (i < n / 2 ? s : 6 * s));
    const x = add(long.sound, din);
    const [y] = clean([x], printOf([x], long.spans), 50);
    const none = apartFrom([...long.spans, ...long.breaths], 40, 0.2);
    for (const part of [none.filter(([, b]) => b < 14), none.filter(([a]) => a > 26)])
      expect(Math.abs(against(y, x, RATE, part) + 15)).toBeLessThan(1.5);
  });

  it('gives the same samples wherever it begins, and however the sound comes in', () => {
    const x = [
      add(voice.sound, hum(LENGTH, RATE, 50, 0.02), noise(LENGTH, 3, 0.005)),
      add(scaled(voice.sound, 0.6), noise(LENGTH, 4, 0.005)),
    ];
    const print = printOf(x, voice.spans);
    expect(print.places.some((place) => place.tones.length > 5)).toBe(true);
    const whole = clean(x, print, 70);
    for (const [from, to, block] of [
      [0, 3 * RATE, 48000],
      [3 * RATE + 1, 4 * RATE, 1024],
      [5 * RATE + 511, 5 * RATE + 700, 960],
      [LENGTH - 5000, LENGTH, 77],
    ])
      expect(clean(x, print, 70, { from, to, block }), `${from}`).toEqual(
        whole.map((c) => c.slice(from, to)),
      );
  });

  it('keeps two channels apart from one another in place and in loudness', () => {
    // The voice stands on the left, with the same noise on both sides.
    const din = noise(LENGTH, 3, 0.01);
    const x = [add(voice.sound, din), add(scaled(voice.sound, 0.25), noise(LENGTH, 4, 0.01))];
    const y = clean(x, printOf(x, voice.spans), 50);
    for (const c of [0, 1]) {
      expect(Math.abs(against(y[c], x[c], RATE, quiet) + 15)).toBeLessThan(0.5);
      const own = scaled(voice.sound, c ? 0.25 : 1);
      expect(kept(y[c], own, RATE, voice.spans, [80, 1500]), `${c}`).toBeGreaterThan(-0.3);
    }
  });

  it('works at every rate, and beside a channel with nothing in it', () => {
    for (const rate of [8000, 16000, 22050, 44100, 96000]) {
      const n = 8 * rate;
      const own = talk(8, 5, rate);
      const x = [add(own.sound, noise(n, 3, 0.01)), new Float32Array(n)];
      const y = clean(x, printOf(x, own.spans, rate), 50);
      const none = apartFrom([...own.spans, ...own.breaths], 8, 0.2);
      expect(Math.abs(against(y[0], x[0], rate, none, [200, rate * 0.45]) + 15), `${rate}`).toBeLessThan(1);
      expect(kept(y[0], own.sound, rate, own.spans, [80, 3000]), `${rate}`).toBeGreaterThan(-0.4);
      expect(y[1].every((s) => s === 0)).toBe(true);
    }
  });

  it('is not upset by samples that are no numbers, nor by those beyond full scale', () => {
    const din = noise(LENGTH, 3, 0.01);
    const x = add(scaled(voice.sound, 6), din).map((s) => Math.min(1, Math.max(-1, s)));
    const print = printOf([x], voice.spans);
    const bad = x.slice();
    bad[5 * RATE] = NaN;
    bad[6 * RATE] = Infinity;
    const [y] = clean([bad], print, 50);
    expect(y.every((s) => Number.isFinite(s) && Math.abs(s) < 1.2)).toBe(true);
    expect(kept(y, x, RATE, voice.spans, [80, 4500])).toBeGreaterThan(-0.1);
  });

  it('costs a small share of the time it plays', () => {
    const x = [0, 1].map((c) =>
      add(voice.sound, hum(LENGTH, RATE, 50, 0.02), noise(LENGTH, 3 + c, 0.005)).slice(0, 4 * RATE),
    );
    const print = printOf(
      x,
      voice.spans.filter(([a]) => a < 4),
    );
    expect(print.places[0].tones.length).toBeGreaterThan(10);
    const cost = costOf(() => clean(x, print, 50));
    // Four seconds of stereo with a hum in it, in what the reference gets through meanwhile.
    expect(cost).toBeLessThan(30);
  });
});

/** A file's sound; `asked` notes where each read began and ended, and `open` how many are under way. */
interface File {
  readonly rate: number;
  buffers(from?: number, to?: number): AsyncGenerator<WrappedAudioBuffer, void, unknown>;
  asked: [number | undefined, number | undefined][];
  open: number;
}

/** One with buffers of 1024 samples, as a decoder gives them. */
function file(
  x: readonly Float32Array[],
  { rate = RATE, start = 0, block = 1024, gap = [Infinity, 0] as [at: number, seconds: number] } = {},
): File {
  const all: WrappedAudioBuffer[] = [];
  for (let i = 0; i < x[0].length; i += block) {
    const data = x.map((c) => c.slice(i, i + block));
    const timestamp = start + i / rate + (i >= gap[0] ? gap[1] : 0);
    all.push({ buffer: buffer(data, rate), timestamp, duration: data[0].length / rate });
  }
  const it = {
    rate,
    asked: [] as [number | undefined, number | undefined][],
    open: 0,
    async *buffers(from?: number, to?: number) {
      it.asked.push([from, to]);
      it.open++;
      try {
        for (const wb of all) {
          if (wb.timestamp + wb.duration <= (from ?? -Infinity)) continue;
          if (wb.timestamp >= (to ?? Infinity)) return;
          yield wb;
        }
      } finally {
        it.open--;
      }
    },
  };
  return it;
}

const buffer = (data: Float32Array<ArrayBuffer>[], sampleRate: number): AudioBuffer =>
  ({
    sampleRate,
    numberOfChannels: data.length,
    length: data[0].length,
    duration: data[0].length / sampleRate,
    getChannelData: (c: number) => data[c],
  }) as unknown as AudioBuffer;

async function all(from: AsyncIterable<WrappedAudioBuffer>): Promise<WrappedAudioBuffer[]> {
  const out: WrappedAudioBuffer[] = [];
  for await (const wb of from) out.push(wb);
  return out;
}

const samplesOf = (list: readonly WrappedAudioBuffer[]): number[] =>
  list.flatMap(({ buffer: b }) => Array.from(b.getChannelData(0)));

describe('Cleaned', () => {
  const N = 6 * RATE;
  let x: Float32Array<ArrayBuffer>;
  let print: NoisePrint;
  let whole: Float32Array;
  beforeAll(() => {
    const own = talk(6, 5, RATE);
    x = add(own.sound, noise(N, 3, 0.01));
    print = printOf([x], own.spans);
    [whole] = clean([x], print, 50);
  });

  it('gives the buffers of the file at their places, with the noise gone', async () => {
    const sound = file([x], { start: 0.0213 });
    const cleaned = new Cleaned(sound, 0.0213, print, 50, buffer);
    const got = await all(cleaned.buffers());
    const was = await all(sound.buffers());
    expect(got.map(({ timestamp, duration }) => [timestamp, duration])).toEqual(
      was.map(({ timestamp, duration }) => [timestamp, duration]),
    );
    expect(got.map((wb) => wb.buffer.length)).toEqual(was.map((wb) => wb.buffer.length));
    expect(samplesOf(got)).toEqual(Array.from(whole));
    expect(cleaned.rate).toBe(RATE);
  });

  it('gives a stretch from the middle as the whole read has it, and reads no more than that needs', async () => {
    const start = 0.5;
    for (const block of [960, 1024, 4096]) {
      const sound = file([x], { start, block });
      const got = await all(new Cleaned(sound, start, print, 50, buffer).buffers(start + 2, start + 2.5));
      const first = Math.floor((2 * RATE) / block) * block;
      expect(got[0].timestamp).toBeCloseTo(start + first / RATE, 9);
      expect(got.at(-1)!.timestamp).toBeLessThan(start + 2.5);
      const samples = samplesOf(got);
      expect(samples.length).toBeGreaterThanOrEqual(0.5 * RATE);
      expect(samples).toEqual(Array.from(whole.subarray(first, first + samples.length)));
      expect(sound.asked).toHaveLength(1);
      const [from, to] = sound.asked[0];
      expect(from!).toBeGreaterThan(start + 1.99 - cleanAhead(print));
      expect(to!).toBeLessThan(start + 2.51 + cleanAhead(print));
    }
  });

  it('asks once more where the buffers of a file are longer than any it knows', async () => {
    // One of them is nearly a second: the one that holds the place begins long before it.
    const sound = file([x], { block: 44000 });
    const got = await all(new Cleaned(sound, 0, print, 50, buffer).buffers(3.6, 3.65));
    expect(sound.asked).toHaveLength(2);
    expect(got).toHaveLength(1);
    expect(samplesOf(got)).toEqual(Array.from(whole.subarray(3 * 44000, 4 * 44000)));
  });

  it('leaves a gap in a file where it is', async () => {
    const at = 100 * 1024;
    const [short, long] = [0.05, 3];
    for (const seconds of [short, long]) {
      const sound = file([x], { gap: [at, seconds] });
      const got = await all(new Cleaned(sound, 0, print, 50, buffer).buffers());
      expect(got[100].timestamp).toBeCloseTo(at / RATE + seconds, 9);
      expect(got[100].buffer.length).toBe(1024);
      // As if the silence had been in the file.
      const with_ = new Float32Array(N + Math.round(seconds * RATE));
      with_.set(x.subarray(0, at));
      with_.set(x.subarray(at), at + Math.round(seconds * RATE));
      const [should] = clean([with_], print, 50);
      const after = samplesOf(got.slice(100, 110));
      expect(after, `${seconds}`).toEqual(
        Array.from(should.subarray(at + Math.round(seconds * RATE)).subarray(0, after.length)),
      );
      expect(samplesOf(got.slice(0, 100)), `${seconds}`).toEqual(Array.from(should.subarray(0, at)));
    }
  });

  it('does not work its way through a day without sound', async () => {
    const sound = file([x], { gap: [100 * 1024, 86400] });
    const got = await all(new Cleaned(sound, 0, print, 50, buffer).buffers());
    expect(got).toHaveLength(Math.ceil(N / 1024));
    expect(got[100].timestamp).toBeCloseTo((100 * 1024) / RATE + 86400, 6);
  });

  it('gives what the print is not of as it is', async () => {
    const other = file([x.subarray(0, RATE), x.subarray(0, RATE)], { start: 2 });
    const sound: Sounding = {
      rate: RATE,
      async *buffers() {
        yield* file([x.subarray(0, 2 * RATE)]).buffers();
        yield* other.buffers();
        yield* file([x.subarray(0, RATE)], { start: 3 }).buffers();
      },
    };
    const got = await all(new Cleaned(sound, 0, print, 50, buffer).buffers());
    const two = got.filter((wb) => wb.buffer.numberOfChannels === 2);
    expect(two).toEqual(await all(other.buffers()));
    expect(got.reduce((sum, wb) => sum + wb.buffer.length, 0)).toBe(4 * RATE);
    expect(got.map((wb) => wb.timestamp)).toEqual(got.map((wb) => wb.timestamp).sort((a, b) => a - b));
    // What comes before it is cleaned to its end.
    expect(samplesOf(got.slice(0, 20))).toEqual(Array.from(whole.subarray(0, 20 * 1024)));
    expect(cleanReach(print)).toBeLessThan(RATE / 2);
  });

  it('stops reading when it is given up, and gives the page its turns', async () => {
    const sound = file([x]);
    let turns = 0;
    const cleaned = new Cleaned(sound, 0, print, 50, buffer, async () => void turns++);
    for await (const _ of cleaned.buffers()) break;
    expect(sound.open).toBe(0);
    expect(turns).toBeGreaterThan(3);
    // Whoever plays it ends a read by an error out of its turn.
    const ended = new Cleaned(sound, 0, print, 50, buffer, () => Promise.reject(new Error('stopped')));
    await expect(all(ended.buffers())).rejects.toThrow('stopped');
    expect(sound.open).toBe(0);
  });

  it('passes on what is wrong with the file, and what is asked about the read', async () => {
    const said: SoundTrouble[] = [];
    const seen: unknown[] = [];
    const inner = file([x]);
    const sound: Sounding = {
      rate: RATE,
      async *buffers(from, to, report, read) {
        seen.push(read);
        report?.({ lost: 'rest', from: 1, cause: 'broken' });
        yield* inner.buffers(from, to);
      },
    };
    const read = { failing: false };
    await all(new Cleaned(sound, 0, print, 50, buffer).buffers(2, 2.1, (t) => said.push(t), read));
    expect(said).toEqual([{ lost: 'rest', from: 1, cause: 'broken' }]);
    expect(seen).toEqual([read]);
    expect(looks(RATE).size).toBe(2048);
  });
});
