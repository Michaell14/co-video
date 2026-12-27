/**
 * Which comments of a project somebody has not seen yet. It goes by what was there when they last
 * had the comments open, and not by a time: the clocks of two computers differ. It is kept in this
 * browser alone, and nobody else is told what has been read.
 */
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type { Comment, ID } from '@tandem/core';
import { useComments, useSession, useSessionMeta } from '../../session/hooks';
import { STORED_ID } from '../../state/ui';

/** The comments that were seen, each with how many answers from others it had then. */
export type Seen = Readonly<Record<ID, number>>;

const KEY = 'tandem.seen.v1';
/** How many projects are remembered. The ones looked at longest ago make room. */
const PROJECTS = 200;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

/** What is stored, by project, as far as it can be trusted. */
export function readSeen(stored: string | null): Record<string, Seen> {
  let raw: unknown;
  try {
    raw = JSON.parse(stored ?? 'null');
  } catch {
    /* not JSON: nothing has been seen */
  }
  const projects: [string, Seen][] = [];
  for (const [project, comments] of Object.entries(isRecord(raw) ? raw : {})) {
    if (!STORED_ID.test(project) || !isRecord(comments)) continue;
    const seen = Object.entries(comments).filter(
      (entry): entry is [ID, number] =>
        STORED_ID.test(entry[0]) && Number.isInteger(entry[1]) && (entry[1] as number) >= 0,
    );
    // One without a comment in it is kept too: the project had none, and the next one is new.
    projects.push([project, Object.fromEntries(seen)]);
  }
  return Object.fromEntries(projects.slice(-PROJECTS));
}

const answers = (c: Comment, me: ID): number => c.replies.filter((r) => r.authorId !== me).length;

/** The open comments with something in them that `me` has not seen: the comment itself, or an answer to it. */
export function newIn(comments: readonly Comment[], seen: Seen, me: ID): Set<ID> {
  const has = (id: ID) => Object.hasOwn(seen, id);
  return new Set(
    comments
      .filter((c) => !c.resolved)
      .filter((c) => (c.authorId !== me && !has(c.id)) || answers(c, me) > (has(c.id) ? seen[c.id] : 0))
      .map((c) => c.id),
  );
}

/** Everything that is there counts as seen. */
export const seenAll = (comments: readonly Comment[], me: ID): Seen =>
  Object.fromEntries(comments.map((c) => [c.id, answers(c, me)]));

let kept: Record<string, Seen> | null = null;
const listeners = new Set<() => void>();
const tell = () => Array.from(listeners).forEach((fn) => fn());

const stored = (): string | null => {
  try {
    return localStorage.getItem(KEY);
  } catch {
    // A browser that keeps nothing: then it is kept for as long as the page is.
    return null;
  }
};
const all = (): Record<string, Seen> => (kept ??= readSeen(stored()));

function write(change: (others: Record<string, Seen>) => Record<string, Seen>): void {
  // Another tab may have had another project open meanwhile: what it kept for that one stays.
  const before = { ...all(), ...readSeen(stored()) };
  kept = Object.fromEntries(Object.entries(change(before)).slice(-PROJECTS));
  try {
    localStorage.setItem(KEY, JSON.stringify(kept));
  } catch {
    /* kept for as long as the page is */
  }
  tell();
}

/** From now on what is in the project counts as seen. */
export function keepSeen(project: string, seen: Seen): void {
  write(({ [project]: _, ...others }) => ({ ...others, [project]: seen }));
}

/** The project has been deleted from this device, and what was read of it goes with it. */
export function forgetSeen(project: string): void {
  if (Object.hasOwn({ ...all(), ...readSeen(stored()) }, project))
    write(({ [project]: _, ...others }) => others);
}

const subscribe = (fn: () => void): (() => void) => {
  // Read in another tab is read here as well.
  const onStorage = (e: StorageEvent) => {
    if (e.key !== KEY && e.key !== null) return;
    kept = null;
    fn();
  };
  listeners.add(fn);
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(fn);
    window.removeEventListener('storage', onStorage);
  };
};

const NONE: ReadonlySet<ID> = new Set();

/** The comments of the open project that this person has not seen. */
export function useNewComments(): ReadonlySet<ID> {
  const session = useSession();
  const comments = useComments();
  const { shared, user } = useSessionMeta();
  const settled = useSyncExternalStore(session.settled.subscribe, session.settled.get);
  const seen = useSyncExternalStore(subscribe, (): Seen | undefined => all()[session.id]);
  // Somebody who opens a project for the first time is not told that all of it is new: what is
  // there once it has arrived counts as seen.
  const first = shared && settled && !seen;
  useEffect(() => {
    if (first) keepSeen(session.id, seenAll(comments, user.id));
  }, [first]); // eslint-disable-line react-hooks/exhaustive-deps
  return useMemo(
    () => (shared && seen ? newIn(comments, seen, user.id) : NONE),
    [shared, seen, comments, user.id],
  );
}
