/** A canvas for the painting of lanes without a browser: it writes down what is drawn on it, and where. */
import { vi } from 'vitest';

/** One call on the canvas, with the colours as they were: each is known by its name in the style sheet. */
export interface Drawn {
  call: string;
  args: number[];
  fill: string;
  stroke: string;
  alpha: number;
}

/** What drawing asks of the page. Undo it with `vi.unstubAllGlobals()`. */
export function stubPage(contrast = false): void {
  vi.stubGlobal('requestAnimationFrame', () => 0);
  vi.stubGlobal('window', { devicePixelRatio: 1 });
  vi.stubGlobal('document', { createElement: () => ({ style: {}, remove() {} }) });
  vi.stubGlobal('getComputedStyle', (el: { style: { color?: string } }) => ({
    get color() {
      return el.style?.color ?? '';
    },
    getPropertyValue: (name: string) => (/-edge$/.test(name) && !contrast ? '' : '1'),
  }));
}

export function stage(): { canvas: HTMLCanvasElement; drawn: Drawn[]; of: (call: string) => Drawn[] } {
  const drawn: Drawn[] = [];
  const canvas = { width: 300, height: 150, appendChild() {}, getContext: () => ctx };
  const state: Record<string | symbol, unknown> = {
    canvas,
    fillStyle: '',
    strokeStyle: '',
    globalAlpha: 1,
  };
  const ctx = new Proxy(state, {
    get: (t, key) =>
      key in t
        ? t[key]
        : (...args: unknown[]) => {
            drawn.push({
              call: String(key),
              args: args.filter((a) => typeof a === 'number'),
              fill: String(t.fillStyle),
              stroke: String(t.strokeStyle),
              alpha: Number(t.globalAlpha),
            });
          },
  });
  return {
    canvas: canvas as unknown as HTMLCanvasElement,
    drawn,
    of: (call) => drawn.filter((d) => d.call === call),
  };
}
