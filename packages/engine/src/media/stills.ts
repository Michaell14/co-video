/**
 * Opening stills. A browser hands out the pixels of most picture files directly. Not those of an SVG,
 * which has none: it is a drawing, and is drawn here through an image element at the size asked for.
 */

/** A picture, opened. */
export interface Still {
  /** Its own size, in pixels: that of the file, or the one its drawing says it has. */
  readonly width: number;
  readonly height: number;
  /** It is a drawing, and as sharp at any size. */
  readonly vector: boolean;
  /**
   * The picture at `scale` times its size, which for one made of pixels is once at most. It is
   * handed over: there is nothing left to take after that, and whoever has it closes it.
   */
  take(scale: number): Promise<ImageBitmap>;
}

const SVG = 'image/svg+xml';

/** Whether a file is a drawing by what is known of it without opening it. */
export const isVector = ({ name, mime }: { name: string; mime: string }): boolean =>
  mime.startsWith(SVG) || /\.svg$/i.test(name);

/** Pixels to one of the units a drawing can have its size in. */
const UNITS: Readonly<Record<string, number>> = {
  '': 1,
  px: 1,
  pt: 4 / 3,
  pc: 16,
  in: 96,
  cm: 96 / 2.54,
  mm: 96 / 25.4,
  em: 16,
  rem: 16,
};

/** The size a drawing has that says nothing of it, as on a page. */
const UNSIZED = { width: 300, height: 150 };

/** A length as SVG writes it, in pixels. Null for one that depends on where it is shown (`100%`), and for none. */
function pixels(length: string | null): number | null {
  const [, n, unit] = /^\s*([\d.]+(?:e[+-]?\d+)?)\s*([a-z]*)\s*$/i.exec(length ?? '') ?? [];
  const px = Number(n) * (UNITS[unit?.toLowerCase() ?? ''] ?? NaN);
  return px > 0 && Number.isFinite(px) ? px : null;
}

/**
 * The size of a drawing by its attributes. Where it gives one side or none, the box it is drawn in
 * has the proportions.
 */
export function svgSize(
  width: string | null,
  height: string | null,
  viewBox: string | null,
): { width: number; height: number } {
  const [, , w = 0, h = 0] = (viewBox ?? '')
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  const box = w > 0 && h > 0 ? { width: w, height: h } : UNSIZED;
  const own = { width: pixels(width), height: pixels(height) };
  if (own.width && own.height) return { width: own.width, height: own.height };
  if (own.width) return { width: own.width, height: (own.width * box.height) / box.width };
  if (own.height) return { width: (own.height * box.width) / box.height, height: own.height };
  return box;
}

/** Whether a file is an SVG by what is in it: no other picture file begins as a text with a tag. */
async function isSvg(file: Blob): Promise<boolean> {
  const start = await file.slice(0, 1024).text();
  return /^\uFEFF?\s*</.test(start) && /<svg[\s>]|<!DOCTYPE svg|<\?xml|<!--/i.test(start);
}

async function openSvg(file: Blob): Promise<Still> {
  const doc = new DOMParser().parseFromString(await file.text(), SVG);
  const root = doc.documentElement;
  if (root.localName !== 'svg' || doc.querySelector('parsererror'))
    throw new Error('The drawing cannot be read.');
  const side = (name: string): string | null => root.getAttribute(name);
  const size = svgSize(side('width'), side('height'), side('viewBox'));
  const width = Math.max(1, Math.round(size.width));
  const height = Math.max(1, Math.round(size.height));
  // The box makes a drawing grow with its size. One without gets the size it has.
  if (!side('viewBox')) root.setAttribute('viewBox', `0 0 ${size.width} ${size.height}`);
  return {
    width,
    height,
    vector: true,
    async take(scale) {
      const w = Math.max(1, Math.round(width * scale));
      const h = Math.max(1, Math.round(height * scale));
      // Not every browser draws one that does not say how large it is.
      root.setAttribute('width', String(w));
      root.setAttribute('height', String(h));
      const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(doc)], { type: SVG }));
      try {
        const image = new Image(w, h);
        image.src = url;
        await image.decode();
        const canvas = new OffscreenCanvas(w, h);
        canvas.getContext('2d')!.drawImage(image, 0, 0, w, h);
        return await createImageBitmap(canvas, { premultiplyAlpha: 'premultiply' });
      } finally {
        URL.revokeObjectURL(url);
      }
    },
  };
}

/** Open a picture. Throws when the browser cannot. */
export async function openStill(file: Blob): Promise<Still> {
  if (await isSvg(file)) return openSvg(file);
  const whole = await createImageBitmap(file, { premultiplyAlpha: 'premultiply' });
  const { width, height } = whole;
  return {
    width,
    height,
    vector: false,
    async take(scale) {
      if (scale >= 1) return whole;
      const scaled = await createImageBitmap(whole, {
        resizeWidth: Math.max(1, Math.floor(width * scale)),
        resizeHeight: Math.max(1, Math.floor(height * scale)),
        resizeQuality: 'high',
        premultiplyAlpha: 'premultiply',
      });
      whole.close();
      return scaled;
    },
  };
}
