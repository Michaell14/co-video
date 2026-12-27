import { ArrowUpRight } from 'lucide-react';
import { useState } from 'react';
import { Reveal } from '../../components/Reveal';
import { Terminal } from '../../components/Terminal';
import { EDITOR_URL, SHARE_GUIDE_URL } from '../../lib/links';
import { shareCommand, SYSTEMS, systemHere, worksAnywhere, type System } from '../../lib/share';
import './Together.css';

/** Where the line goes, which is another window on each system. */
function Paste({ system }: { system: System }) {
  if (system === 'windows') {
    return (
      <>
        Press the Windows key, type <b>powershell</b>, press Enter, and paste the line there.
      </>
    );
  }
  if (system === 'mac') {
    return (
      <>
        Press Cmd+Space, type <b>Terminal</b>, press Return, and paste the line there.
      </>
    );
  }
  return <>Open a terminal and paste the line there.</>;
}

/** The line itself, for the visitor's own system unless they choose another one. */
function Line() {
  const [system, setSystem] = useState(systemHere);
  const commands = [shareCommand(system)];

  if (!worksAnywhere()) {
    return (
      <>
        <Terminal commands={commands}>
          <span className="term__title">In a clone of the repository</span>
        </Terminal>
        <p className="together__note">
          Run it there after <code>pnpm install</code>: it starts Tandem on your computer, with a web address
          your friends can open.
        </p>
      </>
    );
  }
  return (
    <>
      <Terminal commands={commands} prompt={system === 'windows' ? '>' : '$'}>
        <fieldset className="together__systems">
          <legend className="sr-only">Your computer</legend>
          {SYSTEMS.map(({ value, label }) => (
            <label key={value}>
              <input
                type="radio"
                name="together-system"
                className="sr-only"
                checked={system === value}
                onChange={() => setSystem(value)}
              />
              <span>{label}</span>
            </label>
          ))}
        </fieldset>
      </Terminal>
      <p className="together__note" aria-live="polite">
        <Paste system={system} /> The first time it asks if it may download what it needs.
      </p>
    </>
  );
}

/** How to get from the demo to the real thing: the hero's second button leads here. */
export function Together() {
  return (
    <section className="together" id="together" aria-labelledby="together-title">
      <Reveal className="together__card">
        <div className="together__how">
          <h3 className="together__title" id="together-title">
            Edit with friends
          </h3>
          <ol className="together__steps">
            <li>
              <b>Edit on your own first.</b> <a href={EDITOR_URL}>Open the editor</a> and begin. There is
              nothing to set up.
            </li>
            <li>
              <b>Press Share and follow the steps.</b> You paste one line, each time you want to work
              together, and press Connect in the page that opens. Your friends then open the project from your
              computer.
            </li>
            <li>
              <b>Send the link.</b> Friends open it in Chrome or Edge on a computer. On a phone they can watch
              and comment. Nothing is installed.
            </li>
          </ol>
        </div>
        <div className="together__line">
          <Line />
          <a
            className="link together__guide"
            href={SHARE_GUIDE_URL}
            target="_blank"
            rel="noreferrer noopener"
          >
            Read the guide
            <ArrowUpRight size="1em" aria-hidden="true" />
          </a>
        </div>
      </Reveal>
    </section>
  );
}
