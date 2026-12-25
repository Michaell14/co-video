/**
 * Projects that have gone to another id. Publishing gives a project the id its server made for it,
 * and other tabs may have it open under the old one. Each such project leaves a note here of where
 * it went, in step between tabs: whoever has the old project open goes after it, and the old copy
 * is deleted once nobody has it open any more. The note goes with it.
 */
const KEY = 'tandem.moved.v1';

interface Move {
  to: string;
  at: number;
}

type Listener = () => void;
const listeners = new Set<Listener>();
const followers = new Set<(from: string, to: string) => void>();
let cache: Map<string, Move> | null = null;

function read(): Map<string, Move> {
  if (cache) return cache;
  cache = new Map();
  try {
    const all: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}');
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
    if (next.size) localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(next)));
    else localStorage.removeItem(KEY);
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
    cache = null;
    for (const fn of Array.from(listeners)) fn();
  });
}

const lockOf = (id: string): string => `tandem.open.${id}`;

/**
 * Say that this tab has a project open, until the function that comes back is called. Browsers keep
 * such locks for pages from HTTPS or from this computer; elsewhere nothing is said.
 */
export function holdOpen(id: string): () => void {
  if (typeof navigator === 'undefined' || !navigator.locks) return () => {};
  let release = (): void => {};
  let done = false;
  void navigator.locks
    .request(lockOf(id), { mode: 'shared' }, () =>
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
