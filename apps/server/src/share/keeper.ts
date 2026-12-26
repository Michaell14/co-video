/**
 * Keeps this computer reachable: starts the tunnel, makes sure that its address leads to our own
 * server before anybody hears of it, and starts the tunnel again when it ends or goes quiet.
 *
 * The order at each address matters. The server signs who it is only for addresses it knows to be
 * its own, so it is told the address first and asked through it second. Only when that holds is the
 * address announced: until then a visitor would get an error page, or another computer.
 *
 * The person's own address (`--url`) is the exception. Many routers do not lead back in to the
 * address they have outside, so from here it may never answer while everybody else gets through. The
 * person has vouched for it, so after a minute it stands, and is said not to have been reached.
 */
import type { RunningTunnel, Tunnel } from './tunnel';

/** How long a tunnel may take to bring an address that leads here. */
const READY_MS = 60_000;
/** Between two attempts at an address that does not lead here yet. */
const ATTEMPT_MS = 2000;
const CHECK_MS = 15_000;
/** So many failed checks in a row mean that the tunnel is dead, and not that a request was lost. */
const MISSES = 8;
/** Checks further apart than this mean that the computer slept in between. */
const SLEPT_MS = 45_000;
/** Seconds before the tunnel is started again, the longer the more often it has failed in a row. */
const WAITS_S = [2, 5, 15, 30, 60, 120];
/** An address that held for this long was no failure, whatever comes after it. */
const STEADY_MS = 2 * 60_000;

/**
 * For how long something has lasted. The time of day would not do: it is put right while this runs,
 * by hours when the computer had it wrong, and everything here would wait until it is back there.
 */
const now = (): number => performance.now();

export interface KeeperOptions {
  tunnel: Tunnel;
  /** Tell the server under which address it is reached from now on. */
  setPublicUrl(address: string | null): void;
  /** Whether our own server answers at this address. Never rejects. */
  leadsHere(address: string): Promise<boolean>;
  /** Whether this computer is on the internet at all. Never rejects. */
  isOnline(): Promise<boolean>;
  /**
   * An address leads here: the first one, another one, or the same one again after some trouble or
   * after `onUnreached`.
   */
  onReady(address: string): void;
  /** The person's own address did not lead here in time. It stands all the same. Said once. */
  onUnreached(address: string): void;
  /**
   * There is no address, or the one there was has stopped working. Said once, until it works again.
   * `why`: what the tunnel itself blames for it, when it does.
   */
  onTrouble(kind: 'none' | 'lost', why: string | null): void;
  onAsks(text: string): void;
}

export class Keeper {
  private stopped = false;
  private wake: () => void = () => undefined;
  private running: RunningTunnel | null = null;
  /** The address that was announced and has not been taken back. */
  private announced: string | null = null;
  private complained = false;

  constructor(private readonly options: KeeperOptions) {}

  /** Runs until `stop`. Never rejects. */
  async run(): Promise<void> {
    let failures = 0;
    while (!this.stopped) {
      const heldMs = await this.keepOne();
      if (this.stopped) return;
      this.announced = null;
      failures = heldMs >= STEADY_MS ? 0 : failures + 1;
      const wait = WAITS_S[Math.min(Math.max(failures - 1, 0), WAITS_S.length - 1)];
      const until = now() + wait * 1000;
      while (!this.stopped && now() < until) await this.pause(until - now());
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.wake();
    await this.running?.stop();
  }

  /** One tunnel from its start to its end. Resolves to how long its address has held. */
  private async keepOne(): Promise<number> {
    const { tunnel, setPublicUrl, leadsHere, isOnline } = this.options;
    const said = {
      address: null as string | null,
      at: 0,
      ended: false,
      asked: '',
      why: null as string | null,
    };
    let mine = true;
    const running = tunnel.start({
      address: (address) => {
        if (!mine || said.address === address) return;
        said.address = address;
        said.at = now();
        this.wake();
      },
      asks: (text) => {
        if (!mine || said.asked === text) return;
        said.asked = text;
        this.options.onAsks(text);
      },
      blames: (text) => {
        said.why = text;
      },
      ended: () => {
        said.ended = true;
        this.wake();
      },
    });
    this.running = running;
    let heldSince: number | null = null;
    /** Over with this tunnel, for the reason given. */
    const giveUp = async (kind: 'none' | 'lost'): Promise<number> => {
      mine = false;
      if (!this.stopped) this.complain(kind, said.why);
      setPublicUrl(null);
      await running.stop();
      return heldSince === null ? 0 : now() - heldSince;
    };

    for (;;) {
      // Until an address leads here.
      let since = now();
      let address: string | null = null;
      let reached = true;
      while (address === null) {
        if (this.stopped || said.ended) return giveUp(heldSince === null ? 'none' : 'lost');
        // While the person is asked for something, the time that takes is theirs.
        if (said.asked && said.address === null) since = now();
        if (now() - since > READY_MS) {
          // Starting it again is what helps a tunnel. The person's own address has nothing to start.
          if (tunnel.restartable || said.address === null)
            return giveUp(heldSince === null ? 'none' : 'lost');
          address = said.address;
          reached = false;
          break;
        }
        const settled = said.address !== null && now() - said.at >= tunnel.settleMs;
        if (said.address !== null && settled) {
          const candidate = said.address;
          setPublicUrl(candidate);
          if ((await leadsHere(candidate)) && said.address === candidate) address = candidate;
        }
        if (address === null && !this.stopped && !said.ended) await this.pause(ATTEMPT_MS);
      }
      if (this.stopped) return giveUp('lost');
      heldSince ??= now();
      if (reached) this.announce(address);
      else {
        // That says all there is to say about this trouble, until it is over.
        this.complained = true;
        this.options.onUnreached(address);
      }

      // As long as it does.
      let misses = 0;
      let last = now();
      let lastDate = Date.now();
      while (said.address === address) {
        // Looked at before the pause as well: it may have ended while the address was asked.
        if (!this.stopped && !said.ended) await this.pause(CHECK_MS);
        if (this.stopped || said.ended) return giveUp('lost');
        if (said.address !== address) break;
        // Woken for another reason. A timer may be early by a moment.
        if (now() - last < CHECK_MS - 100) continue;
        // A computer that slept all night has an address that did not answer all night. It is
        // given as long as any other to come back, so neither the misses from before count nor
        // the one there may be right after waking. On some systems only the time of day goes on
        // while the computer sleeps. When that was put right instead, a few misses are forgiven.
        const slept = Math.max(now() - last, Math.abs(Date.now() - lastDate)) > SLEPT_MS;
        last = now();
        lastDate = Date.now();
        if (await leadsHere(address)) {
          misses = 0;
          this.announce(address);
        } else if (slept || !(await isOnline())) {
          misses = 0;
        } else {
          misses++;
          if (misses >= MISSES && tunnel.restartable) return giveUp('lost');
          if (misses === MISSES) {
            this.announced = null;
            this.complain('lost', said.why);
          }
        }
      }
    }
  }

  private announce(address: string): void {
    if (this.announced === address) return;
    this.announced = address;
    this.complained = false;
    this.options.onReady(address);
  }

  private complain(kind: 'none' | 'lost', why: string | null): void {
    if (this.complained) return;
    this.complained = true;
    this.options.onTrouble(kind, why);
  }

  /** Resolves after `ms`, or earlier when something has happened. */
  private pause(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        this.wake = () => undefined;
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.wake = done;
    });
  }
}
