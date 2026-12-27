/** What `I` and `O` mark, and how it goes along with the edits of whoever marked it. */
import { describe, expect, it } from 'vitest';
import {
  changeFrameRate,
  closedRange,
  MarkKeeper,
  markedIn,
  markedOut,
  ProjectStore,
  retimedRange,
  rippledEnd,
  sameMarks,
  type Edit,
  type GestureStep,
  type MarkedRange,
  type MarksFollow,
} from '../src';
import { random } from './helpers';
import { clip, make, put, stage } from './compound-helpers';

const marks = (from: number | null, to: number | null): MarkedRange => ({ in: from, out: to });

describe('marking', () => {
  it('sets one end and leaves the other open', () => {
    expect(markedIn(null, 40)).toEqual(marks(40, null));
    expect(markedOut(null, 40)).toEqual(marks(null, 41));
  });

  it('takes the frame that is seen into the range at both ends', () => {
    expect(markedOut(markedIn(null, 40), 40)).toEqual(marks(40, 41));
    expect(markedIn(markedOut(null, 40), 40)).toEqual(marks(40, 41));
  });

  it('lets go of the other end when it would lie on the wrong side', () => {
    expect(markedIn(marks(10, 40), 40)).toEqual(marks(40, null));
    expect(markedIn(marks(10, 40), 39)).toEqual(marks(39, 40));
    expect(markedOut(marks(10, 40), 9)).toEqual(marks(null, 10));
    expect(markedOut(marks(10, 40), 10)).toEqual(marks(10, 11));
  });

  it('knows when nothing has changed', () => {
    expect(sameMarks(marks(1, 2), marks(1, 2))).toBe(true);
    expect(sameMarks(marks(1, null), marks(1, 2))).toBe(false);
    expect(sameMarks(null, null)).toBe(true);
    expect(sameMarks(null, marks(1, 2))).toBe(false);
  });
});

describe('the stretch a range stands for', () => {
  const film = put(stage(), clip('a', 'video', 'v1', 0, 100));

  it('ends where the timeline does while an end is open', () => {
    expect(closedRange(film, marks(30, null))).toEqual({ in: 30, out: 100 });
    expect(closedRange(film, marks(null, 30))).toEqual({ in: 0, out: 30 });
    // What is added behind an in point is in the range, without anybody marking it again.
    const longer = put(film, clip('b', 'video', 'v1', 100, 50));
    expect(closedRange(longer, marks(30, null))).toEqual({ in: 30, out: 150 });
  });

  it('counts as far as there is something, and is none where there is nothing', () => {
    expect(closedRange(film, marks(90, 400))).toEqual({ in: 90, out: 100 });
    expect(closedRange(film, marks(100, 400))).toBeNull();
    expect(closedRange(film, null)).toBeNull();
  });

  it('is counted in the frames of a new rate, and never empty', () => {
    expect(retimedRange(marks(30, 60), 0.5)).toEqual(marks(15, 30));
    expect(retimedRange(marks(30, 31), 0.1)).toEqual(marks(3, 4));
    expect(retimedRange(marks(null, 1), 0.4)).toEqual(marks(null, 1));
    expect(retimedRange(marks(null, 60), 2)).toEqual(marks(null, 120));
    expect(retimedRange(marks(30, null), 2)).toEqual(marks(60, null));
    const same = marks(1, 2);
    expect(retimedRange(same, 1)).toBe(same);
    expect(retimedRange(null, 2)).toBeNull();
  });
});

describe('an out point under a ripple', () => {
  it('stays when time is put in right behind the range, and moves for time put in within it', () => {
    expect(rippledEnd(50, [{ from: 50, by: 20 }])).toBe(50);
    expect(rippledEnd(50, [{ from: 49, by: 20 }])).toBe(70);
    expect(rippledEnd(50, [{ from: 40, by: -20 }])).toBe(40);
    expect(rippledEnd(50, [{ from: 30, by: -20 }])).toBe(30);
  });

  it('leaves in the range what is left of the frames that were in it', () => {
    const rnd = random(7);
    const int = (a: number, b: number): number => a + Math.floor(rnd() * (b - a + 1));
    for (let n = 0; n < 3000; n++) {
      // Every frame has a number, and time is really taken out of the list or put into it.
      let film = Array.from({ length: 60 }, (_, i) => i);
      const from = int(0, 58);
      const to = int(from + 1, 59);
      const spans = Array.from({ length: int(1, 3) }, () => {
        const at = int(0, Math.max(0, film.length - 1));
        const by = int(0, 1) ? int(1, 12) : -int(1, Math.max(1, Math.min(12, film.length - at)));
        film =
          by > 0
            ? [...film.slice(0, at), ...Array.from({ length: by }, () => -1), ...film.slice(at)]
            : [...film.slice(0, at), ...film.slice(at - by)];
        return { from: at, by };
      });
      const left = film.filter((f) => f >= from && f < to);
      const end = rippledEnd(to, spans);
      if (left.length) expect(film.slice(0, end).filter((f) => f >= to)).toEqual([]);
      if (left.length) expect(film.slice(0, end)).toContain(left.at(-1));
    }
  });
});

/** One shot, and somebody's marks beside the project with what keeps them. */
function person() {
  const store = new ProjectStore();
  store.initIfEmpty({ name: 'Spring campaign' });
  const v1 = Object.values(store.get().tracks).find((t) => t.kind === 'video')!.id;
  const shot = { ...clip('s', 'solid', v1, 0, 100), assetId: null };
  store.commit([{ op: 'addClip', clip: shot }]);
  let range: MarkedRange | null = null;
  const keeper = new MarkKeeper(store, { get: () => range, set: (r) => void (range = r) });
  let start = 0;
  /** An edit that moves the shot, as a step of its own or joined to the last one. */
  const move = (merge = false) => {
    const edits: Edit[] = [{ op: 'updateClip', id: 's', patch: { start: (start += 5) } }];
    store.commit(edits, { merge });
  };
  return { store, keeper, move, get: () => range, set: (r: MarkedRange | null) => void (range = r) };
}
/** The place of a clip on the first video track that is open. */
const lies = (store: ProjectStore) => ({
  assetId: null,
  trackId: Object.values(store.get().tracks).find((t) => t.kind === 'video')!.id,
});
const by =
  (n: number): MarksFollow =>
  (r) => ({ in: r.in === null ? null : r.in + n, out: r.out === null ? null : r.out + n });

describe('marks under an edit of one’s own', () => {
  it('go along, come back with the undo and go again with the redo', () => {
    const p = person();
    p.set(marks(20, 40));
    p.move();
    p.keeper.follow(by(-10));
    expect(p.get()).toEqual(marks(10, 30));
    p.store.undo();
    expect(p.get()).toEqual(marks(20, 40));
    p.store.redo();
    expect(p.get()).toEqual(marks(10, 30));
    p.store.undo();
    expect(p.get()).toEqual(marks(20, 40));
  });

  it('stay where somebody has put them since', () => {
    const p = person();
    p.set(marks(20, 40));
    p.move();
    p.keeper.follow(by(-10));
    p.set(marks(70, 80));
    p.store.undo();
    expect(p.get()).toEqual(marks(70, 80));
    p.store.redo();
    expect(p.get()).toEqual(marks(70, 80));
  });

  it('go when an edit has used them up, and come back marked with its undo', () => {
    const p = person();
    p.set(marks(20, 40));
    p.move();
    p.keeper.used();
    expect(p.get()).toBeNull();
    p.store.undo();
    expect(p.get()).toEqual(marks(20, 40));
    p.store.redo();
    expect(p.get()).toBeNull();
  });

  it('go back to where the first of several edits in one step found them', () => {
    const p = person();
    p.set(marks(20, 40));
    p.move();
    p.keeper.follow(by(-10));
    p.move(true);
    p.keeper.follow(by(-5));
    p.move(true);
    p.keeper.used();
    p.store.undo();
    expect(p.get()).toEqual(marks(20, 40));
  });

  it('go by where a gesture began, however many steps it has', () => {
    const p = person();
    const gesture: GestureStep = { of: {}, last: null, since: (_, f) => f };
    p.set(marks(20, 40));
    for (let i = 1; i <= 10; i++) {
      p.move(i > 1);
      p.keeper.follow(by(i), gesture);
    }
    expect(p.get()).toEqual(marks(30, 50));
    p.store.undo();
    expect(p.get()).toEqual(marks(20, 40));
  });

  it('are let go of by a gesture when they are set anew while it is under way', () => {
    const p = person();
    const gesture: GestureStep = { of: {}, last: null, since: (_, f) => f };
    p.set(marks(20, 40));
    p.move();
    p.keeper.follow(by(1), gesture);
    p.set(marks(5, 6));
    p.move(true);
    p.keeper.follow(by(2), gesture);
    expect(p.get()).toEqual(marks(5, 6));
    p.store.undo();
    expect(p.get()).toEqual(marks(5, 6));
  });

  it('are those of the timeline the edit was made on, and no others', () => {
    const p = person();
    const inner = make(p.store.get(), ['s']);
    p.store.commit(inner.edits);
    p.store.commit([{ op: 'addClip', clip: { ...clip('t', 'solid', 'v', 200, 10), ...lies(p.store) } }]);
    p.set(marks(20, 40));
    p.keeper.follow(by(-10));
    // Marked alike on the timeline that is open by then, they are still not the ones that were moved.
    p.store.look(inner.seq);
    p.store.undo();
    expect(p.store.looking()).toBe(inner.seq);
    expect(p.get()).toEqual(marks(10, 30));
  });

  it('put no note on a step that has left them where they were', () => {
    const p = person();
    p.set(marks(20, 40));
    p.move();
    p.keeper.follow((r) => r);
    expect(Array.from(p.store.undoManager.undoStack.at(-1)!.meta.keys())).not.toContain('tandem.marks');
  });

  it('are read at the frame rate the project has by the time of the undo', () => {
    const p = person();
    p.set(marks(30, 60));
    p.move();
    p.keeper.follow(by(30));
    // Somebody else has halved the rate since: the player has re-timed the marks along with it.
    p.store.commit(changeFrameRate(p.store.get(), 15, 1), { undoable: false });
    p.set(retimedRange(p.get(), 0.5));
    expect(p.get()).toEqual(marks(30, 45));
    p.store.undo();
    expect(p.get()).toEqual(marks(15, 30));
  });
});
