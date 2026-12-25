/**
 * How far this person has come with their first steps, kept in this browser: the panel of a first
 * visit, the row that goes with a first project, and the row for whoever came through somebody's
 * link. Each is over for good once it was put away or has done its work.
 *
 * The home screen reads this too: nothing in here may import the editor.
 */
import { useSyncExternalStore } from 'react';
import { moves } from '../../session/moves';
import { ownsProject, registry, type ProjectEntry } from '../../session/registry';

/** The steps of a first edit, in the order they are offered. */
export const STEPS = ['add', 'place', 'play', 'cut', 'export', 'friends'] as const;
export type Step = (typeof STEPS)[number];

export interface Onboarding {
  /** The panel on the home screen. */
  visit: 'over' | null;
  /** The first project of one's own, and what has been done in it. Null: there has been none yet. */
  first: { project: string; done: readonly Step[] } | 'over' | null;
  /** The row that says where a link has led to. */
  link: 'over' | null;
}

const KEY = 'tandem.guide.v1';
const NOTHING_YET: Onboarding = { visit: null, first: null, link: null };

type Listener = () => void;
const listeners = new Set<Listener>();
let cache = NOTHING_YET;
/** What storage held when `cache` was made of it. `undefined`: it has not been read yet. */
let raw: string | null | undefined;

/** What is kept, as far as it can be trusted: a field that makes no sense is one of a first visit. */
export function readOnboarding(stored: string | null): Onboarding {
  try {
    const { visit, first, link } = (JSON.parse(stored ?? '{}') ?? {}) as Record<keyof Onboarding, unknown>;
    const { project, done } = (first ?? {}) as { project?: unknown; done?: unknown };
    return {
      visit: visit === 'over' ? visit : null,
      first:
        first === 'over'
          ? first
          : typeof project === 'string'
            ? { project, done: STEPS.filter((step) => Array.isArray(done) && done.includes(step)) }
            : null,
      link: link === 'over' ? link : null,
    };
  } catch {
    return NOTHING_YET;
  }
}

/** Looked up at every call, so that a change is made to what another tab has just written. */
function read(): Onboarding {
  let now: string | null;
  try {
    now = localStorage.getItem(KEY);
  } catch {
    return cache;
  }
  if (now === raw) return cache;
  raw = now;
  cache = readOnboarding(now);
  return cache;
}

function write(change: Partial<Onboarding>): void {
  cache = { ...read(), ...change };
  try {
    localStorage.setItem(KEY, JSON.stringify(cache));
    raw = localStorage.getItem(KEY);
  } catch {
    // Over for this tab at least. It comes back with the next one, which is better than a row
    // that cannot be put away.
  }
  for (const fn of Array.from(listeners)) fn();
}

/** Whether a project is this person's own: made here, and not a copy that is left of somebody else's. */
function isOwn(entry: ProjectEntry): boolean {
  if (entry.token) return ownsProject(entry);
  return !entry.deletedByOwner && registry.linkAside(entry.id) === null;
}

export const onboarding = {
  get: read,
  subscribe(fn: Listener): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },

  /**
   * A project is being opened, with nothing in it yet or with something. The row of a first edit
   * begins with the first project of one's own, and only with an empty one: whoever starts from a
   * project file has edited before. As long as nothing was done in that project the row goes along
   * to the next empty one, for somebody who tries two shapes before they begin. A project that was
   * exported has been through all of it, and the row does not come back.
   */
  opened(project: string, empty: boolean): void {
    const { first } = read();
    const entry = registry.get(project);
    if (first === 'over' || !entry || !isOwn(entry)) return;
    if (first?.project === project) {
      if (first.done.includes('export')) write({ first: 'over' });
      return;
    }
    if (!empty) return;
    if (first?.done.length && registry.get(first.project)) return;
    if (registry.list().some((p) => p.id !== project && p.id !== first?.project && isOwn(p))) return;
    write({ first: { project, done: [] } });
  },

  /** Steps were seen to be done in a project. What was done once stays done. */
  did(project: string, ...steps: Step[]): void {
    const { first } = read();
    if (!first || first === 'over' || first.project !== project) return;
    const { done } = first;
    if (steps.every((step) => done.includes(step))) return;
    write({ first: { project, done: STEPS.filter((step) => done.includes(step) || steps.includes(step)) } });
  },

  /** The person has put one of the three away. */
  end(what: keyof Onboarding): void {
    write({ [what]: 'over' });
  },
};

// A project that is published goes on under another id, and the row of the first one with it.
moves.whenMoved((from, to) => {
  const { first } = read();
  if (first && first !== 'over' && first.project === from) write({ first: { ...first, project: to } });
});

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key !== KEY && e.key !== null) return;
    for (const fn of Array.from(listeners)) fn();
  });
}

export const useOnboarding = (): Onboarding => useSyncExternalStore(onboarding.subscribe, onboarding.get);
