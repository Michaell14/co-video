/** What the home screen shows somebody who has no projects yet, and the way to the guide from there. */
import { BookOpen } from 'lucide-react';
import { useId } from 'react';
import { isHosted } from '../../session/api';
import { Button } from '../../ui/core';
import { handFocus } from '../../ui/layers';
import { onboarding } from './onboarding';
import { openGuide } from './state';
import './guide.css';

export function GuideButton() {
  return (
    <Button variant="ghost" icon={<BookOpen />} onClick={() => openGuide()}>
      Guide
    </Button>
  );
}

/** The three ways to begin, in one row. `onJoin` asks for the link somebody was sent. */
export function FirstVisit({ onJoin }: { onJoin: () => void }) {
  const title = useId();
  return (
    <section className="visit" aria-labelledby={title}>
      <div className="visit__head">
        <h2 id={title}>New here?</h2>
        <Button
          size="sm"
          variant="ghost"
          onClick={(e) => {
            handFocus(e.currentTarget, () => document.querySelector<HTMLElement>('.starter'));
            onboarding.end('visit');
          }}
        >
          Hide
        </Button>
      </div>
      <div className="visit__way">
        <h3>Edit on your own</h3>
        <p>
          Nothing to set up. Press a shape above to begin. Your work is saved in this browser, on this
          computer.
        </p>
        <Button size="sm" onClick={() => openGuide('first-edit')}>
          How editing works
        </Button>
      </div>
      <div className="visit__way">
        <h3>Edit with friends</h3>
        <p>
          Begin on your own and share when you like.{' '}
          {/* An editor that belongs to a server has the program running already. */}
          {isHosted() && 'Your computer then runs a small free program while you work together. '}
          Friends only open a link.
        </p>
        <Button size="sm" onClick={() => openGuide('with-friends')}>
          Show the steps
        </Button>
      </div>
      <div className="visit__way">
        <h3>Someone sent you a link?</h3>
        <p>Open it here, on this computer.</p>
        <Button size="sm" onClick={onJoin}>
          Paste a link
        </Button>
      </div>
    </section>
  );
}
