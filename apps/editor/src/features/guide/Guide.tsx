/**
 * The guide: four short pages for people who have never edited a video or shared one. It stands over
 * every screen, the home screen included, so nothing in here may import the editor.
 *
 * Every sentence that names a button, a key or what comes of it is followed in the browser by
 * e2e/guide.spec.ts. Whoever changes a sentence here, or a control it names, changes it there.
 */
import { useEffect, useId, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { isHosted } from '../../session/api';
import { pageIsLocal } from '../../session/localNetwork';
import { ownServer } from '../../session/ownServer';
import { Button, Dialog, Kbd } from '../../ui/core';
import { isPhone } from '../share/device';
import { Steps } from '../share/Steps';
import { usePastedLink } from '../share/usePastedLink';
import { usePlace } from '../share/usePlace';
import { closeGuide, openGuide, useGuide, type GuidePage } from './state';
import './guide.css';

const PAGES: { id: GuidePage; label: string; Page: () => ReactNode }[] = [
  { id: 'first-edit', label: 'First edit', Page: FirstEditPage },
  { id: 'with-friends', label: 'Edit with friends', Page: WithFriendsPage },
  { id: 'join', label: 'Join a project', Page: JoinPage },
  { id: 'good-to-know', label: 'Good to know', Page: GoodToKnowPage },
];

/** The guide, wherever it was asked for. It goes when the person goes to another screen. */
export function GuideLayer() {
  const page = useGuide((s) => s.page);
  useEffect(() => {
    window.addEventListener('hashchange', closeGuide);
    return () => window.removeEventListener('hashchange', closeGuide);
  }, []);
  return page && <Guide page={page} />;
}

function Guide({ page }: { page: GuidePage }) {
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const at = PAGES.findIndex((p) => p.id === page);
  const { Page } = PAGES[at];
  // Each page is read from its beginning.
  useLayoutEffect(() => {
    panel.current?.closest('.dialog__body')?.scrollTo(0, 0);
  }, [page]);

  const onKey = (e: KeyboardEvent<HTMLElement>): void => {
    const to = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: -1 }[e.key];
    if (to === undefined || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();
    const next = (to + PAGES.length) % PAGES.length;
    openGuide(PAGES[next].id);
    e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')[next].focus();
  };

  return (
    <Dialog title="Guide" wide onClose={closeGuide}>
      <div className="guide">
        <div className="guide__tabs" role="tablist" aria-label="Pages of the guide" onKeyDown={onKey}>
          {PAGES.map((p) => (
            <button
              key={p.id}
              type="button"
              role="tab"
              id={`${id}-${p.id}`}
              className="guide__tab"
              aria-selected={p.id === page}
              aria-controls={`${id}-page`}
              tabIndex={p.id === page ? 0 : -1}
              onClick={() => openGuide(p.id)}
            >
              {p.label}
            </button>
          ))}
        </div>
        <div
          key={page}
          ref={panel}
          role="tabpanel"
          id={`${id}-page`}
          aria-labelledby={`${id}-${page}`}
          className="guide__page"
        >
          <Page />
        </div>
      </div>
    </Dialog>
  );
}

function FirstEditPage() {
  return (
    <>
      <p>From a video on your computer to a finished one. Your own files are never changed.</p>
      <ol className="steps__list">
        <li>
          <b>Begin a project.</b> On the first page press a shape: <b>Landscape</b> for a television or a
          computer, <b>Vertical</b> for a phone, <b>Square</b>. You can change it later. To give the project a
          name, click <b>Untitled project</b> at the top.
        </li>
        <li>
          <b>Add your videos.</b> Press <b>Import media</b> on the left, or drop files anywhere in the window.
          Pictures and sound work as well. None at hand? Press <b>Load a sample project</b> there.
        </li>
        <li>
          <b>Put them on the timeline,</b> the lower half of the window. Point at a file and press the{' '}
          <b>+</b> in its corner: it goes to the green line (the playhead), and the next one behind it. Or
          drag it there, the first one to the far left. The timeline is played from left to right. What is on
          a higher track covers what is below it. Files can also be dropped straight onto it.
        </li>
        <li>
          <b>Watch it.</b> <Kbd keys="space" /> plays and stops, and so does the round button under the
          picture. The green line shows where you are. Press on the row of times above the tracks to go
          somewhere else.
        </li>
        <li>
          <b>Cut.</b> Put the green line where you want the cut and press <Kbd keys="s" />. Press on the part
          you do not want, then <Kbd keys="shift+delete" />: it goes, and what comes after it closes the gap.
          Or drag either end of a clip to make it shorter.
        </li>
        <li>
          <b>Write on it.</b> <Kbd keys="t" /> puts a title at the green line. Type your words and press{' '}
          <Kbd keys="escape" />. Double-click it in the picture to change it.
        </li>
        <li>
          <b>Put music under it.</b> Drag a song to the track below the sound of your video. If somebody
          speaks in the video, press on the song and switch on <b>Lower this track while somebody speaks</b>{' '}
          on the right.
        </li>
        <li>
          <b>Make the video.</b> Press <b>Export</b> at the top right, and <b>Export</b> again in the window
          that opens. Your computer does the work. Nothing is uploaded for it.
        </li>
      </ol>
      <p>
        Something went wrong? <Kbd keys="mod+z" /> takes it back, one step at a time. There is no need to
        save: every change is kept at once. All the keys are in the menu at the top left, under{' '}
        <b>Keyboard shortcuts</b>.
      </p>
    </>
  );
}

function WithFriendsPage() {
  const place = usePlace();
  // An editor that belongs to a server has nothing to start while that server is there. The steps
  // are for the free page, and for a copy of one's own whose server is not running.
  const toStart = isHosted() || (place === 'away' && pageIsLocal());
  if (toStart)
    return (
      <>
        <Steps inGuide />
        {/* A phone is told to use a computer, and has no use for the rest. */}
        {!isPhone() && (
          <>
            <h3>When your computer is connected</h3>
            <SendTheLink />
            <FromHere />
            <Together />
          </>
        )}
      </>
    );
  if (place === null) return <p>One moment…</p>;
  if (place !== 'ready') {
    let why = 'Only the person who runs the server this editor belongs to can share new projects from it.';
    if (place === 'away')
      why = 'The server this editor belongs to cannot be reached right now. Projects are shared from there.';
    else if (place === 'closed') why = 'The server this editor belongs to does not take new projects.';
    // On the computer it runs on, that person is most likely the one who reads this.
    else if (pageIsLocal()) why = 'To share from here, open the link the command window shows.';
    return <p>{why}</p>;
  }
  return (
    <>
      <SendTheLink />
      {ownServer.get() && <FromHere />}
      <Together />
    </>
  );
}

function SendTheLink() {
  return (
    <p>
      Open your project and press <b>Share</b> at the top right.{' '}
      {isHosted() ? (
        <>
          Press <b>Share this project</b>.
        </>
      ) : (
        <>
          Press <b>Publish and share</b>, if it asks for that.
        </>
      )}{' '}
      Choose what your friends may do, press <b>Copy link</b> and send it to them. They open it in Chrome or
      Edge on a computer, or on a phone to watch and comment. They install nothing and need no account.
    </p>
  );
}

/** What there is to know for whoever shares from their own computer. */
function FromHere() {
  return (
    <>
      <h3>Your computer has to be on</h3>
      <ul>
        <li>Keep the command window open and the computer awake. The project comes from there.</li>
        <li>To stop, close the command window. The project stays in your browser and in your friends’.</li>
        <li>
          Another day, paste the same line again. Press <b>Copy new link</b> in the page that opens and send
          it to your friends: the old one has usually stopped working. This link lets them change everything.
          For somebody who should only comment or watch, open the project, press <b>Share</b> and choose
          first.{' '}
          {/* The free page finds its projects again at the new address. A copy that brings its own
              editor along is another website there, with nothing in it. */}
          {isHosted()
            ? 'What they changed meanwhile arrives when they open it.'
            : 'What they changed meanwhile stays behind at the old one, so stop when everybody is done.'}
        </li>
      </ul>
    </>
  );
}

function Together() {
  return (
    <>
      <h3>Together in a project</h3>
      <ul>
        <li>
          Everybody sees every change at once. On the timeline a line with a name shows where each of the
          others is.
        </li>
        <li>
          The round buttons at the top right are the people who are here. Press one to see what they are
          looking at, and press it again to stop.
        </li>
        <li>
          <Kbd keys="mod+z" /> takes back what you did yourself, never what somebody else did.
        </li>
        <li>
          To say something about a moment, open <b>Comments</b> on the right and write what you think.
        </li>
      </ul>
    </>
  );
}

function JoinPage() {
  const pasted = usePastedLink({
    label: 'Link to a project',
    placeholder: 'https://…/app/#/p/…',
    notOne: 'That does not look like a Tandem share link.',
    // A link to the project that is already open leads nowhere else.
    onGone: closeGuide,
  });
  const hosted = isHosted();
  return (
    <>
      <p>Somebody sent you a link? Open it on a computer, in Chrome or Edge, or paste it here.</p>
      <div className="hstack">
        {pasted.field}
        <Button disabled={pasted.empty} onClick={pasted.go} style={{ height: 32 }}>
          Join
        </Button>
      </div>
      {pasted.problem}
      <ul>
        <li>You install nothing and need no account.</li>
        <li>
          The link decides what you may do: change everything, write comments, or only watch. To be allowed
          more, ask for another link.
        </li>
        <li>
          Got the link on your phone? Open it there to watch and write comments. For editing with everything
          there is, send yourself the message it came in and open the link on a computer. Do not copy the
          address at the top of the page once the project is open: the part that lets you in has been taken
          out of it.
        </li>
        <li>
          Others see your name. To change it, press the round button with your initials at the top right.
        </li>
      </ul>
      <h3>When you are not connected</h3>
      <p>
        A copy of the project stays in this browser. If your link lets you change things, you can go on while{' '}
        {hosted ? 'the computer the project is on' : 'the server the project is on'} is off, and your changes
        arrive when you are connected again.
        {hosted && ' You may be sent a new link for that: open it in this same browser.'}
      </p>
    </>
  );
}

function GoodToKnowPage() {
  const hosted = isHosted();
  return (
    <>
      <h3>Where your projects are</h3>
      <p>
        In this browser, on this computer. They are not in another browser or on another computer, except for
        the ones that are shared: those are{' '}
        {hosted ? 'on the computer they are shared from' : 'on the server'} as well. If you clear your
        browsing data, projects that are only here are gone, and for a shared one you need a link to it again.
      </p>
      <p>
        All of them are on the first page. To get there, press <b>Back to projects</b> in the menu at the top
        left.
      </p>
      <h3>Keep a copy</h3>
      <p>
        <b>Save project file</b> in the menu at the top left saves the edit as a file. The videos are not in
        it: keep them yourself. To go on from it, press <b>Open project file…</b> on the first page. Where a
        video is missing, right-click it in the library on the left, press <b>Relink media…</b> and choose the
        file.
      </p>
      <h3>Browsers</h3>
      <p>
        Chrome, Edge and others made from the same parts, such as Brave, on a computer. Safari and Firefox are
        not tested.
      </p>
      <h3>A link is a key</h3>
      <p>
        Whoever has it gets in, also when somebody passed it on. One link alone cannot be taken back. To shut
        somebody out for good, go to the first page, press the three dots in the corner of the project and
        then <b>Duplicate</b>. Share the copy with the others, and press <b>Delete for everyone…</b> in the
        menu of the old one.
      </p>
      {hosted && (
        <>
          <h3>When you share from your computer</h3>
          <ul>
            <li>
              When it sleeps, your friends lose the connection. Those who may change things can go on, and it
              all comes together when it is awake.
            </li>
            <li>
              A second copy of every video in a shared project, also of those your friends add, is kept in the
              folder <b>.tandem</b> in your home folder. <b>Delete for everyone…</b> removes it again.
            </li>
            <li>None of it costs anything.</li>
          </ul>
        </>
      )}
    </>
  );
}
