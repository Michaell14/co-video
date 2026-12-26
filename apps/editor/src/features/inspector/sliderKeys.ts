/**
 * The keyboard for the panels' own slider-like controls (colour wheels, curve points, faders):
 * the keys and the undo step of the kit's `Slider`, for controls that draw themselves.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import { beginGesture } from '../../state/props';
import { KEY_RUN_MS } from '../../ui/core';
import { sliderKey, type SliderRange } from '../../ui/slider';
import { useFieldSubject } from './controls';

/** The runs under way, each by what ends it. */
const runs = new Set<() => void>();
/** Whether the key press that is being handled, or was handled last, was a control's own. */
let own = false;

const endRuns = (): void => {
  for (const end of Array.from(runs)) end();
};

if (typeof window !== 'undefined') {
  // Heard ahead of every control. Whether a press is a control's own is known only when the
  // control has handled it, so it is the press after one that was not which ends the runs: after
  // a shortcut that selected another clip, or undid the step, the next press on the control opens
  // a step of its own and adds nothing to one that is no longer its. Shift is held for a larger
  // step and is part of a run.
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Shift') return;
      if (!own) endRuns();
      own = false;
    },
    true,
  );
  // A press of the pointer is another interaction, with an undo step of its own.
  window.addEventListener('pointerdown', endRuns, true);
}

export interface KeyRun {
  /** Call before a key press writes: the first press of a run opens the undo step. */
  press: () => void;
  /** The control has lost the keyboard: the next press begins a new run. */
  rest: () => void;
}

/**
 * A run of key presses on one control is one interaction, as one drag is: the presses that follow
 * each other within `KEY_RUN_MS` are written as merged commits into the undo step the first of
 * them opened. Anything else in between ends the run: another key, a press of the pointer, the
 * control losing the keyboard, or the control coming to stand for another clip (see
 * `FieldSubject`). One undo step is then never about two clips, or about more than the presses.
 * `onRest` is called when a run has ended, whichever way: a control that has something to say
 * about the outcome of an interaction says it then, as it does at the end of a drag.
 */
export function useKeyRun(onRest?: () => void): KeyRun {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rested = useRef(onRest);
  useLayoutEffect(() => {
    rested.current = onRest;
  });
  const rest = useCallback(() => {
    if (timer.current === null) return;
    clearTimeout(timer.current);
    timer.current = null;
    runs.delete(rest);
    rested.current?.();
  }, []);
  const press = useCallback(() => {
    own = true;
    if (timer.current === null) beginGesture();
    else clearTimeout(timer.current);
    runs.add(rest);
    timer.current = setTimeout(rest, KEY_RUN_MS);
  }, [rest]);
  const subject = useFieldSubject();
  useEffect(() => rest, [rest, subject]);
  return { press, rest };
}

/** With these the same keys are the editor's shortcuts, not the control's. */
export const isShortcut = (e: KeyboardEvent): boolean => e.ctrlKey || e.metaKey || e.altKey;

/**
 * A key the control answers stays with it, also where it has nothing to do: an arrow must not go
 * on to step the playhead, nor Delete to remove the selected clips.
 */
export function keepKey(e: KeyboardEvent): void {
  e.preventDefault();
  e.stopPropagation();
}

interface SliderKeys extends SliderRange {
  value: number;
  /** Writes the value a key asked for; it belongs to the undo step of the run of presses. */
  onChange: (value: number) => void;
  label: string;
  /** The value as it is read out. */
  valueText: string;
  /** The value at this moment, where it moves without the control being drawn again. */
  now?: () => number;
  /** Before the first press of a run writes, and when the run is over. */
  onHold?: () => void;
  onRelease?: () => void;
}

/**
 * What makes the handle of a vertical fader a slider for the keyboard and for assistive
 * technology. The pointer works the fader as a whole and never lands on the handle (it takes no
 * pointer events), so a press does not leave the keyboard there: the arrow keys stay the editor's
 * for someone using the mouse.
 */
export function useFaderKeys({
  value,
  onChange,
  label,
  valueText,
  now,
  onHold,
  onRelease,
  ...range
}: SliderKeys) {
  const run = useKeyRun(onRelease);
  return {
    role: 'slider',
    tabIndex: 0,
    'aria-label': label,
    'aria-orientation': 'vertical',
    'aria-valuemin': range.min,
    'aria-valuemax': range.max,
    'aria-valuenow': value,
    'aria-valuetext': valueText,
    onBlur: run.rest,
    onKeyDown: (e: KeyboardEvent) => {
      if (isShortcut(e)) return;
      const next = sliderKey(e.key, e.shiftKey, now?.() ?? value, range);
      if (next === undefined) return;
      keepKey(e);
      if (next === null) return;
      onHold?.();
      run.press();
      onChange(next);
    },
  } as const;
}
