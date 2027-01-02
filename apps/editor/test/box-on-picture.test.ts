import { describe, expect, it } from 'vitest';
import type { LayerBox } from '@tandem/engine';
import {
  angleOf,
  boxInWords,
  CORNER_GRIPS,
  gripAt,
  LARGEST,
  lineAround,
  movedBy,
  onPicture,
  pulledBy,
  SIDE_GRIPS,
  sizedBy,
  SMALLEST,
  type PictureBox,
} from '../src/features/viewer/boxOnPicture';

/** A picture of 800 × 400 in the middle of a film of 1000 × 1000, as it lies unless something is done to it. */
const PLAIN: LayerBox = {
  boxW: 800,
  boxH: 400,
  sx: 1,
  sy: 1,
  px: 500,
  py: 500,
  rotation: 0,
  anchorX: 0.5,
  anchorY: 0.5,
};
const ODD: LayerBox = { ...PLAIN, sx: -1.5, sy: 0.5, px: 420, py: 610, rotation: 0.6, anchorX: 0.2 };
const BOX: PictureBox = { x: 0.5, y: 0.5, w: 0.5, h: 0.5, turn: 0 };
const near = (values: number[]) => values.map((v) => expect.closeTo(v, 6));

describe('a box on a picture', () => {
  it('is seen where the picture lies', () => {
    expect(gripAt(PLAIN, BOX, { x: -1, y: -1 })).toEqual(near([300, 400]));
    expect(gripAt(PLAIN, BOX, { x: 1, y: 0 })).toEqual(near([700, 500]));
    // By a quarter turn the width stands upright, and it stays as many pixels long.
    expect(gripAt(PLAIN, { ...BOX, turn: 90 }, { x: 1, y: 0 })).toEqual(near([500, 700]));
  });

  it('finds the point of the picture that is under a point of the film, however the clip lies', () => {
    for (const picture of [PLAIN, ODD])
      for (const grip of [...CORNER_GRIPS, ...SIDE_GRIPS]) {
        const box = { ...BOX, x: 0.3, turn: 25 };
        const at = onPicture(picture, gripAt(picture, box, grip))!;
        const from = [at[0] - box.x * picture.boxW, at[1] - box.y * picture.boxH];
        const c = Math.cos((25 * Math.PI) / 180);
        const s = Math.sin((25 * Math.PI) / 180);
        expect([c * from[0] + s * from[1], c * from[1] - s * from[0]]).toEqual(
          near([grip.x * 200, grip.y * 100]),
        );
      }
    expect(onPicture({ ...PLAIN, sx: 0 }, [0, 0])).toBeNull();
  });

  it('is drawn as an ellipse, a rectangle, or one with round corners', () => {
    expect(lineAround(PLAIN, BOX, 'rect')).toHaveLength(4);
    const ellipse = lineAround(PLAIN, BOX, 'ellipse');
    for (const [x, y] of ellipse) expect(((x - 500) / 200) ** 2 + ((y - 500) / 100) ** 2).toBeCloseTo(1, 6);
    expect(ellipse[0]).toEqual(near([300, 500]));
    const round = lineAround(PLAIN, BOX, 'rect', 0.5);
    expect(round[0]).toEqual(near([300, 450]));
    expect(round).toContainEqual(near([350, 400]));
  });

  it('moves, and its middle stays on the picture', () => {
    expect(movedBy(PLAIN, BOX, [80, -40])).toMatchObject({
      x: expect.closeTo(0.6, 6),
      y: expect.closeTo(0.4, 6),
    });
    expect(movedBy(PLAIN, BOX, [8000, -8000])).toMatchObject({ x: 1, y: 0 });
    // One that somebody has put beside the picture does not jump back when it is touched.
    expect(movedBy(PLAIN, { ...BOX, x: -0.4 }, [0, 0]).x).toBe(-0.4);
  });

  it('is pulled by a corner or a side, and what lies across stays where it is, also when it is turned', () => {
    for (const box of [BOX, { ...BOX, turn: 40 }])
      for (const grip of [...CORNER_GRIPS, ...SIDE_GRIPS]) {
        const next = pulledBy(PLAIN, box, grip, [30, 20]);
        const across = { x: -grip.x, y: -grip.y } as typeof grip;
        expect(gripAt(PLAIN, next, across)).toEqual(near(gripAt(PLAIN, box, across)));
        if (!grip.x) expect(next.w).toBe(box.w);
        if (!grip.y) expect(next.h).toBe(box.h);
        // A corner goes along with the pointer.
        if (grip.x && grip.y) {
          const [x, y] = gripAt(PLAIN, box, grip);
          expect(gripAt(PLAIN, next, grip)).toEqual(near([x + 30, y + 20]));
        }
      }
  });

  it('keeps its shape or its middle where that is asked for, and its size within bounds', () => {
    const corner = CORNER_GRIPS[2];
    const kept = pulledBy(PLAIN, BOX, corner, [100, 0], { keep: true });
    expect(kept.w / kept.h).toBeCloseTo(1, 6);
    expect(kept.w).toBeCloseTo(0.625, 6);
    const around = pulledBy(PLAIN, BOX, corner, [80, 40], { middle: true });
    expect(around).toMatchObject({ x: 0.5, y: 0.5, w: expect.closeTo(0.7, 6), h: expect.closeTo(0.7, 6) });
    expect(pulledBy(PLAIN, BOX, corner, [-9999, -9999])).toMatchObject({ w: SMALLEST, h: SMALLEST });
    expect(pulledBy(PLAIN, BOX, corner, [9999, 9999], { keep: true })).toMatchObject({
      w: LARGEST,
      h: LARGEST,
    });
    expect(sizedBy(BOX, 1.1)).toMatchObject({ x: 0.5, w: expect.closeTo(0.55, 6) });
    expect(sizedBy({ ...BOX, w: 1.99 }, 1.1).h).toBeCloseTo((0.5 * LARGEST) / 1.99, 6);
    expect(sizedBy({ ...BOX, w: SMALLEST }, 0.5).w).toBeCloseTo(SMALLEST, 6);
  });

  it('can have bounds of its own', () => {
    const corner = { x: 1, y: 1 } as const;
    expect(pulledBy(PLAIN, BOX, corner, [9999, 9999], { sides: [0.01, 1] })).toMatchObject({ w: 1, h: 1 });
    expect(pulledBy(PLAIN, BOX, corner, [-9999, -9999], { sides: [0.01, 1] })).toMatchObject({
      w: expect.closeTo(0.01, 6),
      h: expect.closeTo(0.01, 6),
    });
    expect(sizedBy({ ...BOX, w: 0.99 }, 1.1, [0.01, 1]).w).toBeCloseTo(1, 6);
  });

  it('is turned by the angle the pointer goes round its middle, and says where it is', () => {
    expect(angleOf(PLAIN, BOX, [400, 0])).toBeCloseTo(-Math.PI / 2, 6);
    expect(boxInWords(BOX)).toBe('Middle 50 % from the left and 50 % from the top, 50 % wide and 50 % high');
    expect(boxInWords({ ...BOX, turn: -12.3 })).toMatch(/, turned by -12°$/);
  });
});
