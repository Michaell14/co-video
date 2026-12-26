/**
 * The marks: the stretch of a timeline, or of a file, that `I` and `O` mark. They are each person's
 * own, like the playhead, and no part of the project. Frames are counted; the last frame that is
 * in the stretch is the one that was seen when its end was marked.
 *
 * `MarkKeeper` is what makes them stay on the shots they were put on when one's own ripple moves
 * those shots, and what brings them back when the ripple is taken back.
 */
import type * as Y from 'yjs';
import type { GestureStep } from './follow';
import { sequenceEnd } from './query';
import { timelineStart } from './sequences';
import type { ProjectStore } from './store';
import { fpsOf, sameRate } from './time';
import type { ID, Project } from './types';

/** What `I` and `O` mark, in frames. At least one end is there. `out` is the frame after the last one. */
export interface MarkedRange {
  in: number | null;
  out: number | null;
}

/** Whether two ranges mark the same, or both nothing. */
export const sameMarks = (a: MarkedRange | null, b: MarkedRange | null): boolean =>
  a === b || (!!a && !!b && a.in === b.in && a.out === b.out);

/** `range` with its first frame at `frame`. An out point at or before it marks nothing any more. */
export function markedIn(range: MarkedRange | null, frame: number): MarkedRange {
  const out = range?.out ?? null;
  return { in: frame, out: out !== null && out <= frame ? null : out };
}

/** `range` with `frame` as the last one in it. An in point after it marks nothing any more. */
export function markedOut(range: MarkedRange | null, frame: number): MarkedRange {
  const from = range?.in ?? null;
  return { in: from !== null && from > frame ? null : from, out: frame + 1 };
}

/**
 * The stretch a range stands for on the timeline that is open: from its beginning where there is no
 * in point, to its end where there is no out point. Null when nothing of the timeline lies in it:
 * a range can be marked past the end, where the playhead can stand.
 */
export function closedRange(p: Project, range: MarkedRange | null): { in: number; out: number } | null {
  if (!range) return null;
  const end = sequenceEnd(p);
  const to = Math.min(range.out ?? end, end);
  const from = range.in ?? firstMarked(p, to);
  return to > from ? { in: from, out: to } : null;
}

/**
 * Where a range begins that has only an out point: where the timeline does. Inside a compound clip
 * that is where its contents begin, unless the range ends in the empty time before them.
 */
export function firstMarked(p: Project, out: number): number {
  const start = timelineStart(p);
  return start < out ? start : 0;
}

/** `range` in the frames of a timeline whose rate has changed by the factor `k`: still one frame long at least. */
export function retimedRange(range: MarkedRange | null, k: number): MarkedRange | null {
  if (!range || sameRate(k)) return range;
  const from = range.in === null ? null : Math.round(range.in * k);
  const to = range.out === null ? null : Math.round(range.out * k);
  return { in: from, out: to !== null && from !== null ? Math.max(from + 1, to) : to };
}

/**
 * Where the end of a range goes when time was taken out (`by` below zero) or put in, each span in
 * the frames that the spans before it have left. `frame` is the first one that is not in the range
 * any more: time that is put in right there is put behind the range and leaves it as it is, and
 * time that is taken out over it takes it to where that time began.
 */
export function rippledEnd(frame: number, spans: readonly { from: number; by: number }[]): number {
  let f = frame;
  for (const s of spans) {
    if (s.by >= 0) f = f > s.from ? f + s.by : f;
    else f = f >= s.from - s.by ? f + s.by : Math.min(f, s.from);
  }
  return f;
}

/** Where a range goes with an edit that has moved time. Null when nothing of it is left. */
export type MarksFollow = (range: MarkedRange) => MarkedRange | null;

type UndoStep = Y.UndoManager['undoStack'][number];

/** What an undo step did to the marks, noted with it. */
interface MarkNote {
  /** The timeline they are of. */
  seq: ID;
  /** The frame rate they are counted at. */
  fps: number;
  before: MarkedRange | null;
  after: MarkedRange | null;
}

/** Where an undo step keeps what it did to the marks. */
const STEP_MARKS = 'tandem.marks';

/**
 * Takes the marks of the open timeline along with the edits of whoever set them, and back with
 * their undo. What an edit did to them is noted on the undo step the edit was recorded as; a step
 * that is taken back puts the marks back only while they stand where it left them. Marked anew
 * since, they stay.
 *
 * Marks are written to nobody: other people have theirs, which another person's edit does not move.
 */
export class MarkKeeper {
  /** The step the undo or redo under way was filed as. */
  private filed: UndoStep | null = null;
  /** The gesture that has moved the marks last, with where it found them and where it left them. */
  private gesture: { of: object; found: MarkedRange | null; left: MarkedRange | null } | null = null;

  /** Listens to the history of `store` from here on, and is done with when the store is. */
  constructor(
    private readonly store: ProjectStore,
    private readonly marks: { get(): MarkedRange | null; set(range: MarkedRange | null): void },
  ) {
    store.undoManager.on('stack-item-added', this.onAdded);
    store.undoManager.on('stack-item-popped', this.onPopped);
  }

  /**
   * The commit that was just made has moved time: take the marks where `rule` says. A gesture that
   * plans each of its steps from where it began gives its `gesture`, and `rule` then starts from
   * where the gesture found them. Marks that are set anew while it is under way are left alone.
   */
  follow(rule: MarksFollow, gesture?: GestureStep): void {
    const now = this.marks.get();
    let from = now;
    if (gesture) {
      if (this.gesture?.of !== gesture.of) this.gesture = { of: gesture.of, found: now, left: now };
      else if (!sameMarks(now, this.gesture.left)) return;
      from = this.gesture.found;
    }
    if (!from) return;
    const to = rule(from);
    if (gesture) this.gesture!.left = to;
    this.change(now, to);
  }

  /** The commit that was just made has done what the marks were set for: they go, and come back with its undo. */
  used(): void {
    this.change(this.marks.get(), null);
  }

  private change(from: MarkedRange | null, to: MarkedRange | null): void {
    if (sameMarks(from, to)) return;
    this.marks.set(to);
    const step = this.store.undoManager.undoStack.at(-1);
    if (!step) return;
    // Several changes in one step are one: it takes the marks back to where the first found them.
    const had = step.meta.get(STEP_MARKS) as MarkNote | undefined;
    const before = had && sameMarks(had.after, from) ? had.before : from;
    if (sameMarks(before, to)) step.meta.delete(STEP_MARKS);
    else {
      const fps = fpsOf(this.store.get().settings);
      step.meta.set(STEP_MARKS, { seq: this.store.looking(), fps, before, after: to } satisfies MarkNote);
    }
  }

  private onAdded = ({ stackItem, origin }: { stackItem: UndoStep; origin: unknown }): void => {
    if (origin === this.store.undoManager) this.filed = stackItem;
  };

  private onPopped = ({ stackItem, type }: { stackItem: UndoStep; type: 'undo' | 'redo' }): void => {
    const { filed } = this;
    this.filed = null;
    this.gesture = null;
    const note = stackItem.meta.get(STEP_MARKS) as MarkNote | undefined;
    // A step of which nothing was left to take back has moved nothing, and is filed nowhere.
    if (!note || !filed) return;
    filed.meta.set(STEP_MARKS, note);
    if (note.seq !== this.store.looking()) return;
    const k = fpsOf(this.store.get().settings) / note.fps;
    const [from, to] = type === 'undo' ? [note.after, note.before] : [note.before, note.after];
    if (sameMarks(this.marks.get(), retimedRange(from, k))) this.marks.set(retimedRange(to, k));
  };
}
