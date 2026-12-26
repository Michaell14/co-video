import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_TEXT, makeClip, type Clip, type Keyframe, type TextProps } from '@tandem/core';
import {
  captionEdge,
  fitsIn,
  letterShare,
  placeTitles,
  presetText,
  regrow,
  seenWidth,
  titleSeen,
  typed,
  type FrameShape,
} from '../src/titles';
import { fakeType } from './fake-type';

const WIDE: FrameShape = { width: 1920, height: 1080 };
const TALL: FrameShape = { width: 1080, height: 1920 };
const SQUARE: FrameShape = { width: 1080, height: 1080 };
const POST: FrameShape = { width: 1080, height: 1350 };

const text = (more: Partial<TextProps> = {}): TextProps => ({ ...DEFAULT_TEXT, letterSpacing: 0, ...more });
const title = (more: Partial<TextProps> = {}, clip: Partial<Clip> = {}): Clip =>
  makeClip('text', 'v1', { start: 0, duration: 90, ...clip, text: text(more) });
const key = (t: number, v: number): Keyframe => ({ t, v, e: 'linear' });

// In these tests a character is half as wide as the size of the title (see fake-type.ts).
beforeAll(fakeType);

describe('the size of letters in a frame', () => {
  it('is less only where the frame is taller than wide', () => {
    expect([WIDE, { width: 2560, height: 1080 }, SQUARE].map(letterShare)).toEqual([1, 1, 1]);
    expect(letterShare(POST)).toBeCloseTo(0.9);
    expect(letterShare(TALL)).toBeCloseTo(0.78, 2);
  });

  it('is what a preset has in a wide frame, and small enough for its words elsewhere', () => {
    const short = text({ content: 'Your title', size: 0.12 });
    expect(presetText(short, WIDE)).toEqual(short);
    expect(presetText(short, TALL).size).toBe(0.093);
    // Twelve letters are at 0.093 of 1920 pixels 1071 pixels wide, and 86 % of the frame are 928.
    const longer = presetText({ ...short, content: 'Your title 2' }, TALL);
    expect(longer.size).toBe(0.08);
    expect(seenWidth(longer, TALL)).toBeLessThanOrEqual(0.86);
    // Text that is wrapped has its width already.
    expect(presetText({ ...short, content: 'A line far too long for this', boxWidth: 0.8 }, TALL).size).toBe(
      0.093,
    );
  });

  it('counts the box and the outline that are seen around the letters', () => {
    const plain = seenWidth(text({ content: 'Name', size: 0.1 }), WIDE);
    const bg = { ...DEFAULT_TEXT.bg, enabled: true, padX: 0.5 };
    expect(seenWidth(text({ content: 'Name', size: 0.1, bg }), WIDE) - plain).toBeCloseTo(108 / 1920);
    const stroke = { ...DEFAULT_TEXT.stroke, enabled: true, width: 0.1 };
    expect(seenWidth(text({ content: 'Name', size: 0.1, stroke }), WIDE) - plain).toBeCloseTo(21.6 / 1920);
  });
});

describe('typing past the edge of the frame', () => {
  // At 0.1 a character takes 54 of 1920 pixels: 32 of them are 90 %, and 33 more than 92 %.
  const words = (n: number): string => 'x'.repeat(n);

  it('wraps the title from then on, and leaves it alone before', () => {
    const clip = title({ content: words(30), size: 0.1 });
    expect(typed(clip, words(32), WIDE)).toEqual({ content: words(32) });
    expect(typed(clip, words(33), WIDE)).toEqual({ content: words(33), boxWidth: 0.86 });
  });

  it('gives a title that stands to a side only the room it has there, and one made larger less', () => {
    const aside = title({ content: 'x', size: 0.1 }, { x: 0.2 });
    expect(typed(aside, words(30), WIDE).boxWidth).toBeCloseTo(0.52);
    const larger = title({ content: 'x', size: 0.1 }, { scaleX: 2, scaleY: 2 });
    expect(typed(larger, words(30), WIDE).boxWidth).toBeCloseTo(0.46);
  });

  it('is left as it is typed when it was over the edge before, is wrapped already, or is moved by keyframes', () => {
    const more = words(60);
    for (const clip of [
      title({ content: words(40), size: 0.1 }),
      title({ content: 'x', size: 0.1, boxWidth: 0.3 }),
      title({ content: 'x', size: 0.1 }, { keyframes: { x: [key(0, -1), key(10, 0)] } }),
      title({ content: 'x', size: 0.1 }, { x: 0.45 }),
    ])
      expect(typed(clip, more, WIDE)).toEqual({ content: more });
  });
});

describe('a title that grows upwards', () => {
  const two = { content: 'one\ntwo', size: 0.1, lineHeight: 1 };

  it('has the lower edge of its last line where it stands', () => {
    const seen = titleSeen(title({ ...two, grow: 'up' }, { y: 0.3 }), WIDE, 45);
    expect(seen.y1).toBeCloseTo(0.8);
    expect(seen.y0).toBeCloseTo(0.6);
    // Also where it is made larger around another point than its middle.
    const around = title({ ...two, grow: 'up' }, { y: 0.3, anchorY: 0.2, scaleX: 1.5, scaleY: 1.5 });
    expect(titleSeen(around, WIDE, 45).y1).toBeCloseTo(0.8);
    const middle = titleSeen(title(two, { y: 0.3 }), WIDE, 45);
    expect([middle.y0, middle.y1].map((y) => Math.round(y * 1000))).toEqual([700, 900]);
  });

  it('stays where it is seen when that is turned on or off, with every keyframe of its height', () => {
    const clip = title(two, {
      y: 0.1,
      scaleX: 1.5,
      scaleY: 1.5,
      keyframes: { y: [key(0, 0.3), key(60, -0.1)] },
    });
    const patch = regrow(clip, 'up', WIDE);
    const up = { ...clip, ...patch };
    expect(up.text!.grow).toBe('up');
    // Two lines of a tenth, half as large again: the edge is 0.15 below the middle.
    expect(up.y).toBeCloseTo(0.25);
    expect(up.keyframes.y.map((k) => k.v)).toEqual([expect.closeTo(0.45), expect.closeTo(0.05)]);
    for (const at of [0, 30, 60])
      expect(titleSeen(up, WIDE, at).y0).toBeCloseTo(titleSeen(clip, WIDE, at).y0);
    const back = { ...up, ...regrow(up, 'middle', WIDE) };
    expect(back.y).toBeCloseTo(0.1);
    expect(back.keyframes.y.map((k) => k.v)).toEqual([expect.closeTo(0.3), expect.closeTo(-0.1)]);
  });

  it('is not written again when it is that way already, and is nothing for other clips', () => {
    expect(regrow(title(two), 'middle', WIDE)).toEqual({});
    expect(regrow(makeClip('shape', 'v1', { start: 0, duration: 9 }), 'up', WIDE)).toEqual({});
  });
});

describe('titles in a frame of another shape', () => {
  const place = (clips: Clip[], to: FrameShape, from = WIDE) =>
    placeTitles(
      clips.map((clip) => ({ clip, from })),
      to,
    );
  const after = (clip: Clip, to: FrameShape): Clip => {
    const { size, x, y } = place([clip], to).get(clip.id)!;
    return { ...clip, x, y, text: { ...clip.text!, size } };
  };

  it('are left alone when they are inside anyway, and never made larger', () => {
    const small = title({ content: 'Hello', size: 0.06 }, { y: 0.1 });
    for (const to of [TALL, SQUARE, POST, { width: 2560, height: 1080 }])
      expect(place([small], to).get(small.id)).toEqual({ size: 0.06, x: 0, y: 0.1 });
  });

  it('become smaller until they fit, and are moved in from the edge', () => {
    const long = title({ content: 'A weekend by the sea', size: 0.12 });
    const fitted = after(long, TALL);
    expect(fitted.text!.size).toBeLessThan(0.06);
    expect(fitsIn(long, TALL)).toBe(false);
    expect(fitsIn(fitted, TALL)).toBe(true);
    const aside = title({ content: 'Name', size: 0.05 }, { x: -0.45 });
    const inside = after(aside, TALL);
    expect(titleSeen(inside, TALL, 45).x0).toBeCloseTo(0.04, 2);
  });

  it('that were over the edge before were meant to be, and are not touched', () => {
    const over = title({ content: 'A very long line that leaves the frame', size: 0.2 });
    expect(fitsIn(over, WIDE)).toBe(false);
    expect(place([over], TALL).get(over.id)).toEqual({ size: 0.2, x: 0, y: 0 });
  });

  it('keep one size among those of a track that look alike', () => {
    const short = title({ content: 'Yes', size: 0.09 });
    const long = title({ content: 'A longer line than that', size: 0.09 });
    const other = title({ content: 'No', size: 0.09, font: 'Anton' });
    const placed = place([short, long, other], TALL);
    expect(placed.get(short.id)!.size).toBe(placed.get(long.id)!.size);
    expect(placed.get(short.id)!.size).toBeLessThan(0.09);
    expect(placed.get(other.id)!.size).toBe(0.09);
  });

  it('are not moved along an axis that keyframes move them on', () => {
    const clip = title(
      { content: 'Name', size: 0.05 },
      { y: 0.3, x: -0.45, keyframes: { x: [key(0, -1), key(30, -0.45)] } },
    );
    const { x, y } = place([clip], TALL).get(clip.id)!;
    expect([x, y]).toEqual([-0.45, 0.3]);
    expect(place([{ ...clip, keyframes: {} }], TALL).get(clip.id)!.x).toBeGreaterThan(-0.4);
  });

  it('that take more lines than before get the smaller letters of the new frame', () => {
    // Thirty letters at a twentieth are one line of 0.42 in the wide frame, and two in the tall one.
    const said = title({ content: 'Nobody has said that to me yet', size: 0.05, boxWidth: 0.8 });
    expect([WIDE, TALL].map((s) => titleSeen(said, s, 45).lines)).toEqual([1, 2]);
    expect(fitsIn(said, TALL)).toBe(true);
    expect(place([said], TALL).get(said.id)!.size).toBe(0.039);
    // Letters are as large in a square frame as in a wide one, so there it is only wrapped.
    const long = title({
      content: 'Nobody has said that to me yet, and now it is too late',
      size: 0.05,
      boxWidth: 0.8,
    });
    expect([WIDE, SQUARE].map((s) => titleSeen(long, s, 45).lines)).toEqual([1, 2]);
    expect(place([long], SQUARE).get(long.id)!.size).toBe(0.05);
    // Also where a line of it goes nearly from edge to edge.
    const broad = title({ content: `${'m'.repeat(38)} ${'m'.repeat(30)}`, size: 0.05, boxWidth: 1 });
    expect([WIDE, SQUARE].map((s) => titleSeen(broad, s, 45).lines)).toEqual([1, 2]);
    expect(place([broad], SQUARE).get(broad.id)!.size).toBe(0.05);
  });

  it('go to the safe edge of the new frame when they stood on that of the old one', () => {
    const caption = title({ content: 'Said', size: 0.05, grow: 'up' }, { y: captionEdge(WIDE) });
    expect(place([caption], TALL).get(caption.id)!.y).toBe(captionEdge(TALL));
    const elsewhere = { ...caption, y: 0.41 };
    expect(place([elsewhere], TALL).get(caption.id)!.y).toBe(0.41);
    // One that does not grow stands where somebody has put it.
    const middle = title({ content: 'Said', size: 0.05 }, { y: captionEdge(WIDE) });
    expect(place([middle], TALL).get(middle.id)!.y).toBe(captionEdge(WIDE));
  });

  it('keep to what a preset may take of the width, unless they took more before', () => {
    // Ten letters at a tenth take 28 % of the wide frame and 89 % of the tall one: inside, but only just.
    const head = title({ content: 'Your title', size: 0.1 });
    expect(place([head], TALL).get(head.id)!.size).toBe(0.078);
    // Eighteen take 90 % of a square one.
    const full = title({ content: 'eighteen letters..', size: 0.1 });
    expect(place([full], { width: 1080, height: 1081 }, SQUARE).get(full.id)!.size).toBe(0.1);
  });
});
