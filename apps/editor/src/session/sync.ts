/**
 * WebSocket sync provider speaking the y-websocket wire protocol, with capability-token auth,
 * automatic reconnection and awareness (presence) relay. Whether the server is still there, and
 * has what it was sent, is asked of it now and then: see `Pulse`.
 *
 * Every connection names the newest layout of the project document this build reads. A server
 * whose document is written in a newer one keeps the document from it (close code 4426), and
 * nothing but a newer build changes that: the provider then stops for good.
 */
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as syncProtocol from 'y-protocols/sync';
import type * as Y from 'yjs';
import {
  PRESENCE_IGNORED,
  SCHEMA_TOO_NEW,
  SCHEMA_VERSION,
  WS_CLOSE_PROJECT_DELETED,
  WS_CLOSE_SCHEMA_TOO_NEW,
  WS_CLOSE_TOO_BIG,
  WS_CLOSE_TRY_AGAIN_LATER,
  WS_MSG_AWARENESS,
  WS_MSG_CONTROL,
  WS_MSG_SYNC,
  WS_SCHEMA_PARAM,
  type ControlMessage,
} from '@tandem/core';
import { LOST_SOON_MS, Pulse } from './pulse';

export type SyncStatus = 'offline' | 'connecting' | 'connected';

interface Options {
  awareness?: awarenessProtocol.Awareness;
  onStatus?: (status: SyncStatus) => void;
  onControl?: (msg: ControlMessage) => void;
  onSynced?: () => void;
  /**
   * Called when `settled` or `behind` changes. The first says whether the server is known to have
   * every change of this client, and to be there. It stops being so with every change, until the
   * server has answered after it.
   */
  onSettled?: (settled: boolean) => void;
  /**
   * Called each time the socket fails to open once it has failed a few times in a row. The server
   * is turning the connection away, and a browser is not told why: the token may be bad or the
   * project gone (401 / 404), the server may be at capacity (429 / 503), or it may hold more of the
   * document than it loads (507).
   */
  onRefused?: () => void;
  /** Called when the server ends an open connection to make room in a full project (close code 1013). */
  onDisplaced?: () => void;
  /**
   * Called when the server ends the connection over what this client sent it (close code 1009): the
   * document has no room for it, the server no memory, or it was more than one message may carry.
   * `said` is the reason the server gave before closing, `null` when it gave none. The same thing
   * would be sent again by the next connection, so from here on the provider tries only now and then.
   */
  onTurnedAway?: (said: string | null) => void;
  /**
   * Called when a connection made after `onTurnedAway`, or while `patient` was set, has been given
   * the document and was still open a while after everything this client had for it had left.
   */
  onTaken?: () => void;
  /** Called with the reason when the server says it passed over a presence update of this client. */
  onPresenceIgnored?: (reason: string) => void;
  /**
   * Called when the server ends the connection because the project's owner deleted the project
   * (close code 4410). There is nothing left to connect to: the provider does not try again.
   */
  onDeleted?: () => void;
  /**
   * Called when the server ends the connection because the project is written in a layout that
   * this build does not read (close code 4426, after an `error` with the code `SCHEMA_TOO_NEW`).
   * Only a newer build reads it, and only loading the page again brings one: the provider does not
   * try again.
   */
  onOutdated?: () => void;
}

/** What a person is told when the project is written in a layout this build does not read. */
export const NEEDS_NEWER_VERSION = 'This project needs a newer version of Tandem. Reload the page.';

/** The address of a room with the newest layout of the project document this build reads named in it. */
export function namingSchema(url: string): string {
  return `${url}${url.includes('?') ? '&' : '?'}${WS_SCHEMA_PARAM}=${SCHEMA_VERSION}`;
}

/** How long a connection waits before it tries again when trying at once has no prospect. */
export const PATIENT_RETRY_MS = 60_000;
/**
 * How long a connection has to stay open, with nothing left to send, before what it offered counts
 * as taken. The server refuses within one round trip of the message that is too much for it.
 */
export const TAKEN_AFTER_MS = 5000;
/**
 * How long a socket may take to open. A browser waits for minutes, and one that began to knock
 * while the network was away goes on in ever longer steps after it is back.
 */
export const OPEN_MS = 20_000;
/**
 * An attempt younger than this is left to go on when the network comes back, for as long as an open
 * connection has to answer then: it may have begun just before, on a line that led nowhere.
 */
const FRESH_MS = 1000;
/** The code of a connection that ended without a word (RFC 6455, section 7.4.1). */
const CLOSED_WITHOUT_A_WORD = 1006;

/** What an awareness update said about one client: at which clock, and whether it said "gone". */
export interface Claim {
  clock: number;
  gone: boolean;
}

/**
 * Take what an awareness update says about the client `own` out of it. Returns the update for
 * everyone else (`null` when nothing is left) and the claim made about `own`, if there was one.
 */
export function withoutOwn(
  update: Uint8Array,
  own: number,
): { others: Uint8Array | null; claim: Claim | null } {
  const dec = decoding.createDecoder(update);
  const count = decoding.readVarUint(dec);
  const kept: [id: number, clock: number, state: string][] = [];
  let claim: Claim | null = null;
  for (let i = 0; i < count; i++) {
    const id = decoding.readVarUint(dec);
    const clock = decoding.readVarUint(dec);
    const state = decoding.readVarString(dec);
    if (id !== own) kept.push([id, clock, state]);
    else if (!claim || clock > claim.clock) claim = { clock, gone: state === 'null' };
  }
  if (!claim) return { others: update, claim };
  if (kept.length === 0) return { others: null, claim };
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, kept.length);
  for (const [id, clock, state] of kept) {
    encoding.writeVarUint(enc, id);
    encoding.writeVarUint(enc, clock);
    encoding.writeVarString(enc, state);
  }
  return { others: encoding.toUint8Array(enc), claim };
}

export class SyncProvider {
  status: SyncStatus = 'offline';
  synced = false;
  private ws: WebSocket | null = null;
  private retry = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;
  private opened = false;
  /** What the server said was wrong, on the connection that is open or was open last. */
  private said: string | null = null;
  private takenTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * The server has said its last word to this build: the project is deleted, or it needs a newer
   * build. No further attempt is made.
   */
  private over = false;
  /** The server said, on the connection that is open, that the project needs a newer build. */
  private toldTooNew = false;
  /** The project is written in a layout this build does not read: see `onOutdated`. */
  outdated = false;
  /** Where to connect to is being found out: see `address`. */
  private looking = false;
  /** Ends an attempt that takes too long to open. */
  private openTimer: ReturnType<typeof setTimeout> | null = null;
  /** When the attempt that is under way began. */
  private began = 0;
  /** Whether the server is there, and has what it was sent. */
  private readonly pulse: Pulse;
  /**
   * Trying again at once has no prospect: the server will not take what this client holds, or will
   * not load the document at all. Set by a close with code 1009, or from outside when the reason
   * for a refused connection is known. It lasts until a connection has held (see `onTaken`).
   */
  patient = false;

  constructor(
    /**
     * The address of the room. A function is asked for it before every attempt, and gives `null`
     * when there is nobody to connect to for now: then the attempt has failed, and no socket was
     * opened. That is for a server that has to show who it is before it is sent an address with a
     * link in it.
     */
    private readonly address: string | (() => Promise<string | null>),
    private readonly doc: Y.Doc,
    private readonly opts: Options = {},
  ) {
    this.pulse = new Pulse({
      ask: () => this.askForMore(),
      waiting: () => this.ws?.bufferedAmount ?? 0,
      onLost: () => this.giveUp(),
      onChange: () => opts.onSettled?.(this.settled),
    });
    doc.on('update', this.onDocUpdate);
    opts.awareness?.on('update', this.onAwarenessUpdate);
    if (typeof window !== 'undefined') {
      window.addEventListener('online', this.onOnline);
      window.addEventListener('offline', this.onOffline);
      window.addEventListener('pagehide', this.onPageHide);
    }
    this.connect();
  }

  /** Whether the server is known to be there and to have every change of this client. */
  get settled(): boolean {
    return this.pulse.settled;
  }

  /**
   * Whether the server may be without something that was done here, be it that nobody is connected to
   * it: not of a change that is on its way for a moment, as every one is.
   */
  get behind(): boolean {
    return this.pulse.behind;
  }

  private setStatus(s: SyncStatus): void {
    if (s === this.status) return;
    this.status = s;
    this.opts.onStatus?.(s);
  }

  private connect(): void {
    if (this.destroyed || this.over || this.ws || this.looking) return;
    this.setStatus('connecting');
    if (typeof this.address === 'string') this.open(this.address);
    else void this.look(this.address);
  }

  private async look(address: () => Promise<string | null>): Promise<void> {
    this.looking = true;
    const url = await address().catch(() => null);
    this.looking = false;
    if (this.destroyed) return;
    if (url !== null) {
      this.open(url);
      return;
    }
    this.setStatus('offline');
    if (this.retry >= 2) this.opts.onRefused?.();
    this.schedule();
  }

  private open(url: string): void {
    let ws: WebSocket;
    try {
      ws = new WebSocket(namingSchema(url));
    } catch {
      this.schedule();
      return;
    }
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    this.opened = false;
    this.said = null;
    this.toldTooNew = false;
    this.began = Date.now();
    this.opensWithin(OPEN_MS);

    ws.onopen = () => {
      this.opened = true;
      this.stopOpening();
      this.retry = 0;
      this.setStatus('connected');
      this.pulse.start();
      const aw = this.opts.awareness;
      if (aw && aw.getLocalState() !== null) {
        // Bump our awareness clock: peers discard a state they have already seen at this clock,
        // which would leave us invisible after a reconnect until the next presence change.
        aw.setLocalState(aw.getLocalState());
        const e2 = encoding.createEncoder();
        encoding.writeVarUint(e2, WS_MSG_AWARENESS);
        encoding.writeVarUint8Array(e2, awarenessProtocol.encodeAwarenessUpdate(aw, [aw.clientID]));
        ws.send(encoding.toUint8Array(e2));
      }
    };

    ws.onmessage = (ev) => {
      if (this.ws !== ws) return;
      this.pulse.heard();
      if (!(ev.data instanceof ArrayBuffer)) return;
      try {
        this.handle(new Uint8Array(ev.data));
      } catch (err) {
        console.warn('[sync] bad message', err);
      }
    };

    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.synced = false;
      this.stopOpening();
      this.pulse.stop();
      const aw = this.opts.awareness;
      if (aw) {
        const others = Array.from(aw.getStates().keys()).filter((id) => id !== aw.clientID);
        awarenessProtocol.removeAwarenessStates(aw, others, this);
        // Who is still there says so again at the clock they were at, for nothing has changed for
        // them. With the old clocks kept, that would be news already heard, and everybody who sits
        // still would be missing until they next moved.
        for (const id of others) aw.meta.delete(id);
      }
      this.setStatus('offline');
      if (this.takenTimer) clearTimeout(this.takenTimer);
      this.takenTimer = null;
      if (this.opened && ev.code === WS_CLOSE_PROJECT_DELETED) {
        this.over = true;
        this.opts.onDeleted?.();
        return;
      }
      // By the close code, or by what the server said before a close whose code got lost on the way.
      if (this.opened && (ev.code === WS_CLOSE_SCHEMA_TOO_NEW || this.toldTooNew)) {
        this.over = true;
        this.outdated = true;
        this.opts.onOutdated?.();
        return;
      }
      if (this.opened && ev.code === WS_CLOSE_TRY_AGAIN_LATER) this.opts.onDisplaced?.();
      if (this.opened && ev.code === WS_CLOSE_TOO_BIG) {
        this.patient = true;
        this.opts.onTurnedAway?.(this.said);
      }
      // A socket that never opens means the server refuses the upgrade.
      if (!this.opened && this.retry >= 2) this.opts.onRefused?.();
      this.schedule();
    };
    ws.onerror = () => {
      /* onclose follows */
    };
  }

  /** Give the attempt that is under way this long from now. */
  private opensWithin(ms: number): void {
    this.stopOpening();
    this.openTimer = setTimeout(() => this.giveUp(), ms);
  }

  private stopOpening(): void {
    if (this.openTimer) clearTimeout(this.openTimer);
    this.openTimer = null;
  }

  /**
   * End a connection nothing comes through any more, or an attempt that leads nowhere. The browser
   * would tell of it when it has given up itself, which can take minutes, so it is not waited for.
   */
  private giveUp(): void {
    const { ws } = this;
    if (!ws) return;
    const ended = ws.onclose as ((ev: { code: number }) => void) | null;
    ws.onopen = ws.onmessage = ws.onclose = null;
    ws.close();
    ended?.({ code: CLOSED_WITHOUT_A_WORD });
  }

  /** Ask the server for what of the document is not here. Its answer also proves it is there. */
  private askForMore(): void {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, WS_MSG_SYNC);
    syncProtocol.writeSyncStep1(enc, this.doc);
    this.ws.send(encoding.toUint8Array(enc));
  }

  private handle(data: Uint8Array): void {
    const dec = decoding.createDecoder(data);
    const type = decoding.readVarUint(dec);
    if (type === WS_MSG_SYNC) {
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, WS_MSG_SYNC);
      const msgType = syncProtocol.readSyncMessage(dec, enc, this.doc, this);
      if (encoding.length(enc) > 1) {
        // The server has asked what it lacks. What was made here while it was away goes with this.
        this.ws?.send(encoding.toUint8Array(enc));
        this.pulse.sent(encoding.length(enc));
      }
      if (msgType === syncProtocol.messageYjsSyncStep2) {
        this.pulse.answered();
        if (this.synced) return;
        this.synced = true;
        this.opts.onSynced?.();
        if (this.patient) this.watchTaken();
      }
    } else if (type === WS_MSG_AWARENESS) {
      const aw = this.opts.awareness;
      if (aw) {
        // On the wire anyone can speak about any client. What this client shows of itself is its
        // own to say: taken from the room, it would announce someone else's words from then on.
        const { others, claim } = withoutOwn(decoding.readVarUint8Array(dec), aw.clientID);
        if (others) awarenessProtocol.applyAwarenessUpdate(aw, others, this);
        if (claim) this.answer(aw, claim);
      }
    } else if (type === WS_MSG_CONTROL) {
      let msg: ControlMessage | null;
      try {
        msg = JSON.parse(decoding.readVarString(dec)) as ControlMessage | null;
      } catch {
        msg = null;
      }
      // A control frame that cannot be read says nothing.
      if (typeof msg !== 'object' || msg === null) return;
      if (msg.type === 'coming') {
        if (typeof msg.bytes === 'number' && msg.bytes > 0) this.pulse.expect(msg.bytes);
        return;
      }
      if (msg.type === 'error' && typeof msg.message === 'string') {
        // An error is either a notice about presence, after which the connection goes on, or the
        // reason for the close that follows it.
        if (msg.message.startsWith(PRESENCE_IGNORED)) {
          this.opts.onPresenceIgnored?.(msg.message.slice(PRESENCE_IGNORED.length));
        } else this.said = msg.message;
      }
      if (msg.type === 'error' && msg.code === SCHEMA_TOO_NEW) this.toldTooNew = true;
      this.opts.onControl?.(msg);
    }
  }

  /**
   * After a refusal, the connection counts as holding once it has the document and, a while after
   * the last of what this client had for the server has left, is still open.
   */
  private watchTaken(): void {
    const ws = this.ws;
    if (this.takenTimer) clearTimeout(this.takenTimer);
    this.takenTimer = setTimeout(() => {
      this.takenTimer = null;
      if (this.ws !== ws || !ws || ws.readyState !== WebSocket.OPEN) return;
      if (ws.bufferedAmount > 0) {
        this.watchTaken();
        return;
      }
      this.patient = false;
      this.opts.onTaken?.();
    }, TAKEN_AFTER_MS);
  }

  /**
   * Someone else spoke for this client. Whoever heard them now shows what they said, at the clock
   * they said it with, and would take nothing older from us: so our own state goes out again at a
   * later clock. Only a clock we have not reached, or a "gone" at the one we are at, can be that. A
   * state at a clock we have been at may be our own words coming back, and answering those would
   * never end.
   */
  private answer(aw: awarenessProtocol.Awareness, claim: Claim): void {
    const mine = aw.meta.get(aw.clientID);
    const state = aw.getLocalState();
    if (!mine) return;
    const ahead = claim.clock > mine.clock;
    if (!ahead && !(claim.clock === mine.clock && claim.gone && state !== null)) return;
    if (ahead) aw.meta.set(aw.clientID, { ...mine, clock: claim.clock });
    aw.setLocalState(state);
  }

  private schedule(): void {
    if (this.destroyed || this.timer) return;
    const base = this.patient ? PATIENT_RETRY_MS : Math.min(15000, 600 * Math.pow(1.8, this.retry));
    this.retry++;
    const delay = base * (0.75 + Math.random() * 0.5);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.connect();
    }, delay);
  }

  private onOnline = (): void => {
    this.retry = 0;
    // An attempt from before the network was back is not worth waiting for.
    if (this.ws && !this.opened) {
      if (Date.now() - this.began > FRESH_MS) this.giveUp();
      else this.opensWithin(LOST_SOON_MS);
    }
    // The connection may have outlived the gap, or have gone with it unnoticed.
    this.pulse.probe();
    this.tryNow();
  };

  private onOffline = (): void => this.pulse.probe();

  /** Make the next attempt now instead of when its turn comes, if one is due. */
  tryNow(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.connect();
  }

  private onPageHide = (): void => {
    const aw = this.opts.awareness;
    if (aw) awarenessProtocol.removeAwarenessStates(aw, [aw.clientID], 'unload');
  };

  private onDocUpdate = (update: Uint8Array, origin: unknown): void => {
    if (origin === this || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, WS_MSG_SYNC);
    syncProtocol.writeUpdate(enc, update);
    this.ws.send(encoding.toUint8Array(enc));
    this.pulse.sent(update.byteLength);
  };

  private onAwarenessUpdate = (
    { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown,
  ): void => {
    if (origin === this || !this.ws || this.ws.readyState !== WebSocket.OPEN || !this.opts.awareness) return;
    const changed = added.concat(updated, removed);
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, WS_MSG_AWARENESS);
    encoding.writeVarUint8Array(enc, awarenessProtocol.encodeAwarenessUpdate(this.opts.awareness, changed));
    this.ws.send(encoding.toUint8Array(enc));
  };

  destroy(): void {
    this.destroyed = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.takenTimer) clearTimeout(this.takenTimer);
    this.stopOpening();
    this.pulse.stop();
    this.doc.off('update', this.onDocUpdate);
    this.opts.awareness?.off('update', this.onAwarenessUpdate);
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', this.onOnline);
      window.removeEventListener('offline', this.onOffline);
      window.removeEventListener('pagehide', this.onPageHide);
    }
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onclose = null;
      ws.close();
    }
    this.setStatus('offline');
  }
}
