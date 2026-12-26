import { describe, expect, it } from 'vitest';
import {
  MAIN,
  addAssetToTimeline,
  addCompoundToTimeline,
  addGenerator,
  addTrack,
  applyEdits,
  changeFrameRate,
  clearRegions,
  clipEnd,
  clipsUnderFrame,
  deleteClips,
  deleteRange,
  deleteSequence,
  deleteUnusedSequences,
  duplicateSequence,
  everyClip,
  freezeFrame,
  insertClips,
  linkClips,
  makeClip,
  makeCompound,
  makeIndependent,
  makeTransition,
  moveTrack,
  openGap,
  pasteClips,
  placeClips,
  removeTrack,
  renameSequence,
  rippleCloseGap,
  rippleDelete,
  rippleShift,
  rippleTrim,
  rippleTrimTo,
  rollEdit,
  rootOf,
  sequenceOf,
  setRamp,
  setSpeed,
  setTransition,
  slipClips,
  splitClips,
  takeApart,
  tracksOf,
  trimClips,
  unlinkClips,
  viewOf,
} from '../src';
import type { Clip, Edit, ID, Project } from '../src';
import {
  FILM,
  FPS,
  type Rnd,
  deepFreeze,
  faults,
  int,
  overlaps,
  pick,
  randomProject,
  resetIds,
  seeded,
  some,
} from './compound-random';

/** What one step of editing did: its edits, and what it may have touched besides the timeline it was made on. */
interface Step {
  name: string;
  edits: Edit[];
  /** The whole project is its business: any sequence may change. */
  global?: boolean;
}

type Op = (view: Project, rnd: Rnd, root: Project) => Step | null;

const clipsOf = (p: Project): Clip[] => Object.values(p.clips);
const anyClip = (p: Project, rnd: Rnd): Clip | undefined => pick(rnd, clipsOf(p));
const anyIds = (p: Project, rnd: Rnd): ID[] => {
  const all = clipsOf(p);
  if (!all.length) return [];
  const chance = pick(rnd, [0.15, 0.3, 0.6, 1]);
  const ids = some(rnd, all, chance).map((c) => c.id);
  return ids.length ? ids : [pick(rnd, all).id];
};
const instances = (p: Project): Clip[] => clipsOf(p).filter((c) => c.seqId != null);
const others = (p: Project): ID[] => Object.keys(p.sequences).filter((id) => id !== MAIN);
const result = (name: string, r: { edits: Edit[] } | Edit[], global = false): Step => ({
  name,
  edits: Array.isArray(r) ? r : r.edits,
  global,
});

const OPS: Record<string, Op> = {
  make: (v, rnd) => result('make', makeCompound(v, anyIds(v, rnd), { now: 1 })),
  makeOne: (v, rnd) => {
    const c = anyClip(v, rnd);
    return c ? result('makeOne', makeCompound(v, [c.id], { now: 1 })) : null;
  },
  apart: (v, rnd) => {
    const c = pick(rnd, instances(v));
    return c ? result('apart', takeApart(v, c.id)) : null;
  },
  place: (v, rnd) => {
    const seq = pick(rnd, others(v));
    if (!seq) return null;
    const { video, audio } = tracksOf(v);
    return result(
      'place',
      addCompoundToTimeline(v, seq, {
        frame: int(rnd, 200),
        videoTrackId: rnd() < 0.5 ? pick(rnd, video)?.id : undefined,
        audioTrackId: rnd() < 0.5 ? pick(rnd, audio)?.id : undefined,
      }),
    );
  },
  duplicate: (v, rnd) => {
    const seq = pick(rnd, others(v));
    return seq ? result('duplicate', duplicateSequence(v, seq, 2), true) : null;
  },
  independent: (v, rnd) => {
    const c = pick(rnd, instances(v));
    return c ? result('independent', makeIndependent(v, c.id, 3), true) : null;
  },
  rename: (v, rnd) => {
    const seq = pick(rnd, others(v));
    return seq ? result('rename', renameSequence(v, seq, `Name ${int(rnd, 5)}`), true) : null;
  },
  deleteSeq: (v, rnd) => {
    const seq = pick(rnd, others(v));
    return seq && rnd() < 0.3 ? result('deleteSeq', deleteSequence(v, seq), true) : null;
  },
  deleteUnused: (v, rnd) =>
    rnd() < 0.3 ? result('deleteUnused', deleteUnusedSequences(v, rnd() < 0.5 ? [v.seq] : []), true) : null,
  split: (v, rnd) => {
    const c = anyClip(v, rnd);
    if (!c) return null;
    const frame = c.start + int(rnd, c.duration + 1);
    return result('split', splitClips(v, rnd() < 0.5 ? clipsUnderFrame(v, frame) : [c.id], frame));
  },
  trim: (v, rnd) =>
    result(
      'trim',
      trimClips(
        v,
        anyIds(v, rnd).slice(0, 1),
        pick(rnd, ['start', 'end'] as const),
        int(rnd, 41) - 20,
        rnd() < 0.4,
      ),
    ),
  rippleTrim: (v, rnd) =>
    result(
      'rippleTrim',
      rippleTrim(v, anyIds(v, rnd).slice(0, 1), pick(rnd, ['start', 'end'] as const), int(rnd, 41) - 20),
    ),
  rippleTrimTo: (v, rnd) => {
    const c = anyClip(v, rnd);
    if (!c) return null;
    const frame = c.start + int(rnd, c.duration + 1);
    return result(
      'rippleTrimTo',
      rippleTrimTo(v, clipsUnderFrame(v, frame), pick(rnd, ['start', 'end'] as const), frame),
    );
  },
  roll: (v, rnd) => {
    const c = anyClip(v, rnd);
    if (!c) return null;
    const next = clipsOf(v).find((n) => n.trackId === c.trackId && n.start === clipEnd(c));
    return next ? result('roll', rollEdit(v, c.id, next.id, int(rnd, 21) - 10)) : null;
  },
  slip: (v, rnd) => result('slip', slipClips(v, anyIds(v, rnd), int(rnd, 41) - 20)),
  delete: (v, rnd) => result('delete', deleteClips(v, anyIds(v, rnd).slice(0, 2), rnd() < 0.5)),
  rippleDelete: (v, rnd) => result('rippleDelete', rippleDelete(v, anyIds(v, rnd).slice(0, 2))),
  closeGap: (v, rnd) => {
    const t = pick(rnd, Object.values(v.tracks));
    return t ? result('closeGap', rippleCloseGap(v, t.id, int(rnd, 200))) : null;
  },
  deleteRange: (v, rnd) => {
    const from = int(rnd, 200);
    const ids = some(rnd, Object.keys(v.tracks), 0.6);
    return result('deleteRange', deleteRange(v, ids, from, from + 1 + int(rnd, 40), rnd() < 0.5));
  },
  clear: (v, rnd) => {
    const t = pick(rnd, Object.values(v.tracks));
    const from = int(rnd, 200);
    return t ? result('clear', clearRegions(v, t.id, [[from, from + 1 + int(rnd, 30)]])) : null;
  },
  place2: (v, rnd) => {
    const moves = anyIds(v, rnd)
      .slice(0, 3)
      .map((id) => {
        const c = v.clips[id];
        const lanes = Object.values(v.tracks).filter((t) => (t.kind === 'audio') === (c.type === 'audio'));
        return { id, start: Math.max(0, c.start + int(rnd, 61) - 30), trackId: pick(rnd, lanes).id };
      });
    return result('move', placeClips(v, moves));
  },
  insert: (v, rnd) => {
    const t = pick(rnd, tracksOf(v).video);
    if (!t) return null;
    const c = makeClip('video', t.id, { assetId: FILM.id, start: int(rnd, 200), duration: 5 + int(rnd, 30) });
    return result('insert', insertClips(v, [c]));
  },
  shift: (v, rnd) =>
    result('shift', rippleShift(v, some(rnd, Object.keys(v.tracks), 0.5), int(rnd, 200), 1 + int(rnd, 20))),
  gap: (v, rnd) => {
    const [tracks, onto] = [some(rnd, Object.keys(v.tracks), 0.7), some(rnd, Object.keys(v.tracks), 0.5)];
    return result('gap', openGap(v, tracks, int(rnd, 200), 1 + int(rnd, 20), onto));
  },
  paste: (v, rnd, root) => {
    const from = viewOf(root, pick(rnd, Object.keys(root.sequences)));
    const copied = some(rnd, clipsOf(from), 0.3).slice(0, 4);
    return copied.length ? result('paste', pasteClips(v, copied, int(rnd, 250))) : null;
  },
  asset: (v, rnd) => {
    const { video, audio } = tracksOf(v);
    return result(
      'asset',
      addAssetToTimeline(v, FILM, {
        frame: int(rnd, 250),
        sourceIn: int(rnd, 100),
        sourceOut: 100 + int(rnd, 5) + 1,
        videoTrackId: rnd() < 0.3 ? pick(rnd, video)?.id : undefined,
        audioTrackId: rnd() < 0.3 ? pick(rnd, audio)?.id : undefined,
      }),
    );
  },
  generator: (v, rnd) =>
    result(
      'generator',
      addGenerator(v, pick(rnd, ['text', 'shape', 'solid', 'adjustment'] as const), {
        frame: int(rnd, 250),
        duration: 5 + int(rnd, 30),
      }),
    ),
  speed: (v, rnd) =>
    result(
      'speed',
      setSpeed(
        v,
        anyIds(v, rnd).slice(0, 3),
        pick(rnd, [0.5, 1, 1, 2, 1.25]),
        pick(rnd, [undefined, true, false]),
      ),
    ),
  ramp: (v, rnd) => {
    const ids = anyIds(v, rnd).slice(0, 2);
    const ramps: Record<ID, { m: number; v: number }[] | null> = {};
    for (const id of ids) {
      const c = v.clips[id];
      ramps[id] =
        rnd() < 0.3
          ? null
          : [
              { m: c.sourceIn + 0.1, v: 1 },
              { m: c.sourceIn + 0.6, v: pick(rnd, [0.5, 2]) },
            ];
    }
    return result('ramp', setRamp(v, ids, { ramps }, rnd() < 0.2));
  },
  freeze: (v, rnd) => {
    const c = pick(
      rnd,
      // A still of a clip on a locked track is laid over the clip: nothing there makes way for it.
      clipsOf(v).filter((x) => x.type === 'video' && !v.tracks[x.trackId].locked),
    );
    return c
      ? result('freeze', freezeFrame(v, c.id, c.start + int(rnd, c.duration), 1 + int(rnd, 20)))
      : null;
  },
  addTrack: (v, rnd) =>
    rnd() < 0.3 ? result('addTrack', addTrack(v, pick(rnd, ['video', 'audio'] as const))) : null,
  removeTrack: (v, rnd) => {
    const t = pick(rnd, Object.values(v.tracks));
    return t && rnd() < 0.15 ? result('removeTrack', removeTrack(v, t.id)) : null;
  },
  moveTrack: (v, rnd) => {
    const t = pick(rnd, Object.values(v.tracks));
    return t ? result('moveTrack', moveTrack(v, t.id, pick(rnd, [1, -1] as const))) : null;
  },
  link: (v, rnd) => (rnd() < 0.3 ? result('link', linkClips(v, anyIds(v, rnd).slice(0, 3))) : null),
  unlink: (v, rnd) => (rnd() < 0.3 ? result('unlink', unlinkClips(v, anyIds(v, rnd).slice(0, 3))) : null),
  transition: (v, rnd) => {
    const c = anyClip(v, rnd);
    return c
      ? result(
          'transition',
          setTransition(
            v,
            c.id,
            pick(rnd, ['in', 'out'] as const),
            rnd() < 0.3 ? null : makeTransition('dissolve', 8),
          ),
        )
      : null;
  },
  rate: (v, rnd) => {
    if (rnd() > 0.15) return null;
    const [n, d] = pick(rnd, FPS);
    return result('rate', changeFrameRate(v, n, d), true);
  },
};

/** The clips of every sequence but `seq`, and of the sequences that are new. */
function untouched(before: Project, after: Project, seq: ID): string[] {
  const out: string[] = [];
  for (const [id, s] of Object.entries(before.sequences)) {
    if (id === seq) continue;
    if (after.sequences[id] !== s) out.push(`sequence ${id} changed`);
  }
  return out;
}

/** The operations that never lay one clip over another on a track that had no such clips. */
const TIDY = new Set([
  'make',
  'makeOne',
  'apart',
  'place',
  'duplicate',
  'independent',
  'paste',
  'asset',
  'generator',
  'split',
  'trim',
  'rippleTrim',
  'rippleTrimTo',
  'roll',
  'slip',
  'freeze',
  'speed',
]);

/** Whether the picture or the sound of a compound clip plays its sequence as it is. */
const plain = (c: Clip): boolean => c.speed === 1 && !c.ramp && !c.reverse && !c.freeze;

/** How many projects are edited. They are the same on every run; `FUZZ_SEEDS` asks for more of them. */
const SEEDS = Number(process.env.FUZZ_SEEDS ?? 150);

describe('editing projects with compound clips at random', () => {
  it('keeps every project sound, whichever operation runs on whichever timeline', () => {
    const counts: Record<string, number> = {};
    const refusals: Record<string, number> = {};
    for (let seed = 1; seed <= SEEDS; seed++) {
      resetIds();
      const rnd = seeded(seed * 7919);
      let root = deepFreeze(randomProject(rnd, { locks: seed % 3 === 0, speeds: seed % 2 === 0 }));
      expect(faults(root), `seed ${seed}: start`).toEqual([]);
      let clean = overlaps(root).length === 0;
      for (let n = 0; n < 60; n++) {
        const seq = pick(rnd, Object.keys(root.sequences));
        const view = viewOf(root, seq);
        const name = pick(rnd, Object.keys(OPS));
        const step = OPS[name](view, rnd, root);
        if (!step) continue;
        const label = `seed ${seed} step ${n}: ${name} in ${seq}`;
        counts[name] = (counts[name] ?? 0) + 1;
        if (!step.edits.length) {
          refusals[name] = (refusals[name] ?? 0) + 1;
          continue;
        }
        deepFreeze(step.edits);
        const after = applyEdits(view, step.edits);
        const next = rootOf(after);
        expect(faults(next), label).toEqual([]);
        expect(faults(after), label).toEqual([]);
        // The same edits, applied from the main timeline, give the same project.
        expect(rootOf(applyEdits(root, step.edits)), label).toEqual(next);
        // Only the timeline that was edited changed, and what was made new.
        if (!step.global) expect(untouched(root, next, seq), label).toEqual([]);
        if (seq !== MAIN && name !== 'rate') expect(next.markers, label).toBe(root.markers);
        // What an edit adds is there afterwards, where it says.
        for (const e of step.edits) {
          if (e.op === 'addTrack')
            expect(
              sequenceOf(next, e.track.seq)?.tracks[e.track.id],
              `${label}: track ${e.track.id}`,
            ).toBeDefined();
          if (e.op === 'addSequence') expect(sequenceOf(next, e.sequence.id), label).not.toBeNull();
        }
        // The sound of a compound clip stays at normal speed.
        for (const c of everyClip(next)) {
          if (c.seqId != null && c.type === 'audio') expect(plain(c), `${label}: sound ${c.id}`).toBe(true);
        }
        const messy = Object.keys(next.sequences).flatMap((id) =>
          overlaps(viewOf(next, id)).map((o) => `${id}: ${o}`),
        );
        if (clean && TIDY.has(name)) expect(messy, label).toEqual([]);
        clean = messy.length === 0;
        root = deepFreeze(next);
      }
    }
    // Every operation ran, and most of them did something most of the time.
    for (const name of Object.keys(OPS)) {
      expect(counts[name] ?? 0, name).toBeGreaterThan(20);
      expect(refusals[name] ?? 0, name).toBeLessThan(counts[name]);
    }
  });
});
