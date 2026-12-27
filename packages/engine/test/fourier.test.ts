import { describe, expect, it } from 'vitest';
import { Fourier } from '../src/audio/fourier';
import { noise } from '../../core/test/signals';

describe('Fourier', () => {
  it('gives the pitches that the sum over all samples gives, at every size', () => {
    for (const size of [64, 128, 256, 512]) {
      const x = Float64Array.from(noise(size, size));
      const fourier = new Fourier(size);
      expect(fourier.bins).toBe(size / 2 + 1);
      const re = new Float64Array(fourier.bins);
      const im = new Float64Array(fourier.bins);
      fourier.forward(x, re, im);
      for (let k = 0; k <= size / 2; k++) {
        let [r, i] = [0, 0];
        for (let n = 0; n < size; n++) {
          r += x[n] * Math.cos((2 * Math.PI * k * n) / size);
          i -= x[n] * Math.sin((2 * Math.PI * k * n) / size);
        }
        expect(re[k], `${size}, bin ${k}`).toBeCloseTo(r, 9);
        expect(im[k], `${size}, bin ${k}`).toBeCloseTo(i, 9);
      }
    }
  });

  it('goes there and back', () => {
    for (const size of [256, 2048, 4096]) {
      const x = Float64Array.from(noise(size, 3));
      const fourier = new Fourier(size);
      const [re, im] = [new Float64Array(fourier.bins), new Float64Array(fourier.bins)];
      const back = new Float64Array(size);
      fourier.forward(x, re, im);
      fourier.inverse(re, im, back);
      for (let i = 0; i < size; i++) expect(Math.abs(back[i] - x[i])).toBeLessThan(1e-12);
    }
  });
});
