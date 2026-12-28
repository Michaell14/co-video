/**
 * Work that takes a while and was asked for with a press: listening to a file, following a face,
 * finding out how a camera moved. One at a time, because each of them wants the whole computer and
 * the person wants to know which of them "Stop" is for.
 *
 * It goes on while the person works elsewhere, and is given up when the project is left. What it
 * did, or that nothing was done, is said by whoever asked for it.
 */
import { useEffect, useSyncExternalStore } from 'react';
import type { Session } from '../session/session';
import { toast } from '../ui/core';

export interface Work {
  /** What is being done, as a person reads it: `Listening…`. */
  readonly name: string;
  /** How far it is, 0 to 1 in steps of a hundredth, or null while that is not known. */
  readonly part: number | null;
  /** Somebody has pressed "Stop", and it has not ended yet. */
  readonly stopping: boolean;
  /** Give it up. */
  stop(): void;
}

/** Tells how far it is, and what is being done now where that has another name. */
export type Tell = (part: number | null, name?: string) => void;

let now: Work | null = null;
/** How many panels show it themselves at this moment. */
let shown = 0;
/** Whether the bar over the timeline shows it (`features/timeline/WorkInBar.tsx`). */
let inBar = false;
const listeners = new Set<() => void>();

const tell = (): void => {
  for (const listener of [...listeners]) listener();
};
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** The work that is going on, if any. */
export const workNow = (): Work | null => now;

/** Why nothing else can begin now, for the reason beside a button, or null. */
export const whyNoWork = (): string | null => (now ? `“${plain(now.name)}” has to end first.` : null);

/** A name without the dots that say it goes on. */
const plain = (name: string): string => name.replace(/…$/, '');

/**
 * Do `run` and show how far it is. `run` gives up when its signal is aborted: the person has pressed
 * "Stop", or the project was left. The answer is that of `run`, or null when there is none: something
 * else is being done, which is said, or it was given up and `run` said so by throwing.
 */
export async function work<T>(
  s: Session,
  name: string,
  run: (signal: AbortSignal, tell: Tell) => Promise<T>,
): Promise<T | null> {
  const reason = whyNoWork();
  if (reason) {
    toast(reason, 'info', undefined, undefined, 'work');
    return null;
  }
  const given = new AbortController();
  const signal = AbortSignal.any([given.signal, s.closing.signal]);
  const set = (next: Partial<Work>): void => {
    // What still tells of itself after its end is not heard: something else may have begun.
    if (now?.stop !== stop) return;
    if (Object.entries(next).every(([key, value]) => now![key as keyof Work] === value)) return;
    now = { ...now, ...next };
    tell();
  };
  const stop = (): void => {
    set({ stopping: true });
    given.abort();
  };
  now = { name, part: null, stopping: false, stop };
  tell();
  try {
    return await run(signal, (part, called) => {
      const to = part === null ? null : Math.floor(Math.max(0, Math.min(1, part)) * 100) / 100;
      set({ part: to, ...(called !== undefined && { name: called }) });
    });
  } catch (err) {
    if (signal.aborted) return null;
    throw err;
  } finally {
    now = null;
    tell();
  }
}

/** The work that is going on, for something on the screen that goes by it. */
export const useWork = (): Work | null => useSyncExternalStore(subscribe, workNow);

/** The same for a panel that shows it. Meanwhile there is no notice of it. */
export function useWorkHere(): Work | null {
  useEffect(() => {
    shown++;
    tell();
    return () => {
      shown--;
      tell();
    };
  }, []);
  return useWork();
}

/** The work that no panel shows. The bar over the timeline does where it has room, and else a notice. */
const outside = (): Work | null => (shown ? null : now);
export const useWorkOutside = (): Work | null => useSyncExternalStore(subscribe, outside);

/** The same for what only goes by whether there is any. */
export const useIsWorkOutside = (): boolean => useSyncExternalStore(subscribe, () => outside() !== null);

/** For the bar over the timeline: whether it has the work in it. */
export function holdInBar(holds: boolean): void {
  if (inBar === holds) return;
  inBar = holds;
  tell();
}

/** The work that has to be shown in a notice. */
export const useWorkElsewhere = (): Work | null =>
  useSyncExternalStore(subscribe, () => (inBar ? null : outside()));
