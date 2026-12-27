/**
 * Whether the clock of this computer has been put forward while the server runs.
 *
 * What nobody needs any more is deleted by its age, and an age is worked out from two readings of
 * the clock. A computer whose battery is empty starts with a time that is long past and puts it
 * right once it is on the network: everything written before that moment is years old then. The
 * time since the computer was started goes on alike whatever the clock is set to, also while a
 * laptop sleeps, and shows the difference. Between two runs of the server there is nothing to
 * compare: a computer that was off for a year looks the same as one that was set a year on.
 */
import { uptime } from 'node:os';

/** Less than this is a clock that is being kept right, and matters to nothing that is measured in days. */
const SLACK_MS = 60_000;

export class ClockWatch {
  private at: number;
  private up: number;
  private forwardAt = -Infinity;

  constructor(private readonly upMs: () => number = () => uptime() * 1000) {
    this.at = Date.now();
    this.up = upMs();
  }

  /**
   * The time from which on dates can be compared with one of now, by the clock as it is now: when
   * it was first seen to have been put forward, or `-Infinity` when it never was. Something with
   * an earlier date may be younger than it looks, and is as good as new at that moment.
   */
  trustedSince(): number {
    const now = Date.now();
    const up = this.upMs();
    const ahead = now - this.at - (up - this.up);
    if (ahead > SLACK_MS) this.forwardAt = now;
    // Put back, so that moment may lie in the time to come.
    else if (ahead < -SLACK_MS) this.forwardAt = Math.min(this.forwardAt, now);
    this.at = now;
    this.up = up;
    return this.forwardAt;
  }
}
