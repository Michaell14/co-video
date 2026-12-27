import { describe, expect, it } from 'vitest';
import { clearVoiceWords, noiseFound } from '../src/audio/clear-voice';
import { type NoisePrint, noisesIn, quietOf } from '../src/audio/noise';
import { add, crowd, hum, noise, talk } from './recording';

const RATE = 48000;
const SECONDS = 12;
const N = SECONDS * RATE;
const own = talk(SECONDS, 5, RATE);

function printOf(behind: Float32Array, spans = own.spans): NoisePrint {
  const x = add(own.sound, behind);
  const { places, guessed } = quietOf(spans, 0, SECONDS);
  const all = places.flatMap((quiet) =>
    noisesIn(
      quiet,
      quiet.map(([a, b]) => [x.subarray(a * RATE, b * RATE)]),
      RATE,
      guessed,
    ),
  );
  return { rate: RATE, channels: 1, places: all, guessed };
}

describe('what Clear voice finds', () => {
  it('tells hiss, hum, people and next to nothing from one another', () => {
    const hiss = noise(N, 3, 0.01);
    expect(noiseFound(printOf(hiss))).toEqual({ kind: 'steady', hum: null, guessed: false });
    expect(noiseFound(printOf(add(hiss, hum(N, RATE, 50, 0.02))))).toMatchObject({ hum: 50 });
    expect(noiseFound(printOf(add(hiss, hum(N, RATE, 60, 0.02))))).toMatchObject({ hum: 60 });
    expect(noiseFound(printOf(add(noise(N, 3, 0.0005), crowd(SECONDS, 40, RATE, 0.12))))).toMatchObject({
      kind: 'changing',
      hum: null,
    });
    expect(noiseFound(printOf(noise(N, 3, 0.0001)))).toMatchObject({ kind: 'none' });
    expect(noiseFound({ rate: 0, channels: 0, places: [], guessed: false })).toMatchObject({ kind: 'none' });
  });

  it('looks at what a clip plays of the file, and at the nearest print where there is none', () => {
    const level = (i: number): number => (i < N / 2 ? 0.00005 : 0.01);
    const print = printOf(noise(N, 3, 1).map((s, i) => s * level(i)));
    expect(print.places.length).toBeGreaterThan(1);
    expect(noiseFound(print, 0, 4).kind).toBe('none');
    expect(noiseFound(print, 9, 12).kind).toBe('steady');
    expect(noiseFound(print, 11.99, 12).kind).toBe('steady');
    expect(noiseFound(print, 0, 0.01).kind).toBe('none');
  });

  it('says it in words, and promises nothing about what comes and goes', () => {
    const kinds = ['steady', 'partly', 'changing', 'none'] as const;
    const all = kinds.flatMap((kind) =>
      ([50, null] as const).flatMap((mains) =>
        [true, false].map((guessed) => clearVoiceWords({ kind, hum: mains, guessed })),
      ),
    );
    for (const words of all) expect(words).toMatch(/^[A-Z].*\.$/);
    expect(clearVoiceWords({ kind: 'steady', hum: 50, guessed: false })).toBe(
      'Takes out the 50 Hz hum and turns down the steady noise.',
    );
    expect(clearVoiceWords({ kind: 'changing', hum: null, guessed: false })).toMatch(/stays as it is/);
    expect(clearVoiceWords({ kind: 'steady', hum: null, guessed: true })).toMatch(/nobody pauses/);
  });
});
