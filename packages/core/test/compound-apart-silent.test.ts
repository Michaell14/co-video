import { describe, expect, it } from 'vitest';
import {
  applyEdits,
  audioPlan,
  clipEnd,
  clipGainAt,
  derivedId,
  insertClips,
  isRefused,
  linkedIds,
  makeClip,
  makeCompound,
  makeTransition,
  placeClips,
  slipClips,
  sourceTimeAt,
  splitClips,
  takeApart,
  trimClips,
  tracksOf,
  viewOf,
} from '../src';
import type { AudioSend, Clip, ID, Project, Track } from '../src';
import {
  int,
  leaves,
  nextId,
  overlaps,
  pick,
  randomProject,
  resetIds,
  seeded,
  some,
} from './compound-random';

/** How many projects are tried. They are the same on every run; `FUZZ_SEEDS` asks for more of them. */
const SEEDS = Number(process.env.FUZZ_SEEDS ?? 250);

const near = (n: number): number => Math.round(n * 1e6) / 1e6;

/** What a project draws at a frame, bottom to top: each clip, how it lies there and through which fade. */
const seen = (p: Project, frame: number, nameOf: (id: ID) => ID): string =>
  JSON.stringify(
    leaves(p, frame).map(({ id, sourceTime, v, anim, via }) => [nameOf(id), near(sourceTime), v, anim, via]),
  );

/**
 * What a project sounds like at a frame: each file that is playing, where in it, how loud, and what
 * else it goes through on its way out. What leaves the sound as it is is not named.
 */
function heardIn(p: Project): (frame: number) => string {
  const plan = audioPlan(p);
  const buses = new Map(plan.buses.map((b) => [b.key, b]));
  const sends = new Map(plan.sends.map((s) => [s.key, s]));
  const settings = ({ volume, pan, eq, compressor }: Track): unknown[] => [
    ...(volume || pan ? [volume, pan] : []),
    ...(eq?.enabled ? [eq] : []),
    ...(compressor?.enabled ? [compressor] : []),
  ];
  return (frame) => {
    const out: string[] = [];
    for (const { clip, bus, from, to } of plan.voices) {
      if (frame < from || frame >= to) continue;
      let gain = clipGainAt(clip, frame - clip.start);
      const through: unknown[] = [];
      let at = buses.get(bus);
      while (at) {
        through.push(...settings(at.track));
        if (at.into === null) break;
        let send = sends.get(at.into) as AudioSend | undefined;
        while (send && frame >= send.to && send.next) send = sends.get(send.next);
        if (!send || frame < send.from || frame >= send.to) break;
        gain *= clipGainAt(send.clip, frame - send.clip.start);
        if (send.clip.pan) through.push(send.clip.pan);
        at = buses.get(send.into);
      }
      if (at?.into !== null) continue;
      const second = near(sourceTimeAt(clip, frame - clip.start, p));
      out.push(JSON.stringify([clip.assetId, second, clip.speed, near(gain), clip.pan, through]));
    }
    return out.sort().join('\n');
  };
}

describe('taking a compound clip apart', () => {
  it('changes nothing that is seen or heard when it says nothing', () => {
    let quiet = 0;
    const notes = new Map<string, number>();
    for (let seed = 1; seed <= SEEDS; seed++) {
      resetIds();
      const rnd = seeded(seed * 32452843);
      let p = randomProject(rnd, { touching: 0.6, speeds: true, perTrack: 4 });
      for (let i = int(rnd, 2); i >= 0; i--) {
        const all = Object.values(p.clips);
        const ids = some(rnd, all, 0.5).map((c) => c.id);
        const r = makeCompound(p, ids, { now: 1 });
        if (!isRefused(r)) p = applyEdits(p, r.edits);
      }
      const halvesOf = (): Clip[] => Object.values(p.clips).filter((c) => c.seqId != null);
      for (let i = int(rnd, 8); i > 0 && halvesOf().length; i--) {
        const h = pick(rnd, halvesOf());
        const both = rnd() < 0.7 ? linkedIds(p, h.id) : [h.id];
        const kind = int(rnd, 7);
        if (kind === 0) p = applyEdits(p, trimClips(p, both, 'start', 1 + int(rnd, 25)));
        else if (kind === 1) p = applyEdits(p, trimClips(p, both, 'end', -1 - int(rnd, 25)));
        else if (kind === 2) p = applyEdits(p, splitClips(p, both, h.start + int(rnd, h.duration)).edits);
        else if (kind === 3) p = applyEdits(p, slipClips(p, both, int(rnd, 21) - 10));
        else if (kind === 4)
          p = applyEdits(
            p,
            placeClips(p, [{ id: h.id, start: h.start + int(rnd, 90) - 30, trackId: h.trackId }]),
          );
        else if (kind === 5) {
          // The same compound clip once more, on another track and in one group with this one.
          const kin = h.type === 'audio' ? tracksOf(p).audio : tracksOf(p).video;
          const again = {
            ...h,
            id: nextId('h'),
            trackId: pick(rnd, kin).id,
            linkId: h.linkId ?? nextId('g'),
          };
          p = applyEdits(p, [
            { op: 'updateClip', id: h.id, patch: { linkId: again.linkId } },
            ...insertClips(p, [{ ...again, start: h.start + int(rnd, 30) }]).edits.filter(
              (e) => e.op !== 'removeClip' && !(e.op === 'updateClip' && e.id === h.id),
            ),
          ]);
        } else {
          // Something that fades in, right behind it or over it.
          const track = pick(rnd, tracksOf(p).video);
          const start = rnd() < 0.5 ? clipEnd(h) : h.start + int(rnd, h.duration);
          const transIn = rnd() < 0.7 ? makeTransition('dissolve', 8) : null;
          const init = { id: nextId('t'), start, duration: 5 + int(rnd, 30), transIn };
          const on = rnd() < 0.5 && h.type === 'video' ? h.trackId : track.id;
          p = applyEdits(p, insertClips(p, [makeClip('solid', on, init)]).edits);
        }
      }
      if (overlaps(p).length) continue;
      for (const h of halvesOf()) {
        const r = takeApart(p, h.id);
        if (isRefused(r)) continue;
        const what = `seed ${seed}, clip ${h.id}`;
        const q = applyEdits(p, r.edits);
        expect(overlaps(q), what).toEqual([]);
        for (const n of r.notes) {
          const kind = n.replace(/“[^”]*”/g, '“”').replace(/track .* no/, 'track no');
          notes.set(kind, (notes.get(kind) ?? 0) + 1);
        }
        if (r.notes.length || r.dropped.length) continue;
        quiet++;
        const inside = Object.values(viewOf(p, h.seqId as ID).clips);
        const halves = linkedIds(p, h.id).filter((id) => p.clips[id].seqId === h.seqId);
        const origin = new Map(halves.flatMap((id) => inside.map((c) => [derivedId(id, c.id), c.id])));
        const nameOf = (id: ID): ID => origin.get(id) ?? id;
        const [before, after] = [heardIn(p), heardIn(q)];
        const reach = halves.map((id) => p.clips[id]);
        const last = Math.max(...reach.map(clipEnd)) + 10;
        for (let f = Math.max(0, Math.min(...reach.map((c) => c.start)) - 10); f < last; f++) {
          expect(seen(q, f, nameOf), `${what}, seen at ${f}`).toBe(seen(p, f, nameOf));
          expect(after(f), `${what}, heard at ${f}`).toBe(before(f));
        }
      }
    }
    // Every sentence there is comes up, and there is as much of which nothing is said.
    expect(quiet).toBeGreaterThan(SEEDS / 2);
    expect(notes.size).toBe(6);
  });
});
