/**
 * What the export dialog says of a film that shows nothing in places: each place, with the button that
 * repairs it. It is said calmly, as it can be meant, and the export goes on with it as it is.
 *
 * A repair is one step of the undo history and can be taken back here: the dialog keeps the keyboard, so
 * that neither the shortcut nor a toast behind it can be reached.
 */
import { Info } from 'lucide-react';
import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { formatTimecode, trackLabel, type Edit, type MarkedRange, type Project } from '@tandem/core';
import { useSession, useSessionMeta } from '../../session/hooks';
import { mayEdit } from '../../state/access';
import { cmd } from '../../state/commands';
import { rangeFollower, type Rippled } from '../../state/edits';
import { commitEdits, withMarkers } from '../../state/follow';
import { markMain } from '../../state/sequences';
import { Button, tip } from '../../ui/core';
import { spendKeys } from '../../ui/layers';
import { describeBlack, describeBlacks, describeLength, soundEnd, type Black } from './black';
import { closeAllBlack, closeBlack, enableEdits, endAt, showEdits } from './blackRepairs';

/** The most places that are listed. Whoever has more of them has something else to do first. */
const MAX_BLACKS = 30;

interface Done {
  said: string;
  /** Whether it is still as it was left, so that taking it back is that and no more. */
  stands: (span: { out: number }) => boolean;
  back: () => void;
}

/**
 * The box of the notice. It hands the keyboard to the dialog when it goes while it has it: with its last
 * button, or because somebody else has repaired what it was about. A part of its own, as only what is
 * taken away as a whole is told of that while it is still in the page.
 */
function Notice({ box, children }: { box: RefObject<HTMLDivElement | null>; children: ReactNode }) {
  useLayoutEffect(() => {
    const el = box.current;
    const dialog = el?.closest<HTMLElement>('[role="dialog"]');
    return () => {
      if (el?.contains(document.activeElement)) dialog?.focus();
    };
  }, [box]);
  return (
    <div
      className="callout exp__black"
      ref={box}
      tabIndex={-1}
      role="group"
      aria-label="Black in the picture"
    >
      <Info />
      <div>{children}</div>
    </div>
  );
}

export function BlackNotice({
  project,
  blacks,
  span,
  range,
  onShow,
  onOpen,
  onUpTo,
  onSoundOnly,
}: {
  /** The project, seen from its main timeline. */
  project: Project;
  blacks: readonly Black[];
  /** What is exported, and the range that is marked on the main timeline. */
  span: { in: number; out: number };
  range: MarkedRange | null;
  /** Go to a frame of the main timeline. */
  onShow: (frame: number) => void;
  /** Go into the compound clip that has the hole. */
  onOpen: (black: Black) => void;
  /** Export up to a frame. Gives back how that is undone. */
  onUpTo: (frame: number) => () => void;
  onSoundOnly: () => void;
}) {
  const session = useSession();
  const editable = mayEdit(useSessionMeta());
  const [done, setDone] = useState<Done | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const rows = useId();
  const heard = useMemo(() => soundEnd(project), [project]);
  const all = useMemo(() => (editable ? closeAllBlack(project, blacks) : null), [editable, project, blacks]);
  const undoable = !!done && done.stands(span);
  /** The button that was pressed goes with what it repaired: the keyboard rests on the notice then. */
  const rest = () => {
    spendKeys();
    box.current?.focus();
  };

  if (!blacks.length && !undoable) return null;

  const commit = (edits: Edit[], said: string, moved = range) => {
    commitEdits(session, edits);
    // The edit takes the marks along by itself, but not those of a timeline that is not open, and not
    // while that is switched off. What is exported stays the same pictures here in any case.
    if (moved !== range) markMain(session, moved);
    const { undoManager } = session.store;
    const step = undoManager.undoStack.at(-1);
    setDone({
      said,
      stands: () => undoManager.undoStack.at(-1) === step,
      back: () => {
        cmd.undoStep(true);
        if (moved !== range) markMain(session, range);
      },
    });
    rest();
  };
  const close = (r: Rippled, said: string) =>
    commit(withMarkers(project, r), said, range && rangeFollower(project, r.edits, r.spans)(range));

  /** The first of what is black at the end: the film can be made to end there. */
  const tail = blacks.find((b) => b.place === 'end');

  /** What can be done about one of them: buttons, or why there is none. */
  const remedies = (black: Black, row: string): ReactNode => {
    const { cause } = black;
    const button = (label: string, why: string, act: () => void) => (
      <Button size="sm" onClick={act} aria-describedby={row} {...tip(why)}>
        {label}
      </Button>
    );
    const refused = (why: string) => <span className="exp__why">{why}</span>;
    /** Leave the end out of the file. Nothing in the project changes, so that anybody can. */
    const upTo =
      black === tail && black.start > span.in
        ? button('Export up to there', 'Mark the range that ends with the last picture', () => {
            const back = onUpTo(black.start);
            const stands = ({ out }: { out: number }) => out === black.start;
            setDone({ said: 'The export ends with the last picture.', stands, back });
            rest();
          })
        : null;

    if (cause.kind === 'inside')
      return (
        <>
          {button('Open', 'Open this compound clip where it is black', () => onOpen(black))}
          {upTo}
        </>
      );
    if (cause.kind === 'hidden' && editable) {
      const track = project.tracks[cause.trackId];
      const name = track.name || trackLabel(project, track);
      return (
        <>
          {button('Show track', 'Show what is on this track again', () =>
            commit(showEdits(cause.trackId), `Track ${name} is shown.`),
          )}
          {upTo}
        </>
      );
    }
    if (cause.kind === 'off' && editable) {
      const many = cause.clipIds.length > 1;
      const r = enableEdits(project, cause.clipIds);
      return (
        <>
          {r.refused
            ? refused(r.refused)
            : button(many ? 'Enable clips' : 'Enable clip', 'Show what is disabled there', () =>
                commit(r.edits, many ? 'The clips are enabled.' : 'The clip is enabled.'),
              )}
          {upTo}
        </>
      );
    }
    if (black.place === 'end') {
      const edits = editable && black === tail ? endAt(project, black.start) : [];
      if (!edits.length) return upTo;
      return button('End with the picture', 'Cut the sound here and fade it out', () =>
        commit(edits, 'The sound ends with the picture.'),
      );
    }
    if (black.place === 'all')
      return heard > span.in
        ? button('Export the sound only', 'Make a WAV file of the sound', onSoundOnly)
        : null;
    if (!editable) return null;
    const r = closeBlack(project, black);
    if (r.refused) return refused(r.refused);
    if (!r.edits.length) return null;
    const length = describeLength(black.end - black.start, project.settings);
    return button('Close gap', 'Move up what comes after it', () => close(r, `Closed a gap of ${length}.`));
  };

  return (
    <Notice box={box}>
      {blacks.length > 0 && (
        <>
          <b>{describeBlacks(project, blacks, span.in, span.out)}</b>
          <ul className="exp__blacks">
            {blacks.slice(0, MAX_BLACKS).map((black, i) => (
              <li key={`${black.start} ${black.end}`}>
                <button
                  type="button"
                  className="exp__place"
                  onClick={() => onShow(black.from)}
                  {...tip('Go there on the timeline')}
                >
                  <span className="mono">{formatTimecode(black.from, project.settings)}</span>
                </button>
                <span className="exp__blackwhat" id={`${rows}${i}`}>
                  {describeBlack(project, black, heard)}
                </span>
                {remedies(black, `${rows}${i}`)}
              </li>
            ))}
            {blacks.length > MAX_BLACKS && <li>and {blacks.length - MAX_BLACKS} more</li>}
          </ul>
        </>
      )}
      <div className="exp__blackfoot">
        <span role="status">{undoable ? done.said : ''}</span>
        {undoable && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              done.back();
              setDone(null);
              rest();
            }}
          >
            Undo
          </Button>
        )}
        {!undoable && blacks.length > 0 && <span>If that is meant, export it as it is.</span>}
        {all && all.closed > 1 && (
          <Button
            size="sm"
            className="exp__blackall"
            onClick={() => close(all, `Closed ${all.closed} gaps.`)}
          >
            Close all {all.closed} gaps
          </Button>
        )}
      </div>
    </Notice>
  );
}
