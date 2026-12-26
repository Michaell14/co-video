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
 *
 * A page is told of a message once all of it is there, and never how much of one has left the
 * machine. So a slow line that carries a large change looks like a dead one for as long as that
 * takes. It is given the time: for what was sent here, and for what the server says is coming.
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
/**
 * Each time that was not enough, the next connection has twice as long, up to this. A server from
 * before it announced large messages does not say how much is coming, and a document that takes
 * longer than the wait would otherwise begin again for ever.
 */
export const LOST_FIRST_MOST_MS = 16 * LOST_FIRST_MS;
/**
 * A line that carries less than this many bytes a second may be taken for a dead one. Every byte
 * that is known to be on its way, there or back, is waited for as long as this makes it.
 */
export const SLOWEST_LINE = 16 * 1024;
/** How long a question is on its way before it is no longer said that all is well. */
export const DOUBT_MS = 2000;
/**
 * How long the server may take to confirm a change before it counts as being without it. A line that
 * is merely slow has done it by then, and one that has died without a word shows nothing else.
 */
export const BEHIND_MS = 5000;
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
  /** `settled` or `behind` has changed. */
  onChange: () => void;
}

export class Pulse {
  /** The server has answered, has everything it was sent, and nothing speaks against it being there. */
  settled = false;
  /**
   * The server may be without something it was to have: nobody is connected to it, or it has had
   * time enough to confirm a change and has not. Between this and `settled` lies the moment that
   * every change takes to get there.
   */
  behind = true;
  private running = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** The server has answered a question on this connection. */
  private known = false;
  /** When something arrived last. */
  private heardAt = 0;
  /**
   * The question that is on its way: when it was asked, how much of what was sent ahead of it the
   * server has not confirmed, and what was waiting to leave at the last look.
   */
  private asked: { at: number; bytes: number; waiting: number } | null = null;
  /** How long to wait for a sign of life once a question is on its way. */
  private patience = LOST_MS;
  /** How long the first question of the next connection is waited for. */
  private first = LOST_FIRST_MS;
  /** What the question on its way says nothing about: when the first and the last of it were sent. */
  private unasked: { first: number; last: number; bytes: number } | null = null;
  /** How large the next message from the server is, when it has said so. */
  private coming = 0;
  /**
   * When the first of the changes was sent that the question on its way is about, or null for one
   * that asks only for a sign of life.
   */
  private owed: number | null = null;

  constructor(private readonly wire: Wire) {}

  /** The connection is open: ask the first question. */
  start(): void {
    this.stop();
    this.running = true;
    this.heardAt = Date.now();
    this.put(this.first);
    this.turn();
  }

  /** The connection is gone, and with it whatever was on its way. */
  stop(): void {
    this.running = this.known = false;
    this.asked = this.unasked = this.owed = null;
    this.coming = 0;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.judge(false, true);
  }

  /** Something the server is to have was sent, this large. */
  sent(bytes: number): void {
    if (!this.running) return;
    const now = Date.now();
    const { first, bytes: before } = this.unasked ?? { first: now, bytes: 0 };
    this.unasked = { first, last: now, bytes: before + bytes };
    this.turn();
  }

  /** Something arrived, be it only a sign of life. */
  heard(): void {
    if (!this.running) return;
    this.heardAt = Date.now();
    this.coming = 0;
    this.turn();
  }

  /** The server says that its next message is this large. */
  expect(bytes: number): void {
    if (!this.running) return;
    this.coming = bytes;
    this.turn();
  }

  /** The answer to the question arrived. */
  answered(): void {
    if (!this.running) return;
    this.known = true;
    this.first = LOST_FIRST_MS;
    this.asked = this.owed = null;
    this.heard();
  }

  /**
   * The browser says that the network went or came. It says so of any network and not of this
   * connection, which may well go on, so it is asked, and has less time to answer than usual.
   */
  probe(): void {
    if (!this.running || !this.known) return;
    this.heardAt = Date.now();
    if (!this.asked) this.put(LOST_SOON_MS);
    this.patience = LOST_SOON_MS;
    this.turn();
  }

  private put(patience: number): void {
    this.patience = patience;
    this.owed = this.unasked?.first ?? null;
    const bytes = this.unasked?.bytes ?? 0;
    this.unasked = null;
    this.wire.ask();
    this.asked = { at: Date.now(), bytes, waiting: this.wire.waiting() };
  }

  private judge(settled: boolean, behind: boolean): void {
    if (settled === this.settled && behind === this.behind) return;
    this.settled = settled;
    this.behind = behind;
    this.wire.onChange();
  }

  /** Do what is due by now, and come back when the next thing is. */
  private turn(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const now = Date.now();
    // The clock of the device may have been put back. Nothing has been heard or sent later than now.
    this.heardAt = Math.min(this.heardAt, now);
    const { unasked } = this;
    if (unasked && unasked.last > now) unasked.first = unasked.last = now;
    if (this.owed !== null) this.owed = Math.min(this.owed, now);
    // How much longer the oldest change that is not confirmed may take.
    const oldest = this.owed ?? unasked?.first;
    const left = oldest === undefined ? QUIET_MS : Math.max(0, oldest + BEHIND_MS - now);
    const behind = !this.known || left === 0;
    if (!this.asked) {
      const due = this.unasked
        ? Math.min(this.unasked.last + ASK_AFTER_MS, this.unasked.first + ASK_LATEST_MS)
        : this.heardAt + QUIET_MS;
      if (now < due) {
        this.judge(this.known && !this.unasked, behind);
        this.wake(Math.min(due - now, left || QUIET_MS));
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
    const patience = this.patience + ((asked.bytes + this.coming) / SLOWEST_LINE) * 1000;
    if (silent >= patience) {
      if (!this.known) this.first = Math.min(2 * this.first, LOST_FIRST_MOST_MS);
      this.wire.onLost();
      return;
    }
    const doubted = silent >= DOUBT_MS;
    this.judge(this.known && !this.unasked && this.owed === null && !doubted, behind);
    this.wake(Math.min(doubted ? QUIET_MS : DOUBT_MS - silent, patience - silent, left || QUIET_MS));
  }

  private wake(after: number): void {
    // Also with a clock that has been put back no wait is longer than the longest there is.
    this.timer = setTimeout(() => this.turn(), Math.min(after, QUIET_MS));
  }
}
