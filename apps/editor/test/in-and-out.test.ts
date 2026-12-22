/**
 * Going into a compound clip and back out, on every frame of the clip: at whole and at fractional
 * frame rates, with the clip trimmed at both ends and moved, and with its picture sped up. Going
 * in lands on the frame of the inside that the clip was showing, which is a frame the inside has;
 * coming out lands on the frame that was left, the first and the last one included.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  MAIN,
  clipEnd,
  framesToSeconds,
  innerFrameAt,
  secondsToFrame,
  sequenceSpan,
  type Clip,
  type Edit,
  type ID,
  type ProjectStore,
} from '@tandem/core';
import { enterSequence, leaveSequence } from '../src/state/sequences';
import { useUI } from '../src/state/ui';
import { setTimelineWidth } from '../src/state/view';
import { deck, hostOf, staged } from './compound-stage';

const ui = () => useUI.getState();
const reset = () =>
  ui().set({ seqPath: [], selection: [], selectedTransition: null, preview: null, ppf: 4, scrollX: 0 });

beforeEach(() => {
  setTimelineWidth(800);
  reset();
});
afterEach(reset);

const RATES: [string, number, number][] = [
  ['30', 30, 1],
  ['29.97', 30000, 1001],
  ['23.976', 24000, 1001],
  ['25', 25, 1],
  ['59.94', 60000, 1001],
];

/** The staged project at a rate, with its compound clip cut by `head` and `tail` frames and moved by `by`. */
function trimmed(
  fpsNum: number,
  fpsDen: number,
  head: number,
  tail: number,
  by: number,
): { store: ProjectStore; seq: ID; pic: ID; snd: ID } {
  const made = staged();
  const { store, pic, snd } = made;
  if (fpsNum !== 30 || fpsDen !== 1) store.commit([{ op: 'settings', patch: { fpsNum, fpsDen } }]);
  const p = store.root();
  const edits: Edit[] = [pic, snd].map((id) => {
    const c = p.clips[id];
    return {
      op: 'updateClip',
      id,
      patch: {
        start: c.start + head + by,
        duration: c.duration - head - tail,
        sourceIn: c.sourceIn + framesToSeconds(head, p.settings),
      },
    };
  });
  store.commit(edits);
  return made;
}

describe('going in and coming out, frame by frame', () => {
  for (const [rate, num, den] of RATES) {
    for (const [head, tail, by] of [
      [0, 0, 0],
      [7, 5, 0],
      [7, 5, 31],
      [1, 1, -3],
    ]) {
      it(`lands on the frame that was showing and comes back to the frame that was left (${rate}, cut ${head} and ${tail}, moved ${by})`, () => {
        const { store, seq, pic } = trimmed(num, den, head, tail, by);
        const root = store.root();
        const clip: Clip = root.clips[pic];
        const span = sequenceSpan(root, seq)!;
        const n0 = secondsToFrame(clip.sourceIn, root.settings);
        expect(clip.duration).toBeGreaterThan(20);
        const wrong: string[] = [];
        for (let f = clip.start; f < clipEnd(clip); f++) {
          const host = hostOf(store, deck(f));
          expect(enterSequence(host, seq, pic)).toBe(true);
          const inner = host.player.frame;
          const shown = innerFrameAt(clip, f - clip.start, root);
          if (inner !== shown) wrong.push(`in at ${f}: ${inner}, the clip shows ${shown}`);
          if (inner !== n0 + (f - clip.start))
            wrong.push(`in at ${f}: ${inner}, not ${n0 + (f - clip.start)}`);
          if (inner < span.start || inner >= span.end)
            wrong.push(`in at ${f}: ${inner} is not a frame of the inside`);
          expect(leaveSequence(host)).toBe(true);
          if (host.player.frame !== f) wrong.push(`out from ${inner}: ${host.player.frame}, not ${f}`);
          expect(store.looking()).toBe(MAIN);
        }
        expect(wrong).toEqual([]);
      });
    }

    it(`goes to where the contents begin from the frame before the clip and from the frame after it (${rate})`, () => {
      const { store, seq, pic } = trimmed(num, den, 7, 5, 31);
      const root = store.root();
      const clip = root.clips[pic];
      const span = sequenceSpan(root, seq)!;
      for (const f of [clip.start - 1, clipEnd(clip), 0]) {
        const host = hostOf(store, deck(f));
        enterSequence(host, seq, pic);
        expect(host.player.frame, `from ${f}`).toBe(span.start);
        // Nothing was moved inside: the frame is one the clip does not show, so the way back
        // leads to where the playhead stood.
        leaveSequence(host);
        expect(host.player.frame, `back to ${f}`).toBe(f);
      }
    });

    it(`comes back to the clip from a frame inside that the playhead was moved to (${rate})`, () => {
      const { store, seq, pic } = trimmed(num, den, 7, 5, 31);
      const root = store.root();
      const clip = root.clips[pic];
      const n0 = secondsToFrame(clip.sourceIn, root.settings);
      const host = hostOf(store, deck(clip.start + 3));
      enterSequence(host, seq, pic);
      // The first and the last frame the clip shows, then the frames either side of them, which
      // the clip was cut short of.
      for (const [inner, out] of [
        [n0, clip.start],
        [n0 + clip.duration - 1, clipEnd(clip) - 1],
        [n0 - 1, clip.start + 3],
        [n0 + clip.duration, clip.start + 3],
      ]) {
        host.player.seek(inner);
        leaveSequence(host);
        expect(host.player.frame, `out from ${inner}`).toBe(out);
        host.player.seek(clip.start + 3);
        enterSequence(host, seq, pic);
      }
    });

    it(`goes by the clip’s own clock on every frame of a picture that plays at twice the speed (${rate})`, () => {
      const { store, seq, pic } = trimmed(num, den, 0, 0, 0);
      const before = store.root().clips[pic];
      store.commit([
        { op: 'updateClip', id: pic, patch: { speed: 2, duration: Math.floor(before.duration / 2) } },
      ]);
      const root = store.root();
      const clip = root.clips[pic];
      const span = sequenceSpan(root, seq)!;
      for (let f = clip.start; f < clipEnd(clip); f++) {
        const host = hostOf(store, deck(f));
        enterSequence(host, seq, pic);
        expect(host.player.frame, `in at ${f}`).toBe(innerFrameAt(clip, f - clip.start, root));
        expect(host.player.frame).toBeGreaterThanOrEqual(span.start);
        expect(host.player.frame).toBeLessThan(span.end);
        leaveSequence(host);
        expect(host.player.frame, `back at ${f}`).toBe(f);
      }
    });
  }

  it('comes back to where the playhead stood when the clip was deleted while its inside was open', () => {
    const { store, seq, pic, snd } = trimmed(30000, 1001, 7, 5, 31);
    const clip = store.root().clips[pic];
    const host = hostOf(store, deck(clip.start + 9));
    enterSequence(host, seq, pic);
    const inner = host.player.frame;
    // Someone else removes the clip from the main timeline; the compound clip stays in the library.
    store.look(MAIN);
    store.commit([
      { op: 'removeClip', id: pic },
      { op: 'removeClip', id: snd },
    ]);
    store.look(seq);
    host.player.seek(inner + 4);
    leaveSequence(host);
    expect(host.player.frame).toBe(clip.start + 9);
    expect(ui().selection).toEqual([]);
    expect(ui().seqPath).toEqual([]);
  });
});
