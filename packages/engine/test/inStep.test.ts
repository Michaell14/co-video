import { describe, expect, it } from 'vitest';
import { drawn, InStep, OwnClock, wavHead, WavWriter, type Paper } from '../src/media/inStep';

/** Dice that fall the same way every time. */
const dice = (seed: number) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;

describe('the time of a source', () => {
  it('becomes that of the clock, as well as the quickest pieces tell it', () => {
    const clock = new OwnClock();
    const r = dice(3);
    // It begins at 5000 seconds of its own, and its pieces take 2 to 40 ms to arrive.
    for (let n = 0; n < 900; n++) {
      const taken = 100 + n / 30;
      const at = clock.at(taken + 4900, taken + 0.002 + 0.038 * r() ** 2);
      if (n > 30) expect(Math.abs(at - taken)).toBeLessThan(0.012);
      if (n > 60) expect(Math.abs(at - taken)).toBeLessThan(0.004);
    }
  });

  it('is not misled by first pieces that tell a time which is still to come', () => {
    const clock = new OwnClock();
    // As the browser does it with the sound of a page: 27 pieces at once, and all of them a second ahead.
    for (let n = 0; n < 27; n++) clock.at(1.04 + n * 0.0095, 0.233 + n * 0.0005);
    for (let n = 0; n < 20; n++) {
      const taken = 0.24 + n * 0.01;
      expect(clock.at(taken, taken + 0.009)).toBeCloseTo(taken + 0.009, 3);
    }
  });

  it('begins anew when another window was chosen and counts from somewhere else', () => {
    const clock = new OwnClock();
    for (let n = 0; n < 100; n++) clock.at(700 + n / 30, 10 + n / 30);
    expect(clock.at(0, 14)).toBe(14);
    expect(clock.at(0.5, 14.52)).toBeCloseTo(14.5, 1);
  });
});

const most = (off: readonly number[]): number => off.reduce((a, b) => Math.max(a, Math.abs(b)), 0);

/** So many seconds of a microphone whose crystal is off by `ppm`, in pieces of 10 ms. */
function taken(seconds: number, ppm: number, hole?: [number, number]): { off: number[]; silence: number } {
  const [rate, frames, r] = [48000, 480, dice(9)];
  const step = new InStep(rate, 20);
  const off: number[] = [];
  let [written, silence] = [0, 0];
  for (let n = 0; n < seconds * 100; n++) {
    const at = 20 + (n / 100) * (1 + ppm / 1e6);
    if (hole && at - 20 > hole[0] && at - 20 < hole[1]) continue;
    // The times are told a little unevenly.
    const s = step.next(at + (r() - 0.5) * 0.004, frames);
    silence += s.silence;
    written += s.silence;
    off.push(at - 20 - written / rate);
    written += frames + s.stretch;
  }
  return { off, silence };
}

describe('a sound', () => {
  it('is as long as the time it was taken in, though its crystal runs fast or slow', () => {
    for (const ppm of [120, -120]) {
      const { off, silence } = taken(1800, ppm);
      // Left alone it would be off by 216 ms at the end.
      expect(most(off)).toBeLessThan(0.006);
      expect(silence).toBe(0);
    }
  });

  it('is left as it is when it runs true', () => {
    const step = new InStep(48000, 0);
    for (let n = 0; n < 3000; n++) expect(step.next(n / 100, 480)).toEqual({ silence: 0, stretch: 0 });
  });

  it('gets silence where a stretch of it never arrived', () => {
    const { off, silence } = taken(60, 0, [20, 23.5]);
    expect(silence / 48000).toBeCloseTo(3.5, 1);
    expect(most(off)).toBeLessThan(0.006);
  });

  it('that began late has silence before it', () => {
    expect(new InStep(48000, 5).next(6, 480).silence).toBe(48000);
  });

  /** The silence in a sound of ten seconds without a hole. `late` tells when a piece is looked at that arrives then. */
  const silenceIn = (late: (arrived: number) => number): number => {
    const clock = new OwnClock();
    const step = new InStep(48000, 0.5);
    let silence = 0;
    for (let n = 0; n < 1000; n++) {
      const at = clock.at(300 + n / 100, late(n / 100 + 0.01));
      if (n >= 50) silence += step.next(at, 480).silence;
    }
    return silence;
  };

  it('gets none where the computer only came to its pieces late', () => {
    // Nothing is looked at between the one moment and the other, and then all that has waited at once.
    for (const [from, to] of [
      [0.9, 1.6],
      [0.95, 3.4],
      [6.2, 7.5],
    ])
      expect({ from, silence: silenceIn((t) => (t > from && t < to ? to : t)) }).toEqual({
        from,
        silence: 0,
      });
  });

  it('gets none where the computer is behind with all of them for seconds', () => {
    // As when a recording begins and everything is set up: a quarter of a second, until it has caught up.
    for (const [from, to] of [
      [0.8, 3],
      [1.1, 7],
    ])
      expect({ from, silence: silenceIn((t) => (t > from && t < to ? t + 0.25 : t)) }).toEqual({
        from,
        silence: 0,
      });
  });

  it('does not take for done what cannot be: what is too much of it goes a sample at a time', () => {
    const step = new InStep(48000, 0);
    let written = 0;
    let off = 0;
    for (let n = 0; n < 12000; n++) {
      // A second was told 300 ms too late, and the next ones by less and less.
      const at = n / 100 + (n < 100 ? 0.3 : n < 200 ? 0 : 0.1);
      const { silence, stretch } = step.next(at, 480);
      expect(silence).toBeGreaterThanOrEqual(0);
      written += silence;
      off = written / 48000 - at;
      written += 480 + stretch;
    }
    expect(Math.abs(off)).toBeLessThan(0.006);
  });

  it('is drawn out by one sample without a step in it', () => {
    const wave = Float32Array.from({ length: 480 }, (_, i) => Math.sin(i / 8));
    for (const length of [479, 481]) {
      const out = drawn(wave, length);
      expect(out).toHaveLength(length);
      expect([out[0], out[length - 1]]).toEqual([wave[0], wave[479]]);
      for (let i = 1; i < length; i++) expect(Math.abs(out[i] - out[i - 1])).toBeLessThan(0.13);
    }
    expect(drawn(wave, 480)).toBe(wave);
  });
});

describe('the file of a sound', () => {
  const paper = (): Paper & { bytes: Uint8Array } => ({
    bytes: new Uint8Array(0),
    write(bytes, at) {
      const all = new Uint8Array(Math.max(this.bytes.length, at + bytes.length));
      all.set(this.bytes);
      all.set(bytes, at);
      this.bytes = all;
    },
    flush() {},
    close() {},
  });

  it('is whole after every flush', () => {
    const p = paper();
    const wav = new WavWriter(p, 2, 1000);
    wav.add([Float32Array.of(0, 1, 2), Float32Array.of(-1, 0.5, -3)]);
    wav.silence(2500);
    wav.flush();
    const view = new DataView(p.bytes.buffer);
    expect(p.bytes.length).toBe(wav.size);
    expect(view.getUint32(4, true)).toBe(p.bytes.length - 8);
    expect(view.getUint32(40, true)).toBe(p.bytes.length - 44);
    expect(wav.seconds).toBeCloseTo(2.503);
    // Left, right, left, right, and nothing louder than it can be.
    expect([44, 46, 48, 50, 52, 54].map((at) => view.getInt16(at, true))).toEqual([
      0, -32767, 32767, 16384, 32767, -32767,
    ]);
    // One channel is written to both sides.
    wav.add([Float32Array.of(0.5)]);
    expect(new DataView(p.bytes.buffer).getInt32(p.bytes.length - 4, true)).toBe(16384 * 65537);
  });

  it('says as much of its length as it can when that is more than the format holds', () => {
    expect(new DataView(wavHead(2, 48000, 6e9).buffer).getUint32(40, true)).toBe(0xffffffff - 44);
  });
});
