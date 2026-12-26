/** A step to undo that is written bit by bit while its maker goes on working (`ProjectStore.openStep`). */
import { describe, expect, it } from 'vitest';
import {
  ASSET_DEFAULTS,
  CommentMover,
  ProjectStore,
  ReviewStore,
  changeFrameRate,
  makeClip,
  rippleDelete,
  tracksOf,
} from '../src';
import type { Asset, Clip, Edit, Project } from '../src';
import { connect, random } from './helpers';

const file = (id: string): Asset => ({
  ...ASSET_DEFAULTS,
  id,
  name: `${id}.mp4`,
  kind: 'video',
  duration: 9,
});
const joins = (id: string): Edit[] => [{ op: 'addAsset', asset: file(id) }];
const files = (s: ProjectStore): string[] => Object.keys(s.get().assets).sort();

/** A project with three shots back to back, and nothing to undo. */
function start(): { s: ProjectStore; shots: Clip[]; v1: string } {
  const s = new ProjectStore();
  s.initIfEmpty({ name: 'Spring campaign' });
  const v1 = tracksOf(s.get()).video[0].id;
  const shots = [0, 1, 2].map((i) => makeClip('solid', v1, { start: i * 100, duration: 100, name: `C${i}` }));
  s.commit(
    shots.map((clip) => ({ op: 'addClip', clip })),
    { undoable: false },
  );
  return { s, shots, v1 };
}
const mute = (s: ProjectStore, id: string, opacity: number, merge = false): void =>
  s.commit([{ op: 'updateClip', id, patch: { opacity } }], { merge });
const seen = (s: ProjectStore, clip: Clip): number => s.get().clips[clip.id].opacity;

describe('a step that is written bit by bit', () => {
  it('is one step with others made in between, and none of them is in it', () => {
    const { s, shots } = start();
    const step = s.openStep();
    expect(s.takenBack(step)).toBe(false);
    s.commit(joins('a'), { into: step });
    mute(s, shots[0].id, 0.5);
    s.commit(joins('b'), { into: step });
    s.commit(joins('c'), { into: step });
    mute(s, shots[1].id, 0.4);
    s.commit(joins('d'), { into: step });
    expect(s.undoManager.undoStack).toHaveLength(3);

    s.undo();
    expect([files(s), seen(s, shots[0]), seen(s, shots[1])]).toEqual([['a', 'b', 'c', 'd'], 0.5, 1]);
    s.undo();
    expect([files(s), seen(s, shots[0])]).toEqual([['a', 'b', 'c', 'd'], 1]);
    s.undo();
    expect(files(s)).toEqual([]);
    expect(s.canUndo).toBe(false);
    s.redo();
    expect(files(s)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('takes in nothing of a gesture that is going on, and leaves it one step', () => {
    const { s, shots } = start();
    const step = s.openStep();
    s.commit(joins('a'), { into: step });
    s.beginGesture();
    for (const [i, v] of [0.9, 0.8, 0.7].entries()) {
      mute(s, shots[0].id, v, true);
      s.commit(joins(`g${i}`), { into: step });
    }
    expect(s.undoManager.undoStack).toHaveLength(2);
    s.undo();
    expect(seen(s, shots[0])).toBe(1);
    expect(files(s)).toEqual(['a', 'g0', 'g1', 'g2']);
    s.redo();
    expect(seen(s, shots[0])).toBe(0.7);
  });

  it('begins beside a gesture that is going on, which goes on in a step of its own', () => {
    const { s, shots } = start();
    s.beginGesture();
    mute(s, shots[0].id, 0.9, true);
    s.commit(joins('a'), { into: s.openStep() });
    mute(s, shots[0].id, 0.7, true);
    s.undo();
    expect([files(s), seen(s, shots[0])]).toEqual([['a'], 0.9]);
    s.undo();
    expect([files(s), seen(s, shots[0])]).toEqual([[], 0.9]);
  });

  it('keeps a gesture that has just begun out of the step before it', () => {
    const { s, shots } = start();
    const step = s.openStep();
    s.commit(joins('a'), { into: step });
    mute(s, shots[0].id, 0.5);
    s.beginGesture();
    s.commit(joins('b'), { into: step });
    mute(s, shots[0].id, 0.9, true);
    s.undo();
    expect([files(s), seen(s, shots[0])]).toEqual([['a', 'b'], 0.5]);
  });

  it('leaves what has been undone there to be made again', () => {
    const { s, shots } = start();
    const step = s.openStep();
    s.commit(joins('a'), { into: step });
    mute(s, shots[0].id, 0.5);
    s.undo();
    s.commit(joins('b'), { into: step });
    expect(s.canRedo).toBe(true);
    s.redo();
    expect([files(s), seen(s, shots[0])]).toEqual([['a', 'b'], 0.5]);
    s.undo();
    s.undo();
    expect(files(s)).toEqual([]);
  });

  it('is not written any more once it has been taken back, and goes on once it is made again', () => {
    const { s, shots } = start();
    mute(s, shots[0].id, 0.5);
    const step = s.openStep();
    s.commit(joins('a'), { into: step });
    s.undo();
    expect(s.takenBack(step)).toBe(true);
    s.commit(joins('b'), { into: step });
    s.commit(joins('b'), { into: step, last: true });
    expect([files(s), seen(s, shots[0])]).toEqual([[], 0.5]);
    s.redo();
    expect(s.takenBack(step)).toBe(false);
    s.commit(joins('b'), { into: step });
    expect(files(s)).toEqual(['a', 'b']);
    s.undo();
    expect([files(s), seen(s, shots[0])]).toEqual([[], 0.5]);
    // A new edit after that: it cannot be made again, and stays taken back.
    s.undo();
    mute(s, shots[1].id, 0.2);
    expect(s.takenBack(step)).toBe(true);
  });

  it('is the last step from where something went by what the project is', () => {
    const { s, shots, v1 } = start();
    const step = s.openStep();
    s.commit(joins('a'), { into: step });
    s.commit([{ op: 'removeClip', id: shots[2].id }]);
    const without = s.get();
    const clip = makeClip('video', v1, { assetId: 'a', start: 200, duration: 60 });
    s.commit([{ op: 'addClip', clip }], { into: step, last: true });
    // What comes after it is a step of its own, also where it is meant to go on with a gesture.
    mute(s, shots[0].id, 0.5, true);
    expect(s.undoManager.undoStack).toHaveLength(3);
    s.undo();
    s.undo();
    expect(s.get().clips).toEqual(without.clips);
    expect(files(s)).toEqual([]);
    s.undo();
    expect(Object.keys(s.get().clips).sort()).toEqual(shots.map((c) => c.id).sort());
    expect(s.get().clips[shots[2].id].start).toBe(200);
  });

  it('gives a clip back where it was when the frame rate was changed while it was open', () => {
    const { s, shots, v1 } = start();
    const step = s.openStep();
    s.commit(joins('a'), { into: step });
    s.commit(changeFrameRate(s.root(), 60, 1));
    const doubled = s.get();
    expect(doubled.clips[shots[1].id].start).toBe(200);
    s.commit(joins('b'), { into: step });
    s.commit(
      [
        {
          op: 'addClip',
          clip: makeClip('video', v1, { assetId: 'a', start: 600, duration: 60 }),
        },
        { op: 'updateClip', id: shots[1].id, patch: { start: 201, duration: 199 } },
      ],
      { into: step, last: true },
    );
    expect(s.undoManager.undoStack).toHaveLength(2);
    s.undo();
    expect(s.get().clips).toEqual(doubled.clips);
    expect(files(s)).toEqual([]);
    s.undo();
    expect(s.get().clips[shots[1].id]).toMatchObject({ start: 100, duration: 100 });
  });

  it('goes on in a new step when it has frames of another rate in it', () => {
    const { s, v1 } = start();
    const step = s.openStep();
    const title = (start: number): Edit[] => [
      { op: 'addClip', clip: makeClip('text', v1, { start, duration: 30 }) },
    ];
    s.commit(title(300), { into: step, last: true });
    s.commit(changeFrameRate(s.root(), 60, 1));
    s.commit(title(700), { into: step, last: true });
    s.commit(joins('a'), { into: step });
    expect(s.undoManager.undoStack).toHaveLength(3);
    s.undo();
    expect(files(s)).toEqual([]);
    expect(Object.values(s.get().clips).map((c) => c.start)).toContain(600);
    s.undo();
    s.undo();
    expect(Object.values(s.get().clips).map((c) => c.start)).toEqual([0, 100, 200]);
  });

  it('is nobody else’s, whatever they do meanwhile', () => {
    const { s, shots } = start();
    const other = new ProjectStore();
    connect(s.doc, other.doc);
    const step = s.openStep();
    s.commit(joins('a'), { into: step });
    mute(other, shots[0].id, 0.3);
    s.commit(joins('b'), { into: step });
    other.commit([{ op: 'removeAsset', id: 'a' }]);
    s.commit(joins('c'), { into: step });
    expect(files(other)).toEqual(['b', 'c']);
    expect(s.undoManager.undoStack).toHaveLength(1);
    s.undo();
    expect([files(s), seen(s, shots[0])]).toEqual([[], 0.3]);
  });

  it('shows whoever watches the history the steps in their order', () => {
    const { s, shots } = start();
    const step = s.openStep();
    s.commit(joins('a'), { into: step });
    mute(s, shots[0].id, 0.5);
    const top = s.undoManager.undoStack.at(-1);
    const tops: unknown[] = [];
    s.subscribe(() => tops.push(s.undoManager.undoStack.at(-1)));
    s.subscribeUndo(() => tops.push(s.undoManager.undoStack.at(-1)));
    s.commit(joins('b'), { into: step });
    expect(tops.length).toBeGreaterThan(0);
    expect(tops.every((t) => t === top)).toBe(true);
    expect(s.undoManager.undoStack.at(-1)).toBe(top);
  });

  it('brings comments back with it that its last edit moved', () => {
    const { s, shots } = start();
    const review = new ReviewStore();
    const mover = new CommentMover(s, review);
    review.add({
      authorId: 'u',
      authorName: 'Ana',
      authorColor: '#fff',
      frame: 150,
      text: 'x',
      x: null,
      y: null,
    });
    const step = s.openStep();
    s.commit(joins('a'), { into: step });
    mute(s, shots[1].id, 0.5);
    mover.commit(rippleDelete(s.get(), [shots[0].id]).edits, {
      into: step,
      last: true,
      follow: (frame) => frame - 100,
    });
    expect(review.get()[0].frame).toBe(50);
    s.undo();
    expect(review.get()[0].frame).toBe(150);
    expect([files(s), seen(s, shots[1])]).toEqual([[], 0.5]);
  });

  it('gives back exactly what there was, in any order of edits, undos and files', () => {
    interface Made {
      /** What was on the timeline without it. */
      clips: Project['clips'];
      files: string[];
      open?: number;
    }
    for (let seed = 1; seed <= 200; seed++) {
      const rnd = random(seed);
      const pick = (n: number): number => Math.floor(rnd() * n);
      const { s, shots } = start();
      const opens = [s.openStep(), s.openStep(), s.openStep()];
      const laid = new Set<number>();
      const history: Made[] = [];
      let undone: Made[] = [];
      const takeBack = (): void => {
        const step = history.pop()!;
        s.undo();
        undone.push(step);
        expect(s.get().clips, `seed ${seed}, back to ${history.length}`).toEqual(step.clips);
      };
      for (let i = 0; i < 30; i++) {
        const { clips } = s.get();
        const what = pick(6);
        if (what === 0 && history.length) takeBack();
        else if (what === 1 && undone.length) {
          history.push(undone.pop()!);
          s.redo();
        } else if (what <= 3) {
          const open = pick(opens.length);
          const step = opens[open];
          const at = history.findIndex((h) => h.open === open);
          const back = s.takenBack(step);
          expect(back, `seed ${seed}, move ${i}`).toBe(step.begun && at < 0);
          // Its clips are laid down once, at the end.
          const last = !back && !laid.has(open) && rnd() < 0.3;
          if (last) laid.add(open);
          const edits = joins(`f${i}`);
          if (last) edits.push({ op: 'updateClip', id: shots[pick(3)].id, patch: { opacity: rnd() } });
          s.commit(edits, { into: step, last });
          if (back) continue;
          const entry = at < 0 ? { clips, files: [], open } : history[at];
          entry.files.push(`f${i}`);
          if (last) {
            entry.clips = clips;
            if (at >= 0) history.splice(at, 1);
          }
          if (last || at < 0) {
            history.push(entry);
            undone = [];
          }
        } else {
          mute(s, shots[pick(3)].id, rnd());
          history.push({ clips, files: [] });
          undone = [];
        }
        expect(files(s), `seed ${seed}, move ${i}`).toEqual(history.flatMap((h) => h.files).sort());
        expect(s.undoManager.undoStack).toHaveLength(history.length);
        expect(s.undoManager.redoStack).toHaveLength(undone.length);
      }
      while (history.length) takeBack();
      expect(files(s)).toEqual([]);
    }
  });
});
