/**
 * Projects that have gone to another id. Publishing gives a project the id its server made for it,
 * and other tabs may have it open under the old one. Each such project leaves a note here of where
 * it went, in step between tabs: whoever has the old project open goes after it. The old copy is
 * deleted after a while, once nobody has it open any more, and the note stays as long: until every
 * tab has heard of the move, one of them can write the old project back to the list (see `registry`).
 */
const KEY = 'tandem.moved.v1';

interface Move {
  to: string;
  at: number;
}

type Listener = () => void;
const listeners = new Set<Listener>();
const followers = new Set<(from: string, to: string) => void>();
let cache = new Map<string, Move>();
/** What storage held when `cache` was made of it. */
let raw: string | null = null;

/** Looked up at every call: a note is in storage a moment before a tab is told of it. */
function read(): Map<string, Move> {
  let now: string | null;
  try {
    now = localStorage.getItem(KEY);
  } catch {
    return cache;
  }
  if (now === raw) return cache;
  raw = now;
  cache = new Map();
  try {
    const all: unknown = JSON.parse(now ?? '{}');
    if (typeof all === 'object' && all !== null && !Array.isArray(all)) {
      for (const [from, move] of Object.entries(all as Record<string, Partial<Move> | null>)) {
        if (typeof move?.to === 'string') cache.set(from, { to: move.to, at: Number(move.at) || 0 });
      }
    }
  } catch {
    /* nothing readable was kept */
  }
  return cache;
}

function write(next: Map<string, Move>): void {
  cache = next;
  try {
    const kept = next.size ? JSON.stringify(Object.fromEntries(next)) : null;
    if (kept) localStorage.setItem(KEY, kept);
    else localStorage.removeItem(KEY);
    raw = kept;
  } catch {
    // Known to this tab, which is the one that has the old copy to delete.
  }
  for (const fn of Array.from(listeners)) fn();
}

export const moves = {
  /** Where a project went, or `null` while it is where it was. */
  to: (id: string): string | null => read().get(id)?.to ?? null,
  /** The projects that have gone, and when each did. */
  list: (): { from: string; to: string; at: number }[] =>
    Array.from(read(), ([from, move]) => ({ from, ...move })),
  /** Note that a project has gone from one id to another. */
  leave(from: string, to: string): void {
    write(new Map(read()).set(from, { to, at: Date.now() }));
    for (const fn of Array.from(followers)) fn(from, to);
  },
  /** Nothing of the old project is left, and nobody asks for it. */
  forget(from: string): void {
    if (!read().has(from)) return;
    const rest = new Map(read());
    rest.delete(from);
    write(rest);
  },
  subscribe(fn: Listener): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  /**
   * Have `fn` called in the tab that moves a project, as it does: for whatever else is kept by a
   * project's id and has to go along.
   */
  whenMoved(fn: (from: string, to: string) => void): () => void {
    followers.add(fn);
    return () => followers.delete(fn);
  },
};

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key !== KEY && e.key !== null) return;
    for (const fn of Array.from(listeners)) fn();
  });
}

const OPEN = 'tandem.open.';
const lockOf = (id: string): string => OPEN + id;

/**
 * Say that this tab has a project open, until the function that comes back is called. Browsers keep
 * such locks for pages from HTTPS or from this computer; elsewhere nothing is said.
 */
export const holdOpen = (id: string): (() => void) => hold(lockOf(id));

/** Run `fn` with a project held open, once nobody is deleting it any more: see `onceClosed`. */
export async function whileOpen<T>(id: string, fn: () => Promise<T>): Promise<T> {
  if (typeof navigator === 'undefined' || !navigator.locks) return fn();
  return navigator.locks.request(lockOf(id), { mode: 'shared' }, fn);
}

function hold(name: string): () => void {
  if (typeof navigator === 'undefined' || !navigator.locks) return () => {};
  let release = (): void => {};
  let done = false;
  void navigator.locks
    .request(name, { mode: 'shared' }, () =>
      done ? undefined : new Promise<void>((resolve) => (release = resolve)),
    )
    .catch(() => {});
  return () => {
    done = true;
    release();
  };
}

/**
 * Run `fn` once no tab has the project open. `now` gives up instead of waiting for that. Returns
 * whether it ran, or `null` where a browser cannot tell.
 */
export async function onceClosed(id: string, fn: () => Promise<void>, now = false): Promise<boolean | null> {
  if (typeof navigator === 'undefined' || !navigator.locks) return null;
  return navigator.locks.request(lockOf(id), { mode: 'exclusive', ifAvailable: now }, async (lock) => {
    if (!lock) return false;
    await fn();
    return true;
  });
}

/**
 * Whether another tab has a project open that this one has open too, or `null` where a browser cannot
 * tell. What this tab has only just left counts as well: something of it is still being written.
 */
export async function openInOtherTabs(id: string): Promise<boolean | null> {
  if (typeof navigator === 'undefined' || !navigator.locks) return null;
  const now = await navigator.locks.query().catch(() => null);
  if (!now) return null;
  const all = [...(now.held ?? []), ...(now.pending ?? [])];
  return all.filter((lock) => lock.name === lockOf(id) && lock.mode === 'shared').length > 1;
}

/**
 * The projects that tabs of this browser have open, for a screen that has none open itself. A
 * browser that keeps no locks says of none that it is open.
 */
export async function openElsewhere(): Promise<string[]> {
  if (typeof navigator === 'undefined' || !navigator.locks) return [];
  const { held = [] } = await navigator.locks.query().catch(() => ({ held: [] as LockInfo[] }));
  return held.flatMap(({ name }) => (name?.startsWith(OPEN) ? [name.slice(OPEN.length)] : []));
}

const tabLock = (client: number): string => `tandem.tab.${client}`;

/** Say that a tab is there, by the client it writes documents as. A tab that crashes says no goodbye. */
export const holdTab = (client: number): (() => void) => hold(tabLock(client));

/** Call `fn` once that tab is gone, however it went, unless `signal` comes first. */
export function onceTabGone(client: number, fn: () => void, signal: AbortSignal): void {
  if (typeof navigator === 'undefined' || !navigator.locks) return;
  void navigator.locks.request(tabLock(client), { mode: 'exclusive', signal }, fn).catch(() => {});
}

/** Run `fn` while no other tab is running one under the same name. */
export async function oneAtATime<T>(name: string, fn: () => Promise<T>): Promise<T> {
  if (typeof navigator === 'undefined' || !navigator.locks) return fn();
  return navigator.locks.request(`tandem.${name}`, { mode: 'exclusive' }, fn);
}

let shareAt: string | null = null;

/**
 * Have the Share dialog open by itself the next time this tab opens the project: asked for by
 * whatever sends the person there to share it. Once, and in this tab only.
 */
export function openShareAt(projectId: string): void {
  shareAt = projectId;
}

/** Whether the Share dialog is to open with this project. Asking takes the request back. */
export function takeShareRequest(projectId: string): boolean {
  const asked = shareAt === projectId;
  if (asked) shareAt = null;
  return asked;
}
