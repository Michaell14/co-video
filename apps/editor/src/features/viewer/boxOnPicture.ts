/**
 * A box that lies on the picture of a clip: a mask, or anything else that is told by its middle, its size
 * and its turn as shares of that picture. Where it is seen in the film, and what becomes of it when a
 * grip of it is dragged. Everything is reckoned in pixels of the picture as it is laid out, because there
 * a turned box has right angles, however the clip itself is stretched, turned or mirrored.
 */
import { layerPoint, type LayerBox } from '@tandem/engine';

type Point = [number, number];

export interface PictureBox {
  /** Its middle, as shares of the picture from its left and its top. */
  x: number;
  y: number;
  /** Its width and its height, as shares of those of the picture. */
  w: number;
  h: number;
  /** In degrees, clockwise. */
  turn: number;
}

/** What it is pulled by: -1 is the left or the upper side, 1 the right or the lower one, 0 neither. */
export interface Grip {
  x: -1 | 0 | 1;
  y: -1 | 0 | 1;
}

/** The corners, in the order they are drawn, and the middles of the sides. */
export const CORNER_GRIPS: readonly Grip[] = [
  { x: -1, y: -1 },
  { x: 1, y: -1 },
  { x: 1, y: 1 },
  { x: -1, y: 1 },
];
export const SIDE_GRIPS: readonly Grip[] = [
  { x: 0, y: -1 },
  { x: 1, y: 0 },
  { x: 0, y: 1 },
  { x: -1, y: 0 },
];

/** The smallest and the largest a side can be, as a share of the picture. */
export const SMALLEST = 0.02;
export const LARGEST = 2;
export type Sides = readonly [smallest: number, largest: number];
const SIDES: Sides = [SMALLEST, LARGEST];

const DEG = Math.PI / 180;

const turned = ([x, y]: Point, degrees: number): Point => {
  const c = Math.cos(degrees * DEG);
  const s = Math.sin(degrees * DEG);
  return [c * x - s * y, s * x + c * y];
};

/** A point of the film in pixels of the picture, from its upper left corner. Null for a picture without extent. */
export function onPicture(picture: LayerBox, [x, y]: Point): Point | null {
  if (!picture.sx || !picture.sy || !picture.boxW || !picture.boxH) return null;
  const c = Math.cos(picture.rotation);
  const s = Math.sin(picture.rotation);
  const dx = x - picture.px;
  const dy = y - picture.py;
  return [
    (c * dx + s * dy) / picture.sx + picture.anchorX * picture.boxW,
    (c * dy - s * dx) / picture.sy + picture.anchorY * picture.boxH,
  ];
}

/** Where a point of the box is seen in the film. It is told from the middle of the box, along its own sides. */
export function inFilm(picture: LayerBox, box: PictureBox, along: Point): Point {
  const [x, y] = turned(along, box.turn);
  return layerPoint(picture, box.x + x / picture.boxW, box.y + y / picture.boxH);
}

/** Half of its width and of its height, in pixels of the picture. */
const halves = (picture: LayerBox, box: PictureBox): Point => [
  (box.w * picture.boxW) / 2,
  (box.h * picture.boxH) / 2,
];

/** Where a grip is seen in the film. */
export function gripAt(picture: LayerBox, box: PictureBox, grip: Grip): Point {
  const [w, h] = halves(picture, box);
  return inFilm(picture, box, [grip.x * w, grip.y * h]);
}

/** How many straight pieces a quarter of a round line is drawn with. */
const PIECES = 12;

/** The line around it as it is seen in the film: an ellipse, or a rectangle with corners as round as `radius`. */
export function lineAround(
  picture: LayerBox,
  box: PictureBox,
  shape: 'rect' | 'ellipse',
  radius = 0,
): Point[] {
  const [w, h] = halves(picture, box);
  const round: Point = shape === 'ellipse' ? [w, h] : [radius * Math.min(w, h), radius * Math.min(w, h)];
  const line: Point[] = [];
  CORNER_GRIPS.forEach(({ x, y }, corner) => {
    const pieces = round[0] > 0 && round[1] > 0 ? PIECES : 0;
    for (let i = 0; i <= pieces; i++) {
      // The first corner is the upper left one, which begins on the left side and ends on the upper one.
      const angle = Math.PI + (corner + (pieces ? i / pieces : 0)) * (Math.PI / 2);
      line.push(
        inFilm(picture, box, [
          x * (w - round[0]) + (pieces ? Math.cos(angle) * round[0] : 0),
          y * (h - round[1]) + (pieces ? Math.sin(angle) * round[1] : 0),
        ]),
      );
    }
  });
  return line;
}

const within = (v: number, low: number, high: number): number => Math.min(Math.max(v, low), high);

/** `from` moved by so many pixels of the picture. Its middle stays on the picture, or no further off than it was. */
export function movedBy(picture: LayerBox, from: PictureBox, [dx, dy]: Point): PictureBox {
  return {
    ...from,
    x: within(from.x + dx / picture.boxW, Math.min(0, from.x), Math.max(1, from.x)),
    y: within(from.y + dy / picture.boxH, Math.min(0, from.y), Math.max(1, from.y)),
  };
}

export interface Pull {
  /** Its shape stays: both sides grow alike. Only a corner can do that. */
  keep?: boolean;
  /** Its middle stays, and the side across goes the other way. */
  middle?: boolean;
  /** How small and how large its sides can be. */
  sides?: Sides;
}

/** `from` with a grip pulled by so many pixels of the picture. What lies across from the grip stays. */
export function pulledBy(
  picture: LayerBox,
  from: PictureBox,
  grip: Grip,
  by: Point,
  { keep, middle, sides = SIDES }: Pull = {},
): PictureBox {
  const [smallest, largest] = sides;
  const [dx, dy] = turned(by, -from.turn);
  const [w, h] = [from.w * picture.boxW, from.h * picture.boxH];
  const twice = middle ? 2 : 1;
  const side = (now: number, more: number, whole: number): number =>
    within(now + more * twice, smallest * whole, largest * whole);
  let wide = side(w, grip.x * dx, picture.boxW);
  let high = side(h, grip.y * dy, picture.boxH);
  if (keep && grip.x && grip.y) {
    const least = Math.max((smallest * picture.boxW) / w, (smallest * picture.boxH) / h);
    const most = Math.min((largest * picture.boxW) / w, (largest * picture.boxH) / h);
    const k = within(Math.max(wide / w, high / h), least, most);
    [wide, high] = [w * k, h * k];
  }
  const [x, y] = middle ? [0, 0] : turned([(grip.x * (wide - w)) / 2, (grip.y * (high - h)) / 2], from.turn);
  return {
    ...from,
    x: from.x + x / picture.boxW,
    y: from.y + y / picture.boxH,
    w: wide / picture.boxW,
    h: high / picture.boxH,
  };
}

/** `from` larger or smaller around its middle. */
export function sizedBy(from: PictureBox, k: number, [smallest, largest]: Sides = SIDES): PictureBox {
  const most = Math.min(largest / from.w, largest / from.h);
  const least = Math.max(smallest / from.w, smallest / from.h);
  const by = within(k, Math.min(1, least), Math.max(1, most));
  return { ...from, w: from.w * by, h: from.h * by };
}

/** The angle at which a point of the picture is seen from the middle of the box, in radians. */
export const angleOf = (picture: LayerBox, box: PictureBox, [x, y]: Point): number =>
  Math.atan2(y - box.y * picture.boxH, x - box.x * picture.boxW);

const percent = (v: number): string => `${Math.round(v * 100)} %`;

/** Where it is and how large, read out. */
export const boxInWords = ({ x, y, w, h, turn }: PictureBox): string =>
  `Middle ${percent(x)} from the left and ${percent(y)} from the top, ${percent(w)} wide and ${percent(h)} high` +
  (Math.round(turn) ? `, turned by ${Math.round(turn)}°` : '');
