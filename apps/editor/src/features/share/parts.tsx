/**
 * What the screens around sharing have in common: the frame of a screen of its own, and the pieces
 * that say how connecting to the person's computer stands. The Share dialog shows the same pieces.
 */
import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { Logo } from '../../App';
import { Button } from '../../ui/core';
import { localSetting } from './device';

/** What the last of these screens said, if there has been one since the page was loaded. */
let last: string | null = null;

/**
 * A screen that is about one thing. What it says can change while somebody looks at it (`at` names
 * what it says now), and one can take the place of another. The keyboard and whoever listens are
 * then taken to the heading: what they were on is gone, and the heading says what has become of it.
 */
export function Screen({ at, title, children }: { at: string; title: ReactNode; children: ReactNode }) {
  const screen = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    const changed = last !== null && last !== at;
    last = at;
    // A dialog that is open over the screen keeps the keyboard, and hands it back by itself.
    const active = document.activeElement;
    if (changed && (!active || active === document.body || screen.current?.contains(active)))
      heading.current?.focus();
  }, [at]);
  return (
    <main className="screen" data-at={at} ref={screen}>
      <div className="screen__body">
        <Logo size={36} />
        <h1 className="screen__title" ref={heading} tabIndex={-1}>
          {title}
        </h1>
        {children}
      </div>
    </main>
  );
}

/** While the browser's question is up, which is not part of the page and easily overlooked. */
export function Asking({ onCancel }: { onCancel: () => void }) {
  return (
    <>
      <p className="steps__text">
        Look at the top of the window, next to the address, and press <b>Allow</b>.
      </p>
      <p className="steps__live">Waiting for your answer</p>
      <div className="sharing__actions">
        <Button size="lg" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </>
  );
}

/** The browser has been told no: where that is changed, in the words it uses itself. */
export function HowToAllow() {
  return (
    <>
      <p className="steps__text">Nothing is broken. To change it:</p>
      <ol className="steps__list">
        <li>Press the icon to the left of the address.</li>
        <li>
          Switch on <b>{localSetting()}</b>.
        </li>
        <li>
          Come back here and press <b>Try again</b>.
        </li>
      </ol>
    </>
  );
}
