import { describe, expect, it } from 'vitest';
import {
  addCompoundToTimeline,
  applyEdits,
  clipEnd,
  clipsOnTrack,
  derivedId,
  everyClip,
  hasSourceTime,
  isRefused,
  isVisual,
  linkedIds,
  makeCompound,
  placeClips,
  secondsToFrame,
  slipClips,
  sourceTimeAt,
  splitClips,
  takeApart,
  tracksOf,
  trimClips,
  viewOf,
  visualStateAt,
} from '../src';
import type { Clip, ID, Project, Track } from '../src';
import {
  type Leaf,
  deepFreeze,
  faults,
  int,
  leaves,
  overlaps,
  pick,
  randomProject,
  resetIds,
  seeded,
  some,
} from './compound-random';

const plainTrack = (t: Track): boolean =>
  t.volume === 0 && t.pan === 0 && !t.muted && !t.eq?.enabled && !t.compressor?.enabled;

/** How many projects are tried. They are the same on every run; `FUZZ_SEEDS` asks for more of them. */
const SEEDS = Number(process.env.FUZZ_SEEDS ?? 150);

describe('taking apart compound clips that were trimmed, moved, cut and slipped at random', () => {
  it('puts out the clips each one was showing, frame for frame', () => {
    let taken = 0;
    let cutAtHead = 0;
    let cutAtTail = 0;
    let nested = 0;
    let sounds = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      resetIds();
      const rnd = seeded(seed * 15485863);
      let p = randomProject(rnd, { touching: 0.5, speeds: true, perTrack: 4 });
      // One or two compound clips, the second perhaps holding the first.
      for (let i = 0; i < 2; i++) {
        const all = Object.values(p.clips);
        if (!all.length) break;
        const ids = some(rnd, all, pick(rnd, [0.3, 0.6, 1])).map((c) => c.id);
        const r = makeCompound(p, ids.length ? ids : [pick(rnd, all).id], { now: 1 });
        if (!isRefused(r)) p = applyEdits(p, r.edits);
      }
      // Work on them as an editor would.
      for (let i = 0; i < 6; i++) {
        const halves = Object.values(p.clips).filter((c) => c.seqId != null);
        const h = pick(rnd, halves);
        if (!h) break;
        const both = rnd() < 0.7 ? linkedIds(p, h.id) : [h.id];
        const kind = int(rnd, 6);
        const edits =
          kind === 0
            ? trimClips(p, both, 'start', int(rnd, 31) - 10)
            : kind === 1
              ? trimClips(p, both, 'end', int(rnd, 31) - 20)
              : kind === 2
                ? placeClips(
                    p,
                    both.map((id) => ({
                      id,
                      start: p.clips[id].start + 40 + int(rnd, 200),
                      trackId: p.clips[id].trackId,
                    })),
                  )
                : kind === 3
                  ? splitClips(p, both, h.start + int(rnd, h.duration)).edits
                  : kind === 4
                    ? slipClips(p, both, int(rnd, 21) - 10)
                    : (() => {
                        const r = addCompoundToTimeline(p, h.seqId as ID, { frame: 300 + int(rnd, 200) });
                        return isRefused(r) ? [] : r.edits;
                      })();
        p = applyEdits(p, edits);
      }
      p = deepFreeze(p);
      expect(faults(p), `seed ${seed}`).toEqual([]);
      const tidy = overlaps(p).length === 0;

      for (const h of Object.values(p.clips).filter((c) => c.seqId != null)) {
        const label = `seed ${seed} clip ${h.id}`;
        const r = takeApart(p, h.id);
        // A compound clip on a locked track stays whole.
        if (isRefused(r)) continue;
        taken++;
        const halves = linkedIds(p, h.id)
          .map((id) => p.clips[id])
          .filter((c) => c.seqId === h.seqId);
        // The same edits whoever asks, whichever half is named, however often.
        for (const other of halves) expect(takeApart(p, other.id), label).toEqual(r);
        const q = applyEdits(p, r.edits);
        expect(faults(q), label).toEqual([]);
        expect(applyEdits(q, r.edits), label).toEqual(q);
        if (tidy) expect(overlaps(q), label).toEqual([]);
        for (const half of halves) expect(q.clips[half.id], label).toBeUndefined();
        // New ids, each once.
        const before = new Set(everyClip(p).map((c) => c.id));
        expect(new Set(r.created).size, label).toBe(r.created.length);
        for (const id of r.created) expect(before.has(id), `${label}: ${id} was there`).toBe(false);
        for (const c of everyClip(p)) if (!halves.includes(c)) expect(everyClip(q), label).toContain(c);

        // Exactly the clips in the frames each half shows come out, cut to those frames.
        const inner = viewOf(p, h.seqId as ID);
        const origin = new Map<ID, ID>();
        /** How many of its first frames each copy lost. */
        const head = new Map<ID, number>();
        const expected: ID[] = [];
        for (const half of halves) {
          const n0 = secondsToFrame(half.sourceIn, p.settings);
          const until = n0 + half.duration;
          for (const c of Object.values(inner.clips)) {
            if (isVisual(c.type) !== (half.type === 'video')) continue;
            const s = Math.max(c.start, n0);
            const e = Math.min(clipEnd(c), until);
            if (e <= s) continue;
            const id = derivedId(half.id, c.id);
            expected.push(id);
            origin.set(id, c.id);
            head.set(id, s - c.start);
            const copy = q.clips[id];
            expect(copy, `${label}: copy of ${c.id}`).toBeDefined();
            expect([copy.start, copy.duration], `${label}: copy of ${c.id}`).toEqual([
              half.start + s - n0,
              e - s,
            ]);
            expect(copy.seqId, label).toBe(c.seqId);
            if (c.seqId != null) nested++;
            if (s > c.start) cutAtHead++;
            if (e < clipEnd(c)) cutAtTail++;
            // On each of its frames it shows what the clip inside showed on that frame.
            for (let k = 0; k < e - s; k++) {
              const at = k + s - c.start;
              if (hasSourceTime(c.type))
                expect(sourceTimeAt(copy, k, q), `${label}: ${c.id} frame ${k}`).toBeCloseTo(
                  sourceTimeAt(c, at, p),
                  6,
                );
              expect(visualStateAt(copy, k), `${label}: ${c.id} frame ${k}`).toEqual(visualStateAt(c, at));
            }
            // What ran across a cut is gone, and nothing else. A cut can lie right between two clips.
            const beside = clipsOnTrack(inner, c.trackId).filter((x) => x.enabled && c.enabled);
            const from = c.start === n0 && beside.some((x) => clipEnd(x) === c.start && c.transIn);
            const into = clipEnd(c) === until && beside.some((x) => x.start === clipEnd(c) && x.transIn);
            expect(copy.transIn, label).toEqual(s > c.start || from ? null : c.transIn);
            expect(copy.transOut, label).toEqual(e < clipEnd(c) || into ? null : c.transOut);
            expect(copy.fadeIn, label).toBe(s > c.start ? 0 : Math.min(c.fadeIn, e - s));
            expect(copy.fadeOut, label).toBe(e < clipEnd(c) ? 0 : Math.min(c.fadeOut, e - s));
            // Sound: the first plain track inside goes onto the track of the compound clip's
            // sound, and every other onto a track set as the one inside is.
            if (c.type === 'audio') {
              const was = inner.tracks[c.trackId];
              const outer = p.tracks[half.trackId];
              const on = q.tracks[copy.trackId];
              const shown = (t: Track): boolean =>
                Object.values(inner.clips).some(
                  (x) => x.trackId === t.id && x.start < until && clipEnd(x) > n0,
                );
              const home = tracksOf(inner).audio.find((t) => plainTrack(t) && shown(t));
              const through = (t: Track) => ({
                v: t.volume,
                p: t.pan,
                m: t.muted,
                e: t.eq?.enabled ? t.eq : null,
                c: t.compressor?.enabled ? t.compressor : null,
              });
              expect(through(on), `${label}: sound ${c.id}`).toEqual(
                through(was === home ? outer : { ...was, muted: was.muted || outer.muted }),
              );
              sounds++;
            }
          }
        }
        expect(r.created.slice().sort(), label).toEqual(expected.sort());

        // The picture: on every frame the same clips at the same place in their media, and those
        // that came out of the compound clip in the order they were stacked in.
        const plain = ({ id, localFrame, sourceTime, v }: Leaf): string =>
          JSON.stringify({
            id: origin.get(id) ?? id,
            localFrame: localFrame + (head.get(id) ?? 0),
            sourceTime,
            v,
          });
        const gone = new Set(halves.map((x) => x.id));
        for (
          let f = Math.max(0, Math.min(...halves.map((x) => x.start)) - 3);
          f < Math.max(...halves.map(clipEnd)) + 3;
          f++
        ) {
          const was = leaves(p, f).filter((l) => l.own);
          const now = leaves(q, f).filter((l) => l.own);
          expect(now.map(plain).sort(), `${label} frame ${f}`).toEqual(was.map(plain).sort());
          expect(now.filter((l) => origin.has(l.top)).map(plain), `${label} frame ${f}`).toEqual(
            was.filter((l) => gone.has(l.top)).map(plain),
          );
        }
      }
    }
    expect(taken).toBeGreaterThan(SEEDS);
    expect(Math.min(cutAtHead, cutAtTail, nested, sounds)).toBeGreaterThan(SEEDS / 10);
  });
});
