import { USER_COLORS } from '@tandem/core';
import { describe, expect, it } from 'vitest';
import { USER_COLOR_NAMES } from '../src/features/collab/colorNames';

/** Where each name lies on the colour wheel, in degrees. */
const HUES: Record<string, [from: number, to: number]> = {
  Red: [345, 375],
  Orange: [22, 42],
  Brown: [15, 40],
  Yellow: [44, 65],
  Green: [90, 160],
  Cyan: [175, 195],
  Blue: [200, 230],
  Purple: [250, 285],
  Magenta: [290, 315],
  Pink: [325, 345],
};

function hueAndStrength(hex: string): { hue: number; strength: number } {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
  const [most, least] = [Math.max(r, g, b), Math.min(r, g, b)];
  const part =
    most === r
      ? (g - b) / (most - least)
      : most === g
        ? 2 + (b - r) / (most - least)
        : 4 + (r - g) / (most - least);
  return { hue: (part * 60 + 360) % 360, strength: (most - least) / most };
}

describe('the colours of people', () => {
  it('have a name each, and it is the one of that colour', () => {
    expect(USER_COLOR_NAMES).toHaveLength(USER_COLORS.length);
    expect(new Set(USER_COLOR_NAMES).size).toBe(USER_COLORS.length);
    USER_COLORS.forEach((color, i) => {
      const name = USER_COLOR_NAMES[i];
      const { hue, strength } = hueAndStrength(color);
      const [from, to] = HUES[name];
      const at = hue + 360 <= to ? hue + 360 : hue;
      expect(at, `${color}, called ${name}`).toBeGreaterThanOrEqual(from);
      expect(at, `${color}, called ${name}`).toBeLessThanOrEqual(to);
      // Brown is an orange that is dull.
      if (name === 'Brown' || name === 'Orange')
        expect(strength < 0.65, `${color}, called ${name}`).toBe(name === 'Brown');
    });
  });
});
