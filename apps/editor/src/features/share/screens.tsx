/**
 * The screens around sharing from one's own computer that belong to no project: connecting the
 * hosted editor to the person's server, and what the address of a server itself shows.
 */
import { useEffect, useRef, useState } from 'react';
import { confirm } from '../../ui/confirm';
import { Button, toast } from '../../ui/core';
import type { ConnectLink } from '../../session/links';
import {
  connectOwnServer,
  connectsByItself,
  mayGoOverInternet,
  targetHere,
  targetOverInternet,
  type ConnectOutcome,
  type ConnectTarget,
} from '../../session/ownServer';

const SAYS: Record<ConnectOutcome['step'], string> = {
  connected: 'Your computer is connected.',
  replaces: 'Another computer is connected already.',
  refused: 'Your browser does not let this page reach programs on this computer.',
  nobody: 'Nothing answers on this computer. Is the window with the sharing command still open?',
  odd: 'Something else answers there, and not Tandem.',
  other: 'Another Tandem server answers there than the one this link is for.',
  unaddressed: 'The server there does not know this address.',
  key: 'The server does not take the key in this link. Use the link its window shows now.',
  insecure: 'This page has to come over HTTPS to connect to your computer.',
  cancelled: 'Not connected.',
};

/** `#/connect`: hands this browser the key of the person's own server, once they press for it. */
export function ConnectScreen({ link }: { link: ConnectLink }) {
  const [outcome, setOutcome] = useState<ConnectOutcome | null>(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const cancel = useRef<AbortController | null>(null);
  const here = targetHere(link);
  const away = targetOverInternet(link);

  const connect = async (target: ConnectTarget, replace = false): Promise<void> => {
    const giveUp = new AbortController();
    cancel.current = giveUp;
    setBusy(true);
    let came = await connectOwnServer(target, { cancel: giveUp.signal, replace, onQuestion: setAsking });
    if (giveUp.signal.aborted) return;
    if (came.step === 'replaces') {
      const sure = await confirm({
        title: 'Replace the connected computer?',
        message: `This editor shares from ${came.own.base} now. New projects would be shared from ${target.base} instead.`,
        confirmLabel: 'Replace',
        signal: giveUp.signal,
      });
      if (sure)
        came = await connectOwnServer(target, {
          cancel: giveUp.signal,
          replace: true,
          onQuestion: setAsking,
        });
      if (giveUp.signal.aborted) return;
    }
    setBusy(false);
    setAsking(false);
    setOutcome(came);
    if (came.step === 'connected') {
      toast(SAYS.connected, 'success');
      // The key goes from the address once it is kept, and not before: a reload goes on from here.
      location.replace('#/');
    }
  };

  useEffect(() => {
    let left = false;
    if (here) void connectsByItself(here).then((may) => may && !left && void connect(here));
    return () => {
      left = true;
      cancel.current?.abort();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="splash" role="main">
      <h1>Connect your computer</h1>
      {!here && !away && <p>This link is not complete. Copy all of it from the window where sharing runs.</p>}
      <p role="status">
        {asking
          ? 'Your browser asks whether this page may reach programs on this computer. Allow it.'
          : outcome && SAYS[outcome.step]}
      </p>
      {here && (
        <Button variant="primary" size="lg" busy={busy} onClick={() => void connect(here)}>
          Connect
        </Button>
      )}
      {away && (!here || (outcome && mayGoOverInternet(outcome))) && (
        <Button size="lg" disabled={busy} onClick={() => void connect(away)}>
          Connect over the internet instead ({new URL(away.base).host})
        </Button>
      )}
      <Button onClick={() => (location.hash = '#/')}>To the projects</Button>
    </div>
  );
}

/** `#/shared`: somebody opened the address of a server without a link to a project. */
export function SharedScreen() {
  return (
    <div className="splash" role="main">
      <h1>Someone shares projects from here</h1>
      <p>To open one, use the link they sent you.</p>
      <Button onClick={() => (location.hash = '#/')}>To the projects</Button>
    </div>
  );
}
