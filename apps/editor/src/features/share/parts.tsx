/**
 * What the screens around sharing have in common: the frame of a screen of its own, and the pieces
 * that say how connecting to the person's computer stands. The Share dialog shows the same pieces.
 */
import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { Logo, navigate } from '../../App';
import { Button } from '../../ui/core';
import { localSetting } from './device';
import { CommandLine } from './Steps';
import type { Connecting } from './useConnecting';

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

export const ToProjects = () => (
  <Button size="lg" onClick={() => navigate(null)}>
    Back to projects
  </Button>
);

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

/** The heading over `NotYet`. */
export const NOT_YET = 'Not connected yet';

/**
 * Nothing came of connecting, and the browser has no answer to its question. Whether the question was
 * closed or the program is not running cannot be told apart, so both are said.
 */
export function NotYet() {
  return (
    <ol className="steps__list">
      <li>
        Your browser asks if this site may <b>Access other apps and services on this device</b>. Press{' '}
        <b>Allow</b>. If the question is gone, press <b>Try again</b>.
      </li>
      <li>
        The command window has to be open. If it is not, start it with this line. It then opens a new page.
        <CommandLine aside />
      </li>
    </ol>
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

/** The heading over `OutOfReach`. */
export const OUT_OF_REACH = 'Your computer cannot be reached';

/**
 * Nobody answers where this browser is connected to over the internet. Sharing may have stopped, or
 * have another address since: that cannot be told apart from here, so both are said.
 */
export function OutOfReach() {
  return (
    <ol className="steps__list">
      <li>
        Is the command window still open? Then sharing may have a new address. Copy the one that it shows and
        open it in this browser.
      </li>
      <li>
        If it is closed, open one on your computer, paste this line and press Enter. Then open the address
        that it shows.
        <CommandLine aside />
      </li>
    </ol>
  );
}

/**
 * The screen for when only the browser stands between this page and the person's computer: it has a
 * question to ask first (`ask`), or has had a no for an answer (`refused`).
 */
export function BrowserFirst({
  place,
  connecting,
  onConnect,
}: {
  place: 'ask' | 'refused';
  connecting: Connecting['step'];
  onConnect: () => void;
}) {
  const at =
    place === 'refused' || connecting === 'refused'
      ? 'refused'
      : connecting === 'unanswered'
        ? 'unanswered'
        : 'before';
  const title = {
    refused: 'The browser does not allow it yet',
    unanswered: NOT_YET,
    before: 'Connect this browser to your computer',
  }[at];
  return (
    <Screen at={at} title={title}>
      {at === 'refused' ? (
        <HowToAllow />
      ) : at === 'unanswered' ? (
        <NotYet />
      ) : (
        <p className="steps__text">
          Your browser will ask if this site may <b>Access other apps and services on this device</b>. Press{' '}
          <b>Allow</b>. It means the program that shares your projects.
        </p>
      )}
      <div className="sharing__actions">
        <Button variant="primary" size="lg" busy={connecting === 'trying'} onClick={onConnect}>
          {at === 'before' ? 'Connect' : 'Try again'}
        </Button>
        <ToProjects />
      </div>
    </Screen>
  );
}
