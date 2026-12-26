import { beforeAll, describe, expect, it } from 'vitest';
import { captionEdge } from '@tandem/engine';
import { fakeType } from '../../../packages/engine/test/fake-type';
import { shapeFor, SHAPES, TEXT_PRESETS, titleFor } from '../src/features/library/titles';

const WIDE = { width: 1920, height: 1080 };
const TALL = { width: 1080, height: 1920 };
const preset = (name: string) => TEXT_PRESETS.find((p) => p.name === name)!;

beforeAll(fakeType);

describe('a title of the library', () => {
  it('goes into a wide frame as it stands in the table, but for captions', () => {
    for (const p of TEXT_PRESETS) {
      const { text, init } = titleFor(p, WIDE);
      if (p.stands === 'edge') continue;
      expect(text, p.name).toEqual(p.text);
      expect(init, p.name).toEqual(p.y ? { y: p.y } : {});
    }
  });

  it('for captions grows upwards from the edge they stand on, in every frame', () => {
    const caption = preset('Caption');
    for (const frame of [WIDE, TALL]) {
      const { text, init } = titleFor(caption, frame);
      expect(text.grow).toBe('up');
      expect(init).toEqual({ y: captionEdge(frame) });
    }
    expect(titleFor(caption, WIDE).text.size).toBe(caption.text.size);
  });

  it('is smaller in a tall frame, and a name stands higher there', () => {
    for (const p of TEXT_PRESETS) expect(titleFor(p, TALL).text.size, p.name).toBeLessThan(p.text.size!);
    expect(titleFor(preset('Lower third'), TALL).init).toEqual({ y: 0.24 });
    expect(titleFor(preset('Subtitle'), TALL).init).toEqual({ y: 0.12 });
  });
});

describe('a shape of the library', () => {
  it('has in a wide frame the size it always had', () => {
    expect(shapeFor('rect', WIDE)).toEqual({ kind: 'rect', w: 0.4, h: 0.3 });
    expect(shapeFor('star', WIDE)).toEqual({ kind: 'star', w: 0.25, h: 0.444 });
    const line = { w: 0.4, h: 0.08, strokeWidth: 0.008, stroke: '#ffffff' };
    expect(shapeFor('arrow', WIDE)).toEqual({ kind: 'arrow', ...line });
  });

  it('is as wide as it is high in every frame when it is a round one', () => {
    for (const { width, height } of [
      WIDE,
      TALL,
      { width: 1080, height: 1080 },
      { width: 1080, height: 1350 },
    ])
      for (const { kind } of SHAPES) {
        if (['rect', 'line', 'arrow'].includes(kind)) continue;
        const { w, h } = shapeFor(kind, { width, height });
        expect(Math.abs(w! * width - h! * height), `${kind} in ${width}×${height}`).toBeLessThan(2);
      }
  });
});
