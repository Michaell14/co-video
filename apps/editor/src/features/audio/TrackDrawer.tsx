/** What is done to the sound of one track beside its fader: EQ and compressor. */
import { DEFAULT_COMPRESSOR, DEFAULT_EQ, type Track, type TrackCompressor, type TrackEQ } from '@tandem/core';
import { decibels } from '../../state/loudness';
import { beginGesture, patchTrack, withParts } from '../../state/props';
import { Slider } from '../../ui/core';
import { NumberField, Row } from '../inspector/controls';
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

export function TrackDrawer({
  track: t,
  label,
  onClose,
  readOnly,
}: {
  track: Track;
  label: string;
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
      title={t.name ? `${t.name} · EQ & compressor` : 'EQ & compressor'}
      name={`EQ and compressor for ${label}`}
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
    </MixerDrawer>
  );
}
