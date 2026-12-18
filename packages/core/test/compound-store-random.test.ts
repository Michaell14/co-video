import { describe, expect, it } from 'vitest';
import { type ProjectStore, everyClip, overlappingPairs, roundedTogether, viewOf } from '../src';
import { type Rnd, faults, int, pick, randomProject, resetIds, seeded } from './compound-random';
import {
  ACTS,
  type Held,
  act,
  commitAndCompare,
  held,
  sameIds,
  sequenceOfEach,
} from './compound-store-helpers';
import { agree, fork, open, sync, wellFormed } from './store-sequences-helpers';

const SEEDS = Number(process.env.FUZZ_SEEDS ?? 0);

/** A store that holds a project made up at random, with nothing to take back. */
function started(rnd: Rnd, client: number, speeds: boolean): ProjectStore {
  const s = open(client);
  s.replaceAll(randomProject(rnd, { speeds }));
  s.undoManager.clear();
  return s;
}

/** Look at one of the timelines there are, any of them. */
const lookSomewhere = (s: ProjectStore, rnd: Rnd): void => s.look(pick(rnd, Object.keys(s.root().sequences)));

describe('one person working with compound clips in the shared document, in sessions made up at random', () => {
  const counts: Record<string, number> = {};

  function session(seed: number, steps: number): void {
    resetIds();
    const restore = sameIds(seed);
    const rnd = seeded(seed * 2654435761);
    const s = started(rnd, 1, seed % 2 === 0);
    /** What the store held before each step that can be taken back, and after each that was. */
    const past: Held[] = [];
    const future: Held[] = [];
    let now = held(s);
    expect(now.hidden).toEqual([]);

    for (let step = 0; step < steps; step++) {
      const kind = rnd();
      if (kind < 0.62) {
        // Whatever is done is done on the timeline that is looked at.
        if (rnd() < 0.4) lookSomewhere(s, rnd);
        const name = pick(rnd, ACTS);
        const when = `session ${seed}, step ${step}: ${name}, looking at ${s.looking()}`;
        const edits = act(s, name, rnd);
        if (!edits?.length) continue;
        if (!commitAndCompare(s, edits, when)) continue;
        expect(faults(s.root()), when).toEqual([]);
        counts[name] = (counts[name] ?? 0) + 1;
        past.push(now);
        future.length = 0;
        now = held(s);
      } else if (kind < 0.84) {
        // Taken back while looking at any timeline: exactly what there was, in every one of them.
        if (rnd() < 0.5) lookSomewhere(s, rnd);
        const when = `session ${seed}, step ${step}: undo, looking at ${s.looking()}`;
        const { changed, dropped } = s.undo();
        expect(dropped, when).toBe(0);
        expect(changed, when).toBe(past.length > 0);
        if (changed) {
          future.push(now);
          now = past.pop() as Held;
        }
        expect(held(s), when).toEqual(now);
      } else if (kind < 0.94) {
        if (rnd() < 0.5) lookSomewhere(s, rnd);
        const when = `session ${seed}, step ${step}: redo, looking at ${s.looking()}`;
        const { changed, dropped } = s.redo();
        expect(dropped, when).toBe(0);
        expect(changed, when).toBe(future.length > 0);
        if (changed) {
          past.push(now);
          now = future.pop() as Held;
        }
        expect(held(s), when).toEqual(now);
      } else lookSomewhere(s, rnd);
      wellFormed(s);
    }
    // All the way forward, all the way back, and all the way forward again.
    const forward = (): void => {
      while (future.length) {
        expect(s.redo(), `session ${seed}, forward`).toEqual({ changed: true, dropped: 0 });
        past.push(now);
        now = future.pop() as Held;
        expect(held(s), `session ${seed}, forward`).toEqual(now);
      }
    };
    forward();
    const end = now;
    while (past.length) {
      expect(s.undo(), `session ${seed}, back`).toEqual({ changed: true, dropped: 0 });
      future.push(now);
      now = past.pop() as Held;
      expect(held(s), `session ${seed}, back`).toEqual(now);
    }
    forward();
    expect(now).toEqual(end);
    s.destroy();
    restore();
  }

  it('has after every operation the project a snapshot has, hides no clip, and takes each back in one step', () => {
    for (let seed = 1; seed <= (SEEDS || 120); seed++) session(seed, 40);
    // Every operation was carried out, more than a few times.
    for (const name of ACTS) expect(counts[name] ?? 0, name).toBeGreaterThan(5);
  });
});

/**
 * What people who work at the same moment can leave behind although each of them did something that
 * was in order where they did it: a compound clip that shows a sequence which is gone, or one that
 * lies inside itself or deeper than is drawn, and two linked clips on different timelines. Each is
 * read as what it is and shown as that. Nothing else may be wrong with a project.
 */
const BETWEEN_PEOPLE = [
  / which is not there$/,
  / lies inside itself$/,
  / is in a chain \d+ deep$/,
  /^link \S+ joins /,
];

describe('several people working with compound clips in the shared document, in sessions made up at random', () => {
  function session(seed: number, rounds: number, count: number): void {
    resetIds();
    const restore = sameIds(seed);
    const rnd = seeded(seed * 40503);
    const first = started(rnd, 1 + int(rnd, 3) * 10, seed % 2 === 0);
    const people = [first, fork(first, 12), fork(first, 25)].slice(0, count);
    const here = people.map((s) => s.doc.clientID);
    const atStart = everyClip(first.root()).map((c) => c.id);

    for (let round = 0; round < rounds; round++) {
      // Each of them does something without having heard what the others do in this round.
      for (const s of people) {
        if (rnd() < 0.3) continue;
        const kind = rnd();
        if (kind < 0.7) {
          if (rnd() < 0.4) lookSomewhere(s, rnd);
          const name = pick(rnd, ACTS);
          // Changes of frame rate by two people at once are another matter than compound clips.
          if (name === 'frame rate') continue;
          const edits = act(s, name, rnd);
          if (edits?.length) s.commit(edits);
        } else if (kind < 0.88) s.undo();
        else s.redo();
        wellFormed(s);
      }
      sync(...people);
      agree(...people);
      // Every clip of the document can be read: none is in it and in no list.
      for (const s of people) {
        const listed = sequenceOfEach(s).size;
        expect(listed, `session ${seed}, round ${round}`).toBe(s.doc.getMap('clips').size);
      }
      // Each of them moves apart the clips that fall to them, until nobody has one left to move,
      // and every clip is still in the sequence it was in.
      const before = sequenceOfEach(people[0]);
      for (let pass = 0, moved = 1; moved > 0; pass++) {
        expect(pass, `session ${seed}, round ${round}: clips are moved apart without end`).toBeLessThan(10);
        moved = 0;
        for (const s of people) moved += s.resolveOverlaps(here);
        sync(...people);
        agree(...people);
      }
      for (const [id, seq] of sequenceOfEach(people[0])) expect(before.get(id), `session ${seed}`).toBe(seq);
      const root = people[0].root();
      for (const seq of Object.keys(root.sequences)) {
        const left = overlappingPairs(viewOf(root, seq)).filter(([a, b]) => !roundedTogether(a, b));
        expect(left, `session ${seed}, round ${round}, in ${seq}`).toEqual([]);
      }
      // And the project is in order: every clip on a track of its own sequence and of its kind,
      // in one sequence only, on whole frames.
      const wrong = faults(root).filter((fault) => !BETWEEN_PEOPLE.some((known) => known.test(fault)));
      expect(wrong, `session ${seed}, round ${round}`).toEqual([]);
    }
    // In the end each of them takes back all they can, in turns. They still agree, and no clip
    // that was there at the start has gone from the document: each is on a timeline, or among the
    // clips that are shown nowhere and can be put on one.
    for (let turn = 0; people.some((s) => s.canUndo); turn++) {
      expect(turn, `session ${seed}: taking back without end`).toBeLessThan(200);
      for (const s of people) s.undo();
      sync(...people);
    }
    agree(...people);
    const kept = sequenceOfEach(people[0]);
    for (const id of atStart) expect(kept.has(id), `session ${seed}: ${id}`).toBe(true);
    for (const s of people) s.destroy();
    restore();
  }

  it('leaves three of them the same project in order, with every clip in a list and none on the frames of another', () => {
    for (let seed = 1; seed <= (SEEDS || 60); seed++) session(seed, 12, 3);
  });

  it('and two of them', () => {
    for (let seed = 1; seed <= (SEEDS || 40); seed++) session(seed, 12, 2);
  });
});
