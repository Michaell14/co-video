/**
 * The pictures of the library's tiles, drawn when they are seen: only those on the screen, one in
 * each animation frame, and those in the middle of what is seen first. Effects, transitions and
 * looks share one queue, because they share the graphics card with the picture that is being edited.
 */
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

/**
 * How a tile came out. `lost` means that the graphics context went away under it, which says nothing
 * about the tile, so it is worth another try.
 */
export type Drawn = 'drawn' | 'failed' | 'lost';

/** How far outside the list a tile may be and still be drawn, so that it is there when it comes in. */
const MARGIN = 100;
/** How often a tile is drawn again after losing the context, and how long after, in milliseconds. */
const LOST_RETRIES = 3;
const RETRY_AFTER = 1000;

interface Tile {
  el: Element;
  root: Element | null;
  draw: () => Drawn;
  /** It is on the screen, or nearly. */
  seen: boolean;
  /** It has something to draw that is not drawn yet. */
  due: boolean;
  lost: number;
  retry: ReturnType<typeof setTimeout> | undefined;
}

/** What one list of tiles is watched by. The key is the element that scrolls, or null for the window. */
interface Watch {
  observer: IntersectionObserver;
  tiles: Map<Element, Tile>;
}

const watches = new Map<Element | null, Watch>();
/** The tiles that are seen and due. The loop runs while there are any. */
const queue = new Set<Tile>();
let running = 0;
let count = 0;

/** How many tiles have been drawn so far, for tests: a clock would measure the machine. */
export const tilesDrawn = (): number => count;

/** The element `el` scrolls in: margins around the window say nothing about a list inside it. */
function scroller(el: Element): Element | null {
  for (let up = el.parentElement; up; up = up.parentElement)
    if (/auto|scroll/.test(getComputedStyle(up).overflowY)) return up;
  return null;
}

/** How far a tile is from the middle of what is seen of its list. */
function away({ el, root }: Tile): number {
  const { top, height } = el.getBoundingClientRect();
  const seen = root?.getBoundingClientRect() ?? { top: 0, height: innerHeight };
  return Math.abs(top + height / 2 - (seen.top + seen.height / 2));
}

function enqueue(tile: Tile): void {
  if (!tile.seen || !tile.due || tile.retry !== undefined) return;
  queue.add(tile);
  running ||= requestAnimationFrame(next);
}

function next(): void {
  running = 0;
  let tile: Tile | undefined;
  let nearest = Infinity;
  for (const t of queue) {
    const d = away(t);
    if (d >= nearest) continue;
    nearest = d;
    tile = t;
  }
  if (!tile) return;
  queue.delete(tile);
  if (queue.size) running = requestAnimationFrame(next);
  count++;
  const result = tile.draw();
  if (result === 'lost' && tile.lost++ < LOST_RETRIES) {
    const again = tile;
    again.retry = setTimeout(() => {
      again.retry = undefined;
      enqueue(again);
    }, RETRY_AFTER);
  } else tile.due = false;
}

function watchOf(root: Element | null): Watch {
  let watch = watches.get(root);
  if (!watch) {
    const tiles = new Map<Element, Tile>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const { target, isIntersecting } of entries) {
          const tile = tiles.get(target);
          if (!tile) continue;
          tile.seen = isIntersecting;
          if (isIntersecting) enqueue(tile);
          else queue.delete(tile);
        }
      },
      { root, rootMargin: `${MARGIN}px` },
    );
    watches.set(root, (watch = { observer, tiles }));
  }
  return watch;
}

export interface DrawnTile {
  /** What the tile shows has changed: it is drawn anew, now or when it is next seen. */
  redraw(): void;
  /** The tile is gone. */
  stop(): void;
}

/** Have `el` drawn by `draw` once it is seen. In a component, `useDrawnTile` does this. */
export function watchTile(el: Element, draw: () => Drawn): DrawnTile {
  const root = scroller(el);
  const watch = watchOf(root);
  const tile: Tile = { el, root, draw, seen: false, due: true, lost: 0, retry: undefined };
  watch.tiles.set(el, tile);
  watch.observer.observe(el);
  const settle = (): void => {
    clearTimeout(tile.retry);
    tile.retry = undefined;
    tile.lost = 0;
  };
  return {
    redraw() {
      settle();
      tile.due = true;
      enqueue(tile);
    },
    stop() {
      settle();
      queue.delete(tile);
      watch.tiles.delete(el);
      watch.observer.unobserve(el);
      if (watch.tiles.size) return;
      watch.observer.disconnect();
      watches.delete(root);
    },
  };
}

/**
 * Draw a tile when it is on the screen. `draw` puts the picture on the canvas and says how that went;
 * `again` is whatever the picture depends on, and the tile is drawn anew when that changes.
 */
export function useDrawnTile(
  ref: RefObject<HTMLCanvasElement | null>,
  draw: () => Drawn,
  again: unknown,
): void {
  const latest = useRef(draw);
  const tile = useRef<DrawnTile | null>(null);
  useLayoutEffect(() => {
    latest.current = draw;
  });
  useEffect(() => {
    if (!ref.current) return;
    const watched = watchTile(ref.current, () => latest.current());
    tile.current = watched;
    return () => {
      tile.current = null;
      watched.stop();
    };
  }, [ref]);
  useEffect(() => tile.current?.redraw(), [again]);
}
