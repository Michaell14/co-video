/** How loud the video is and how loud it is to be, and the limiter that keeps it from crackling. */
import { useMemo, useSyncExternalStore } from 'react';
import {
  DEFAULT_SETTINGS,
  formatClock,
  LOUDNESS_TARGETS,
  loudnessTarget,
  loudnessVerdict,
  MAIN,
  type MasterSettings,
} from '@tandem/core';
import { usePlayer, useProject, useSession } from '../../session/hooks';
import { cmd } from '../../state/commands';
import { crackles, hasSound, isFresh, loudnessOf, lufsText, type LoudnessState } from '../../state/loudness';
import { NO_SOUND } from '../../state/why';
import { Button, Select } from '../../ui/core';
import { Row } from '../inspector/controls';
import { setMaster, useLoudnessNow } from './MasterStrip';
import { DrawerSection, MixerDrawer } from './MixerDrawer';
import { DrawerRow } from './TrackDrawer';

const LUFS = 'How loud it sounds to the ear, over time. Closer to 0 is louder.';
/** The loudness the bar begins at; it ends at 0. */
const BAR_MIN = -36;
const onBar = (lufs: number): number => Math.min(1, Math.max(0, 1 - lufs / BAR_MIN));

const TARGETS = LOUDNESS_TARGETS.map((t) => ({ value: t.id, label: `${t.name} · −${-t.lufs} LUFS` }));

/** How loud it is at this moment, with a mark at what the video is to have. */
function Now({ target }: { target: number }) {
  const now = useLoudnessNow(100);
  return (
    <Row label="Now">
      <span className="loud__value mono" title={LUFS}>
        {lufsText(now?.momentary ?? null)}
      </span>
      <span className="loud__bar" aria-hidden="true">
        <i style={{ transform: `scaleX(${onBar(now?.momentary ?? -Infinity)})` }} />
        <b style={{ left: `${onBar(target) * 100}%` }} />
      </span>
    </Row>
  );
}

/** What the measuring is at, as it is said beside its bar. */
const doing = ({ phase, part }: NonNullable<LoudnessState['running']>): string =>
  `${phase === 'listening' ? 'Listening to the voices' : 'Measuring'}… ${Math.floor(part * 100)} %`;

function LoudnessSection({ readOnly }: { readOnly: boolean }) {
  const session = useSession();
  const player = usePlayer();
  const project = useProject((p) => p);
  const { measured, running } = useSyncExternalStore(session.loudness.subscribe, session.loudness.get);
  const { masterVolume, limiter, ceiling, loudnessTarget: chosen } = project.settings;
  const target = loudnessTarget(chosen);
  const now = useLoudnessNow(500);
  const sound = hasSound(project);
  const fresh = !!measured && isFresh(measured, project);
  const whole = useMemo(
    () => (measured ? loudnessOf(measured, { masterVolume, limiter, ceiling }) : null),
    [measured, masterVolume, limiter, ceiling],
  );
  const played = now?.integrated ?? null;
  const overall = !sound || running ? null : (whole ?? played);
  const beside = running
    ? doing(running)
    : !sound
      ? 'There is no sound on the timeline'
      : measured
        ? fresh
          ? project.seq === MAIN
            ? 'whole video'
            : 'whole video, not this compound clip'
          : 'before the last change'
        : played !== null
          ? `of the ${formatClock(now!.seconds)} played`
          : 'Not measured yet';
  return (
    <section className="mixer__fxcol">
      <div className="mixer__fxtitle">
        <span>Loudness</span>
      </div>
      <Now target={target.lufs} />
      <Row label="Overall">
        <span className="loud__value mono" title={LUFS} data-stale={(!!measured && !fresh) || undefined}>
          {lufsText(overall)}
        </span>
        <span className="loud__of">{beside}</span>
      </Row>
      {running && (
        <div
          className="progress"
          role="progressbar"
          aria-label="Measuring how loud the video is"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.floor(running.part * 100)}
          aria-valuetext={doing(running)}
        >
          <i style={{ width: `${running.part * 100}%` }} />
        </div>
      )}
      <div inert={readOnly} title={target.note}>
        <Row label="Loud enough for" stack>
          <Select
            value={target.id}
            options={TARGETS}
            onChange={(id) => setMaster({ loudnessTarget: id })}
            ariaLabel="Loud enough for"
          />
        </Row>
      </div>
      {overall !== null && Number.isFinite(overall) && (
        <p className="loud__verdict" data-stale={(!!measured && !fresh) || undefined}>
          {loudnessVerdict(overall, target)}
        </p>
      )}
      <div className="loud__acts">
        <div inert={readOnly}>
          <Button
            block
            variant="primary"
            busy={!!running}
            off={!sound && NO_SOUND}
            onClick={() => void cmd.matchLoudness()}
          >
            Make it as loud as {target.as}
          </Button>
        </div>
        {/* One button, so that the keyboard stays on it when the measuring begins and ends. */}
        {(running || !fresh) && (
          <Button
            block
            off={!sound && NO_SOUND}
            onClick={() => (running ? session.loudness.cancel() : void cmd.measureLoudness())}
          >
            {running ? 'Cancel' : measured ? 'Measure again' : 'Measure the whole video'}
          </Button>
        )}
        {!running && !measured && played !== null && (
          <Button
            block
            variant="ghost"
            onClick={() => {
              player?.resetLoudness();
              session.loudness.forgotten();
            }}
          >
            Reset
          </Button>
        )}
      </div>
    </section>
  );
}

/** What the limiter does at this moment, or what comes of it that it is off. */
function LimiterNow({ settings }: { settings: MasterSettings }) {
  const session = useSession();
  const player = usePlayer();
  const { measured } = useSyncExternalStore(session.loudness.subscribe, session.loudness.get);
  const { masterVolume, limiter: on, ceiling } = settings;
  const over = useMemo(
    () => (measured ? crackles(measured, { masterVolume, limiter: on, ceiling }) : null),
    [measured, masterVolume, on, ceiling],
  );
  const now = useLoudnessNow(250);
  const reduction = now?.reduction ?? 0;
  return (
    <p className="loud__verdict">
      {!on
        ? `Off: ${over ?? 'loud moments can crackle.'}`
        : player?.limits === false
          ? 'This browser cannot play the limiter. The export has it.'
          : reduction >= 0.1
            ? `Turning down by ${reduction.toFixed(1)} dB now.`
            : 'Not needed right now.'}
    </p>
  );
}

export function MasterDrawer({ onClose, readOnly }: { onClose: () => void; readOnly: boolean }) {
  const settings = useProject((p) => p.settings);
  const { limiter, ceiling } = settings;
  return (
    <MixerDrawer tag="MIX" title="Loudness & limiter" name="Loudness and limiter" onClose={onClose}>
      <LoudnessSection readOnly={readOnly} />
      <DrawerSection
        title="Limiter"
        on={limiter}
        onSwitch={(on) => setMaster({ limiter: on })}
        label="Limiter"
        inert={readOnly}
        after={<LimiterNow settings={settings} />}
      >
        <DrawerRow
          label="Ceiling"
          name="Ceiling of the limiter"
          value={ceiling}
          min={-6}
          numberMin={-12}
          max={0}
          defaultValue={DEFAULT_SETTINGS.ceiling}
          suffix="dB"
          onChange={(v) => setMaster({ ceiling: v }, true)}
          valueText={(v) => `${v < 0 ? 'minus ' : ''}${Math.abs(v).toFixed(1)} dB`}
        />
      </DrawerSection>
    </MixerDrawer>
  );
}
