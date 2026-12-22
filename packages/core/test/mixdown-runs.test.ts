/**
 * Runs in the plan of what a project sounds like: compound clips that continue one another on a
 * track play their sequence once. What makes a run, what a run looks like in the plan at every
 * depth and from every timeline, and what it costs to find them.
 */
import { describe, expect, it } from 'vitest';
import {
  MAIN,
  MAX_NEST,
  PLAN_LIMIT,
  applyEdits,
  audioPlan,
  changeFrameRate,
  clipEnd,
  emptyProject,
  framesToSeconds,
  heardThrough,
  makeClip,
  makeTrack,
  piecesOf,
  placeClips,
  rollEdit,
  secondsToFrame,
  sequenceOf,
  slipClips,
  splitClips,
  trimClips,
  viewOf,
} from '../src';
import type { AudioPlan, Clip, Edit, ID, Project, Sequence, Track } from '../src';
import { MEDIA, clip, make, put, stage } from './compound-helpers';
import { distance, runsAmong } from './mixdown-helpers';

const NTSC = { fpsNum: 30000, fpsDen: 1001 };
const RATES = [
  ['at 30 frames a second', { fpsNum: 30, fpsDen: 1 }],
  ['at 29.97', NTSC],
] as const;

const apply = (p: Project, edits: Edit[]): Project => applyEdits(p, edits);
const patch = (p: Project, id: ID, change: Partial<Clip>): Project =>
  apply(p, [{ op: 'updateClip', id, patch: change }]);
const keys = (list: readonly { key: string }[]): string[] => list.map((x) => x.key);
const voice = (plan: AudioPlan, key: string) => {
  const v = plan.voices.find((x) => x.key === key);
  if (!v) throw new Error(`no voice ${key}`);
  return v;
};

/** The runs of a plan as it has them: the keys of the pieces of each, in the order the plan lists them. */
function runsIn(plan: AudioPlan): string[][] {
  const runs = new Map<string, string[]>();
  for (const s of plan.sends) {
    const run = runs.get(s.mix ?? s.key);
    if (run) run.push(s.key);
    else runs.set(s.mix ?? s.key, [s.key]);
  }
  return [...runs.values()];
}

/** A plan holds together: every key once, and everything it names is there, the neighbours of a piece too. */
function sound(plan: AudioPlan): void {
  const buses = new Map(plan.buses.map((b) => [b.key, b]));
  const sends = new Map(plan.sends.map((s) => [s.key, s]));
  expect(buses.size).toBe(plan.buses.length);
  expect(sends.size).toBe(plan.sends.length);
  expect(new Set(keys(plan.voices)).size).toBe(plan.voices.length);
  for (const b of plan.buses) {
    if (b.into === null) continue;
    // A track of a compound clip plays into a send that is the first piece of its run, or the only one.
    const into = sends.get(b.into);
    expect(into, b.key).toBeDefined();
    expect(into!.mix ?? into!.key, b.key).toBe(into!.key);
    expect(b.key.startsWith(`${b.into}/`), b.key).toBe(true);
  }
  for (const s of plan.sends) {
    expect(buses.has(s.into), s.key).toBe(true);
    expect(s.to).toBeGreaterThan(s.from);
    expect(s.mix === undefined, s.key).toBe(s.prev === undefined && s.next === undefined);
    if (s.prev !== undefined)
      expect(sends.get(s.prev), s.key).toMatchObject({ next: s.key, to: s.from, mix: s.mix, into: s.into });
    if (s.next !== undefined)
      expect(sends.get(s.next), s.key).toMatchObject({ prev: s.key, from: s.to, mix: s.mix, into: s.into });
    if (s.mix !== undefined) expect(s.prev === undefined, s.key).toBe(s.mix === s.key);
  }
  for (const v of plan.voices) {
    expect(buses.has(v.bus), v.key).toBe(true);
    expect(v.to).toBeGreaterThan(v.from);
  }
}

/**
 * `stage()` with two sound clips side by side on `a1`, `x` over frames 100 to 150 and `y` over 150
 * to 200, made into one compound clip `C`: its sound lies on `a1` over frames 100 to 200, and
 * `inner` is the one track of its sequence.
 */
function pair(settings = {}) {
  const p = put(stage({}, settings), clip('x', 'audio', 'a1', 100, 50), clip('y', 'audio', 'a1', 150, 50));
  const m = make(p, ['x', 'y']);
  const C = (m.snd as Clip).id;
  const inner = Object.keys(sequenceOf(m.q, m.seq)!.tracks)[0];
  return { p, q: m.q, seq: m.seq, C, inner };
}

/**
 * `q` with the compound clip `id` cut at each of `frames`, by the operation an editor cuts with.
 * `ids` are the pieces from first to last: the first keeps the id, the others have new ones.
 */
function pieces(q: Project, id: ID, frames: number[]): { cut: Project; ids: ID[] } {
  let cut = q;
  const ids = [id];
  for (const frame of frames) {
    const r = splitClips(cut, [ids[ids.length - 1]], frame);
    expect(r.created.length).toBe(1);
    cut = apply(cut, r.edits);
    ids.push(r.created[0]);
  }
  return { cut, ids };
}

/**
 * A project put together by hand: for each sequence its clips, each on the sound track its
 * `trackId` names, which is made for it. `MAIN` is the timeline played.
 */
function built(seqs: Record<ID, Clip[]>, settings: object = {}): Project {
  const sequences: Record<ID, Sequence> = {};
  for (const [id, clips] of Object.entries(seqs)) {
    const tracks: Record<ID, Track> = {};
    for (const c of clips)
      tracks[c.trackId] ??= {
        ...makeTrack('audio', Object.keys(tracks).length, undefined, id),
        id: c.trackId,
      };
    sequences[id] = {
      id,
      name: id,
      createdAt: 0,
      tracks,
      clips: Object.fromEntries(clips.map((c) => [c.id, c])),
      markers: {},
    };
  }
  const main = sequences[MAIN];
  return {
    ...emptyProject(settings),
    assets: { [MEDIA.id]: MEDIA },
    tracks: main.tracks,
    clips: main.clips,
    sequences,
  };
}
/** A clip that plays the file. */
const leaf = (id: ID, trackId: ID, start: number, duration: number): Clip =>
  makeClip('audio', trackId, { id, assetId: MEDIA.id, start, duration });
/** The sound of a compound clip that shows `seqId` from its frame `from` on, at 30 frames a second. */
const shows = (
  id: ID,
  trackId: ID,
  seqId: ID,
  start: number,
  duration: number,
  from = 0,
  init: Partial<Clip> = {},
): Clip => makeClip('audio', trackId, { id, seqId, start, duration, sourceIn: from / 30, ...init });

describe('a compound clip that is cut', () => {
  for (const [name, settings] of RATES) {
    it(`is a run of its pieces that plays what it played, through what it played it through, ${name}`, () => {
      const { q, C } = pair(settings);
      const whole = audioPlan(q);
      for (const frames of [[130], [150], [101, 199], [120, 150, 151, 180]]) {
        const { cut, ids } = pieces(q, C, frames);
        const plan = audioPlan(cut);
        sound(plan);
        // Every piece is a send over its own frames, and names the first piece and its neighbours.
        const edges = [100, ...frames, 200];
        expect(plan.sends).toEqual(
          ids.map((id, i) => ({
            key: id,
            clip: cut.clips[id],
            into: 'a1',
            from: edges[i],
            to: edges[i + 1],
            mix: C,
            ...(i > 0 ? { prev: ids[i - 1] } : {}),
            ...(i < ids.length - 1 ? { next: ids[i + 1] } : {}),
          })),
        );
        // The tracks and the voices are those of the clip that was not cut: the same keys, the
        // same frames, and the very same tracks and clips.
        expect(plan.buses).toEqual(whole.buses);
        expect(plan.voices).toEqual(whole.voices);
        plan.buses.forEach((b, i) => expect(b.track).toBe(whole.buses[i].track));
        plan.voices.forEach((v, i) => expect(v.clip).toBe(whole.voices[i].clip));
        expect(piecesOf(plan, C)).toEqual(plan.sends);
        for (const id of ids.slice(1)) expect(piecesOf(plan, id)).toEqual([]);
      }
    });
  }

  it('stays a run of however many pieces', () => {
    const { q, C } = pair();
    const frames = Array.from({ length: 49 }, (_, i) => 102 + i * 2);
    const { cut, ids } = pieces(q, C, frames);
    const plan = audioPlan(cut);
    sound(plan);
    expect(runsIn(plan)).toEqual([ids]);
    expect(plan.sends.length).toBe(50);
    expect(plan.buses).toEqual(audioPlan(q).buses);
    expect(plan.voices).toEqual(audioPlan(q).voices);
    // Each piece lets through the one clip that sounds in its two frames.
    ids.forEach((id, i) => {
      const from = 100 + i * 2;
      expect(heardThrough(plan, id)).toEqual([
        { voice: voice(plan, `${C}/${from < 150 ? 'x' : 'y'}`), from, to: from + 2 },
      ]);
    });
  });

  for (const [name, settings] of RATES) {
    it(`is a run as long as its pieces are moved, slipped and cut together, and no longer when one of them is, ${name}`, () => {
      const { q, C, inner } = pair(settings);
      // Trimmed at both ends, so that there is something to slip into and to trim out to.
      let base = apply(q, trimClips(q, [C], 'start', 10));
      base = apply(base, trimClips(base, [C], 'end', -10));
      const { cut, ids } = pieces(base, C, [140, 170]);
      const [A, B, D] = ids;
      const whole = audioPlan(base);
      const run = (p: Project): string[][] => {
        sound(audioPlan(p));
        return runsIn(audioPlan(p));
      };
      expect(run(cut)).toEqual([[A, B, D]]);

      // A cut moved between two pieces: the same run, the same voices.
      const rolled = apply(cut, rollEdit(cut, A, B, 9));
      expect([rolled.clips[A].duration, rolled.clips[B].start]).toEqual([39, 149]);
      expect(run(rolled)).toEqual([[A, B, D]]);
      expect(audioPlan(rolled).voices).toEqual(whole.voices);
      audioPlan(rolled).voices.forEach((v, i) => expect(v.clip).toBe(whole.voices[i].clip));

      // All of them moved as one, to another track: one run there, every clip inside that much later.
      const moved = apply(
        cut,
        placeClips(
          cut,
          ids.map((id) => ({ id, start: cut.clips[id].start + 37, trackId: 'a2' })),
        ),
      );
      expect(run(moved)).toEqual([[A, B, D]]);
      expect(audioPlan(moved).voices.map((v) => [v.key, v.from, v.to])).toEqual(
        whole.voices.map((v) => [v.key, v.from + 37, v.to + 37]),
      );
      // All of them slipped as one: one run, at another place of the sequence.
      const slipped = apply(cut, slipClips(cut, ids, 4));
      expect(run(slipped)).toEqual([[A, B, D]]);
      expect(voice(audioPlan(slipped), `${C}/x`).clip.start).toBe(96);

      // One of them moved, slipped or trimmed by itself carries on nothing and is carried on by nothing.
      const alone: [string, Project, string[][]][] = [
        [
          'the last moved a frame on',
          apply(cut, placeClips(cut, [{ id: D, start: 171, trackId: 'a1' }])),
          [[A, B], [D]],
        ],
        [
          'the last on another track',
          apply(cut, placeClips(cut, [{ id: D, start: 170, trackId: 'a2' }])),
          [[A, B], [D]],
        ],
        ['the middle one slipped', apply(cut, slipClips(cut, [B], 3)), [[A], [B], [D]]],
        ['the first trimmed at its end', apply(cut, trimClips(cut, [A], 'end', -1)), [[A], [B, D]]],
        ['the last trimmed at its start', apply(cut, trimClips(cut, [D], 'start', 2)), [[A, B], [D]]],
      ];
      for (const [what, next, want] of alone) {
        expect(run(next), what).toEqual(want);
        const plan = audioPlan(next);
        // Each run has tracks of its own, under the key of its first piece.
        expect(keys(plan.buses.filter((b) => b.into !== null)).sort(), what).toEqual(
          want.map((r) => `${r[0]}/${inner}`).sort(),
        );
      }
      // Trimmed back out to where it was, it carries on again.
      const back = apply(cut, trimClips(cut, [A], 'end', -1));
      expect(run(apply(back, trimClips(back, [A], 'end', 1)))).toEqual([[A, B, D]]);
      // The first piece deleted: the run begins at the second, and has its keys from that.
      const headless = apply(cut, [{ op: 'removeClip', id: A }]);
      expect(run(headless)).toEqual([[B, D]]);
      expect(keys(audioPlan(headless).voices).sort()).toEqual([`${B}/x`, `${B}/y`]);
    });
  }
});

describe('what makes a compound clip carry on another', () => {
  /** `C` over frames 100 to 150 and `D` over 150 to 200, the two pieces of a cut, and a second sequence to show. */
  function cutPair() {
    const { q, C, inner, seq } = pair();
    const withOther = put(q, clip('w', 'audio', 'a2', 300, 100));
    const other = make(withOther, ['w']);
    const base = apply(other.q, [{ op: 'removeClip', id: (other.snd as Clip).id }]);
    const { cut, ids } = pieces(base, C, [150]);
    return { cut, C, D: ids[1], inner, seq, other: other.seq };
  }
  const frame = 1 / 30;

  it('is its track, its sequence, the frame it begins on and the frame of the sequence it shows there, each by itself', () => {
    const { cut, C, D, inner, other } = cutPair();
    expect(runsIn(audioPlan(cut))).toEqual([[C, D]]);
    const at = cut.clips[D].sourceIn;
    const apartBy: [string, Partial<Clip>][] = [
      ['another track', { trackId: 'a2' }],
      ['another sequence', { seqId: other }],
      ['a gap of one frame', { start: 151, sourceIn: at + frame }],
      ['one frame over the other', { start: 149, sourceIn: at - frame }],
      ['the sequence a frame on', { sourceIn: at + frame }],
      ['the sequence a frame back', { sourceIn: at - frame }],
    ];
    for (const [what, change] of apartBy) {
      const next = patch(cut, D, change);
      const plan = audioPlan(next);
      sound(plan);
      expect(runsIn(plan), what).toEqual([[C], [D]]);
      expect(
        plan.sends.every((s) => s.mix === undefined && s.prev === undefined && s.next === undefined),
      ).toBe(true);
      // Each plays its sequence for itself.
      expect(
        plan.buses.some((b) => b.key === `${C}/${inner}`),
        what,
      ).toBe(true);
      expect(plan.buses.filter((b) => b.into === D).length, what).toBe(1);
      // The same holds for the one before it: what is changed there breaks the run as well.
      if (change.start === undefined) {
        const before =
          change.sourceIn === undefined
            ? change
            : { sourceIn: cut.clips[C].sourceIn + (change.sourceIn - at) };
        expect(runsIn(audioPlan(patch(cut, C, before))).length, `${what}, of the first`).toBe(2);
      }
    }
    // Less than half a frame of the sequence is no other frame of it: the pieces show what they showed.
    for (const by of [0.3, -0.3]) {
      const next = patch(cut, D, { sourceIn: at + by * frame });
      expect(runsIn(audioPlan(next))).toEqual([[C, D]]);
      expect(audioPlan(next).voices).toEqual(audioPlan(cut).voices);
    }
  });

  it('is that both are heard: not switched off, not muted, at normal speed forwards, not held and on no ramp, and their sequence there', () => {
    const { cut, C, D } = cutPair();
    const ramp = [
      { m: 3.4, v: 1 },
      { m: 4, v: 2 },
    ];
    const silent: [string, Partial<Clip>][] = [
      ['switched off', { enabled: false }],
      ['muted', { audioMuted: true }],
      ['faster', { speed: 2 }],
      ['slower', { speed: 0.5 }],
      ['backwards', { reverse: true }],
      ['held', { freeze: true }],
      ['on a ramp', { ramp }],
      ['without its sequence', { seqId: 'nowhere' }],
    ];
    for (const [what, change] of silent) {
      // The second piece: the first is a compound clip by itself, as if the other were not there.
      let plan = audioPlan(patch(cut, D, change));
      sound(plan);
      expect(runsIn(plan), what).toEqual([[C]]);
      expect(plan.sends[0].mix, what).toBeUndefined();
      expect(
        plan.voices.map((v) => [v.key, v.from, v.to]),
        what,
      ).toEqual([[`${C}/x`, 100, 150]]);
      // The first piece: the second is, and what plays has its key by that one.
      plan = audioPlan(patch(cut, C, change));
      sound(plan);
      expect(runsIn(plan), what).toEqual([[D]]);
      expect(
        plan.voices.map((v) => [v.key, v.from, v.to]),
        what,
      ).toEqual([[`${D}/y`, 150, 200]]);
    }
    // The middle one of three: the pieces on either side of it do not meet, and are two.
    const three = pieces(cut, D, [170]);
    const E = three.ids[1];
    for (const [what, change] of silent) {
      const plan = audioPlan(patch(three.cut, D, change));
      sound(plan);
      expect(runsIn(plan), what).toEqual([[C], [E]]);
    }
    // A track that is not heard has no run, and a clip that keeps its pitch at normal speed is as any other.
    const muted = apply(cut, [{ op: 'updateTrack', id: 'a1', patch: { muted: true } }]);
    expect(audioPlan(muted).sends).toEqual([]);
    expect(runsIn(audioPlan(patch(cut, D, { keepPitch: true })))).toEqual([[C, D]]);
    // Their own level, fades and pan make no difference to whether they are a run.
    const shaped = patch(patch(cut, D, { volume: -6, pan: 0.5, fadeOut: 10 }), C, { fadeIn: 10 });
    expect(runsIn(audioPlan(shaped))).toEqual([[C, D]]);
    expect(audioPlan(shaped).voices).toEqual(audioPlan(cut).voices);
  });

  for (const [name, settings] of RATES) {
    it(`goes by the frame of the sequence a piece begins on, also where that is between two frames, ${name}`, () => {
      // A compound clip that begins three tenths of a frame into a frame of its sequence, as a
      // change of frame rate leaves one. Cut, each piece begins as far into a frame, and they are a run.
      const { q, C } = pair(settings);
      const off = patch(q, C, { sourceIn: q.clips[C].sourceIn + framesToSeconds(0.3, q.settings) });
      expect(audioPlan(off).voices).toEqual(audioPlan(q).voices);
      for (const frames of [[101], [137], [150], [120, 121, 177]]) {
        const { cut, ids } = pieces(off, C, frames);
        for (const id of ids) {
          const into = (cut.clips[id].sourceIn * cut.settings.fpsNum) / cut.settings.fpsDen;
          expect(Math.abs(into - Math.round(into))).toBeGreaterThan(0.25);
        }
        const plan = audioPlan(cut);
        sound(plan);
        expect(runsIn(plan)).toEqual([ids]);
        expect(plan.voices).toEqual(audioPlan(off).voices);
      }
      // Through real changes of the frame rate, with the pieces cut before and after: whatever
      // they are rounded to, the plan has the runs the slow way finds.
      let p = pieces(q, C, [117, 150, 163]).cut;
      let runs = 0;
      for (const [fpsNum, fpsDen] of [
        [24, 1],
        [30000, 1001],
        [25, 1],
        [60000, 1001],
        [30, 1],
      ] as const) {
        p = apply(p, changeFrameRate(p, fpsNum, fpsDen));
        const first = Object.values(p.clips).find((c) => c.seqId != null && c.duration > 4)!;
        p = apply(p, splitClips(p, [first.id], first.start + 2).edits);
        const plan = audioPlan(p);
        sound(plan);
        const want = runsAmong(
          p,
          Object.values(p.clips).filter((c) => c.seqId != null),
        ).map((run) => run.map((c) => c.id));
        expect(runsIn(plan), `${fpsNum}/${fpsDen}`).toEqual(want);
        // Where two pieces are a run, the second shows the frame of the sequence that follows the first's last.
        for (const run of want)
          for (let i = 1; i < run.length; i++)
            expect(distance(p, p.clips[run[i]])).toBe(distance(p, p.clips[run[i - 1]]));
        runs += want.filter((run) => run.length > 1).length;
      }
      expect(runs).toBeGreaterThan(3);
    });
  }
});

describe('runs inside compound clips', () => {
  /**
   * `main` shows `s1` over frames 0 to 120 in the pieces `O` (to 60) and `O2`. `s1` has the clip
   * `k` over all of it on one track and on another the pieces `I1` (10 to 40), `I2` (to 90) and
   * `I3` (to 110) of a compound clip that shows `s2` from its start. `s2` has `a` over its frames
   * 0 to 50 and `b` over 50 to 100.
   */
  const inside = {
    s1: [
      leaf('k', 't1', 0, 120),
      shows('I1', 't2', 's2', 10, 30, 0),
      shows('I2', 't2', 's2', 40, 50, 30),
      shows('I3', 't2', 's2', 90, 20, 80),
    ],
    s2: [leaf('a', 'u', 0, 50), leaf('b', 'u', 50, 50)],
  };
  const nested = (): Project =>
    built({ [MAIN]: [shows('O', 'm', 's1', 0, 60, 0), shows('O2', 'm', 's1', 60, 60, 60)], ...inside });

  it('are runs at every depth, under the key of the run they are in', () => {
    const p = nested();
    const plan = audioPlan(p);
    sound(plan);
    expect(runsIn(plan)).toEqual([
      ['O', 'O2'],
      ['O/I1', 'O/I2', 'O/I3'],
    ]);
    expect(keys(plan.buses).sort()).toEqual(['O/I1/u', 'O/t1', 'O/t2', 'm']);
    expect(plan.voices.map((v) => [v.key, v.bus, v.from, v.to])).toEqual([
      ['O/k', 'O/t1', 0, 120],
      ['O/I1/a', 'O/I1/u', 10, 60],
      ['O/I1/b', 'O/I1/u', 60, 110],
    ]);
    // The pieces inside are heard over their own frames, whatever the cut of the one around them.
    expect(plan.sends.filter((s) => s.mix === 'O/I1').map((s) => [s.key, s.into, s.from, s.to])).toEqual([
      ['O/I1', 'O/t2', 10, 40],
      ['O/I2', 'O/t2', 40, 90],
      ['O/I3', 'O/t2', 90, 110],
    ]);
    // It is the plan of the clip that is not cut, with one send more.
    const whole = built({ [MAIN]: [shows('O', 'm', 's1', 0, 120, 0)], ...inside });
    expect(plan.voices).toEqual(audioPlan(whole).voices);
    expect(plan.buses).toEqual(audioPlan(whole).buses);
    expect(plan.sends.filter((s) => s.key.includes('/'))).toEqual(audioPlan(whole).sends.slice(1));
    // And of that clip cut by the editor's own operation, the voices are the very clips.
    const { cut } = pieces(whole, 'O', [33, 60, 61, 95]);
    sound(audioPlan(cut));
    expect(audioPlan(cut).voices).toEqual(audioPlan(whole).voices);
    audioPlan(cut).voices.forEach((v, i) => expect(v.clip).toBe(audioPlan(whole).voices[i].clip));
  });

  it('are runs from whichever timeline is played', () => {
    const p = nested();
    const one = audioPlan(viewOf(p, 's1'));
    sound(one);
    expect(runsIn(one)).toEqual([['I1', 'I2', 'I3']]);
    expect(keys(one.buses).sort()).toEqual(['I1/u', 't1', 't2']);
    expect(one.voices.map((v) => [v.key, v.from, v.to])).toEqual([
      ['k', 0, 120],
      ['I1/a', 10, 60],
      ['I1/b', 60, 110],
    ]);
    const two = audioPlan(viewOf(p, 's2'));
    expect(two.sends).toEqual([]);
    expect(keys(two.voices)).toEqual(['a', 'b']);
  });

  it('begin with the first piece that is shown at all', () => {
    // Shown from frame 50 of `s1` on, for 50 frames: `I1` lies before that, and the run is `I2` and `I3`.
    const p = built({ [MAIN]: [shows('O', 'm', 's1', 0, 50, 50)], ...inside });
    const plan = audioPlan(p);
    sound(plan);
    expect(runsIn(plan)).toEqual([['O'], ['O/I2', 'O/I3']]);
    expect(plan.voices.map((v) => [v.key, v.from, v.to])).toEqual([
      ['O/k', 0, 50],
      ['O/I2/a', 0, 10],
      ['O/I2/b', 10, 50],
    ]);
    // Shown up to frame 40 of `s1`: `I1` alone, which is then no run of several.
    const early = audioPlan(built({ [MAIN]: [shows('O', 'm', 's1', 0, 40, 0)], ...inside }));
    expect(runsIn(early)).toEqual([['O'], ['O/I1']]);
    expect(early.sends[1].mix).toBeUndefined();
  });

  it('go as deep as compound clips do, and are silent together where they would go deeper', () => {
    // Six sequences, each shown by the one above it in two pieces.
    const seqs: Record<ID, Clip[]> = {};
    const names = [MAIN, 'd1', 'd2', 'd3', 'd4', 'd5', 'd6'];
    names.forEach((id, level) => {
      seqs[id] = [leaf(`own:${id}`, `t:${id}`, 0, 100)];
      if (level + 1 < names.length)
        seqs[id].push(
          shows(`${id}.a`, `c:${id}`, names[level + 1], 0, 40, 0),
          shows(`${id}.b`, `c:${id}`, names[level + 1], 40, 60, 40),
        );
    });
    const p = built(seqs);
    for (const [from, seq] of names.entries()) {
      const plan = audioPlan(viewOf(p, seq));
      sound(plan);
      const deep = Math.min(MAX_NEST, names.length - 1 - from);
      // One run of two at each level that is reached, and nothing of the levels below.
      expect(
        runsIn(plan).map((run) => run.length),
        seq,
      ).toEqual(Array(deep).fill(2));
      expect(plan.voices.length, seq).toBe(deep + 1);
      for (const v of plan.voices) expect([v.from, v.to], v.key).toEqual([0, 100]);
    }
    // A sequence that shows itself in two pieces: neither is played, and nothing is waited for.
    const loop = built({
      [MAIN]: [shows('L1', 'm', 'again', 0, 50, 0), shows('L2', 'm', 'again', 50, 50, 50)],
      again: [
        leaf('z', 't', 0, 100),
        shows('M1', 'c', 'again', 0, 50, 0),
        shows('M2', 'c', 'again', 50, 50, 50),
      ],
    });
    expect(runsIn(audioPlan(loop))).toEqual([['L1', 'L2']]);
    expect(keys(audioPlan(loop).voices)).toEqual(['L1/z']);
    expect(audioPlan(viewOf(loop, 'again')).sends).toEqual([]);
  });
});

describe('what is heard through a compound clip', () => {
  it('is, for a piece of a run, what sounds in its own frames, at every depth', () => {
    const p = built({
      [MAIN]: [shows('O', 'm', 's1', 0, 60, 0), shows('O2', 'm', 's1', 60, 60, 60), leaf('top', 'n', 0, 30)],
      s1: [
        leaf('k', 't1', 0, 120),
        shows('I1', 't2', 's2', 10, 30, 0),
        shows('I2', 't2', 's2', 40, 50, 30),
        shows('I3', 't2', 's2', 90, 20, 80),
      ],
      s2: [leaf('a', 'u', 0, 50), leaf('b', 'u', 50, 50)],
    });
    const plan = audioPlan(p);
    const through = (key: string): [string, number, number][] =>
      heardThrough(plan, key).map((h) => {
        expect(h.voice).toBe(voice(plan, h.voice.key));
        return [h.voice.key, h.from, h.to];
      });
    expect(through('O')).toEqual([
      ['O/k', 0, 60],
      ['O/I1/a', 10, 60],
    ]);
    expect(through('O2')).toEqual([
      ['O/k', 60, 120],
      ['O/I1/b', 60, 110],
    ]);
    expect(through('O/I1')).toEqual([['O/I1/a', 10, 40]]);
    expect(through('O/I2')).toEqual([
      ['O/I1/a', 40, 60],
      ['O/I1/b', 60, 90],
    ]);
    expect(through('O/I3')).toEqual([['O/I1/b', 90, 110]]);
    // Nothing for what is no compound clip of the plan.
    for (const key of ['top', 'O/k', 'm', 'O/t1', 'nothing', '']) expect(through(key)).toEqual([]);
    expect(heardThrough(audioPlan(viewOf(p, 's2')), 'a')).toEqual([]);
    // The pieces of a run are found by the key of its first piece, and only by that.
    expect(keys(piecesOf(plan, 'O'))).toEqual(['O', 'O2']);
    expect(keys(piecesOf(plan, 'O/I1'))).toEqual(['O/I1', 'O/I2', 'O/I3']);
    for (const key of ['O2', 'O/I2', 'O/I3', 'O/k', 'top', 'm', 'nothing'])
      expect(piecesOf(plan, key)).toEqual([]);
  });

  it('is every voice of a run once for each frame it sounds in, through one piece or another', () => {
    const { q, C } = pair();
    const three = make(put(q, clip('z', 'audio', 'a2', 90, 130)), [C, 'z']);
    const O = (three.snd as Clip).id;
    const { cut, ids } = pieces(three.q, O, [95, 100, 149, 150, 151, 200, 210]);
    const plan = audioPlan(cut);
    sound(plan);
    expect(runsIn(plan)[0]).toEqual(ids);
    // Frame by frame: a voice of the run is heard through the piece under the frame, and no other.
    const under = new Map<string, number[]>();
    for (const id of ids)
      for (const h of heardThrough(plan, id)) {
        expect(h.from).toBeGreaterThanOrEqual(cut.clips[id].start);
        expect(h.to).toBeLessThanOrEqual(clipEnd(cut.clips[id]));
        const frames = under.get(h.voice.key) ?? [];
        for (let f = h.from; f < h.to; f++) frames.push(f);
        under.set(h.voice.key, frames);
      }
    expect([...under.keys()].sort()).toEqual(keys(plan.voices).sort());
    for (const v of plan.voices)
      expect(under.get(v.key), v.key).toEqual(Array.from({ length: v.to - v.from }, (_, i) => v.from + i));
    // A compound clip by itself lets through all of each voice.
    const whole = audioPlan(three.q);
    expect(heardThrough(whole, O).map((h) => [h.voice, h.from, h.to])).toEqual(
      [...whole.voices].sort((a, b) => a.from - b.from).map((v) => [v, v.from, v.to]),
    );
  });
});

describe('compound clips that lie over one another', () => {
  const content = { s: [leaf('z', 't', 0, 100)] };
  const shuffled = (clips: Clip[], seed: number): Clip[] => {
    const out = clips.slice();
    let s = seed;
    for (let i = out.length - 1; i > 0; i--) {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      const j = s % (i + 1);
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  };

  it('are runs the document settles: a piece carries on the run that came to end where it begins first', () => {
    // Two clips that show the same frames at the same place, and after them a third: it carries
    // on the one of the two that comes first by its id.
    const twice = [
      shows('a2', 'm', 's', 0, 10, 0),
      shows('a1', 'm', 's', 0, 10, 0),
      shows('b', 'm', 's', 10, 10, 10),
    ];
    expect(runsIn(audioPlan(built({ [MAIN]: twice, ...content })))).toEqual([['a1', 'b'], ['a2']]);
    // Two after them: each of the two has one to carry it on, in the order of their ids.
    const pairs = [...twice, shows('b0', 'm', 's', 10, 10, 10), shows('c', 'm', 's', 20, 5, 20)];
    const want = [
      ['a1', 'b', 'c'],
      ['a2', 'b0'],
    ];
    const plan = audioPlan(built({ [MAIN]: pairs, ...content }));
    sound(plan);
    // `b` comes before `b0`: it carries on the first run, and `c` carries on what `b` ended.
    expect(runsIn(plan)).toEqual([
      ['a1', 'b', 'c'],
      ['a2', 'b0'],
    ]);
    // However the document holds its clips, and whoever reads it.
    for (let seed = 1; seed <= 20; seed++) {
      const other = audioPlan(built({ [MAIN]: shuffled(pairs, seed), ...content }));
      expect(runsIn(other)).toEqual(want);
      expect(other.voices.map((v) => [v.key, v.from, v.to])).toEqual(
        plan.voices.map((v) => [v.key, v.from, v.to]),
      );
    }
    // It is what the slow way finds, one clip at a time.
    const p = built({ [MAIN]: pairs, ...content });
    expect(runsAmong(p, Object.values(p.clips)).map((run) => run.map((c) => c.id))).toEqual(want);
    // One that begins a frame before the other ends carries on nothing, lying over it or not.
    const over = [
      shows('a', 'm', 's', 0, 10, 0),
      shows('b', 'm', 's', 9, 10, 9),
      shows('c', 'm', 's', 19, 10, 19),
    ];
    expect(runsIn(audioPlan(built({ [MAIN]: over, ...content })))).toEqual([['a'], ['b', 'c']]);
  });

  it('are found in one pass, however many lie on one another', () => {
    // 1500 clips on the same ten frames and 1500 on the ten after them: every one of the second
    // lot could carry on every one of the first. Trying each against each would be two million tries.
    const N = 1500;
    let looks = 0;
    const counting = (c: Clip): Clip =>
      new Proxy(c, {
        get(target, key, self) {
          if (key === 'start' || key === 'sourceIn') looks++;
          return Reflect.get(target, key, self);
        },
      });
    const pad = (i: number): string => String(i).padStart(5, '0');
    const clips: Clip[] = [];
    for (let i = 0; i < N; i++) {
      clips.push(counting(shows(`a${pad(i)}`, 'm', 's', 0, 10, 0)));
      clips.push(counting(shows(`b${pad(i)}`, 'm', 's', 10, 10, 10)));
    }
    const p = built({ [MAIN]: shuffled(clips, 7), ...content });
    const plan = audioPlan(p);
    // Each of the first lot is carried on by the one of the second with its number.
    expect(runsIn(plan)).toEqual(Array.from({ length: N }, (_, i) => [`a${pad(i)}`, `b${pad(i)}`]));
    expect(plan.voices.length).toBe(N);
    expect(plan.buses.length).toBe(N + 1);
    // Sorting them once and a few looks at each: far from every one against every other.
    expect(looks).toBeLessThan(2 * N * 120);
  });
});

describe('the cost of runs', () => {
  it('is that of the sequence played once, however many pieces the clip that shows it is in', () => {
    // A sequence of 3000 clips end to end, shown by a compound clip in 3000 pieces of a clip's
    // length each. Tracks and voices for each piece would be nine million voices; a look at every
    // clip inside for every piece nine million looks.
    const N = 3000;
    let looks = 0;
    const counting = (c: Clip): Clip =>
      new Proxy(c, {
        get(target, key, self) {
          if (key === 'start') looks++;
          return Reflect.get(target, key, self);
        },
      });
    const inner: Clip[] = [];
    const outer: Clip[] = [];
    for (let i = 0; i < N; i++) {
      inner.push(counting(leaf(`i${i}`, 'in', i * 10, 10)));
      outer.push(shows(`o${String(i).padStart(4, '0')}`, 'a', 'long', i * 10, 10, i * 10));
    }
    const p = built({ [MAIN]: outer, long: inner });
    const plan = audioPlan(p);
    expect(plan.sends.length).toBe(N);
    expect(runsIn(plan).length).toBe(1);
    expect(plan.buses.length).toBe(2);
    expect(plan.voices.length).toBe(N);
    expect(looks).toBeLessThan(N * 60);
    // Every piece lets through the one clip that lies under it.
    for (const i of [0, 1, 1234, N - 1])
      expect(heardThrough(plan, `o${String(i).padStart(4, '0')}`)).toEqual([
        { voice: voice(plan, `o0000/i${i}`), from: i * 10, to: i * 10 + 10 },
      ]);
    // Cut differently, every third piece moved to another frame of the sequence: a thousand runs
    // of two and a thousand single pieces, each of which plays what it shows and no more.
    looks = 0;
    const broken = built({
      [MAIN]: outer.map((c, i) => (i % 3 === 2 ? { ...c, sourceIn: (((i * 7) % N) * 10 + 5) / 30 } : c)),
      long: inner,
    });
    const other = audioPlan(broken);
    expect(runsIn(other).length).toBe(2000);
    // Two clips for each run of two, and for each single piece the two it lies across: the last
    // clip of the sequence has none after it.
    const across = outer.filter((_, i) => i % 3 === 2 && (i * 7) % N < N - 1).length;
    expect(other.voices.length).toBe(2000 + 1000 + across);
    expect(other.buses.length).toBe(2001);
    expect(looks).toBeLessThan(N * 60);
  });

  it('is bounded by what a plan can hold, at the same place for everyone, and a run that does not fit ends early', () => {
    // A compound clip that fills the plan up to three places short, and after it a run of five pieces.
    const M = PLAN_LIMIT - 5;
    const fill: Clip[] = [];
    for (let i = 0; i < M; i++) fill.push(leaf(`f${i}`, 'in', i, 1));
    const run = [0, 1, 2, 3, 4].map((i) => shows(`r${i}`, 'b', 's', 10 + i * 10, 10, i * 10));
    const main = [shows('F', 'a', 'fill', 0, M, 0), ...run, leaf('mine', 'own', 0, 10)];
    const p = built({ [MAIN]: main, fill, s: [leaf('z', 't', 0, 100)] });
    const plan = audioPlan(p);
    sound(plan);
    const added =
      plan.sends.length + plan.voices.length - 1 + plan.buses.filter((b) => b.into !== null).length;
    expect(added).toBe(PLAN_LIMIT);
    // The first three pieces are a run that ends there: the third names no piece after it.
    expect(keys(piecesOf(plan, 'r0'))).toEqual(['r0', 'r1', 'r2']);
    expect(plan.sends.find((s) => s.key === 'r2')).toMatchObject({ prev: 'r1', mix: 'r0', to: 40 });
    expect(plan.sends.find((s) => s.key === 'r2')!.next).toBeUndefined();
    expect(plan.voices[0].key).toBe('mine');
    // Another peer holds the same clips in another order, and has the same plan.
    const other = audioPlan(
      built({ [MAIN]: main.slice().reverse(), fill: fill.slice().reverse(), s: [leaf('z', 't', 0, 100)] }),
    );
    expect(keys(other.sends)).toEqual(keys(plan.sends));
    expect(other.voices.length).toBe(plan.voices.length);
    expect(keys(other.buses).sort()).toEqual(keys(plan.buses).sort());
    // With room for all of it, the run is whole and plays.
    const roomy = audioPlan(built({ [MAIN]: main, fill: fill.slice(0, 100), s: [leaf('z', 't', 0, 100)] }));
    expect(keys(piecesOf(roomy, 'r0'))).toEqual(['r0', 'r1', 'r2', 'r3', 'r4']);
    expect(roomy.voices.some((v) => v.key === 'r0/z')).toBe(true);
  });
});
