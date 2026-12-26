/** The fader of a strip: a track's volume, or the master's. */
import { useRef, useState } from 'react';
import { clamp, MASTER_RANGE } from '@tandem/core';
import { beginGesture } from '../../state/props';
import { decibels } from '../../state/loudness';
import { isDoublePress, type Press } from '../../ui/press';
import { useFaderKeys } from '../inspector/sliderKeys';

export const { min: DB_MIN, max: DB_MAX } = MASTER_RANGE;
/** Fader law: more travel around unity, where mixing decisions are made. */
export const dbToPos = (db: number): number => Math.pow(clamp((db - DB_MIN) / (DB_MAX - DB_MIN), 0, 1), 2.2);
const posToDb = (pos: number): number => DB_MIN + Math.pow(clamp(pos, 0, 1), 1 / 2.2) * (DB_MAX - DB_MIN);

export function Fader({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number;
  onChange: (db: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const lastPress = useRef<Press | null>(null);
  const [active, setActive] = useState(false);
  const keys = useFaderKeys({
    value,
    min: DB_MIN,
    max: DB_MAX,
    step: 0.5,
    defaultValue: 0,
    onChange,
    label,
    valueText: decibels(value),
  });
  const from = (y: number) => {
    const r = ref.current!.getBoundingClientRect();
    return Math.round(posToDb(1 - (y - r.top - 8) / (r.height - 16)) * 10) / 10;
  };
  return (
    <div
      ref={ref}
      className="fader"
      data-active={active}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        const press = { time: e.timeStamp, x: e.clientX, y: e.clientY };
        const second = isDoublePress(lastPress.current, press);
        lastPress.current = second ? null : press;
        // The second press of a double-click only asks for the reset to 0 dB that follows: it
        // neither jumps the fader again nor opens another undo step.
        if (second) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        setActive(true);
        beginGesture();
        onChange(from(e.clientY));
      }}
      onPointerMove={(e) => active && onChange(from(e.clientY))}
      onPointerUp={(e) => {
        if (!active) return;
        e.currentTarget.releasePointerCapture(e.pointerId);
        setActive(false);
      }}
      onDoubleClick={() => onChange(0)}
    >
      <div className="fader__scale">
        {[12, 6, 0, -6, -12, -24, -48].map((db) => (
          <span
            key={db}
            style={{ bottom: `calc(8px + ${dbToPos(db)} * (100% - 16px))` }}
            data-zero={db === 0}
          >
            {db > 0 ? `+${db}` : db}
          </span>
        ))}
      </div>
      <div className="fader__track" />
      <div className="fader__cap" style={{ bottom: `calc(${dbToPos(value)} * (100% - 16px))` }} {...keys} />
    </div>
  );
}
