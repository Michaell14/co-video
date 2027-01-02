/**
 * Long arithmetic that is done on the page (`Steps` of the core) without holding it up: in pieces that are
 * too short to be noticed, between which it draws and answers.
 */
import type { Steps } from '@tandem/core';
import { pageTurn } from '@tandem/engine';
import type { Session } from '../session/session';
import { work, type Tell } from './working';

/** Milliseconds of arithmetic after which the page has a turn: less than a frame of the screen. */
const PIECE = 10;
/** Milliseconds within which a press seems to be answered at once. */
const AT_ONCE = 100;

/** The steps that there is time for: the answer if it came, else how far they are. */
function some<T>(steps: Steps<T>, ms: number): IteratorResult<number, T> {
  const until = performance.now() + ms;
  for (;;) {
    const step = steps.next();
    if (step.done || performance.now() >= until) return step;
  }
}

/** Do the steps piece by piece, as a part of work that is shown and can be stopped. */
export async function inPieces<T>(steps: Steps<T>, signal: AbortSignal, tell: Tell): Promise<T> {
  for (;;) {
    await pageTurn();
    signal.throwIfAborted();
    const step = some(steps, PIECE);
    if (step.done) return step.value;
    tell(step.value);
  }
}

/**
 * Do the steps at once if they are quickly done, as they mostly are. What takes longer is shown as work
 * under `name` and can be stopped. Null when it was, or when other work has to end first, which is said.
 */
export async function soon<T>(s: Session, name: string, steps: Steps<T>): Promise<T | null> {
  const step = some(steps, AT_ONCE);
  return step.done ? step.value : work(s, name, (signal, tell) => inPieces(steps, signal, tell));
}
