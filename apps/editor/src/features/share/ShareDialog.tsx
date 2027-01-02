/**
 * The way from a project that is on this device only to one that friends work on, and what stands
 * in between. The dialog is one of a number of things, and becomes the next by itself as the
 * person's computer connects, goes and comes back: `Stage` says which there are.
 */
import {
  CloudOff,
  Copy,
  KeyRound,
  Link2,
  MonitorOff,
  RotateCcw,
  ShieldCheck,
  UploadCloud,
} from 'lucide-react';
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from 'react';
import { canEdit, initials } from '@tandem/core';
import { navigate } from '../../App';
import { ApiError, isHosted } from '../../session/api';
import { usePeers, useServerName, useSession, useSessionMeta } from '../../session/hooks';
import { onlyOnThisComputer } from '../../session/links';
import { pageIsLocal } from '../../session/localNetwork';
import { openShareAt } from '../../session/moves';
import { isOverInternet, ownServer, type OwnServer } from '../../session/ownServer';
import { registry, typedName } from '../../session/registry';
import { atStart, cannotReach, nameServer, whyFailed } from '../../session/serverName';
import { isUnkept, type SessionMeta } from '../../session/session';
import { confirm } from '../../ui/confirm';
import { Button, Dialog, Segmented, TextField, toast } from '../../ui/core';
import { focusables, handFocus } from '../../ui/layers';
import { linkCopied, ROLE_COPY, roleLabel, type LinkRole } from '../collab/roles';
import { toClipboard } from './copy';
import { HiddenNote } from './HiddenNote';
import { JoinDialog } from './JoinDialog';
import { Asking, HowToAllow, NOT_YET, NotYet, OUT_OF_REACH, OutOfReach } from './parts';
import { CommandLine, Steps } from './Steps';
import { useConnecting, type Connecting } from './useConnecting';
import { useLasting } from './useLasting';
import '../collab/collab.css';

/**
 * What the dialog shows.
 *
 *  - `refused-link`: the server turned down this project's link, and the link is kept aside.
 *  - `looking`: whether the person's computer is there is being found out.
 *  - `steps`: there is no computer to share from yet, and this is how to begin.
 *  - `away`: there is one, and sharing does not run on it.
 *  - `ask`, `asking`, `unanswered`, `refused`: it is this one, and the browser wants to be asked, is
 *    asking, has had no answer, or has been told no.
 *  - `ready`: it is connected, and the project can be shared from it.
 *  - `publish`: the same in an editor that belongs to a server.
 *  - `key`, `closed`, `no-server`: that server wants its key first, takes no projects, or is not there.
 *  - `shared`: the project is shared. Links are made here.
 *  - `guest-away`: it is shared from somebody else's computer, which cannot be reached.
 *  - `insecure`: this page came over plain HTTP, and cannot tell one computer from another.
 */
type Stage =
  | 'refused-link'
  | 'looking'
  | 'steps'
  | 'away'
  | 'ask'
  | 'asking'
  | 'unanswered'
  | 'refused'
  | 'ready'
  | 'publish'
  | 'key'
  | 'closed'
  | 'no-server'
  | 'shared'
  | 'guest-away'
  | 'insecure';

/** The stages that a server can end by being there, which is looked for while they are on show. */
const WAITS = new Set<Stage>([
  'looking',
  'steps',
  'away',
  'ask',
  'unanswered',
  'refused',
  'key',
  'no-server',
  'guest-away',
]);

/**
 * How often it is asked what address the project's server has, while links to it can be made. A
 * tunnel can get another one at any time, and the links there are lead nowhere from then on.
 */
const LOOK_AT_ADDRESS_MS = 3000;

/** The project that was shared from here a moment ago, under the id it got: its dialog goes on. */
let justShared: string | null = null;

interface Standing {
  meta: SessionMeta;
  own: OwnServer | null;
  /** Whether this person runs the server that the project is on, or would be. */
  host: boolean;
  /** The home server has been out of reach for a moment. The hosted editor says so itself. */
  homeAway: boolean;
  connecting: Connecting['step'];
  looked: boolean;
}

function stageOf({ meta, own, host, homeAway, connecting, looked }: Standing): Stage {
  const hosted = isHosted();
  // What stands between this browser and a computer of the person's own.
  const reaching = (trouble: 'ask' | 'refused' | 'away'): Stage => {
    if (connecting === 'asking') return 'asking';
    // The browser may have been told otherwise since, and then it is no longer what is in the way.
    if (trouble !== 'away' && (connecting === 'refused' || connecting === 'unanswered')) return connecting;
    if (connecting === 'before' || connecting === 'trying') return trouble;
    return connecting === 'connected' ? 'looking' : 'away';
  };
  if (!meta.shared && meta.refusedLink) return 'refused-link';
  if (meta.shared) {
    const away = hosted ? meta.away : homeAway && own ? 'silent' : null;
    if (!away) return 'shared';
    if (away === 'insecure') return 'insecure';
    if (!host) return 'guest-away';
    return reaching(away === 'ask' || away === 'refused' ? away : 'away');
  }
  if (meta.place === 'ready') return hosted ? 'ready' : 'publish';
  // Whether a computer that is known is there takes a moment to find out.
  if (hosted && own && meta.place === 'away' && !looked) return 'looking';
  switch (meta.place) {
    case 'none':
      return 'steps';
    case 'ask':
    case 'refused':
      return reaching(meta.place);
    case 'away':
      return own ? reaching('away') : hosted || pageIsLocal() ? 'steps' : 'no-server';
    default:
      return meta.place;
  }
}

/**
 * Where the keyboard goes in content that has changed: its first control or, where it has none, all
 * of it. That is where a dialog puts it on opening.
 */
const firstStop = (content: HTMLElement): HTMLElement | null =>
  focusables(content)[0] ?? content.closest<HTMLElement>('.dialog__body');

export function ShareDialog({ onClose }: { onClose: () => void }) {
  const session = useSession();
  const meta = useSessionMeta();
  const server = useServerName();
  const own = useSyncExternalStore(ownServer.subscribe, ownServer.get);
  const { state: connecting, connect, reset } = useConnecting();
  const [looked, setLooked] = useState(false);
  useEffect(() => {
    let left = false;
    void session.lookAtPlace().then(() => !left && setLooked(true));
    return () => void (left = true);
  }, [session]);
  const homeAway = useLasting(!isHosted() && meta.shared && meta.status !== 'connected', 1500);
  const whose = session.whereabouts?.whose;
  const host = whose !== 'theirs' && own !== null;
  const stage = stageOf({ meta, own, host, homeAway, connecting: connecting.step, looked });

  const waits = WAITS.has(stage);
  useEffect(() => (waits ? session.waitForServer() : undefined), [session, waits]);

  const titles: Record<Stage, string> = {
    'refused-link': 'Share project',
    looking: 'Share project',
    steps: 'Edit this with friends',
    away: isOverInternet(own) ? OUT_OF_REACH : 'Sharing is not running',
    ask: 'Connect this browser to your computer',
    asking: 'Your browser is asking',
    unanswered: NOT_YET,
    refused: 'The browser does not allow it yet',
    ready: 'Your computer is connected',
    publish: 'Share project',
    key: 'Share project',
    closed: 'Share project',
    'no-server': 'Share project',
    shared: 'Share project',
    'guest-away': session.whereabouts?.by
      ? `${atStart(server.full)} is not reachable`
      : 'The computer this project is on is not reachable',
    insecure: 'Share project',
  };

  // The dialog has become another one while it was open. The keyboard goes on at the first thing to
  // do there, unless it is on something that is still here. What has happened is said once.
  const content = useRef<HTMLDivElement>(null);
  const shown = useRef(stage);
  const [news, setNews] = useState('');
  // It opens with the keyboard on what is to be done first, where that is not simply the first control.
  useLayoutEffect(() => {
    if (shown.current !== 'shared') content.current?.querySelector<HTMLElement>('[data-first]')?.focus();
  }, []);
  useLayoutEffect(() => {
    const before = shown.current;
    if (before === stage) return;
    shown.current = stage;
    setNews(stage === 'shared' ? 'This project is shared.' : `${titles[stage]}.`);
    const active = document.activeElement;
    const here = content.current;
    if (!here || (active && !active.contains(here))) return;
    // A link that is good again leads to the dialog as it is, and not to anything in it to be done.
    const next = before === 'refused-link' ? null : here.querySelector<HTMLElement>('[data-first]');
    (next ?? firstStop(here))?.focus();
  }, [stage]); // eslint-disable-line react-hooks/exhaustive-deps

  const press = (): void => {
    if (own) void connect(own);
  };

  let body: ReactNode;
  switch (stage) {
    case 'refused-link':
      body = <RefusedLink content={content} />;
      break;
    case 'looking':
      body = <p className="steps__live">Looking for your computer…</p>;
      break;
    case 'steps':
      body = <Steps />;
      break;
    case 'away':
      body = (
        <div className="sharing">
          {isOverInternet(own) ? (
            <OutOfReach />
          ) : (
            <>
              <p className="steps__text">
                Friends cannot open the project or send you changes until you start it again. Open the command
                window, paste this line and press Enter.
              </p>
              <CommandLine />
            </>
          )}
          {meta.shared && (
            <p className="steps__text">Afterwards your friends need a new link. You get it here.</p>
          )}
          <p className="steps__live">Waiting for your computer.</p>
        </div>
      );
      break;
    case 'ask':
      body = (
        <div className="sharing">
          <p className="steps__text">
            Your browser will ask if this site may <b>Access other apps and services on this device</b>. Press{' '}
            <b>Allow</b>. It means the program that shares your projects.
          </p>
          <div className="sharing__actions">
            <Button variant="primary" size="lg" busy={connecting.step === 'trying'} onClick={press}>
              {connecting.step === 'trying' ? 'Connecting…' : 'Connect'}
            </Button>
          </div>
        </div>
      );
      break;
    case 'asking':
      body = (
        <div className="sharing">
          <Asking onCancel={reset} />
        </div>
      );
      break;
    case 'unanswered':
    case 'refused':
      body = (
        <div className="sharing">
          {stage === 'refused' ? <HowToAllow /> : <NotYet />}
          <div className="sharing__actions">
            <Button
              variant="primary"
              size="lg"
              data-first
              busy={connecting.step === 'trying'}
              onClick={press}
            >
              Try again
            </Button>
          </div>
        </div>
      );
      break;
    case 'ready':
      body = <ShareThis onClose={onClose} />;
      break;
    case 'publish':
      body = <Publish onClose={onClose} />;
      break;
    case 'key':
      body = pageIsLocal() ? (
        <State icon={<KeyRound />} title="This project is only on this device">
          <p>
            To share from here, open the link the command window shows. If none is open, start with this line.
          </p>
          <CommandLine />
        </State>
      ) : (
        <State icon={<CloudOff />} title="This project is only on this device">
          <p>
            Only the host can share new projects from here. You can go on with this one: it is kept in this
            browser. To hand it to the host, choose “Save project file” in the menu.
          </p>
        </State>
      );
      break;
    case 'closed':
      body = (
        <State icon={<CloudOff />} title="This project is only on this device">
          <p>This server does not take new projects.</p>
        </State>
      );
      break;
    case 'no-server':
      body = (
        <State icon={<CloudOff />} title="No collaboration server found">
          <p>
            Tandem is running in local mode: this project lives in your browser only. To edit with other
            people, run the bundled server (<code>pnpm start</code>) or host it somewhere everyone can reach,
            then reload.
          </p>
        </State>
      );
      break;
    case 'guest-away':
      body = <GuestAway onClose={onClose} />;
      break;
    case 'insecure':
      body = (
        <State icon={<CloudOff />} title="This page cannot reach it">
          <p>A shared project can only be reached from a page that came over HTTPS.</p>
        </State>
      );
      break;
    case 'shared':
      body = <Shared host={host} />;
      break;
  }

  return (
    <Dialog title={titles[stage]} onClose={onClose}>
      <p className="sr-only" role="status">
        {news}
      </p>
      <div ref={content} data-stage={stage} className="share">
        {body}
      </div>
    </Dialog>
  );
}

/** A stage that is said rather than done: a picture, what is the matter, and what to do about it. */
const State = ({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) => (
  <div className="share__state">
    {icon}
    <b>{title}</b>
    {children}
  </div>
);

/** What was said by a server that does not take the key this browser has. */
const NEW_KEY =
  'Your computer has a new key since this browser was connected. Open the address its command window shows now.';

/**
 * Share the project, and go on where it is then: under a new id, with this dialog open again there
 * and the link ready to be copied.
 */
function usePublish(onClose: () => void): { busy: boolean; publish: (said?: string) => Promise<void> } {
  const session = useSession();
  const [busy, setBusy] = useState(false);
  const publish = async (said?: string): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      const id = await session.publish();
      if (said) toast(said, 'success');
      justShared = id;
      openShareAt(id);
      onClose();
      navigate(id);
    } catch (err) {
      const lost = isHosted() && err instanceof ApiError && (err.status === 401 || err.status === 403);
      toast(lost ? NEW_KEY : whyFailed(err, nameServer(null), 'Could not share the project'), 'error');
      setBusy(false);
    }
  };
  return { busy, publish };
}

/** The person's computer is connected, and this project goes there with one press. */
function ShareThis({ onClose }: { onClose: () => void }) {
  const session = useSession();
  const { busy, publish } = usePublish(onClose);
  // Asked once: whoever has given themselves a name is known by it.
  const [asks] = useState(() => typedName() === null);
  const [name, setName] = useState('');
  const go = (): void => {
    if (asks && name.trim()) session.renameUser(name);
    void publish();
  };
  return (
    <div className="sharing">
      <p className="steps__text">
        Friends open this project from your computer. A copy of the project and its videos is kept there. Only
        people with a link can open it.
      </p>
      <HiddenNote />
      {asks && (
        <label className="sharing__me">
          <span>Your name, as friends see it</span>
          <TextField
            value={name}
            onChange={setName}
            placeholder={session.getMeta().user.name}
            onEnter={go}
            style={{ height: 32 }}
          />
        </label>
      )}
      <div className="sharing__actions">
        <Button variant="primary" size="lg" icon={<UploadCloud />} busy={busy} onClick={go}>
          {busy ? 'Sharing…' : 'Share this project'}
        </Button>
      </div>
    </div>
  );
}

/** The same in an editor that belongs to a server. */
function Publish({ onClose }: { onClose: () => void }) {
  const { busy, publish } = usePublish(onClose);
  return (
    <State icon={<UploadCloud />} title="This project is only on this device">
      <p>
        Publishing uploads the project and its media to your collaboration server so others can join. You stay
        the owner.
      </p>
      <HiddenNote />
      <Button
        variant="primary"
        size="lg"
        icon={<UploadCloud />}
        busy={busy}
        onClick={() => void publish('Project published — you can now invite people')}
      >
        {busy ? 'Publishing…' : 'Publish and share'}
      </Button>
    </State>
  );
}

/** The project is on somebody else's computer, and that one is off or does not share any more. */
function GuestAway({ onClose }: { onClose: () => void }) {
  const session = useSession();
  const meta = useSessionMeta();
  const { role } = meta;
  const by = session.whereabouts?.by;
  const mine = role === 'owner';
  const [pasting, setPasting] = useState(false);
  return (
    <div className="sharing">
      {canEdit(role) ? (
        <>
          <p className="steps__text">
            {isUnkept(meta)
              ? 'Keep this page open. Your last changes are only in it, and are sent when you are connected again.'
              : 'You can go on editing. Your changes are kept in this browser and sent when you are connected again.'}
          </p>
          {/* The owner has nobody to ask: it is their own, from a program this browser has let go of. */}
          <p className="steps__text">
            {mine
              ? 'You shared it from another computer, or from another sharing program than the one this browser is connected to. Start sharing there again and open the page that its command window shows.'
              : `If ${by ?? 'the person who shares'} has started sharing again since, ask for the new link and open it here. Your changes come along.`}
          </p>
        </>
      ) : (
        <p className="steps__text">
          You see the project as it was when you were last connected. If {by ?? 'the person who shares'} has
          started sharing again since, ask for the new link and open it here.
        </p>
      )}
      <p className="steps__live">Still trying to connect.</p>
      {!mine && (
        <div className="sharing__actions">
          <Button variant="primary" size="lg" icon={<Link2 />} onClick={() => setPasting(true)}>
            Paste a new link
          </Button>
        </div>
      )}
      {pasting && (
        <JoinDialog
          onClose={() => setPasting(false)}
          onGone={() => {
            setPasting(false);
            onClose();
          }}
        />
      )}
    </div>
  );
}

/** The project is shared: links for others, and who is in it now. */
function Shared({ host }: { host: boolean }) {
  const session = useSession();
  const meta = useSessionMeta();
  const peers = usePeers();
  const server = useServerName();
  const [role, setRole] = useState<LinkRole>('editor');
  /** The link that was made last, and the address the server had then. */
  const [made, setMade] = useState<{ link: string; at: string | null } | null>(null);
  // Once the server has another address the link opens nothing, and nobody is to copy it from here.
  const link = made && (!meta.publicUrl || made.at === meta.publicUrl) ? made.link : null;
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const canInvite = canEdit(meta.role);
  // A link the browser would not copy is left selected in its field, with the keyboard on it, so
  // that the usual keys copy it from there. The refusals are counted because every press takes the
  // keyboard off the field, and the server answers two presses in one second with the same link.
  const [refusals, setRefusals] = useState(0);
  const linkRow = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const field = refusals ? linkRow.current?.querySelector('input') : null;
    field?.focus();
    field?.select();
  }, [refusals]);

  // Shared a moment ago: the link is what was wanted, so it is there without another press, and the
  // keyboard is on the button that copies it.
  const [fresh] = useState(() => justShared === session.id);
  const button = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (fresh) button.current?.focus();
    justShared = null;
  }, [fresh]);
  const connected = meta.status === 'connected';
  // Whoever runs the server may have started it again a moment ago, and its tunnel can take longer to
  // get an address than the program takes to be there.
  useEffect(() => {
    if (!connected || !canInvite) return;
    const look = (): void => {
      if (!document.hidden) session.lookAtAddress();
    };
    look();
    const timer = setInterval(look, LOOK_AT_ADDRESS_MS);
    document.addEventListener('visibilitychange', look);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', look);
    };
  }, [connected, canInvite, session]);
  useEffect(() => {
    if (!fresh || !connected) return;
    let left = false;
    session.inviteLink('editor').then(
      (first) => !left && setMade((shown) => shown ?? { link: first, at: session.getMeta().publicUrl }),
      // The button asks again, and says what is the matter.
      () => {},
    );
    return () => void (left = true);
  }, [fresh, connected, session]);

  const copy = async () => {
    setBusy(true);
    try {
      const url = await session.inviteLink(role);
      setMade({ link: url, at: session.getMeta().publicUrl });
      const done = await toClipboard(url);
      setCopied(done);
      setRefusals(done ? 0 : (n) => n + 1);
      if (done) toast(linkCopied(role), 'success');
      else toast(SELECTED_IN_FIELD, 'info');
    } catch (err) {
      toast(whyFailed(err, server, 'Could not create a link'), 'error');
    } finally {
      setBusy(false);
    }
  };

  // The address a server at home has can be another one every day, and with it goes every link.
  const sharedAt = useSyncExternalStore(registry.subscribe, () => registry.get(session.id)?.sharedAt);
  const stale = !!sharedAt && !!meta.publicUrl && sharedAt !== meta.publicUrl;
  // A project is on a computer, and not on a server, for everybody who shares by the command.
  const onComputer = isHosted() || host;

  return (
    <div className="vstack" style={{ gap: 14 }}>
      {canInvite ? (
        <>
          {stale && (
            <div className="callout callout--warn">
              <RotateCcw />
              <div>
                {host ? 'Your address has changed.' : `The address of ${server.short} has changed.`} Links you
                sent before no longer open.
              </div>
            </div>
          )}
          <Segmented
            block
            ariaLabel="People with the link"
            value={role}
            options={(Object.keys(ROLE_COPY) as LinkRole[]).map((r) => ({
              value: r,
              label: ROLE_COPY[r].label,
            }))}
            onChange={(r) => {
              setRole(r);
              setMade(null);
              setCopied(false);
            }}
          />
          <p className="form__hint" style={{ margin: 0 }}>
            {ROLE_COPY[role].text}
          </p>
          <div className="hstack" ref={linkRow}>
            <TextField
              value={link ?? ''}
              onChange={() => {}}
              readOnly
              placeholder="Create a link to invite people"
              prefix={<Link2 size={13} />}
              style={{ flex: 1, height: 28 }}
              ariaLabel="Share link"
            />
            <Button
              ref={button}
              variant="primary"
              icon={<Copy />}
              busy={busy}
              data-first
              onClick={() => void copy()}
            >
              {link && copied ? 'Copy again' : stale ? 'Copy new link' : 'Copy link'}
            </Button>
          </div>
          <HiddenNote />
          {link && onlyOnThisComputer(link) && <OnlyHere />}
          {onComputer && (
            <p className="form__hint" style={{ margin: 0 }}>
              Friends open it in Chrome or Edge on a computer. On a phone they can watch and comment. Nothing
              to install.
              <br />
              {host
                ? 'Shared from your computer. Friends can open it while the command window is open and the computer is awake.'
                : `Shared from ${server.short}. Friends can open it while that is on and sharing.`}
            </p>
          )}
        </>
      ) : (
        <div className="callout">
          <ShieldCheck />
          <div>
            You have {meta.role === 'commenter' ? 'comment-only' : 'view-only'} access. Ask an editor for an
            invite link if you need to share this project.
          </div>
        </div>
      )}
      <div>
        <h3 className="share__heading">In this project now</h3>
        <div className="people">
          <div className="person">
            <span className="avatar avatar--sm" style={{ background: meta.user.color }}>
              {initials(meta.user.name)}
            </span>
            <span>
              <bdi>{meta.user.name}</bdi> (you)
            </span>
            <span className="badge">{roleLabel(meta.role)}</span>
          </div>
          {peers.map((p) => (
            <div key={p.clientId} className="person">
              <span className="avatar avatar--sm" style={{ background: p.user.color }}>
                {initials(p.user.name)}
              </span>
              <span dir="auto">{p.user.name}</span>
              <span className="badge">{roleLabel(p.role)}</span>
            </div>
          ))}
        </div>
      </div>
      <div className="callout">
        <ShieldCheck />
        <div>
          Links are keys: anyone holding one gets that access level, with no account needed. Share them the
          way you would share a password.
        </div>
      </div>
    </div>
  );
}

const SELECTED_IN_FIELD =
  'This page cannot reach the clipboard. The link is selected: copy it from its field.';

/** The link names this computer by a name that every computer has for itself. */
const OnlyHere = () => (
  <div className="callout callout--warn">
    <MonitorOff />
    <div>
      <b>This link only works on this computer.</b> To get one that friends can open, stop the program in the
      command window and start sharing with this line.
      <CommandLine />
    </div>
  </div>
);

/** The server turned down this project's link. The link is kept, and can be tried again. */
function RefusedLink({ content }: { content: RefObject<HTMLElement | null> }) {
  const session = useSession();
  const meta = useSessionMeta();
  const server = useServerName();
  const [busy, setBusy] = useState(false);

  // The answer about a refused link can put other content in the dialog, under the button that
  // was pressed for it. The keyboard goes on where it starts when a dialog opens: at the first
  // control of what stands there now, or at the content where that has none.
  const handOn = (pressed: HTMLElement) =>
    handFocus(pressed, () => content.current && firstStop(content.current));

  const retry = async (pressed: HTMLElement) => {
    handOn(pressed);
    setBusy(true);
    const answer = await session.retryLink();
    setBusy(false);
    if (answer === 'accepted')
      toast(`${atStart(server.short)} accepted the link: this project is shared again`, 'success');
    else if (answer === 'refused') toast(`${atStart(server.short)} still does not accept the link.`, 'error');
    else toast(cannotReach(server), 'error');
  };

  const forget = async (pressed: HTMLElement) => {
    const sure = await confirm({
      title: 'Forget the link to the shared project?',
      message:
        'This copy is a project of its own from then on. ' +
        (meta.refusedLink === 'owner'
          ? 'The link is the owner link of the shared project, and no other can be made: without it nobody is its owner any more.'
          : 'To join the shared project again you will need a new link from someone in it.'),
      confirmLabel: 'Forget link',
      danger: true,
    });
    if (!sure) return;
    handOn(pressed);
    session.forgetLink();
  };

  return (
    <State icon={<CloudOff />} title={`${atStart(server.short)} did not accept this project’s link`}>
      <p>
        Your copy {!isUnkept(meta) && 'stays on this device and '}does not sync. The link is kept, because{' '}
        {server.full === server.short ? server.short : 'a server'} can be wrong for a while: after a restart,
        or when it has moved.{' '}
        {meta.refusedLink && canEdit(meta.refusedLink)
          ? 'If it is accepted now, this copy joins the shared project again, with the changes made here since.'
          : 'If it is accepted now, the shared project takes the place of this copy: changes made here since are not kept.'}
      </p>
      <div className="hstack">
        <Button
          variant="primary"
          size="lg"
          icon={<RotateCcw />}
          busy={busy}
          onClick={(e) => void retry(e.currentTarget)}
        >
          {busy ? `Asking ${server.short}…` : 'Try again'}
        </Button>
        <Button variant="ghost" size="lg" disabled={busy} onClick={(e) => void forget(e.currentTarget)}>
          Forget the link
        </Button>
      </div>
    </State>
  );
}
