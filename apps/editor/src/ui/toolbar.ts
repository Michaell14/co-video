/**
 * Rows of controls that are one stop for Tab, with the arrow keys inside. Without it there are more than
 * a hundred stops between the top of the page and the first clip.
 */
import { useLayoutEffect, type RefObject } from 'react';
import { focusedByKeyboard } from './focus';

/** What is a control of a row. Fields and sliders are not: the arrow keys are their own. */
const CONTROL = 'button, [tabindex]';
const NOT = 'input, [role="slider"], [role="separator"], :disabled';

/** The controls of a row that are to be seen, in their order: also those that are off, and say why. */
export const controlsOf = (row: Element): HTMLElement[] =>
  Array.from(row.querySelectorAll<HTMLElement>(CONTROL)).filter(
    (el) =>
      !el.matches(NOT) &&
      !el.closest('[inert]') &&
      el.getClientRects().length > 0 &&
      getComputedStyle(el).visibility !== 'hidden',
  );

export const isOff = (el: Element): boolean => el.getAttribute('aria-disabled') === 'true';

interface Stops {
  /** The one of several that is chosen, as a selector: Tab comes to it, wherever the arrows were last. */
  chosen?: string;
  /** Rows that stand under one another, as a selector: up and down go from one to the next. */
  rows?: string;
}

const middle = (el: Element): number => {
  const { left, width } = el.getBoundingClientRect();
  return left + width / 2;
};

/** Where a key leads from `from`, or undefined for one that leads nowhere here. */
function toward(root: HTMLElement, from: HTMLElement, key: string, rows?: string): HTMLElement | undefined {
  const line = (rows && from.closest(rows)) || root;
  const all = controlsOf(line);
  const at = all.indexOf(from);
  if (at < 0) return undefined;
  switch (key) {
    case 'ArrowRight':
      return all[(at + 1) % all.length];
    case 'ArrowLeft':
      return all[(at - 1 + all.length) % all.length];
    case 'Home':
      return all[0];
    case 'End':
      return all.at(-1);
    case 'ArrowUp':
    case 'ArrowDown': {
      if (!rows) return undefined;
      const lines = Array.from(root.querySelectorAll(rows)).filter((el) => controlsOf(el).length > 0);
      const next = lines[lines.indexOf(line) + (key === 'ArrowDown' ? 1 : -1)];
      const x = middle(from);
      // What stands under it, and not what has the same number: not every row has as many.
      return next
        ? controlsOf(next).sort((a, b) => Math.abs(middle(a) - x) - Math.abs(middle(b) - x))[0]
        : from;
    }
    default:
      return undefined;
  }
}

/**
 * Make the controls in `ref` one stop of Tab: the one that had the keyboard last, at first the first that
 * is not off. Left and right go round, Home and End to the ends.
 *
 * The arrow keys belong to the film as soon as the pointer was used: whoever clicks Split and then
 * presses the right arrow wants the next frame. They move the keyboard here only where it was the
 * keyboard that came.
 */
export function useOneStop(ref: RefObject<HTMLElement | null>, { chosen, rows }: Stops = {}): void {
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    let last: HTMLElement | null = null;
    const look = () => {
      const all = controlsOf(root);
      const held = document.activeElement as HTMLElement | null;
      const stop =
        (held && all.includes(held) && held) ||
        (chosen && all.find((el) => el.matches(chosen))) ||
        (last && all.includes(last) && !isOff(last) && last) ||
        all.find((el) => !isOff(el)) ||
        // All of them are off: one stop is left all the same, or nobody could ask why.
        all[0];
      for (const el of all) {
        const index = el === stop ? 0 : -1;
        if (el.tabIndex !== index) el.tabIndex = index;
      }
    };
    const onFocus = (e: FocusEvent) => {
      last = (e.target as HTMLElement).closest<HTMLElement>(CONTROL);
      look();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || !focusedByKeyboard()) return;
      const to = toward(root, e.target as HTMLElement, e.key, rows);
      if (!to) return;
      e.preventDefault();
      e.stopPropagation();
      to.focus();
    };
    look();
    root.addEventListener('focusin', onFocus);
    root.addEventListener('focusout', look);
    root.addEventListener('keydown', onKey);
    // Controls come and go, are off and on again, and a bar leaves some of them out.
    const changes = new MutationObserver(look);
    changes.observe(root, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: [
        'aria-disabled',
        'aria-pressed',
        'data-out',
        'disabled',
        'hidden',
        'inert',
        'tabindex',
      ],
    });
    const size = new ResizeObserver(look);
    size.observe(root);
    return () => {
      changes.disconnect();
      size.disconnect();
      root.removeEventListener('focusin', onFocus);
      root.removeEventListener('focusout', look);
      root.removeEventListener('keydown', onKey);
    };
  }, [ref, chosen, rows]);
}

/** A row of controls that is one stop of Tab (see `useOneStop`), and what it is called. */
export function useToolbar(ref: RefObject<HTMLElement | null>, label: string, rows?: string) {
  useOneStop(ref, { rows });
  return { role: 'toolbar', 'aria-label': label } as const;
}
