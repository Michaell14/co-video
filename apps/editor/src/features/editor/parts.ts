/**
 * The parts of the window, for the keyboard: F6 goes from one to the next, and what the keyboard was in
 * takes it along when it goes to another place. A part carries `data-part`, and `data-panel` where what
 * it holds is one of several.
 */
import { bringFocus } from '../../ui/focus';
import { focusables, usingKeyboard } from '../../ui/layers';

/** What Tab would come to first in a part is not what somebody goes there for. */
const DOORS: Record<string, string> = {
  library: '[role="tab"][tabindex="0"]',
  viewer: '.play',
  column: '[role="tab"][tabindex="0"]',
  timeline: '.tl__toolbar button[tabindex="0"]',
};

const PART = '[data-part]';

const parts = (): HTMLElement[] =>
  Array.from(document.querySelectorAll<HTMLElement>(PART)).filter((el) => el.getClientRects().length > 0);

const reachable = (el: Element | null | undefined): el is HTMLElement =>
  !!el?.isConnected &&
  el !== document.body &&
  el.getClientRects().length > 0 &&
  !el.closest('[inert]') &&
  !el.matches(':disabled');

/** Which panel a part has in it: that goes on when the window gives it another place. */
const panelIn = (part: HTMLElement): string | undefined => part.dataset.panel ?? part.dataset.part;

/** What had the keyboard last in each part. */
const lastIn = new WeakMap<Element, HTMLElement>();
let held: { el: HTMLElement; panel: string | undefined } | null = null;

if (typeof window !== 'undefined') {
  window.addEventListener('focusin', (e) => {
    const el = e.target as HTMLElement;
    let part = el.closest<HTMLElement>(PART);
    if (part) lastIn.set(part, el);
    // A splitter stands between two of them, and goes with the one before it.
    else if (el.matches('.resizer')) part = parts().findLast((other) => isBefore(other, el)) ?? null;
    else return;
    held = { el, panel: part ? panelIn(part) : undefined };
  });
}

const isBefore = (a: Element, b: Element): boolean =>
  !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

const doorOf = (part?: HTMLElement): HTMLElement | null | undefined =>
  part?.querySelector<HTMLElement>(DOORS[part.dataset.part!] ?? 'button');

/** Put the keyboard into a part: on what had it there last, else on the first of `wanted`, else at its door. */
function enter(part: HTMLElement, wanted: readonly string[]): void {
  const last = lastIn.get(part);
  const clip = () =>
    wanted
      .map((id) => part.querySelector<HTMLElement>(`[data-clip="${CSS.escape(id)}"]`))
      .find((el) => reachable(el));
  const to = reachable(last) ? last : (clip() ?? doorOf(part) ?? focusables(part)[0]);
  if (to) bringFocus(to);
}

/**
 * Take the keyboard to the next part of the window, or with -1 to the one before, round and round.
 * `clips` are those somebody goes to the timeline for: what is selected, what the playhead is on.
 */
export function focusPart(step: 1 | -1, clips: readonly string[]): void {
  const all = parts();
  const active = document.activeElement;
  const at = all.findIndex((part) => part.contains(active));
  let next: HTMLElement | undefined;
  if (at >= 0) next = all[(at + step + all.length) % all.length];
  else if (reachable(active)) {
    // Between two parts, or in a notice at the end of the page.
    next =
      step > 0 ? all.find((part) => isBefore(active, part)) : all.findLast((part) => isBefore(part, active));
  }
  next ??= step > 0 ? all[0] : all.at(-1);
  if (next) enter(next, clips);
}

/**
 * When the window has given its panels other places, or another workspace has put others there: if what the
 * keyboard was on is gone with that, it goes on in the same panel where that is now, else at the open tab.
 */
export function keepPart(clips: readonly string[]): void {
  if (!held || reachable(held.el) || reachable(document.activeElement) || !usingKeyboard()) return;
  const all = parts();
  const same = all.find((part) => panelIn(part) === held!.panel);
  if (same) return enter(same, clips);
  const tab = doorOf(all.find((part) => part.dataset.part === 'column'));
  if (tab) bringFocus(tab);
}
