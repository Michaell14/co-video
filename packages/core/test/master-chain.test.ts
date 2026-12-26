import { describe, expect, it } from 'vitest';
import { MasterChain, TruePeak, dbToGain } from '../src';
import { add, apart, db, drums, filtered, level, noise, scaled, sine, voice, waveHeight } from './signals';

const RATE = 48000;

/** `left` and `right` through a chain in blocks of `block`, without the samples it is late by. */
function through(
  left: Float32Array,
  right: Float32Array = left,
  o: { limiter?: boolean; ceilingDb?: number; block?: number; rate?: number } = {},
) {
  const chain = new MasterChain(o.rate ?? RATE);
  chain.set({ limiter: o.limiter ?? true, ceilingDb: o.ceilingDb ?? -1 });
  // The end of the sound comes out only when something follows it.
  const pad = (x: Float32Array): Float32Array => {
    const out = new Float32Array(x.length + chain.latency);
    out.set(x);
    return out;
  };
  const planes = [pad(left), pad(right)];
  const block = o.block ?? 128;
  for (let i = 0; i < planes[0].length; i += block)
    chain.process(planes.map((x) => x.subarray(i, i + block)));
  return { chain, out: planes.map((x) => x.subarray(chain.latency)), reading: chain.take() };
}

/** The highest `TruePeak` says of a sound. */
function highest(x: Float32Array): number {
  const detect = new TruePeak();
  let most = 0;
  for (const v of x) most = Math.max(most, detect.push(v));
  for (let i = 0; i < 30; i++) most = Math.max(most, detect.push(0));
  return most;
}

/** A sine that begins and ends softly, so that nothing but the sine is measured. */
const soft = (x: Float32Array): Float32Array =>
  x.map((v, i) => v * Math.min(1, i / 2000, (x.length - 1 - i) / 2000));

describe('how high the wave goes', () => {
  it('finds what lies between the samples: sines whose tops are never on one', () => {
    // Of a sine of a quarter of the rate that begins at 45° every sample is 0.707 of its height.
    for (const [per, degrees, amp, dbtp] of [
      [4, 0, 0.5, -6.02],
      [4, 45, 0.5, -6.02],
      [4, 60, 0.5, -6.02],
      [4, 67.5, 0.5, -6.02],
      [6, 60, 0.5, -6.02],
      [8, 67.5, 0.5, -6.02],
      [4, 45, Math.SQRT2, 3.01],
    ]) {
      const found = db(highest(soft(sine(RATE, RATE / per, RATE, amp, degrees))));
      expect(found, `${per}, ${degrees}`).toBeGreaterThan(dbtp - 0.2);
      expect(found, `${per}, ${degrees}`).toBeLessThan(dbtp + 0.1);
    }
  });

  it('finds the top between two of the points it looks at', () => {
    // Twelve points to a turn of a sine of a third of the rate, the top half way between two: the
    // highest of them is 0.3 dB below it.
    const x = soft(sine(RATE, RATE / 3, RATE, 0.5, 15));
    expect(Math.abs(db(highest(x)) + 6.02)).toBeLessThan(0.05);
  });

  it('is told as soon as it can be, up to the last point before the next sample', () => {
    // On its way up, a slow sine is highest three quarters of the way to the next sample.
    const x = sine(2000, 200, RATE, 0.5);
    const detect = new TruePeak();
    x.forEach((v, i) => {
      const said = detect.push(v);
      const n = i - TruePeak.late + 1;
      if (n < 1000 || Math.floor(n / 60) % 4) return;
      const top = 0.5 * Math.sin((2 * Math.PI * 200 * (n + 0.75)) / RATE);
      expect(said, `${n}`).toBeGreaterThan(top - 1e-3);
      expect(said, `${n}`).toBeLessThan(top + 1e-3);
    });
  });

  it('is no higher than the sample where nothing else is, and says it at the sample', () => {
    const x = new Float32Array(200);
    x[100] = -0.8;
    const detect = new TruePeak();
    const said = Array.from(x, (v) => detect.push(v));
    expect(Math.max(...said)).toBeCloseTo(0.8, 2);
    const at = said.indexOf(Math.max(...said));
    expect(Math.abs(at - TruePeak.late - 100)).toBeLessThanOrEqual(1);
  });
});

describe('the limiter of the master', () => {
  const music = add(
    drums(RATE * 2, 5, RATE),
    sine(RATE * 2, 220, RATE, 0.2),
    sine(RATE * 2, 277.2, RATE, 0.2),
    filtered(noise(RATE * 2, 9, 0.1), 'low', 6000, RATE),
  );
  const speech = voice(2, [[0.1, 1.9]], RATE, 0.8);

  it('gives back what came in below its ceiling, bit for bit and late', () => {
    const left = scaled(music, 0.5);
    const right = scaled(speech, 0.8);
    expect(Math.max(waveHeight(left), waveHeight(right))).toBeLessThan(dbToGain(-1));
    const { out, reading } = through(left, right);
    expect(apart(out[0], left)).toBe(0);
    expect(apart(out[1], right)).toBe(0);
    expect(reading.least).toBe(1);
    // And again after it has had something to do, once it has come back up: that takes a second or so.
    const loud = new Float32Array(left);
    loud.set(scaled(left.subarray(0, 4800), 6));
    const later = through(loud, right).out;
    expect(apart(later[0].subarray(RATE * 1.5), left.subarray(RATE * 1.5))).toBe(0);
    expect(apart(later[0].subarray(0, 4800), left.subarray(0, 4800))).toBeGreaterThan(0.1);
  });

  it('keeps nothing of what it had to do, however often that was', () => {
    const quiet = scaled(music.subarray(0, RATE * 1.5), 0.3);
    const chain = new MasterChain(RATE);
    for (let k = 1; k <= 12; k++) {
      // A knock of another height each time, and then a second and a half that needs nothing.
      const planes = [new Float32Array(quiet.length), new Float32Array(quiet.length)];
      for (const plane of planes) {
        plane.set(quiet);
        plane.set(scaled(quiet.subarray(0, 3000), 10 + k * 1.37));
      }
      const from = RATE * 1.4;
      chain.process(planes.map((x) => x.subarray(0, from)));
      expect(chain.take().least).toBeLessThan(0.7);
      chain.process(planes.map((x) => x.subarray(from)));
      expect(chain.take().least, `knock ${k}`).toBe(1);
      const late = chain.latency;
      expect(apart(planes[0].subarray(from), quiet.subarray(from - late, -late)), `knock ${k}`).toBe(0);
    }
  });

  it.each([
    ['music', music, -0.9],
    ['speech', speech, -0.9],
    ['clicks', music.map((_, i) => (i % 4801 === 0 ? 1 : 0)), -0.9],
    ['a square wave', sine(RATE, 1000, RATE).map((v) => (v >= 0 ? 1 : -1)), -0.8],
    ['a sine between its samples', sine(RATE, RATE / 4, RATE, 1, 45), -0.9],
  ])('holds %s under the ceiling, also far over it', (_, x, most) => {
    for (const drive of [6, 12, 18]) {
      const out = through(scaled(x, dbToGain(drive))).out[0];
      // The first samples of a sound that begins at once are a step, which no wave keeps under.
      expect(db(waveHeight(out)), `+${drive} dB`).toBeLessThan(most);
      expect(db(waveHeight(out)), `+${drive} dB`).toBeGreaterThan(-1.6);
    }
  });

  it('holds noise under full scale, which is what the decibel of room is for', () => {
    for (const drive of [6, 12]) {
      const loud = noise(RATE, 1, 0.25 * dbToGain(drive));
      expect(db(waveHeight(through(loud).out[0])), `+${drive} dB`).toBeLessThan(-0.1);
    }
  });

  it('goes by the ceiling it is given, at any rate', () => {
    for (const rate of [44100, 48000, 96000]) {
      const x = sine(rate, 997, rate, 2);
      const { out, chain } = through(x, x, { ceilingDb: -4, rate });
      expect(db(waveHeight(out[0]))).toBeCloseTo(-4, 1);
      expect(chain.latency / rate).toBeCloseTo(0.0053, 3);
    }
    expect(new MasterChain(48000).latency).toBe(253);
  });

  it('turns both sides down alike, so that nothing moves to one of them', () => {
    const quiet = sine(RATE, 440, RATE, 0.1);
    const loud = scaled(music.subarray(0, RATE), 3);
    const { out } = through(loud, quiet);
    const alone = through(loud).out[0];
    expect(apart(out[0], alone)).toBe(0);
    // The other way round it is the other way round.
    const turned = through(quiet, loud).out;
    expect(apart(turned[1], out[0])).toBe(0);
    expect(apart(turned[0], out[1])).toBe(0);
    // The quiet side goes down by what the loud one does: the ratio of the two is what it was.
    for (let i = 5000; i < RATE; i += 997) {
      if (Math.abs(quiet[i]) < 0.01 || Math.abs(music[i]) < 0.01) continue;
      expect(out[1][i] / quiet[i]).toBeCloseTo(out[0][i] / loud[i], 4);
    }
  });

  it('does not hear how the sound is cut into blocks', () => {
    const loud = scaled(music.subarray(0, 48000), 3);
    const whole = through(loud, loud, { block: loud.length + 1000 });
    for (const block of [1, 7, 128, 1000]) {
      const cut = through(loud, loud, { block });
      expect(apart(cut.out[0], whole.out[0]), `${block}`).toBe(0);
      expect(cut.reading).toEqual(whole.reading);
    }
  });

  it('adds next to nothing to a tone that it holds down', () => {
    /** What is left of a sound without the tone of `hz` in it, against that tone. */
    const beside = (x: Float32Array, hz: number): number => {
      const n = x.length;
      let [a, b] = [0, 0];
      for (let i = 0; i < n; i++) {
        a += (x[i] * Math.cos((2 * Math.PI * hz * i) / RATE) * 2) / n;
        b += (x[i] * Math.sin((2 * Math.PI * hz * i) / RATE) * 2) / n;
      }
      const rest = x.map(
        (v, i) =>
          v - a * Math.cos((2 * Math.PI * hz * i) / RATE) - b * Math.sin((2 * Math.PI * hz * i) / RATE),
      );
      return level(rest) / (Math.hypot(a, b) / Math.SQRT2);
    };
    // Six decibels over, a second of it, once the limiter has settled.
    for (const [hz, most] of [
      [1000, 1e-4],
      [100, 1e-4],
      [50, 0.01],
    ]) {
      const { out } = through(sine(RATE * 2, hz, RATE, 2 * dbToGain(-1)));
      expect(beside(out[0].subarray(RATE, RATE * 2), hz), `${hz} Hz`).toBeLessThan(most);
    }
  });

  it('is switched without a jump, and is as late when it is off', () => {
    const tone = sine(RATE * 2, 200, RATE, 1.8);
    const chain = new MasterChain(RATE);
    const out = [new Float32Array(tone), new Float32Array(tone)];
    const on = (i: number): boolean => Math.floor(i / 24000) % 2 === 0;
    for (let i = 0; i < tone.length; i += 128) {
      chain.set({ limiter: on(i), ceilingDb: -1 });
      chain.process(out.map((x) => x.subarray(i, i + 128)));
    }
    const steps = (x: Float32Array): number =>
      x.reduce((most, v, i) => (i ? Math.max(most, Math.abs(v - x[i - 1])) : 0), 0);
    expect(steps(out[0])).toBeLessThan(steps(tone) * 1.01);
    // Off for long enough, it is the sound itself, as many samples later as ever.
    const off = through(tone, tone, { limiter: false });
    expect(apart(off.out[0], tone)).toBe(0);
    expect(db(level(out[0], 46000, 48000) / level(tone, 46000, 48000))).toBeCloseTo(0, 1);
  });

  it('takes a sample that is no number for silence, and measures on', () => {
    const x = scaled(music, 0.3);
    x[1000] = NaN;
    x[2000] = Infinity;
    x[3000] = -Infinity;
    const clean = x.map((v) => (Number.isFinite(v) ? v : 0));
    const { out, reading } = through(x);
    expect(apart(out[0], clean)).toBe(0);
    expect(reading).toEqual(through(clean).reading);
    expect(reading.energies.every((e) => Number.isFinite(e) && e > 0)).toBe(true);
  });

  it('says what has gone through since it was last asked', () => {
    const chain = new MasterChain(RATE);
    const tone = (amp: number): Float32Array[] => [
      sine(24000, 1000, RATE, amp),
      sine(24000, 1000, RATE, amp / 2),
    ];
    chain.process(tone(0.5));
    const first = chain.take();
    expect(first.energies).toHaveLength(5);
    expect(first.peaks[0]).toBeCloseTo(0.5, 2);
    expect(first.peaks[1]).toBeCloseTo(0.25, 2);
    expect(first.least).toBe(1);
    chain.process(tone(2));
    const second = chain.take();
    expect(second.energies).toHaveLength(5);
    expect(second.least).toBeCloseTo(dbToGain(-1) / 2, 2);
    expect(chain.take()).toEqual({ energies: [], peaks: [0, 0], least: 1 });
  });
});
