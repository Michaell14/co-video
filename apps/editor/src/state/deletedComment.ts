/**
 * The comment this person has just deleted, for Ctrl+Z. Comments are not in the undo history of the
 * project: they belong to a document of their own, and to people who may not edit. But whoever
 * presses the keys right after deleting one means the comment, and not their last step on the
 * timeline.
 */
import type * as Y from 'yjs';

/** How long the keys mean the comment: for as long as the notice that offers it back is there. */
export const MEANT_MS = 9000;

let last: { project: Y.Doc; putBack: () => boolean; forget: () => void } | null = null;

/** A comment was deleted in `project`. `putBack` brings it back; false when it is there already. */
export function commentDeleted(project: Y.Doc, putBack: () => boolean): void {
  last?.forget();
  // The next thing done to the project is what the keys mean from then on.
  const onChange = (tr: Y.Transaction): void => {
    if (tr.local && tr.changed.size) forget();
  };
  const timer = setTimeout(() => forget(), MEANT_MS);
  const forget = (): void => {
    clearTimeout(timer);
    project.off('afterTransaction', onChange);
    last = null;
  };
  project.on('afterTransaction', onChange);
  last = { project, putBack, forget };
}

/** Bring back the comment that was deleted just now in `project`. False when there is none. */
export function bringBackComment(project: Y.Doc | undefined): boolean {
  if (!last || last.project !== project) return false;
  const { putBack, forget } = last;
  forget();
  return putBack();
}
