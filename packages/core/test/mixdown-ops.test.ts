/**
 * What a project sounds like, before and after the operations that make compound clips, take them
 * apart and copy their sequences. None of them is meant to change the sound: the plan of the
 * project after one of them has to let the same files be heard at the same places as the plan
 * before it, frame for frame, on their way out through the same settings.
 *
 * The plans are those the mixer plays by (`audioPlan`), made of the documents the real operations
 * leave. Ids are new after every one of them, so what is compared is what can be heard: the file,
 * the frame of the clip, the clip's own level and fades, and what its sound goes through.
 */
import { describe, expect, it } from 'vitest';
import {
  MAIN,
  applyEdits,
  audioPlan,
  clipEnd,
  duplicateSequence,
  everySequence,
  isRefused,
  makeCompound,
  makeIndependent,
  outermostAt,
  piecesOf,
  placeClips,
  rootOf,
  sourceTimeAt,
  splitClips,
  takeApart,
  trimClips,
  viewOf,
  withLinked,
} from '../src';
import type { AudioPlan, AudioSend, Clip, Edit, ID, Project, Track } from '../src';
import { NOW, clip, make, put, stage } from './compound-helpers';
import { deepFreeze, int, pick, randomProject, resetIds, seeded, some, type Rnd } from './compound-random';

/** How many projects the random tests try. They are the same on every run; `FUZZ_SEEDS` asks for more. */
const SEEDS = Number(process.env.FUZZ_SEEDS ?? 400);

const apply = (p: Project, edits: Edit[]): Project => applyEdits(p, edits);

/** What a track does to the sound that goes through it; null for a track that leaves it as it is. */
function shaping(t: Track): string | null {
  const eq = t.eq?.enabled ? t.eq : null;
  const compressor = t.compressor?.enabled ? t.compressor : null;
  if (t.volume === 0 && t.pan === 0 && !eq && !compressor) return null;
  return JSON.stringify({ volume: t.volume, pan: t.pan, eq, compressor });
}

/** What a compound clip does to the sound that goes through it at the frame `f`; null when nothing. */
function sending(c: Clip, f: number): string | null {
  const keyed = ['volume', 'pan'].some((path) => (c.keyframes[path]?.length ?? 0) > 0);
  if (c.volume === 0 && c.pan === 0 && c.fadeIn === 0 && c.fadeOut === 0 && !keyed) return null;
  return JSON.stringify({
    volume: c.volume,
    pan: c.pan,
    fadeIn: c.fadeIn,
    fadeOut: c.fadeOut,
    keyframes: c.keyframes,
    at: f - c.start,
    of: c.duration,
  });
}

/**
 * The compound clips a voice is heard through at `frame`, innermost first, and what shapes its
 * sound on the way out: every track and compound clip that does anything to it, in order.
 */
function wayOut(plan: AudioPlan, from: string, frame: number): { through: AudioSend[]; chain: string[] } {
  const buses = new Map(plan.buses.map((b) => [b.key, b]));
  const through: AudioSend[] = [];
  const chain: string[] = [];
  for (let at: string | null = from; at !== null;) {
    const bus = buses.get(at);
    if (!bus) throw new Error(`no bus ${at}`);
    const shaped = shaping(bus.track);
    if (shaped) chain.push(shaped);
    if (bus.into === null) break;
    const heard = piecesOf(plan, bus.into).filter((s) => frame >= s.from && frame < s.to);
    if (heard.length !== 1) throw new Error(`${heard.length} pieces of ${bus.into} are heard at ${frame}`);
    through.push(heard[0]);
    const sent = sending(heard[0].clip, frame);
    if (sent) chain.push(sent);
    at = heard[0].into;
  }
  return { through, chain };
}

const contents = new WeakMap<Clip, string>();
/** What a clip is, apart from which clip it is and where it lies: its file, the part of it it plays, its level, its fades. */
function content(c: Clip): string {
  let s = contents.get(c);
  if (s === undefined) {
    const { id: _id, trackId: _track, start: _start, linkId: _link, ...rest } = c;
    contents.set(c, (s = JSON.stringify(rest)));
  }
  return s;
}

/**
 * What is heard at `frame`, by the plan: for each voice that sounds there its file and the frame of
 * the clip it is at, and with `clips` the clip as it is, or without it the second of the file.
 * Each with what shapes it on the way out.
 */
function heardAt(p: Project, plan: AudioPlan, frame: number, clips = true): string[] {
  const out: string[] = [];
  for (const v of plan.voices) {
    if (frame < v.from || frame >= v.to) continue;
    const local = frame - v.clip.start;
    const what = clips
      ? `at ${local} of ${content(v.clip)}`
      : `at second ${sourceTimeAt(v.clip, local, p).toFixed(6)} of ${v.clip.assetId}`;
    out.push(`${what} by ${wayOut(plan, v.bus, frame).chain.join(' > ')}`);
  }
  return out.sort();
}

/** The last frame anything of `p` can sound at. */
const lastFrame = (p: Project): number => Math.max(0, ...Object.values(p.clips).map(clipEnd));

/**
 * That the timeline `after` shows sounds on every frame as the timeline `before` shows does.
 * Returns how many voices were compared over all frames, and how many of them, afterwards, were
 * inside a compound clip.
 */
function sameSound(
  before: Project,
  after: Project,
  label: string,
  clips = true,
): { voices: number; inside: number } {
  const [was, now] = [audioPlan(before), audioPlan(after)];
  let voices = 0;
  let inside = 0;
  for (let f = 0; f <= Math.max(lastFrame(before), lastFrame(after)) + 2; f++) {
    const heard = heardAt(after, now, f, clips);
    expect(heard, `${label}, frame ${f}`).toEqual(heardAt(before, was, f, clips));
    voices += heard.length;
    for (const v of now.voices) if (v.key.includes('/') && f >= v.from && f < v.to) inside++;
  }
  return { voices, inside };
}

/** `p` with compound clips made of clips chosen at random, some of them inside the ones made before. */
function nested(p: Project, rnd: Rnd, rounds = 3): Project {
  for (let round = 0; round < rounds; round++) {
    const view = viewOf(p, round === 0 ? MAIN : pick(rnd, Object.keys(everySequence(p))));
    const all = Object.values(view.clips);
    if (!all.length) continue;
    const ids = some(rnd, all, pick(rnd, [0.2, 0.5, 0.9])).map((c) => c.id);
    if (!ids.length) ids.push(pick(rnd, all).id);
    const r = makeCompound(view, ids, { now: NOW });
    if (isRefused(r)) continue;
    p = rootOf(apply(view, r.edits));
  }
  return p;
}

describe('the comparison of what is heard', () => {
  /** A sound over frames 10 to 70 of `a1`, and one of another part of the file on `a2`. */
  const scene = (): Project =>
    put(stage(), clip('x', 'audio', 'a1', 10, 60), clip('y', 'audio', 'a2', 30, 60, { sourceIn: 5 }));

  it('passes a project against itself, and against the same sounds under other ids on other tracks', () => {
    const p = scene();
    expect(sameSound(p, p, 'itself')).toEqual({ voices: 120, inside: 0 });
    const renamed = put(
      stage(),
      clip('other', 'audio', 'a2', 10, 60, { linkId: 'l' }),
      clip('names', 'audio', 'a1', 30, 60, { sourceIn: 5 }),
    );
    expect(sameSound(p, renamed, 'renamed').voices).toBe(120);
  });

  it('fails for a sound that is a frame out, plays another part or another file, is louder, or goes through other settings', () => {
    const p = scene();
    const changed = (edit: Edit): Project => apply(p, [edit]);
    for (const [what, q] of [
      ['moved', changed({ op: 'updateClip', id: 'x', patch: { start: 11 } })],
      ['shorter', changed({ op: 'updateClip', id: 'x', patch: { duration: 59 } })],
      ['slipped', changed({ op: 'updateClip', id: 'y', patch: { sourceIn: 5.1 } })],
      ['louder', changed({ op: 'updateClip', id: 'y', patch: { volume: 3 } })],
      ['muted', changed({ op: 'updateClip', id: 'y', patch: { audioMuted: true } })],
      ['another file', apply(p, [{ op: 'updateClip', id: 'x', patch: { assetId: 'other' } }])],
      ['track level', changed({ op: 'updateTrack', id: 'a1', patch: { volume: -6 } })],
      ['track pan', changed({ op: 'updateTrack', id: 'a2', patch: { pan: 0.5 } })],
      ['track muted', changed({ op: 'updateTrack', id: 'a2', patch: { muted: true } })],
    ] as const)
      expect(() => sameSound(p, q, what), what).toThrow();
    // Without the clips themselves, the places still tell: a frame out is another second of the file.
    const moved = changed({ op: 'updateClip', id: 'x', patch: { start: 11 } });
    expect(() => sameSound(p, moved, 'moved', false)).toThrow();
    // And a compound clip with a level of its own is another way out.
    const m = make(p, ['x']);
    expect(sameSound(p, m.q, 'made').inside).toBe(60);
    const quieter = apply(m.q, [{ op: 'updateClip', id: m.snd!.id, patch: { volume: -3 } }]);
    expect(() => sameSound(p, quieter, 'quieter')).toThrow();
  });
});

describe('making a compound clip', () => {
  it('leaves what is heard on every frame as it was: the same clips of the same files through the same settings', () => {
    let made = 0;
    let oneTrack = 0;
    let several = 0;
    let twice = 0;
    let voices = 0;
    let inside = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      resetIds();
      const rnd = seeded(seed * 49979687);
      const label = `seed ${seed}`;
      const p = deepFreeze(randomProject(rnd, { touching: 0.6, speeds: true, perTrack: 6 }));
      const all = Object.values(p.clips);
      if (!all.length) continue;
      const ids = some(rnd, all, pick(rnd, [0.1, 0.3, 0.6, 0.9])).map((c) => c.id);
      if (!ids.length) ids.push(pick(rnd, all).id);
      const r = makeCompound(p, ids, { now: NOW });
      if (isRefused(r)) continue;
      made++;
      const q = apply(p, r.edits);
      // Whether the chosen sounds came from one track or from several.
      const tracks = new Set(
        withLinked(p, ids)
          .map((id) => p.clips[id])
          .filter((c) => c.type === 'audio')
          .map((c) => c.trackId),
      );
      if (tracks.size === 1) oneTrack++;
      if (tracks.size > 1) several++;
      const same = sameSound(p, q, label);
      voices += same.voices;
      inside += same.inside;

      // And once more, of what is on the timeline now: the compound clip among it, or not.
      const now = Object.values(q.clips);
      const again = some(rnd, now, pick(rnd, [0.3, 0.6, 0.9])).map((c) => c.id);
      if (!again.length) continue;
      const r2 = makeCompound(q, again, { now: NOW });
      if (isRefused(r2)) continue;
      twice++;
      const deeper = sameSound(p, apply(q, r2.edits), `${label}, twice`);
      voices += deeper.voices;
      inside += deeper.inside;
    }
    expect(made).toBeGreaterThan(SEEDS / 2);
    expect(oneTrack).toBeGreaterThan(SEEDS / 10);
    expect(several).toBeGreaterThan(SEEDS / 10);
    expect(twice).toBeGreaterThan(SEEDS / 4);
    expect(voices).toBeGreaterThan(SEEDS * 100);
    expect(inside).toBeGreaterThan(SEEDS * 40);
  });
});

describe('taking a compound clip apart', () => {
  it('brings back what was heard before it was made, wherever it says that nothing changes', () => {
    let apart = 0;
    let noted = 0;
    let voices = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      resetIds();
      const rnd = seeded(seed * 86028121);
      const label = `seed ${seed}`;
      const p = deepFreeze(randomProject(rnd, { touching: 0.6, speeds: true, perTrack: 6 }));
      const all = Object.values(p.clips);
      if (!all.length) continue;
      const ids = some(rnd, all, pick(rnd, [0.1, 0.3, 0.6, 0.9])).map((c) => c.id);
      if (!ids.length) ids.push(pick(rnd, all).id);
      const r = makeCompound(p, ids, { now: NOW });
      if (isRefused(r)) continue;
      const q = apply(p, r.edits);
      const t = takeApart(q, r.created[0]);
      if (isRefused(t)) continue;
      // A sentence about what changes for the ear is the operation saying that the sound is not the same.
      if (t.notes.length) {
        noted++;
        continue;
      }
      apart++;
      voices += sameSound(p, apply(q, t.edits), label).voices;
    }
    // Nearly every one says that nothing changes, and those are the ones compared.
    expect(apart + noted).toBeGreaterThan(SEEDS / 2);
    expect(apart).toBeGreaterThan(noted);
    expect(voices).toBeGreaterThan(SEEDS * 50);
  });

  it('leaves what is heard as it was after the compound clip was moved, trimmed and cut', () => {
    let apart = 0;
    let noted = 0;
    let voices = 0;
    let pieces = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      resetIds();
      const rnd = seeded(seed * 67867967);
      const label = `seed ${seed}`;
      const p = randomProject(rnd, { touching: 0.6, perTrack: 6 });
      const all = Object.values(p.clips);
      if (!all.length) continue;
      const ids = some(rnd, all, pick(rnd, [0.3, 0.6, 0.9])).map((c) => c.id);
      if (!ids.length) ids.push(pick(rnd, all).id);
      const r = makeCompound(p, ids, { now: NOW });
      if (isRefused(r)) continue;
      let q = apply(p, r.edits);
      // Both halves as one, on the tracks they are on.
      const halves = r.created;
      let taken = halves[0];
      for (let step = 0; step < 3; step++) {
        const c = q.clips[halves[0]];
        const roll = rnd();
        if (roll < 0.3) {
          const start = c.start + int(rnd, 40);
          q = apply(
            q,
            placeClips(
              q,
              halves.map((id) => ({ id, start, trackId: q.clips[id].trackId })),
            ),
          );
        } else if (roll < 0.5) q = apply(q, trimClips(q, halves, 'start', 1 + int(rnd, 10)));
        else if (roll < 0.7) q = apply(q, trimClips(q, halves, 'end', -1 - int(rnd, 10)));
        else if (c.duration > 1) {
          const cut = splitClips(q, halves, c.start + 1 + int(rnd, c.duration - 1));
          q = apply(q, cut.edits);
          // One of the two pieces is the one taken apart; the other goes on playing the sequence.
          if (cut.created.length && rnd() < 0.5) taken = cut.created[0];
          pieces++;
        }
      }
      if (!q.clips[taken]) continue;
      deepFreeze(q);
      const t = takeApart(q, taken);
      if (isRefused(t)) continue;
      if (t.notes.length) {
        noted++;
        continue;
      }
      apart++;
      // The copies are cut to what the compound clip showed: the same files at the same places.
      voices += sameSound(q, apply(q, t.edits), label, false).voices;
    }
    expect(apart + noted).toBeGreaterThan(SEEDS / 2);
    expect(apart).toBeGreaterThan(noted);
    expect(pieces).toBeGreaterThan(SEEDS / 4);
    expect(voices).toBeGreaterThan(SEEDS * 50);
  });
});

describe('copying a sequence', () => {
  it('changes no plan, and the copy sounds as the sequence it was made of', () => {
    let copies = 0;
    let voices = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      resetIds();
      const rnd = seeded(seed * 15487469);
      const label = `seed ${seed}`;
      const p = deepFreeze(nested(randomProject(rnd, { touching: 0.6, speeds: true }), rnd));
      const seqs = Object.keys(everySequence(p)).filter((id) => id !== MAIN);
      if (!seqs.length) continue;
      const seq = pick(rnd, seqs);
      const d = duplicateSequence(p, seq, NOW);
      if (isRefused(d)) throw new Error(`${label}: ${d.refused}`);
      const q = apply(p, d.edits);
      copies++;
      // No clip shows the copy: every timeline there was is planned as it was, to the last key.
      for (const id of Object.keys(everySequence(p)))
        expect(audioPlan(viewOf(q, id)), `${label}, played from ${id}`).toEqual(audioPlan(viewOf(p, id)));
      // Played by itself, the copy is the sequence under other ids.
      voices += sameSound(viewOf(p, seq), viewOf(q, d.seq), `${label}, the copy`).voices;
    }
    expect(copies).toBeGreaterThan(SEEDS / 2);
    expect(voices).toBeGreaterThan(SEEDS * 25);
  });

  it('for one compound clip to have contents of its own moves no voice and changes no file', () => {
    let independent = 0;
    let voices = 0;
    let inside = 0;
    let shared = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      resetIds();
      const rnd = seeded(seed * 32452867);
      const label = `seed ${seed}`;
      let p = nested(randomProject(rnd, { touching: 0.6, speeds: true }), rnd);
      // Cut some compound clips in two, so that a sequence is played by more than one clip.
      for (const seq of Object.keys(everySequence(p))) {
        let view = viewOf(p, seq);
        for (const c of Object.values(view.clips)) {
          if (c.seqId == null || c.type !== 'audio' || c.duration < 2 || rnd() < 0.5) continue;
          const ids = withLinked(view, [c.id]);
          view = apply(view, splitClips(view, ids, c.start + 1 + int(rnd, c.duration - 1)).edits);
        }
        p = rootOf(view);
      }
      deepFreeze(p);
      const views = Object.keys(everySequence(p));
      const view = viewOf(p, pick(rnd, views));
      const compounds = Object.values(view.clips).filter((c) => c.seqId != null);
      if (!compounds.length) continue;
      const chosen = pick(rnd, compounds);
      const m = makeIndependent(view, chosen.id, NOW);
      if (isRefused(m)) continue;
      const q = rootOf(apply(view, m.edits));
      independent++;
      if (compounds.some((c) => c.seqId === chosen.seqId && !withLinked(view, [chosen.id]).includes(c.id)))
        shared++;
      for (const id of views) {
        const same = sameSound(viewOf(p, id), viewOf(q, id), `${label}, played from ${id}`);
        voices += same.voices;
        inside += same.inside;
      }
    }
    expect(independent).toBeGreaterThan(SEEDS / 2);
    expect(shared).toBeGreaterThan(SEEDS / 20);
    expect(voices).toBeGreaterThan(SEEDS * 100);
    expect(inside).toBeGreaterThan(SEEDS * 50);
  });
});

describe('the compound clip of the timeline a voice is heard through', () => {
  it('is none for a clip of the timeline itself', () => {
    const p = put(stage(), clip('x', 'audio', 'a1', 0, 60));
    const plan = audioPlan(p);
    expect(outermostAt(plan, plan.voices[0], 10)).toBeNull();
  });

  it('is the compound clip it is inside, on the frames that one is heard', () => {
    const p = put(stage(), clip('x', 'audio', 'a1', 10, 60), clip('y', 'audio', 'a1', 70, 30));
    const m = make(p, ['x', 'y']);
    const C = m.snd!.id;
    const plan = audioPlan(m.q);
    const [x] = plan.voices.filter((v) => v.key === `${C}/x`);
    expect(outermostAt(plan, x, 10)?.key).toBe(C);
    expect(outermostAt(plan, x, 69)?.key).toBe(C);
    expect(outermostAt(plan, x, 99)?.key).toBe(C);
    expect(outermostAt(plan, x, 9)).toBeNull();
    expect(outermostAt(plan, x, 100)).toBeNull();
  });

  it('is the outermost of several, and of compound clips that continue one another the one under the frame', () => {
    const p = put(stage(), clip('x', 'audio', 'a1', 10, 60), clip('y', 'audio', 'a1', 70, 30));
    const inner = make(p, ['x', 'y']);
    // Cut at 40, the two pieces made into one compound clip, and that one cut at 30 and at 80.
    const cut = splitClips(inner.q, [inner.snd!.id], 40);
    const two = apply(inner.q, cut.edits);
    const outer = make(two, [inner.snd!.id, cut.created[0]]);
    const O = outer.snd!.id;
    const first = splitClips(outer.q, [O], 30);
    const second = splitClips(apply(outer.q, first.edits), first.created, 80);
    const q = apply(apply(outer.q, first.edits), second.edits);
    const pieces = [O, first.created[0], second.created[0]];
    const plan = audioPlan(q);
    // One voice for `x`, under the first piece of each run it is inside.
    const xs = plan.voices.filter((v) => v.key.endsWith('/x'));
    expect(xs.map((v) => [v.key, v.from, v.to])).toEqual([[`${O}/${inner.snd!.id}/x`, 10, 70]]);
    const through = (f: number) => outermostAt(plan, xs[0], f)?.key ?? null;
    expect([10, 29, 30, 69, 79, 80, 99].map(through)).toEqual([
      pieces[0],
      pieces[0],
      pieces[1],
      pieces[1],
      pieces[1],
      pieces[2],
      pieces[2],
    ]);
    expect([9, 100].map(through)).toEqual([null, null]);
    // Each of them a clip of the timeline, which nothing further in is.
    for (const f of [10, 30, 80]) expect(q.clips[through(f) as ID]).toBe(outermostAt(plan, xs[0], f)?.clip);
  });

  it('is the last compound clip on the way out, for every voice on every frame of projects put together at random', () => {
    let asked = 0;
    let deep = 0;
    let inRuns = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      resetIds();
      const rnd = seeded(seed * 49979693);
      let p = nested(randomProject(rnd, { touching: 0.6 }), rnd, 4);
      for (const seq of Object.keys(everySequence(p))) {
        let view = viewOf(p, seq);
        for (const c of Object.values(view.clips)) {
          if (c.seqId == null || c.type !== 'audio' || c.duration < 2 || rnd() < 0.4) continue;
          view = apply(view, splitClips(view, [c.id], c.start + 1 + int(rnd, c.duration - 1)).edits);
        }
        p = rootOf(view);
      }
      for (const seq of Object.keys(everySequence(p))) {
        const view = viewOf(p, seq);
        const plan = audioPlan(view);
        for (const v of plan.voices) {
          for (const f of [v.from - 1, v.to]) {
            // Outside its own frames a voice may still lie in those of the compound clip, or not.
            const there = outermostAt(plan, v, f);
            if (there) expect(f >= there.from && f < there.to, `seed ${seed} ${v.key} at ${f}`).toBe(true);
          }
          for (let f = v.from; f < v.to; f++) {
            const { through } = wayOut(plan, v.bus, f);
            const last = through.length ? through[through.length - 1] : null;
            const got = outermostAt(plan, v, f);
            if (got !== last) throw new Error(`seed ${seed}, from ${seq}: ${v.key} at ${f}`);
            if (got) {
              // A clip of the timeline being played, heard at the frame.
              if (view.clips[got.key] !== got.clip)
                throw new Error(`seed ${seed}: ${got.key} is not on the timeline`);
              asked++;
              if (through.length > 1) deep++;
              if (got.mix !== undefined) inRuns++;
            }
          }
        }
      }
    }
    expect(asked).toBeGreaterThan(SEEDS * 100);
    expect(deep).toBeGreaterThan(SEEDS * 20);
    expect(inRuns).toBeGreaterThan(SEEDS * 20);
  });
});
