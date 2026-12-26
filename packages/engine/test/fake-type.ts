/**
 * Type for tests that run without a browser: a canvas that only measures. Every character is half
 * as wide as the letters are high, so that a test can say beforehand how wide a line is.
 */
import { vi } from 'vitest';

class FakeCanvas {
  constructor(
    readonly width: number,
    readonly height: number,
  ) {}

  getContext() {
    const context = {
      font: '',
      letterSpacing: '0px',
      measureText(line: string): { width: number } {
        const px = Number(/([\d.]+)px/.exec(context.font)?.[1] ?? 0);
        return { width: line.length * (px / 2 + parseFloat(context.letterSpacing)) };
      },
    };
    return context;
  }
}

export const fakeType = (): void => void vi.stubGlobal('OffscreenCanvas', FakeCanvas);
