import { describe, expect, it } from 'vitest';
import {
  arrange,
  canBeWhole,
  FIT_PAD,
  GAP,
  gridOf,
  headerLimits,
  headerWidth,
  oldPanels,
  panelKey,
  readPanels,
  SMALL,
  splittersOf,
  standsOf,
  TOP_BAR,
  TRANSPORT,
  withoutSize,
  withSize,
  type Arrangement,
  type Panels,
  type Size,
  type Stands,
} from '../src/features/editor/arrange';
import type { Workspace } from '../src/state/ui';

const WIDE: Size = { width: 1920, height: 1080 };
const SQUARE: Size = { width: 1080, height: 1080 };
const UPRIGHT: Size = { width: 1080, height: 1920 };
const WORKSPACES: Workspace[] = ['edit', 'color', 'audio'];
const size = (text: string): Size => {
  const [width, height] = text.split('x').map(Number);
  return { width, height };
};

/** The picture as the viewer of an arrangement fits it. */
function picture(a: Arrangement, win: Size, film: Size): Size {
  const { stands, viewer, timeline } = a;
  if (stands === 'one' || stands === 'beside') throw new Error('Nothing is spent on gaps there.');
  const over = stands === 'stack';
  const w = (over ? win.width - 2 * GAP : viewer) - 2 * FIT_PAD;
  const free = win.height - TOP_BAR - GAP;
  const panel = over ? viewer : stands === 'tall' || stands === 'high' ? free : free - GAP - timeline;
  const scale = Math.min(w / film.width, (panel - TRANSPORT - 2 * FIT_PAD) / film.height);
  return { width: Math.round(film.width * scale), height: Math.round(film.height * scale) };
}

describe('the sizes a window gives its panels', () => {
  // Left, viewer, right / timeline, for Edit, Colour and Audio.
  const table: [film: Size, win: string, stands: Stands, ...cells: string[]][] = [
    [WIDE, '1024x600', 'three', '244 488 268 / 248', '220 380 400 / 248', '240 400 360 / 248'],
    [WIDE, '1280x593', 'three', '314 615 327 / 247', '277 501 478 / 247', '305 501 450 / 247'],
    [WIDE, '1366x650', 'three', '335 658 349 / 258', '298 536 508 / 258', '326 537 479 / 258'],
    [WIDE, '1440x900', 'three', '288 826 302 / 308', '220 796 400 / 308', '240 816 360 / 308'],
    [WIDE, '1920x1080', 'three', '387 1112 397 / 344', '289 1112 495 / 344', '317 1112 467 / 344'],
    [WIDE, '2560x1440', 'three', '451 1645 440 / 416', '343 1623 570 / 416', '371 1624 541 / 416'],
    [SQUARE, '1366x650', 'three', '335 658 349 / 258', '298 536 508 / 258', '326 537 479 / 258'],
    [SQUARE, '1920x1080', 'three', '475 981 440 / 344', '435 764 697 / 344', '464 763 669 / 344'],
    [UPRIGHT, '1024x600', 'tall', '330 340 330 / 248', '260 340 400 / 248', '277 340 383 / 248'],
    // The library has a ceiling of 480 px. What it leaves is the viewer's.
    [UPRIGHT, '1366x650', 'tall', '480 422 440 / 258', '421 340 581 / 258', '421 340 581 / 258'],
    [UPRIGHT, '1920x1080', 'tall', '480 976 440 / 344', '480 656 760 / 344', '480 656 760 / 344'],
    [WIDE, '911x433', 'two', '0 437 456 / 167', '0 437 456 / 167', '0 437 456 / 167'],
    [WIDE, '720x450', 'two', '0 342 360 / 170', '0 322 380 / 170', '0 342 360 / 170'],
    [UPRIGHT, '768x1024', 'two', '0 367 383 / 285', '0 367 383 / 285', '0 367 383 / 285'],
    // An upright film beside a low timeline has the whole height, and the panel and the timeline the rest.
    [UPRIGHT, '911x433', 'high', '0 300 593 / 167', '0 300 593 / 167', '0 300 593 / 167'],
    [WIDE, '683x325', 'beside', '0 363 320 / 0', '0 363 320 / 0', '0 363 320 / 0'],
  ];
  for (const [film, win, stands, ...cells] of table)
    it(`${win}, a film of ${film.width}x${film.height}`, () => {
      WORKSPACES.forEach((ws, i) => {
        const a = arrange(ws, size(win), film);
        expect(a.stands, ws).toBe(stands);
        expect(`${a.left} ${a.viewer} ${a.right} / ${a.timeline}`, ws).toBe(cells[i]);
      });
    });

  it('show the film large, which is what they are for', () => {
    const seen = (win: string, film: Size) => {
      const { width, height } = picture(arrange('edit', size(win), film), size(win), film);
      return `${width}x${height}`;
    };
    expect(seen('1366x650', WIDE)).toBe('480x270');
    expect(seen('1366x650', UPRIGHT)).toBe('300x534');
    expect(seen('1440x900', WIDE)).toBe('806x453');
    expect(seen('911x433', UPRIGHT)).toBe('178x317');
  });

  it('put the panel under a wide picture where the window is higher than wide, if that shows it larger', () => {
    const win = size('820x1100');
    const a = arrange('edit', win, WIDE);
    expect(a).toMatchObject({ form: 'two', stands: 'stack', viewer: 496, timeline: 300 });
    expect(picture(a, win, WIDE)).toEqual({ width: 768, height: 432 });
    // The mixer and the wheels need more of the height than the inspector does: the picture spares it.
    const under = (ws: Workspace, [w, h]: [number, number]) => {
      const b = arrange(ws, { width: w, height: h }, WIDE);
      return [
        h - TOP_BAR - 3 * GAP - b.viewer - b.timeline,
        picture(b, { width: w, height: h }, WIDE).height,
      ];
    };
    expect([under('edit', [820, 1100]), under('color', [820, 1100]), under('audio', [820, 1100])]).toEqual([
      [240, 432],
      [336, 336],
      [336, 336],
    ]);
    // So it is on a tablet whose browser keeps some of the height for itself.
    expect([under('color', [768, 950]), under('audio', [768, 950])]).toEqual([
      [336, 216],
      [336, 216],
    ]);
    // In a lower window it keeps this much of the height.
    expect(under('audio', [640, 840])[1]).toBeGreaterThanOrEqual(184);
    // Neither the workspace nor a splitter makes it jump.
    for (const ws of WORKSPACES) expect(arrange(ws, win, WIDE, { 'timeline-two': 600 }).stands).toBe('stack');
    // In a low window it would be smaller than beside the panel, and a square film gains nothing.
    expect(standsOf(size('640x760'), WIDE, false, true)).toBe('two');
    expect(standsOf(win, SQUARE, false, true)).toBe('two');
  });

  it('go by the film and the switch for the whole height', () => {
    const at = (win: string, film: Size, whole = true) => standsOf(size(win), film, false, whole);
    expect(at('1366x650', UPRIGHT)).toBe('tall');
    expect(at('1366x650', UPRIGHT, false)).toBe('three');
    expect(at('1366x650', { width: 1080, height: 1350 })).toBe('tall');
    expect(at('1366x650', SQUARE)).toBe('three');
    expect(at('911x433', UPRIGHT, false)).toBe('two');
    // The switch is offered where it does something.
    expect(canBeWhole(size('1366x650'), UPRIGHT, false)).toBe(true);
    expect(canBeWhole(size('1366x650'), WIDE, false)).toBe(false);
    expect(canBeWhole(size('390x664'), UPRIGHT, true)).toBe(false);
  });

  it('have room for one panel at a time in a very small window, and on a phone', () => {
    expect(standsOf(size('639x900'), WIDE, false, true)).toBe('one');
    expect(standsOf(size('1200x429'), WIDE, false, true)).toBe('beside');
    expect(standsOf(size('390x664'), WIDE, true, true)).toBe('one');
    expect(standsOf(size('844x390'), WIDE, true, true)).toBe('beside');
    // Upright, a picture gets no more than its share of the height.
    const win = size('390x664');
    expect(arrange('edit', win, UPRIGHT, {}, true).viewer).toBe(Math.round(0.42 * 664) + SMALL.transport);
    // A wide one goes from edge to edge on a phone, and has its frame around it on a computer.
    expect(arrange('edit', win, WIDE, {}, true).viewer).toBe(Math.round((390 * 9) / 16) + SMALL.transport);
    expect(arrange('edit', win, WIDE).viewer).toBe(
      Math.round(((390 - 2 * FIT_PAD) * 9) / 16) + 2 * FIT_PAD + SMALL.transport,
    );
  });

  it('stay where they are while a keyboard takes the lower half of the screen', () => {
    const [whole, left] = [size('390x664'), size('390x328')];
    expect(arrange('edit', left, WIDE, {}, true, true, whole).form).toBe('one');
    expect(arrange('edit', left, WIDE, {}, true).form).toBe('beside');
    // The picture gives way to what is being written, and goes where it would be a stamp.
    const high = (height: number) =>
      arrange('edit', { width: 390, height }, WIDE, {}, true, true, whole).viewer;
    expect(high(664)).toBe(Math.round((390 * 9) / 16) + SMALL.transport);
    expect(high(328)).toBe(328 - SMALL.bar.one - 148);
    expect(high(250)).toBe(0);
    expect(gridOf(arrange('edit', { width: 390, height: 250 }, WIDE, {}, true, true, whole))).toBe(
      '"r" minmax(0, 1fr) / minmax(0, 1fr)',
    );
  });
});

describe('sizes that were set by hand', () => {
  it('fit every window: the parts add up, and nothing gets less than its least', () => {
    const wrong: string[] = [];
    for (let width = 640; width <= 2600; width += 37)
      for (let height = 430; height <= 1500; height += 53)
        for (const film of [WIDE, SQUARE, UPRIGHT])
          for (const ws of WORKSPACES)
            for (const own of [undefined, 100, 250, 900, 4000]) {
              const win = { width, height };
              const stands = standsOf(win, film, false, true);
              const set: Record<string, number> = {};
              if (own) for (const s of splittersOf(stands)) set[panelKey(stands, ws, s)] = own;
              const a = arrange(ws, win, film, set);
              const over = stands === 'stack';
              const across = over ? width : a.left + a.viewer + a.right + (a.form === 'two' ? 3 : 4) * GAP;
              const least = picture(a, win, film);
              const fits =
                across === width &&
                (over || a.viewer >= 300) &&
                a.timeline >= 160 &&
                (a.form === 'two' || a.left >= 220) &&
                (over || a.right >= 264) &&
                (!over || height - TOP_BAR - 3 * GAP - a.viewer - a.timeline >= 160) &&
                // A film as wide as the viewer is as high as that lets it be.
                (least.height >= Math.min(110, height - TOP_BAR - 2 * GAP - 160 - 64) ||
                  least.width >= a.viewer - 2 * FIT_PAD - 1);
              const within = splittersOf(stands).every(
                (s) => a[s] >= a.limits[s][0] && a[s] <= a.limits[s][1],
              );
              if (!fits || !within)
                wrong.push(`${width}x${height} ${film.width}x${film.height} ${ws} ${own}`);
            }
    expect(wrong).toEqual([]);
  });

  it('move the border that was taken hold of and no other', () => {
    for (const [win, film] of [
      ['1920x1080', WIDE],
      ['1920x1080', UPRIGHT],
      ['911x700', WIDE],
      ['911x433', UPRIGHT],
      ['820x1100', WIDE],
    ] as const) {
      const before = arrange('edit', size(win), film);
      for (const splitter of splittersOf(before.stands)) {
        const [least, most] = before.limits[splitter];
        for (const to of [least, most]) {
          const after = arrange('edit', size(win), film, withSize({}, 'edit', before, splitter, to));
          expect(after[splitter], `${win} ${splitter}`).toBe(to);
          for (const other of splittersOf(before.stands).filter((s) => s !== splitter))
            expect(after[other], `${win} ${splitter} moves ${other}`).toBe(before[other]);
        }
      }
    }
  });

  it('are given up in proportion in a smaller window, and are back in the large one', () => {
    const set: Panels = { 'edit-left': 480, 'edit-right': 440 };
    const small = arrange('edit', size('1100x640'), WIDE, set);
    expect(small.viewer).toBe(340);
    expect(small.left).toBeLessThan(480);
    expect(arrange('edit', size('1920x1080'), WIDE, set)).toMatchObject({ left: 480, right: 440 });
    // What a splitter gives there is the viewer's: the side that was not moved stays as it is drawn.
    const moved = withSize(set, 'edit', small, 'left', small.left - 40);
    expect(arrange('edit', size('1100x640'), WIDE, moved)).toMatchObject({
      left: small.left - 40,
      right: small.right,
      viewer: small.viewer + 40,
    });
  });

  it('are kept for each workspace, and the height of the timeline for all of them', () => {
    const win = size('1920x1080');
    const a = arrange('edit', win, WIDE);
    const set = withSize(withSize({}, 'edit', a, 'left', 420), 'edit', a, 'timeline', 500);
    expect(set).toEqual({ 'edit-left': 420, timeline: 500 });
    expect(arrange('color', win, WIDE, set)).toMatchObject({ left: 289, timeline: 500 });
    expect(withoutSize(set, 'edit', 'three', 'left')).toEqual({ timeline: 500 });
    expect(arrange('edit', win, WIDE, withoutSize(set, 'edit', 'three', 'left')).left).toBe(387);
  });

  it('have a name for each place', () => {
    const names = (['three', 'tall', 'two', 'stack', 'high'] as const).map((stands) =>
      splittersOf(stands).map((s) => panelKey(stands, 'color', s)),
    );
    expect(names).toEqual([
      ['color-left', 'color-right', 'timeline'],
      ['color-tall-left', 'viewer-tall', 'timeline-tall'],
      ['color-two-right', 'timeline-two'],
      ['viewer-stack', 'timeline-two'],
      ['viewer-high', 'timeline-two'],
    ]);
    // All of them come back from what is stored.
    const all = Object.fromEntries(names.flat().map((key) => [key, 300]));
    expect(readPanels(all)).toEqual(all);
    expect(splittersOf('one')).toEqual([]);
  });
});

describe('the sizes an older version has stored', () => {
  it('are taken over where a splitter was moved', () => {
    expect(oldPanels({ leftWidth: 320, rightWidth: 316, timelineHeight: 320 })).toEqual({});
    expect(oldPanels({ leftWidth: 412.5, rightWidth: 316, timelineHeight: 401 })).toEqual({
      'edit-left': 412.5,
      timeline: 401,
    });
    // The right-hand width held for all workspaces, and for the two others not below what they need.
    expect(oldPanels({ rightWidth: 520 })).toEqual({
      'edit-right': 520,
      'color-right': 520,
      'audio-right': 520,
    });
    expect(oldPanels({ rightWidth: 380 })).toEqual({ 'edit-right': 380, 'audio-right': 380 });
    expect(oldPanels({ leftWidth: 'wide', rightWidth: null, timelineHeight: -4 })).toEqual({});
  });
});

describe('the names of the tracks', () => {
  it('have the width that suits the window until somebody sets one', () => {
    expect([2560, 1440, 1280].map((w) => headerWidth(w, null))).toEqual([184, 184, 184]);
    expect([1279, 1024, 720].map((w) => headerWidth(w, null))).toEqual([148, 148, 148]);
    expect(headerWidth(1440, 260)).toBe(260);
    // They take no more than two fifths of a small window, and no less than their buttons need.
    expect(headerLimits(1440)).toEqual([132, 320]);
    expect(headerLimits(640)).toEqual([132, 256]);
    expect(headerWidth(640, 320)).toBe(256);
    expect(headerWidth(300, null)).toBe(132);
    // On a phone there is a letter and a number, also when a wide one was set on this device.
    expect(headerWidth(390, 260, true)).toBe(48);
  });
});

describe('the grid', () => {
  it('has the viewer, the column with the tabs and the timeline in every arrangement', () => {
    const drawn = (win: string, film: Size, folded = false) =>
      gridOf(arrange('edit', size(win), film, {}, false), folded);
    expect(drawn('1366x650', WIDE)).toBe('"l v r" minmax(0, 1fr) "t t t" 258px / 335px minmax(0, 1fr) 349px');
    expect(drawn('1366x650', UPRIGHT)).toBe(
      '"l r v" minmax(0, 1fr) "t t v" 258px / 480px minmax(0, 1fr) 422px',
    );
    expect(drawn('911x700', WIDE)).toMatch(/^"v r" .* "t t" 220px/);
    expect(drawn('620x800', WIDE)).toMatch(/^"v" \d+px "r" minmax\(0, 1fr\)/);
    expect(drawn('620x800', WIDE, true)).toBe('"v" minmax(0, 1fr) "r" auto / minmax(0, 1fr)');
  });
});
