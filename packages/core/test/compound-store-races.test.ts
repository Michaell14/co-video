import { describe, expect, it } from 'vitest';
import {
  type ProjectStore,
  changeFrameRate,
  deleteClips,
  deleteSequence,
  everyClip,
  makeClip,
  makeCompound,
  placeClips,
  secondsToFrame,
  sequenceSpan,
  slipClips,
  splitClips,
  takeApart,
  tracksOf,
  trimClips,
  viewOf,
} from '../src';
import type { Clip, ID } from '../src';
import {
  type Names,
  NOTHING_LEFT,
  ORDERS,
  TAKEN,
  andThen,
  drawn,
  half,
  make,
  pair,
  repair,
} from './compound-peers-helpers';
import { type Held, NOW, done, held } from './compound-store-helpers';
import { agree, fork, open, race, sync } from './store-sequences-helpers';

/**
 * What `drawn` says, whichever tracks the clips are on: for each sequence its pictures and its
 * sounds. Of two clips on the same frames the one with the greater id gives way to another track,
 * and ids are made up.
 */
function onFrames(s: ProjectStore, names: Names): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [name, rows] of Object.entries(drawn(s, names))) {
    for (const row of rows) {
      const [, letter, clips] = /^([VA])\d+: ?(.*)$/.exec(row) ?? [null, 'hidden', row];
      const key = `${name} ${letter}`;
      out[key] = [...(out[key] ?? []), ...clips.split(', ').filter(Boolean)].sort();
    }
  }
  return out;
}

/** The project the two of them start from, with the compound clip X of the clips on V1 and their sound. */
function withX(first: number, second: number) {
  const { a, b, names } = pair(first, second);
  const x = make(a, ['v1a', 'v1b'], 'X', names, false);
  sync(a, b);
  return { a, b, names, x: x.seq, pic: half(a, x.created, 'video'), snd: half(a, x.created, 'audio') };
}

describe('two people at the same moment, one taking a compound clip apart and one splitting it', () => {
  const inside = { 'X V': ['v1a 0-30', 'v1b 30-60'], 'X A': ['a1a 0-30', 'a1b 30-60'] };
  /** The timeline with the clips `V` and `A` on it beside the one that is not part of this. */
  const main = (V: string[], A: string[]) => ({
    'main V': [...V, 'v2a 100-130'].sort(),
    'main A': A,
    ...inside,
  });
  const start = main(['X.pic 0-60 @0'], ['X.snd 0-60 @0']);
  const copies = main(["v1a' 0-30", "v1b' 30-60"], ["a1a' 0-30", "a1b' 30-60"]);

  for (const [first, second] of ORDERS) {
    for (const by of ['picture', 'sound'] as const) {
      for (const at of [20, 30]) {
        const who = `(taken apart by its ${by}, split at ${at}, client ids ${first} and ${second})`;
        const piece = [`X.pic ${at}-60 @${at}`, `X.snd ${at}-60 @${at}`];
        // The copies, and beside them the piece after the cut.
        const both = main(
          ["v1a' 0-30", "v1b' 30-60", piece[0]].sort(),
          ["a1a' 0-30", "a1b' 30-60", piece[1]].sort(),
        );
        // The compound clip as it was, whole, and beside it the piece after the cut.
        const whole = main(['X.pic 0-60 @0', piece[0]], ['X.snd 0-60 @0', piece[1]]);

        /** One takes X apart, the other splits it, and all hear of both in either order. */
        const raced = () => {
          const { a, b, names, pic, snd } = withX(first, second);
          expect(onFrames(a, names)).toEqual(start);
          const all = race(
            a,
            b,
            (s) => s.commit(done(takeApart(s.get(), by === 'picture' ? pic : snd)).edits),
            (s) => s.commit(splitClips(s.get(), [pic, snd], at).edits),
          );
          agree(...all);
          // The clip that was split is gone, and with it its first piece. The second is a clip of
          // its own that the other has never seen, so it is still there: nothing of the work of
          // either is lost, and what is after the cut shows twice.
          expect(onFrames(a, names)).toEqual(both);
          // It is a whole compound clip still, its picture and its sound linked to one another.
          const pieces = everyClip(a.root()).filter((c) => c.seqId !== null);
          expect(pieces).toHaveLength(2);
          expect(pieces[0].linkId).not.toBeNull();
          expect(pieces[0].linkId).toBe(pieces[1].linkId);
          // It has the frames of the copies, and one of each two gives way. What gives way depends
          // on the ids; that everything is there, and nothing twice on a track, does not.
          expect(repair(all, a, b)).toBeGreaterThan(0);
          expect(onFrames(b, names)).toEqual(both);
          const late = fork(b, 904);
          all.push(late);
          agree(...all);
          return { a, b, names, all };
        };

        it(`leaves the copies and the piece after the cut; the first takes it back, then the other ${who}`, () => {
          const { a, b, names, all } = raced();
          const made = held(a);
          // The compound clip is back as the one who took it apart knew it, whole.
          expect(andThen(all, a, b, () => a.undo())).toEqual(TAKEN);
          expect(onFrames(b, names)).toEqual(whole);
          expect(andThen(all, a, b, () => a.redo())).toEqual(TAKEN);
          expect(held(b)).toEqual(made);
          expect(andThen(all, a, b, () => a.undo())).toEqual(TAKEN);
          const undone = held(a);
          // The other takes the split back too: the compound clip alone, as before all this.
          expect(andThen(all, a, b, () => b.undo())).toEqual(TAKEN);
          expect(onFrames(a, names)).toEqual(start);
          expect(andThen(all, a, b, () => b.redo())).toEqual(TAKEN);
          expect(held(a)).toEqual(undone);
          expect(andThen(all, a, b, () => a.redo())).toEqual(TAKEN);
          expect(held(b)).toEqual(made);
        });

        it(`leaves the copies and the piece after the cut; the other takes it back, then the first ${who}`, () => {
          const { a, b, names, all } = raced();
          const made = held(a);
          // The split is gone, and what was split stays taken apart.
          expect(andThen(all, a, b, () => b.undo())).toEqual(TAKEN);
          expect(onFrames(a, names)).toEqual(copies);
          expect(andThen(all, a, b, () => b.redo())).toEqual(TAKEN);
          expect(held(a)).toEqual(made);
          expect(andThen(all, a, b, () => b.undo())).toEqual(TAKEN);
          const undone = held(a);
          expect(andThen(all, a, b, () => a.undo())).toEqual(TAKEN);
          expect(onFrames(b, names)).toEqual(start);
          expect(andThen(all, a, b, () => a.redo())).toEqual(TAKEN);
          expect(held(b)).toEqual(undone);
          expect(andThen(all, a, b, () => b.redo())).toEqual(TAKEN);
          expect(held(a)).toEqual(made);
        });
      }
    }

    it(`goes by the rule there is for any clip that one deletes while the other splits it (client ids ${first} and ${second})`, () => {
      const { a, b, names } = pair(first, second);
      const all = race(
        a,
        b,
        (s) => s.commit(deleteClips(s.get(), ['v1a', 'a1a'])),
        (s) => s.commit(splitClips(s.get(), ['v1a', 'a1a'], 20).edits),
      );
      agree(...all);
      const rest = { V: ['v1b 30-60', 'v2a 100-130'], A: ['a1b 30-60'] };
      expect(onFrames(a, names)).toEqual({
        'main V': ["v1a' 20-30", ...rest.V],
        'main A': ["a1a' 20-30", ...rest.A],
      });
      expect(repair(all, a, b)).toBe(0);
      expect(andThen(all, a, b, () => a.undo())).toEqual(TAKEN);
      expect(onFrames(b, names)).toEqual({
        'main V': ['v1a 0-30', "v1a' 20-30", ...rest.V],
        'main A': ['a1a 0-30', "a1a' 20-30", ...rest.A],
      });
      expect(andThen(all, a, b, () => b.undo())).toEqual(TAKEN);
      expect(onFrames(a, names)).toEqual({
        'main V': ['v1a 0-30', ...rest.V],
        'main A': ['a1a 0-30', ...rest.A],
      });
    });
  }
});

describe('two people at the same moment, one taking a compound clip apart and one doing something else to it', () => {
  const inside = { 'X V': ['v1a 0-30', 'v1b 30-60'], 'X A': ['a1a 0-30', 'a1b 30-60'] };
  const start = { 'main V': ['X.pic 0-60 @0', 'v2a 100-130'], 'main A': ['X.snd 0-60 @0'], ...inside };
  const copies = {
    'main V': ["v1a' 0-30", "v1b' 30-60", 'v2a 100-130'],
    'main A': ["a1a' 0-30", "a1b' 30-60"],
    ...inside,
  };
  const works: Record<string, (s: ProjectStore, pic: ID, snd: ID) => void> = {
    'trimming it at its head': (s, pic, snd) => s.commit(trimClips(s.get(), [pic, snd], 'start', 10)),
    'trimming it at its end': (s, pic, snd) => s.commit(trimClips(s.get(), [pic, snd], 'end', -10)),
    'moving its picture to another track': (s, pic) =>
      s.commit(placeClips(s.get(), [{ id: pic, start: 0, trackId: tracksOf(s.get()).video[1].id }])),
    'moving it to another place': (s, pic, snd) =>
      s.commit(
        placeClips(
          s.get(),
          [pic, snd].map((id) => ({ id, start: 200, trackId: s.get().clips[id].trackId })),
        ),
      ),
    'deleting it': (s, pic, snd) => s.commit(deleteClips(s.get(), [pic, snd])),
  };

  for (const [first, second] of ORDERS) {
    for (const [what, work] of Object.entries(works)) {
      for (const takesBackFirst of ['a', 'b'] as const) {
        const who = `(client ids ${first} and ${second}, ${takesBackFirst === 'a' ? 'the one who took it apart' : 'the other'} takes back first)`;
        it(`leaves the copies and nothing else: ${what} ${who}`, () => {
          const { a, b, names, pic, snd } = withX(first, second);
          const all = race(
            a,
            b,
            (s) => s.commit(done(takeApart(s.get(), pic)).edits),
            (s) => work(s, pic, snd),
          );
          agree(...all);
          expect(repair(all, a, b)).toBe(0);
          expect(onFrames(b, names)).toEqual(copies);
          const made = held(a);
          // What the other did was done to a clip that is gone, so there is nothing of it to take
          // back, while it is gone and when it is there again as the first one knew it. A clip that
          // was deleted comes back, also beside its copies.
          const deleted = what === 'deleting it';
          const beside = deleted && takesBackFirst === 'b';
          if (takesBackFirst === 'b') {
            expect(andThen(all, a, b, () => b.undo())).toEqual(deleted ? TAKEN : NOTHING_LEFT);
            const both = {
              ...inside,
              'main V': [...copies['main V'], 'X.pic 0-60 @0'].sort(),
              'main A': [...copies['main A'], 'X.snd 0-60 @0'].sort(),
            };
            expect(onFrames(a, names)).toEqual(deleted ? both : copies);
          }
          expect(andThen(all, a, b, () => a.undo())).toEqual(TAKEN);
          expect(onFrames(b, names)).toEqual(start);
          if (takesBackFirst === 'a') {
            expect(andThen(all, a, b, () => b.undo())).toEqual(NOTHING_LEFT);
            expect(onFrames(a, names)).toEqual(start);
          }
          expect(andThen(all, a, b, () => a.redo())).toEqual(TAKEN);
          if (beside) expect(andThen(all, a, b, () => b.redo())).toEqual(TAKEN);
          expect(held(b)).toEqual(made);
        });
      }
    }
  }
});

describe('taking back what was done to a compound clip after someone else has changed the frame rate', () => {
  /** Every compound clip begins on a frame that its sequence covers, and ends no more than one past them. */
  function onContents({ project }: Held): void {
    for (const c of everyClip(project)) {
      const span = c.seqId ? sequenceSpan(project, c.seqId) : null;
      if (!span) continue;
      const at = Math.round((c.sourceIn * project.settings.fpsNum) / project.settings.fpsDen);
      expect(at, c.id).toBeGreaterThanOrEqual(span.start);
      expect(at, c.id).toBeLessThan(span.end);
      expect(at + c.duration, c.id).toBeLessThanOrEqual(span.end + 1);
    }
  }

  /**
   * The project of the two at 24 frames a second, where X was trimmed by two frames at its head at
   * 30: it begins on frame 2 of its sequence at either rate, by a time that is a frame of neither
   * once a frame of 24 is added to it.
   */
  function trimmedAt24(first: number, second: number) {
    const made = withX(first, second);
    const { a, b, pic, snd } = made;
    a.commit(trimClips(a.get(), [pic, snd], 'start', 2), { undoable: false });
    a.commit(changeFrameRate(a.get(), 24, 1), { undoable: false });
    sync(a, b);
    const all = [a, b, fork(a, 901), fork(a, 902)];
    agree(...all);
    return { ...made, all };
  }

  for (const [first, second] of ORDERS) {
    const who = `(client ids ${first} and ${second})`;

    it(`puts a trim of its head back whole, also where the change of rate has moved where it begins ${who}`, () => {
      const { a, b, names, all, pic, snd } = trimmedAt24(first, second);
      expect(drawn(a, names).main).toEqual([
        'V1: X.pic 2-48 @2',
        'V2: v2a 80-104',
        'A1: X.snd 2-48 @2',
        'A2:',
      ]);
      // What the change of rate comes to where the head was never trimmed.
      const alone = fork(a, 50);
      alone.commit(changeFrameRate(alone.get(), 30, 1));

      andThen(all, a, b, () => a.commit(trimClips(a.get(), [pic, snd], 'start', 5)));
      expect(drawn(b, names).main[0]).toBe('V1: X.pic 7-48 @7');
      const seconds = a.root().clips[pic].sourceIn;
      andThen(all, a, b, () => b.commit(changeFrameRate(b.get(), 30, 1)));
      // The clip inside was cut on frame 7 at 24, which is frame 9 at 30. The seconds it was
      // trimmed to read as frame 8 there, and the change of rate has set them to that cut.
      expect(drawn(a, names).main[0]).toBe('V1: X.pic 9-60 @9');
      expect(a.root().clips[pic].sourceIn).not.toBe(seconds);
      const trimmed = held(a);
      onContents(trimmed);

      // Taken back, both ends of the picture and where it begins in its sequence come back
      // together: it does not play the frames from 9 on where those from 3 on were.
      expect(andThen(all, a, b, () => a.undo())).toEqual(TAKEN);
      expect(drawn(b, names).main).toEqual([
        'V1: X.pic 3-60 @3',
        'V2: v2a 100-130',
        'A1: X.snd 3-60 @3',
        'A2:',
      ]);
      expect(held(b)).toEqual(held(alone));
      onContents(held(b));
      all.push(fork(b, 904));
      expect(andThen(all, a, b, () => a.redo())).toEqual(TAKEN);
      expect(held(b)).toEqual(trimmed);
      expect(andThen(all, a, b, () => a.undo())).toEqual(TAKEN);
      expect(held(b)).toEqual(held(alone));
      // And the other can take the change of rate back after that.
      expect(andThen(all, a, b, () => b.undo())).toEqual(TAKEN);
      expect(a.root().settings.fpsNum).toBe(24);
      onContents(held(a));
    });

    it(`puts a slip back to the frame its contents were rounded to ${who}`, () => {
      const { a, b, names, all, pic, snd } = trimmedAt24(first, second);
      a.commit(trimClips(a.get(), [pic, snd], 'end', -8), { undoable: false });
      sync(...all);
      const alone = fork(a, 50);
      alone.commit(changeFrameRate(alone.get(), 30, 1));
      andThen(all, a, b, () => a.commit(slipClips(a.get(), [pic, snd], 4)));
      expect(drawn(a, names).main[0]).toBe('V1: X.pic 2-40 @6');
      andThen(all, a, b, () => b.commit(changeFrameRate(b.get(), 30, 1)));
      const slipped = held(a);
      expect(drawn(a, names).main[0]).toBe('V1: X.pic 3-50 @8');
      expect(andThen(all, a, b, () => a.undo())).toEqual(TAKEN);
      expect(drawn(b, names).main[0]).toBe('V1: X.pic 3-50 @3');
      expect(held(b)).toEqual(held(alone));
      expect(andThen(all, a, b, () => a.redo())).toEqual(TAKEN);
      expect(held(b)).toEqual(slipped);
    });

    it(`leaves alone where the other has slipped it to since, when the change of rate had not to move that ${who}`, () => {
      const { a, b, names, pic, snd } = withX(first, second);
      a.commit(trimClips(a.get(), [pic, snd], 'end', -20), { undoable: false });
      sync(a, b);
      const all = [a, b, fork(a, 901)];
      andThen(all, a, b, () => a.commit(slipClips(a.get(), [pic, snd], 10)));
      const seconds = a.root().clips[pic].sourceIn;
      andThen(all, a, b, () => b.commit(changeFrameRate(b.get(), 24, 1)));
      expect(a.root().clips[pic].sourceIn).toBe(seconds);
      expect(drawn(a, names).main[0]).toBe('V1: X.pic 0-32 @8');
      // A frame or two earlier, where a change of rate can put it to hold it to its contents.
      andThen(all, a, b, () => b.commit(slipClips(b.get(), [pic, snd], -2)));
      const slipped = held(a);
      expect(drawn(a, names).main[0]).toBe('V1: X.pic 0-32 @6');
      expect(andThen(all, a, b, () => a.undo())).toEqual(NOTHING_LEFT);
      expect(held(b)).toEqual(slipped);
    });

    it(`leaves alone how much shorter the other has made it since ${who}`, () => {
      const { a, b, names, all, pic, snd } = trimmedAt24(first, second);
      andThen(all, a, b, () => a.commit(trimClips(a.get(), [pic, snd], 'end', -8)));
      andThen(all, a, b, () => b.commit(changeFrameRate(b.get(), 30, 1)));
      expect(drawn(a, names).main[0]).toBe('V1: X.pic 3-50 @3');
      andThen(all, a, b, () => b.commit(trimClips(b.get(), [pic, snd], 'end', -4)));
      const shorter = held(a);
      expect(andThen(all, a, b, () => a.undo())).toEqual(NOTHING_LEFT);
      expect(held(b)).toEqual(shorter);
    });

    it(`leaves alone what the other has slipped or trimmed since at the new rate ${who}`, () => {
      const { a, b, names, all, pic, snd } = trimmedAt24(first, second);
      a.commit(trimClips(a.get(), [pic, snd], 'end', -8), { undoable: false });
      sync(...all);
      andThen(all, a, b, () => a.commit(trimClips(a.get(), [pic, snd], 'start', 5)));
      andThen(all, a, b, () => b.commit(changeFrameRate(b.get(), 30, 1)));
      expect(drawn(a, names).main[0]).toBe('V1: X.pic 9-50 @9');
      // One frame earlier in its sequence: as little as a change of rate can have moved it.
      andThen(all, a, b, () => b.commit(slipClips(b.get(), [pic, snd], -1)));
      expect(drawn(a, names).main[0]).toBe('V1: X.pic 9-50 @8');
      expect(andThen(all, a, b, () => a.undo())).toEqual(TAKEN);
      expect(drawn(b, names).main[0]).toBe('V1: X.pic 3-50 @8');
      onContents(held(b));
    });
  }

  type Rate = [number, number];
  /** What one of them does to a compound clip: at its head, at its end, in its sequence, or on its track. */
  const WORKS = {
    head: (s: ProjectStore, id: ID, by: number) => s.commit(trimClips(s.get(), [id], 'start', by)),
    end: (s: ProjectStore, id: ID, by: number) => s.commit(trimClips(s.get(), [id], 'end', by)),
    slip: (s: ProjectStore, id: ID, by: number) => s.commit(slipClips(s.get(), [id], by)),
    move: (s: ProjectStore, id: ID, by: number) => {
      const { start, trackId } = s.get().clips[id];
      s.commit(placeClips(s.get(), [{ id, start: start + by, trackId }]));
    },
  };
  /** Two people with one compound clip, on frame `start`, of `length` frames from frame `first` on, at `rate`. */
  function oneClip(rate: Rate, first: number, length: number, start = 101) {
    const a = open(10);
    a.initIfEmpty({ fpsNum: rate[0], fpsDen: rate[1] });
    const track = tracksOf(a.get()).video[0].id;
    a.commit([
      { op: 'addClip', clip: makeClip('video', track, { id: 'in', start: first, duration: length }) },
    ]);
    const x = done(makeCompound(a.get(), ['in'], { now: NOW }));
    a.commit(x.edits);
    const [id] = x.created;
    a.commit(placeClips(a.get(), [{ id, start, trackId: track }]));
    return { a, id, seq: x.seq };
  }
  /** The frames a clip is on, and the frame of its sequence it begins on. */
  const placeOf = (s: ProjectStore, id: ID) => {
    const { start, duration, sourceIn } = s.root().clips[id];
    return { start, duration, begins: secondsToFrame(sourceIn, s.root().settings) };
  };

  it('leaves a head alone that the other has trimmed since, where the clip still ends one frame past its contents', () => {
    // A change of rate can leave a clip ending there, and so does whoever trims such a one at its
    // head. Where it begins is then the other one's, however near it is to what the change made.
    for (const { rates, first, length, before, work, by, rated, trimmed } of [
      {
        rates: [
          [24, 1],
          [25, 1],
        ] as [Rate, Rate],
        first: 0,
        length: 31,
        before: [1, 0],
        work: 'head' as const,
        by: 5,
        rated: { start: 111, duration: 27, begins: 6 },
        trimmed: { start: 110, duration: 28, begins: 5 },
      },
      {
        rates: [
          [24, 1],
          [25, 1],
        ] as [Rate, Rate],
        first: 4,
        length: 31,
        before: [3, -5],
        work: 'slip' as const,
        by: 5,
        rated: { start: 108, duration: 24, begins: 13 },
        trimmed: { start: 107, duration: 25, begins: 12 },
      },
    ]) {
      const [from, to] = rates;
      const { a, id, seq } = oneClip(from, first, length);
      WORKS.head(a, id, before[0]);
      if (before[1]) WORKS.end(a, id, before[1]);
      a.undoManager.clear();
      const b = fork(a, 20);
      WORKS[work](a, id, by);
      sync(a, b);
      b.commit(changeFrameRate(b.get(), ...to));
      expect(placeOf(b, id)).toEqual(rated);
      expect(rated.begins + rated.duration).toBe(sequenceSpan(b.root(), seq)!.end + 1);
      WORKS.head(b, id, -1);
      expect(placeOf(b, id)).toEqual(trimmed);
      sync(a, b);
      const left = held(b);
      expect(a.undo(), work).toEqual(NOTHING_LEFT);
      sync(a, b);
      agree(a, b);
      expect(held(b), work).toEqual(left);
    }
  });

  it('leaves alone whatever the other has set since, at every pair of rates', () => {
    const RATES: Rate[] = [
      [24, 1],
      [25, 1],
      [30000, 1001],
      [30, 1],
      [60, 1],
    ];
    const names = Object.keys(WORKS) as (keyof typeof WORKS)[];
    let tried = 0;
    let kept = 0;
    for (const [i, from] of RATES.entries()) {
      for (const [j, to] of RATES.entries()) {
        if (i === j) continue;
        for (const [m, one] of names.entries()) {
          for (const [n, other] of names.entries()) {
            for (const by of [-8, -1, 2, 7]) {
              const { a, id } = oneClip(from, (i + m) % 5, 31 + 9 * n + j);
              WORKS.head(a, id, 2 + j);
              WORKS.end(a, id, -(2 + ((i + n) % 5)));
              a.undoManager.clear();
              const b = fork(a, 20);
              WORKS[one](a, id, by > 0 ? 6 : -3);
              if (!a.canUndo) continue;
              sync(a, b);
              b.commit(changeFrameRate(b.get(), ...to));
              const rated = placeOf(b, id);
              WORKS[other](b, id, by);
              sync(a, b);
              const set = placeOf(b, id);
              const worked = held(b);
              const { changed } = a.undo();
              sync(a, b);
              agree(a, b);
              const now = placeOf(b, id);
              const what = `${one}, ${from} to ${to}, ${other} by ${by}`;
              for (const key of ['start', 'duration', 'begins'] as const) {
                if (set[key] === rated[key]) continue;
                expect(now[key], `${what}: ${key}`).toBe(set[key]);
                kept++;
              }
              tried++;
              if (!changed) continue;
              a.redo();
              sync(a, b);
              expect(held(b), what).toEqual(worked);
            }
          }
        }
      }
    }
    expect(tried).toBeGreaterThan(1000);
    expect(kept).toBeGreaterThan(1000);
  });

  const NTSC: Rate = [30000, 1001];
  type Act = [keyof typeof WORKS, number] | ['rate', Rate] | ['undo' | 'redo'];
  /** Someone does something, and the frame the clip starts on, the one it ends before, and the one it begins on then. */
  type Turn = [who: 'a' | 'b', act: Act, place: [start: number, end: number, begins: number]];
  interface Session {
    rate: Rate;
    /** The first frame of the contents, how many there are, and what is cut off the clip at both ends. */
    contents: [first: number, length: number, head: number, end: number];
    /** A change of rate from before all this, which nobody takes back. */
    before?: Rate;
    turns: Turn[];
    /** Whether the last turn finds nothing left to take back. */
    nothing?: true;
    /**
     * How many frames too many the clip has at its end when each of them has what they set, as it
     * would have had without a change of rate. It keeps to its contents where this is left out.
     */
    past?: number;
  }

  const SESSIONS: Record<string, Session> = {
    'keeps where the other has moved it by a frame, and begins where it did': {
      // It was held to its contents by both changes of rate, so where it begins is no plain sum.
      rate: [24, 1],
      contents: [1, 40, 2, 0],
      before: NTSC,
      turns: [
        ['a', ['head', 7], [134, 175, 11]],
        ['b', ['rate', [60, 1]], [268, 350, 21]],
        ['b', ['move', 1], [269, 351, 21]],
        ['a', ['undo'], [269, 365, 7]],
      ],
    },
    'keeps where the other has moved it by more, and begins where it did': {
      rate: [24, 1],
      contents: [1, 32, 3, 0],
      before: [25, 1],
      turns: [
        ['a', ['head', 3], [110, 138, 7]],
        ['b', ['rate', [60, 1]], [264, 331, 16]],
        ['b', ['move', -3], [261, 328, 16]],
        ['a', ['undo'], [261, 335, 9]],
      ],
    },
    'keeps the head the other has given it, where it ended one frame past its contents before': {
      rate: [60, 1],
      contents: [1, 47, 4, 0],
      before: [30, 1],
      turns: [
        ['a', ['head', -1], [51, 74, 2]],
        ['b', ['rate', [60, 1]], [102, 148, 3]],
        ['b', ['head', -1], [101, 148, 2]],
        ['a', ['undo'], [101, 148, 2]],
      ],
      nothing: true,
    },
    'has its whole length back, though that was rounded up and the other has slipped it': {
      rate: [25, 1],
      contents: [2, 43, 2, 1],
      turns: [
        ['a', ['head', 2], [104, 142, 6]],
        ['b', ['rate', [30, 1]], [125, 170, 7]],
        ['b', ['slip', -1], [125, 170, 6]],
        ['a', ['undo'], [122, 170, 6]],
      ],
    },
    'begins where it did before it was slipped, also where the other has made it longer since': {
      rate: [25, 1],
      contents: [1, 46, 4, 0],
      turns: [
        ['a', ['slip', -4], [104, 146, 1]],
        ['b', ['rate', [30, 1]], [125, 175, 1]],
        ['b', ['end', 2], [125, 177, 1]],
        ['a', ['undo'], [125, 177, 6]],
      ],
      past: 1,
    },
    'keeps the one frame the other has slipped it by, which is none at the rate from before': {
      rate: [24, 1],
      contents: [1, 39, 2, 2],
      turns: [
        ['a', ['head', 3], [105, 137, 6]],
        ['b', ['rate', [60, 1]], [263, 343, 15]],
        ['b', ['slip', 1], [263, 343, 16]],
        ['a', ['undo'], [255, 340, 16]],
      ],
    },
    'stays on its contents when the change of rate is taken back before it is done again': {
      rate: [60, 1],
      contents: [0, 39, 1, 1],
      turns: [
        ['a', ['end', 2], [101, 139, 1]],
        ['b', ['rate', [24, 1]], [40, 56, 0]],
        ['a', ['undo'], [40, 55, 0]],
        ['b', ['undo'], [101, 139, 1]],
        ['a', ['redo'], [101, 140, 1]],
      ],
    },
    'does so with a slip, where its length comes to more than it was before that change': {
      rate: [60, 1],
      contents: [1, 41, 4, 3],
      turns: [
        ['a', ['slip', -4], [104, 138, 1]],
        ['b', ['rate', [24, 1]], [42, 55, 0]],
        ['a', ['undo'], [42, 55, 2]],
        ['b', ['undo'], [104, 138, 5]],
        ['a', ['redo'], [104, 138, 1]],
      ],
    },
    'does so with a trim of its head, and is as long as that leaves it': {
      rate: NTSC,
      contents: [0, 47, 0, 0],
      before: [60, 1],
      turns: [
        ['a', ['head', 2], [202, 294, 2]],
        ['b', ['rate', [25, 1]], [84, 123, 1]],
        ['a', ['undo'], [83, 123, 0]],
        ['b', ['undo'], [199, 294, 0]],
        ['a', ['redo'], [202, 295, 2]],
      ],
    },
    'begins where it did, where the change of rate had to begin it sooner by more than its length says': {
      rate: [30, 1],
      contents: [3, 36, 4, 0],
      before: [24, 1],
      turns: [
        ['a', ['head', -3], [80, 109, 3]],
        ['b', ['rate', [25, 1]], [83, 114, 2]],
        ['a', ['undo'], [86, 114, 5]],
      ],
    },
  };
  for (const [first, second] of ORDERS) {
    for (const [what, { rate, contents, before, turns, nothing, past = 0 }] of Object.entries(SESSIONS)) {
      it(`${what} (client ids ${first} and ${second})`, () => {
        const [from, length, head, end] = contents;
        const { a: maker, id, seq } = oneClip(rate, from, length, 100);
        if (head) WORKS.head(maker, id, head);
        if (end) WORKS.end(maker, id, -end);
        if (before) maker.commit(changeFrameRate(maker.get(), ...before));
        const people = { a: fork(maker, first), b: fork(maker, second) };
        let outcome: unknown;
        for (const [who, act, [start, stop, begins]] of turns) {
          const s = people[who];
          if (act.length === 1) outcome = s[act[0]]();
          else if (act[0] === 'rate') s.commit(changeFrameRate(s.get(), ...act[1]));
          else WORKS[act[0]](s, id, act[1]);
          sync(people.a, people.b);
          agree(people.a, people.b);
          const place = { start, duration: stop - start, begins };
          expect(placeOf(people.b, id), `${who}: ${act.join(' ')}`).toEqual(place);
        }
        expect(outcome).toEqual(nothing ? NOTHING_LEFT : TAKEN);
        const { duration, begins } = placeOf(people.a, id);
        const shown = sequenceSpan(people.a.root(), seq)!;
        expect(begins).toBeGreaterThanOrEqual(shown.start);
        const over = Math.max(0, begins + duration - (shown.end + 1));
        expect(over).toBe(past);
      });
    }

    it(`leaves a clip of a file, too, where the other has slipped it since (client ids ${first} and ${second})`, () => {
      const maker = open(1);
      maker.initIfEmpty({ fpsNum: 30, fpsDen: 1 });
      const track = tracksOf(maker.get()).video[0].id;
      maker.commit([
        {
          op: 'addClip',
          clip: makeClip('video', track, { id: 'file', start: 100, duration: 30, sourceIn: 2 }),
        },
      ]);
      const a = fork(maker, first);
      const b = fork(maker, second);
      WORKS.slip(a, 'file', 15);
      sync(a, b);
      b.commit(changeFrameRate(b.get(), 24, 1));
      WORKS.slip(b, 'file', -24);
      sync(a, b);
      expect(b.root().clips.file.sourceIn).toBeCloseTo(1.5);
      const left = held(b);
      expect(a.undo()).toEqual(NOTHING_LEFT);
      sync(a, b);
      agree(a, b);
      expect(held(b)).toEqual(left);
    });
  }

  it('does so where its contents were rounded twice, or cut shorter than it, before that', () => {
    const cases: {
      /** The rate the project was made at, the one it is worked at, and the one the other sets. */
      rates: [Rate, Rate, Rate];
      /** The frames inside: the first, how many, and how many somebody cut off their end since. */
      inside: [number, number, number];
      /** How many frames the compound clip, which is on frame 101, was trimmed by at its head. */
      cut: number;
      work: 'moved' | 'slipped' | 'trimmed there and back';
      /** Frames of its contents after its last one, or none where it shows nothing over as many. */
      tail: number;
    }[] = [
      // 31 frames from frame 2 on at 24 come to 38 at 30, and the compound clip to one more. Which
      // frame of 30 they begin on cannot be told from where they begin at 25.
      {
        rates: [
          [24, 1],
          [30, 1],
          [25, 1],
        ],
        inside: [2, 31, 0],
        cut: 0,
        work: 'moved',
        tail: -1,
      },
      // 33 frames at 25 are 79 at 60, one more than there is room for after 32 frames of contents.
      {
        rates: [
          [24, 1],
          [25, 1],
          [60, 1],
        ],
        inside: [0, 31, 0],
        cut: 0,
        work: 'trimmed there and back',
        tail: -1,
      },
      // They end on frame 36 at 60, and what that comes to at 24 reads as frame 35.
      {
        rates: [
          [60, 1],
          [60, 1],
          [24, 1],
        ],
        inside: [4, 33, 1],
        cut: 0,
        work: 'moved',
        tail: -1,
      },
      // A slip says nothing of how long the clip was when it was slipped.
      {
        rates: [
          [24, 1],
          [24, 1],
          [25, 1],
        ],
        inside: [0, 31, 1],
        cut: 2,
        work: 'slipped',
        tail: -1,
      },
      // It showed nothing over its last frames before all this, and does after.
      {
        rates: [
          [24, 1],
          [24, 1],
          [60, 1],
        ],
        inside: [0, 31, 4],
        cut: 0,
        work: 'moved',
        tail: -9,
      },
    ];
    for (const { rates, inside, cut, work, tail } of cases) {
      const [made, from, to] = rates;
      const [first, length, short] = inside;
      const what = `${work}, ${from} to ${to}`;
      const a = open(10);
      a.initIfEmpty({ fpsNum: made[0], fpsDen: made[1] });
      const track = tracksOf(a.get()).video[0].id;
      const clip = makeClip('video', track, { id: 'in', start: first, duration: length });
      a.commit([{ op: 'addClip', clip }]);
      const x = done(makeCompound(a.get(), ['in'], { now: NOW }));
      a.commit(x.edits);
      const [id] = x.created;
      a.commit(placeClips(a.get(), [{ id, start: 101, trackId: track }]));
      a.commit(trimClips(a.get(), [id], 'start', cut));
      if (short) a.commit(trimClips(viewOf(a.get(), x.seq), ['in'], 'end', -short));
      a.commit(changeFrameRate(a.get(), ...from));
      if (work === 'trimmed there and back') a.commit(trimClips(a.get(), [id], 'start', 5));
      a.undoManager.clear();
      const b = fork(a, 20);
      const alone = fork(a, 50);
      const { start } = a.get().clips[id];
      if (work === 'moved') a.commit(placeClips(a.get(), [{ id, start: start + 7, trackId: track }]));
      else if (work === 'slipped') a.commit(slipClips(a.get(), [id], cut));
      else a.commit(trimClips(a.get(), [id], 'start', -5));
      sync(a, b);
      b.commit(changeFrameRate(b.get(), ...to));
      sync(a, b);
      expect(a.undo(), what).toEqual(TAKEN);
      sync(a, b);
      agree(a, b);
      alone.commit(changeFrameRate(alone.get(), ...to));
      const placeIn = (s: ProjectStore) => {
        const c = s.root().clips[id];
        const begins = secondsToFrame(c.sourceIn, s.root().settings);
        const end = sequenceSpan(s.root(), x.seq)?.end ?? 0;
        return { start: c.start, duration: c.duration, begins, tail: end - begins - c.duration };
      };
      expect(placeIn(b), what).toEqual(placeIn(alone));
      expect(placeIn(b).tail, what).toBe(tail);
    }
  });

  it('comes to what the change of rate alone would have made of it, at every pair of rates', () => {
    const RATES: [number, number][] = [
      [24, 1],
      [25, 1],
      [30000, 1001],
      [30, 1],
      [60, 1],
    ];
    const works: Record<string, (s: ProjectStore, id: ID) => void> = {
      'head in by 3': (s, id) => s.commit(trimClips(s.get(), [id], 'start', 3)),
      'head in by 4': (s, id) => s.commit(trimClips(s.get(), [id], 'start', 4)),
      'head in by 5': (s, id) => s.commit(trimClips(s.get(), [id], 'start', 5)),
      'head out by 1': (s, id) => s.commit(trimClips(s.get(), [id], 'start', -1)),
      'head out by 2': (s, id) => s.commit(trimClips(s.get(), [id], 'start', -2)),
      'tail in': (s, id) => s.commit(trimClips(s.get(), [id], 'end', -4)),
      'tail out': (s, id) => s.commit(trimClips(s.get(), [id], 'end', 2)),
      slipped: (s, id) => s.commit(slipClips(s.get(), [id], 2)),
      moved: (s, id) =>
        s.commit(placeClips(s.get(), [{ id, start: 151, trackId: s.get().clips[id].trackId }])),
    };
    let rewritten = 0;
    let tried = 0;
    for (const from of RATES) {
      for (const [i, to] of RATES.entries()) {
        if (from === to) continue;
        for (const [name, work] of Object.entries(works)) {
          const { a, b, pic } = withX(10, 20);
          a.commit(placeClips(a.get(), [{ id: pic, start: 101 + i, trackId: a.get().clips[pic].trackId }]));
          a.commit(trimClips(a.get(), [pic], 'start', 1 + i));
          a.commit(trimClips(a.get(), [pic], 'end', -(i % 3)));
          a.commit(changeFrameRate(a.get(), ...from));
          a.undoManager.clear();
          sync(a, b);
          const alone = fork(a, 50);
          alone.commit(changeFrameRate(alone.get(), ...to));
          work(a, pic);
          if (!a.canUndo) continue;
          sync(a, b);
          const before = b.root().clips[pic].sourceIn;
          b.commit(changeFrameRate(b.get(), ...to));
          if (b.root().clips[pic].sourceIn !== before) rewritten++;
          sync(a, b);
          const what = `${name}, from ${from} to ${to}`;
          const changed = held(a);
          expect(a.undo(), what).toEqual(TAKEN);
          sync(a, b);
          agree(a, b);
          onContents(held(b));
          const place = ({ start, duration, sourceIn }: Clip) => ({ start, duration, sourceIn });
          expect(place(b.root().clips[pic]), what).toEqual(place(alone.root().clips[pic]));
          expect(a.redo(), what).toEqual(TAKEN);
          sync(a, b);
          expect(held(b), what).toEqual(changed);
          tried++;
        }
      }
    }
    // Among them are enough for which the change of rate had to move where the clip begins.
    expect(tried).toBeGreaterThan(100);
    expect(rewritten).toBeGreaterThan(10);
  });
});

describe('taking back the making of a compound clip that someone else has deleted from the library since', () => {
  const plain = {
    main: ['V1: v1a 0-30, v1b 30-60', 'V2: v2a 100-130', 'A1: a1a 0-30, a1b 30-60', 'A2:'],
  };
  const whole = {
    main: ['V1: X.pic 0-60 @0', 'V2: v2a 100-130', 'A1: X.snd 0-60 @0', 'A2:'],
    X: ['V1: v1a 0-30, v1b 30-60', 'A1: a1a 0-30, a1b 30-60'],
  };
  const without = { main: ['V1:', 'V2: v2a 100-130', 'A1:', 'A2:'] };

  for (const [first, second] of ORDERS) {
    const who = `(client ids ${first} and ${second})`;

    /**
     * One makes X, with a step before it when `named`: the name of the timeline's upper track. The
     * other deletes X from the library.
     */
    const deleted = (named: boolean) => {
      const { a, b, names } = pair(first, second);
      const all = [a, b, fork(a, 901)];
      const upper = a.get().clips.v2a.trackId;
      if (named) a.commit([{ op: 'updateTrack', id: upper, patch: { name: 'Titles' } }]);
      const x = make(a, ['v1a', 'v1b'], 'X', names);
      sync(...all);
      expect(drawn(b, names)).toEqual(whole);
      andThen(all, a, b, () => b.commit(deleteSequence(b.get(), x.seq)));
      expect(drawn(a, names)).toEqual(without);
      return { a, b, names, all, x, upper };
    };

    it(`comes to nothing while it is deleted, and the one who deleted it can still bring it back ${who}`, () => {
      const { a, b, names, all, upper } = deleted(true);
      // Nothing that was written then is left in the document, the clips inside included. So the
      // step is passed over, and the one before it is taken back in the same call.
      expect(b.root().tracks[upper].name).toBe('Titles');
      expect(andThen(all, a, b, () => a.undo())).toEqual({ changed: true, dropped: 1 });
      expect(b.root().tracks[upper].name).not.toBe('Titles');
      expect(a.canUndo).toBe(false);
      expect(drawn(b, names)).toEqual(without);
      expect(andThen(all, a, b, () => b.undo())).toEqual(TAKEN);
      expect(drawn(a, names)).toEqual(whole);
    });

    it(`comes to nothing once the deletion was taken back: the compound clip stays, whole, and can be taken apart ${who}`, () => {
      const { a, b, names, all, x } = deleted(false);
      expect(andThen(all, a, b, () => b.undo())).toEqual(TAKEN);
      expect(drawn(a, names)).toEqual(whole);
      all.push(fork(b, 904));
      const back = held(a);
      // Everything the step wrote was put back by the other as entries of their own, as it is for a
      // clip that is deleted and brought back.
      expect(andThen(all, a, b, () => a.undo())).toEqual(NOTHING_LEFT);
      expect(held(b)).toEqual(back);
      expect(andThen(all, a, b, () => a.redo())).toEqual({ changed: false, dropped: 0 });
      expect(held(b)).toEqual(back);
      // It is as good as any other: the other can delete it again, and the first take it apart.
      expect(andThen(all, a, b, () => b.redo())).toEqual(TAKEN);
      expect(drawn(a, names)).toEqual(without);
      expect(andThen(all, a, b, () => b.undo())).toEqual(TAKEN);
      expect(held(a)).toEqual(back);
      const pic = half(a, x.created, 'video');
      andThen(all, a, b, () => a.commit(done(takeApart(a.get(), pic)).edits));
      expect(onFrames(b, names)['main V']).toEqual(["v1a' 0-30", "v1b' 30-60", 'v2a 100-130']);
      expect(onFrames(b, names)['main A']).toEqual(["a1a' 0-30", "a1b' 30-60"]);
    });

    it(`is what comes of a clip that was added, deleted by someone else and brought back, too ${who}`, () => {
      const { a, b, names } = pair(first, second);
      const all = [a, b, fork(a, 901)];
      const v2 = a.get().clips.v2a.trackId;
      const added = makeClip('video', v2, { id: 'new', name: 'new', start: 200, duration: 30 });
      andThen(all, a, b, () => a.commit([{ op: 'addClip', clip: added }]));
      andThen(all, a, b, () => b.commit(deleteClips(b.get(), ['new'])));
      expect(drawn(a, names)).toEqual(plain);
      andThen(all, a, b, () => b.undo());
      expect(andThen(all, a, b, () => a.undo())).toEqual(NOTHING_LEFT);
      expect(drawn(b, names).main[1]).toBe('V2: v2a 100-130, new 200-230');
    });
  }
});
