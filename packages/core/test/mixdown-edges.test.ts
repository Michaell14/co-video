/**
 * The plan of what a project sounds like, held against the picture: a compound clip's sound has to
 * be, at every frame, at the frame of its sequence that its picture shows there, and silent
 * wherever the picture draws nothing. And against documents that no editor makes.
 */
import { describe, expect, it } from 'vitest';
import {
  MAIN,
  MAX_NEST,
  PLAN_LIMIT,
  applyEdits,
  audibleTracks,
  audioPlan,
  changeFrameRate,
  clipEnd,
  emptyProject,
  everySequence,
  heardThrough,
  innerFrameAt,
  instanceState,
  isRefused,
  linkedIds,
  makeClip,
  makeCompound,
  makeTrack,
  placeClips,
  rootOf,
  secondsToFrame,
  sequenceSpan,
  slipClips,
  splitClips,
  tracksOf,
  trimClips,
  viewOf,
} from '../src';
import type { AudioPlan, Clip, Edit, ID, Project, Sequence, Track } from '../src';
import { NOW } from './compound-helpers';
import { deepFreeze, int, pick, randomProject, resetIds, seeded, some, type Rnd } from './compound-random';
import { runsAmong } from './mixdown-helpers';

/** How many projects the random tests try. They are the same on every run; `FUZZ_SEEDS` asks for more. */
const SEEDS = Number(process.env.FUZZ_SEEDS ?? 200);

/** Counts of what the walk below met, to show that a run went where it was meant to. */
interface Met {
  /** Frames of a compound clip's sound that were followed into its sequence. */
  entered: number;
  /** Last frames that lie one past the contents, where the picture holds and the sound is silent. */
  held: number;
  /** Compound clips passed over for a loop, for depth, or for a sequence that is gone. */
  cut: number;
}

/**
 * What is heard at `frame` of the timeline `p` shows, found by the functions the picture goes by:
 * `instanceState` says whether a compound clip shows anything on the way that leads to it, and
 * `innerFrameAt` which frame of its sequence it shows. Each entry is a voice's key and the frame
 * of its clip that plays.
 *
 * Compound clips that continue one another play their sequence once, and what is heard inside
 * has its key by the first of them. `from` and `to` are the frames of `view` that are shown at
 * all on the way here: a compound clip that lies outside them is not played, and continues nothing.
 */
function shownAt(
  p: Project,
  frame: number,
  met: Met,
  view: Project = p,
  path: readonly ID[] = [p.seq],
  prefix = '',
  out: string[] = [],
  from = -Infinity,
  to = Infinity,
): string[] {
  const audible = audibleTracks(view);
  const heard = (c: Clip): boolean =>
    c.type === 'audio' && c.enabled && !c.audioMuted && audible.has(c.trackId);
  const drawn = (c: Clip): boolean => ['ok', 'empty'].includes(instanceState(p, c, path));
  const runs = runsAmong(
    p,
    Object.values(view.clips).filter(
      (c) =>
        heard(c) &&
        c.seqId != null &&
        !(c.speed !== 1 || c.ramp || c.reverse || c.freeze) &&
        drawn(c) &&
        c.start < to &&
        clipEnd(c) > from,
    ),
  );
  for (const c of Object.values(view.clips)) {
    if (!heard(c)) continue;
    if (frame < c.start || frame >= clipEnd(c)) continue;
    if (c.seqId == null) {
      if (c.assetId) out.push(`${prefix}${c.id} at ${frame - c.start}`);
      continue;
    }
    if (c.speed !== 1 || c.ramp || c.reverse || c.freeze) continue;
    if (!drawn(c)) {
      met.cut++;
      continue;
    }
    const run = runs.find((r) => r.includes(c))!;
    const key = prefix + run[0].id;
    const local = frame - c.start;
    const inner = innerFrameAt(c, local, p);
    const straight = secondsToFrame(c.sourceIn, p.settings) + local;
    if (inner !== straight) {
      // The one frame a picture repeats: the last of a clip that runs one past its contents
      // shows the last frame of them again. Sound repeats nothing, and is silent there.
      const span = sequenceSpan(p, c.seqId);
      expect([local, straight, inner]).toEqual([c.duration - 1, span!.end, span!.end - 1]);
      met.held++;
      continue;
    }
    met.entered++;
    shownAt(
      p,
      inner,
      met,
      viewOf(p, c.seqId),
      [...path, c.seqId],
      `${key}/`,
      out,
      Math.max(from, run[0].start) + straight - frame,
      Math.min(to, clipEnd(run[run.length - 1])) + straight - frame,
    );
  }
  return prefix ? out : out.sort();
}

/** What the plan says is heard at `frame`: each voice with the frame of its clip it is at. */
const plannedAt = (plan: AudioPlan, frame: number): string[] =>
  plan.voices
    .filter((v) => frame >= v.from && frame < v.to)
    .map((v) => `${v.key} at ${frame - v.clip.start}`)
    .sort();

const lastFrame = (p: Project): number => Math.max(0, ...Object.values(p.clips).map(clipEnd));

/** The picture and the sound of the compound clip `id`: the clips linked to it that show its sequence. */
const halves = (view: Project, id: ID): ID[] =>
  linkedIds(view, id).filter((other) => view.clips[other]?.seqId === view.clips[id].seqId);

/** Compound clips made of clips picked at random, some of them inside ones made before. */
function compounded(rnd: Rnd, start: Project): Project {
  let p = start;
  for (let round = 0; round < 3; round++) {
    const view = viewOf(p, round === 0 ? MAIN : pick(rnd, Object.keys(everySequence(p))));
    const all = Object.values(view.clips);
    if (!all.length) continue;
    const ids = some(rnd, all, pick(rnd, [0.3, 0.6, 0.9])).map((c) => c.id);
    if (!ids.length) ids.push(pick(rnd, all).id);
    const r = makeCompound(view, ids, { now: NOW });
    if (!isRefused(r)) p = rootOf(applyEdits(view, r.edits));
  }
  return p;
}

/** Every compound clip of every sequence moved, trimmed, slipped or split by the editing operations. */
function edited(rnd: Rnd, start: Project): Project {
  let p = start;
  for (const seq of Object.keys(everySequence(p))) {
    let view = viewOf(p, seq);
    for (const c of Object.values(view.clips)) {
      const now = view.clips[c.id];
      if (!now || now.seqId == null || now.type !== 'audio') continue;
      const ids = halves(view, c.id);
      const roll = rnd();
      let edits: Edit[] = [];
      if (roll < 0.2) {
        const by = int(rnd, 30) - 8;
        edits = placeClips(
          view,
          ids.map((id) => ({ id, start: view.clips[id].start + by, trackId: view.clips[id].trackId })),
        );
      } else if (roll < 0.4) edits = trimClips(view, ids, 'start', 1 + int(rnd, 9));
      else if (roll < 0.55) edits = trimClips(view, ids, 'end', -1 - int(rnd, 9));
      // Out again, as far as the contents go.
      else if (roll < 0.65)
        edits = trimClips(view, ids, pick(rnd, ['start', 'end'] as const), int(rnd, 60) - 30);
      else if (roll < 0.8) edits = slipClips(view, ids, int(rnd, 21) - 10);
      else if (roll < 0.92) edits = splitClips(view, ids, now.start + 1 + int(rnd, now.duration)).edits;
      view = applyEdits(view, edits);
    }
    p = rootOf(view);
  }
  return p;
}

describe('the sound of a compound clip and its picture', () => {
  it('are at the same frame of the sequence on every frame, after moves, trims, slips, splits and changes of frame rate', () => {
    const met: Met = { entered: 0, held: 0, cut: 0 };
    let rates = 0;
    /** Compound clips that, after a change of rate, begin between two frames of their sequence. */
    let fractions = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      resetIds();
      const rnd = seeded(seed * 2246822519);
      const label = `seed ${seed}`;
      let p = randomProject(rnd, {
        fps: pick(rnd, [
          [30000, 1001],
          [30000, 1001],
          [30, 1],
          [25, 1],
        ] as const),
        touching: 0.6,
      });
      p = edited(rnd, compounded(rnd, p));
      const check = (q: Project, when: string): void => {
        deepFreeze(q);
        for (const seq of Object.keys(everySequence(q))) {
          const view = viewOf(q, seq);
          const plan = audioPlan(view);
          for (let f = 0; f <= lastFrame(view) + 2; f++)
            expect(plannedAt(plan, f), `${label} ${when} in ${seq} frame ${f}`).toEqual(
              shownAt(view, f, met),
            );
        }
      };
      check(p, 'as edited');
      // The frame rate changed, and changed again: every clip is rounded to the new frames, and a
      // compound clip no longer begins on the second its sequence's frame begins on.
      const chain =
        seed % 2
          ? ([
              [24, 1],
              [30, 1],
              [30000, 1001],
            ] as const)
          : ([
              [30000, 1001],
              [25, 1],
              [60000, 1001],
            ] as const);
      for (const [fpsNum, fpsDen] of chain) {
        p = rootOf(applyEdits(rootOf(p), changeFrameRate(rootOf(p), fpsNum, fpsDen)));
        rates++;
        for (const s of Object.values(everySequence(p)))
          for (const c of Object.values(s.clips)) {
            if (c.seqId == null) continue;
            const at = (c.sourceIn * fpsNum) / fpsDen;
            if (Math.abs(at - Math.round(at)) > 1e-6) fractions++;
          }
        check(p, `at ${fpsNum}/${fpsDen}`);
        // And edited again at the new rate.
        if (rnd() < 0.5) {
          p = edited(rnd, p);
          check(p, `edited at ${fpsNum}/${fpsDen}`);
        }
      }
    }
    // The runs went where they were meant to: into compound clips, onto last frames that a
    // picture holds, and through compound clips that begin between two frames of their sequence.
    expect(met.entered).toBeGreaterThan(SEEDS * 100);
    expect(met.held).toBeGreaterThan(0);
    expect(rates).toBe(SEEDS * 3);
    expect(fractions).toBeGreaterThan(SEEDS);
  });

  it('are in step frame for frame while its two halves lie together, whatever was done to both', () => {
    let pairs = 0;
    let frames = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      resetIds();
      const rnd = seeded(seed * 3266489917);
      let p = randomProject(rnd, { fps: seed % 2 ? [30000, 1001] : [30, 1], touching: 0.6 });
      p = edited(rnd, compounded(rnd, p));
      for (const seq of Object.keys(everySequence(p))) {
        const view = viewOf(p, seq);
        const plan = audioPlan(view);
        for (const send of plan.sends) {
          if (send.key.includes('/')) continue;
          const snd = send.clip;
          for (const id of halves(view, snd.id)) {
            const pic = view.clips[id];
            if (pic.type !== 'video' || pic.speed !== 1 || pic.ramp || pic.reverse || pic.freeze) continue;
            pairs++;
            const span = sequenceSpan(view, snd.seqId!);
            for (let f = Math.max(pic.start, snd.start); f < Math.min(clipEnd(pic), clipEnd(snd)); f++) {
              const shown = innerFrameAt(pic, f - pic.start, view);
              // The frame the picture holds at its end is the one frame the sound is not at.
              if (span && f === clipEnd(pic) - 1 && shown === span.end - 1 && f - pic.start > 0)
                if (innerFrameAt(pic, f - pic.start - 1, view) === shown) continue;
              // Every voice heard through this compound clip is at the frame of its clip that lies
              // there. A piece of a run has its voices under the key of the run's first piece.
              for (const { voice: v, from, to } of heardThrough(plan, send.key)) {
                if (v.key.split('/').length !== 2) continue;
                if (f < from || f >= to) continue;
                const inner = viewOf(view, snd.seqId!).clips[v.key.split('/')[1]];
                expect(f - v.clip.start, `seed ${seed} ${v.key} frame ${f}`).toBe(shown - inner.start);
                frames++;
              }
            }
          }
        }
      }
    }
    expect(pairs).toBeGreaterThan(SEEDS / 4);
    expect(frames).toBeGreaterThan(SEEDS * 10);
  });
});

/** A project of sequences put together by hand: for each, its tracks and its clips. */
function built(seqs: Record<ID, { tracks: Track[]; clips: Clip[] }>): Project {
  const sequences: Record<ID, Sequence> = {};
  for (const [id, s] of Object.entries(seqs))
    sequences[id] = {
      id,
      name: id,
      createdAt: 0,
      tracks: Object.fromEntries(s.tracks.map((t) => [t.id, t])),
      clips: Object.fromEntries(s.clips.map((c) => [c.id, c])),
      markers: {},
    };
  const main = sequences[MAIN];
  return { ...emptyProject(), tracks: main.tracks, clips: main.clips, sequences };
}

/**
 * Sequences that show one another at random, loops and all: each has a clip of its own over frames
 * 0 to 100 and, on tracks of their own, compound clips over the same frames that show others, some
 * of which do not exist.
 */
function tangle(rnd: Rnd, count: number, each: number): Project {
  const names = [MAIN, ...Array.from({ length: count }, (_, i) => `s${i}`)];
  const seqs: Record<ID, { tracks: Track[]; clips: Clip[] }> = {};
  for (const id of names) {
    const own = { ...makeTrack('audio', 0, undefined, id), id: `${id}.own` };
    const tracks = [own];
    const clips = [makeClip('audio', own.id, { id: `${id}.leaf`, assetId: 'file', start: 0, duration: 100 })];
    for (let i = 0; i < 1 + int(rnd, each); i++) {
      const t = { ...makeTrack('audio', i + 1, undefined, id), id: `${id}.t${i}`, muted: rnd() < 0.1 };
      tracks.push(t);
      const shown = rnd() < 0.08 ? 'nowhere' : pick(rnd, names);
      clips.push(
        makeClip('audio', t.id, {
          id: `${id}>${i}`,
          seqId: shown,
          start: int(rnd, 20),
          duration: 60 + int(rnd, 40),
          sourceIn: int(rnd, 30) / 30,
        }),
      );
    }
    seqs[id] = { tracks, clips };
  }
  return built(seqs);
}

describe('the plan of a document no editor makes', () => {
  it('cuts where the picture cuts, from every timeline: at a loop, at the depth, at a sequence that is gone', () => {
    const met: Met = { entered: 0, held: 0, cut: 0 };
    let deepest = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const rnd = seeded(seed * 668265263);
      const p = deepFreeze(tangle(rnd, 2 + int(rnd, 6), 3));
      for (const seq of Object.keys(everySequence(p))) {
        const view = viewOf(p, seq);
        const plan = audioPlan(view);
        for (const s of plan.sends) deepest = Math.max(deepest, s.key.split('/').length);
        for (let f = 0; f < 130; f += 3)
          expect(plannedAt(plan, f), `seed ${seed} in ${seq} frame ${f}`).toEqual(shownAt(view, f, met));
      }
    }
    expect(met.cut).toBeGreaterThan(1000);
    expect(met.entered).toBeGreaterThan(1000);
    // As deep as compound clips go, and no deeper.
    expect(deepest).toBe(MAX_NEST);
  });

  it('has every clip of a track on which clips lie over one another, however far back one begins', () => {
    // No edit leaves two clips of a track at one frame. A document can hold them, and each sounds:
    // a long clip that begins far back reaches into a stretch that many shorter ones end before.
    const met: Met = { entered: 0, held: 0, cut: 0 };
    let over = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const rnd = seeded(seed * 2246822519);
      const inside = { ...makeTrack('audio', 0, undefined, 'over'), id: 'in' };
      const leaves = Array.from({ length: 3 + int(rnd, 8) }, (_, i) =>
        makeClip('audio', 'in', {
          id: `l${i}`,
          assetId: 'file',
          start: int(rnd, 200),
          duration: 1 + int(rnd, rnd() < 0.3 ? 250 : 30),
        }),
      );
      const a = { ...makeTrack('audio', 0), id: 'a' };
      const shows = Array.from({ length: 12 }, (_, i) =>
        makeClip('audio', 'a', {
          id: `o${i}`,
          seqId: 'over',
          start: i * 20,
          duration: 1 + int(rnd, 20),
          sourceIn: int(rnd, 300) / 30,
        }),
      );
      const p = deepFreeze(
        built({ [MAIN]: { tracks: [a], clips: shows }, over: { tracks: [inside], clips: leaves } }),
      );
      const plan = audioPlan(p);
      for (let f = 0; f < 240; f++) {
        const planned = plannedAt(plan, f);
        if (planned.length > 1) over++;
        expect(planned, `seed ${seed} frame ${f}`).toEqual(shownAt(p, f, met));
      }
    }
    expect(met.entered).toBeGreaterThan(3000);
    expect(over).toBeGreaterThan(1000);
  });

  it('is made in a moment where every sequence shows every other', () => {
    // Sixty sequences, each with the sound of all the others at once: more ways down than any
    // plan holds, and every one of them closes a loop sooner or later.
    const names = [MAIN, ...Array.from({ length: 60 }, (_, i) => `s${i}`)];
    const seqs: Record<ID, { tracks: Track[]; clips: Clip[] }> = {};
    for (const id of names) {
      const tracks: Track[] = [];
      const clips: Clip[] = [];
      names.forEach((other, i) => {
        if (other === MAIN) return;
        const t = { ...makeTrack('audio', i, undefined, id), id: `${id}.t${i}` };
        tracks.push(t);
        clips.push(makeClip('audio', t.id, { id: `${id}>${other}`, seqId: other, start: 0, duration: 50 }));
      });
      const own = { ...makeTrack('audio', 999, undefined, id), id: `${id}.own` };
      tracks.push(own);
      clips.push(makeClip('audio', own.id, { id: `${id}.leaf`, assetId: 'file', start: 0, duration: 50 }));
      seqs[id] = { tracks, clips };
    }
    const p = built(seqs);
    for (const seq of [MAIN, 's0', 's59']) {
      const began = performance.now();
      const plan = audioPlan(viewOf(p, seq));
      expect(performance.now() - began).toBeLessThan(5000);
      const added = plan.voices.length + plan.sends.length + plan.buses.filter((b) => b.into !== null).length;
      expect(added).toBeLessThanOrEqual(PLAN_LIMIT + 1);
      expect(added).toBeGreaterThan(PLAN_LIMIT / 2);
      // No way down goes through a sequence twice, or deeper than compound clips go.
      for (const s of plan.sends) {
        const way = [seq, ...s.key.split('/').map((id) => id.split('>')[1])];
        expect(new Set(way).size).toBe(way.length);
        expect(way.length).toBeLessThanOrEqual(MAX_NEST + 1);
      }
    }
  });

  it('does not look at every track of a sequence for every compound clip that shows it', () => {
    // A sequence of 2000 tracks, all but one muted, shown by 2000 compound clips: four million
    // looks at a track if each of them went through the tracks again.
    const N = 2000;
    let looks = 0;
    const counting = (t: Track): Track =>
      new Proxy(t, {
        get(target, key, self) {
          if (key === 'muted') looks++;
          return Reflect.get(target, key, self);
        },
      });
    const a = { ...makeTrack('audio', 0), id: 'a' };
    const tracks: Track[] = [];
    for (let i = 0; i < N; i++)
      tracks.push(counting({ ...makeTrack('audio', i, undefined, 'wide'), id: `w${i}`, muted: i !== 7 }));
    const clips: Clip[] = [];
    for (let i = 0; i < N; i++)
      clips.push(makeClip('audio', 'a', { id: `o${i}`, seqId: 'wide', start: i * 10, duration: 10 }));
    const leaf = makeClip('audio', 'w7', { id: 'leaf', assetId: 'file', start: 0, duration: 10 });
    const p = built({ [MAIN]: { tracks: [a], clips }, wide: { tracks, clips: [leaf] } });
    const plan = audioPlan(p);
    expect(plan.sends.length).toBe(N);
    expect(plan.voices.length).toBe(N);
    expect(plan.buses.length).toBe(N + 1);
    expect(looks).toBeLessThan(N * 20);
    // The next project, changed elsewhere, does not go through them again at all.
    looks = 0;
    const next = audioPlan({ ...p, clips: { ...p.clips, o0: { ...p.clips.o0, volume: -3 } } });
    expect(next.buses.length).toBe(N + 1);
    expect(looks).toBeLessThan(N);
    // A solo inside still counts for the next plan that is made of a project in which it is set.
    const solo = applyEdits(p, [{ op: 'updateTrack', id: 'w7', patch: { muted: true } }]);
    expect(audioPlan(solo).voices.length).toBe(0);
    expect(tracksOf(viewOf(solo, 'wide')).audio.length).toBe(N);
  });

  /**
   * `outer` compound clips on the main timeline that each show `middle` compound clips, which each
   * show the clips `leaves`. The looks at each of those leaves are counted.
   */
  function threeDeep(outer: number, middle: number, leaves: Partial<Clip>[]) {
    const looked = { times: 0 };
    const counting = (c: Clip): Clip =>
      new Proxy(c, {
        get(target, key, self) {
          looked.times++;
          return Reflect.get(target, key, self);
        },
      });
    const track = (seq: ID): Track => ({ ...makeTrack('audio', 0, undefined, seq), id: `${seq}.a` });
    const shows = (n: number, trackId: ID, seqId: ID): Clip[] =>
      Array.from({ length: n }, (_, i) =>
        makeClip('audio', trackId, { id: `${trackId}${i}`, seqId, start: i * 100, duration: 100 }),
      );
    const p = built({
      [MAIN]: { tracks: [track(MAIN)], clips: shows(outer, `${MAIN}.a`, 'one') },
      one: {
        tracks: [track('one')],
        // All of them within the frames that every outer one shows.
        clips: shows(middle, 'one.a', 'two').map((c) => ({ ...c, start: 0 })),
      },
      two: {
        tracks: [track('two')],
        clips: leaves.map((leaf, i) =>
          counting(makeClip('audio', 'two.a', { id: `leaf${i}`, assetId: 'file', start: 0, ...leaf })),
        ),
      },
    });
    return { p, looked };
  }

  it('does not look at clips that can never sound each time they are shown', () => {
    // Shown 10,000 times over: five million looks and more, and no voice to count them by.
    for (const silent of [
      { enabled: false },
      { audioMuted: true },
      { type: 'video' as const },
      { assetId: null },
      { assetId: null, seqId: 'gone', speed: 2 },
      { assetId: null, seqId: 'gone', reverse: true },
    ]) {
      const leaves = Array.from({ length: 500 }, () => ({ duration: 100, ...silent }));
      const { p, looked } = threeDeep(100, 100, leaves);
      const plan = audioPlan(p);
      expect(plan.sends.length).toBe(100 + 100 * 100);
      expect(plan.voices).toEqual([]);
      expect(looked.times, JSON.stringify(silent)).toBeLessThan(500 * 40);
    }
  });

  it('comes to an end for clips that are silent only where they are reached', () => {
    // Compound clips whose sequence is gone, and ones that would lie inside themselves.
    for (const seqId of ['gone', 'two', 'one']) {
      const leaves = Array.from({ length: 500 }, () => ({ duration: 100, assetId: null, seqId }));
      const { p, looked } = threeDeep(100, 100, leaves);
      const plan = audioPlan(p);
      expect(plan.voices).toEqual([]);
      expect(plan.sends.length).toBeGreaterThan(300);
      // Each is counted like one that sounds, so the plan is full long before the last of them.
      expect(looked.times, seqId).toBeLessThan(PLAN_LIMIT * 20);
    }
  });

  it('plays what sounds among clips that do not', () => {
    const { p } = threeDeep(2, 3, [
      { duration: 100, enabled: false },
      { duration: 40 },
      { duration: 100, audioMuted: true },
      { start: 60, duration: 40 },
    ]);
    const plan = audioPlan(p);
    expect(plan.voices.length).toBe(2 * 3 * 2);
    expect(new Set(plan.voices.map((v) => `${v.from % 100}-${v.to % 100}`))).toEqual(
      new Set(['0-40', '60-0']),
    );
  });
});
