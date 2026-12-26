/** How loud what somebody has listened to was: what the master's readings come to. */
import { type MasterReading, gainToDb, integratedOf, momentaryOf, shortTermOf } from '@tandem/core';

export interface LoudnessNow {
  /** The loudness of the last 0.4 seconds, in LUFS; −Infinity while there is nothing or nothing is measured. */
  momentary: number;
  /** Of the last 3 seconds. */
  shortTerm: number;
  /** Of all that was played since the log was begun; null for less than 0.4 seconds of it. */
  integrated: number | null;
  /** How much was played since then. */
  seconds: number;
  /** By how many dB the limiter turns down now: 0 when it has nothing to do or nothing is measured. */
  reduction: number;
  /** The highest sample since the log was begun, in dB below full scale; −Infinity for silence. */
  peak: number;
}

/** Tenths of a second after which the loudness of all of it is worked out anew. */
const ANEW = 10;

export class LoudnessLog {
  /** The energy of each tenth of a second (see `MasterChain`). */
  private energies = new Float64Array(600);
  private count = 0;
  private least = 1;
  private peak = 0;
  private integrated: number | null = null;
  /** How many tenths there were when `integrated` was worked out. */
  private at = 0;
  /** How many there were when measuring last began, or null while it rests. */
  private from: number | null = null;

  /**
   * Whether what is heard is being measured. What the last readings said of this moment is over with
   * the moment, also when one of them is still on its way.
   */
  set measuring(on: boolean) {
    if (on !== (this.from !== null)) this.from = on ? this.count : null;
    if (!on) this.least = 1;
  }

  push({ energies, peaks, least }: MasterReading): void {
    if (this.count + energies.length > this.energies.length) {
      const longer = new Float64Array(this.energies.length * 2 + energies.length);
      longer.set(this.energies);
      this.energies = longer;
    }
    this.energies.set(energies, this.count);
    this.count += energies.length;
    if (this.from !== null) this.least = least;
    this.peak = Math.max(this.peak, ...peaks);
  }

  reset(): void {
    this.count = this.at = 0;
    if (this.from !== null) this.from = 0;
    this.least = 1;
    this.peak = 0;
    this.integrated = null;
  }

  now(): LoudnessNow {
    const { count } = this;
    const all = this.energies.subarray(0, count);
    // A second more or less of an hour makes no difference to it, and to work it out for every frame would.
    if (count >= 4 && (this.integrated === null || count - this.at >= ANEW)) {
      this.integrated = integratedOf(all);
      this.at = count;
    }
    return {
      momentary: this.from === null ? -Infinity : momentaryOf(all.subarray(this.from)),
      shortTerm: shortTermOf(all),
      integrated: this.integrated,
      seconds: count / 10,
      reduction: this.least < 1 ? -gainToDb(this.least) : 0,
      peak: this.peak > 0 ? 20 * Math.log10(this.peak) : -Infinity,
    };
  }
}
