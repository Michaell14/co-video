/**
 * Taking the pauses out of what somebody says, in the inspector's place: how long a pause has to be, the
 * list of them, what stays as it is, and the button that does it. The lanes mark the same pauses
 * meanwhile, and both can be used while others go on editing.
 */
import { Check, X } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import {
  clipsOnTrack,
  DEFAULT_PAUSES,
  fpsOf,
  PAUSE_LIMITS,
  soundTracks,
  takenForVoice,
  trackLabel,
  type ID,
  type PausePlan,
  type Project,
} from '@tandem/core';
import { useArriving, useProject, useSession, useSessionMeta } from '../../session/hooks';
import { cmd } from '../../state/commands';
import { listen, takePausesOut } from '../../state/hearCommands';
import { lasting, noPause, some, whyNoPlan } from '../../state/pauses';
import { closePauses, usePausePlan, usePauses } from '../../state/pausesPanel';
import { whatIsOn } from '../../state/trackNames';
import { whyNoEdit } from '../../state/why';
import { useWork, useWorkHere, whyNoWork } from '../../state/working';
import { Button, IconButton, offProps, Slider, tip } from '../../ui/core';
import { bringFocus } from '../../ui/focus';
import { handFocus, usingKeyboard } from '../../ui/layers';
import { listed } from '../../ui/listed';
import { spokenValue } from '../../ui/spoken';
import { Working } from '../../ui/Working';
import { NumberField, Row, Section } from '../inspector/controls';
import { PauseList } from './PauseList';
import './pauses.css';

/** What it does not do, where it is asked for, and why there can be fewer than one hears. */
const FINDS = 'It finds silence, not “um” or repeats.';
const FEW = 'With music or loud noise in the recording it finds little.';

const nameOf = (p: Project, id: ID): string => p.tracks[id].name || trackLabel(p, p.tracks[id]);

/** Why the tick of such a track cannot be taken away. */
const ANYWAY = 'The sound of a picture always counts, and so does what was recorded here.';

const TAB = '.dock [role="tab"][aria-selected="true"]';

/** What the pauses are taken from, beside the name of the panel. */
function asked(p: Project, { clips, tracks }: { clips?: readonly ID[]; tracks?: readonly ID[] }): string {
  if (clips) return some(clips.filter((id) => p.clips[id]).length, 'clip', 'clips');
  const here = (tracks ?? []).filter((id) => p.tracks[id]);
  return here.length === 1 ? nameOf(p, here[0]) : some(here.length, 'track', 'tracks');
}

/** The pauses there are, and how much shorter the film gets; or why there are none to be had (`refused`). */
function found(plan: PausePlan, refused: string | null, fps: number): string {
  const { pauses, frames } = plan;
  if (refused) return refused;
  if (!pauses.length) return noPause(plan);
  const going = pauses.filter((pause) => !pause.kept).length;
  if (!going) return pauses.length === 1 ? 'The pause stays.' : `All ${pauses.length} pauses stay.`;
  const which =
    going === pauses.length ? some(going, 'pause', 'pauses') : `${going} of ${pauses.length} pauses`;
  return `${which}, ${lasting(frames / fps)} in all.`;
}

export function PausesPanel() {
  const session = useSession();
  const refused = whyNoEdit(useSessionMeta());
  const p = useProject((now) => now);
  const plan = usePausePlan();
  const { place, shortest, room, stopped, listening } = usePauses();
  const work = useWork();
  // A file that somebody is sending comes nearer.
  useArriving();
  const why = plan && whyNoPlan(session, plan);
  const fps = fpsOf(p.settings);
  const panel = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);

  // Whoever asked for it with the keyboard goes on in it.
  useEffect(() => {
    if (usingKeyboard() && panel.current) bringFocus(panel.current, { preventScroll: true });
  }, [place]);

  // A tick below can bring files into it that nobody has listened to yet.
  const unknown = plan === null && !stopped && !work;
  useEffect(() => {
    if (unknown) void listen(session);
  }, [session, unknown]);

  if (!place) return null;
  // The keyboard goes on at the tab the panel lay under.
  const leave = (how: () => void): void => {
    if (panel.current) handFocus(panel.current, () => document.querySelector<HTMLElement>(TAB));
    how();
  };
  const going = plan?.refused ? 0 : (plan?.pauses.filter((pause) => !pause.kept).length ?? 0);
  const off =
    refused ??
    (plan === null ? 'The sound has not been listened to yet.' : why) ??
    (going ? null : 'There is nothing to remove.');
  const number = (value: number, digits: number): string =>
    spokenValue(value, { precision: digits, suffix: 's' });
  return (
    <div
      className="pauses"
      ref={panel}
      role="group"
      aria-label="Remove pauses"
      aria-description="Enter removes them, Escape closes this."
      tabIndex={-1}
      onKeyDown={(e) => {
        const does = e.key === 'Enter' && e.target === e.currentTarget && !off && !e.repeat;
        if (e.defaultPrevented || !(does || e.key === 'Escape')) return;
        e.preventDefault();
        e.stopPropagation();
        leave(does ? takePausesOut : closePauses);
      }}
    >
      <div className="panel__head">
        <div className="panel__title insp__title">Remove pauses</div>
        <span className="badge">{asked(p, place)}</span>
        <span className="panel__spacer" />
        <IconButton small label="Close" onClick={() => leave(closePauses)}>
          <X />
        </IconButton>
      </div>
      <div className="panel__body pauses__body" ref={scroller}>
        {listening ? (
          <Listening />
        ) : (
          plan && (
            // How far a file has come changes all the time, and is not read out each time.
            <p className="pauses__found" role="status" aria-live={plan.unheard ? 'off' : undefined}>
              {found(plan, why, fps)}
            </p>
          )
        )}
        {plan === null && !listening && (
          <div className="pauses__line">
            <span>The sound has to be listened to first.</span>
            <Button size="sm" off={whyNoWork()} onClick={() => void listen(session)}>
              Listen
            </Button>
          </div>
        )}
        <p className="pauses__hint">
          {plan && !plan.refused && !plan.pauses.length && !plan.tight ? FEW : FINDS}
        </p>
        <div className="rows">
          <Row label="Pauses longer than">
            <Slider
              value={shortest}
              min={PAUSE_LIMITS.shortest[0]}
              max={PAUSE_LIMITS.shortest[1]}
              step={0.1}
              defaultValue={DEFAULT_PAUSES.shortest}
              onChange={(to) => usePauses.setState({ shortest: Number(to.toFixed(2)) })}
              valueText={(v) => number(v, 1)}
            />
            <NumberField
              value={shortest}
              min={PAUSE_LIMITS.shortest[0]}
              max={PAUSE_LIMITS.shortest[1]}
              step={0.1}
              precision={1}
              suffix="s"
              defaultValue={DEFAULT_PAUSES.shortest}
              onChange={(to) => usePauses.setState({ shortest: Number(to.toFixed(2)) })}
            />
          </Row>
          <Row label="Room beside words">
            <Slider
              value={room}
              min={PAUSE_LIMITS.room[0]}
              max={PAUSE_LIMITS.room[1]}
              step={0.01}
              defaultValue={DEFAULT_PAUSES.room}
              onChange={(to) => usePauses.setState({ room: Number(to.toFixed(2)) })}
              valueText={(v) => number(v, 2)}
            />
            <NumberField
              value={room}
              min={PAUSE_LIMITS.room[0]}
              max={PAUSE_LIMITS.room[1]}
              step={0.01}
              precision={2}
              suffix="s"
              defaultValue={DEFAULT_PAUSES.room}
              onChange={(to) => usePauses.setState({ room: Number(to.toFixed(2)) })}
            />
          </Row>
        </div>
        {plan && <Stays p={p} plan={plan} />}
        <SpeaksOn p={p} />
        {plan && !plan.refused && plan.pauses.length > 0 && (
          <PauseList pauses={plan.pauses} fps={fps} scroller={scroller} />
        )}
      </div>
      <div className="pauses__foot">
        <Button variant="primary" block off={off} onClick={() => leave(takePausesOut)}>
          {going ? `Remove ${some(going, 'pause', 'pauses')}` : 'Remove pauses'}
        </Button>
      </div>
    </div>
  );
}

/** How far the listening is. While it stands here it is nowhere else. */
function Listening() {
  const work = useWorkHere();
  return work && <Working work={work} />;
}

/** What is not cut although one could expect it, each only where it is so. */
function Stays({ p, plan }: { p: Project; plan: PausePlan }) {
  const along = usePauses((now) => now.along).filter((id) => p.clips[id]);
  const { stay, whole, wordless } = plan;
  const lines: ReactNode[] = [];
  if (stay.length)
    lines.push(
      <p key="stay">
        {listed(stay.map((id) => nameOf(p, id)))} {stay.length === 1 ? 'is' : 'are'} locked and will not move.
      </p>,
    );
  if (whole.length)
    lines.push(
      <div key="whole" className="pauses__line">
        <span>{some(whole.length, 'picture without sound stays', 'pictures without sound stay')} whole.</span>
        <Button size="sm" onClick={() => usePauses.setState({ along: [...along, ...whole] })}>
          Cut {whole.length === 1 ? 'it' : 'them'} too
        </Button>
      </div>,
    );
  else if (along.length)
    lines.push(
      <div key="along" className="pauses__line">
        <span>
          {some(along.length, 'picture without sound is', 'pictures without sound are')} cut as well.
        </span>
        <Button size="sm" onClick={() => usePauses.setState({ along: [] })}>
          Leave {along.length === 1 ? 'it' : 'them'} whole
        </Button>
      </div>,
    );
  if (wordless.length)
    lines.push(
      <p key="wordless">
        Nobody speaks in {wordless.length} of these clips.{' '}
        {wordless.length === 1 ? 'It stays as it is.' : 'They stay as they are.'}
      </p>,
    );
  return lines.length > 0 && <div className="pauses__stays">{lines}</div>;
}

/**
 * The tracks somebody speaks on. A voice that lies by itself is not to be told from a song with a singer:
 * beside the sound of a camera it is taken for music, and its words may be cut into, until its track is ticked.
 */
function SpeaksOn({ p }: { p: Project }) {
  const tracks = soundTracks(p).map((track) => {
    const anyway = clipsOnTrack(p, track.id).every((c) => c.type !== 'audio' || takenForVoice(p, c));
    return { track, anyway, on: anyway || track.speech, label: trackLabel(p, track) };
  });
  if (tracks.length < 2) return null;
  const on = tracks.filter((one) => one.on).map(({ label }) => label);
  return (
    <Section
      id="pauses-speech"
      title={
        on.length
          ? `Somebody speaks on ${on.length > 3 ? `${on.length} tracks` : listed(on)}`
          : 'Tick the tracks somebody speaks on'
      }
      defaultCollapsed
    >
      {tracks.map(({ track, anyway, on, label }) => (
        <button
          key={track.id}
          type="button"
          role="checkbox"
          aria-checked={on}
          className="pauses__tick"
          onClick={() => cmd.setSpeaking(track.id, !track.speech, track.id)}
          {...(anyway && { ...tip(ANYWAY, undefined, 'bottom', { why: true }), ...offProps(ANYWAY) })}
        >
          <span className="pauses__box">{on && <Check />}</span>
          <span className="th__tag mono">{label}</span>
          <span className="pauses__name">{whatIsOn(p, track)}</span>
        </button>
      ))}
    </Section>
  );
}
