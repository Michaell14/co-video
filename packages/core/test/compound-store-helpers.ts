import { expect, vi } from 'vitest';
import {
  MAIN,
  type ProjectStore,
  addCompoundToTimeline,
  applyEdits,
  changeFrameRate,
  deleteClips,
  deleteSequence,
  deleteUnusedSequences,
  duplicateSequence,
  everyClip,
  freezeFrame,
  isRefused,
  makeCompound,
  makeIndependent,
  pasteClips,
  placeClips,
  renameSequence,
  rippleDelete,
  rootOf,
  setSpeed,
  slipClips,
  splitClips,
  takeApart,
  tracksOf,
  trimClips,
  viewOf,
} from '../src';
import type { Clip, Edit, ID, Project, Refused } from '../src';
import { FPS, type Rnd, int, pick, seeded, some } from './compound-random';
import { wellFormed } from './store-sequences-helpers';

/** The moment the compound clips of these tests are made at. */
export const NOW = 1_700_000_000_000;

const clipsOf = (p: Project): Clip[] => Object.values(p.clips);
const others = (p: Project): ID[] => Object.keys(p.sequences).filter((id) => id !== MAIN);
const compounds = (p: Project): Clip[] => clipsOf(p).filter((c) => c.seqId != null);

/**
 * From here until the function returned is called, new ids are the same on every run: a session
 * made up at random that goes wrong goes wrong the same way the next time.
 */
export function sameIds(seed: number): () => void {
  const rnd = seeded(seed);
  const spy = vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation((bytes) => {
    const view = bytes as unknown as Uint8Array;
    for (let i = 0; i < view.length; i++) view[i] = Math.floor(rnd() * 256);
    return bytes;
  });
  return () => spy.mockRestore();
}

/** The edits of an operation, or none when it was refused. */
export const editsOf = (r: { edits: Edit[] } | Refused): Edit[] => (isRefused(r) ? [] : r.edits);

/** The result of an operation that must go through. */
export function done<T extends object>(r: T | Refused): T {
  if (isRefused(r)) throw new Error(`refused: ${r.refused}`);
  return r;
}

/**
 * Something a person does on the timeline they are looking at, `v`, chosen at random: the edits it
 * comes to, or null when there is nothing there to do it to.
 */
export type Act = (v: Project, rnd: Rnd) => Edit[] | null;

/** Every operation that makes, changes or removes a compound clip. */
export const COMPOUND_ACTS: Record<string, Act> = {
  make: (v, rnd) => {
    const all = clipsOf(v);
    if (!all.length) return null;
    const ids = some(rnd, all, pick(rnd, [0.2, 0.5, 1])).map((c) => c.id);
    return editsOf(makeCompound(v, ids.length ? ids : [pick(rnd, all).id], { now: NOW }));
  },
  'take apart': (v, rnd) => {
    const all = compounds(v);
    return all.length ? editsOf(takeApart(v, pick(rnd, all).id)) : null;
  },
  'place from the library': (v, rnd) => {
    const seqs = others(v);
    return seqs.length ? editsOf(addCompoundToTimeline(v, pick(rnd, seqs), { frame: int(rnd, 300) })) : null;
  },
  duplicate: (v, rnd) => {
    const seqs = others(v);
    return seqs.length ? editsOf(duplicateSequence(v, pick(rnd, seqs), NOW + 1)) : null;
  },
  'independent copy': (v, rnd) => {
    const all = compounds(v);
    return all.length ? editsOf(makeIndependent(v, pick(rnd, all).id, NOW + 2)) : null;
  },
  rename: (v, rnd) => {
    const seqs = others(v);
    return seqs.length ? renameSequence(v, pick(rnd, seqs), `Scene ${int(rnd, 9)}`) : null;
  },
  delete: (v, rnd) => {
    const seqs = others(v);
    return seqs.length && rnd() < 0.6 ? deleteSequence(v, pick(rnd, seqs)) : null;
  },
  'delete unused': (v) => deleteUnusedSequences(v, []).edits,
};

/** A clip of `v` to do something to: a compound clip more often than its share. */
const subject = (v: Project, rnd: Rnd): Clip | undefined => {
  const all = compounds(v);
  return all.length && rnd() < 0.5 ? pick(rnd, all) : pick(rnd, clipsOf(v));
};

/**
 * The operations there were before compound clips that have to know of them, and the plain ones a
 * person works with all the time. `clipboard` is what a paste pastes.
 */
export const EDITING_ACTS: Record<string, (v: Project, rnd: Rnd, clipboard: Clip[]) => Edit[] | null> = {
  paste: (v, rnd, clipboard) =>
    clipboard.length ? pasteClips(v, clipboard, 400 + int(rnd, 250)).edits : null,
  split: (v, rnd) => {
    const c = subject(v, rnd);
    return c ? splitClips(v, [c.id], c.start + 1 + int(rnd, c.duration)).edits : null;
  },
  trim: (v, rnd) => {
    const c = subject(v, rnd);
    return c ? trimClips(v, [c.id], pick(rnd, ['start', 'end'] as const), int(rnd, 21) - 10) : null;
  },
  slip: (v, rnd) => {
    const c = subject(v, rnd);
    return c ? slipClips(v, [c.id], int(rnd, 13) - 6) : null;
  },
  speed: (v, rnd) => {
    const c = subject(v, rnd);
    return c ? setSpeed(v, [c.id], pick(rnd, [0.5, 1, 2]), rnd() < 0.2) : null;
  },
  freeze: (v, rnd) => {
    const all = clipsOf(v).filter((c) => c.type === 'video');
    const c = pick(rnd, compounds(v).filter((x) => x.type === 'video').length ? compounds(v) : all);
    return c ? freezeFrame(v, c.id, c.start + int(rnd, c.duration), 1 + int(rnd, 12)).edits : null;
  },
  'frame rate': (v, rnd) => {
    if (rnd() > 0.25) return null;
    const [n, d] = pick(rnd, FPS);
    return changeFrameRate(v, n, d);
  },
  move: (v, rnd) => {
    const c = subject(v, rnd);
    if (!c) return null;
    const lanes = tracksOf(v)[c.type === 'audio' ? 'audio' : 'video'];
    return placeClips(v, [{ id: c.id, start: int(rnd, 400), trackId: pick(rnd, lanes).id }]);
  },
  remove: (v, rnd) => {
    const c = subject(v, rnd);
    return c && rnd() < 0.5 ? deleteClips(v, [c.id]) : null;
  },
  'ripple delete': (v, rnd) => {
    const c = subject(v, rnd);
    return c && rnd() < 0.5 ? rippleDelete(v, [c.id]).edits : null;
  },
};

export const ACTS = [...Object.keys(COMPOUND_ACTS), ...Object.keys(EDITING_ACTS)];

/** The edits of the act called `name` on the timeline `s` looks at. A paste pastes clips of any sequence. */
export function act(s: ProjectStore, name: string, rnd: Rnd): Edit[] | null {
  const v = s.get();
  if (Object.hasOwn(COMPOUND_ACTS, name)) return COMPOUND_ACTS[name](v, rnd);
  const from = viewOf(v, pick(rnd, Object.keys(v.sequences)));
  const clipboard = name === 'paste' ? some(rnd, clipsOf(from), 0.3).slice(0, 4) : [];
  return EDITING_ACTS[name](v, rnd, clipboard);
}

/** Everything a store holds: the project from its main timeline, and the clips that are shown nowhere. */
export interface Held {
  project: Project;
  hidden: Clip[];
}
export const held = (s: ProjectStore): Held => ({
  project: s.root(),
  hidden: s.hiddenClips().sort((a, b) => (a.id < b.id ? -1 : 1)),
});

/**
 * Commit `edits`, made from the timeline `s` looks at, and hold the store to what a snapshot says:
 * it has the project that applying the edits to the snapshot gives, from the timeline looked at and
 * from every other one; no clip is hidden that was not before; and it is one step to take back.
 * Returns whether the edits changed anything.
 */
export function commitAndCompare(s: ProjectStore, edits: Edit[], when: string): boolean {
  const before = s.get();
  const hidden = held(s).hidden;
  const steps = s.undoManager.undoStack.length;
  const want = applyEdits(before, edits);
  const fromEach = Object.keys(before.sequences).map((seq) => rootOf(applyEdits(viewOf(before, seq), edits)));
  s.commit(edits);
  const after = s.get();
  expect(after, when).toEqual(want);
  for (const p of fromEach) expect(s.root(), when).toEqual(p);
  expect(held(s).hidden, when).toEqual(hidden);
  wellFormed(s);
  const changed = s.undoManager.undoStack.length > steps;
  expect(s.undoManager.undoStack.length, when).toBe(steps + (changed ? 1 : 0));
  // Edits that write nothing leave the very project there was.
  if (!changed) expect(after, when).toBe(before);
  return changed;
}

/** Where every clip of a store is, shown or not: its start and its length by id. */
export function places(s: ProjectStore): Record<ID, [number, number]> {
  const out: Record<ID, [number, number]> = {};
  for (const c of [...everyClip(s.root()), ...s.hiddenClips()]) out[c.id] = [c.start, c.duration];
  return out;
}

/** The sequence every clip of a store is in, by the clip's id: none for a clip that is shown nowhere. */
export function sequenceOfEach(s: ProjectStore): Map<ID, ID | undefined> {
  const out = new Map<ID, ID | undefined>();
  for (const [seq, q] of Object.entries(s.root().sequences))
    for (const id of Object.keys(q.clips)) out.set(id, seq);
  for (const c of s.hiddenClips()) out.set(c.id, undefined);
  return out;
}
