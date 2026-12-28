/**
 * What there is to be shown of a recording of the screen, a camera or a sound while it is under way.
 * `recorder.ts` says so, which has the engine with it: this has not, so that every screen can go by it.
 */
import type { CaptureKind } from '@tandem/engine';
import { useSyncExternalStore } from 'react';

export type RecorderNow =
  /** The browser asks the person what may be recorded. */
  | { step: 'asking' }
  /** Not all of it can be had, and why. The rest waits for a word. */
  | { step: 'without'; missing: readonly string[] }
  /** `kinds` is what will be recorded: not what cannot be had, or went away meanwhile. */
  | { step: 'counting'; left: number; kinds: readonly CaptureKind[] }
  | {
      step: 'running';
      /** Whole seconds since it was begun. */
      seconds: number;
      /** How loud the sound is, 0 to 1. Null when none is recorded. */
      level: number | null;
      /** One line about what is wrong, or null. */
      note: string | null;
    }
  /** It is over, and its files go into the project. */
  | { step: 'keeping' };

export interface Recorder {
  now: RecorderNow | null;
  /** The picture of the camera, to be looked at by whoever is in it. */
  camera: MediaStream | null;
  /** A screen is recorded, beside which the camera is small. */
  screen: boolean;
  /** Both are told what was pressed: it goes with the bar, and the keyboard goes on from there. */
  stop: (pressed: Element) => void;
  throwAway: (pressed: Element) => void;
}

const IDLE: Recorder = { now: null, camera: null, screen: false, stop: () => {}, throwAway: () => {} };
let recorder = IDLE;
const listeners = new Set<() => void>();

export const recorderNow = (): RecorderNow | null => recorder.now;

/** Say how it stands. Without an argument there is none any more. */
export function setRecorder(next: Partial<Recorder> | null): void {
  recorder = next ? { ...recorder, ...next } : IDLE;
  for (const listener of [...listeners]) listener();
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const useRecorder = (): Recorder => useSyncExternalStore(subscribe, () => recorder);

/** Which step it is at, for what is not to be drawn anew five times a second. */
export const useRecorderStep = (): RecorderNow['step'] | null =>
  useSyncExternalStore(subscribe, () => recorder.now?.step ?? null);
