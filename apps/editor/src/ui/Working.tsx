/** Work that takes a while: what is done, how far it is, and "Stop" (`state/working.ts`). */
import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { useWorkElsewhere, type Work } from '../state/working';
import { Button, ToastLayer } from './core';
import { handFocus } from './layers';

/** The line for a panel. The panel has it with `useWorkHere`, and then there is no notice as well. */
export function Working({ work }: { work: Work }) {
  const { name, part, stopping, stop } = work;
  const percent = part === null ? null : Math.round(part * 100);
  const line = useRef<HTMLDivElement>(null);
  /** Where the keyboard was before it came to "Stop". */
  const from = useRef<Element | null>(null);
  useLayoutEffect(() => {
    const el = line.current;
    // The end takes the button away, also from under the keyboard.
    return () => {
      const on = document.activeElement;
      if (on instanceof HTMLElement && el?.contains(on))
        handFocus(on, () =>
          from.current instanceof HTMLElement && from.current.isConnected ? from.current : null,
        );
    };
  }, []);
  return (
    <div className="working" ref={line}>
      <div className="working__words">
        <span>{stopping ? 'Stopping…' : name}</span>
        {percent !== null && !stopping && (
          <span className="mono" aria-hidden>
            {percent} %
          </span>
        )}
      </div>
      <div
        className="progress"
        role="progressbar"
        // Heard when somebody comes to it, and not a hundred times by itself.
        aria-live="off"
        aria-label={name}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent ?? undefined}
        data-unknown={percent === null || undefined}
      >
        <i style={{ width: percent === null ? undefined : `${percent}%` }} />
      </div>
      <Button
        size="sm"
        busy={stopping}
        onClick={stop}
        onFocus={(e) => {
          if (!line.current?.contains(e.relatedTarget)) from.current = e.relatedTarget;
        }}
      >
        Stop
      </Button>
    </div>
  );
}

/**
 * The notices, with one that stays for work whose panel is not open. `also` is another that stays, for as
 * long as it is given.
 */
export function Notices({ also }: { also?: ReactNode }) {
  const work = useWorkElsewhere();
  return (
    <ToastLayer
      staying={
        (work || also) && (
          <>
            {work && (
              <div className="toast toast--working">
                <Working work={work} />
              </div>
            )}
            {also}
          </>
        )
      }
    />
  );
}
