import { describe, expect, it } from 'vitest';
import type { Spans } from '@tandem/core';
import { type NoisePlace, type Quiet, looks, noiseIn, noisesIn, quietOf } from '../src/audio/noise';
import { add, crowd, hum, noise, tune } from './recording';

const RATE = 48000;

/** The print of a sound, of all of it in one stretch. */
const print = (x: Float32Array, rate = RATE): NoisePlace => noiseIn([[x]], rate, 0)!;

const mean = (list: ArrayLike<number>, from = 0, to = list.length): number => {
  let sum = 0;
  for (let i = from; i < to; i++) sum += list[i];
  return sum / (to - from);
};

describe('quietOf', () => {
  it('keeps away from the words, and from what is too short to say anything', () => {
    const spans: Spans = [
      [2, 4],
      [4.35, 6],
      [8, 11.5],
    ];
    const { places, guessed } = quietOf(spans, 0, 12);
    expect(guessed).toBe(false);
    const all = places.flat();
    // Nothing of the third of a second between the first two, which are edges of words.
    for (const [a, b] of all) {
      expect(b > 4 && a < 4.35).toBe(false);
      for (const [from, to] of spans) expect(b <= from - 0.07 || a >= to + 0.19, `${a} to ${b}`).toBe(true);
    }
    expect(all.reduce((sum, [a, b]) => sum + b - a, 0)).toBeGreaterThan(3);
  });

  it('takes prints a few seconds apart, and no more than a film can wait for', () => {
    // A second of quiet after every four seconds of speech, for two hours.
    const long: Spans = Array.from({ length: 1440 }, (_, i) => [i * 5, i * 5 + 4] as const);
    const { places } = quietOf(long, 0, 7200);
    expect(places.length).toBeGreaterThan(100);
    expect(places.length).toBeLessThanOrEqual(241);
    for (const place of places) expect(place.reduce((sum, [a, b]) => sum + b - a, 0)).toBeLessThan(3);
    expect(quietOf(long, 0, 60).places.length).toBeGreaterThan(3);
  });

  it('takes the whole of it, and says so, where somebody speaks all of the time', () => {
    const { places, guessed } = quietOf([[0, 60]], 0, 60);
    expect(guessed).toBe(true);
    expect(places).toEqual([0, 10, 20, 30, 40, 50].map((t) => [[t, t + 10]]));
  });
});

describe('noiseIn', () => {
  it('finds a noise as loud as it is at every pitch', () => {
    const { levels, holds, tones } = print(noise(3 * RATE, 1, 0.01));
    expect(tones).toEqual([]);
    expect(mean(holds)).toBeGreaterThan(0.99);
    const { size } = looks(RATE);
    // The window lets half of the power through.
    const should = 0.01 ** 2 * (size / 2);
    expect(Math.abs(10 * Math.log10(mean(levels[0], 4, size / 2 - 4) / should))).toBeLessThan(0.7);
  });

  it('is not moved by a breath or a knock in a pause', () => {
    const x = noise(3 * RATE, 1, 0.003);
    const quiet = print(x);
    // Four tenths of a second ten times as loud, and a click.
    const loud = noise(3 * RATE, 9, 0.03);
    const y = x.map((s, i) => s + (i > RATE && i < 1.4 * RATE ? loud[i] : 0) + (i === 2 * RATE ? 0.5 : 0));
    const ratio = mean(print(y).levels[0], 10) / mean(quiet.levels[0], 10);
    expect(10 * Math.log10(ratio)).toBeLessThan(1);
  });

  it('writes down the tones of a hum with their pitch and their strength', () => {
    for (const mains of [50, 60]) {
      const x = add(hum(3 * RATE, RATE, mains, 0.03), noise(3 * RATE, 1, 0.002));
      const { tones, holds } = print(x);
      expect(tones.length).toBeGreaterThanOrEqual(15);
      for (const { hz } of tones) {
        const k = Math.round(hz / mains);
        expect(Math.abs(hz - k * mains), `${hz} of ${mains}`).toBeLessThan(0.05);
      }
      const first = tones.find(({ hz }) => Math.round(hz) === mains)!;
      // In a look a sine of height 1 stands as high as half of its window adds up to.
      expect(first.amps[0] / (looks(RATE).size / Math.PI)).toBeCloseTo(0.03, 3);
      expect(mean(holds)).toBeGreaterThan(0.95);
    }
  });

  it('knows that people in the background are no steady noise', () => {
    const place = print(crowd(12, 40, RATE, 0.1));
    const { size } = looks(RATE);
    // Where voices are, from 200 to 3000 hertz.
    const [from, to] = [200, 3000].map((hz) => Math.round((hz * size) / RATE));
    expect(mean(place.holds, from, to)).toBeLessThan(0.1);
  });

  it('does not take the notes of a tune for a hum, though they come back at the same pitch', () => {
    const x = add(tune(12 * RATE, RATE, 8, 0.05), noise(12 * RATE, 3, 0.001));
    // Pauses of half a second, seconds apart.
    const cut = [1, 4, 7, 10].map((t) => [x.subarray(t * RATE, (t + 0.6) * RATE)]);
    const all = noiseIn(cut, RATE, 0)!;
    expect(all.tones.length).toBeLessThan(3);
  });

  it('has nothing to say about silence', () => {
    expect(noiseIn([[new Float32Array(RATE)]], RATE, 0)).toBeNull();
    expect(noiseIn([], RATE, 0)).toBeNull();
  });

  it('works at every rate', () => {
    for (const rate of [8000, 16000, 22050, 44100, 96000]) {
      const x = add(hum(2 * rate, rate, 50, 0.03), noise(2 * rate, 1, 0.003));
      const { tones, levels } = print(x, rate);
      expect(levels[0].length).toBe(looks(rate).size / 2 + 1);
      expect(tones.length, `${rate}`).toBeGreaterThan(8);
    }
  });
});

describe('noisesIn', () => {
  const quiet: Quiet = [
    [3, 3.5],
    [6, 6.5],
    [9, 9.5],
    [12, 12.5],
  ];
  const soundOf = (x: Float32Array): Float32Array[][] =>
    quiet.map(([a, b]) => [x.subarray(a * RATE, b * RATE)]);

  it('makes two prints of a noise that is switched on between two pauses', () => {
    const x = noise(13 * RATE, 3, 0.003).map((s, i) => (i < 8 * RATE ? s : 5 * s));
    const places = noisesIn(quiet, soundOf(x), RATE);
    expect(places.map((place) => place.at)).toEqual([4.75, 10.75]);
    const [one, other] = places.map((place) => mean(place.levels[0], 4));
    expect(Math.abs(10 * Math.log10(other / one / 25))).toBeLessThan(1);
  });

  it('makes one of a noise that stays, and of what is not steady in any half', () => {
    for (const x of [noise(13 * RATE, 3, 0.01), crowd(13, 40, RATE, 0.1)]) {
      const places = noisesIn(quiet, soundOf(x), RATE);
      expect(places.map((place) => place.at)).toEqual([7.75]);
    }
    expect(noisesIn(quiet, soundOf(new Float32Array(13 * RATE)), RATE)).toEqual([]);
  });
});
