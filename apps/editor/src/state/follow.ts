/**
 * What a ripple takes along besides the clips: the markers and the review comments, which stand at
 * frames of the sequence without being clips, and the volume points of the audio tracks, which have
 * a rule of their own (`trackKeys.ts`). Markers and comments go by one rule (`rippleFollower`) and one
 * switch. The markers are in the project and follow as edits of their own. The comments are in a
 * document of their own: the edits of a ripple are marked with where it takes whatever stands at
 * a frame (`asRipple`), and committing them moves the comments by that, as part of the same undo
 * step (`commitEdits`).
 */
import {
  CommentMover,
  type CommitOptions,
  type Edit,
  type Follow,
  type GestureStep,
  type Project,
  type ProjectStore,
  type ReviewStore,
} from '@tandem/core';
import { markerEdits, rippleFollower, type RippleSpan } from './edits';
import { trackKeyEdits } from './trackKeys';
import { useUI } from './ui';

interface Ripple {
  follow: Follow;
  gesture?: GestureStep;
}

const ripples = new WeakMap<readonly Edit[], Ripple>();

/**
 * Mark `edits` as those of a ripple that takes what stands at a frame to where `follow` says. The
 * mark is on this very list. A copy of it, or a list it was spread into, is committed like any
 * other edits and takes no comment along. `gesture` is for a step of a gesture that plans each of
 * its steps from where it began (see `FollowOptions`).
 */
export function asRipple(edits: Edit[], follow: Follow, gesture?: GestureStep): Edit[] {
  ripples.set(edits, { follow, gesture });
  return edits;
}

/**
 * The edits of a ripple together with those that take the markers along (see `markerEdits`), to
 * be committed as one step. The list is marked, so that committing it with `commitEdits` or with
 * `commit` moves the review comments by the same rule. `then` is more for the same step that is
 * not the ripple's own: what goes into the room an insert made. The volume points of the audio
 * tracks always go along (see `trackKeyEdits`), the markers and the comments not while `Comments
 * and markers follow ripple edits` is switched off. For a ripple that moved no time just the edits.
 */
export function withMarkers(
  p: Project,
  r: { edits: Edit[]; spans: RippleSpan[] },
  then: Edit[] = [],
): Edit[] {
  const points = trackKeyEdits(p, r.edits, r.spans);
  if (!useUI.getState().markersFollow || !r.spans.length) {
    return points.length || then.length ? [...r.edits, ...points, ...then] : r.edits;
  }
  return asRipple(
    [...r.edits, ...markerEdits(p, r.edits, r.spans), ...points, ...then],
    rippleFollower(p, r.edits, r.spans),
  );
}

const movers = new WeakMap<ProjectStore, CommentMover>();

/**
 * Commit `edits` to the project. Those of a ripple (see `asRipple`) take the review comments
 * along: whoever makes the edit moves them, for everyone, and their undo brings them back.
 */
export function commitEdits(
  session: { store: ProjectStore; review: ReviewStore },
  edits: Edit[],
  opts: CommitOptions = {},
): void {
  const ripple = ripples.get(edits);
  if (!ripple) {
    session.store.commit(edits, opts);
    return;
  }
  // Made with the first ripple of a session: before it there is no step with comments to take back.
  let mover = movers.get(session.store);
  if (!mover) movers.set(session.store, (mover = new CommentMover(session.store, session.review)));
  mover.commit(edits, { ...opts, ...ripple });
}
