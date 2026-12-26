import { ArrowUpRight } from 'lucide-react';
import type { CSSProperties } from 'react';
import { Button } from '../components/Button';
import { GithubMark } from '../components/GithubMark';
import { Reveal } from '../components/Reveal';
import { Terminal } from '../components/Terminal';
import { GITHUB_URL, LICENSE_URL } from '../lib/links';
import './OpenSource.css';

/** One step per line, each short enough to be read in full beside the copy at laptop widths. */
const COMMANDS = [`git clone ${GITHUB_URL}`, 'cd co-video', 'pnpm install && pnpm build && pnpm start'];

const STACK = [
  { name: 'TypeScript', color: '#5aa2ff' },
  { name: 'React', color: '#22d3ee' },
  { name: 'WebGL2', color: '#c6f84f' },
  { name: 'WebCodecs', color: '#ff9f43' },
  { name: 'Yjs', color: '#8b7cff' },
];

const PROMISES = ['No accounts.', 'No watermarks.', 'No upsell.'];

export function OpenSource() {
  return (
    <section className="section os" id="open-source" aria-labelledby="open-source-title">
      <div className="container">
        <Reveal as="p" className="eyebrow" y={12}>
          <span className="eyebrow__marker" aria-hidden="true" />
          <span className="eyebrow__index" aria-hidden="true">
            06
          </span>
          Open source
        </Reveal>
        <h2 className="os__promises" id="open-source-title">
          {PROMISES.map((line, i) => (
            <Reveal as="span" key={line} delay={0.1 * i} y={36}>
              {line}
            </Reveal>
          ))}
        </h2>

        <div className="os__grid">
          <div className="os__copy">
            <Reveal as="p" className="lead">
              Tandem is MIT licensed and free, with nothing held back for a paid tier. Read the code, fork it,
              or run it on your own machine for your own team.
            </Reveal>
            <Reveal delay={0.06} className="os__actions">
              <Button href={GITHUB_URL} variant="ghost" size="lg" external>
                <GithubMark />
                Star on GitHub
              </Button>
              <a className="link" href={LICENSE_URL} target="_blank" rel="noreferrer noopener">
                Read the licence
                <ArrowUpRight size="1em" aria-hidden="true" />
              </a>
            </Reveal>
            <Reveal delay={0.12}>
              <ul className="os__stack" aria-label="Built with">
                {STACK.map((item) => (
                  <li key={item.name} style={{ '--dot': item.color } as CSSProperties}>
                    {item.name}
                  </li>
                ))}
              </ul>
            </Reveal>
          </div>

          <Reveal className="os__side" delay={0.1}>
            <Terminal commands={COMMANDS}>
              <span className="term__title">Self-host in three commands</span>
            </Terminal>
            <p className="os__note">
              Only sharing with friends? You do not need this.{' '}
              <a className="link" href="#together">
                One line is enough
              </a>
            </p>
            <p className="os__note">
              The commands start one small Node server, which serves the editor, relays edits and keeps the
              media of the projects made on it. Your footage stays on your machine and on the server you run.
            </p>
            <p className="os__note">
              The server keeps to limits you can change. By default a project’s document (the edit, not the
              media) may grow to 32 MiB at most, less where Node has little memory, and a change that would go
              past a limit is refused: the server says no rather than fall over.
            </p>
          </Reveal>
        </div>
      </div>
    </section>
  );
}
