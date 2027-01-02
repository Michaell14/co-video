import { describe, expect, it } from 'vitest';
import {
  arrives,
  isAt,
  movedTo,
  NO_PICTURE_HERE,
  NOT_ON_IT,
  placeInWords,
  pulled,
  sized,
  timesOf,
  zoomNow,
} from '../src/state/zoomFrame';
import { accessNotice } from '../src/state/access';
import { zoomBackIn, zoomToIn } from '../src/state/zooms';
import { clip, LOCKED, stage, track } from './watch-stage';

const HALF = { x: 0.5, y: 0.5, size: 0.5 };

const film = (role?: 'viewer') =>
  stage(
    [track('v1', 0), track('v2', 1), track('v3', 2, { locked: true })],
    [
      clip('one', 'v1', 0, 100),
      clip('two', 'v1', 100, 200),
      clip('title', 'v2', 0, 60, { type: 'text' }),
      clip('kept', 'v3', 300, 400),
    ],
    role,
  );

describe('what the button over the picture stands for', () => {
  it('is the way in, and where the picture is zoomed in the way back', () => {
    const s = film();
    const at = (frame: number) => zoomNow(s.p, [], frame, s.getMeta());
    expect(at(10)).toEqual({ id: 'one', next: 'in', why: null });
    zoomToIn(s, 'one', 10, HALF);
    expect([at(10).next, at(11).next, at(60).next]).toEqual(['in', 'back', 'back']);
    zoomBackIn(s, 'one', 60);
    expect([at(60).next, at(90).next]).toEqual(['back', 'in']);
  });

  it('is off, and says why', () => {
    const s = film();
    const why = (selection: string[], frame: number) => zoomNow(s.p, selection, frame, s.getMeta()).why;
    expect(why([], 250)).toBe(NO_PICTURE_HERE);
    expect(why(['title'], 250)).toBe(NO_PICTURE_HERE);
    // The clip that is selected is meant, and nobody would see what becomes of it.
    expect(why(['two'], 10)).toBe(NOT_ON_IT);
    expect(why([], 310)).toBe(LOCKED);
    const seen = film('viewer');
    expect(zoomNow(seen.p, [], 10, seen.getMeta()).why).toBe(accessNotice('viewer'));
  });

  it('knows when a zoom has arrived', () => {
    const s = film();
    zoomToIn(s, 'two', 120, HALF);
    expect(arrives(s.p.clips.two, 120)).toBe(138);
    // Nothing comes after it but the end of the clip.
    expect(arrives(s.p.clips.two, 150)).toBe(199);
    expect([isAt(s.p.clips.two, 99), isAt(s.p.clips.two, 100), isAt(s.p.clips.two, 200)]).toEqual([
      false,
      true,
      false,
    ]);
    expect(isAt(undefined, 0)).toBe(false);
  });
});

describe('the frame', () => {
  it('never leaves the film', () => {
    expect(movedTo(HALF, 0, 0.9)).toEqual({ x: 0.25, y: 0.75, size: 0.5 });
    expect(sized({ x: 0.1, y: 0.5, size: 0.2 }, 0.6)).toEqual({ x: 0.3, y: 0.5, size: 0.6 });
    expect(sized(HALF, 3)).toEqual({ x: 0.5, y: 0.5, size: 1 });
    expect(sized(HALF, 0).size).toBe(0.05);
  });

  it('keeps its shape and the corner across when one is pulled', () => {
    const p = pulled(HALF, { x: 1, y: 1 }, 0.55, 0.45);
    // The corner at 0.25, 0.25 stays, and the wider of the two ways counts.
    expect([p.x - p.size / 2, p.y - p.size / 2]).toEqual([0.25, 0.25].map((v) => expect.closeTo(v)));
    expect(p.size).toBeCloseTo(0.3);
    const up = pulled({ x: 0.3, y: 0.4, size: 0.2 }, { x: -1, y: -1 }, -1, -1);
    expect(up.size).toBeCloseTo(0.4);
    expect(up.x - up.size / 2).toBeCloseTo(0);
    expect(up.y + up.size / 2).toBeCloseTo(0.5);
    // Past the corner across it is as small as it can be, and does not turn over.
    expect(pulled(HALF, { x: 1, y: 1 }, 0, 0).size).toBe(0.05);
  });

  it('says where it is', () => {
    expect([timesOf(0.5), timesOf(0.4), timesOf(0.3)]).toEqual(['2×', '2.5×', '3.3×']);
    expect(placeInWords({ x: 0.25, y: 0.754, size: 0.5 })).toBe(
      '2 times as large, middle 25 % from the left and 75 % from the top',
    );
  });
});
