import type { Page } from '@playwright/test';

/**
 * Count how often React draws the component called `name`, from the next time the page is opened. What
 * a gesture or the playhead costs is told by that and not by a clock, which would say something else
 * on every machine.
 *
 * React tells whoever has put a hook for its tools into the page of every tree it has finished. In
 * there each component is an object of its own. One that was drawn is another object than the last
 * time and has the first flag; one that was only passed by is another object too, but without it.
 */
export async function countDrawings(page: Page, name: string): Promise<void> {
  await page.addInitScript((name) => {
    const w = window as any;
    w.__drawings = 0;
    let last: unknown = null;
    const find = (first: any): any => {
      for (let f = first; f; f = f.sibling) {
        if (typeof f.type === 'function' && f.type.name === name) return f;
        const inside = find(f.child);
        if (inside) return inside;
      }
      return null;
    };
    w.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      renderers: new Map(),
      supportsFiber: true,
      inject: () => 1,
      onScheduleFiberRoot() {},
      onCommitFiberUnmount() {},
      onCommitFiberRoot(_: number, root: any) {
        const found = find(root.current);
        // The menus and the notices are trees of their own, in which it is not to be found.
        if (!found) return;
        if (found !== last && found.flags & 1) w.__drawings++;
        last = found;
      },
    };
  }, name);
}

/** How often it has been drawn since the page was opened. */
export const drawings = (page: Page): Promise<number> => page.evaluate(() => (window as any).__drawings);

/** The same, once nothing has drawn it for a while: a project that is being opened settles first. */
export async function drawingsAtRest(page: Page): Promise<number> {
  for (;;) {
    const was = await drawings(page);
    await page.waitForTimeout(400);
    if ((await drawings(page)) === was) return was;
  }
}
