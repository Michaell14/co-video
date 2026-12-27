/** Songs made up for the tests, of which every beat and the first of every bar are known. */
import { RATE } from './devices';
import { numbers } from '../../core/test/signals';

export interface Song {
  sound: Float32Array<ArrayBuffer>;
  /** Seconds. */
  beats: number[];
  ones: number[];
}

export interface Playing {
  seconds: number;
  /** Beats a minute, and from which second on it is another. */
  bpm: number;
  then?: { at: number; bpm: number };
  /** Beats a bar. */
  inBar?: number;
  /** A drummer and a bass, or a piano alone. */
  drums: boolean;
  /** From when to when nobody plays, in seconds. The next bar begins after it. */
  pause?: [number, number];
  /** Seconds before the first beat. */
  lead?: number;
  /** By how much of a second a player is off the beat, mostly. */
  loose?: number;
  seed?: number;
  rate?: number;
}

const CHORDS = [
  [0, 4, 7],
  [9, 12, 16],
  [5, 9, 12],
  [7, 11, 14],
];

export function song(how: Playing): Song {
  const {
    seconds,
    bpm,
    then,
    inBar = 4,
    drums,
    pause,
    lead = 0.37,
    loose = 0.004,
    seed = 1,
    rate = RATE,
  } = how;
  const next = numbers(seed);
  const sound = new Float32Array(Math.round(seconds * rate));
  const put = (at: number, length: number, of: (u: number) => number): void => {
    const from = Math.round((at + loose * (next() + next() - 1)) * rate);
    for (let i = Math.max(0, -from); i < length * rate && from + i < sound.length; i++)
      sound[from + i] += of(i / rate);
  };
  const hiss =
    (level: number, dies: number) =>
    (u: number): number =>
      level * (2 * next() - 1) * Math.exp(-u * dies);
  const tone =
    (hz: number, level: number, dies: number) =>
    (u: number): number => {
      let sum = 0;
      for (let k = 1; k <= 6 && hz * k < rate / 2; k++)
        sum += Math.sin(2 * Math.PI * hz * k * u + k) / k ** 1.4;
      return level * sum * Math.min(1, u / 0.005) * Math.exp(-u * dies);
    };
  const note = (n: number): number => 220 * 2 ** (n / 12);

  const beats: number[] = [];
  const ones: number[] = [];
  let place = 0;
  let bar = 0;
  for (let t = lead; t < seconds - 0.3;) {
    const step = 60 / (then && t >= then.at ? then.bpm : bpm);
    if (pause && t >= pause[0] && t < pause[1]) {
      t = pause[1];
      place = 0;
    }
    const chord = CHORDS[bar % 4];
    beats.push(t);
    if (!place) {
      ones.push(t);
      for (const n of chord) put(t, inBar * step, tone(note(n), 0.05, 1.2));
    }
    if (drums) {
      if (place % 2 === 0 && (inBar === 4 || !place))
        put(
          t,
          0.2,
          (u) => 0.8 * Math.sin(2 * Math.PI * (48 * u + 2.6 * (1 - Math.exp(-u * 30)))) * Math.exp(-u * 16),
        );
      if (inBar === 4 ? place % 2 : place) put(t, 0.15, hiss(0.4, 24));
      for (const half of [0, 0.5]) {
        put(t + half * step, 0.05, hiss(0.1, 90));
        put(t + half * step, 0.4 * step, tone(note(chord[0]) / 4, 0.15, 4));
      }
    } else {
      put(t, 1.2, tone(note(chord[place % 3]) * (place ? 1 : 0.5), 0.1, 3));
      put(t + step / 2, 1.2, tone(note(chord[(place + 1) % 3]), 0.06, 3));
    }
    t += step;
    place = (place + 1) % inBar;
    if (!place) bar++;
  }
  return { sound, beats, ones };
}
