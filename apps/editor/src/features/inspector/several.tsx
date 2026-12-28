/** What the rows of a panel need to stand for one clip and for several alike. */
import type { ReactNode } from 'react';
import { beginGesture } from '../../state/props';
import { Slider, Switch } from '../../ui/core';
import { spokenValue } from '../../ui/spoken';
import { ColorField, NumberField, Row } from './controls';

/** What several things have in one setting: that of the first, and whether another has it otherwise. */
export interface Shared<T> {
  value: T;
  mixed: boolean;
}

/** `all` is never empty: a section is there for the clips it has. */
export function shared<C, T>(all: readonly C[], read: (one: C) => T): Shared<T> {
  const value = read(all[0]);
  return { value, mixed: all.some((one) => read(one) !== value) };
}

/** For a control that marks one of its choices: none where they differ. */
export const chosen = <T,>({ value, mixed }: Shared<T>): T | null => (mixed ? null : value);

/**
 * The label of a row in a group that a switch turns on: the colour of the outline, of the shadow.
 * On screen the group is plain from where the row stands. Read out, the row is on its own, and a
 * panel would hold three controls called Colour: there its name begins with the group's.
 */
export const part = (of: string, label: string): ReactNode => (
  <>
    <span className="sr-only">{of} </span>
    {label}
  </>
);

/** A number with its slider. A drag of either is one undo step, however many clips it is for. */
export function NumberSetting({
  label,
  of,
  onChange,
  min,
  max,
  scale = 1,
  precision = 0,
  suffix,
  defaultValue,
}: {
  label: ReactNode;
  of: Shared<number>;
  onChange: (value: number) => void;
  min: number;
  max: number;
  scale?: number;
  precision?: number;
  suffix?: string;
  defaultValue?: number;
}) {
  return (
    <Row label={label}>
      <Slider
        value={of.value}
        min={min}
        max={max}
        onChange={onChange}
        onStart={beginGesture}
        defaultValue={defaultValue}
        valueText={(value) => spokenValue(value, { scale, precision, suffix })}
      />
      <NumberField
        {...of}
        onChange={onChange}
        onStart={beginGesture}
        min={min}
        max={max}
        step={(max - min) / 300}
        scale={scale}
        precision={precision}
        suffix={suffix}
        defaultValue={defaultValue}
      />
    </Row>
  );
}

export function ColorSetting({
  label,
  of,
  onChange,
}: {
  label: ReactNode;
  of: Shared<string>;
  onChange: (color: string) => void;
}) {
  return (
    <Row label={label}>
      <ColorField {...of} onChange={onChange} onStart={beginGesture} />
    </Row>
  );
}

/** A switch by its label. What it turns on is set in the rows under it. */
export function SwitchSetting({
  label,
  name,
  of,
  onChange,
  children,
}: {
  label: string;
  /** What the switch is called read out, where the label says too little. */
  name?: string;
  of: Shared<boolean>;
  onChange: (on: boolean) => void;
  /** The rows that only count while it is on: there as soon as it is on for one of the clips. */
  children?: ReactNode;
}) {
  return (
    <>
      <Row label={label}>
        <Switch checked={of.value} mixed={of.mixed} onChange={onChange} label={name ?? label} />
      </Row>
      {children && (of.value || of.mixed) && <div className="subrows">{children}</div>}
    </>
  );
}
