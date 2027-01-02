/**
 * A recording that got into no project, because the browser or the computer went down under it, or there
 * was no room for it: it is offered in the row above the panels until somebody says what becomes of it.
 */
import { CircleDot, X } from 'lucide-react';
import type { LeftBehind } from '@tandem/engine';
import { useSession } from '../../session/hooks';
import { registry } from '../../session/registry';
import { begunIn } from '../../state/recording';
import { putOffRecording, takeInRecording, throwAwayLeft } from '../../state/recorder';
import { useWork } from '../../state/working';
import { Button, IconButton } from '../../ui/core';
import { handFocus } from '../../ui/layers';
import { said } from '../../ui/said';
import './record.css';

/** “27 December, 14:05”. */
const when = (begun: number): string => {
  const at = new Date(begun);
  const day = at.toLocaleDateString('en-GB', { day: 'numeric', month: 'long' });
  return `${day}, ${at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
};

/** Whoever answers with the keyboard goes on at the next one, or where files are added. */
const goOn = (pressed: Element): void =>
  handFocus(pressed, () =>
    document.querySelector<HTMLElement>('.left-recording button, .lib__bar .btn-row button, .empty .btn'),
  );

export function LeftRecording({ recording }: { recording: LeftBehind }) {
  const session = useSession();
  const busy = useWork() !== null;
  const { id, begun } = recording;
  const from = begunIn(recording);
  const here = from?.project === session.id;
  return (
    <div className="callout work__notice left-recording" role="status">
      <CircleDot />
      <span>
        A recording from {when(begun)} was not saved.
        {from && !here && said(` It was made in “${registry.get(from.project)?.name ?? from.name}”.`)}
      </span>
      <Button
        size="sm"
        variant="primary"
        busy={busy}
        onClick={(e) => {
          goOn(e.currentTarget);
          void takeInRecording(session, recording);
        }}
      >
        {from && !here ? 'Take it in here' : 'Take it in'}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        disabled={busy}
        onClick={(e) => {
          const pressed = e.currentTarget;
          void throwAwayLeft(id, () => goOn(pressed));
        }}
      >
        Throw away…
      </Button>
      <IconButton
        label="Not now"
        small
        onClick={(e) => {
          goOn(e.currentTarget);
          putOffRecording(id);
        }}
      >
        <X />
      </IconButton>
    </div>
  );
}
