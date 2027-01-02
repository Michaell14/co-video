/**
 * `#/connect`: hands this browser the key of the person's own computer, which is what lets it
 * share projects from there. The sharing program opens this page as it starts. Without a link it
 * says how things stand: connected, not running, or how to begin.
 */
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { canEdit } from '@tandem/core';
import { navigate } from '../../App';
import { isHosted, serverOf } from '../../session/api';
import { makeInvite } from '../../session/invite';
import type { ConnectLink } from '../../session/links';
import { isLocalAddress, localPermission, pageIsLocal } from '../../session/localNetwork';
import { openShareAt } from '../../session/moves';
import {
  connectsByItself,
  isOverInternet,
  mayGoOverInternet,
  ownServer,
  targetHere,
  targetOverInternet,
  type ConnectTarget,
  type OwnServer,
} from '../../session/ownServer';
import { whereabouts } from '../../session/place';
import { registry, type ProjectEntry } from '../../session/registry';
import { nameServer, whyFailed } from '../../session/serverName';
import { Button, toast } from '../../ui/core';
import { copyText, SELECTED_INSTEAD, toClipboard } from './copy';
import { browserHere } from './device';
import { linkCopied } from '../collab/roles';
import { PasteALink } from './JoinDialog';
import {
  Asking,
  BrowserFirst,
  HowToAllow,
  NOT_YET,
  NotYet,
  OUT_OF_REACH,
  OutOfReach,
  Screen,
  ToProjects,
} from './parts';
import { CommandLine, Steps } from './Steps';
import { useConnecting } from './useConnecting';
import { useOpenElsewhere } from './useOpenElsewhere';
import { usePlace } from './usePlace';

/** The address that connects another browser to the same computer: what the command window shows. */
function addressOf({ base, serverId, key }: OwnServer): string {
  const page = new URL(location.href);
  const params = new URLSearchParams();
  if (isLocalAddress(base)) params.set('l', new URL(base).port || '80');
  else if (base) params.set('s', base);
  params.set('k', key);
  if (serverId) params.set('v', serverId);
  page.hash = `#/connect?${params}`;
  return page.href;
}

const CopyAddress = ({ address }: { address: string }) => (
  <button
    type="button"
    className="link"
    onClick={() => void copyText(address, 'Address copied. Open it in the other browser.')}
  >
    Copy this address
  </button>
);

export function ConnectScreen({ link }: { link: ConnectLink }) {
  const { state, connect, reset } = useConnecting();
  const here = targetHere(link);
  const away = targetOverInternet(link);
  const empty = !link.key && !link.port && !link.server && !link.serverId;
  // Safari lets no website talk to a program on the same computer, and asks nobody.
  const blocked = !!here && isHosted() && browserHere().kind === 'safari' && !pageIsLocal();
  const [overInternet, setOverInternet] = useState(false);
  // Whoever has said yes before is not asked again, and is not told to expect it.
  const [allowed, setAllowed] = useState(false);
  useEffect(() => void localPermission().then((says) => setAllowed(says === 'granted')), []);
  const [tried, setTried] = useState<ConnectTarget | null>(null);

  const go = (target: ConnectTarget): void => {
    setTried(target);
    void connect(target);
  };

  // Another link on the same screen, pasted or opened from the command window, begins afresh. The
  // link leaves the address once it is used, and that is no other link.
  const known = `${link.key} ${link.port} ${link.server} ${link.serverId}`;
  const began = useRef(known);
  useEffect(() => {
    let left = false;
    if (began.current !== known && !empty) {
      began.current = known;
      setOverInternet(false);
      reset();
    }
    if (here && !blocked) void connectsByItself(here).then((may) => may && !left && go(here));
    return () => void (left = true);
  }, [known]); // eslint-disable-line react-hooks/exhaustive-deps

  // The key goes from the address once it is kept, and not before: until then a reload goes on
  // from here. This screen stays, and says what can be done now.
  const connected = state.step === 'connected';
  useEffect(() => {
    if (connected && location.hash !== '#/connect') location.replace('#/connect');
  }, [connected]);

  if (connected || empty) return <HowItStands connected={connected} />;
  if (!here && !away)
    return (
      <Screen at="incomplete" title="This address is not complete">
        <p className="steps__text">
          A part of it is missing. Copy all of it from the command window, and open it here.
        </p>
        <div className="sharing__actions">
          <ToProjects />
        </div>
      </Screen>
    );

  const title = 'Connect this browser to your computer';
  const busy = state.step === 'trying';
  const internet = away && (
    <Button size="lg" onClick={() => (setOverInternet(true), reset())}>
      Connect over the internet instead
    </Button>
  );
  const again = tried && (
    <Button variant="primary" size="lg" onClick={() => go(tried)}>
      Try again
    </Button>
  );

  switch (state.step) {
    case 'asking':
      return (
        <Screen at="asking" title="Your browser is asking">
          <Asking onCancel={reset} />
        </Screen>
      );
    case 'refused':
      return (
        <Screen at="refused" title="The browser does not allow it yet">
          <HowToAllow />
          <div className="sharing__actions">
            {again}
            {internet}
          </div>
          {internet && (
            <p className="screen__small">
              Over the internet works as well. Your videos then go out and come back, so large files take
              longer.
            </p>
          )}
        </Screen>
      );
    case 'unanswered':
      return (
        <Screen at="unanswered" title={NOT_YET}>
          <NotYet />
          <div className="sharing__actions">
            {again}
            {internet}
          </div>
          <NotYours />
        </Screen>
      );
    case 'nobody':
    case 'odd':
    case 'unaddressed':
      return (
        <Screen at={state.step} title="The sharing program does not answer">
          <p className="steps__text">
            {state.step === 'nobody'
              ? 'Is its window still open? If not, start it again with this line. It then opens a new page like this one.'
              : 'Something else answers in its place, or it is only just starting. If trying again does not help, start it again with this line. It then opens a new page like this one.'}
          </p>
          <CommandLine />
          <div className="sharing__actions">
            {again}
            {tried && isLocalAddress(tried.base) && mayGoOverInternet(state) && internet}
          </div>
          <NotYours />
        </Screen>
      );
    case 'other':
      return (
        <Screen at="other" title="This link does not belong to the sharing that runs on this computer">
          <p className="steps__text">
            Nothing was sent and nothing was changed. If you started sharing again, use the page that opened
            then. If somebody sent you this link, do not use it: ask them for the link from Share.
          </p>
          <div className="sharing__actions">
            <ToProjects />
          </div>
        </Screen>
      );
    case 'key':
      return (
        <Screen at="key" title="This address is out of date">
          <p className="steps__text">
            Your computer has a new key since. Copy the address that its command window shows now, and open it
            here.
          </p>
          <div className="sharing__actions">
            <ToProjects />
          </div>
        </Screen>
      );
    case 'insecure':
      return (
        <Screen at="insecure" title="This page cannot connect">
          <p className="steps__text">
            It did not come over HTTPS, and without that no computer can be told from another. Open the
            address that begins with https.
          </p>
          <div className="sharing__actions">
            <ToProjects />
          </div>
        </Screen>
      );
  }

  // Before the press, and while it is under way.
  if (away && (!here || blocked || overInternet)) {
    const { host } = new URL(away.base);
    return (
      <Screen at="internet" title={title}>
        <p className="steps__text">
          {blocked && !overInternet
            ? 'Safari does not let a website talk to a program on the same computer. It works over the internet instead. Large files take longer that way. Chrome and Edge do not have this limit.'
            : 'This connects over the internet. Your videos then go out and come back, so large files take longer.'}
        </p>
        <p className="screen__host">{host}</p>
        <p className="steps__text">
          Projects you share will be stored there. Connect only if this name is in the address that your own
          command window shows.
        </p>
        <div className="sharing__actions">
          <Button variant="primary" size="lg" busy={busy} onClick={() => go(away)}>
            Connect to {host}
          </Button>
          {overInternet && here && (
            <Button variant="ghost" size="lg" onClick={() => (setOverInternet(false), reset())}>
              Back
            </Button>
          )}
        </div>
        <NotYours />
      </Screen>
    );
  }
  return (
    <Screen at="before" title={title}>
      <p className="steps__text">The sharing program is running. One press joins it to the editor.</p>
      {isHosted() && !allowed && (
        <p className="steps__text">
          Your browser will ask if this site may <b>Access other apps and services on this device</b>. Press{' '}
          <b>Allow</b>. It means the program you have just started.
        </p>
      )}
      <div className="sharing__actions">
        <Button variant="primary" size="lg" busy={busy} onClick={() => here && go(here)}>
          {busy ? 'Connecting…' : 'Connect'}
        </Button>
      </div>
      <p className="screen__small">
        Do you edit in another browser? Open this page there: <CopyAddress address={location.href} />
      </p>
      <NotYours />
    </Screen>
  );
}

/** For whoever is no host: otherwise a press on Connect leaves them with a program to start. */
const NotYours = () => (
  <p className="screen__small">
    Did a friend send you this page? It is only for the person who shares. Ask them for the link from Share.
  </p>
);

/**
 * How things stand with the computer this browser shares from. This is the page the sharing program
 * opens, and it stays open for as long as somebody leaves it: it notices when sharing stops.
 * `connected`: it answered a moment ago, and need not be looked for first.
 */
function HowItStands({ connected }: { connected: boolean }) {
  const place = usePlace(true) ?? (connected ? 'ready' : null);
  const own = useSyncExternalStore(ownServer.subscribe, ownServer.get);
  const { state, connect, reset } = useConnecting();

  if (state.step === 'asking')
    return (
      <Screen at="asking" title="Your browser is asking">
        <Asking onCancel={reset} />
      </Screen>
    );
  if (own && place === 'ready') return <Connected own={own} />;
  if (own && (place === 'ask' || place === 'refused'))
    return <BrowserFirst place={place} connecting={state.step} onConnect={() => void connect(own)} />;
  if (own && place === 'away' && isOverInternet(own))
    return (
      <Screen at="out-of-reach" title={OUT_OF_REACH}>
        <OutOfReach />
        <p className="steps__live">Waiting for your computer.</p>
        <div className="sharing__actions">
          <ToProjects />
        </div>
      </Screen>
    );
  if (own && place === 'away')
    return (
      <Screen at="away" title="Sharing is not running">
        <p className="steps__text">
          Friends cannot open your projects or send you changes until you start it again. Open the command
          window, paste this line and press Enter.
        </p>
        <CommandLine />
        <p className="steps__live">Waiting for your computer.</p>
        <div className="sharing__actions">
          <ToProjects />
        </div>
      </Screen>
    );
  if (place === null)
    return (
      <Screen at="looking" title="Looking for your computer…">
        {null}
      </Screen>
    );
  if (place === 'key')
    return (
      <Screen at="key-needed" title="One more step">
        <p className="steps__text">
          To share from here, open the address that the command window shows. It has the key in it.
        </p>
        <div className="sharing__actions">
          <ToProjects />
        </div>
      </Screen>
    );
  if (place === 'ready' || place === 'closed')
    return (
      <Screen
        at="nothing-to-do"
        title={place === 'ready' ? 'Nothing to connect' : 'Nothing can be shared from here'}
      >
        <p className="steps__text">
          {place === 'ready'
            ? 'This editor can share already. Open a project and press Share.'
            : 'This server does not take new projects.'}
        </p>
        <div className="sharing__actions">
          <ToProjects />
        </div>
      </Screen>
    );
  return (
    <Screen at="steps" title="Edit with friends">
      <Steps />
      <div className="sharing__actions">
        <ToProjects />
      </div>
    </Screen>
  );
}

/** Connected: every project of this browser with what can be done with it now. */
function Connected({ own }: { own: OwnServer }) {
  const projects = useSyncExternalStore(registry.subscribe, registry.snapshot);
  const elsewhere = useOpenElsewhere();
  const byDate = projects.slice().sort((a, b) => b.updatedAt - a.updatedAt);
  const mine = (p: ProjectEntry): boolean =>
    !!p.token && (!p.role || canEdit(p.role)) && whereabouts(p)?.whose !== 'theirs';
  const shared = byDate.filter(mine);
  const local = byDate.filter((p) => !p.token && !registry.linkAside(p.id));
  const waiting = local.some((p) => elsewhere.has(p.id));

  const share = (p: ProjectEntry): void => {
    openShareAt(p.id);
    navigate(p.id);
  };

  return (
    <Screen at="connected" title="Your computer is connected">
      {waiting && (
        <p className="steps__text">
          Go back to the tab with your project and press <b>Share this project</b>. You can close this page.
        </p>
      )}
      {shared.length > 0 && (
        <Projects heading="Shared before">
          {shared.map((p) => (
            <SharedProject key={p.id} project={p} elsewhere={elsewhere.has(p.id)} />
          ))}
        </Projects>
      )}
      {shared.length > 0 && (
        <p className="screen__small">
          A link from here lets people change everything. For somebody who should only comment or watch, open
          the project, press <b>Share</b> and choose first.
        </p>
      )}
      {local.length > 0 && (
        <Projects heading="Only on this computer">
          {local.map((p) => (
            <li key={p.id} className="sharing__project">
              <span className="sharing__name" dir="auto">
                {p.name}
              </span>
              {elsewhere.has(p.id) ? (
                <span className="sharing__note">Open in another tab</span>
              ) : (
                <Button aria-label={`Share ${p.name}`} onClick={() => share(p)}>
                  Share
                </Button>
              )}
            </li>
          ))}
        </Projects>
      )}
      {projects.length === 0 && (
        <>
          <p className="steps__text">
            There are no projects in this browser. If you made yours in another browser, open this page there.{' '}
            <CopyAddress address={addressOf(own)} />
          </p>
          <p className="steps__text">
            Have you shared projects from this computer before? They are still on it. Paste a link you sent to
            a friend, also an old one, and the project is in this browser again.
          </p>
        </>
      )}
      <div className="sharing__actions">
        {projects.length === 0 ? (
          <>
            <Button variant="primary" size="lg" onClick={() => navigate(null)}>
              Start a new project
            </Button>
            <PasteALink>Paste a link</PasteALink>
          </>
        ) : (
          <Button size="lg" onClick={() => navigate(null)}>
            Go to your projects
          </Button>
        )}
      </div>
      <p className="screen__small">
        Keep the command window open and the computer awake while you work together. Closing the window stops
        sharing. Nothing is lost.
      </p>
    </Screen>
  );
}

const Projects = ({ heading, children }: { heading: string; children: ReactNode }) => (
  <section className="sharing__projects">
    <h2 className="sharing__heading">{heading}</h2>
    <ul>{children}</ul>
  </section>
);

/** One that friends know already. Its address may be a new one since, so the link is made afresh. */
function SharedProject({ project: p, elsewhere }: { project: ProjectEntry; elsewhere: boolean }) {
  const [busy, setBusy] = useState(false);
  // Shown only where the browser does not copy it: it can be copied from there by hand.
  const [link, setLink] = useState<string | null>(null);
  const text = useRef<HTMLElement>(null);
  useEffect(() => {
    if (link && text.current) getSelection()?.selectAllChildren(text.current);
  }, [link]);

  const copy = async (): Promise<void> => {
    const server = serverOf(p);
    if (!server || !p.token) return;
    const name = nameServer(whereabouts(p));
    setBusy(true);
    try {
      const made = await makeInvite(server, p.id, p.token, 'editor', name);
      const copied = await toClipboard(made.link);
      setLink(copied ? null : made.link);
      if (copied) toast(linkCopied('editor', p.name), 'success');
      else toast(SELECTED_INSTEAD);
    } catch (err) {
      toast(whyFailed(err, name, 'Could not create a link'), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="sharing__project">
      <span className="sharing__name" dir="auto">
        {p.name}
      </span>
      <Button aria-label={`Copy new link to ${p.name}`} busy={busy} onClick={() => void copy()}>
        Copy new link
      </Button>
      {elsewhere ? (
        <span className="sharing__note">Open in another tab</span>
      ) : (
        <Button aria-label={`Open ${p.name}`} onClick={() => navigate(p.id)}>
          Open
        </Button>
      )}
      {link && (
        <code className="line__text sharing__link" ref={text}>
          {link}
        </code>
      )}
    </li>
  );
}
