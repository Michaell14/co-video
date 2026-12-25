import { Check, Copy } from 'lucide-react';
import { useInView } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import './Terminal.css';

/** The command with a soft break after each slash, so a URL that has to wrap does so between path segments. */
function breakable(command: string): ReactNode[] {
  return command.split(/(?<=\/)/).flatMap((part, i) => (i === 0 ? [part] : [<wbr key={i} />, part]));
}

type Copied = 'no' | 'yes' | 'selected';

const COPY_LABEL: Record<Copied, string> = { no: 'Copy', yes: 'Copied', selected: 'Selected' };

interface TerminalProps {
  /** One step per line. */
  commands: readonly string[];
  /** What the command window puts before a line. */
  prompt?: string;
  /** What stands in the bar, before the button that copies. */
  children: ReactNode;
}

/** A command window with lines to copy. Each types itself in turn once the block scrolls into view. */
export function Terminal({ commands, prompt = '$', children }: TerminalProps) {
  const ref = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLPreElement>(null);
  const inView = useInView(ref, { once: true, margin: '0px 0px -15% 0px' });
  const [copied, setCopied] = useState<Copied>('no');
  const text = commands.join('\n');
  // Lines that take the place of others were asked for, and are there at once.
  const [shown, setShown] = useState({ text, asked: false });
  if (shown.text !== text) {
    setShown({ text, asked: true });
    setCopied('no');
  }

  useEffect(() => {
    if (copied === 'no') return;
    const timer = window.setTimeout(() => setCopied('no'), 1800);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied('yes');
    } catch {
      // A page has a clipboard only over HTTPS or on localhost, and may be refused it even there.
      // The usual keys copy what is selected.
      if (body.current) window.getSelection()?.selectAllChildren(body.current);
      setCopied('selected');
    }
  };

  let delay = 0.3;
  return (
    <div className="term" ref={ref} data-typing={shown.asked ? 'done' : inView}>
      <div className="term__bar">
        <span className="term__dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        {children}
        <button type="button" className="term__copy" onClick={() => void copy()} aria-live="polite">
          {copied === 'yes' ? (
            <Check size="0.9rem" aria-hidden="true" />
          ) : (
            <Copy size="0.9rem" aria-hidden="true" />
          )}
          {COPY_LABEL[copied]}
        </button>
      </div>
      <pre className="term__body" ref={body}>
        {commands.map((command, i) => {
          const style = { '--chars': command.length, '--delay': `${delay}s` } as CSSProperties;
          delay += command.length * 0.022 + 0.45;
          return (
            <code key={command} className="term__line" style={style}>
              <span className="term__prompt" aria-hidden="true">
                {prompt}
              </span>
              <span className="term__typed">{breakable(command)}</span>
              {i === commands.length - 1 && <span className="term__caret" aria-hidden="true" />}
            </code>
          );
        })}
      </pre>
    </div>
  );
}
