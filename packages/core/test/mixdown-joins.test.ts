/**
 * The plan of what a project sounds like for documents that no one edited by hand: clips that lie
 * over one another and could carry on the same piece, sequences that show one another in a ring,
 * ids that look like the plan's own keys. And for a compound clip made beside a soloed track, that
 * whoever makes it is told when it changes what is heard.
 */
import { describe, expect, it } from 'vitest';
import {
  MAIN,
  MAX_NEST,
  NOTE_SOLO,
  applyEdits,
  audibleTracks,
  audioPlan,
  clipEnd,
  isRefused,
  makeClip,
  makeCompound,
  makeTrack,
  outermostAt,
  piecesOf,
  secondsToFrame,
  sequenceOf,
  tracksOf,
  viewOf,
} from '../src';
import type { AudioPlan, Clip, Edit, ID, Project, Sequence } from '../src';
import { MEDIA, NOW, RATES } from './compound-helpers';
import { int, pick, randomProject, resetIds, seeded, some } from './compound-random';
import { shuffled, wild, wildProject } from './mixdown-wild';

/** How many documents the random tests try. They are the same on every run; `FUZZ_SEEDS` asks for more. */
const SEEDS = Number(process.env.FUZZ_SEEDS ?? 600);

/** A plan as text, whatever order it lists its parts in: that of the timeline's own clips is the record's. */
const asText = (plan: AudioPlan): string =>
  JSON.stringify(
    [plan.buses, plan.sends, plan.voices].map((list) =>
      [...list].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)),
    ),
  );

/** What sounds at `frame` by the document: each clip of a file with the clips it is reached by, from the outside in. */
function sounding(root: Project, frame: number): string[] {
  const out: string[] = [];
  const walk = (view: Project, at: number, way: string, path: ID[]): void => {
    const audible = audibleTracks(view);
    for (const c of Object.values(view.clips)) {
      if (!c.enabled || c.audioMuted || !audible.has(c.trackId) || at < c.start || at >= clipEnd(c)) continue;
      const local = at - c.start;
      if (c.seqId == null) out.push(`${way}${c.id} at ${local}`);
      else if (
        c.speed === 1 &&
        !path.includes(c.seqId) &&
        path.length <= MAX_NEST &&
        sequenceOf(root, c.seqId)
      )
        walk(viewOf(root, c.seqId), secondsToFrame(c.sourceIn, root.settings) + local, `${way}${c.id} > `, [
          ...path,
          c.seqId,
        ]);
    }
  };
  walk(root, frame, '', [root.seq]);
  return out.sort();
}

/** The same by the plan: each voice that sounds there, with the one piece of every run on its way out that lies there. */
function planned(plan: AudioPlan, frame: number): string[] {
  const buses = new Map(plan.buses.map((b) => [b.key, b]));
  return plan.voices
    .filter((v) => frame >= v.from && frame < v.to)
    .map((v) => {
      let way = `${v.clip.id} at ${frame - v.clip.start}`;
      let last: string | null = null;
      for (let bus = buses.get(v.bus)!; bus.into !== null;) {
        const under = piecesOf(plan, bus.into).filter((s) => frame >= s.from && frame < s.to);
        expect(under).toHaveLength(1);
        way = `${under[0].clip.id} > ${way}`;
        last = under[0].key;
        bus = buses.get(under[0].into)!;
      }
      expect(outermostAt(plan, v, frame)?.key ?? null).toBe(last);
      return way;
    })
    .sort();
}

describe('documents no one edited by hand', () => {
  it('are heard as they lie, each clip through the clips over it, however their pieces carry on one another', () => {
    let joined = 0;
    let inside = 0;
    let compared = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      const rnd = seeded(seed * 15485867);
      const fps = pick(rnd, RATES);
      const sequences = wild(rnd, fps, false);
      const p = wildProject(sequences, fps);
      const plan = audioPlan(p);
      const cuts = plan.sends.filter((s) => s.next !== undefined);
      joined += cuts.length;
      inside += cuts.filter((s) => s.key.includes('/')).length;
      for (let frame = 0; frame < 90; frame++) {
        const want = sounding(p, frame);
        expect(planned(plan, frame), `seed ${seed} frame ${frame}`).toEqual(want);
        compared += want.length;
      }
      // A clip that is switched off or muted is as good as not there, wherever it lies.
      const without: Record<ID, Sequence> = {};
      for (const [id, q] of Object.entries(sequences)) {
        const on = Object.entries(q.clips).filter(([, c]) => c.enabled && !c.audioMuted);
        without[id] = { ...q, clips: Object.fromEntries(on) };
      }
      const less = asText(audioPlan(wildProject(without, fps)));
      expect(less, `seed ${seed}`).toBe(asText(plan));
    }
    expect(joined).toBeGreaterThan(SEEDS / 2);
    expect(inside).toBeGreaterThan(SEEDS / 20);
    expect(compared).toBeGreaterThan(SEEDS * 10);
  });

  it('are heard over all of their own frames with crossfades at any of them, and through one piece at a time', () => {
    const within = (list: string[]): string[] => list.map((way) => way.replace(/ at -?[\d.]+$/, ''));
    let joined = 0;
    let more = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      const rnd = seeded(seed * 86028121);
      const fps = pick(rnd, RATES);
      const sequences = wild(rnd, fps, false);
      for (const { clips } of Object.values(sequences))
        for (const c of Object.values(clips))
          if (rnd() < 0.5) c.transIn = { type: 'crossfade', duration: 1 + int(rnd, 12), params: {} };
      const p = wildProject(sequences, fps);
      const plan = audioPlan(p);
      joined += plan.sends.filter((s) => s.next !== undefined).length;
      for (let frame = 0; frame < 90; frame++) {
        const want = within(sounding(p, frame));
        const got = within(planned(plan, frame));
        expect(got, `seed ${seed} frame ${frame}`).toEqual(expect.arrayContaining(want));
        more += got.length - want.length;
      }
    }
    expect(joined).toBeGreaterThan(SEEDS / 2);
    // And some of them beyond those, where they fade.
    expect(more).toBeGreaterThan(SEEDS);
  });

  it('have one plan for everyone, and one thing to each key, also where ids look like keys', () => {
    let left = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      const rnd = seeded(seed * 32452843);
      const fps = pick(rnd, RATES);
      const sequences = wild(rnd, fps, true);
      const plan = audioPlan(wildProject(sequences, fps));
      const other: Record<ID, Sequence> = {};
      for (const [id, s] of Object.entries(shuffled(rnd, sequences)))
        other[id] = { ...s, tracks: shuffled(rnd, s.tracks), clips: shuffled(rnd, s.clips) };
      expect(asText(audioPlan(wildProject(other, fps))), `seed ${seed}`).toBe(asText(plan));

      const clips = [...plan.sends, ...plan.voices].map((x) => x.key);
      expect(new Set(clips).size, `seed ${seed}`).toBe(clips.length);
      const buses = new Set(plan.buses.map((b) => b.key));
      expect(buses.size, `seed ${seed}`).toBe(plan.buses.length);
      for (const x of plan.sends) expect(buses.has(x.into)).toBe(true);
      for (const v of plan.voices) expect(buses.has(v.bus)).toBe(true);
      for (const b of plan.buses) if (b.into !== null) expect(piecesOf(plan, b.into)[0].key).toBe(b.into);
      // A run is one stretch without a hole, each piece naming the ones beside it, also where a
      // piece that would carry it on has no key to be had.
      const sends = new Map(plan.sends.map((x) => [x.key, x]));
      for (const x of plan.sends) {
        const next = x.next === undefined ? undefined : sends.get(x.next);
        if (x.next !== undefined)
          expect([next?.from, next?.prev, next?.mix, next?.into]).toEqual([x.to, x.key, x.mix, x.into]);
        if (x.prev !== undefined) expect(sends.get(x.prev)?.next).toBe(x.key);
        if (x.mix === undefined) expect([x.prev, x.next]).toEqual([undefined, undefined]);
      }
      // Where two things would have had one key, one of them is not there.
      left += Object.values(sequences[MAIN].clips).filter((c) => c.id.includes('/')).length;
    }
    expect(left).toBeGreaterThan(SEEDS / 2);
  });

  it('end a run at a piece whose key something else has, and leave out what follows it', () => {
    const fps = [30, 1] as const;
    const sequence = (id: ID, clips: Clip[]): Sequence => ({
      id,
      name: id,
      createdAt: 0,
      tracks: { [`t-${id}`]: { ...makeTrack('audio', 0, undefined, id), id: `t-${id}` } },
      clips: Object.fromEntries(clips.map((c) => [c.id, { ...c, trackId: `t-${id}` }])),
      markers: {},
    });
    const shows = (id: ID, seqId: ID, start: number, duration: number): Clip =>
      makeClip('audio', '', { id, seqId, assetId: null, start, duration, sourceIn: start / 30 });
    const file = (id: ID, start: number, duration: number): Clip =>
      makeClip('audio', '', { id, assetId: MEDIA.id, start, duration });
    const inside = {
      s1: sequence('s1', [shows('a', 's2', 0, 10), shows('b', 's2', 10, 10), shows('c', 's2', 20, 10)]),
      s2: sequence('s2', [file('z', 0, 40)]),
    };
    const plan = (first: ID): AudioPlan => {
      const main = sequence(MAIN, [shows('C', 's1', 0, 30), file(first, 40, 5)]);
      return audioPlan(wildProject({ [MAIN]: main, ...inside }, fps));
    };
    expect(plan('other').sends.map((s) => s.key)).toEqual(['C', 'C/a', 'C/b', 'C/c']);
    // The clip of the timeline has the key that the second piece would have. Two stretches with a
    // hole between them are no run, and the third is not heard through the second's place.
    const cut = plan('C/b');
    expect(cut.sends.map((s) => [s.key, s.mix, s.prev, s.next])).toEqual([
      ['C', undefined, undefined, undefined],
      ['C/a', undefined, undefined, undefined],
    ]);
    expect(cut.voices.map((v) => [v.key, v.from, v.to])).toEqual([
      ['C/b', 40, 45],
      ['C/a/z', 0, 10],
    ]);
  });
});

describe('a compound clip made while a track is soloed', () => {
  /** What is heard, frame by frame: which clip of a file at which of its frames. */
  const heard = (p: Project): string => {
    const plan = audioPlan(p);
    const out: string[] = [];
    for (let f = 0; f < 400; f++)
      out.push(
        plan.voices
          .filter((v) => f >= v.from && f < v.to)
          .map((v) => `${v.clip.id}@${f - v.clip.start}`)
          .sort()
          .join(),
      );
    return out.join('|');
  };

  it('comes with the sentence on solo wherever it changes what is heard, and nowhere else changes it', () => {
    let changed = 0;
    let silenced = 0;
    let plain = 0;
    for (let seed = 1; seed <= SEEDS / 2; seed++) {
      resetIds();
      const rnd = seeded(seed * 49979687);
      let p = randomProject(rnd, { touching: 0.6 });
      const solos = some(rnd, tracksOf(p).audio, pick(rnd, [0, 0.3, 0.6]));
      p = applyEdits(
        p,
        solos.map((t): Edit => ({ op: 'updateTrack', id: t.id, patch: { solo: true } })),
      );
      const ids = some(rnd, Object.values(p.clips), pick(rnd, [0.3, 0.7])).map((c) => c.id);
      const r = makeCompound(p, ids, { now: NOW });
      if (isRefused(r)) continue;
      const q = applyEdits(p, r.edits);
      if (heard(q) === heard(p)) {
        if (!solos.length) plain++;
        continue;
      }
      expect(r.notes, `seed ${seed}`).toContain(NOTE_SOLO);
      changed++;
      if (audioPlan(p).voices.length && !audioPlan(q).voices.length) silenced++;
    }
    // It happens, down to nothing being heard at all any more; and without a solo it never does.
    expect(changed).toBeGreaterThan(SEEDS / 20);
    expect(silenced).toBeGreaterThan(0);
    expect(plain).toBeGreaterThan(SEEDS / 20);
  });
});
