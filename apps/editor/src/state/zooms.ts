/**
 * Zooming in on a place and back, slow moves over pictures, and several clips on one screen: what the
 * screens call for them. The keyframes and the places are planned in `moves.ts` of packages/core.
 */
import {
  arrange,
  canMove,
  fpsOf,
  isZoomed,
  MOST_TOGETHER,
  slowMoves,
  SOFT,
  zoomBack,
  zoomTo,
  type ArrangeOptions,
  type Arrangement,
  type Clip,
  type ID,
  type Left,
  type MoveResult,
  type Place,
  type Project,
  type SlowMove,
  type SlowOptions,
  type ZoomOptions,
} from '@tandem/core';
import { meantAt } from './looks';
import {
  isLocked,
  LOCKED,
  lockedStay,
  made,
  mayNot,
  not,
  sentences,
  some,
  TOOK_NOTHING,
  type Worked,
  type WorkHost,
} from './works';

/**
 * The clip a zoom is made on: the selected one that is seen at `frame`, or with nothing selected the
 * one that is meant there (see `meantAt`). Null where there is none, and `locked` says that there is
 * one and its track is locked.
 */
export function zoomTarget(
  p: Project,
  selection: readonly ID[],
  frame: number,
): { id: ID | null; locked: boolean } {
  const there = meantAt(p, frame).filter(canMove);
  const chosen = there.filter((c) => selection.includes(c.id));
  const among = chosen.length ? chosen : selection.some((id) => canMoveIn(p, id)) ? [] : there;
  const free = among.find((c) => !isLocked(p, c));
  return { id: free?.id ?? null, locked: !free && among.length > 0 };
}

const canMoveIn = (p: Project, id: ID): boolean => !!p.clips[id] && canMove(p.clips[id]);

/** Which of the two a button at `frame` is: into the picture, or out of it again. */
export const nextZoom = (p: Project, id: ID, frame: number): 'in' | 'back' =>
  isZoomed(p, id, frame) ? 'back' : 'in';

/** Zoom to `place`, which is where it is seen in the film at `frame`, and stay there. */
export const zoomToIn = (s: WorkHost, id: ID, frame: number, place: Place, opts?: ZoomOptions): Worked =>
  zoom(s, id, 'Zoomed in', 'The picture is shown like this already.', (p) =>
    zoomTo(p, id, frame, place, opts),
  );

/** Zoom back out to how the picture lies when nothing moves it. */
export const zoomBackIn = (s: WorkHost, id: ID, frame: number, opts?: ZoomOptions): Worked =>
  zoom(s, id, 'Zoomed back out', 'The picture is not zoomed in here.', (p) => zoomBack(p, id, frame, opts));

function zoom(s: WorkHost, id: ID, done: string, already: string, plan: (p: Project) => MoveResult): Worked {
  const no = mayNot(s);
  if (no) return not(no);
  const p = s.store.get();
  const r = plan(p);
  if (!r.edits.length) {
    if (!p.clips[id]) return not(NO_PICTURE);
    return not(whyNot(r.left, already, 'Too little of the clip is left here for a zoom. Start it earlier.'));
  }
  if (!made(s, r.edits)) return not(TOOK_NOTHING);
  const more = r.changed.length - 1;
  return {
    done: true,
    ids: r.changed,
    said: sentences(
      more ? `${done}, across ${some(more, 'cut', 'cuts')}.` : `${done}.`,
      r.replaced.length > 0 && 'It takes the place of the move that was there.',
      soft(r.enlarged),
      r.edges.length > 0 && 'The picture does not fill the film, so its edge is seen.',
    ),
  };
}

const NO_PICTURE = 'Choose a video or a picture first.';

function whyNot(left: readonly Left[], already: string, short: string): string {
  if (left.some((l) => l.why === 'nothing to do')) return already;
  if (left.some((l) => l.why === 'too short')) return short;
  return left.some((l) => l.why === 'locked') ? LOCKED : NO_PICTURE;
}

/** Said of a picture whose own pixels are drawn over so many of the film that it is seen. */
const soft = (enlarged: number): string | false =>
  enlarged > SOFT && `It is shown ${enlarged.toFixed(1).replace('.0', '')} times its size and can look soft.`;

/** Let the pictures among `ids` move slowly, each over its whole length and in turns. */
export function slowMovesIn(s: WorkHost, ids: readonly ID[], kind: SlowMove, opts?: SlowOptions): Worked {
  const no = mayNot(s);
  if (no) return not(no);
  const r = slowMoves(s.store.get(), ids, kind, opts);
  if (!r.edits.length)
    return not(whyNot(r.left, 'They move like this already.', 'These clips are too short for a slow move.'));
  if (!made(s, r.edits)) return not(TOOK_NOTHING);
  const n = r.changed.length;
  const short = r.left.filter((l) => l.why === 'too short').length;
  return {
    done: true,
    ids: r.changed,
    said: sentences(
      n === 1 ? 'The picture moves slowly now.' : `${n} pictures move slowly now.`,
      r.replaced.length > 0 &&
        (n === 1
          ? 'The move it had is gone.'
          : `The moves that ${some(r.replaced.length, 'of them had is', 'of them had are')} gone.`),
      soft(r.enlarged),
      lockedStay(r.left.filter((l) => l.why === 'locked').length),
      short > 0 &&
        `${some(short, 'is too short and stays as it is.', 'are too short and stay as they are.')}`,
    ),
  };
}

const ARRANGED: Record<Arrangement, (n: number) => string> = {
  corner: (n) => (n === 1 ? 'The picture is in the corner now.' : `${n} pictures are in the corners now.`),
  beside: (n) => (n === 1 ? 'The picture has one side now.' : `${n} pictures are side by side now.`),
  above: (n) => (n === 1 ? 'The picture has one half now.' : `${n} pictures are one above the other now.`),
  four: (n) => (n === 1 ? 'The picture has a quarter now.' : `${n} pictures are on one screen now.`),
  whole: (n) => (n === 1 ? 'The picture fills the film again.' : `${n} pictures fill the film again.`),
};

/** Put the pictures among `ids` in a corner, side by side, one above the other or in four, or whole again. */
export function arrangeIn(s: WorkHost, ids: readonly ID[], how: Arrangement, opts?: ArrangeOptions): Worked {
  const no = mayNot(s);
  if (no) return not(no);
  const p = s.store.get();
  const r = arrange(p, ids, how, opts);
  if (r.tooMany)
    return not(`Choose up to ${MOST_TOGETHER + (how === 'corner' ? 1 : 0)} clips for one screen.`);
  if (!r.edits.length) return not(r.left.some((l) => l.why === 'locked') ? LOCKED : NO_PICTURE);
  if (!made(s, r.edits)) return not(TOOK_NOTHING);
  const alone = r.uneven / fpsOf(p.settings);
  return {
    done: true,
    ids: r.changed,
    said: sentences(
      ARRANGED[how](r.changed.length),
      r.moved.length > 0 && 'They begin together now.',
      r.replaced.length > 0 && 'Moves that would lead a picture out of its place are gone.',
      r.straightened.length > 0 && 'A picture that was askew stands straight now.',
      alone >= 0.1 && `For ${some(Number(alone.toFixed(1)), 'second', 'seconds')} not all of them are there.`,
      lockedStay(r.left.filter((l) => l.why === 'locked').length),
    ),
  };
}

/** Whether something can be arranged there: what decides whether it is offered. */
export const canArrange = (p: Project, ids: readonly ID[]): boolean =>
  ids.some((id) => {
    const c = p.clips[id] as Clip | undefined;
    return !!c && canMove(c) && !isLocked(p, c);
  });
