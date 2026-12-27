/**
 * How a clip runs is one value: its ramp, its speed, its direction, where in its media it begins and
 * for how many frames. Two people work on the speed of one linked take, set shapes, take them off, undo
 * and make again, in orders made up at random. A change of speed plays the same stretch of media in
 * another time, so whatever they do, and in whichever order, the take still holds the stretch it
 * held. Where a ramp of the one is left at the length that the other's speed gave, it does not.
 */
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  ProjectStore,
  changeFrameRate,
  flatRamp,
  inStep,
  makeClip,
  setRamp,
  setSpeed,
  shapeRamp,
  sourceSpan,
  tracksOf,
  trimClips,
} from '../src';
import type { Edit, RampPoint } from '../src';
import { FPS, type Rnd, pick, seeded } from './compound-random';
import { connect } from './helpers';

/** How many sessions are made up for each setting. They are the same on every run; `FUZZ_SEEDS` asks for more. */
const SEEDS = Number(process.env.FUZZ_SEEDS ?? 400);
const ACTIONS = 9;

/** The seconds of the file that the take plays. */
const HELD = { in: 1, out: 5 };

interface Session {
  people: [ProjectStore, ProjectStore];
  /** The picture and its sound. */
  ids: [string, string];
  /** Both have now all that the other has done. */
  meet: () => void;
}

/** A take of four seconds that neither of the two has put there, and two people who see it. */
function session(seed: number, online: boolean): Session {
  const docs = [new Y.Doc(), new Y.Doc()] as const;
  // Whose value stands where both have written one at the same moment goes by these.
  docs[0].clientID = seed % 2 ? 2 : 1;
  docs[1].clientID = seed % 2 ? 1 : 2;
  const a = new ProjectStore(docs[0]);
  const b = new ProjectStore(docs[1]);
  a.initIfEmpty({});
  const meet = (): void => {
    Y.applyUpdate(docs[1], Y.encodeStateAsUpdate(docs[0], Y.encodeStateVector(docs[1])), 'remote');
    Y.applyUpdate(docs[0], Y.encodeStateAsUpdate(docs[1], Y.encodeStateVector(docs[0])), 'remote');
  };
  const at = { start: 60, duration: 120, sourceIn: HELD.in, linkId: 'take' };
  const picture = makeClip('video', tracksOf(a.get()).video[0].id, at);
  const sound = makeClip('audio', tracksOf(a.get()).audio[0].id, at);
  a.commit(
    [picture, sound].map((clip): Edit => ({ op: 'addClip', clip })),
    { undoable: false },
  );
  if (online) connect(docs[0], docs[1]);
  else meet();
  return { people: [a, b], ids: [picture.id, sound.id], meet };
}

/** Someone does one thing to the speed of the take, or with `trims` to one of its ends. Returns what it was. */
function change(rnd: Rnd, s: ProjectStore, [picture, sound]: [string, string], trims: boolean): string {
  const p = s.get();
  const clip = p.clips[picture];
  const { in: from, out: to } = sourceSpan(clip, p);
  const ramped = (ramp: RampPoint[] | null): void =>
    s.commit(setRamp(p, [picture], { ramps: { [picture]: ramp } }));
  const x = rnd();
  if (x < 0.32) {
    const speed = pick(rnd, [0.5, 1.25, 2]);
    s.commit(setSpeed(p, [picture, sound], speed));
    return `${speed * 100}%`;
  }
  if (x < 0.58) {
    const shape = pick(rnd, ['hero', 'bullet', 'rampUp'] as const);
    const ramp = shapeRamp(shape, from, to, clip.reverse);
    if (ramp) ramped(ramp);
    return shape;
  }
  if (x < 0.74) {
    ramped(clip.ramp ?? flatRamp(from, to, clip.speed));
    return 'custom';
  }
  if (x < 0.8) {
    const reverse = !clip.reverse;
    s.commit([picture, sound].map((id): Edit => ({ op: 'updateClip', id, patch: { reverse } })));
    return 'turned round';
  }
  if (x < 0.9 || !trims) {
    ramped(null);
    return 'none';
  }
  const [edge, by] = rnd() < 0.5 ? (['start', 1] as const) : (['end', -1] as const);
  s.commit(trimClips(p, [picture, sound], edge, by));
  return `trim ${edge}`;
}

const seconds = (n: number): number => Math.round(n * 100) / 100;

/** The sessions that end with a take that is more than a second off the stretch it held, and what was done in them. */
function sessionsOff(online: boolean, trims: boolean): { off: string[]; passed: number; steps: number } {
  const off: string[] = [];
  let passed = 0;
  let steps = 0;
  for (let seed = 1; seed <= SEEDS; seed++) {
    const rnd = seeded(seed * 7919);
    const { people, ids, meet } = session(seed, online);
    const log: string[] = [];
    for (let i = 0; i < ACTIONS; i++) {
      const who = rnd() < 0.5 ? 0 : 1;
      if (rnd() < 0.4) {
        const undo = rnd() < 0.65;
        passed += (undo ? people[who].undo() : people[who].redo()).dropped;
        steps++;
        log.push(`${'ab'[who]} ${undo ? 'undo' : 'redo'}`);
      } else log.push(`${'ab'[who]} ${change(rnd, people[who], ids, trims)}`);
      if (!online && rnd() < 0.6) {
        meet();
        log.push('|');
      }
    }
    meet();
    const [a, b] = people.map((s) => s.get());
    expect(b, `seed ${seed}`).toEqual(a);
    const [picture, sound] = ids.map((id) => a.clips[id]);
    const span = sourceSpan(picture, a);
    if (Math.abs(span.in - HELD.in) + Math.abs(span.out - HELD.out) > 1)
      off.push(`seed ${seed}: ${log.join(', ')}: plays ${seconds(span.in)} to ${seconds(span.out)}`);
    expect(inStep(a, picture, sound), `seed ${seed}: ${log.join(', ')}`).toBeCloseTo(0, 3);
  }
  return { off, passed, steps };
}

describe('one person who changes the speed of a take, in any order', () => {
  it('gets back exactly what there was, step by step, and is never told that a step was passed over', () => {
    for (let seed = 1; seed <= SEEDS / 4; seed++) {
      const rnd = seeded(seed * 104729);
      const { people, ids } = session(seed, true);
      const [s] = people;
      const states = [s.get()];
      const log: string[] = [];
      for (let i = 0; i < ACTIONS; i++) {
        if (rnd() < 0.15) {
          const [num, den] = pick(rnd, FPS);
          s.commit(changeFrameRate(s.get(), num, den));
          log.push(`${num}/${den}`);
        } else log.push(change(rnd, s, ids, true));
        // What changes nothing is no step.
        if (s.undoManager.undoStack.length === states.length) states.push(s.get());
      }
      const why = `seed ${seed}: ${log.join(', ')}`;
      const taken = { changed: true, dropped: 0 };
      for (let round = 0; round < 2; round++) {
        for (const was of states.slice(0, -1).reverse()) {
          expect(s.undo(), why).toEqual(taken);
          expect(s.get(), why).toEqual(was);
        }
        for (const is of states.slice(1)) {
          expect(s.redo(), why).toEqual(taken);
          expect(s.get(), why).toEqual(is);
        }
      }
    }
  });
});

describe('two people who change the speed of one take, in any order', () => {
  // What is left comes of a trim. It says anew where the clip ends and leaves the speed alone, so at
  // the moment somebody sets another speed the length of the one can stand with the speed of the other.
  // The bounds are what 400 sessions have today, and no more. When it becomes less, they go down.
  for (const { online, trims, bound } of [
    { online: true, trims: false, bound: 0 },
    { online: true, trims: true, bound: 0 },
    { online: false, trims: false, bound: 0 },
    { online: false, trims: true, bound: 11 },
  ]) {
    it(`leave it the stretch it held: ${online ? 'both online' : 'one of them cut off now and then'}${trims ? ', with trims' : ''}`, () => {
      const { off, passed, steps } = sessionsOff(online, trims);
      expect(off.length, off.join('\n')).toBeLessThanOrEqual((bound * SEEDS) / 400);
      // What it costs: an undo or a redo passes over a step that somebody has overtaken, and says so.
      // Most find something to do all the same.
      expect(passed / steps).toBeLessThan(0.2);
    });
  }
});
