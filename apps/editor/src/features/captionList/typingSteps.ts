/** Where one step of the history ends and the next begins while somebody types into a caption. */
import type { TextState } from '../viewer/typingHistory';

/** What was typed last: what the line held then, and the kind of input (`InputEvent.inputType`). */
export interface LastTyped {
  after: TextState;
  kind: string;
}

/** The kinds of input that go on from where the last one left the cursor. */
const RUNS = new Set(['insertText', 'deleteContentBackward', 'deleteContentForward']);

/**
 * Whether a change of a line begins a step. A word is one, with the space before it, and so is a run of
 * erasing. One ends where the cursor was moved or something else was done: a paste, a line break.
 */
export function beginsStep(
  last: LastTyped | null,
  before: TextState,
  after: TextState,
  kind: string,
): boolean {
  if (!last || kind !== last.kind || !RUNS.has(kind)) return true;
  const { text, start, end } = last.after;
  if (before.text !== text || before.start !== start || before.end !== end) return true;
  if (kind !== 'insertText') return false;
  const typed = after.text.slice(before.start, after.end);
  return /^\s/.test(typed) && !/\s$/.test(before.text.slice(0, before.start));
}
