/** Finding the beats of songs that were made up here, so that it is known where they are. */
import { describe, expect, it } from 'vitest';
import type { Beats } from '@tandem/core';
import { SongMeter, beatsOf } from '../src/audio/beats';
import { Hands } from '../src/audio/hands';
import { RATE } from './devices';
import { add, talk } from './recording';
import { type Playing, song } from './songs';

const heard = (sound: Float32Array, rate = RATE): Beats | null => {
  const meter = new SongMeter(rate);
  for (let i = 0; i < sound.length; i += 5000) meter.push(sound.subarray(i, i + 5000));
  return beatsOf(meter.print());
};
/** How far each of `found` is from the nearest of `there`, in milliseconds. */
const off = (found: readonly number[], there: readonly number[]): number[] =>
  found.map(
    (s) => 1000 * there.reduce((best, t) => (Math.abs(s - t) < Math.abs(best) ? s - t : best), Infinity),
  );

/** What is found of a song, in seconds, and how it compares with what is played. */
function tried(how: Playing, sound?: (played: Float32Array<ArrayBuffer>) => Float32Array) {
  const played = song(how);
  const beats = heard(sound ? sound(played.sound) : played.sound, how.rate);
  expect(beats).not.toBeNull();
  const at = beats!.at.map((ms) => ms / 1000);
  const ones = beats!.ones.map((k) => at[k]);
  const near = (list: number[]): number =>
    list.filter((ms) => Math.abs(ms) < 25).length / Math.max(1, list.length);
  return {
    at,
    ones,
    played,
    /** The part of the beats that were played that is found, and of those that were found that was played. */
    all: near(off(played.beats, at)),
    right: near(off(at, played.beats)),
    firsts: Math.min(near(off(played.ones, ones)), near(off(ones, played.ones))),
  };
}

describe('the beats of a song', () => {
  it.each<[string, Playing]>([
    ['drums and bass at 92', { seconds: 28, bpm: 92.4, drums: true }],
    [
      'drums and bass at 128, played loosely',
      { seconds: 28, bpm: 128.3, drums: true, loose: 0.025, seed: 5 },
    ],
    ['a piano alone at 74', { seconds: 28, bpm: 74.6, drums: false, seed: 3 }],
    ['a piano alone at 118', { seconds: 28, bpm: 118.2, drums: false, seed: 4 }],
    ['a waltz', { seconds: 28, bpm: 131.7, drums: true, inBar: 3, seed: 6 }],
    ['at 48000 Hz', { seconds: 20, bpm: 104.1, drums: true, rate: 48000 }],
    ['at 8000 Hz', { seconds: 30, bpm: 104.1, drums: true, rate: 8000 }],
  ])('are found, and which begin a bar: %s', (_, how) => {
    const { all, right, firsts, at, played } = tried(how);
    expect(all).toBeGreaterThan(0.95);
    expect(right).toBeGreaterThan(0.95);
    expect(firsts).toBeGreaterThan(0.9);
    // Not early or late as a whole, by which a cut would be seen beside the drum.
    const by = off(at, played.beats).sort((a, b) => a - b)[at.length >> 1];
    expect(Math.abs(by)).toBeLessThan(10);
  });

  it('are found at 60 and at 200, though these may be counted twice or half as fast', () => {
    for (const bpm of [60, 172, 200]) {
      const { at, played } = tried({ seconds: 28, bpm, drums: true, seed: 7 });
      const between = played.beats.slice(1).map((s, k) => (s + played.beats[k]) / 2);
      const inside = at.filter((s) => s <= played.beats[played.beats.length - 1]);
      expect(Math.max(...off(inside, [...played.beats, ...between]).map(Math.abs))).toBeLessThan(25);
      // Counted at half, it is one and three, and not two and four with their snare drum.
      expect(Math.max(...off(played.ones, at).map(Math.abs))).toBeLessThan(25);
      const tempo = (60 * (at.length - 1)) / (at[at.length - 1] - at[0]);
      expect(Math.min(...[0.5, 1, 2].map((times) => Math.abs(tempo / (times * bpm) - 1)))).toBeLessThan(0.02);
    }
  });

  it('follow a song that goes on faster', () => {
    const { all, right } = tried({ seconds: 50, bpm: 92, then: { at: 25, bpm: 126 }, drums: true });
    expect(all).toBeGreaterThan(0.93);
    expect(right).toBeGreaterThan(0.93);
  });

  it('are none in a pause, and go on after it with the band', () => {
    const { at, all, right, firsts } = tried({ seconds: 50, bpm: 110.3, drums: true, pause: [20, 25.33] });
    expect(at.filter((s) => s > 20.6 && s < 25.2)).toEqual([]);
    expect(Math.min(all, right)).toBeGreaterThan(0.95);
    expect(firsts).toBeGreaterThan(0.9);
  });

  it('are found under somebody who speaks', () => {
    const { all, right } = tried({ seconds: 28, bpm: 101.3, drums: true }, (sound) =>
      add(sound, talk(28, 8, RATE).sound),
    );
    expect(Math.min(all, right)).toBeGreaterThan(0.95);
  });

  it('are none where there are none: speech, noise, a hum, nothing at all, and what is too short to tell', () => {
    for (const seed of [3, 4, 5]) expect(heard(talk(30, seed, RATE).sound)).toBeNull();
    let state = 1;
    const noise = Float32Array.from(
      { length: 30 * RATE },
      () => ((state = (state * 48271) % 2147483647) / 2147483647 - 0.5) / 4,
    );
    expect(heard(noise)).toBeNull();
    expect(
      heard(Float32Array.from({ length: 30 * RATE }, (_, i) => Math.sin((2 * Math.PI * 50 * i) / RATE) / 3)),
    ).toBeNull();
    expect(heard(new Float32Array(30 * RATE))).toBeNull();
    expect(heard(song({ seconds: 3, bpm: 120, drums: true }).sound)).toBeNull();
    expect(heard(new Float32Array(30 * RATE).fill(NaN))).toBeNull();
  });

  it('are the same whether the file goes on at another rate or not', () => {
    const how: Playing = { seconds: 28, bpm: 104.1, drums: true };
    const hands = new Hands();
    const [slow, quick] = [RATE, 2 * RATE].map((rate) => song({ ...how, rate }).sound);
    hands.do({ what: 'hear', for: 'beats', samples: slow.slice(0, 12 * RATE), rate: RATE });
    hands.do({ what: 'hear', for: 'beats', samples: quick.slice(24 * RATE), rate: 2 * RATE });
    const beats = hands.do({ what: 'beats' }) as Beats;
    const there = song(how).beats;
    expect(beats.at.length).toBeGreaterThan(there.length - 3);
    expect(
      Math.max(
        ...off(
          beats.at.map((ms) => ms / 1000),
          there,
        ).map(Math.abs),
      ),
    ).toBeLessThan(25);
    // The next file begins with nothing left of this one.
    expect(hands.do({ what: 'beats' })).toBeNull();
  });
});
