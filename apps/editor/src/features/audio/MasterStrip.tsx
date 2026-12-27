/** The last strip of the mixer: all of the sound together, with its fader and its limiter. */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { LoudnessNow } from '@tandem/engine';
import type { ProjectSettings } from '@tandem/core';
import { usePlayer, useProject, useSession } from '../../session/hooks';
import { decibels, lufsText } from '../../state/loudness';
import { beginGesture, commit } from '../../state/props';
import { useUI } from '../../state/ui';
import { Button, ButtonRow, cx, NumberField, tip } from '../../ui/core';
import { watchLevels } from '../timeline/levels';
import { DB_MAX, DB_MIN, Fader } from './Fader';
import { Meter, type Channels } from './LevelMeter';

const masterLevels: Channels = (levels) => levels.master;
const TOO_LOUD = 'Too loud: this will crackle. Turn the master down or switch the limiter on.';
/** What the limiter has to take before it counts as working, in dB, and how long that is shown for. */
const WORKING_DB = 0.5;
const WORKING_MS = 300;

/** Write settings of the master: a drag of one of its controls is one undo step. */
export const setMaster = (patch: Partial<ProjectSettings>, merge = false): void =>
  commit([{ op: 'settings', patch }], merge);

/**
 * How loud what plays is, read again every `every` milliseconds while it plays. Null without a
 * player. The meters move with every frame; a figure somebody is to read has to stand for a moment.
 */
export function useLoudnessNow(every: number): LoudnessNow | null {
  const player = usePlayer();
  const { loudness } = useSession();
  const [now, setNow] = useState<LoudnessNow | null>(() => player?.loudness() ?? null);
  useEffect(() => {
    if (!player) return;
    const read = () => setNow(player.loudness());
    read();
    let since = Infinity;
    const stopMeters = watchLevels(player, (_levels, elapsed) => {
      since += elapsed;
      if (since < every) return;
      since = 0;
      read();
    });
    // What was played is forgotten on request, also while nothing plays.
    const stopLog = loudness.subscribe(read);
    return () => {
      stopMeters();
      stopLog();
    };
  }, [player, loudness, every]);
  return now;
}

function ShortTerm() {
  const now = useLoudnessNow(250);
  return (
    <div className="strip__pan strip__loud mono" title="How loud the last 3 seconds were">
      {lufsText(now?.shortTerm ?? null)}
    </div>
  );
}

/** The switch of the limiter. It is amber while the limiter holds something back. */
function LimitButton({ on, ceiling, readOnly }: { on: boolean; ceiling: number; readOnly: boolean }) {
  const player = usePlayer();
  const { loudness } = useSession();
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!player) return;
    let left = 0;
    return watchLevels(player, (_levels, elapsed) => {
      left = player.loudness().reduction > WORKING_DB ? WORKING_MS : left - elapsed;
      if (left === WORKING_MS) loudness.noteHeld();
      const working = String(left > 0);
      if (ref.current && ref.current.dataset.working !== working) ref.current.dataset.working = working;
    });
  }, [player, loudness]);
  return (
    <button
      ref={ref}
      className={cx('strip__btn hit', on && 'strip__btn--limit')}
      aria-label="Limiter, master"
      aria-pressed={on}
      inert={readOnly}
      onClick={() => setMaster({ limiter: !on })}
      {...tip(
        on
          ? `Limiter on: loud moments are held at ${decibels(ceiling)}`
          : 'Limiter off: loud moments can crackle',
      )}
    >
      LIMIT
    </button>
  );
}

export function MasterStrip({
  open,
  onOpen,
  readOnly,
}: {
  open: boolean;
  onOpen: () => void;
  readOnly: boolean;
}) {
  const { masterVolume, limiter, ceiling } = useProject((p) => p.settings);
  const set = useCallback((volume: number) => setMaster({ masterVolume: volume }, true), []);
  return (
    <div
      className="strip strip--master"
      role="group"
      aria-label="Master"
      data-readonly={readOnly || undefined}
    >
      <div className="strip__name">
        <span className="th__tag mono" style={{ color: 'var(--accent)' }}>
          MIX
        </span>
        <span>Master</span>
      </div>
      <ShortTerm />
      <div className="strip__main">
        <Meter channels={2} pick={masterLevels} tooLoud={TOO_LOUD} />
        <div className="strip__fader" inert={readOnly}>
          <Fader label="Volume, master" value={masterVolume} onChange={set} />
        </div>
      </div>
      <div inert={readOnly}>
        <NumberField
          value={masterVolume}
          onChange={set}
          onStart={beginGesture}
          min={DB_MIN}
          max={DB_MAX}
          step={0.1}
          precision={1}
          suffix="dB"
          defaultValue={0}
          ariaLabel="Volume, master"
        />
      </div>
      <ButtonRow className="strip__btns strip__btns--master" label="Limiter and loudness, master">
        <LimitButton on={limiter} ceiling={ceiling} readOnly={readOnly} />
        <button
          className={cx('strip__btn hit', open && 'strip__btn--open')}
          data-opens="master"
          aria-label="Loudness and limiter"
          aria-expanded={open}
          onClick={onOpen}
          {...tip('Loudness and limiter')}
        >
          LUFS
        </button>
      </ButtonRow>
    </div>
  );
}

/**
 * The limiter is on in every project, also in one from before there was one, and a project that
 * goes over full level sounds different for it. Whoever plays such a project here is told once
 * what happens to it, and can have it as it was. Not where the master was turned up for it: whoever
 * did that knows.
 */
export function LimiterNote({ readOnly }: { readOnly: boolean }) {
  const { id, loudness } = useSession();
  const { held } = useSyncExternalStore(loudness.subscribe, loudness.get);
  const { limiter, masterVolume } = useProject((p) => p.settings);
  const told = useUI((s) => s.limiterTold[id] ?? false);
  if (!held || told || readOnly || !limiter || masterVolume > 0) return null;
  const tell = () => {
    const { limiterTold, set } = useUI.getState();
    set({ limiterTold: { ...limiterTold, [id]: true } });
  };
  return (
    <div className="mixer__note mixer__note--ask" role="status">
      <span>
        Parts of this project are too loud. They are now held back, so that they do not crackle. It may sound
        different from before.
      </span>
      <div className="mixer__noteacts">
        <Button size="sm" onClick={tell}>
          Keep it like this
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setMaster({ limiter: false });
            tell();
          }}
        >
          Switch it off
        </Button>
      </div>
    </div>
  );
}
