/** What several devices make of one event, for the tests of what lines recordings up by their sound. */
import { Resampler } from '../src/audio/resample';
import { type Ear, PrintMeter, type SoundPrint } from '../src/audio/align';
import { add, noise, numbers, scaled } from '../../core/test/signals';

/** Samples a second of the events. */
export const RATE = 16000;

export interface Device {
  /** The second of the event at which it is switched on, and how long it runs. */
  from: number;
  seconds: number;
  /** Millionths by which its clock is fast. */
  ppm?: number;
  rate?: number;
  /** How loud its own noise is, and what it does to every level. */
  noise?: number;
  level?: number;
  /** It stands far away, in a room with an echo. */
  far?: boolean;
  seed?: number;
}

/** What `device` has recorded of the event `sound`. */
export function recorded(sound: Float32Array<ArrayBuffer>, device: Device): Float32Array<ArrayBuffer> {
  const { from, seconds, ppm = 0, rate = RATE, level = 1, far, seed = 1 } = device;
  let heard = sound;
  if (far) {
    const next = numbers(seed + 50);
    // The way there and forty reflections, each softer than the one before.
    const echoes = Array.from({ length: 40 }, (_, i) => ({
      by: Math.round((0.004 + 0.5 * (i / 40) ** 1.5 + 0.01 * next()) * RATE),
      loud: (next() < 0.5 ? -0.5 : 0.5) * Math.exp(-i / 12),
    }));
    heard = Float32Array.from(sound);
    for (const { by, loud } of echoes)
      for (let i = by; i < heard.length; i++) heard[i] += loud * sound[i - by];
  }
  const out = new Float32Array(Math.round(seconds * rate));
  const step = RATE / rate / (1 + ppm * 1e-6);
  const resampler = new Resampler(1, from * RATE, step, 0, out.length);
  for (const got of [resampler.push([heard]), resampler.finish()])
    if (got) out.set(got.data[0].subarray(0, out.length - got.first), got.first);
  return scaled(add(out, noise(out.length, seed, device.noise ?? 0.001)), level);
}

export function printOf(samples: Float32Array<ArrayBuffer>, rate = RATE): SoundPrint {
  const meter = new PrintMeter(rate);
  for (let i = 0; i < samples.length; i += 9001) meter.push(samples.subarray(i, i + 9001));
  return meter.print();
}

/** Somebody who has listened to `samples` and can read them again. */
export const earOf = (samples: Float32Array<ArrayBuffer>, rate = RATE): Ear => ({
  print: printOf(samples, rate),
  read: async (from, to) => {
    const at = Math.round(from * rate);
    const part = Float32Array.from(
      { length: Math.round((to - from) * rate) },
      (_, i) => samples[at + i] ?? 0,
    );
    return { samples: part, rate };
  },
});

/** `sound` without what it has from one second to another, as a recorder has it that was stopped there. */
export function without(
  sound: Float32Array<ArrayBuffer>,
  from: number,
  to: number,
  rate = RATE,
): Float32Array<ArrayBuffer> {
  const [a, b] = [Math.round(from * rate), Math.round(to * rate)];
  const out = new Float32Array(sound.length - (b - a));
  out.set(sound.subarray(0, a));
  out.set(sound.subarray(b), a);
  return out;
}

/** `sound` with `other` in the place of it from the second `at` on. */
export function withIn(
  sound: Float32Array<ArrayBuffer>,
  other: Float32Array<ArrayBuffer>,
  at: number,
): Float32Array<ArrayBuffer> {
  const out = Float32Array.from(sound);
  out.set(other, Math.round(at * RATE));
  return out;
}
