/**
 * The parts of the window, for the keyboard: F6 goes from one to the next, and what the keyboard was in
 * takes it along when it goes to another place. A part carries `data-part`, and in `data-panel` the name of
 * the panel that is in it, as the tab does that opens it where there is no room for all of them.
 */
import { bringFocus, focusedByKeyboard } from '../../ui/focus';
import { focusables } from '../../ui/layers';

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
    held = { el, panel: part?.dataset.panel };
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
 * keyboard was on is gone with that, it goes on in the same panel where that is now. Where the panel is
 * behind a tab it goes to the open one, and where there is none for it any more to the button that plays:
 * as after the source monitor, the arrow keys are the film's there until Tab is pressed.
 * They are that at once for somebody who had pressed the button that is gone with the pointer.
 */
export function keepPart(clips: readonly string[]): void {
  if (!held || reachable(held.el) || reachable(document.activeElement) || !focusedByKeyboard()) return;
  const { panel } = held;
  const all = parts();
  const same = all.find((part) => part.dataset.panel === panel);
  if (same) return enter(same, clips);
  const column = all.find((part) => part.dataset.part === 'column');
  const tabs = Array.from(column?.querySelectorAll<HTMLElement>('[role="tab"]') ?? []);
  const play = doorOf(all.find((part) => part.dataset.part === 'viewer'));
  const tab = doorOf(column);
  if (tab && (!play || tabs.some((el) => el.dataset.panel === panel))) bringFocus(tab);
  else play?.focus();
}
