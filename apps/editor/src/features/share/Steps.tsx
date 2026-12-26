/**
 * The steps from an editor that knows no computer to share from to one that does. The Share dialog
 * shows them, and so does the guide, which the home screen opens too: nothing in here may import
 * the editor or an open project.
 */
import { ChevronRight, Copy } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { Button, Segmented } from '../../ui/core';
import { GUIDE_URL, shareCommand, SYSTEMS, systemHere, worksAnywhere, type System } from './command';
import { copyText } from './copy';
import { isPhone } from './device';
import { usePastedLink } from './usePastedLink';
import { usePlace } from './usePlace';
import './share.css';

/**
 * The line to paste, all of it to be seen, with its button. `aside`: something else on the screen is
 * to be tried first, and gets the keyboard.
 */
export function CommandLine({ system = systemHere(), aside }: { system?: System; aside?: boolean }) {
  const text = useRef<HTMLElement>(null);
  const line = shareCommand(system);
  return (
    <div className="line">
      <code className="line__text" ref={text}>
        {line}
      </code>
      <Button
        icon={<Copy />}
        aria-label="Copy the line"
        data-first={!aside || undefined}
        onClick={() => void copyText(line, 'Line copied. Paste it into the command window.', text.current)}
      >
        Copy
      </Button>
    </div>
  );
}

/** How the window for the line is opened. */
function OpenIt({ system }: { system: System }) {
  if (system === 'windows')
    return (
      <>
        Press the Windows key, type <b>powershell</b>, press Enter.
      </>
    );
  if (system === 'mac')
    return (
      <>
        Press Cmd+Space, type <b>Terminal</b>, press Return.
      </>
    );
  return <>On Linux it is called a terminal.</>;
}

/** The keys that paste in that window. */
const PASTES: Record<System, string> = { windows: 'Ctrl+V', mac: 'Cmd+V', linux: 'Ctrl+Shift+V' };

/**
 * The numbered steps, one system at a time. Below them stands whether this browser is connected yet,
 * which changes by itself. In the guide (`inGuide`) nobody else says so when it does.
 */
export function Steps({ inGuide }: { inGuide?: boolean }) {
  const [system, setSystem] = useState(systemHere);
  const connected = usePlace() === 'ready';
  if (isPhone())
    return <p className="steps__text">To share a project of your own, open Tandem on a computer.</p>;
  // A copy of one's own has the command in it, which has to be started where the copy is.
  const anywhere = worksAnywhere();
  const enter = anywhere && system === 'mac' ? 'Return' : 'Enter';
  return (
    <div className="steps">
      <p className="steps__text">
        Your friends open the project from your computer. For that, your computer runs a small program while
        you work together. It is free and nobody needs an account. The first time takes a few minutes, after
        that less than one.
      </p>
      {anywhere && (
        <Segmented block ariaLabel="Your computer" value={system} options={SYSTEMS} onChange={setSystem} />
      )}
      <ol className="steps__list">
        <li>
          <b>Copy this line.</b>
          <CommandLine system={system} />
        </li>
        <li>
          {anywhere ? (
            <>
              <b>Open the command window.</b> <OpenIt system={system} />
            </>
          ) : (
            <>
              <b>Open a command window</b> in the folder this copy of Tandem is in.
            </>
          )}
        </li>
        <li>
          <b>
            Paste the line there with {PASTES[system]} and press {enter}.
          </b>{' '}
          The first time it asks if it may download what it needs. Press {enter} for yes.
        </li>
        <li>
          <b>Press Connect</b> in the page that opens
          {anywhere ? (
            <>
              , then <b>Allow</b>.
            </>
          ) : (
            '.'
          )}
        </li>
      </ol>
      {/* The Share dialog becomes another one then, and says so itself. */}
      <p
        className="steps__live"
        role={inGuide ? 'status' : undefined}
        data-connected={connected || undefined}
      >
        {connected
          ? 'Your computer is connected.'
          : 'Waiting for your computer. This window changes by itself.'}
      </p>
      <NothingHappened />
    </div>
  );
}

/** What to do when the steps lead nowhere, folded away until somebody asks. */
function NothingHappened() {
  const [open, setOpen] = useState(false);
  const content = useId();
  const pasted = usePastedLink({
    label: 'Address of the page that opened',
    placeholder: 'https://…/app/#/connect?…',
    notOne: 'That is not the address of the page that opens. It has #/connect in it.',
  });
  return (
    <div className="fold">
      <button
        type="button"
        className="fold__head"
        aria-expanded={open}
        aria-controls={content}
        onClick={() => setOpen(!open)}
      >
        <ChevronRight />
        Nothing happened?
      </button>
      <div id={content} className="fold__body" hidden={!open}>
        <p>The page opened in another browser: copy its address and paste it here.</p>
        <div className="hstack">
          {pasted.field}
          <Button disabled={pasted.empty} onClick={pasted.go} style={{ height: 32 }}>
            Connect
          </Button>
        </div>
        {pasted.problem}
        <p>
          Something else:{' '}
          <a className="link" href={GUIDE_URL} target="_blank" rel="noreferrer noopener">
            What can go wrong, and what to do
          </a>
        </p>
      </div>
    </div>
  );
}
