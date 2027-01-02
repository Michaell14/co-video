/** What is done to the sound of one track beside its fader: EQ, compressor, and going down for a voice. */
import { Check } from 'lucide-react';
import { useEffect, useId, useRef } from 'react';
import {
  DEFAULT_COMPRESSOR,
  DEFAULT_DUCK,
  DEFAULT_EQ,
  trackLabel,
  tracksOf,
  type Project,
  type Track,
  type TrackCompressor,
  type TrackDuck,
  type TrackEQ,
} from '@tandem/core';
import { useSpeechProgress } from '../../session/useSpeech';
import { cmd } from '../../state/commands';
import { duckNow, duckNowSaid } from '../../state/ducking';
import { decibels } from '../../state/loudness';
import type { MixerDrawer as MixerDrawerOpened } from '../../state/ui';
import { beginGesture, patchTrack, withParts } from '../../state/props';
import { Slider } from '../../ui/core';
import { bringFocus } from '../../ui/focus';
import { spokenValue } from '../../ui/spoken';
import { NumberField, Row } from '../inspector/controls';
import { trackSays } from '../timeline/describe';
import { DrawerSection, MixerDrawer } from './MixerDrawer';

/** A setting of a drawer: its name, a slider and the number, as a row of the inspector has them. */
export function DrawerRow({
  label,
  name,
  value,
  min,
  max,
  step = 0.1,
  precision = 1,
  suffix,
  defaultValue,
  origin,
  numberMin = min,
  onChange,
  valueText,
}: {
  label: string;
  /** What it is called when read out, where the label alone does not say. */
  name: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  precision?: number;
  suffix: string;
  defaultValue: number;
  origin?: number;
  /** The least the number takes, where that is less than the slider's. */
  numberMin?: number;
  onChange: (value: number) => void;
  valueText: (value: number) => string;
}) {
  const set = (v: number) => onChange(Number((Math.round(v / step) * step).toFixed(precision)));
  return (
    <Row label={label}>
      <Slider
        value={value}
        min={min}
        max={max}
        step={step}
        origin={origin}
        defaultValue={defaultValue}
        onStart={beginGesture}
        onChange={set}
        ariaLabel={name}
        valueText={valueText}
      />
      <NumberField
        value={value}
        min={numberMin}
        max={max}
        step={step}
        precision={precision}
        suffix={suffix}
        defaultValue={defaultValue}
        onStart={beginGesture}
        onChange={set}
        ariaLabel={name}
      />
    </Row>
  );
}

const BANDS = [
  ['high', 'High'],
  ['mid', 'Mid'],
  ['low', 'Low'],
] as const;

type TrackOpened = Extract<MixerDrawerOpened, { kind: 'track' }>;

export function TrackDrawer({
  project,
  track: t,
  label,
  opened,
  onClose,
  readOnly,
}: {
  project: Project;
  track: Track;
  label: string;
  /** What it was opened for. */
  opened: TrackOpened;
  onClose: () => void;
  readOnly: boolean;
}) {
  const eq = t.eq ?? DEFAULT_EQ;
  const comp = t.compressor ?? DEFAULT_COMPRESSOR;
  const setEq = (parts: Partial<TrackEQ>, merge = true) =>
    patchTrack(t.id, (now) => ({ eq: withParts(now.eq ?? DEFAULT_EQ, parts) }), merge);
  const setComp = (parts: Partial<TrackCompressor>, merge = true) =>
    patchTrack(
      t.id,
      (now) => ({ compressor: withParts(now.compressor ?? DEFAULT_COMPRESSOR, parts) }),
      merge,
    );
  return (
    <MixerDrawer
      tag={label}
      title={
        <>
          {t.name && (
            <>
              <bdi>{t.name}</bdi> ·{' '}
            </>
          )}
          EQ, compressor & ducking
        </>
      }
      name={`EQ, compressor and ducking for ${trackSays(label, t.name)}`}
      onClose={onClose}
    >
      <DrawerSection
        title="EQ"
        on={eq.enabled}
        onSwitch={(enabled) => setEq({ enabled }, false)}
        label="Enable EQ"
        inert={readOnly}
      >
        {BANDS.map(([band, title]) => (
          <DrawerRow
            key={band}
            label={title}
            name={`EQ ${band}`}
            value={eq[band]}
            min={-18}
            max={18}
            origin={0}
            defaultValue={DEFAULT_EQ[band]}
            suffix="dB"
            onChange={(v) => setEq({ [band]: v })}
            valueText={decibels}
          />
        ))}
      </DrawerSection>
      <DrawerSection
        title="Compressor"
        on={comp.enabled}
        onSwitch={(enabled) => setComp({ enabled }, false)}
        label="Enable compressor"
        inert={readOnly}
      >
        <DrawerRow
          label="Threshold"
          name="Compressor threshold"
          value={comp.threshold}
          min={-60}
          max={0}
          step={1}
          precision={0}
          defaultValue={DEFAULT_COMPRESSOR.threshold}
          suffix="dB"
          onChange={(threshold) => setComp({ threshold })}
          valueText={decibels}
        />
        <DrawerRow
          label="Ratio"
          name="Compressor ratio"
          value={comp.ratio}
          min={1}
          max={20}
          defaultValue={DEFAULT_COMPRESSOR.ratio}
          suffix=": 1"
          onChange={(ratio) => setComp({ ratio })}
          valueText={(v) => `${v.toFixed(1)} to 1`}
        />
        <DrawerRow
          label="Make-up"
          name="Compressor make-up gain"
          value={comp.makeup}
          min={0}
          max={24}
          defaultValue={DEFAULT_COMPRESSOR.makeup}
          suffix="dB"
          onChange={(makeup) => setComp({ makeup })}
          valueText={decibels}
        />
      </DrawerSection>
      <Ducking project={project} track={t} opened={opened} readOnly={readOnly} />
    </MixerDrawer>
  );
}

const seconds = (v: number): string => spokenValue(v, { precision: 2, suffix: 's' });

/** Music that goes down while somebody speaks: how far and how fast, and who that is. */
function Ducking({
  project,
  track: t,
  opened,
  readOnly,
}: {
  project: Project;
  track: Track;
  opened: TrackOpened;
  readOnly: boolean;
}) {
  const heading = useId();
  const ref = useRef<HTMLElement>(null);
  // Whoever is sent here from elsewhere finds this part in view and the keyboard on it: on the first
  // tick where one is asked for, else on the switch.
  useEffect(() => {
    if (opened.at !== 'ducking') return;
    ref.current?.scrollIntoView({ block: 'start' });
    const first = opened.asks ? '[role="checkbox"]' : '[role="switch"]';
    const answer = ref.current?.querySelector<HTMLElement>(first);
    if (answer) bringFocus(answer, { preventScroll: true });
  }, [opened]);
  const speech = useSpeechProgress();
  const duck = t.duck ?? DEFAULT_DUCK;
  const set = (parts: Partial<TrackDuck>) =>
    patchTrack(t.id, (now) => ({ duck: withParts(now.duck ?? DEFAULT_DUCK, parts) }), true);
  const others = tracksOf(project).audio.filter((other) => other.id !== t.id);
  // Where it is asked who speaks, it can be whoever is on this very track: the press was made on the
  // voice then, and with the others alone to tick the music would be taken for it.
  const ticks = opened.asks && others.length ? [...others, t] : others;
  const said = !others.length
    ? 'There is no other sound track. Put the voice on a track of its own.'
    : duck.enabled || opened.asks
      ? `${duckNowSaid(duckNow(project, t.id, speech))}.`
      : null;
  return (
    <DrawerSection
      wide
      title="Ducking"
      on={duck.enabled}
      onSwitch={(on) => cmd.setDucking(t.id, on)}
      label="Lower this track while somebody speaks"
      inert={readOnly}
      ref={ref}
      beside={
        <div>
          <div className="mixer__ticks" role="group" aria-labelledby={heading} inert={readOnly}>
            <span id={heading}>Somebody speaks on</span>
            {ticks.map((other) => (
              <button
                key={other.id}
                type="button"
                role="checkbox"
                aria-checked={other.speech}
                className="mixer__tick"
                onClick={() => cmd.setSpeaking(other.id, !other.speech, t.id)}
              >
                <span className="mixer__tickbox">{other.speech && <Check />}</span>
                <span className="th__tag mono">{trackLabel(project, other)}</span>
                <span>
                  <bdi>{other.name}</bdi>
                  {other.id === t.id && (other.name ? ' (this track)' : 'this track')}
                </span>
              </button>
            ))}
          </div>
          <p className="mixer__said" role="status">
            {said}
          </p>
        </div>
      }
    >
      <DrawerRow
        label="Amount"
        name="Amount, how far it goes down"
        value={duck.amount}
        min={-40}
        max={0}
        step={0.5}
        defaultValue={DEFAULT_DUCK.amount}
        suffix="dB"
        onChange={(amount) => set({ amount })}
        valueText={decibels}
      />
      <DrawerRow
        label="Fade down"
        name="Fade down, how long it takes to go down"
        value={duck.down}
        min={0.05}
        max={3}
        step={0.05}
        precision={2}
        defaultValue={DEFAULT_DUCK.down}
        suffix="s"
        onChange={(down) => set({ down })}
        valueText={seconds}
      />
      <DrawerRow
        label="Fade up"
        name="Fade up, how long it takes to come back"
        value={duck.up}
        min={0.05}
        max={5}
        step={0.05}
        precision={2}
        defaultValue={DEFAULT_DUCK.up}
        suffix="s"
        onChange={(up) => set({ up })}
        valueText={seconds}
      />
    </DrawerSection>
  );
}
