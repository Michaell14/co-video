import { describe, expect, it } from 'vitest';
import {
  MAIN,
  MAX_NEST,
  PLAN_LIMIT,
  applyEdits,
  audibleTracks,
  audioPlan,
  clipEnd,
  emptyProject,
  everySequence,
  framesToSeconds,
  heardThrough,
  isRefused,
  makeClip,
  makeCompound,
  makeTrack,
  placeClips,
  rootOf,
  secondsToFrame,
  sequenceOf,
  splitClips,
  tracksOf,
  trimClips,
  viewOf,
} from '../src';
import type { AudioPlan, Clip, Edit, ID, Project, Sequence, Track } from '../src';
import { MEDIA, NOW, clip, make, put, stage } from './compound-helpers';
import { deepFreeze, int, pick, randomProject, resetIds, seeded, some } from './compound-random';
import { runsAmong } from './mixdown-helpers';

/** How many projects the random tests try. They are the same on every run; `FUZZ_SEEDS` asks for more. */
const SEEDS = Number(process.env.FUZZ_SEEDS ?? 300);

const NTSC = { fpsNum: 30000, fpsDen: 1001 };

/**
 * The clips the mixer gave a voice before there were compound clips, in the order it met them,
 * written down as it stood in its loop: an audio clip that is switched on, not muted, has a file,
 * and lies on a track that is heard.
 */
function oldVoices(p: Project): Clip[] {
  const audible = audibleTracks(p);
  const out: Clip[] = [];
  for (const c of Object.values(p.clips)) {
    if (c.type !== 'audio' || !c.enabled || c.audioMuted || !c.assetId) continue;
    if (!audible.has(c.trackId)) continue;
    if (!p.tracks[c.trackId]) continue;
    out.push(c);
  }
  return out;
}

/**
 * The way a voice's sound takes to the master at `frame`, as the plan routes it: bus, send, bus, …
 * The buses of a run play into every piece of it, and the sound goes on through the piece that is
 * heard at the frame.
 */
function route(plan: AudioPlan, bus: string, frame: number): string[] {
  const buses = new Map(plan.buses.map((b) => [b.key, b]));
  const out: string[] = [];
  for (let at: string | null = bus; at !== null;) {
    const b = buses.get(at);
    if (!b) throw new Error(`no bus ${at}`);
    out.push(`bus ${b.key}`);
    if (b.into === null) break;
    const pieces = plan.sends.filter((s) => (s.mix ?? s.key) === b.into);
    if (!pieces.some((s) => s.key === b.into)) throw new Error(`no send ${b.into}`);
    const heard = pieces.filter((s) => frame >= s.from && frame < s.to);
    if (heard.length !== 1) throw new Error(`${heard.length} pieces of ${b.into} are heard at ${frame}`);
    out.push(`send ${heard[0].key}`);
    at = heard[0].into;
  }
  return out;
}

/** What the plan says is heard at `frame`: each voice with the frame of its clip it is at, and its way out. */
function plannedAt(plan: AudioPlan, frame: number): string[] {
  const out: string[] = [];
  for (const v of plan.voices) {
    if (frame < v.from || frame >= v.to) continue;
    out.push(
      `${v.key} at ${frame - v.clip.start} of ${v.clip.assetId} by ${route(plan, v.bus, frame).join(' > ')}`,
    );
  }
  return out.sort();
}

/**
 * What is heard at `frame` of the timeline `p` shows, found the slow way, one frame at a time:
 * each clip under the frame on a track that is heard, and for the sound of a compound clip at
 * normal speed whatever is heard at the frame of its sequence it shows there, which is the frame
 * its `sourceIn` names plus how far into the clip the frame is.
 *
 * Compound clips that continue one another play their sequence once: what is heard inside goes
 * by the first of them, through tracks that are that one's, and out through the one that lies
 * under the frame. `from` and `to` are the frames of `view` that are shown at all on the way here:
 * a compound clip that lies outside them is not played, and continues nothing.
 */
function heardAt(
  p: Project,
  frame: number,
  view: Project = p,
  path: readonly ID[] = [p.seq],
  prefix = '',
  out: string[] = [],
  way: string[] = [],
  from = -Infinity,
  to = Infinity,
): string[] {
  const audible = audibleTracks(view);
  const heard = (c: Clip): boolean =>
    c.type === 'audio' && c.enabled && !c.audioMuted && audible.has(c.trackId);
  const played = (c: Clip): boolean =>
    c.seqId != null &&
    !(c.speed !== 1 || c.ramp || c.reverse || c.freeze) &&
    !(!sequenceOf(p, c.seqId) || path.includes(c.seqId) || path.length > MAX_NEST);
  const runs = runsAmong(
    p,
    Object.values(view.clips).filter((c) => heard(c) && played(c) && c.start < to && clipEnd(c) > from),
  );
  for (const c of Object.values(view.clips)) {
    if (!heard(c)) continue;
    if (frame < c.start || frame >= clipEnd(c)) continue;
    const onward = [`bus ${prefix}${c.trackId}`, ...way];
    if (c.seqId == null) {
      if (c.assetId)
        out.push(`${prefix}${c.id} at ${frame - c.start} of ${c.assetId} by ${onward.join(' > ')}`);
      continue;
    }
    const run = runs.find((r) => r.includes(c));
    if (!run) continue;
    const key = prefix + run[0].id;
    const by = secondsToFrame(c.sourceIn, p.settings) - c.start;
    heardAt(
      p,
      frame + by,
      viewOf(p, c.seqId),
      [...path, c.seqId],
      `${key}/`,
      out,
      [`send ${prefix}${c.id}`, ...onward],
      Math.max(from, run[0].start) + by,
      Math.min(to, clipEnd(run[run.length - 1])) + by,
    );
  }
  return prefix ? out : out.sort();
}

/** The last frame anything of `p` can sound at, compound clips included. */
const lastFrame = (p: Project): number => Math.max(0, ...Object.values(p.clips).map(clipEnd));

/** Every key of a plan is given out once, and every bus and send it names is there. */
function sound(plan: AudioPlan): void {
  const buses = new Set(plan.buses.map((b) => b.key));
  const sends = new Set(plan.sends.map((s) => s.key));
  expect(buses.size).toBe(plan.buses.length);
  expect(sends.size).toBe(plan.sends.length);
  expect(new Set(plan.voices.map((v) => v.key)).size).toBe(plan.voices.length);
  for (const b of plan.buses) if (b.into !== null) expect(sends.has(b.into), b.key).toBe(true);
  const byKey = new Map(plan.sends.map((s) => [s.key, s]));
  for (const s of plan.sends) {
    expect(buses.has(s.into), s.key).toBe(true);
    expect(s.to).toBeGreaterThan(s.from);
    expect(s.from).toBeGreaterThanOrEqual(s.clip.start);
    expect(s.to).toBeLessThanOrEqual(clipEnd(s.clip));
    // A piece of a run names the run's first piece, and its neighbours name it back, frame on frame.
    expect(s.mix === undefined, s.key).toBe(s.prev === undefined && s.next === undefined);
    if (s.prev !== undefined)
      expect(byKey.get(s.prev), s.key).toMatchObject({ next: s.key, to: s.from, mix: s.mix });
    if (s.next !== undefined)
      expect(byKey.get(s.next), s.key).toMatchObject({ prev: s.key, from: s.to, mix: s.mix });
    if (s.mix !== undefined) expect(s.prev === undefined, s.key).toBe(s.mix === s.key);
  }
  for (const v of plan.voices) {
    expect(buses.has(v.bus), v.key).toBe(true);
    expect(v.to).toBeGreaterThan(v.from);
    expect(v.from).toBeGreaterThanOrEqual(v.clip.start);
    expect(v.to).toBeLessThanOrEqual(clipEnd(v.clip));
  }
}

const apply = (p: Project, edits: Edit[]): Project => applyEdits(p, edits);
const patch = (p: Project, id: ID, change: Partial<Clip>): Project =>
  apply(p, [{ op: 'updateClip', id, patch: change }]);
const keys = (list: { key: string }[]): string[] => list.map((x) => x.key).sort();
const voice = (plan: AudioPlan, key: string) => {
  const v = plan.voices.find((x) => x.key === key);
  if (!v) throw new Error(`no voice ${key}`);
  return v;
};

/**
 * `stage()` with two sound clips side by side on `a1`, `x` over frames 100 to 150 and `y` over 150
 * to 200, made into one compound clip: its sound lies on `a1` over frames 100 to 200.
 */
function pair(settings = {}) {
  const p = put(stage({}, settings), clip('x', 'audio', 'a1', 100, 50), clip('y', 'audio', 'a1', 150, 50));
  const m = make(p, ['x', 'y']);
  const snd = m.snd as Clip;
  const inner = Object.keys(sequenceOf(m.q, m.seq)!.tracks)[0];
  return { p, q: m.q, seq: m.seq, C: snd.id, inner };
}

describe('the plan of a project without compound clips', () => {
  it('is the clips the mixer played before, in its order, each into its track', () => {
    let voices = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      resetIds();
      const rnd = seeded(seed * 7919);
      let p = randomProject(rnd, { speeds: true, perTrack: 8 });
      // What a random project is short of: solo, muted clips, clips without a file, a clip on a
      // track that is not there.
      const edits: Edit[] = [];
      for (const t of tracksOf(p).audio)
        if (rnd() < 0.15) edits.push({ op: 'updateTrack', id: t.id, patch: { solo: true } });
      for (const c of Object.values(p.clips)) {
        if (c.type !== 'audio') continue;
        if (rnd() < 0.1) edits.push({ op: 'updateClip', id: c.id, patch: { audioMuted: true } });
        if (rnd() < 0.08) edits.push({ op: 'updateClip', id: c.id, patch: { assetId: null } });
        if (rnd() < 0.05) edits.push({ op: 'updateClip', id: c.id, patch: { trackId: 'nowhere' } });
      }
      p = deepFreeze(apply(p, edits));
      const plan = audioPlan(p);
      const old = oldVoices(p);
      voices += old.length;
      expect(plan.voices.length, `seed ${seed}`).toBe(old.length);
      plan.voices.forEach((v, i) => {
        // The clip itself, not a copy; under its own id; over its own frames.
        expect(v.clip, `seed ${seed}`).toBe(old[i]);
        expect(v).toEqual({
          key: old[i].id,
          clip: old[i],
          bus: old[i].trackId,
          from: old[i].start,
          to: clipEnd(old[i]),
        });
      });
      const audible = audibleTracks(p);
      const heard = tracksOf(p).audio.filter((t) => audible.has(t.id));
      expect(plan.buses).toEqual(
        heard.map((t) => ({ key: t.id, track: t, by: 0, marked: false, into: null })),
      );
      plan.buses.forEach((b, i) => expect(b.track).toBe(heard[i]));
      expect(plan.sends).toEqual([]);
    }
    expect(voices).toBeGreaterThan(SEEDS);
  });

  it('is made once for a project', () => {
    const p = put(stage(), clip('x', 'audio', 'a1', 0, 50));
    expect(audioPlan(p)).toBe(audioPlan(p));
    expect(audioPlan({ ...p })).not.toBe(audioPlan(p));
    expect(audioPlan({ ...p })).toEqual(audioPlan(p));
  });

  it('has nothing for a project with nothing in it', () => {
    const none = new Set();
    expect(audioPlan(emptyProject())).toEqual({
      buses: [],
      sends: [],
      voices: [],
      stops: none,
      softIn: none,
      softOut: none,
    });
  });
});

describe('the sound of a compound clip', () => {
  it('is a send into its track, a bus for each track inside, and a voice for each clip inside', () => {
    const { q, C, inner } = pair();
    const plan = audioPlan(q);
    sound(plan);
    expect(plan.sends).toEqual([{ key: C, clip: q.clips[C], into: 'a1', from: 100, to: 200 }]);
    expect(plan.sends[0].clip).toBe(q.clips[C]);
    expect(keys(plan.buses)).toEqual([`${C}/${inner}`, 'a1', 'a2'].sort());
    expect(plan.buses.find((b) => b.key === `${C}/${inner}`)).toMatchObject({ into: C });
    expect(plan.buses.find((b) => b.key === `${C}/${inner}`)!.track).toBe(
      sequenceOf(q, q.clips[C].seqId!)!.tracks[inner],
    );
    expect(plan.buses.filter((b) => b.into === null).map((b) => b.key)).toEqual(['a1', 'a2']);
    // Made where the clips lay, it shows them where they lie: the clips themselves, not copies.
    const x = sequenceOf(q, q.clips[C].seqId!)!.clips.x;
    expect(plan.voices).toEqual([
      { key: `${C}/x`, clip: x, bus: `${C}/${inner}`, from: 100, to: 150 },
      { key: `${C}/y`, clip: { ...x, id: 'y', start: 150 }, bus: `${C}/${inner}`, from: 150, to: 200 },
    ]);
    expect(voice(plan, `${C}/x`).clip).toBe(x);
  });

  for (const [name, settings] of [
    ['at 30 frames a second', {}],
    ['at 29.97', NTSC],
  ] as const) {
    it(`follows the compound clip when it is moved, trimmed and split, ${name}`, () => {
      const { q, C, inner, seq } = pair(settings);
      const bus = `${C}/${inner}`;
      const x = sequenceOf(q, seq)!.clips.x;
      const y = sequenceOf(q, seq)!.clips.y;

      // Moved 300 frames later, and onto the other track: the clips inside lie 300 frames later.
      const moved = apply(q, placeClips(q, [{ id: C, start: 400, trackId: 'a2' }]));
      let plan = audioPlan(moved);
      sound(plan);
      expect(plan.sends).toEqual([{ key: C, clip: moved.clips[C], into: 'a2', from: 400, to: 500 }]);
      expect(plan.voices).toEqual([
        { key: `${C}/x`, clip: { ...x, start: 400 }, bus, from: 400, to: 450 },
        { key: `${C}/y`, clip: { ...y, start: 450 }, bus, from: 450, to: 500 },
      ]);

      // Twenty frames off its head: it starts later and shows the same frames at the same places.
      // The clip inside is not cut: it still starts at 400, and may sound from 420.
      const trimmed = apply(moved, trimClips(moved, [C], 'start', 20));
      expect(trimmed.clips[C]).toMatchObject({ start: 420, duration: 80 });
      expect(secondsToFrame(trimmed.clips[C].sourceIn, trimmed.settings)).toBe(120);
      plan = audioPlan(trimmed);
      sound(plan);
      expect(plan.sends).toEqual([{ key: C, clip: trimmed.clips[C], into: 'a2', from: 420, to: 500 }]);
      expect(plan.voices).toEqual([
        { key: `${C}/x`, clip: { ...x, start: 400 }, bus, from: 420, to: 450 },
        { key: `${C}/y`, clip: { ...y, start: 450 }, bus, from: 450, to: 500 },
      ]);
      // The same clip at the same place is the same object as before the trim.
      expect(voice(plan, `${C}/x`).clip).toBe(voice(audioPlan(moved), `${C}/x`).clip);

      // Thirty off its tail: `y` may sound up to 470 and is as long as it was.
      const short = apply(trimmed, trimClips(trimmed, [C], 'end', -30));
      plan = audioPlan(short);
      expect(plan.voices).toEqual([
        { key: `${C}/x`, clip: { ...x, start: 400 }, bus, from: 420, to: 450 },
        { key: `${C}/y`, clip: { ...y, start: 450 }, bus, from: 450, to: 470 },
      ]);

      // Split at 460: two compound clips of which the second carries on where the first stops.
      // They play the sequence once, through the tracks of the first, and `y` is one voice that
      // sounds across the cut: nothing inside is any different for it.
      const cut = splitClips(short, [C], 460);
      const halves = apply(short, cut.edits);
      const D = cut.created[0];
      plan = audioPlan(halves);
      sound(plan);
      expect(plan.sends).toEqual([
        { key: C, clip: halves.clips[C], into: 'a2', from: 420, to: 460, mix: C, next: D },
        { key: D, clip: halves.clips[D], into: 'a2', from: 460, to: 470, mix: C, prev: C },
      ]);
      expect(keys(plan.buses)).toEqual([bus, 'a1', 'a2'].sort());
      expect(plan.voices).toEqual(audioPlan(short).voices);
      // The voices are the very clips they were before the cut.
      for (const key of [`${C}/x`, `${C}/y`])
        expect(voice(plan, key).clip).toBe(voice(audioPlan(short), key).clip);
      // Each piece lets through what sounds in its own frames.
      expect(heardThrough(plan, C)).toEqual([
        { voice: voice(plan, `${C}/x`), from: 420, to: 450 },
        { voice: voice(plan, `${C}/y`), from: 450, to: 460 },
      ]);
      expect(heardThrough(plan, D)).toEqual([{ voice: voice(plan, `${C}/y`), from: 460, to: 470 }]);

      // Moved to the very start of the timeline, the second half carries on nothing, and plays
      // the sequence for itself, through tracks of its own. It shows `y` from its 11th frame on:
      // the clip inside begins before the timeline does.
      const early = apply(halves, placeClips(halves, [{ id: D, start: 0, trackId: 'a1' }]));
      plan = audioPlan(early);
      sound(plan);
      expect(plan.sends).toEqual([
        { key: D, clip: early.clips[D], into: 'a1', from: 0, to: 10 },
        { key: C, clip: early.clips[C], into: 'a2', from: 420, to: 460 },
      ]);
      expect(keys(plan.buses)).toEqual([bus, `${D}/${inner}`, 'a1', 'a2'].sort());
      expect(voice(plan, `${D}/y`)).toEqual({
        key: `${D}/y`,
        clip: { ...y, start: -10 },
        bus: `${D}/${inner}`,
        from: 0,
        to: 10,
      });
      for (const p of [moved, trimmed, short, halves, early])
        for (let f = 0; f <= 520; f++)
          expect(plannedAt(audioPlan(p), f), `frame ${f}`).toEqual(heardAt(p, f));
    });
  }

  it('is silent where the compound clip shows frames its sequence has nothing on', () => {
    const { q, C, seq } = pair();
    // The clips inside are moved away under the compound clip, as a ripple inside does.
    const inside = viewOf(q, seq);
    const gone = rootOf(
      apply(inside, placeClips(inside, [{ id: 'y', start: 400, trackId: inside.clips.y.trackId }])),
    );
    const plan = audioPlan(gone);
    expect(keys(plan.voices)).toEqual([`${C}/x`]);
    expect(plan.sends[0]).toMatchObject({ from: 100, to: 200 });
    // One frame past its contents is one silent frame: sound holds no frame, as a picture does.
    const over = patch(q, C, { duration: 101 });
    expect(voice(audioPlan(over), `${C}/y`)).toMatchObject({ from: 150, to: 200 });
    expect(plannedAt(audioPlan(over), 200)).toEqual([]);
  });

  it('is two sounds when two compound clips show one sequence at once', () => {
    const { q, C, seq, inner } = pair();
    const twin = makeClip('audio', 'a2', { ...q.clips[C], id: 'twin', trackId: 'a2', start: 130 });
    const both = put(q, twin);
    const plan = audioPlan(both);
    sound(plan);
    expect(keys(plan.sends)).toEqual([C, 'twin'].sort());
    expect(keys(plan.buses)).toEqual([`${C}/${inner}`, `twin/${inner}`, 'a1', 'a2'].sort());
    expect(keys(plan.voices)).toEqual([`${C}/x`, `${C}/y`, 'twin/x', 'twin/y'].sort());
    const x = sequenceOf(both, seq)!.clips.x;
    expect(voice(plan, `${C}/x`).clip).toBe(x);
    expect(voice(plan, 'twin/x')).toEqual({
      key: 'twin/x',
      clip: { ...x, start: 130 },
      bus: `twin/${inner}`,
      from: 130,
      to: 180,
    });
    // Frame 160 hears `y` ten frames in through one and `x` thirty frames in through the other.
    expect(plannedAt(plan, 160)).toEqual(
      [
        `${C}/y at 10 of ${MEDIA.id} by bus ${C}/${inner} > send ${C} > bus a1`,
        `twin/x at 30 of ${MEDIA.id} by bus twin/${inner} > send twin > bus a2`,
      ].sort(),
    );
    // At the same place on another track they show the very same clips.
    const beside = patch(both, 'twin', { start: 100 });
    expect(voice(audioPlan(beside), 'twin/x').clip).toBe(x);
  });

  it('keeps mute and solo to the sequence they are set in', () => {
    const p = put(
      stage(),
      clip('x', 'audio', 'a1', 100, 50),
      clip('y', 'audio', 'a2', 100, 50),
      clip('z', 'audio', 'a2', 300, 50),
    );
    const m = make(p, ['x', 'y']);
    const C = m.snd!.id;
    const inside = viewOf(m.q, m.seq);
    const [t1, t2] = tracksOf(inside).audio.map((t) => t.id);
    expect(inside.clips.x.trackId).toBe(t1);
    const set = (id: ID, change: Partial<Track>): Project =>
      apply(m.q, [{ op: 'updateTrack', id, patch: change }]);

    expect(keys(audioPlan(m.q).voices)).toEqual([`${C}/x`, `${C}/y`, 'z'].sort());
    // A solo inside silences the other track inside, and nothing outside.
    let plan = audioPlan(set(t1, { solo: true }));
    expect(keys(plan.voices)).toEqual([`${C}/x`, 'z'].sort());
    expect(keys(plan.buses.filter((b) => b.into !== null))).toEqual([`${C}/${t1}`]);
    // A mute inside likewise.
    plan = audioPlan(set(t1, { muted: true }));
    expect(keys(plan.voices)).toEqual([`${C}/y`, 'z'].sort());
    expect(keys(plan.buses.filter((b) => b.into !== null))).toEqual([`${C}/${t2}`]);
    // A solo outside silences the compound clip with its track, whatever is set inside.
    plan = audioPlan(set('a2', { solo: true }));
    expect(keys(plan.voices)).toEqual(['z']);
    expect(plan.sends).toEqual([]);
    expect(keys(plan.buses)).toEqual(['a2']);
    // On the soloed track itself it sounds whole.
    const track = m.q.clips[C].trackId;
    plan = audioPlan(set(track, { solo: true }));
    expect(keys(plan.voices)).toEqual([`${C}/x`, `${C}/y`].sort());
    plan = audioPlan(set(track, { muted: true }));
    expect(keys(plan.voices)).toEqual(['z']);
    expect(plan.sends).toEqual([]);
    // The compound clip muted or switched off: nothing of it.
    for (const change of [{ audioMuted: true }, { enabled: false }]) {
      plan = audioPlan(patch(m.q, C, change));
      expect(keys(plan.voices)).toEqual(['z']);
      expect(plan.sends).toEqual([]);
    }
    // A clip inside muted or switched off, or without a file: that clip alone.
    for (const change of [{ audioMuted: true }, { enabled: false }, { assetId: null }])
      expect(keys(audioPlan(patch(m.q, 'x', change)).voices)).toEqual([`${C}/y`, 'z'].sort());
    // Opened, the sequence is a timeline like any other, and its own solo counts.
    expect(keys(audioPlan(viewOf(set(t1, { solo: true }), m.seq)).voices)).toEqual(['x']);
  });

  it('is silent at any speed but normal, backwards and held', () => {
    const { q, C } = pair();
    const ramp = [
      { m: 3.4, v: 1 },
      { m: 4, v: 2 },
    ];
    for (const change of [{ speed: 2 }, { speed: 0.5 }, { reverse: true }, { ramp }, { freeze: true }]) {
      const plan = audioPlan(patch(q, C, change));
      expect(plan, JSON.stringify(change)).toEqual({
        buses: audioPlan(q).buses.filter((b) => b.into === null),
        sends: [],
        voices: [],
        stops: new Set(),
        softIn: new Set(),
        softOut: new Set(),
      });
    }
    // Keeping its pitch means nothing at normal speed.
    expect(keys(audioPlan(patch(q, C, { keepPitch: true })).voices)).toEqual([`${C}/x`, `${C}/y`].sort());
    // The picture of a compound clip makes no sound, and the clips inside play at any speed.
    const pictured = patch(q, C, { type: 'video', trackId: 'v1' });
    expect(audioPlan(pictured).voices).toEqual([]);
    const fast = patch(q, 'x', { speed: 2, reverse: true });
    expect(voice(audioPlan(fast), `${C}/x`).clip).toBe(sequenceOf(fast, q.clips[C].seqId!)!.clips.x);
  });
});

/**
 * A project put together by hand: `holds` says for each sequence which sequences it has the sound
 * of, one after the other on its one sound track, followed by a sound clip of its own, `own:<id>`.
 * A compound clip is `<holder>><shown>`, 100 frames long, and shows its sequence from frame 0.
 */
function tower(holds: Record<ID, readonly ID[]>): Project {
  const sequences: Record<ID, Sequence> = {};
  for (const [id, shown] of Object.entries({ [MAIN]: [], ...holds })) {
    const t = { ...makeTrack('audio', 0, undefined, id), id: `track:${id}` };
    const clips: Record<ID, Clip> = {};
    shown.forEach((seqId, i) => {
      const cid = `${id}>${seqId}`;
      clips[cid] = makeClip('audio', t.id, { id: cid, seqId, start: i * 100, duration: 100 });
    });
    const own = makeClip('audio', t.id, {
      id: `own:${id}`,
      assetId: MEDIA.id,
      start: shown.length * 100,
      duration: 100,
    });
    clips[own.id] = own;
    sequences[id] = { id, name: id, createdAt: 0, tracks: { [t.id]: t }, clips, markers: {} };
  }
  const main = sequences[MAIN];
  return {
    ...emptyProject(),
    assets: { [MEDIA.id]: MEDIA },
    tracks: main.tracks,
    clips: main.clips,
    sequences,
  };
}

/** The sequences whose own clip the plan of `p` has a voice for. */
const reached = (p: Project): string[] =>
  audioPlan(p)
    .voices.map((v) => v.clip.id)
    .filter((id) => id.startsWith('own:'))
    .map((id) => id.slice(4))
    .sort();

describe('compound clips inside compound clips', () => {
  it('sound through every level, each clip under the ids of the compound clips it is inside', () => {
    // main shows s1, which shows s2. Each compound clip shows the first 100 frames of its sequence,
    // and those are the compound clip inside it: the clip of s2 is all that is heard of them.
    const p = tower({ [MAIN]: ['s1'], s1: ['s2'], s2: [] });
    const plan = audioPlan(p);
    sound(plan);
    expect(keys(plan.sends)).toEqual(['main>s1', 'main>s1/s1>s2'].sort());
    expect(plan.sends[1]).toMatchObject({ into: 'main>s1/track:s1', from: 0, to: 100 });
    expect(keys(plan.buses)).toEqual(['track:main', 'main>s1/track:s1', 'main>s1/s1>s2/track:s2'].sort());
    expect(keys(plan.voices)).toEqual(['own:main', 'main>s1/s1>s2/own:s2'].sort());
    expect(plannedAt(plan, 40)).toEqual([
      `main>s1/s1>s2/own:s2 at 40 of ${MEDIA.id} by bus main>s1/s1>s2/track:s2 > send main>s1/s1>s2 > bus main>s1/track:s1 > send main>s1 > bus track:main`,
    ]);
    for (let f = 0; f < 320; f += 7) expect(plannedAt(plan, f)).toEqual(heardAt(p, f));
  });

  it('are cut by every compound clip on the way, and lie where all of them together put them', () => {
    // s2 has a clip over its frames 0 to 100. s1 shows frames 30 to 80 of s2 at its own frames 200
    // to 250, and main shows frames 190 to 260 of s1 at 500 to 570.
    const s2t = { ...makeTrack('audio', 0, undefined, 's2'), id: 't2' };
    const s1t = { ...makeTrack('audio', 0, undefined, 's1'), id: 't1' };
    const a = { ...makeTrack('audio', 0), id: 'a' };
    const deep = makeClip('audio', 't2', { id: 'deep', assetId: MEDIA.id, start: 0, duration: 100 });
    const mid = makeClip('audio', 't1', { id: 'mid', seqId: 's2', start: 200, duration: 50, sourceIn: 1 });
    const edge = makeClip('audio', 't1', { id: 'edge', assetId: MEDIA.id, start: 150, duration: 45 });
    const top = makeClip('audio', 'a', {
      id: 'top',
      seqId: 's1',
      start: 500,
      duration: 70,
      sourceIn: 190 / 30,
    });
    const p = apply(emptyProject(), [
      { op: 'addSequence', sequence: { id: 's1', name: 's1', createdAt: 0 } },
      { op: 'addSequence', sequence: { id: 's2', name: 's2', createdAt: 0 } },
      { op: 'addTrack', track: a },
      { op: 'addTrack', track: s1t },
      { op: 'addTrack', track: s2t },
      { op: 'addClip', clip: deep },
      { op: 'addClip', clip: mid },
      { op: 'addClip', clip: edge },
      { op: 'addClip', clip: top },
    ]);
    const plan = audioPlan(p);
    sound(plan);
    expect(plan.sends).toEqual([
      { key: 'top', clip: top, into: 'a', from: 500, to: 570 },
      // In frames of main: s1's frame 200 is main's 510.
      { key: 'top/mid', clip: { ...mid, start: 510 }, into: 'top/t1', from: 510, to: 560 },
    ]);
    expect(plan.voices).toEqual([
      // `edge` ends at s1's frame 195, five frames into what main shows.
      { key: 'top/edge', clip: { ...edge, start: 460 }, bus: 'top/t1', from: 500, to: 505 },
      // `deep` starts at s2's frame 0, which s1 would show at 170 and main at 480.
      { key: 'top/mid/deep', clip: { ...deep, start: 480 }, bus: 'top/mid/t2', from: 510, to: 560 },
    ]);
    for (let f = 480; f < 600; f++) expect(plannedAt(plan, f), `frame ${f}`).toEqual(heardAt(p, f));
    // A compound clip inside that lies outside what the one around it shows adds nothing at all.
    const out = patch(p, 'top', { duration: 5 });
    expect(keys(audioPlan(out).sends)).toEqual(['top']);
    expect(keys(audioPlan(out).voices)).toEqual(['top/edge']);
  });

  it(`go ${MAX_NEST} deep and no deeper, from whichever timeline is played`, () => {
    const holds: Record<ID, ID[]> = { [MAIN]: ['s1'] };
    for (let i = 1; i <= MAX_NEST + 2; i++) holds[`s${i}`] = i < MAX_NEST + 2 ? [`s${i + 1}`] : [];
    // Every sequence shows the next one over its first 100 frames and has a clip of its own after
    // that, which the compound clip above does not show: make each show 200 frames.
    let p = tower(holds);
    for (const s of Object.values(everySequence(p)))
      for (const c of Object.values(s.clips))
        if (c.seqId != null) p = rootOf(patch(viewOf(p, s.id), c.id, { duration: 200 }));
    // From main: main itself and four sequences below it.
    expect(reached(p)).toEqual(['main', 's1', 's2', 's3', 's4']);
    expect(audioPlan(p).sends.length).toBe(MAX_NEST);
    // Opened one level down, the plan reaches one level further: four below the one played.
    expect(reached(viewOf(p, 's1'))).toEqual(['s1', 's2', 's3', 's4', 's5']);
    expect(reached(viewOf(p, 's2'))).toEqual(['s2', 's3', 's4', 's5', 's6']);
    expect(reached(viewOf(p, 's6'))).toEqual(['s6']);
    for (const seq of Object.keys(everySequence(p))) {
      const view = viewOf(p, seq);
      sound(audioPlan(view));
      for (let f = 0; f < 320; f += 13) expect(plannedAt(audioPlan(view), f)).toEqual(heardAt(view, f));
    }
  });

  it('are silent where they would lead back into a sequence already entered, and where the sequence is gone', () => {
    // main shows a, a shows b and c, b shows a again, c shows itself and a sequence that is not there.
    let p = tower({ [MAIN]: ['a', 'gone'], a: ['b', 'c'], b: ['a'], c: ['c', 'nowhere'] });
    for (const s of Object.values(everySequence(p)))
      for (const c of Object.values(s.clips))
        if (c.seqId != null) p = rootOf(patch(viewOf(p, s.id), c.id, { duration: 400 }));
    // Every timeline can be played, and each cuts where its own way down closes a loop.
    expect(reached(p)).toEqual(['a', 'b', 'c', 'main']);
    expect(reached(viewOf(p, 'a'))).toEqual(['a', 'b', 'c']);
    expect(reached(viewOf(p, 'b'))).toEqual(['a', 'b', 'c']);
    expect(reached(viewOf(p, 'c'))).toEqual(['c']);
    for (const seq of Object.keys(everySequence(p))) {
      const view = viewOf(p, seq);
      const plan = audioPlan(view);
      sound(plan);
      // No compound clip that shows a missing sequence, or one already on the way, is in the plan.
      for (const s of plan.sends) {
        const way = [seq, ...s.key.split('/').map((id) => id.split('>')[1])];
        expect(new Set(way).size, s.key).toBe(way.length);
        expect(way).not.toContain('gone');
        expect(way).not.toContain('nowhere');
      }
      for (let f = 0; f < 900; f += 17) expect(plannedAt(plan, f)).toEqual(heardAt(view, f));
    }
  });

  it('add no more than a plan can hold, and the same for everyone', () => {
    // Four sequences, each with the sound of the next sixty times over, all at once: thirteen
    // million voices are asked for by a document of two hundred and fifty clips.
    const wide = (order: (clips: Clip[]) => Clip[]): Project => {
      const sequences: Record<ID, Sequence> = {};
      const names = [MAIN, 'w1', 'w2', 'w3', 'w4'];
      names.forEach((id, level) => {
        const tracks: Record<ID, Track> = {};
        const clips: Clip[] = [];
        for (let i = 0; i < (level < 4 ? 60 : 1); i++) {
          const t = { ...makeTrack('audio', i, undefined, id), id: `${id}.t${i}` };
          tracks[t.id] = t;
          clips.push(
            level < 4
              ? makeClip('audio', t.id, {
                  id: `${id}.c${i}`,
                  seqId: names[level + 1],
                  start: 0,
                  duration: 10,
                })
              : makeClip('audio', t.id, { id: 'leaf', assetId: MEDIA.id, start: 0, duration: 10 }),
          );
        }
        if (id === MAIN) {
          tracks.own = { ...makeTrack('audio', 100), id: 'own' };
          clips.push(makeClip('audio', 'own', { id: 'mine', assetId: MEDIA.id, start: 0, duration: 10 }));
        }
        sequences[id] = {
          id,
          name: id,
          createdAt: 0,
          tracks,
          clips: Object.fromEntries(order(clips).map((c) => [c.id, c])),
          markers: {},
        };
      });
      const main = sequences[MAIN];
      return {
        ...emptyProject(),
        assets: { [MEDIA.id]: MEDIA },
        tracks: main.tracks,
        clips: main.clips,
        sequences,
      };
    };
    const plan = audioPlan(wide((c) => c));
    const added =
      plan.sends.length + plan.voices.length - 1 + plan.buses.filter((b) => b.into !== null).length;
    expect(added).toBe(PLAN_LIMIT);
    // The timeline's own clip is there whatever compound clips ask for.
    expect(plan.voices[0].key).toBe('mine');
    sound(plan);
    // Another peer holds the same clips in another order, and cuts at the same place.
    const other = audioPlan(wide((c) => c.slice().reverse()));
    expect(keys(other.voices)).toEqual(keys(plan.voices));
    expect(keys(other.sends)).toEqual(keys(plan.sends));
    expect(keys(other.buses)).toEqual(keys(plan.buses));
  });

  it('never give two things one key, whatever the ids are', () => {
    // A clip of the timeline called as a clip inside a compound clip would be, a track likewise.
    const { q, C, inner } = pair();
    const once = (plan: AudioPlan): void => {
      sound(plan);
      const clipKeys = [...plan.voices, ...plan.sends].map((x) => x.key);
      expect(new Set(clipKeys).size).toBe(clipKeys.length);
      const busKeys = plan.buses.map((b) => b.key);
      expect(new Set(busKeys).size).toBe(busKeys.length);
    };
    // What is on the timeline itself is there, as in any project without compound clips, and of
    // what is inside only the one thing of the same name is left out.
    const clipped = put(q, clip(`${C}/x`, 'audio', 'a2', 0, 10));
    let plan = audioPlan(clipped);
    once(plan);
    expect(voice(plan, `${C}/x`).clip).toBe(clipped.clips[`${C}/x`]);
    expect(keys(plan.voices)).toEqual([`${C}/x`, `${C}/y`]);

    const tracked = apply(q, [{ op: 'addTrack', track: { ...makeTrack('audio', 5), id: `${C}/${inner}` } }]);
    plan = audioPlan(tracked);
    once(plan);
    expect(plan.buses.find((b) => b.key === `${C}/${inner}`)!.into).toBe(null);
    expect(keys(plan.sends)).toEqual([C]);
  });
});

describe('what stays the same from one plan to the next', () => {
  /** `pair()` with its compound clip moved 300 frames later, a second one beside it, and a clip `z` on a2. */
  function scene() {
    const made = pair();
    let q = apply(made.q, placeClips(made.q, [{ id: made.C, start: 400, trackId: 'a1' }]));
    q = put(
      q,
      makeClip('audio', 'a2', { ...q.clips[made.C], id: 'twin', trackId: 'a2', start: 430 }),
      clip('z', 'audio', 'a2', 0, 50),
    );
    return { ...made, q };
  }
  const clipsOf = (plan: AudioPlan): Map<string, Clip> => new Map(plan.voices.map((v) => [v.key, v.clip]));
  const sendsOf = (plan: AudioPlan): Map<string, Clip> => new Map(plan.sends.map((s) => [s.key, s.clip]));
  /** The keys whose clip is another object in `b` than in `a`. */
  const changed = (a: Map<string, Clip>, b: Map<string, Clip>): string[] => {
    expect([...b.keys()].sort()).toEqual([...a.keys()].sort());
    return [...a.keys()].filter((key) => a.get(key) !== b.get(key)).sort();
  };

  it('is every clip that an edit did not touch, inside compound clips as on the timeline', () => {
    const { q, C } = scene();
    const before = audioPlan(q);
    expect(before.voices.length).toBe(5);
    // An edit elsewhere on the timeline.
    let after = audioPlan(patch(q, 'z', { volume: -3 }));
    expect(changed(clipsOf(before), clipsOf(after))).toEqual(['z']);
    expect(changed(sendsOf(before), sendsOf(after))).toEqual([]);
    // A marker, a setting of a track, a new clip: nothing changes.
    after = audioPlan(apply(q, [{ op: 'updateTrack', id: 'a1', patch: { volume: -6 } }]));
    expect(changed(clipsOf(before), clipsOf(after))).toEqual([]);
    expect(changed(sendsOf(before), sendsOf(after))).toEqual([]);
    // The volume of a clip inside: that clip, in each compound clip that shows it, and no other.
    after = audioPlan(patch(q, 'x', { volume: -3 }));
    expect(changed(clipsOf(before), clipsOf(after))).toEqual([`${C}/x`, 'twin/x'].sort());
    expect(changed(sendsOf(before), sendsOf(after))).toEqual([]);
    expect(after.voices.find((v) => v.key === `${C}/x`)!.clip).toMatchObject({ volume: -3, start: 400 });
    // A fader inside: no clip at all.
    const innerTrack = before.buses.find((b) => b.into === C)!.track;
    after = audioPlan(apply(q, [{ op: 'updateTrack', id: innerTrack.id, patch: { volume: -6 } }]));
    expect(changed(clipsOf(before), clipsOf(after))).toEqual([]);
    expect(after.buses.find((b) => b.into === C)!.track).toMatchObject({ volume: -6 });
    // The volume of a compound clip: its send, and none of the clips it shows.
    after = audioPlan(patch(q, C, { volume: -3 }));
    expect(changed(clipsOf(before), clipsOf(after))).toEqual([]);
    expect(changed(sendsOf(before), sendsOf(after))).toEqual([C]);
    // A compound clip moved: the clips it shows lie elsewhere, the other's stay.
    after = audioPlan(patch(q, C, { start: 401 }));
    expect(changed(clipsOf(before), clipsOf(after))).toEqual([`${C}/x`, `${C}/y`].sort());
    expect(changed(sendsOf(before), sendsOf(after))).toEqual([C]);
    // And moved back, they are the objects they were.
    after = audioPlan(patch(patch(q, C, { start: 401 }), C, { start: 400 }));
    expect(changed(clipsOf(before), clipsOf(after))).toEqual([]);
  });

  it('is the same for a project changed by hand, as a drag shows it before it is committed', () => {
    const { q, C, seq } = scene();
    const before = audioPlan(q);
    // The timeline's clips replaced at the top, as a preview does: `sequences` still has the old ones.
    const preview: Project = { ...q, clips: { ...q.clips, z: { ...q.clips.z, start: 7 } } };
    let after = audioPlan(preview);
    expect(changed(clipsOf(before), clipsOf(after))).toEqual(['z']);
    expect(after.voices.find((v) => v.key === 'z')).toMatchObject({ from: 7, to: 57 });
    // The same of a compound clip dragged: what the top says counts.
    const dragged: Project = { ...q, clips: { ...q.clips, [C]: { ...q.clips[C], start: 500 } } };
    after = audioPlan(dragged);
    expect(changed(clipsOf(before), clipsOf(after))).toEqual([`${C}/x`, `${C}/y`].sort());
    expect(after.voices.find((v) => v.key === `${C}/x`)).toMatchObject({ from: 500, to: 550 });
    // And of the opened compound clip: its own records at the top, a stale copy in `sequences`.
    const inside = viewOf(q, seq);
    const inner: Project = { ...inside, clips: { x: { ...inside.clips.x, start: 90 }, y: inside.clips.y } };
    after = audioPlan(inner);
    expect(after.voices.map((v) => [v.key, v.from])).toEqual([
      ['x', 90],
      ['y', 150],
    ]);
    expect(after.voices[1].clip).toBe(inside.clips.y);
    // Seen from the main timeline of that changed project, the compound clips show the change.
    after = audioPlan(rootOf(inner));
    expect(after.voices.find((v) => v.key === `${C}/x`)).toMatchObject({ from: 400, to: 440 });
  });

  it('holds over many steps of a drag, and lets go of the places a clip is no longer shown at', () => {
    const { q, C } = scene();
    let last = audioPlan(q);
    const seen = new Set<Clip>();
    for (let step = 1; step <= 200; step++) {
      const plan = audioPlan(patch(q, C, { start: 400 + step }));
      // The other compound clip's clips are the same objects all the way through.
      expect(voice(plan, 'twin/x').clip).toBe(voice(last, 'twin/x').clip);
      expect(voice(plan, `${C}/x`).clip.start).toBe(400 + step);
      seen.add(voice(plan, `${C}/x`).clip);
      last = plan;
    }
    expect(seen.size).toBe(200);
    // Back at an early place, long left behind: a new object, since the old one was let go.
    const again = audioPlan(patch(q, C, { start: 401 }));
    expect(seen.has(voice(again, `${C}/x`).clip)).toBe(false);
    // Back at the last place: the object of a moment ago.
    expect(voice(audioPlan({ ...patch(q, C, { start: 600 }) }), `${C}/x`).clip).toBe(
      voice(last, `${C}/x`).clip,
    );
  });
});

describe('the plan of projects put together at random', () => {
  it('is what is heard frame by frame, from every timeline, after making, moving, trimming and splitting compound clips', () => {
    let compounds = 0;
    let nested = 0;
    let voices = 0;
    let continued = 0;
    let across = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      resetIds();
      const rnd = seeded(seed * 15485863);
      const label = `seed ${seed}`;
      let p = randomProject(rnd, {
        fps: seed % 3 === 0 ? [30000, 1001] : undefined,
        speeds: true,
        touching: 0.6,
      });
      // Make compound clips, some of them of clips inside the ones made before.
      for (let round = 0; round < 3; round++) {
        const seqs = Object.keys(everySequence(p));
        const view = viewOf(p, round === 0 ? MAIN : pick(rnd, seqs));
        const all = Object.values(view.clips);
        if (!all.length) continue;
        const ids = some(rnd, all, pick(rnd, [0.2, 0.5, 0.9])).map((c) => c.id);
        if (!ids.length) ids.push(pick(rnd, all).id);
        const r = makeCompound(view, ids, { now: NOW });
        if (isRefused(r)) continue;
        p = rootOf(apply(view, r.edits));
      }
      // Change the compound clips as an editor would, and the tracks and clips around and inside them.
      for (const seq of Object.keys(everySequence(p))) {
        let view = viewOf(p, seq);
        for (const c of Object.values(view.clips)) {
          if (c.type !== 'audio' || !view.clips[c.id]) continue;
          const now = view.clips[c.id];
          const roll = rnd();
          if (c.seqId != null && roll < 0.25) {
            const to = pick(rnd, tracksOf(view).audio).id;
            view = apply(
              view,
              placeClips(view, [{ id: c.id, start: now.start + int(rnd, 40) - 10, trackId: to }]),
            );
          } else if (c.seqId != null && roll < 0.45)
            view = apply(view, trimClips(view, [c.id], 'start', 1 + int(rnd, 12)));
          else if (c.seqId != null && roll < 0.6)
            view = apply(view, trimClips(view, [c.id], 'end', -1 - int(rnd, 12)));
          else if (c.seqId != null && roll < 0.75)
            view = apply(view, splitClips(view, [c.id], now.start + 1 + int(rnd, now.duration)).edits);
          else if (c.seqId != null && roll < 0.8) view = patch(view, c.id, { speed: 2 });
          else if (roll >= 0.9) view = patch(view, c.id, { audioMuted: true });
        }
        for (const t of tracksOf(view).audio) {
          if (rnd() < 0.1) view = apply(view, [{ op: 'updateTrack', id: t.id, patch: { solo: true } }]);
          if (rnd() < 0.1) view = apply(view, [{ op: 'updateTrack', id: t.id, patch: { muted: !t.muted } }]);
        }
        p = rootOf(view);
      }
      deepFreeze(p);
      for (const seq of Object.keys(everySequence(p))) {
        const view = viewOf(p, seq);
        const plan = audioPlan(view);
        sound(plan);
        compounds += plan.sends.length;
        nested += plan.sends.filter((s) => s.key.includes('/')).length;
        voices += plan.voices.filter((v) => v.key.includes('/')).length;
        // Compound clips that carry on another, and voices that sound across the cut into one.
        for (const s of plan.sends) {
          if (s.prev === undefined) continue;
          continued++;
          across += heardThrough(plan, s.key).filter((h) => h.voice.from < s.from).length;
        }
        // A voice inside a compound clip is the clip of its sequence, moved and nothing else.
        for (const v of plan.voices) {
          const id = v.key.slice(v.key.lastIndexOf('/') + 1);
          const from = Object.values(everySequence(p)).find((s) => Object.hasOwn(s.clips, id))!.clips[id];
          expect(v.clip, `${label} ${v.key}`).toEqual({ ...from, start: v.clip.start });
        }
        for (let f = 0; f <= lastFrame(view) + 2; f++)
          expect(plannedAt(plan, f), `${label} in ${seq} frame ${f}`).toEqual(heardAt(view, f));
      }
    }
    // The runs went where they were meant to.
    expect(compounds).toBeGreaterThan(SEEDS);
    expect(nested).toBeGreaterThan(SEEDS / 20);
    expect(voices).toBeGreaterThan(SEEDS);
    expect(continued).toBeGreaterThan(SEEDS / 10);
    expect(across).toBeGreaterThan(SEEDS / 20);
  });
});

describe('the cost of a plan', () => {
  it('grows with what it holds, not with the clips of a sequence times the clips that show it', () => {
    // One sequence of 3000 clips end to end, shown by 3000 compound clips of one clip's length
    // each. Looking at every clip inside for every compound clip would be nine million looks.
    const N = 3000;
    let looks = 0;
    const counting = <T extends object>(c: T): T =>
      new Proxy(c, {
        get(target, key, self) {
          if (key === 'start') looks++;
          return Reflect.get(target, key, self);
        },
      });
    const it1 = { ...makeTrack('audio', 0, undefined, 'long'), id: 'in' };
    const a = { ...makeTrack('audio', 0), id: 'a' };
    const inner: Record<ID, Clip> = {};
    const outer: Record<ID, Clip> = {};
    for (let i = 0; i < N; i++) {
      inner[`i${i}`] = counting(
        makeClip('audio', 'in', { id: `i${i}`, assetId: MEDIA.id, start: i * 10, duration: 10 }),
      );
      outer[`o${i}`] = makeClip('audio', 'a', {
        id: `o${i}`,
        seqId: 'long',
        start: i * 10,
        duration: 10,
        sourceIn: framesToSeconds(((i * 7) % N) * 10, { fpsNum: 30, fpsDen: 1 }),
      });
    }
    const main: Sequence = { id: MAIN, name: '', createdAt: 0, tracks: { a }, clips: outer, markers: {} };
    const long: Sequence = {
      id: 'long',
      name: 'long',
      createdAt: 0,
      tracks: { in: it1 },
      clips: inner,
      markers: {},
    };
    const p: Project = {
      ...emptyProject(),
      assets: { [MEDIA.id]: MEDIA },
      tracks: main.tracks,
      clips: main.clips,
      sequences: { [MAIN]: main, long },
    };
    const plan = audioPlan(p);
    expect(plan.voices.length).toBe(N);
    expect(plan.sends.length).toBe(N);
    // Each compound clip shows the one clip its `sourceIn` names, where the compound clip lies.
    for (const i of [0, 1, 1234, N - 1]) {
      const v = voice(plan, `o${i}/i${(i * 7) % N}`);
      expect([v.from, v.to, v.clip.start]).toEqual([i * 10, i * 10 + 10, i * 10]);
    }
    // Sorting the track once and finding each stretch in it: a few dozen looks for each clip.
    expect(looks).toBeLessThan(N * 60);
    // A second plan of a project that differs elsewhere finds the sorted track again.
    looks = 0;
    const next = audioPlan({ ...p, clips: { ...p.clips, o0: { ...p.clips.o0, volume: -3 } } });
    expect(next.voices.length).toBe(N);
    expect(looks).toBeLessThan(N * 40);
  });
});
