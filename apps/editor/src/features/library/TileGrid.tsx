/** The tiles of the library: how one is dragged and pressed, and how the keyboard goes through a grid of them. */
import { useLayoutEffect, useRef, type HTMLAttributes, type ReactNode, type RefObject } from 'react';
import { hideTip } from '../../ui/core';
import { beginDrag, type DragPayload } from '../../ui/dnd';
import { usingKeyboard } from '../../ui/layers';
import { tileToward } from './tiles';

/**
 * What makes a library tile both something to drag and a button. The pointer drags it to the
 * timeline or clicks it: `beginDrag` tells the two apart and takes a double-click as one click.
 * A click the keyboard makes has no press of the pointer before it and applies the tile directly.
 */
export function tile(payload: DragPayload, label: string, apply: () => void) {
  return {
    'data-tile': true,
    onPointerDown: (e: React.PointerEvent) => {
      hideTip();
      beginDrag(e, payload, label, apply);
    },
    onClick: (e: React.MouseEvent) => {
      if (e.detail === 0) apply();
    },
  };
}

export const tilesIn = (grid: HTMLElement): HTMLElement[] =>
  Array.from(grid.querySelectorAll<HTMLElement>('[data-tile]'));

/**
 * A grid of library tiles (the elements marked `data-tile`). Tab stops at it once, on the tile that
 * was last in use, and the arrow keys, Home and End move between the tiles, so that the keyboard
 * does not have to walk through fifty effects to get past them. A button inside a tile is reached
 * with Tab from that tile.
 */
export function TileGrid({
  className,
  children,
  onSpace,
  onKeyDown,
  box,
  ...rest
}: {
  className: string;
  children: ReactNode;
  /** Space on a tile that is being worked from the keyboard, where it does more than press it. */
  onSpace?: (tile: HTMLElement) => void;
  /**
   * A key pressed in the grid, and whether its tiles are being worked from the keyboard: false
   * while the tile that has the focus only kept it from a click.
   */
  onKeyDown?: (e: React.KeyboardEvent<HTMLDivElement>, worked: boolean) => void;
  /** The grid itself, for whoever has to do with how far down it is scrolled. */
  box?: RefObject<HTMLDivElement | null>;
} & Pick<HTMLAttributes<HTMLDivElement>, 'role' | 'aria-label' | 'aria-multiselectable' | 'onScroll'>) {
  const own = useRef<HTMLDivElement>(null);
  const grid = box ?? own;
  const stop = useRef<HTMLElement | null>(null);
  const space = useRef(onSpace);
  useLayoutEffect(() => {
    space.current = onSpace;
  });
  // A tile that was clicked keeps the focus, and whoever clicked it goes on to step through frames
  // with the arrow keys: those stay the editor's until the tile is worked from the keyboard.
  const byPointer = useRef(false);
  useLayoutEffect(() => {
    const el = grid.current;
    if (!el) return;
    const keepOneStop = (): void => {
      const tiles = tilesIn(el);
      const current = tiles.find((t) => t === stop.current) ?? tiles[0];
      for (const t of tiles) {
        const tabIndex = t === current ? 0 : -1;
        // This runs over every tile whenever one of them comes or goes. Written where it is so
        // already, the page would take each of them for changed.
        for (const el of [t, ...t.querySelectorAll<HTMLElement>('button')])
          if (el.tabIndex !== tabIndex || !el.hasAttribute('tabindex')) el.tabIndex = tabIndex;
      }
    };
    keepOneStop();
    // Tiles come and go with the search and the filters, and their buttons with what they report.
    const observer = new MutationObserver(keepOneStop);
    observer.observe(el, { childList: true, subtree: true });
    const onFocus = (e: FocusEvent): void => {
      const tile = (e.target as HTMLElement).closest<HTMLElement>('[data-tile]');
      if (!tile) return;
      byPointer.current = !usingKeyboard();
      if (tile === stop.current) return;
      stop.current = tile;
      keepOneStop();
    };
    // The keys that move between tiles are also the transport's, and the source monitor takes
    // them on the document for as long as it is open. Heard on the window, ahead of both, they
    // have one owner while a tile shows the focus ring.
    const onKey = (e: KeyboardEvent): void => {
      // A key heard on the window was not always pressed on an element: with nothing focused in
      // the page it is pressed on the document, or on the window itself.
      const from = e.target;
      if (!(from instanceof HTMLElement) || byPointer.current) return;
      if (!el.contains(from) || !from.matches('[data-tile]')) return;
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (e.key === ' ' && space.current) {
        e.preventDefault();
        e.stopPropagation();
        space.current(from);
        return;
      }
      const tiles = tilesIn(el);
      const to = tileToward(
        tiles.map((t) => t.getBoundingClientRect()),
        tiles.indexOf(from),
        e.key,
      );
      if (to === undefined) return;
      e.preventDefault();
      e.stopPropagation();
      tiles[to].focus();
    };
    el.addEventListener('focusin', onFocus);
    window.addEventListener('keydown', onKey, true);
    return () => {
      observer.disconnect();
      el.removeEventListener('focusin', onFocus);
      window.removeEventListener('keydown', onKey, true);
    };
  }, []);
  return (
    <div
      {...rest}
      className={className}
      ref={grid}
      onPointerDown={() => {
        byPointer.current = true;
      }}
      onClick={(e) => {
        // A click that no pointer made comes from Enter or Space.
        if (e.detail === 0) byPointer.current = false;
      }}
      onKeyDown={onKeyDown && ((e) => onKeyDown(e, !byPointer.current))}
    >
      {children}
    </div>
  );
}
