/** The fader of a strip: a track's volume, or the master's. */
import { useRef, useState } from 'react';
import { clamp, MASTER_RANGE } from '@tandem/core';
import { beginGesture } from '../../state/props';
import { decibels } from '../../state/loudness';
import { SLOP } from '../../ui/hold';
import { isDoublePress, type Press } from '../../ui/press';
import { useFaderKeys } from '../inspector/sliderKeys';

export const { min: DB_MIN, max: DB_MAX } = MASTER_RANGE;
/** Fader law: more travel around unity, where mixing decisions are made. */
export const dbToPos = (db: number): number => Math.pow(clamp((db - DB_MIN) / (DB_MAX - DB_MIN), 0, 1), 2.2);
const posToDb = (pos: number): number => DB_MIN + Math.pow(clamp(pos, 0, 1), 1 / 2.2) * (DB_MAX - DB_MIN);

/** Put the cap of a fader, and what is read out of it, at a level without drawing the strip again. */
export function placeFader(fader: HTMLElement, db: number): void {
  const cap = fader.querySelector<HTMLElement>('.fader__cap');
  if (!cap) return;
  cap.style.bottom = capAt(db);
  cap.setAttribute('aria-valuenow', String(db));
  cap.setAttribute('aria-valuetext', decibels(db));
}

const capAt = (db: number): string => `calc(${dbToPos(db)} * (100% - 16px))`;

export interface FaderProps {
  label: string;
  value: number;
  onChange: (db: number) => void;
  /** The value at this moment, where it moves on its own (see `placeFader`). */
  now?: () => number;
  /** A drag or a run of presses begins and is over: what it writes belongs together. */
  onHold?: () => void;
  onRelease?: () => void;
  /** A double-click asks for 0 dB. */
  onReset?: () => void;
  onContextMenu?: (e: React.MouseEvent) => void;
}

export function Fader({
  label,
  value,
  onChange,
  now,
  onHold,
  onRelease,
  onReset,
  onContextMenu,
}: FaderProps) {
  const ref = useRef<HTMLDivElement>(null);
  const lastPress = useRef<Press | null>(null);
  /**
   * Where a finger has come down that has not said yet what it wants: one that goes on resting opens the
   * menu. The level goes there as it moves or is lifted.
   */
  const rests = useRef<{ x: number; y: number } | null>(null);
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
    now,
    onHold,
    onRelease,
  });
  const from = (y: number) => {
    const r = ref.current!.getBoundingClientRect();
    return Math.round(posToDb(1 - (y - r.top - 8) / (r.height - 16)) * 10) / 10;
  };
  const letGo = (e: React.PointerEvent) => {
    rests.current = null;
    if (!active) return;
    e.currentTarget.releasePointerCapture(e.pointerId);
    setActive(false);
    onRelease?.();
  };
  return (
    <div
      ref={ref}
      className="fader"
      data-active={active}
      onContextMenu={onContextMenu}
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
        onHold?.();
        beginGesture();
        rests.current = e.pointerType === 'touch' ? { x: e.clientX, y: e.clientY } : null;
        if (!rests.current) onChange(from(e.clientY));
      }}
      onPointerMove={(e) => {
        const at = rests.current;
        if (!active || (at && Math.hypot(e.clientX - at.x, e.clientY - at.y) < SLOP)) return;
        rests.current = null;
        onChange(from(e.clientY));
      }}
      onPointerUp={(e) => {
        if (active && rests.current) onChange(from(e.clientY));
        letGo(e);
      }}
      onPointerCancel={letGo}
      onDoubleClick={() => (onReset ? onReset() : onChange(0))}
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
      <div className="fader__cap" style={{ bottom: capAt(value) }} {...keys} />
    </div>
  );
}
