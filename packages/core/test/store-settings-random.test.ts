/**
 * Several people change settings of one clip and its track at the same moment, whole objects at a
 * time, as the panels of the editor do. In sessions made up at random they always end up with the
 * same, and a setting that one of them alone has touched is as that person left it.
 */
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  DEFAULT_COMPRESSOR,
  DEFAULT_DUCK,
  DEFAULT_EQ,
  DEFAULT_GRADE,
  DEFAULT_MASK,
  DEFAULT_SHAPE,
  DEFAULT_TEXT,
  ProjectStore,
  applyEdits,
  changeFrameRate,
} from '../src';
import type { Clip, Edit, EffectInstance, ID, Keyframe, Track, Transition } from '../src';
import { type Rnd, int, pick, seeded } from './compound-random';
import { CLIP, type Subject, clipOf, holderIn, settingsIn, subject, withClip } from './settings-helpers';
import { fork, open, sync } from './store-sequences-helpers';

/** How many sessions are made up. They are the same on every run; `FUZZ_SEEDS` asks for more. */
const SEEDS = Number(process.env.FUZZ_SEEDS ?? 150);
const FROM = Number(process.env.FUZZ_FROM ?? 1);

const num = (r: Rnd): number => int(r, 1000) / 1000;

/** Effects get ids whose order says nothing of the order they were made in. */
let made = 0;
const effect = (r: Rnd): EffectInstance => ({
  id: `${pick(r, ['a', 'Z', '7', 'm'])}${++made}`,
  type: pick(r, ['gaussianBlur', 'levels']),
  enabled: true,
  params: { amount: num(r), radius: num(r), color: '#ffffff', center: [0.5, 0.5] },
});

const transition = (r: Rnd): Transition => ({
  type: pick(r, ['wipe', 'dissolve']),
  duration: 10,
  params: { angle: 0, softness: 0.5 },
});

const ramp = (r: Rnd): Keyframe[] => [
  { t: 0, v: num(r), e: 'linear' },
  { t: 6 + int(r, 20) * 2, v: num(r), e: 'linear' },
];

/** What a person does to the clip, each time by handing over the whole of one nested value. */
const TO_CLIP: Record<string, (r: Rnd, c: Clip) => Partial<Clip>> = {
  exposure: (r, c) => ({ grade: { ...(c.grade ?? DEFAULT_GRADE), exposure: num(r) } }),
  'contrast and saturation of the grade': (r, c) => ({
    grade: { ...(c.grade ?? DEFAULT_GRADE), contrast: num(r), saturation: num(r) },
  }),
  'a wheel': (r, c) => ({
    grade: {
      ...(c.grade ?? DEFAULT_GRADE),
      [pick(r, ['lift', 'gain'])]: [num(r), num(r), num(r), num(r)],
    },
  }),
  'a curve': (r, c) => {
    const grade = c.grade ?? DEFAULT_GRADE;
    const curve = [
      [0, num(r)],
      [1, 1],
    ];
    return { grade: { ...grade, curves: { ...grade.curves, [pick(r, ['m', 'r'])]: curve } } };
  },
  'the grade gone': () => ({ grade: null }),
  'the grade neutral': () => ({ grade: DEFAULT_GRADE }),
  words: (r, c) => ({ text: { ...(c.text ?? DEFAULT_TEXT), content: `words ${int(r, 1000)}` } }),
  'size and outline': (r, c) => {
    const text = c.text ?? DEFAULT_TEXT;
    return { text: { ...text, size: num(r), stroke: { ...text.stroke, width: num(r) } } };
  },
  'length of the animation': (r, c) => {
    const text = c.text ?? DEFAULT_TEXT;
    return { text: { ...text, animIn: { ...text.animIn, duration: 2 + 2 * int(r, 15) } } };
  },
  'a mask': (r, c) => ({
    mask: { ...(c.mask ?? DEFAULT_MASK), [pick(r, ['x', 'y', 'feather'])]: num(r) },
  }),
  'the mask gone': () => ({ mask: null }),
  'a shape': (r, c) => {
    const shape = c.shape ?? DEFAULT_SHAPE;
    return { shape: { ...shape, gradient: { ...shape.gradient, angle: int(r, 360) } } };
  },
  'an effect more': (r, c) => ({
    effects: c.effects.toSpliced(r() < 0.5 ? c.effects.length : int(r, c.effects.length + 1), 0, effect(r)),
  }),
  'an effect less': (r, c) => {
    const gone = pick(r, c.effects)?.id;
    return {
      effects: c.effects.filter((e) => e.id !== gone),
      keyframes: Object.fromEntries(
        Object.entries(c.keyframes).filter(([path]) => !path.startsWith(`fx:${gone}:`)),
      ),
    };
  },
  'an effect moved': (r, c) => {
    const effects = c.effects.slice();
    effects.splice(int(r, effects.length), 0, ...effects.splice(int(r, effects.length), 1));
    return { effects };
  },
  'an effect switched': (r, c) => {
    const id = pick(r, c.effects)?.id;
    return { effects: c.effects.map((e) => (e.id === id ? { ...e, enabled: !e.enabled } : e)) };
  },
  'a parameter': (r, c) => {
    const id = pick(r, c.effects)?.id;
    const name = pick(r, ['amount', 'radius', 'extra']);
    return {
      effects: c.effects.map((e) => (e.id === id ? { ...e, params: { ...e.params, [name]: num(r) } } : e)),
    };
  },
  // Always of the other type: whoever makes one anew has touched it, and that is where it shows.
  'an effect made another': (r, c) => {
    const id = pick(r, c.effects)?.id;
    const other = (e: EffectInstance) => (e.type === 'levels' ? 'gaussianBlur' : 'levels');
    return { effects: c.effects.map((e) => (e.id === id ? { ...effect(r), id, type: other(e) } : e)) };
  },
  keyframes: (r, c) => {
    const path = pick(r, ['opacity', 'x', 'y', ...c.effects.map((e) => `fx:${e.id}:amount`)]);
    return { keyframes: { ...c.keyframes, [path]: ramp(r) } };
  },
  'keyframes gone': (r, c) => {
    const path = pick(r, Object.keys(c.keyframes));
    return { keyframes: Object.fromEntries(Object.entries(c.keyframes).filter(([p]) => p !== path)) };
  },
  'all keyframes shifted': (_, c) => ({
    keyframes: Object.fromEntries(
      Object.entries(c.keyframes).map(([path, list]) => [path, list.map((k) => ({ ...k, t: k.t + 2 }))]),
    ),
  }),
  'a transition': (r, c) => {
    const side = pick(r, ['transIn', 'transOut'] as const);
    const was = c[side];
    if (!was) return { [side]: transition(r) };
    return { [side]: r() < 0.5 ? { ...was, duration: 2 + 2 * int(r, 20) } : transition(r) };
  },
  'a transition gone': (r) => ({ [pick(r, ['transIn', 'transOut'])]: null }),
};

/** And to the track it is on. */
const TO_TRACK: Record<string, (r: Rnd, t: Track) => Partial<Track>> = {
  equaliser: (r, t) => ({ eq: { ...(t.eq ?? DEFAULT_EQ), [pick(r, ['low', 'mid', 'high'])]: num(r) } }),
  'the equaliser gone': () => ({ eq: null }),
  threshold: (r, t) => ({
    compressor: { ...(t.compressor ?? DEFAULT_COMPRESSOR), threshold: -20 * num(r) },
  }),
  ratio: (r, t) => ({ compressor: { ...(t.compressor ?? DEFAULT_COMPRESSOR), ratio: 2 + num(r) } }),
  ducking: (r, t) => ({
    duck: {
      ...(t.duck ?? DEFAULT_DUCK),
      ...pick(r, [{ enabled: r() < 0.5 }, { amount: -20 * num(r) }, { up: 0.5 + num(r) }]),
    },
  }),
  'the ducking gone': () => ({ duck: null }),
};
const DEEDS = [...Object.keys(TO_CLIP), ...Object.keys(TO_TRACK)];

function deed(r: Rnd, { clip, track }: Subject, deeds = DEEDS): Edit[] {
  const what = pick(r, deeds);
  return what in TO_CLIP
    ? [{ op: 'updateClip', id: clip.id, patch: TO_CLIP[what](r, clip) }]
    : [{ op: 'updateTrack', id: track.id, patch: TO_TRACK[what](r, track) }];
}

/** A project with one clip that has some of everything, part of it changed since it was made. */
function begin(r: Rnd): ProjectStore {
  const some = <T>(chance: number, value: T): T | undefined => (r() < chance ? value : undefined);
  const s = withClip({
    grade: some(0.6, { ...DEFAULT_GRADE, exposure: num(r), lift: [num(r), 0, 0, num(r)] }),
    text: some(0.6, { ...DEFAULT_TEXT, content: 'first' }),
    mask: some(0.4, { ...DEFAULT_MASK, x: num(r) }),
    effects: some(
      0.6,
      Array.from({ length: 1 + int(r, 3) }, () => effect(r)),
    ),
    keyframes: some(0.6, { opacity: ramp(r), x: ramp(r) }),
    transIn: some(0.5, transition(r)),
  });
  for (let i = int(r, 6); i > 0; i--) s.commit(deed(r, subject(s)), { undoable: false });
  return s;
}

/** What `s` holds, as somebody finds it who opens the project now. */
const afresh = (s: ProjectStore): Subject => subject(open(5, Y.encodeStateAsUpdate(s.doc)));

const changed = (a: Map<string, string>, b: Map<string, string>): string[] =>
  Array.from(new Set([...a.keys(), ...b.keys()])).filter((name) => a.get(name) !== b.get(name));

const effectsOf = (s: Subject): ID[] => s.clip.effects.map((e) => e.id);
/** Those of `ids` that are among `others`, in the order they have in `ids`. */
const among = (ids: ID[], others: ID[]): string => ids.filter((id) => others.includes(id)).join(' ');

/** Commits the edits, and holds the store and its document to what the edits say. */
function commit(s: ProjectStore, edits: Edit[], when: string): void {
  const want = applyEdits(s.get(), edits);
  s.commit(edits);
  const now = subject(s);
  expect(now.clip, when).toEqual(want.clips[CLIP]);
  expect(now.track, when).toEqual(want.tracks[now.track.id]);
  expect(afresh(s), `${when}, opened anew`).toEqual(now);
}

describe('several people changing settings of one clip apart from each other', () => {
  it('leaves everybody with the same, and every setting only one of them touched as that person left it', () => {
    const seen = { alone: 0, order: 0, undone: 0, redone: 0 };
    for (let seed = FROM; seed < FROM + SEEDS; seed++) {
      const r = seeded(seed);
      made = 0;
      const root = begin(r);
      const people = Array.from({ length: 2 + int(r, 2) }, () => fork(root, 10 + int(r, 1e6)));
      const first = settingsIn(subject(root));
      const firstOrder = effectsOf(subject(root));
      const movers = new Set<number>();
      const touched = people.map((s, who) => {
        const mine = new Set<string>();
        for (let i = 1 + int(r, 6); i > 0; i--) {
          const was = subject(s);
          commit(s, deed(r, was), `session ${seed}`);
          const now = subject(s);
          for (const name of changed(settingsIn(was), settingsIn(now))) mine.add(name);
          const [before, after] = [effectsOf(was), effectsOf(now)];
          if (among(before, after) !== among(after, before)) movers.add(who);
        }
        return mine;
      });
      const theirs = people.map((s) => settingsIn(subject(s)));
      const orders = people.map((s) => effectsOf(subject(s)));

      /** Everybody hears of what everybody has done, each in an order of their own. */
      const merge = (): Subject => {
        const changes = people.map((s) => Y.encodeStateAsUpdate(s.doc));
        for (const s of people) {
          const left = changes.slice();
          while (left.length) Y.applyUpdate(s.doc, left.splice(int(r, left.length), 1)[0], 'remote');
        }
        const [one, ...others] = people.map(subject);
        for (const other of others) expect(other, `session ${seed}: the same for all`).toEqual(one);
        expect(afresh(people[0]), `session ${seed}: opened anew`).toEqual(one);
        return one;
      };
      const names = new Set([...first.keys(), ...theirs.flatMap((t) => Array.from(t.keys()))]);
      /** Holds every setting that no two people touched to what it has to be, `back` having taken theirs back. */
      const check = (state: Subject, back: number | null, when: string): void => {
        const now = settingsIn(state);
        for (const name of names) {
          // A parameter that one set on an effect that another took away is not one person's alone.
          const holder = holderIn(name);
          const who = touched.flatMap((t, i) => (t.has(name) || (holder && t.has(holder)) ? [i] : []));
          if (who.length > 1) continue;
          const [by] = who;
          const want = by === undefined || by === back ? first : theirs[by];
          if (by !== undefined) seen.alone++;
          expect(now.get(name), `session ${seed}, ${when}: ${name}, touched by ${by}`).toBe(want.get(name));
        }
      };

      const merged = merge();
      check(merged, null, 'merged');
      // The effects that were there are in the order of whoever alone has moved any of them.
      const [mover] = movers;
      if (movers.size === 1) seen.order++;
      if (movers.size < 2) {
        const known = mover === undefined ? firstOrder : orders[mover];
        const common = firstOrder.filter((id) => known.includes(id) && effectsOf(merged).includes(id));
        expect(among(effectsOf(merged), common), `session ${seed}: order`).toBe(among(known, common));
      }
      const [undoer] = people;
      while (undoer.canUndo) seen.undone += Number(undoer.undo().changed);
      check(merge(), 0, 'taken back');
      while (undoer.canRedo) seen.redone += Number(undoer.redo().changed);
      check(merge(), null, 'made again');
    }
    expect(seen.alone).toBeGreaterThan(SEEDS * 20);
    // About one session in sixteen has a single mover.
    expect(seen.order).toBeGreaterThan(SEEDS / 50);
    expect(seen.undone).toBeGreaterThan(SEEDS);
    expect(seen.redone).toBeGreaterThan(SEEDS);
  });

  it('never takes back with one person’s undo what somebody else has set after them', () => {
    let kept = 0;
    for (let seed = FROM; seed < FROM + SEEDS; seed++) {
      const r = seeded(seed * 6007);
      made = 0;
      const root = begin(r);
      const a = fork(root, 10 + int(r, 1e6));
      const b = fork(root, 10 + int(r, 1e6));
      // A few things only, so that the two of them come to work on the same.
      const about = pick(r, ['mask', 'effect', 'keyframes', 'grade', 'transition', 'mask', 'effect']);
      const deeds = DEEDS.filter((what) => what.includes(about)).concat(pick(r, DEEDS), pick(r, DEEDS));
      const mine = new Set<string>();
      for (let i = 1 + int(r, 5); i > 0; i--) {
        const was = settingsIn(subject(a));
        commit(a, deed(r, subject(a), deeds), `session ${seed}`);
        for (const name of changed(was, settingsIn(subject(a)))) mine.add(name);
      }
      sync(a, b);
      const found = settingsIn(subject(b));
      for (let i = 1 + int(r, 5); i > 0; i--) commit(b, deed(r, subject(b), deeds), `session ${seed}`);
      const theirs = settingsIn(subject(b));
      // What the second set and set back themselves is as if they had never been there.
      const later = new Set(changed(found, theirs));
      sync(a, b);
      while (a.canUndo) a.undo();
      sync(a, b);
      expect(subject(a), `session ${seed}`).toEqual(subject(b));
      const now = settingsIn(subject(a));
      for (const [name, value] of theirs) {
        const holder = holderIn(name);
        // Whoever makes a title, a mask or an effect has made every setting of it.
        if (!later.has(name) && !(holder && later.has(holder))) continue;
        // What the first had made themselves goes when they take that back, and so does what is on it.
        if (holder && !later.has(holder) && mine.has(holder)) continue;
        // The very value the first had set counts as theirs still, whoever wrote it last.
        if (mine.has(name) && found.get(name) === value) continue;
        expect(now.get(name), `session ${seed}: ${name}`).toBe(value);
        kept++;
      }
    }
    expect(kept).toBeGreaterThan(SEEDS * 2);
  });

  it('keeps them together through edits, undo, redo, changes of frame rate and news that comes in pieces', () => {
    const seen = { edits: 0, undone: 0, redone: 0, rates: 0 };
    for (let seed = FROM; seed < FROM + SEEDS; seed++) {
      const r = seeded(seed * 7919);
      made = 0;
      const root = begin(r);
      const people = Array.from({ length: 3 }, () => fork(root, 10 + int(r, 1e6)));
      for (let step = 0; step < 24; step++) {
        const s = pick(r, people);
        const dice = r();
        if (dice < 0.5) {
          commit(s, deed(r, subject(s)), `session ${seed}, step ${step}`);
          seen.edits++;
        } else if (dice < 0.68) seen.undone += Number(s.undo().changed);
        else if (dice < 0.78) seen.redone += Number(s.redo().changed);
        else if (dice < 0.82) {
          s.commit(changeFrameRate(s.get(), pick(r, [24, 30, 60]), 1));
          seen.rates++;
        } else {
          const other = pick(r, people);
          if (other !== s) sync(s, other);
        }
        expect(afresh(s), `session ${seed}, step ${step}, opened anew`).toEqual(subject(s));
      }
      sync(...people);
      const [one, ...others] = people;
      for (const other of others) expect(subject(other), `session ${seed}`).toEqual(subject(one));
      expect(afresh(one), `session ${seed}, opened anew`).toEqual(subject(one));
    }
    for (const times of Object.values(seen)) expect(times).toBeGreaterThan(SEEDS / 5);
  });

  it('gives back at another frame rate what there was, in the frames of that rate', () => {
    for (let seed = FROM; seed < FROM + SEEDS; seed++) {
      const r = seeded(seed * 104729);
      made = 0;
      const root = begin(r);
      const a = fork(root, 10 + int(r, 1e6));
      const b = fork(root, 10 + int(r, 1e6));
      // Every frame number is doubled, and halved again without a remainder.
      const doubled = fork(root, 7);
      doubled.commit(changeFrameRate(doubled.get(), 60, 1));
      for (let i = 1 + int(r, 5); i > 0; i--) commit(a, deed(r, subject(a)), `session ${seed}`);
      const edited = subject(a);
      sync(a, b);
      b.commit(changeFrameRate(b.get(), 60, 1));
      sync(a, b);
      if (r() < 0.5) {
        b.undo();
        sync(a, b);
        expect(subject(a), `session ${seed}: the rate taken back`).toEqual(edited);
        continue;
      }
      while (a.canUndo) a.undo();
      sync(a, b);
      expect(subject(b), `session ${seed}: everything else taken back`).toEqual(subject(doubled));
      while (a.canRedo) a.redo();
      sync(a, b);
      b.undo();
      sync(a, b);
      expect(clipOf(b), `session ${seed}: made again, and the rate taken back`).toEqual(edited.clip);
    }
  });
});

describe('one person alone', () => {
  it('has with every undo exactly what was there before, and with every redo what was there after', () => {
    // A few settings, set again and again: what one key has held before is what an undo looks through.
    const deeds = [
      'exposure',
      'the grade gone',
      'an effect less',
      'a parameter',
      'keyframes',
      'keyframes gone',
    ];
    for (let seed = FROM; seed < FROM + SEEDS; seed++) {
      const r = seeded(seed * 15485863);
      made = 0;
      const s = fork(begin(r), 9);
      const snapshots = [s.get()];
      let at = 0;
      for (let i = 0; i < 40; i++) {
        const when = `session ${seed}, step ${i}`;
        const what = r();
        if (what < 0.4 && at > 0) {
          expect(s.undo(), when).toEqual({ changed: true, dropped: 0 });
          at--;
        } else if (what < 0.55 && at < snapshots.length - 1) {
          expect(s.redo(), when).toEqual({ changed: true, dropped: 0 });
          at++;
        } else {
          const was = s.get();
          // Without the clip there is nothing to set, and the only way on is to have it back.
          const gone = !was.clips[CLIP];
          if (gone) s.undo();
          else s.commit(what > 0.95 ? [{ op: 'removeClip', id: CLIP }] : deed(r, subject(s), deeds));
          if (gone) at--;
          else if (s.get() !== was) snapshots.splice(++at, snapshots.length, s.get());
        }
        expect(s.get(), when).toEqual(snapshots[at]);
      }
    }
  });
});
