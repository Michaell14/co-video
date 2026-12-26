/** What stands in the place of the editor when a project cannot be opened, and what can be done. */
import { useEffect, useState, type ReactNode } from 'react';
import { navigate } from '../../App';
import { isHosted } from '../../session/api';
import { useServerName, useSession, useSessionMeta } from '../../session/hooks';
import { ownServer } from '../../session/ownServer';
import { atStart } from '../../session/serverName';
import { NEEDS_NEWER_VERSION } from '../../session/sync';
import { Button } from '../../ui/core';
import { copyText } from './copy';
import { JoinDialog } from './JoinDialog';
import { Asking, BrowserFirst, Screen, ToProjects } from './parts';
import { CommandLine } from './Steps';
import { useConnecting } from './useConnecting';

/** A button that asks for another link, which is what most of these screens come down to. */
function PasteALink({ children, primary }: { children: ReactNode; primary?: boolean }) {
  const [pasting, setPasting] = useState(false);
  return (
    <>
      <Button variant={primary ? 'primary' : 'default'} size="lg" onClick={() => setPasting(true)}>
        {children}
      </Button>
      {pasting && <JoinDialog onClose={() => setPasting(false)} />}
    </>
  );
}

/** While a screen says that it keeps trying, it does so every few seconds. */
function useWaiting(): void {
  const session = useSession();
  useEffect(() => session.waitForServer(), [session]);
}

/** The project was not opened, and nothing of it is on this device. */
export function NotAvailable() {
  const session = useSession();
  const meta = useSessionMeta();
  const server = useServerName();
  // On a project its owner deleted the server has said its last word: the screen says so, and
  // there is nothing to wait for and nothing to ask again.
  const gone = meta.deleted;
  // The project is written in a way this build does not read. Asking the server again changes
  // nothing: only the page itself, loaded anew, can be a build that does.
  const outdated = !gone && !meta.unlisted && meta.notSaving === NEEDS_NEWER_VERSION;

  if (isHosted() && !gone && !meta.unlisted && !outdated) {
    if (meta.deniedBy === 'other-computer')
      return (
        <Screen at="other-computer" title="This project is not available">
          <p className="steps__text">
            This link leads to another computer than the one this project was shared from. Nothing was sent
            and nothing was changed. Ask the person who sent it.
          </p>
          <div className="sharing__actions">
            <PasteALink primary>Paste a new link</PasteALink>
            <ToProjects />
          </div>
        </Screen>
      );
    if (meta.deniedBy === 'needs-https')
      return (
        <Screen at="needs-https" title="This project is not available">
          <p className="steps__text">A shared project can only be opened on a page that came over HTTPS.</p>
          <div className="sharing__actions">
            <ToProjects />
          </div>
        </Screen>
      );
    // The address bar shows a project without its key, and is where many people copy from.
    if (meta.deniedBy === 'incomplete-link' || !session.seenAt)
      return (
        <Screen at="incomplete-link" title="This link is not complete">
          <p className="steps__text">
            The part that opens the project is missing. This happens when the address is copied from the
            browser’s bar. Ask for the link again, or send the one you were given.
          </p>
          <div className="sharing__actions">
            <PasteALink primary>Paste a link</PasteALink>
            <ToProjects />
          </div>
        </Screen>
      );
    if (meta.away) return session.seenAt.whose === 'mine' ? <OwnAway /> : <HostAway />;
  }

  return (
    <div className="splash">
      <div className="splash__title">This project is not available</div>
      <p className="splash__text">
        {gone
          ? `Its owner deleted it from ${server.full}: nothing of it is left there, and nothing of it is stored on this device.`
          : meta.unlisted
            ? `${atStart(server.full)} no longer accepts the link to it, and nothing of it is stored on this device.`
            : outdated
              ? NEEDS_NEWER_VERSION
              : `It is not stored on this device, and the link either expired or ${server.full} cannot be reached.`}
        {meta.unlisted && (
          <>
            <br />
            It has been removed from your projects.
          </>
        )}
      </p>
      {!gone && !outdated && !meta.online && (
        <div className="splash__label">Still trying to reach {server.short}…</div>
      )}
      <div className="splash__actions">
        {/* Every opening asks the server about the link again: a link that was refused for a
            while, or a server that was away, may answer differently now. */}
        {outdated ? (
          <Button variant="primary" onClick={() => window.location.reload()}>
            Reload
          </Button>
        ) : (
          !gone &&
          !meta.unlisted && (
            <Button variant="primary" onClick={() => session.onReload()}>
              Try again
            </Button>
          )
        )}
        <Button onClick={() => navigate(null)}>Back to projects</Button>
      </div>
    </div>
  );
}

const MESSAGE = 'Your Tandem link does not open for me. Could you start sharing and send me a new link?';

/** Somebody else's computer is off, or has another address by now. */
function HostAway() {
  const session = useSession();
  const { by } = session.seenAt ?? {};
  useWaiting();
  const server = useServerName();
  const who = by ?? 'the person who sent you the link';
  return (
    <Screen
      at="host-away"
      title={
        by ? `${atStart(server.full)} is not reachable` : 'The computer this project is on is not reachable'
      }
    >
      <p className="steps__text">
        This project opens straight from {by ? `${by}’s computer` : 'that computer'}, so it has to be on and
        sharing. This page keeps trying and opens the project by itself.
      </p>
      <p className="steps__text">
        {by
          ? `Has ${by} started sharing again since you got this link? Then the link is out of date and you need a new one.`
          : 'Has sharing been started again since you got this link? Then the link is out of date. Ask the person who sent you the link for a new one.'}
      </p>
      <p className="steps__live">Still trying to connect.</p>
      <div className="sharing__actions">
        <Button
          variant="primary"
          size="lg"
          onClick={() => void copyText(MESSAGE, `Message copied. Send it to ${who}.`)}
        >
          {by ? `Copy a message for ${by}` : 'Copy a message'}
        </Button>
        <PasteALink>Paste a new link</PasteALink>
        <ToProjects />
      </div>
    </Screen>
  );
}

/** It is on this person's own computer, and sharing does not run there. */
function OwnAway() {
  const meta = useSessionMeta();
  const { state, connect, reset } = useConnecting();
  const own = ownServer.get();
  useWaiting();
  const press = (): void => {
    if (own) void connect(own);
  };
  if (state.step === 'asking')
    return (
      <Screen at="asking" title="Your browser is asking">
        <Asking onCancel={reset} />
      </Screen>
    );
  if (meta.away === 'ask' || meta.away === 'refused')
    return <BrowserFirst place={meta.away} connecting={state.step} onConnect={press} />;
  return (
    <Screen at="own-away" title="Sharing is not running">
      <p className="steps__text">
        This project is on your computer, and not in this browser. Open the command window, paste this line
        and press Enter.
      </p>
      <CommandLine />
      <p className="steps__live">Waiting for your computer.</p>
      <div className="sharing__actions">
        <ToProjects />
      </div>
    </Screen>
  );
}
