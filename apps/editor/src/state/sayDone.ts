/** Notices about what was done, which go when it is undone. */
import type { Session } from '../session/session';
import { toast, type Toast, type ToastAction } from '../ui/core';

type Watch = NonNullable<Toast['watch']>;

/** Watches the step that was made last: once that is undone, what was told of it is not so any more. */
export function whileDone({ store }: Session): Watch {
  const { undoManager } = store;
  const step = undoManager.undoStack.at(-1);
  // Asked of the history and not of the project: what is undone can be on a timeline that is not open.
  return (end) =>
    store.subscribeUndo(() => {
      if (step && !undoManager.undoStack.includes(step)) end();
    });
}

/** Say what the edit that was just made did, for as long as it is done. */
export function sayDone(
  s: Session,
  text: string,
  kind: 'info' | 'success' = 'success',
  action?: ToastAction,
  about?: string,
): void {
  toast(text, kind, action, undefined, about, whileDone(s));
}
