/**
 * The pauses, one under the other, to be heard and to be left out. There can be more than a thousand of
 * them: only the rows in view are in the page, and to the keyboard they are one stop.
 */
import { Check } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { formatClock, type Pause } from '@tandem/core';
import { hearPause, keepPause } from '../../state/hearCommands';
import { lasting } from '../../state/pauses';
import { usePauses } from '../../state/pausesPanel';
import { cx, tip } from '../../ui/core';

/** The height of a row (`.pauses__row` in pauses.css), and of one that a finger has to find. */
const ROW = 28;
const ROW_TOUCH = 44;
/** Rows beyond both ends of what is seen, so that a turn of the wheel shows none that is empty. */
const MORE = 8;

const byFinger = (): boolean => window.matchMedia('(pointer: coarse)').matches;
const lasts = ({ from, to }: Pause, fps: number): string => ((to - from) / fps).toFixed(1);

export function PauseList({
  pauses,
  fps,
  scroller,
}: {
  pauses: readonly Pause[];
  fps: number;
  /** What the list is scrolled in, with all that stands before it. */
  scroller: RefObject<HTMLElement | null>;
}) {
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const [height] = useState(() => (byFinger() ? ROW_TOUCH : ROW));
  const [view, setView] = useState({ from: 0, to: 20 });
  const at = usePauses((now) => now.at);
  const found = pauses.findIndex((pause) => pause.id === at);
  const active = Math.max(0, found);

  /** Which rows are in view. */
  const look = useRef(() => {});
  useLayoutEffect(() => {
    look.current = () => {
      const [box, rows] = [scroller.current, list.current];
      if (!box || !rows) return;
      const above = box.getBoundingClientRect().top - rows.getBoundingClientRect().top;
      const from = Math.max(0, Math.floor(above / height) - MORE);
      const to = Math.max(from, Math.ceil((above + box.clientHeight) / height) + MORE);
      setView((was) => (was.from === from && was.to === to ? was : { from, to }));
    };
    look.current();
  });
  useLayoutEffect(() => {
    const box = scroller.current;
    if (!box) return;
    const see = (): void => look.current();
    const observer = new ResizeObserver(see);
    observer.observe(box);
    box.addEventListener('scroll', see, { passive: true });
    return () => {
      observer.disconnect();
      box.removeEventListener('scroll', see);
    };
  }, [scroller]);

  // The one that was chosen, here or on the lanes, is in view.
  useLayoutEffect(() => {
    const [box, rows] = [scroller.current, list.current];
    if (!box || !rows || found < 0) return;
    const top = rows.getBoundingClientRect().top - box.getBoundingClientRect().top + found * height;
    if (top < 0) box.scrollTop += top;
    else if (top + height > box.clientHeight) box.scrollTop += top + height - box.clientHeight;
  }, [at]); // eslint-disable-line react-hooks/exhaustive-deps

  const go = (to: number): void => {
    const next = pauses[Math.max(0, Math.min(pauses.length - 1, to))];
    if (next) usePauses.setState({ at: next.id });
  };
  const page = Math.max(1, view.to - view.from - 2 * MORE - 1);
  const keys: Record<string, () => void> = {
    ArrowDown: () => go(found < 0 ? 0 : active + 1),
    ArrowUp: () => go(active - 1),
    PageDown: () => go(active + page),
    PageUp: () => go(active - page),
    Home: () => go(0),
    End: () => go(pauses.length - 1),
    Enter: () => hearPause(pauses[active].id),
    ' ': () => keepPause(pauses[active].id),
  };
  const rows = pauses.slice(view.from, view.to);
  return (
    <>
      <p className="pauses__hint" id={`${id}-how`}>
        Press one to hear it, untick it to keep it.
      </p>
      <div
        ref={list}
        className="pauses__list"
        role="listbox"
        aria-label="Pauses"
        aria-description="Enter plays a pause, Space ticks it."
        aria-activedescendant={`${id}-${active}`}
        tabIndex={0}
        style={{ height: pauses.length * height }}
        onFocus={() => {
          if (found < 0) go(0);
        }}
        onKeyDown={(e) => {
          if (e.ctrlKey || e.metaKey || e.altKey || !Object.hasOwn(keys, e.key)) return;
          e.preventDefault();
          e.stopPropagation();
          if (e.repeat && (e.key === 'Enter' || e.key === ' ')) return;
          keys[e.key]();
        }}
      >
        {rows.map((pause, i) => {
          const n = view.from + i;
          const when = formatClock(pause.from / fps, true);
          return (
            <div
              key={pause.id}
              id={`${id}-${n}`}
              role="option"
              aria-label={`${when}, ${lasting((pause.to - pause.from) / fps)}`}
              aria-checked={!pause.kept}
              aria-selected={n === active}
              aria-setsize={pauses.length}
              aria-posinset={n + 1}
              className="pauses__row"
              data-kept={pause.kept || undefined}
              data-at={n === found || undefined}
              style={{ top: n * height, height }}
              onClick={(e) => {
                const box = (e.target as HTMLElement).closest('.pauses__keep');
                if (box || e.altKey) keepPause(pause.id);
                else hearPause(pause.id);
              }}
            >
              <span className="pauses__keep" {...tip(pause.kept ? 'It stays.' : 'Untick to keep it.')}>
                <span className={cx('pauses__box', !pause.kept && 'pauses__box--on')}>
                  {!pause.kept && <Check />}
                </span>
              </span>
              <span className="mono">{when}</span>
              {/* By how much the film gets shorter: less than the pause, as there stays room beside the words. */}
              <span className="pauses__lasts mono">
                {pause.kept ? '' : '−'}
                {lasts(pause, fps)} s
              </span>
            </div>
          );
        })}
      </div>
    </>
  );
}
