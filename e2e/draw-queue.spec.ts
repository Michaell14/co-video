import { expect, test } from '@playwright/test';
import { openLab } from './helpers';

/** The queue that draws the tiles of the library, on a list of its own: no panel, no shaders. */
test.describe('library: tiles are drawn when they are seen', () => {
  test.beforeEach(async ({ page }) => {
    await openLab(page);
    await page.evaluate(async () => {
      const w = window as any;
      // The very modules the queue is served with: React may be there only once.
      const served = async (file: string, name: RegExp): Promise<any> => {
        const text = await (await fetch(file)).text();
        const module = await import(/* the address it is imported by */ name.exec(text)![1]);
        return module.default ?? module;
      };
      const React = await served('/src/features/library/drawQueue.ts', /from "([^"]*\/react\.js[^"]*)"/);
      const dom = await served('/src/main.tsx', /from "([^"]*react-dom_client\.js[^"]*)"/);
      const { useDrawnTile, tilesDrawn } = await import('/src/features/library/drawQueue.ts' as string);
      const list = document.createElement('div');
      // Ten rows are seen of a hundred, and as many as fit into 100 pixels above and below them.
      list.style.cssText = 'height:400px;width:200px;overflow-y:auto;position:fixed;top:0;left:0';
      document.body.append(list);
      const root = dom.createRoot(list);
      w.drawn = [] as number[];
      w.frames = [] as number[];
      w.answer = () => 'drawn';
      w.list = list;
      w.tilesDrawn = tilesDrawn;
      const Tile = ({ i, again }: { i: number; again: unknown }): unknown => {
        const ref = React.useRef(null);
        useDrawnTile(
          ref,
          () => {
            w.drawn.push(i);
            w.frames.push(document.timeline.currentTime);
            return w.answer(i, again);
          },
          again,
        );
        return React.createElement('canvas', { ref, style: { display: 'block', height: 40 } });
      };
      w.show = (n: number, again: unknown = 0) =>
        root.render(Array.from({ length: n }, (_, i) => React.createElement(Tile, { key: i, i, again })));
      /** What was drawn since it was last asked, once nothing has been for a while. */
      w.settled = async (quiet = 400): Promise<number[]> => {
        for (let last = -1; last !== w.drawn.length;) {
          last = w.drawn.length;
          await new Promise((res) => setTimeout(res, quiet));
        }
        return w.drawn.splice(0);
      };
    });
  });

  test('only those on the screen, one in each frame, from the middle outwards', async ({ page }) => {
    const r = await page.evaluate(async () => {
      const w = window as any;
      const before = w.tilesDrawn();
      w.show(100);
      const drawn = await w.settled();
      const frames: number[] = w.frames.slice();
      w.list.scrollTop = 2000;
      const further = await w.settled();
      w.list.scrollTop = 0;
      const back = await w.settled();
      return { drawn, frames, further, back, count: w.tilesDrawn() - before };
    });
    // Ten rows of 40 pixels, and two and a half below them.
    expect([...r.drawn].sort((a, b) => a - b)).toEqual(Array.from({ length: 13 }, (_, i) => i));
    const far = r.drawn.map((i: number) => Math.abs(i * 40 + 20 - 200));
    expect(far).toEqual([...far].sort((a, b) => a - b));
    expect(new Set(r.frames).size).toBe(r.frames.length);
    // Rows 47 to 62: what a scroll brings in, and nothing it went past.
    expect(Math.min(...r.further)).toBeGreaterThanOrEqual(47);
    expect(Math.max(...r.further)).toBeLessThanOrEqual(62);
    // Drawn once is drawn.
    expect(r.back).toEqual([]);
    expect(r.count).toBe(r.drawn.length + r.further.length);
  });

  test('anew when what they show has changed: at once where they are seen, else when they are', async ({
    page,
  }) => {
    const r = await page.evaluate(async () => {
      const w = window as any;
      w.show(100, 'one');
      const first = await w.settled();
      w.show(100, 'two');
      const seen = await w.settled();
      w.show(100, 'two');
      const same = await w.settled();
      w.list.scrollTop = 2000;
      await w.settled();
      w.show(100, 'three');
      const there = await w.settled();
      w.list.scrollTop = 0;
      const back = await w.settled();
      return { first, seen, same, there, back };
    });
    const sorted = (list: number[]): number[] => [...list].sort((a, b) => a - b);
    expect(sorted(r.seen)).toEqual(sorted(r.first));
    expect(r.same).toEqual([]);
    expect(Math.min(...r.there)).toBeGreaterThan(40);
    expect(sorted(r.back)).toEqual(sorted(r.first));
  });

  test('a tile that has left the screen or the page is not drawn any more', async ({ page }) => {
    const r = await page.evaluate(async () => {
      const w = window as any;
      const frame = () => new Promise((res) => requestAnimationFrame(res));
      // Gone after the first few: the others were waiting.
      w.answer = () => {
        if (w.drawn.length === 3) w.list.scrollTop = 2000;
        return 'drawn';
      };
      w.show(100);
      const left = (await w.settled()).filter((i: number) => i < 40);
      w.answer = () => 'drawn';
      w.list.scrollTop = 0;
      w.show(100, 'other');
      while (w.drawn.length < 2) await frame();
      w.show(0);
      const removed = await w.settled();
      return { left, removed };
    });
    expect(r.left.length).toBeLessThan(13);
    expect(r.removed.length).toBeLessThan(13);
  });

  test('one that lost its context is tried three times more, a second apart, and one that failed never', async ({
    page,
  }) => {
    const r = await page.evaluate(async () => {
      const w = window as any;
      const times: number[] = [];
      w.answer = (i: number) => {
        if (i === 1) times.push(performance.now());
        return i === 0 ? 'failed' : i === 1 ? 'lost' : 'drawn';
      };
      w.show(3);
      const drawn: number[] = await w.settled(1600);
      const waits = times.slice(1).map((t, i) => t - times[i]);
      // Something new to show is worth as many new tries.
      w.show(3, 'other');
      const other: number[] = await w.settled(1600);
      w.show(3, 'third');
      w.answer = () => 'drawn';
      return { drawn, waits, other, again: await w.settled() };
    });
    expect(r.drawn.filter((i) => i === 0)).toHaveLength(1);
    expect(r.drawn.filter((i) => i === 1)).toHaveLength(4);
    expect(r.drawn.filter((i) => i === 2)).toHaveLength(1);
    for (const wait of r.waits) expect(wait).toBeGreaterThan(990);
    expect(r.other.filter((i) => i === 1)).toHaveLength(4);
    expect([...r.again].sort()).toEqual([0, 1, 2]);
  });
});
