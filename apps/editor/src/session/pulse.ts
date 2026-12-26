/**
 * Whether the other end of an open connection is still there, and whether it has everything it
 * was sent.
 *
 * A browser says neither. A socket whose network has gone without a word stays "open" for minutes,
 * and what is handed to it is gone from sight at once. One question answers both: a sync step 1,
 * which every server answers with a step 2, whatever the role of the link. Messages keep their
 * order, so the answer to a question that was asked after a change also says that the change has
 * arrived.
 *
 * A server that is asked twice before it gets to answer answers once. So one question is on its
 * way at a time, and whatever is sent meanwhile is asked about afterwards.
 */

/** How long nothing may arrive before the server is asked for a sign of life. */
export const QUIET_MS = 10_000;
/** How long nothing may arrive after a question before the connection counts as lost. */
export const LOST_MS = 15_000;
/** The same after the browser has said that the network went or came. */
export const LOST_SOON_MS = 5000;
/**
 * The same for the first question of a connection. Its answer is the document, which arrives in
 * one piece, and on a slow link nothing is seen of it until all of it is here.
 */
export const LOST_FIRST_MS = 90_000;
/** How long a question is on its way before it is no longer said that all is well. */
export const DOUBT_MS = 2000;
/** The server is asked whether it has a change this long after the last one… */
export const ASK_AFTER_MS = 300;
/** …and this long after the first while they keep coming, as they do through a drag. */
export const ASK_LATEST_MS = 3000;

interface Wire {
  /** Send the question. */
  ask: () => void;
  /** How many bytes handed to the connection have not left for the server yet. */
  waiting: () => number;
  /** Nothing has come back for too long: the connection is as good as closed. */
  onLost: () => void;
  /** `settled` has changed. */
  onChange: () => void;
}

export class Pulse {
  /** The server has answered, has everything it was sent, and nothing speaks against it being there. */
  settled = false;
  private running = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** The server has answered a question on this connection. */
  private known = false;
  /** When something arrived last. */
  private heardAt = 0;
  /** When the question that is on its way was asked, and what was waiting to leave at the last look. */
  private asked: { at: number; waiting: number } | null = null;
  /** How long to wait for a sign of life once a question is on its way. */
  private patience = LOST_MS;
  /** Something the question on its way says nothing about: when the first and the last of it were sent. */
  private unasked: { first: number; last: number } | null = null;
  /** The question on its way is about something, not only a sign of life. */
  private about = false;

  constructor(private readonly wire: Wire) {}

  /** The connection is open: ask the first question. */
  start(): void {
    this.stop();
    this.running = true;
    this.heardAt = Date.now();
    this.put(LOST_FIRST_MS);
    this.turn();
  }

  /** The connection is gone, and with it whatever was on its way. */
  stop(): void {
    this.running = this.known = this.about = false;
    this.asked = this.unasked = null;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.judge(false);
  }

  /** Something the server is to have was sent. */
  sent(): void {
    if (!this.running) return;
    const now = Date.now();
    this.unasked = { first: this.unasked?.first ?? now, last: now };
    this.turn();
  }

  /** Something arrived, be it only a sign of life. */
  heard(): void {
    if (!this.running) return;
    this.heardAt = Date.now();
    this.turn();
  }

  /** The answer to the question arrived. */
  answered(): void {
    if (!this.running) return;
    this.known = true;
    this.asked = null;
    this.about = false;
    this.heard();
  }

  /**
   * The browser says that the network went or came. It says so of any network and not of this
   * connection, which may well go on, so it is asked, and has less time to answer than usual.
   */
  probe(): void {
    if (!this.running || !this.known) return;
    this.heardAt = Date.now();
    if (this.asked) this.asked.at = this.heardAt;
    else this.put(LOST_SOON_MS);
    this.patience = LOST_SOON_MS;
    this.turn();
  }

  private put(patience: number): void {
    this.patience = patience;
    this.about = this.unasked !== null;
    this.unasked = null;
    this.wire.ask();
    this.asked = { at: Date.now(), waiting: this.wire.waiting() };
  }

  private judge(settled: boolean): void {
    if (settled === this.settled) return;
    this.settled = settled;
    this.wire.onChange();
  }

  /** Do what is due by now, and come back when the next thing is. */
  private turn(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const now = Date.now();
    // The clock of the device may have been put back. Nothing has been heard later than now.
    this.heardAt = Math.min(this.heardAt, now);
    if (!this.asked) {
      const due = this.unasked
        ? Math.min(this.unasked.last + ASK_AFTER_MS, this.unasked.first + ASK_LATEST_MS)
        : this.heardAt + QUIET_MS;
      if (now < due) {
        this.judge(this.known && !this.unasked);
        this.wake(due - now);
        return;
      }
      this.put(LOST_MS);
    }
    const { asked } = this;
    if (!asked) return;
    const waiting = this.wire.waiting();
    // What was handed over before the question is still leaving, so somebody takes it.
    if (waiting < asked.waiting) this.heardAt = now;
    asked.waiting = waiting;
    const silent = now - Math.max(Math.min(asked.at, now), this.heardAt);
    if (silent >= this.patience) {
      this.wire.onLost();
      return;
    }
    const doubted = silent >= DOUBT_MS;
    this.judge(this.known && !this.unasked && !this.about && !doubted);
    this.wake(Math.min(doubted ? QUIET_MS : DOUBT_MS - silent, this.patience - silent));
  }

  private wake(after: number): void {
    // Also with a clock that has been put back no wait is longer than the longest there is.
    this.timer = setTimeout(() => this.turn(), Math.min(after, QUIET_MS));
  }
}
