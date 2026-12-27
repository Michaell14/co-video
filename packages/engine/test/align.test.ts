/**
 * Lining recordings up by their sound: what is found of two that heard the same, and what is not
 * claimed of two that did not. The recordings are made here, so that it is known how they lie.
 */
import { describe, expect, it } from 'vitest';
import { type Match, PrintMeter, matchOf, placesOf } from '../src/audio/align';
import { type Device, RATE, earOf, printOf, recorded, withIn, without } from './devices';
import { add, noise, talk, tune } from './recording';

const speech = (seconds: number, seed: number): Float32Array<ArrayBuffer> =>
  add(talk(seconds, seed, RATE).sound, talk(seconds, seed + 1, RATE, 200, 2).sound);
const EVENT = speech(100, 5);

/** How far wrong a match is (seconds) at the second `t` of the second device. */
const off = (match: Match, [a, b]: [Device, Device], t: number, run = 0): number => {
  const { at, rate } = match.runs[run];
  const [fast, slow] = [1 + (a.ppm ?? 0) * 1e-6, 1 + (b.ppm ?? 0) * 1e-6];
  return at + rate * t - (b.from + t / slow - a.from) * fast;
};
const of = (devices: [Device, Device], sound = EVENT): Promise<Match> => {
  const [a, b] = devices.map((device) => earOf(recorded(sound, device), device.rate));
  return matchOf(a, b);
};

describe('the print of a sound', () => {
  it('is the same however it is handed over, 64 looks to the second', () => {
    const sound = EVENT.subarray(0, 5 * RATE);
    const whole = new PrintMeter(RATE);
    whole.push(sound);
    const bits = new PrintMeter(RATE);
    for (let i = 0; i < sound.length; i += 77) bits.push(sound.subarray(i, i + 77));
    const print = whole.print();
    expect(bits.print()).toEqual(print);
    expect(print.levels).toHaveLength(5 * 64 * 15);
    expect(print.seconds).toBe(5);
  });

  it('takes a sample that is no number for silence', () => {
    const sound = EVENT.slice(0, RATE);
    sound[500] = NaN;
    sound[501] = Infinity;
    expect(Math.max(...printOf(sound).levels)).toBeLessThan(255);
  });
});

describe('two recordings of one event', () => {
  it('are found with another rate, level, noise and an echo, to half a millisecond', async () => {
    const devices: [Device, Device] = [
      { from: 3, seconds: 60, rate: 48000 },
      { from: 14.321, seconds: 50, rate: 44100, noise: 0.05, level: -0.1, far: true, seed: 7 },
    ];
    const match = await of(devices);
    expect(match).toMatchObject({ doubt: null, uneven: 0, rough: false });
    expect(match.runs).toHaveLength(1);
    expect(Math.abs(off(match, devices, 25))).toBeLessThan(0.0005);
  });

  it('are found where they have only a part in common, and either way round', async () => {
    const devices: [Device, Device] = [
      { from: 0, seconds: 60 },
      { from: 42.5, seconds: 60, noise: 0.02, seed: 3, rate: 8000 },
    ];
    const match = await of(devices);
    expect(match.doubt).toBeNull();
    expect(Math.abs(off(match, devices, 8))).toBeLessThan(0.0005);
    const back = await of([devices[1], devices[0]]);
    expect(back.doubt).toBeNull();
    expect(Math.abs(off(back, [devices[1], devices[0]], 50))).toBeLessThan(0.0005);
  });

  it('are followed by their clocks, at the ends as in the middle', async () => {
    const devices: [Device, Device] = [
      { from: 0, seconds: 100, ppm: -30 },
      { from: 5, seconds: 90, ppm: 120, noise: 0.02, seed: 4 },
    ];
    const match = await of(devices);
    expect(match).toMatchObject({ doubt: null, uneven: 0 });
    for (const t of [0, 45, 90]) expect(Math.abs(off(match, devices, t))).toBeLessThan(0.0005);
    expect((match.runs[0].rate - 1) * 1e6).toBeCloseTo(-150, -1);
  });

  it('are found in two parts where one of them was stopped for a while', async () => {
    const devices: [Device, Device] = [
      { from: 0, seconds: 100 },
      { from: 5, seconds: 90, noise: 0.02, seed: 4 },
    ];
    const b = without(recorded(EVENT, devices[1]), 40, 46.5);
    const match = await matchOf(earOf(recorded(EVENT, devices[0])), earOf(b));
    expect(match.doubt).toBeNull();
    expect(match.runs).toHaveLength(2);
    const [before, after] = match.runs;
    expect(before.at).toBeCloseTo(5, 3);
    expect(after.at).toBeCloseTo(11.5, 3);
    expect(before.to).toBeLessThan(42);
    expect(after.from).toBeGreaterThan(before.to);
    expect(after.from).toBeLessThan(56);
  });

  it('say so when no clock that runs evenly explains them', async () => {
    const b = without(recorded(EVENT, { from: 5, seconds: 90, noise: 0.02, seed: 4 }), 60, 60.06);
    const match = await matchOf(earOf(EVENT), earOf(b));
    expect(match.doubt).toBeNull();
    expect(match.uneven).toBeCloseTo(0.06, 2);
  });
});

describe('what is not sure', () => {
  const RECORDER = earOf(recorded(EVENT, { from: 0, seconds: 100 }));

  it('is anything about strangers', async () => {
    for (const [k, seconds] of [60, 90, 12].entries())
      expect(await matchOf(RECORDER, earOf(speech(seconds, 100 + 10 * k)))).toMatchObject({
        runs: [],
        doubt: 'strange',
      });
    expect((await matchOf(RECORDER, earOf(noise(30 * RATE, 5, 0.1)))).doubt).toBe('strange');
    expect((await matchOf(RECORDER, earOf(new Float32Array(30 * RATE)))).doubt).toBe('strange');
  });

  it('is what is too short to be told from chance', async () => {
    expect((await matchOf(RECORDER, earOf(EVENT.slice(0, 3 * RATE)))).doubt).toBe('short');
    // Six seconds are enough.
    const short = await matchOf(RECORDER, earOf(recorded(EVENT, { from: 31, seconds: 6, noise: 0.01 })));
    expect(short.doubt).toBeNull();
    expect(short.runs[0].at).toBeCloseTo(31, 3);
  });

  const JINGLE = add(tune(8 * RATE, RATE, 3, 0.2), noise(8 * RATE, 9, 0.002));

  it('is where a jingle belongs that comes twice', async () => {
    const show = withIn(withIn(EVENT, JINGLE, 10), JINGLE, 80);
    const alone = recorded(show, { from: 10, seconds: 8, noise: 0.004, seed: 6 });
    expect((await matchOf(earOf(show), earOf(alone))).doubt).toBe('twice');
    // The show itself, by another device, lies in one place for all that.
    const again = await matchOf(earOf(show), earOf(recorded(show, { from: 4, seconds: 90, noise: 0.02 })));
    expect(again.doubt).toBeNull();
    expect(again.runs[0].at).toBeCloseTo(4, 3);
  });

  it('is whether two are of one event that have only a song in common', async () => {
    const other = withIn(speech(60, 300), JINGLE, 20);
    const match = await matchOf(earOf(withIn(EVENT, JINGLE, 40)), earOf(other));
    expect(match.doubt).toBe('partly');
    expect(match.runs[0].at).toBeCloseTo(20, 2);
  });
});

it('gives up when it is told to, with the reason', async () => {
  const [a, b] = [earOf(EVENT.slice(0, 30 * RATE)), earOf(EVENT.slice(5 * RATE, 30 * RATE))];
  const given = new AbortController();
  let read = 0;
  const slow = {
    ...b,
    read: (from: number, to: number) => (++read === 3 && given.abort('enough'), b.read(from, to)),
  };
  await expect(matchOf(a, slow, undefined, given.signal)).rejects.toBe('enough');
  expect(read).toBe(3);
  expect(placesOf(a.print, b.print)[0].at).toBeCloseTo(5, 1);
});
