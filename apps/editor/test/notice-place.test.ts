import { describe, expect, it } from 'vitest';
import { placeNotices, type Box, type NoticePlace } from '../src/ui/layers';
import { panMark, panPlace } from '../src/features/audio/pan';

const LAPTOP = { width: 1366, height: 650 };
const PHONE = { width: 390, height: 664 };
/** A dialog as the page centres it, `width` by `height`. */
const dialog = (window: { width: number; height: number }, width: number, height: number): Box => ({
  left: (window.width - width) / 2,
  top: (window.height - height) / 2,
  width,
  height,
});

/** The rectangle the notices then have, once a dialog has made the room it is asked for. */
function put(size: { width: number; height: number }, window: typeof LAPTOP, at: NoticePlace): Box {
  const width = Math.min(size.width, at.maxWidth ?? Infinity);
  const top = at.top ?? window.height - at.bottom! - size.height;
  return { left: at.centre - width / 2, top, width, height: size.height };
}
const apart = (a: Box, b: Box): boolean =>
  a.left + a.width <= b.left ||
  b.left + b.width <= a.left ||
  a.top + a.height <= b.top ||
  b.top + b.height <= a.top;

describe('where passing notices go', () => {
  const one = { width: 300, height: 36 };

  it('is the middle of the lower edge while nothing is there', () => {
    expect(placeNotices(one, LAPTOP, [])).toEqual({ centre: 683, bottom: 20 });
  });

  it('stays there under a dialog that leaves the room for it', () => {
    const at = placeNotices(one, LAPTOP, [dialog(LAPTOP, 520, 300)]);
    expect(at).toEqual({ centre: 683, bottom: 20 });
  });

  it('is beside a dialog that is nearly as high as the window', () => {
    const box = dialog(LAPTOP, 760, 600);
    const at = placeNotices(one, LAPTOP, [box]);
    expect(at.takes).toBeUndefined();
    expect(at.maxWidth).toBe((LAPTOP.width - 760) / 2 - 16);
    const room = put({ ...one, width: 560 }, LAPTOP, at);
    expect(apart(room, box)).toBe(true);
    expect(room.left + room.width).toBeLessThanOrEqual(LAPTOP.width);
  });

  it('is on the wider side of what stands in a corner', () => {
    const report: Box = { left: 950, top: 400, width: 400, height: 234 };
    const at = placeNotices({ width: 560, height: 80 }, LAPTOP, [report]);
    expect(at.centre).toBe(475);
    expect(apart(put({ width: 560, height: 80 }, LAPTOP, at), report)).toBe(true);
  });

  it('is above what takes the whole width at the lower edge', () => {
    const report: Box = { left: 16, top: 480, width: 358, height: 168 };
    const at = placeNotices(one, PHONE, [report]);
    expect(at).toEqual({ centre: 195, bottom: PHONE.height - 480 + 8 });
    expect(apart(put(one, PHONE, at), report)).toBe(true);
  });

  it('is above the tabs of a phone, and above the transport where that stands on them', () => {
    const tabs: Box = { left: 0, top: PHONE.height - 54, width: PHONE.width, height: 54 };
    const transport = (top: number): Box => ({ left: 0, top, width: PHONE.width, height: 52 });
    expect(placeNotices(one, PHONE, [transport(267), tabs])).toEqual({ centre: 195, bottom: 54 + 8 });
    // With the panel folded away the two are one under the other.
    expect(placeNotices(one, PHONE, [transport(PHONE.height - 106), tabs])).toEqual({
      centre: 195,
      bottom: 106 + 8,
    });
  });

  it('has room made for it above a dialog that fills a phone', () => {
    const at = placeNotices({ width: 350, height: 52 }, PHONE, [dialog(PHONE, 342, 616)]);
    expect(at).toEqual({ centre: 195, top: 8, takes: 68 });
  });
});

describe('where a sound stands', () => {
  it('is a mark beside the slider and words for who cannot see it', () => {
    const at = [0, 0.004, -0.3, 0.05, 1];
    expect(at.map(panMark)).toEqual(['C', 'C', 'L30', 'R5', 'R100']);
    expect(at.map(panPlace)).toEqual(['Centre', 'Centre', '30 left', '5 right', '100 right']);
  });
});
