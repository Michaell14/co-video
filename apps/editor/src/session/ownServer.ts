/**
 * This person's own server: the one that lets them store projects, because this browser holds its
 * create key. The share command makes the key and hands it over in a link (`#/connect?…`).
 *
 * This module is part of the home screen and imports nothing of the editor behind it.
 */
import { isCreateKey, isServerId, serverOrigin } from '@tandem/core';
import { homeServer, serverAt, whoAnswers, type Server, type Trouble } from './api';
import type { ConnectLink } from './links';
import { heldBack, isLocalAddress, limitForPress, localPermission, pageIsLocal } from './localNetwork';
import { registry } from './registry';

export interface OwnServer {
  /** The address this browser reaches it at; `''` when it is the server this editor belongs to. */
  base: string;
  /** The id it is known by for good. `''` where the home server did not say. */
  serverId: string;
  /** What it lets projects be made with. Whoever has it can store projects on that computer. */
  key: string;
  /** Where other people reached it when it was last asked. For showing: links ask it afresh. */
  publicUrl: string | null;
}

/**
 * Whether this browser reaches it over the internet. It has the address then that sharing had when it
 * was connected, and a new start usually comes with another one. So when nobody answers there,
 * sharing may well be running.
 */
export const isOverInternet = (own: OwnServer | null): boolean => !!own?.base && !isLocalAddress(own.base);

const KEY = 'tandem.own-server.v1';

type Listener = () => void;
const listeners = new Set<Listener>();
/** `undefined`: storage has not been read since it last changed. */
let cache: OwnServer | null | undefined;

function parse(raw: string | null): OwnServer | null {
  if (!raw) return null;
  try {
    const { base, serverId, key, publicUrl } = JSON.parse(raw) as Partial<OwnServer>;
    if (!isCreateKey(key)) return null;
    const kept = { key, publicUrl: serverOrigin(publicUrl) };
    if (base === '') return { ...kept, base, serverId: isServerId(serverId) ? serverId : '' };
    const origin = serverOrigin(base);
    return origin && isServerId(serverId) ? { ...kept, base: origin, serverId } : null;
  } catch {
    return null;
  }
}

function tell(): void {
  for (const fn of Array.from(listeners)) fn();
}

function write(next: OwnServer | null): boolean {
  cache = next;
  let kept = true;
  try {
    if (next) localStorage.setItem(KEY, JSON.stringify(next));
    else localStorage.removeItem(KEY);
  } catch {
    kept = false;
  }
  tell();
  return kept;
}

export const ownServer = {
  /**
   * The own server, if this editor can use it: one at an address of its own for the hosted editor,
   * and the home server for any other. The two are not mixed.
   */
  get(): OwnServer | null {
    if (cache === undefined) {
      try {
        cache = parse(localStorage.getItem(KEY));
      } catch {
        cache = null;
      }
    }
    return cache && (cache.base === '') === (homeServer() !== null) ? cache : null;
  },
  set(own: OwnServer): void {
    write(own);
  },
  forget(): void {
    write(null);
  },
  /** The server with this id is at another address now. One reached on this computer stays there. */
  moved(serverId: string, base: string): void {
    const own = ownServer.get();
    if (own?.serverId === serverId && own.base && !isLocalAddress(own.base) && own.base !== base)
      write({ ...own, base });
  },
  subscribe(fn: Listener): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key !== KEY && e.key !== null) return;
    cache = undefined;
    tell();
  });
}

/** The server object behind a record of the own server. */
export const serverOfOwn = (own: OwnServer): Server | null =>
  own.base === '' ? homeServer() : serverAt(own.base, own.serverId);

// ───────────────────────────────────────────────────────── connecting ──

/**
 * One way to connect: at `base` the server with the id `serverId` is to be, and to take `key`. In
 * an editor with a server of its own `base` is `''` and the id is not known beforehand.
 */
export interface ConnectTarget {
  base: string;
  serverId: string | null;
  key: string;
}

/** Connecting on this computer: what a connect link is for. `null` when the link has no such part. */
export function targetHere(link: ConnectLink): ConnectTarget | null {
  if (!link.key) return null;
  if (homeServer()) return { base: '', serverId: null, key: link.key };
  if (!link.port || !link.serverId) return null;
  return { base: `http://localhost:${link.port}`, serverId: link.serverId, key: link.key };
}

/**
 * Connecting to the public address: for a browser that does not let a page reach programs on its
 * own computer, and for a server on another one. What answers there gets every project that is
 * shared from here, so the person is shown the address first.
 */
export function targetOverInternet(link: ConnectLink): ConnectTarget | null {
  if (homeServer() || !link.key || !link.server || !link.serverId) return null;
  return { base: link.server, serverId: link.serverId, key: link.key };
}

/**
 * What a try to connect came to.
 *
 *  - `connected`: the server is this person's own from now on, and stored as that.
 *  - `replaces`: another server is stored as their own (`own`). Nothing was asked and nothing
 *    changed; the person has to say that this one is to take its place (`replace`).
 *  - `refused`: the browser has been told not to let this page reach programs on this computer.
 *  - `nobody`: nothing answered there.
 *  - `unanswered`: nothing came of it, and the browser has no answer to its question either. It was
 *    closed, or it is still up because nothing answered: the page cannot tell one from the other.
 *  - `odd`: something answered that is not a Tandem server, or one that is in trouble.
 *  - `other`: another Tandem server is there than the one the link is for.
 *  - `unaddressed`: the server does not know that it is reached at this address.
 *  - `key`: it is the right server, and it does not take the key.
 *  - `insecure`: this page came over plain HTTP, where no server can be recognised.
 *  - `cancelled`: the person gave up waiting.
 */
export type ConnectOutcome =
  | { step: 'connected'; own: OwnServer }
  | { step: 'replaces'; own: OwnServer }
  | {
      step:
        | 'refused'
        | 'nobody'
        | 'unanswered'
        | 'odd'
        | 'other'
        | 'unaddressed'
        | 'key'
        | 'insecure'
        | 'cancelled';
    };

/**
 * Whether the way over the internet may be offered after this outcome. Not when a server answered
 * that is not the one the link is for: such a link may be somebody's try to have this person's
 * projects sent to them.
 */
export const mayGoOverInternet = (outcome: ConnectOutcome): boolean =>
  outcome.step === 'refused' || outcome.step === 'nobody' || outcome.step === 'unanswered';

const STEP: Record<Trouble, Exclude<ConnectOutcome['step'], 'connected' | 'replaces'>> = {
  silent: 'nobody',
  odd: 'odd',
  other: 'other',
  unaddressed: 'unaddressed',
  ask: 'nobody',
  refused: 'refused',
  insecure: 'insecure',
};

/** The other server that is stored as the own one, if connecting to `target` would replace it. */
export function wouldReplace(target: ConnectTarget): OwnServer | null {
  const own = ownServer.get();
  return own && target.serverId !== null && own.serverId !== target.serverId ? own : null;
}

/**
 * Whether connecting needs no press: it is the server this browser is connected to already, with
 * the same key, and the browser has nothing to ask.
 */
export async function connectsByItself(target: ConnectTarget): Promise<boolean> {
  const own = ownServer.get();
  if (!own || own.key !== target.key || (target.serverId !== null && own.serverId !== target.serverId))
    return false;
  return !isLocalAddress(target.base) || pageIsLocal() || (await localPermission()) === 'granted';
}

/**
 * Connect to one's own server, because somebody pressed a button for it: make sure that it is the
 * one the link is for, that it takes the key, and keep both. Where the browser puts a question to
 * the person there is no time limit until they have answered, and `onQuestion` hears of it.
 *
 * Projects that are on this server under an address it had before move to the one it was reached
 * at now.
 */
export async function connectOwnServer(
  target: ConnectTarget,
  how: { cancel: AbortSignal; replace?: boolean; onQuestion?: (asked: boolean) => void },
): Promise<ConnectOutcome> {
  const other = wouldReplace(target);
  if (other && !how.replace) return { step: 'replaces', own: other };
  const outcome = target.serverId === null ? await atHome(target) : await atAddress(target, how);
  if (how.cancel.aborted) return { step: 'cancelled' };
  if ('step' in outcome) return outcome;
  ownServer.set(outcome);
  if (outcome.base) registry.moveServer(outcome.serverId, outcome.base);
  return { step: 'connected', own: outcome };
}

/** The editor came from the very server it connects to, so all there is to find out is the key. */
async function atHome({ key }: ConnectTarget): Promise<OwnServer | ConnectOutcome> {
  const server = homeServer();
  const health = await server?.health(true);
  if (!server || !health) return { step: 'nobody' };
  const taken = await server.takesKey(key);
  if (taken !== true) return { step: taken === false ? 'key' : 'nobody' };
  // Good to know, and not needed: a page that came over plain HTTP cannot find out.
  const shown = await whoAnswers(server.base || location.origin);
  return { base: '', serverId: 'id' in shown ? shown.id : '', key, publicUrl: health.publicUrl };
}

async function atAddress(
  { base, serverId, key }: ConnectTarget,
  { cancel, onQuestion }: { cancel: AbortSignal; onQuestion?: (asked: boolean) => void },
): Promise<OwnServer | ConnectOutcome> {
  const id = serverId!;
  const server = serverAt(base, id);
  const limit = await limitForPress(base, cancel, onQuestion);
  try {
    if ((await server.identify(limit.signal)) !== 'same') {
      const step = STEP[server.trouble ?? 'silent'];
      if (step !== 'nobody') return { step };
      // A request the browser holds back fails like one that nobody answers.
      const held = await heldBack(base);
      return { step: held === 'refused' ? 'refused' : held === 'ask' ? 'unanswered' : 'nobody' };
    }
  } finally {
    limit.end();
  }
  const taken = await server.takesKey(key);
  if (taken !== true) return { step: taken === false ? 'key' : 'nobody' };
  const health = await server.health(true);
  return { base, serverId: id, key, publicUrl: health?.publicUrl ?? null };
}
