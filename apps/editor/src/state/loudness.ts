/**
 * How loud the whole video is. Somebody has to play all of it once to know, and that is done here,
 * without sound and faster than it plays: for the open project, for this person alone. What came of
 * it is kept until the project closes. What the master's fader and its limiter make of that is
 * worked out from it at once, however often they are moved.
 */
import {
  audioPlan,
  profileThrough,
  rootOf,
  soundsTheSame,
  type AudioPlan,
  type ID,
  type MasterSettings,
  type MixProfile,
  type Project,
} from '@tandem/core';
import { measureMix, type MediaLibrary, type SpeechFinder } from '@tandem/engine';

/** What a measurement came to, and what it is true of. */
export interface Measured {
  profile: MixProfile;
  /** What was played for it. */
  plan: AudioPlan;
  /** The files that were not here and are not part of it. */
  missing: ReadonlySet<ID>;
  /** One of these has come since. */
  outdated: boolean;
}

export interface LoudnessState {
  measured: Measured | null;
  /** How far the measuring that is under way is, from 0 to 1 of what it is doing now. */
  running: { phase: 'listening' | 'measuring'; part: number } | null;
  /** The limiter was seen to hold something back while the project was played. */
  held: boolean;
}

/** Whether the main timeline has anything on it that can be heard. */
export const hasSound = (p: Project): boolean => audioPlan(rootOf(p)).voices.length > 0;

/** Whether what was measured is still what the project sounds like. */
export const isFresh = (measured: Measured, p: Project): boolean =>
  !measured.outdated && soundsTheSame(measured.plan, audioPlan(rootOf(p)));

/** The loudness (LUFS) of what was measured, through the master as `settings` have it. */
export const loudnessOf = (measured: Measured, settings: MasterSettings): number =>
  profileThrough(measured.profile, settings).lufs;

/** What is said where the limiter is off and the video goes over: the file cannot hold that. Null where it does not. */
export function crackles(measured: Measured, settings: MasterSettings): string | null {
  const over = settings.limiter ? 0 : profileThrough(measured.profile, settings).truePeak;
  return over < 0.05 ? null : `the loudest moment is ${over.toFixed(1)} dB too loud and will crackle.`;
}

/** A gain as it is shown and read out, with a real minus sign: `+3.5 dB`, `−9.0 dB`. */
export const decibels = (db: number): string => {
  const shown = Math.abs(db).toFixed(1);
  return `${shown === '0.0' ? '' : db > 0 ? '+' : '−'}${shown} dB`;
};

/** A loudness as it is shown: `−14.2 LUFS`, and `– LUFS` where there is none. */
export const lufsText = (lufs: number | null): string =>
  lufs === null || !Number.isFinite(lufs)
    ? '– LUFS'
    : `${lufs < 0 ? '−' : ''}${Math.abs(lufs).toFixed(1)} LUFS`;

/** What the measuring needs of the open project. */
export interface Measurable {
  project: () => Project;
  library: MediaLibrary;
  speech: SpeechFinder;
}

export class Loudness {
  private state: LoudnessState = { measured: null, running: null, held: false };
  private readonly listeners = new Set<() => void>();
  private run: { abort: AbortController; result: Promise<Measured | null> } | null = null;
  /** The files that have come since the measuring under way was begun. */
  private came = new Set<ID>();

  constructor(private readonly of: Measurable) {}

  get = (): LoudnessState => this.state;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  /**
   * Play the main timeline through and keep how loud it is. Asked for again while that goes on, it
   * is the same one. Null when it was given up; it fails with what went wrong.
   */
  measure(): Promise<Measured | null> {
    if (this.run) return this.run.result;
    const abort = new AbortController();
    const result = this.go(abort.signal).finally(() => {
      if (this.run?.abort !== abort) return;
      this.run = null;
      this.set({ running: null });
    });
    this.run = { abort, result };
    return result;
  }

  private async go(signal: AbortSignal): Promise<Measured | null> {
    this.set({ running: { phase: 'measuring', part: 0 } });
    const p = rootOf(this.of.project());
    const missing = new Set<ID>();
    this.came = new Set();
    try {
      const profile = await measureMix(p, this.of.library, {
        speech: this.of.speech,
        signal,
        onProgress: (part, phase) => {
          if (!signal.aborted) this.set({ running: { phase, part } });
        },
        onProblem: ({ assetId, reason }) => {
          if (reason === 'missing') missing.add(assetId);
        },
      });
      if (signal.aborted) return null;
      // One that was found missing and came before the end was played by nobody either.
      const outdated = Array.from(missing).some((id) => this.came.has(id));
      const measured: Measured = { profile, plan: audioPlan(p), missing, outdated };
      this.set({ measured });
      return measured;
    } catch (e) {
      if (signal.aborted) return null;
      throw e;
    }
  }

  /** Give up the measuring that is under way. What was measured before stays. */
  cancel(): void {
    this.run?.abort.abort();
    this.run = null;
    this.set({ running: null });
  }

  /** A file has come, or can be got at again: what was measured without it is not all of the sound. */
  arrived(assetId: ID): void {
    this.came.add(assetId);
    const { measured } = this.state;
    if (measured && !measured.outdated && measured.missing.has(assetId))
      this.set({ measured: { ...measured, outdated: true } });
  }

  /** The limiter holds something back that is being played. */
  noteHeld(): void {
    if (!this.state.held) this.set({ held: true });
  }

  /** What was played until now has been forgotten: whoever shows how loud it was looks again. */
  forgotten(): void {
    this.set({});
  }

  dispose(): void {
    this.listeners.clear();
    this.cancel();
  }

  private set(patch: Partial<LoudnessState>): void {
    this.state = { ...this.state, ...patch };
    for (const fn of Array.from(this.listeners)) fn();
  }
}
