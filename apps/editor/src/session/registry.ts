/** The list of projects this browser knows about, plus the local user's identity. */
import {
  colorForId,
  isRandomUserName,
  newId,
  randomUserName,
  type PresenceUser,
  type Role,
} from '@tandem/core';
import { claimedRole, isRole, outranks } from './access';
import { moves } from './moves';
import { readUser, UNNAMED } from './presence';

export interface ProjectEntry {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  /** Capability token for the collaboration server, if the project is shared. */
  token: string | null;
  /** What `token` allows, as the server last confirmed it. Absent in entries from before it was kept. */
  role?: Role;
  /**
   * Where `token` is good, in the hosted editor: the origin of the server and the id it is known by
   * for good. Both come and go with the token. An editor with a server of its own has neither.
   */
  server?: string;
  serverId?: string;
  /** Who shared the project, by the name in the link it was joined with. Goes with the token. */
  by?: string;
  /**
   * The public address the last link to the project was made with here. Links with another one
   * than the server has now lead nowhere any more. Goes with the token.
   */
  sharedAt?: string;
  /**
   * The shared project this was a copy of was deleted from the server by its owner. What this
   * device holds of it is all there is: a local project from now on, and its card says why.
   */
  deletedByOwner?: boolean;
  /**
   * When the person deleted the project, while it is in the bin: it is on none of their lists, and
   * everything of it is on this device still. See `bin.ts`.
   */
  binnedAt?: number;
  /** When it was first seen here that its time in the bin is over: see `binFate`. */
  dueAt?: number;
  /** Poster frame, small data URL. */
  thumb: string | null;
  width: number;
  height: number;
  fps: number;
  duration: number;
}

/**
 * A link the server refused. It is not offered again by itself, and it is not thrown away either:
 * a server can be wrong for a while (started without its data, reached through the wrong proxy),
 * and an owner link cannot be issued a second time.
 */
export interface LinkAside {
  token: string;
  role: Role;
  refusedAt: number;
  /** The server that refused it, as in `ProjectEntry`. The link is shown to no other. */
  server?: string;
  serverId?: string;
  by?: string;
}

/** What an entry without a link says of one: nothing. A link leaves with all that belongs to it. */
const NO_LINK = {
  token: null,
  role: undefined,
  server: undefined,
  serverId: undefined,
  by: undefined,
  sharedAt: undefined,
} satisfies Partial<ProjectEntry>;

/**
 * Whether this device holds the owner's link to a shared project, as far as it can tell: the role
 * the server last confirmed, or for an entry from before that was kept, the one the link names.
 */
export function ownsProject(entry: Pick<ProjectEntry, 'token' | 'role'>): boolean {
  return !!entry.token && (entry.role ?? claimedRole(entry.token)) === 'owner';
}

const KEY = 'tandem.projects.v1';
const ASIDE_KEY = 'tandem.links-aside.v1';
const USER_KEY = 'tandem.user.v1';
/** A name is a label on a card. One of any length from a shared document would fill the storage. */
export const MAX_ENTRY_NAME = 200;
/** A poster is a thumbnail of a few kilobytes; anything much larger is not one. */
export const MAX_ENTRY_THUMB = 64 * 1024;

type Listener = () => void;
const listeners = new Set<Listener>();
let cache: ProjectEntry[] | null = null;
/** The two parts of `cache`, made anew when it is: what is on the list, and what is in the bin. */
let parts: { of: ProjectEntry[]; listed: ProjectEntry[]; binned: ProjectEntry[] } | null = null;
/** What storage held when `cache` was made of it, or written to it. */
let raw: string | null = null;
/** How long a tab may take to hear of what another one wrote. A busy one took a quarter of a second. */
const HEARD_MS = 2000;
/** Entries that no other tab's list may drop yet, and since when: see `insist`. */
const insisted = new Map<string, { entry: ProjectEntry; since: number }>();
let asideCache: Map<string, LinkAside> | null = null;
/** Whether storage holds the list as this tab knows it. */
let saved = true;
let onUnsaved: () => void = () => {};

const isEntry = (v: unknown): v is ProjectEntry =>
  typeof v === 'object' && v !== null && typeof (v as { id?: unknown }).id === 'string';

function read(): ProjectEntry[] {
  if (cache) return cache;
  try {
    raw = localStorage.getItem(KEY);
    const list: unknown = JSON.parse(raw ?? '[]');
    cache = Array.isArray(list) ? withoutMoved(list.filter(isEntry)) : [];
  } catch {
    cache = [];
  }
  return cache;
}

const isBinned = (p: ProjectEntry): boolean => typeof p.binnedAt === 'number';

function split(): { listed: ProjectEntry[]; binned: ProjectEntry[] } {
  const all = read();
  if (parts?.of !== all)
    parts = { of: all, listed: all.filter((p) => !isBinned(p)), binned: all.filter(isBinned) };
  return parts;
}

/**
 * The list without the projects that go on under another id that is on it. Tabs write the list as
 * they know it, so one that has not heard of the move yet can bring the old entry back.
 */
function withoutMoved(list: ProjectEntry[]): ProjectEntry[] {
  const gone = ({ id }: ProjectEntry): boolean => {
    const to = moves.to(id);
    return to !== null && list.some((p) => p.id === to);
  };
  return list.some(gone) ? list.filter((p) => !gone(p)) : list;
}

/** What is to be on the list whatever another tab writes: what this tab could not save, or insists on. */
function known(): ProjectEntry[] {
  const now = Date.now();
  for (const [id, { since }] of insisted) if (Math.abs(now - since) > HEARD_MS) insisted.delete(id);
  const unsaved = saved ? [] : (cache ?? []);
  const more = Array.from(insisted.values(), ({ entry }) => entry);
  return [...unsaved, ...more.filter(({ id }) => !unsaved.some((p) => p.id === id))];
}

/**
 * The list as storage has it at this moment. What another tab writes is there a moment before this
 * tab is told of it, and a list written from what this tab knew until then would take it away
 * again: a project, or the only link to one. A list that storage does not hold is this tab's own.
 */
function readNow(): ProjectEntry[] {
  if (!cache || !saved) return read();
  let now: string | null;
  try {
    now = localStorage.getItem(KEY);
  } catch {
    return cache;
  }
  // No tab takes the list out of storage, so where there is none it was cleared from outside.
  if (now === raw || now === null) return cache;
  reread();
  return read();
}

/** Read the list anew, and return what is on it only because this tab knows it. */
function reread(): ProjectEntry[] {
  // This must not go with the old cache.
  const kept = known();
  cache = null;
  const theirs = read();
  const isMine = (p: ProjectEntry): boolean => {
    const other = theirs.find(({ id }) => id === p.id);
    // Of a project that was just put into the bin or taken out of it here, another tab may not know
    // that yet. One that was in the bin and is nowhere now was deleted for good.
    if (insisted.has(p.id)) return other ? isBinned(other) !== isBinned(p) : !isBinned(p) || !saved;
    return !other;
  };
  const mine = kept.filter(isMine);
  if (mine.length) cache = [...theirs.filter((p) => !mine.some(({ id }) => id === p.id)), ...mine];
  return mine;
}

/** Keep a value in storage, and return the text it is kept as, or `null` when it is not. */
function put(key: string, value: unknown): string | null {
  try {
    const text = JSON.stringify(value);
    localStorage.setItem(key, text);
    return text;
  } catch {
    return null;
  }
}

/**
 * Keep the list. When storage has no room for it, it is kept without its posters, which is what
 * takes the room and which the next visit to a project makes again. When even that fails the list
 * lives on in this tab only, and that is said: `link` marks a write that adds a link, which is
 * never allowed to go missing unnoticed.
 */
function write(next: ProjectEntry[], link = false): void {
  const list = withoutMoved(next);
  cache = list;
  const without = (which: (p: ProjectEntry) => boolean): string | null =>
    list.some((p) => p.thumb && which(p))
      ? put(
          KEY,
          list.map((p) => (which(p) ? { ...p, thumb: null } : p)),
        )
      : null;
  // The posters of what is in the bin go first.
  const kept = put(KEY, list) ?? without(isBinned) ?? without(() => true);
  const tell = kept === null && (saved || link);
  saved = kept !== null;
  if (saved) raw = kept;
  for (const fn of Array.from(listeners)) fn();
  if (tell) onUnsaved();
}

function readAside(): Map<string, LinkAside> {
  if (asideCache) return asideCache;
  asideCache = new Map();
  try {
    const all: unknown = JSON.parse(localStorage.getItem(ASIDE_KEY) ?? '{}');
    if (typeof all === 'object' && all !== null && !Array.isArray(all)) {
      for (const [id, link] of Object.entries(all as Record<string, Partial<LinkAside> | null>)) {
        if (typeof link?.token !== 'string' || !link.token) continue;
        const role = isRole(link.role) ? link.role : (claimedRole(link.token) ?? 'viewer');
        const kept: LinkAside = { token: link.token, role, refusedAt: Number(link.refusedAt) || 0 };
        for (const field of ['server', 'serverId', 'by'] as const) {
          const value = link[field];
          if (typeof value === 'string') kept[field] = value;
        }
        asideCache.set(id, kept);
      }
    }
  } catch {
    /* nothing readable was kept */
  }
  return asideCache;
}

/** The links kept aside as storage has them at this moment, to be written with a change: see `readNow`. */
function readAsideNow(): Map<string, LinkAside> {
  asideCache = null;
  return readAside();
}

function writeAside(all: Map<string, LinkAside>): boolean {
  if (put(ASIDE_KEY, Object.fromEntries(all)) === null) return false;
  asideCache = all;
  return true;
}

/** Whether a thumbnail from a project is one the list can carry as a card's poster. */
export const isPoster = (thumb: unknown): thumb is string =>
  typeof thumb === 'string' && thumb.startsWith('data:image/') && thumb.length <= MAX_ENTRY_THUMB;

/** The first `max` characters of a label, never ending on half of one. */
function clip(label: unknown, max: number): string {
  const text = String(label).slice(0, max);
  const last = text.charCodeAt(text.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? text.slice(0, -1) : text;
}

/** An entry as storage has it at this moment, on the list or in the bin. */
const find = (id: string): ProjectEntry | undefined => readNow().find((p) => p.id === id);

export const registry = {
  list: (): ProjectEntry[] =>
    split()
      .listed.slice()
      .sort((a, b) => b.updatedAt - a.updatedAt),
  get(id: string): ProjectEntry | undefined {
    const entry = find(id);
    return entry && !isBinned(entry) ? entry : undefined;
  },
  /**
   * Whether this device keeps the project, on the list or in the bin. It is this that decides about
   * its files: what `get` does not know may only be deleted once this says no as well.
   */
  has: (id: string): boolean => find(id) !== undefined,
  upsert(entry: Partial<ProjectEntry> & { id: string }): ProjectEntry {
    const list = readNow().slice();
    const i = list.findIndex((p) => p.id === entry.id);
    const now = Date.now();
    const base: ProjectEntry =
      i >= 0
        ? list[i]
        : {
            id: entry.id,
            name: 'Untitled project',
            createdAt: now,
            updatedAt: now,
            token: null,
            thumb: null,
            width: 1920,
            height: 1080,
            fps: 30,
            duration: 0,
          };
    const next = { ...base, ...entry };
    // Somebody has a link to it that works: it is in use again.
    if (entry.token) next.binnedAt = next.dueAt = undefined;
    // Both come from the project document, which anyone with edit access writes.
    next.name = clip(next.name, MAX_ENTRY_NAME);
    next.thumb = isPoster(next.thumb) ? next.thumb : null;
    if (i >= 0) list[i] = next;
    else list.push(next);
    const held = insisted.get(next.id);
    if (held) held.entry = next;
    write(list, !!entry.token && entry.token !== base.token);
    return next;
  },
  remove(id: string): void {
    insisted.delete(id);
    write(readNow().filter((p) => p.id !== id));
  },
  /**
   * For a moment, put an entry back that another tab's list lacks. Tabs write the list as they know
   * it, and one that has not heard of the entry yet drops it. A project that was just published
   * must not go that way: its entry holds the only link its owner has. Nor is one that was just put
   * into the bin, or taken out of it, to be where it was before.
   */
  insist(id: string): void {
    const entry = find(id);
    if (entry) insisted.set(id, { entry, since: Date.now() });
  },
  subscribe(fn: Listener): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  snapshot: (): ProjectEntry[] => split().listed,

  /** The projects in the bin, and one of them. */
  bin: (): ProjectEntry[] => split().binned,
  binned(id: string): ProjectEntry | undefined {
    const entry = find(id);
    return entry && isBinned(entry) ? entry : undefined;
  },
  /** Take a project off the list and into the bin. Nothing of it is deleted. */
  putIntoBin(id: string): void {
    if (!registry.get(id)) return;
    registry.upsert({ id, binnedAt: Date.now(), dueAt: undefined });
    registry.insist(id);
  },
  /** The way back. Nothing of the entry has changed meanwhile. */
  takeOutOfBin(id: string): void {
    if (!registry.binned(id)) return;
    registry.upsert({ id, binnedAt: undefined, dueAt: undefined });
    registry.insist(id);
  },
  /** Note when the time of a project in the bin was first seen to be over, or that it is not. */
  noteDue(id: string, dueAt: number | undefined): void {
    const entry = registry.binned(id);
    if (entry && entry.dueAt !== dueAt) registry.upsert({ id, dueAt });
  },

  /**
   * False while the list could not be written to this browser's storage: what was added or changed
   * since then is known to this tab only, and is gone when it closes. Subscribers hear of a change.
   */
  saved: (): boolean => saved,
  /** Have `fn` called when the list stops being saved, and each time a new link fails to be. */
  whenUnsaved(fn: () => void): void {
    onUnsaved = fn;
  },

  /** The link the server refused for a project, if one is kept for it. */
  linkAside: (id: string): LinkAside | null => readAside().get(id) ?? null,
  /**
   * Take a project's link out of its entry and keep it aside: the project is a local one from now
   * on, and the link waits to be tried again. Returns false, and leaves the entry as it is, when
   * the link could not be stored aside; it is never dropped to make an entry look right.
   */
  setLinkAside(id: string): boolean {
    const entry = registry.get(id);
    if (!entry?.token) return registry.linkAside(id) !== null;
    const role = entry.role ?? claimedRole(entry.token) ?? 'viewer';
    const before = registry.linkAside(id);
    // Of two refused links, the one that allows more is the one worth trying again.
    if (!before || !outranks(before.role, role)) {
      const { token, server, serverId, by } = entry;
      const link: LinkAside = { token, role, refusedAt: Date.now(), server, serverId, by };
      if (!writeAside(new Map(readAsideNow()).set(id, link))) return false;
    }
    registry.unlink(id);
    return true;
  },
  /** Take a project's link out of its entry, and what belongs to it: a local project from now on. */
  unlink(id: string, more: Partial<ProjectEntry> = {}): void {
    registry.upsert({ ...more, id, ...NO_LINK });
  },
  /**
   * A server has another address than before: everything that is on it is there from now on, the
   * links that were set aside included.
   */
  moveServer(serverId: string, server: string): void {
    const moves = (at: { server?: string; serverId?: string }): boolean =>
      at.serverId === serverId && at.server !== server;
    const list = readNow();
    if (list.some(moves)) write(list.map((p) => (moves(p) ? { ...p, server } : p)));
    const aside = Array.from(readAsideNow());
    if (aside.some(([, link]) => moves(link)))
      writeAside(new Map(aside.map(([id, link]) => [id, moves(link) ? { ...link, server } : link])));
  },
  /**
   * The way back: the server takes the link again and the project's entry carries one once more,
   * so the copy kept aside has done its work. It goes only once that entry is in storage. While
   * the list cannot be saved the entry's link lives in this tab alone, and the copy aside is all
   * that would be left of it on the device after a reload.
   */
  releaseLinkAside(id: string): void {
    if (saved && registry.get(id)?.token) registry.dropLinkAside(id);
  },
  /** Forget the link kept aside for a project, kept elsewhere or not: the person let go of it. */
  dropLinkAside(id: string): void {
    if (!readAside().has(id)) return;
    const rest = new Map(readAsideNow());
    if (rest.delete(id)) writeAside(rest);
  },
};

if (typeof window !== 'undefined') {
  // Keep tabs in step with each other.
  window.addEventListener('storage', (e) => {
    if (e.key === ASIDE_KEY) asideCache = null;
    if (e.key !== KEY) return;
    if (reread().length) write(read());
    else for (const fn of Array.from(listeners)) fn();
  });
}

export function getUser(): PresenceUser {
  try {
    const raw = localStorage.getItem(USER_KEY);
    // Read like anyone else's: the name and colour are drawn the same way.
    const user = raw ? readUser(JSON.parse(raw)) : null;
    if (user) return user;
  } catch {
    /* fall through */
  }
  const id = newId(10);
  const user = { id, name: randomUserName(), color: colorForId(id) };
  setUser(user);
  return user;
}

/** The name this person has given themselves, or `null` while they go by the one made up for them. */
export function typedName(): string | null {
  const { name } = getUser();
  return isRandomUserName(name) || name === UNNAMED ? null : name;
}

export function setUser(user: PresenceUser): void {
  try {
    localStorage.setItem(USER_KEY, JSON.stringify(user));
  } catch {
    /* ignore */
  }
}
