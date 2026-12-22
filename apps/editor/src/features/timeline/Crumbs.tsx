/**
 * Where the timeline is, while a compound clip is open: the main timeline, then each compound clip
 * that was gone into, down to the one whose inside is being edited. Every part but the last leads
 * back there.
 */
import { ChevronRight, CornerUpLeft, SquareStack } from 'lucide-react';
import { memo, type ReactNode } from 'react';
import { MAIN_NAME, sequenceOf } from '@tandem/core';
import { useProject } from '../../session/hooks';
import { cmd } from '../../state/commands';
import { shortcutOf } from '../../state/shortcuts';
import { useUI } from '../../state/ui';
import { Kbd, MenuButton, tip } from '../../ui/core';
import { handFocus, usingKeyboard } from '../../ui/layers';
import { crumbsShown, TO_MAIN, TO_OUTSIDE } from './crumbTrail';
import { focusClip } from './Lanes';

/** Shows the whole name where the row has room for a part of it only, and nothing otherwise. */
function whenCut(name: string) {
  const t = tip(name, undefined, 'top');
  const cut = (el: Element): boolean => {
    const text = el.querySelector('.crumb__name');
    return !!text && text.scrollWidth > text.clientWidth;
  };
  return {
    ...t,
    onPointerEnter: (e: React.PointerEvent) => {
      if (cut(e.currentTarget)) t.onPointerEnter(e);
    },
    onFocusCapture: (e: React.FocusEvent) => {
      if (cut(e.currentTarget)) t.onFocusCapture(e);
    },
  };
}

/** A name of at most this many letters gives up none of them before the longer ones have. */
const SHORT = 14;

/** Where someone at the keyboard carries on after a step back: at the way back, or on the clip that was open. */
function carryOn(): void {
  const way = document.querySelector<HTMLElement>('.crumbs__back');
  if (way) return way.focus();
  // The clip that was open is the first of the selection, its other half comes with it.
  const [open] = useUI.getState().selection;
  const clip =
    [...document.querySelectorAll<HTMLElement>('.clip')].find((el) => el.dataset.clip === open) ??
    document.querySelector<HTMLElement>('.clip[data-selected="true"]') ??
    document.querySelector<HTMLElement>('.clip[tabindex="0"]');
  if (clip) focusClip(clip);
}

/** Go back `levels` steps for the control `pressed`, which may go away with the step it stands for. */
function back(levels: number, pressed: Element): void {
  handFocus(pressed, () => void carryOn());
  cmd.backToParent(levels);
}

/**
 * The same for an entry of the menu that names the steps between. The menu hands the keyboard back
 * to its button as it closes, and only then does the button go, when no more is left out.
 */
function backFromMenu(levels: number): void {
  cmd.backToParent(levels);
  requestAnimationFrame(() => {
    const active = document.activeElement;
    if (usingKeyboard() && (!active || active === document.body)) carryOn();
  });
}

export const Crumbs = memo(function Crumbs() {
  const path = useUI((s) => s.seqPath);
  // The names alone, as one string: the row is drawn again when one of them changes, and not with
  // every edit that is made inside.
  const written = useProject((p) =>
    path.length ? JSON.stringify(path.map((level) => sequenceOf(p, level.seq)?.name ?? '')) : '',
  );
  if (!path.length) return null;
  const names = [MAIN_NAME, ...(JSON.parse(written) as string[])];
  const last = names.length - 1;
  const crumb = (i: number): ReactNode => (
    <button
      type="button"
      className="crumb"
      onClick={(e) => back(last - i, e.currentTarget)}
      {...(i === 0 ? tip(TO_MAIN, undefined, 'top') : whenCut(names[i]))}
    >
      <span className="crumb__name" dir="auto">
        {names[i]}
      </span>
    </button>
  );
  return (
    <nav className="crumbs" aria-label="Open compound clip">
      <button
        type="button"
        className="crumbs__back btn btn--ghost btn--sm"
        aria-label={TO_OUTSIDE}
        aria-keyshortcuts="U"
        onClick={(e) => back(1, e.currentTarget)}
        {...tip(TO_OUTSIDE, undefined, 'top')}
      >
        <CornerUpLeft />
        Back
        <Kbd keys={shortcutOf('back-to-parent') ?? 'u'} />
      </button>
      <ol className="crumbs__path">
        {crumbsShown(names.length).map((part) =>
          part.kind === 'more' ? (
            <li key="more">
              <ChevronRight className="crumbs__step" aria-hidden />
              <MenuButton
                className="crumb crumb--more"
                label={`${part.hidden.length} more`}
                items={part.hidden.map((i) => ({
                  label: names[i],
                  icon: <SquareStack />,
                  onSelect: () => backFromMenu(last - i),
                }))}
              >
                …
              </MenuButton>
            </li>
          ) : (
            <li
              key={part.at}
              data-current={part.at === last || undefined}
              data-short={names[part.at].length <= SHORT || undefined}
            >
              {part.at > 0 && <ChevronRight className="crumbs__step" aria-hidden />}
              {part.at === last ? (
                <span className="crumb crumb--current" aria-current="location" {...whenCut(names[part.at])}>
                  <SquareStack />
                  <span className="crumb__name" dir="auto">
                    {names[part.at]}
                  </span>
                </span>
              ) : (
                crumb(part.at)
              )}
            </li>
          ),
        )}
      </ol>
    </nav>
  );
});
