/**
 * What a ripple takes along besides the clips: the markers and the review comments, which stand at
 * frames of the sequence without being clips, and the volume points of the audio tracks and the
 * captions, which have rules of their own (`trackKeys.ts`, `captionRipple.ts`). Markers and comments go by one rule (`rippleFollower`) and one
 * switch. The markers are in the project and follow as edits of their own. The comments are in a
 * document of their own: the edits of a ripple are marked with where it takes whatever stands at
 * a frame (`asRipple`), and committing them moves the comments by that, as part of the same undo
 * step (`commitEdits`).
 *
 * The marked in and out points go along by the same switch, for whoever makes the edit alone: they
 * are nobody else's (`rangeFollower`, `MarkKeeper`).
 */
import {
  CommentMover,
  MarkKeeper,
  type CommitOptions,
  type Edit,
  type Follow,
  type GestureStep,
  type ID,
  type MarkedRange,
  type MarksFollow,
  type Project,
  type ProjectStore,
  type ReviewStore,
} from '@tandem/core';
import { withCaptions } from './captionRipple';
import { markerEdits, rangeFollower, rippleFollower, type RippleSpan } from './edits';
import { trackKeyEdits } from './trackKeys';
import { useUI } from './ui';

interface Ripple {
  follow: Follow;
  gesture?: GestureStep;
  /** Where the marked range goes, and the timeline whose range that is. */
  marks?: { seq: ID; follow: MarksFollow };
}

/** What a ripple is worked out from: what it did to `p`, and to the time in it. */
interface Plan {
  p: Project;
  edits: readonly Edit[];
  spans: readonly RippleSpan[];
}

const ripples = new WeakMap<readonly Edit[], Ripple>();

/**
 * Mark `edits` as those of a ripple that takes what stands at a frame to where `follow` says. The
 * mark is on this very list. A copy of it, or a list it was spread into, is committed like any
 * other edits and takes no comment along. `gesture` is for a step of a gesture that plans each of
 * its steps from where it began (see `FollowOptions`). With the `plan` of the ripple the marked range
 * of its timeline goes along as well.
 */
export function asRipple(edits: Edit[], follow: Follow, gesture?: GestureStep, plan?: Plan): Edit[] {
  const marks = plan && { seq: plan.p.seq, follow: rangeFollower(plan.p, plan.edits, plan.spans) };
  ripples.set(edits, { follow, gesture, marks });
  return edits;
}

/**
 * The edits of a ripple together with those that take the markers along (see `markerEdits`), to
 * be committed as one step. The list is marked, so that committing it with `commitEdits` or with
 * `commit` moves the review comments by the same rule. `then` is more for the same step that is
 * not the ripple's own: what goes into the room an insert made. The captions and the volume points of the
 * audio tracks always go along (see `withCaptions` and `trackKeyEdits`), the markers, the comments and
 * the marked range not while `Markers and comments follow ripple edits` is switched off. For a ripple that moved no time
 * just the edits.
 */
export function withMarkers(
  p: Project,
  ripple: { edits: Edit[]; spans: RippleSpan[] },
  then: Edit[] = [],
): Edit[] {
  const r = { edits: withCaptions(p, ripple.edits, ripple.spans), spans: ripple.spans };
  const points = trackKeyEdits(p, r.edits, r.spans);
  if (!useUI.getState().markersFollow || !r.spans.length) {
    return points.length || then.length ? [...r.edits, ...points, ...then] : r.edits;
  }
  return asRipple(
    [...r.edits, ...markerEdits(p, r.edits, r.spans), ...points, ...then],
    rippleFollower(p, r.edits, r.spans),
    undefined,
    { p, ...r },
  );
}

/** What committing needs of the open project: its documents, and its player while it has one. */
interface Host {
  store: ProjectStore;
  review: ReviewStore;
  player?: { getState(): { range: MarkedRange | null }; setRange(range: MarkedRange | null): void } | null;
}

const movers = new WeakMap<ProjectStore, CommentMover>();
const keepers = new WeakMap<ProjectStore, MarkKeeper>();

/** What takes the marks of the open timeline along with an edit, and back with its undo. */
export function keeperOf(session: Host): MarkKeeper {
  let keeper = keepers.get(session.store);
  if (!keeper) {
    keeper = new MarkKeeper(session.store, {
      get: () => session.player?.getState().range ?? null,
      set: (range) => session.player?.setRange(range),
    });
    keepers.set(session.store, keeper);
  }
  return keeper;
}

/**
 * Commit `edits` to the project. Those of a ripple (see `asRipple`) take the review comments
 * along: whoever makes the edit moves them, for everyone, and their undo brings them back. The same
 * for the marked range of the timeline that is open, which nobody else has.
 */
export function commitEdits(session: Host, edits: Edit[], opts: CommitOptions = {}): void {
  const ripple = ripples.get(edits);
  if (!ripple) {
    session.store.commit(edits, opts);
    return;
  }
  // Made with the first ripple of a session: before it there is no step with comments to take back.
  let mover = movers.get(session.store);
  if (!mover) movers.set(session.store, (mover = new CommentMover(session.store, session.review)));
  const { follow, gesture, marks } = ripple;
  const before = session.store.get();
  mover.commit(edits, { ...opts, follow, gesture });
  // An edit that changed nothing is no step of its own, and has moved nothing either.
  if (marks?.seq === session.store.looking() && session.store.get() !== before)
    keeperOf(session).follow(marks.follow, gesture);
}
