/**
 * The titles and shapes the library offers, and what each becomes in a frame of a given shape. The
 * tiles, the palette and whatever else puts one on the timeline ask here, so that a title is the
 * same one whichever way it came.
 */
import type { CSSProperties } from 'react';
import { DEFAULT_TEXT, type Clip, type ShapeKind, type ShapeProps, type TextProps } from '@tandem/core';
import { captionEdge, isTall, presetText, type FrameShape } from '@tandem/engine';

export interface TextPreset {
  name: string;
  /** What its tile says, and how. */
  sample: string;
  style: CSSProperties;
  text: Partial<TextProps>;
  /** Where it stands in a wide frame, as a clip's `y`; in the middle without one. */
  y?: number;
  /** Beside the picture in the lower part of the frame, or on the edge captions stand on. */
  stands?: 'low' | 'edge';
}

export const TEXT_PRESETS: readonly TextPreset[] = [
  {
    name: 'Title',
    sample: 'Title',
    style: { fontWeight: 800, fontSize: 22, letterSpacing: '-0.03em' },
    text: { content: 'Your title', size: 0.12, weight: 800, letterSpacing: -0.02 },
  },
  {
    name: 'Subtitle',
    sample: 'Subtitle',
    style: { fontWeight: 500, fontSize: 15 },
    text: { content: 'A line of supporting text', size: 0.055, weight: 500 },
    y: 0.12,
  },
  {
    name: 'Lower third',
    sample: 'Name here',
    style: {
      fontWeight: 700,
      fontSize: 13,
      background: '#c6f84f',
      color: '#0c0f04',
      padding: '2px 8px',
      borderRadius: 4,
    },
    text: {
      content: 'Name Surname',
      size: 0.045,
      weight: 700,
      color: '#0c0f04',
      align: 'left',
      bg: { enabled: true, color: '#c6f84f', opacity: 1, padX: 0.5, padY: 0.25, radius: 0.18 },
    },
    y: 0.34,
    stands: 'low',
  },
  {
    name: 'Caption',
    sample: 'Caption text',
    style: {
      fontWeight: 600,
      fontSize: 12,
      background: 'rgba(0,0,0,.7)',
      padding: '2px 8px',
      borderRadius: 4,
    },
    text: {
      content: 'Captions go here',
      size: 0.045,
      weight: 600,
      boxWidth: 0.8,
      bg: { enabled: true, color: '#000000', opacity: 0.65, padX: 0.4, padY: 0.2, radius: 0.2 },
    },
    y: 0.38,
    stands: 'edge',
  },
  {
    name: 'Outline',
    sample: 'OUTLINE',
    style: {
      fontFamily: 'Anton',
      fontSize: 22,
      color: 'transparent',
      WebkitTextStroke: '1px #fff',
      letterSpacing: '0.04em',
    },
    text: {
      content: 'OUTLINE',
      font: 'Anton',
      size: 0.16,
      weight: 400,
      color: '#00000000',
      stroke: { enabled: true, color: '#ffffff', width: 0.03 },
      letterSpacing: 0.03,
    },
  },
  {
    name: 'Bold impact',
    sample: 'IMPACT',
    style: { fontFamily: 'Bebas Neue', fontSize: 26, letterSpacing: '0.05em' },
    text: {
      content: 'BIG NEWS',
      font: 'Bebas Neue',
      size: 0.2,
      weight: 400,
      letterSpacing: 0.04,
      shadow: { enabled: true, color: '#000000', blur: 0.2, x: 0, y: 0.06, opacity: 0.5 },
    },
  },
  {
    name: 'Gradient',
    sample: 'Gradient',
    style: {
      fontWeight: 800,
      fontSize: 20,
      background: 'linear-gradient(90deg,#c6f84f,#8b7cff)',
      WebkitBackgroundClip: 'text',
      color: 'transparent',
    },
    text: {
      content: 'Gradient',
      size: 0.13,
      weight: 800,
      gradient: { enabled: true, from: '#c6f84f', to: '#8b7cff', angle: 0 },
    },
  },
  {
    name: 'Elegant serif',
    sample: 'Elegant',
    style: { fontFamily: 'Playfair Display Variable', fontStyle: 'italic', fontSize: 21 },
    text: {
      content: 'An elegant line',
      font: 'Playfair Display Variable',
      italic: true,
      size: 0.1,
      weight: 500,
    },
  },
  {
    name: 'Handwritten',
    sample: 'Handwritten',
    style: { fontFamily: 'Caveat Variable', fontSize: 23, fontWeight: 600 },
    text: { content: 'by hand', font: 'Caveat Variable', size: 0.14, weight: 600 },
  },
  {
    name: 'Typewriter',
    sample: 'typing…',
    style: { fontFamily: 'JetBrains Mono Variable', fontSize: 14 },
    text: {
      content: 'Typing this out…',
      font: 'JetBrains Mono Variable',
      size: 0.06,
      weight: 500,
      animIn: { type: 'typewriter', duration: 45 },
    },
  },
];

export interface ShapeTile {
  kind: ShapeKind;
  label: string;
  /** Its outline on a field of 24 × 24. */
  path: string;
}

export const SHAPES: readonly ShapeTile[] = [
  { kind: 'rect', label: 'Rectangle', path: 'M4 6h16v12H4z' },
  { kind: 'ellipse', label: 'Ellipse', path: 'M12 5a8 7 0 1 0 0 14 8 7 0 0 0 0-14z' },
  { kind: 'triangle', label: 'Triangle', path: 'M12 4l9 16H3z' },
  {
    kind: 'star',
    label: 'Star',
    path: 'M12 3l2.6 5.800 6.400.600-4.800 4.300 1.400 6.300L12 16.800 6.400 20l1.400-6.300L3 9.400l6.400-.6z',
  },
  { kind: 'polygon', label: 'Polygon', path: 'M12 3l8.500 6.200-3.200 10H6.700L3.500 9.200z' },
  { kind: 'line', label: 'Line', path: 'M3 12h18' },
  { kind: 'arrow', label: 'Arrow', path: 'M3 12h17m-6-6 6 6-6 6' },
];

/** What fills the frame by itself, or works on whatever lies below it. */
export interface Generator {
  type: 'solid' | 'adjustment';
  name: string;
  description: string;
}

export const GENERATORS: readonly Generator[] = [
  { type: 'solid', name: 'Solid colour', description: 'A flat or gradient background' },
  { type: 'adjustment', name: 'Adjustment layer', description: 'Grade or add effects to everything below' },
];

/** A way in which captions come into the film: the command that has the same words. */
export interface CaptionWay {
  id: 'captions-from-text' | 'import-captions';
  name: string;
  description: string;
}

export const CAPTION_WAYS: readonly CaptionWay[] = [
  {
    id: 'captions-from-text',
    name: 'From a text…',
    description: 'Paste what is said, and it is laid under the voice',
  },
  { id: 'import-captions', name: 'From a file…', description: '.srt or .vtt, with the times it has' },
];

/** In a tall frame a title for the lower part stands above what phone apps lay over the picture. */
const LOW_IN_TALL = 0.24;

/**
 * The preset as it goes into a frame of this shape: `text` and `init` as `addTitle` takes them. Its
 * letters are smaller where the frame is taller than wide, and small enough for its words to be
 * inside; one for captions grows upwards from the edge they stand on. In a wide frame the others
 * are as they stand in the table.
 *
 * It measures, so its typeface has to be there: see `titleFonts` of the engine.
 */
export function titleFor(
  preset: TextPreset,
  frame: FrameShape,
): { text: Partial<TextProps>; init: Partial<Clip> } {
  const caption = preset.stands === 'edge';
  const { size } = presetText({ ...DEFAULT_TEXT, ...preset.text }, frame);
  const y = caption ? captionEdge(frame) : preset.stands === 'low' && isTall(frame) ? LOW_IN_TALL : preset.y;
  return {
    text: { ...preset.text, size, ...(caption && { grow: 'up' }) },
    init: y ? { y } : {},
  };
}

/** The size of a shape that is put into a frame: counted so that a star is as wide as it is high in any. */
export function shapeFor(kind: ShapeKind, frame: FrameShape): Partial<ShapeProps> {
  const short = Math.min(frame.width, frame.height);
  const share = (size: number, of: number): number => Math.round(((size * short) / of) * 1000) / 1000;
  if (kind === 'line' || kind === 'arrow')
    return {
      kind,
      w: 0.4,
      h: share(0.08, frame.height),
      strokeWidth: share(0.008, frame.height),
      stroke: '#ffffff',
    };
  if (kind === 'rect') return { kind, w: 0.4, h: share(0.3, frame.height) };
  return { kind, w: share(0.444, frame.width), h: share(0.444, frame.height) };
}
