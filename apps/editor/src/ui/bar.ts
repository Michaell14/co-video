/**
 * Bars that give up their parts, one stage after the other, until what is left fits. A part says in
 * the page which stage it goes at, and the style sheet (`styles/ui.css`, "bars") does the rest:
 *
 *   `data-goes="3"`   the part is gone from stage 3 on,
 *   `data-words="3"`  its words are, and stay its name for who has it read out,
 *   `data-comes="3"`  the part is there from stage 3 on: the menu that holds what was left out.
 *
 * `data-out` on the bar lists the stages it has given up. Nothing of React hangs on it. State that was
 * set by measuring and changed what is measured would send the bar from one stage to the other for
 * ever, so a menu that holds what was left out asks (`leftOut`) as it is opened.
 */
import { useLayoutEffect, useRef, type RefObject } from 'react';

/** Whether `bar` has given up what goes at `stage`. */
export const leftOut = (bar: HTMLElement | null, stage: number): boolean =>
  !!bar?.dataset.out?.split(' ').includes(String(stage));

const fits = (el: Element): boolean => el.scrollWidth <= el.clientWidth;

/**
 * Give the keyboard on from `held`, which has just gone from the bar: to the menu it is in now, or, if it
 * was that menu, to the first of what was in it. What is in no menu here leaves it to the one before.
 */
function stepIn(bar: HTMLElement, held: Element): void {
  const menu = held.closest<HTMLElement>('[data-comes]');
  const of = menu ? `[data-goes='${menu.dataset.comes}']` : '[data-comes]';
  // Most of them are no stop of Tab by themselves: a row of buttons has one.
  const there = Array.from(bar.querySelectorAll<HTMLElement>('button, input')).filter(
    (el) => el.getClientRects().length > 0 && el.getAttribute('aria-disabled') !== 'true',
  );
  const before = there.filter((el) => held.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING);
  (there.find((el) => el.matches(of)) ?? before.at(-1) ?? there[0])?.focus();
}

/**
 * Keep the bar in `ref` within its width. It has `stages` of them, and gives up as few as it can: until
 * neither the bar nor one of the groups that stand in it runs over.
 * `content` is all that has a width in it and can change: words, names, how many people there are.
 */
export function useBar(ref: RefObject<HTMLElement | null>, stages: number, content: string): void {
  const fit = useRef(() => {});
  useLayoutEffect(() => {
    const bar = ref.current!;
    fit.current = () => {
      const active = document.activeElement;
      const held = active && active !== bar && bar.contains(active) ? active : null;
      // What stands in the bar at a place of its own is still where it was before, and is not measured.
      bar.dataset.measuring = '';
      const out: number[] = [];
      for (;;) {
        bar.dataset.out = out.join(' ');
        if (out.length === stages || [bar, ...bar.children].every(fits)) break;
        out.push(out.length + 1);
      }
      delete bar.dataset.measuring;
      if (held && !held.getClientRects().length) stepIn(bar, held);
    };
    const look = () => fit.current();
    const observer = new ResizeObserver(look);
    observer.observe(bar);
    // Words are as wide as their typeface makes them, and that can arrive after the bar.
    document.fonts.addEventListener('loadingdone', look);
    return () => {
      observer.disconnect();
      document.fonts.removeEventListener('loadingdone', look);
    };
  }, [ref, stages]);
  useLayoutEffect(() => fit.current(), [content]);
}
