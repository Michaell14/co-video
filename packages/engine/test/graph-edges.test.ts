/**
 * The mixer's graph for compound clips where it is easiest to get wrong: what an edit leaves alone
 * and what it must not leave alone, what is left over when compound clips come and go, and the
 * stretch a compound clip shows of a clip in every way sound is scheduled. All on the stand-in
 * context of `fake-audio.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyEdits,
  audioPlan,
  framesToSeconds,
  makeTrack,
  piecesOf,
  placeClips,
  rollEdit,
  sequenceOf,
  slipClips,
  splitClips,
  tracksOf,
  trimClips,
  viewOf,
} from '@tandem/core';
import type { Clip, Edit, ID, Project } from '@tandem/core';
import { MEDIA, clip, make, put, stage } from '../../core/test/compound-helpers';
import { AudioGraph, AudioRuns, type AudioProblem, type Session } from '../src/audio/graph';
import { Sound, type SoundTrouble } from '../src/audio/sound';
import { FakeContext, countingSound, fakeLibrary, heardOn, type FakeNode } from './fake-audio';

const RATE = 48000;
/** The output sample a frame begins on, at 30 frames a second in a mix that starts at frame 0. */
const at = (frame: number): number => (frame * RATE) / 30;

let asked: [number, number][] = [];
beforeEach(() => {
  asked = [];
  vi.spyOn(Sound.prototype, 'buffers').mockImplementation(countingSound(RATE, MEDIA.duration, asked));
});
afterEach(() => {
  vi.restoreAllMocks();
});

const session = (from = 0, to = 60, rate = 1): Session => ({ startSec: from, t0: 0, rate, endSec: to });
const apply = (p: Project, edits: Edit[]): Project => applyEdits(p, edits);
const patch = (p: Project, id: ID, change: Partial<Clip>): Project =>
  apply(p, [{ op: 'updateClip', id, patch: change }]);

/** What the mixer keeps, by the keys of the plan: its own maps, read from outside for these tests. */
interface Kept {
  tracks: Map<string, Record<string, FakeNode | null | string | boolean>>;
  sends: Map<string, { gain: FakeNode; pan: FakeNode }>;
  voices: Map<
    string,
    { gain: FakeNode; pan: FakeNode; sources: Set<FakeNode>; done: boolean; feeding: boolean }
  >;
}
const kept = (graph: AudioGraph): Kept => graph as unknown as Kept;

interface Mix {
  ctx: FakeContext;
  graph: AudioGraph;
  problems: [AudioProblem, number][];
}

/** A mixer for an export, with `project` scheduled over `[from, to)` seconds of its timeline. */
async function mixed(project: Project, from = 0, to = 60, runs: AudioRuns | null = null): Promise<Mix> {
  const ctx = new FakeContext(RATE);
  const graph = new AudioGraph(ctx.real, fakeLibrary([MEDIA.id], RATE), false, runs);
  const problems: [AudioProblem, number][] = [];
  graph.onProblem = (problem, until) => problems.push([problem, until]);
  graph.start(project, session(from, to));
  await graph.pump();
  return { ctx, graph, problems };
}

/** A mixer for a preview that plays `project` from `from` seconds at `rate`, with everything scheduled. */
async function previewed(project: Project, from: number, rate = 1): Promise<Mix> {
  const ctx = new FakeContext(RATE);
  const graph = new AudioGraph(ctx.real, fakeLibrary([MEDIA.id], RATE), true);
  graph.start(project, session(from, 60, rate));
  // So far ahead that no voice waits for the clock, which stands still here.
  void graph.pump(1000);
  await vi.waitFor(() => {
    const voices = [...kept(graph).voices.values()];
    expect(voices.length).toBeGreaterThan(0);
    expect(voices.every((v) => v.done && !v.feeding)).toBe(true);
  });
  return { ctx, graph, problems: [] };
}

/**
 * Two sound tracks with a clip each at the same time, `x` on `a1` and `y` on `a2` over frames 100
 * to 200 (`y` from 100 seconds into the file), made into the compound clip `C`: two tracks inside,
 * `t1` with `x` and `t2` with `y`. A second clip `D` shows the same sequence from frame 130 on a
 * track of its own, and is itself made into the compound clip `E`. And a clip `z` of the timeline.
 * `home` is the track `C` lies on: `a1`, the first that its sound was on.
 */
function scene() {
  const p = put(
    stage({ a3: { kind: 'audio', order: 2 }, a4: { kind: 'audio', order: 3 } }),
    clip('x', 'audio', 'a1', 100, 100),
    clip('y', 'audio', 'a2', 100, 100, { sourceIn: 100 }),
  );
  const m = make(p, ['x', 'y']);
  const C = (m.snd as Clip).id;
  const inside = viewOf(m.q, m.seq);
  const t1 = inside.clips.x.trackId;
  const t2 = inside.clips.y.trackId;
  let q = put(m.q, { ...m.q.clips[C], id: 'D', start: 130, trackId: 'a3' });
  const outer = make(q, ['D']);
  const E = (outer.snd as Clip).id;
  q = put(outer.q, clip('z', 'audio', 'a4', 0, 60, { sourceIn: 300 }));
  return { q, C, E, seq: m.seq, outer: outer.seq, t1, t2, home: q.clips[C].trackId };
}

/** How many times each voice's and each compound clip's envelope has been written. */
function written(graph: AudioGraph): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [key, v] of kept(graph).voices) out[`voice ${key}`] = v.gain.gain.written;
  for (const [key, s] of kept(graph).sends) out[`send ${key}`] = s.gain.gain.written;
  return out;
}

/** The entries of `after` that are not what they were in `before`. */
const grown = (before: Record<string, number>, after: Record<string, number>): string[] =>
  Object.keys(after)
    .filter((key) => after[key] !== before[key])
    .sort();

describe('an edit while compound clips play', () => {
  it('writes again only the envelopes of what it changed, and begins nothing anew', async () => {
    const { q, C, E, seq, outer, t1 } = scene();
    const m = await mixed(q);
    expect(Object.keys(written(m.graph)).sort()).toEqual(
      [
        `send ${C}`,
        `send ${E}`,
        `send ${E}/D`,
        `voice ${C}/x`,
        `voice ${C}/y`,
        `voice ${E}/D/x`,
        `voice ${E}/D/y`,
        'voice z',
      ].sort(),
    );
    const nodes = m.ctx.made.length;
    let now = q;
    /** Make the edit, and say whose envelope was written for it. */
    const after = (next: Project): string[] => {
      const before = written(m.graph);
      expect(m.graph.update(next)).toBe(false);
      now = next;
      return grown(before, written(m.graph));
    };
    const inner = (seqId: ID, edits: Edit[]): Project => viewOf(apply(viewOf(now, seqId), edits), now.seq);

    expect(after(patch(now, 'z', { volume: -3 }))).toEqual(['voice z']);
    expect(after(apply(now, [{ op: 'updateTrack', id: 'a1', patch: { volume: -6 } }]))).toEqual([]);
    expect(
      after(
        apply(now, [{ op: 'setMarker', marker: { id: 'm', frame: 5, name: '', color: '#fff', note: '' } }]),
      ),
    ).toEqual([]);
    expect(after(put(now, clip('late', 'audio', 'a4', 1900, 20)))).toEqual([]);
    // A clip inside: once for each compound clip that plays it, and nothing else.
    expect(after(inner(seq, [{ op: 'updateClip', id: 'x', patch: { volume: -3 } }]))).toEqual(
      [`voice ${C}/x`, `voice ${E}/D/x`].sort(),
    );
    expect(after(inner(seq, [{ op: 'updateClip', id: 'y', patch: { fadeOut: 9 } }]))).toEqual(
      [`voice ${C}/y`, `voice ${E}/D/y`].sort(),
    );
    // A fader inside: none.
    expect(after(inner(seq, [{ op: 'updateTrack', id: t1, patch: { volume: -9, pan: 0.2 } }]))).toEqual([]);
    // A compound clip's own level: its own envelope, at whatever depth it lies.
    expect(after(patch(now, C, { volume: -2 }))).toEqual([`send ${C}`]);
    expect(after(patch(now, E, { fadeIn: 4 }))).toEqual([`send ${E}`]);
    expect(after(inner(outer, [{ op: 'updateClip', id: 'D', patch: { volume: -5 } }]))).toEqual([
      `send ${E}/D`,
    ]);
    // A project changed by hand, as a drag shows it before it is committed.
    expect(after({ ...now, clips: { ...now.clips, z: { ...now.clips.z, pan: 0.5 } } })).toEqual(['voice z']);
    // And the very same project again: nothing.
    expect(after({ ...now })).toEqual([]);

    // Nothing was made for any of it, and nothing that played was stopped.
    expect(m.ctx.made.length).toBe(nodes);
    expect(m.ctx.made.filter((n) => n.stopped).length).toBe(0);
  });

  it('asks for the mix to begin anew for every change to what a voice plays, where, and into which track', async () => {
    const { q, C, E, seq, outer, t1, t2, home } = scene();
    const inner = (seqId: ID, change: (view: Project) => Edit[]): Project => {
      const view = viewOf(q, seqId);
      return viewOf(apply(view, change(view)), q.seq);
    };
    // Shorter than its sequence, it can be slipped along it.
    const short = apply(q, trimClips(q, [C], 'end', -30));
    const changes: [string, Project, Project?][] = [
      ['a clip inside is moved', inner(seq, () => [{ op: 'updateClip', id: 'x', patch: { start: 105 } }])],
      [
        'a clip inside goes to another track inside',
        inner(seq, () => [{ op: 'updateClip', id: 'x', patch: { trackId: t2, start: 400 } }]),
      ],
      [
        'a clip inside plays another file',
        inner(seq, () => [{ op: 'updateClip', id: 'y', patch: { assetId: 'gone' } }]),
      ],
      [
        'a clip inside plays at another speed',
        inner(seq, () => [{ op: 'updateClip', id: 'y', patch: { speed: 2 } }]),
      ],
      ['a clip inside is deleted', inner(seq, () => [{ op: 'removeClip', id: 'x' }])],
      [
        'the other track inside is on solo',
        inner(seq, () => [{ op: 'updateTrack', id: t2, patch: { solo: true } }]),
      ],
      ['a track inside is deleted', inner(seq, () => [{ op: 'removeTrack', id: t1 }])],
      ['it shows its sequence from another frame', apply(short, slipClips(short, [C], 7)), short],
      ['its end is trimmed into a clip that plays', apply(q, trimClips(q, [C], 'end', -20))],
      ['it shows another sequence', patch(q, C, { seqId: outer })],
      ['its track is muted', apply(q, [{ op: 'updateTrack', id: home, patch: { muted: true } }])],
      [
        'another track of the timeline is on solo',
        apply(q, [{ op: 'updateTrack', id: 'a4', patch: { solo: true } }]),
      ],
      ['it is muted', patch(q, C, { audioMuted: true })],
      ['it is switched off', patch(q, E, { enabled: false })],
      ['it plays backwards', patch(q, E, { reverse: true })],
      [
        'a compound clip inside it is moved',
        inner(outer, (view) => placeClips(view, [{ id: 'D', start: 140, trackId: view.clips.D.trackId }])),
      ],
      ['a compound clip inside it is trimmed', inner(outer, (view) => trimClips(view, ['D'], 'start', 5))],
      [
        'a compound clip inside it is muted',
        inner(outer, () => [{ op: 'updateClip', id: 'D', patch: { audioMuted: true } }]),
      ],
    ];
    for (const [what, next, from = q] of changes) {
      const m = await mixed(from);
      expect(m.graph.update(next), what).toBe(true);
      // The plan of what was asked for is another, or the test tests nothing.
      expect(audioPlan(next).voices, what).not.toEqual(audioPlan(from).voices);
    }
  });

  it('brings in what begins to sound inside at the next look, and leaves what plays alone', async () => {
    const { q, C, seq, t2 } = scene();
    const view = viewOf(q, seq);
    // Played with the second track inside muted: only `x` has voices.
    const muted = viewOf(apply(view, [{ op: 'updateTrack', id: t2, patch: { muted: true } }]), q.seq);
    const m = await mixed(muted);
    expect([...kept(m.graph).voices.keys()].filter((key) => key.endsWith('/y'))).toEqual([]);
    const before = { nodes: m.ctx.made.length, written: written(m.graph) };
    expect(m.graph.update(q)).toBe(false);
    expect(m.ctx.made.length).toBe(before.nodes);
    expect(grown(before.written, written(m.graph))).toEqual([]);
    await m.graph.pump();
    expect(kept(m.graph).voices.has(`${C}/y`)).toBe(true);
    expect(kept(m.graph).tracks.has(`${C}/${t2}`)).toBe(true);
    expect(m.ctx.made.filter((n) => n.stopped).length).toBe(0);
    // A new clip inside, in the stretch the compound clip shows: the same.
    const added = viewOf(
      apply(view, [{ op: 'addClip', clip: clip('w', 'audio', t2, 200, 40, { sourceIn: 50 }) }]),
      q.seq,
    );
    // It lies after what the compound clip shows, until that is made longer. The clips that play
    // end where they ended, so nothing begins anew.
    expect(m.graph.update(added)).toBe(false);
    await m.graph.pump();
    expect(kept(m.graph).voices.has(`${C}/w`)).toBe(false);
    const longer = patch(added, C, { duration: 140 });
    expect(m.graph.update(longer)).toBe(false);
    await m.graph.pump();
    expect(kept(m.graph).voices.has(`${C}/w`)).toBe(true);
  });
});

describe('what the mixer keeps for compound clips', () => {
  /** Every node that plays into something is one the mixer still keeps, and what it keeps for compound clips is in the plan. */
  function tidy(m: Mix, project: Project, when: string): void {
    const k = kept(m.graph);
    const plan = audioPlan(project);
    const own = new Set<FakeNode>([m.graph.master as unknown as FakeNode]);
    if (m.graph.monitor) own.add(m.graph.monitor as unknown as FakeNode);
    for (const n of k.tracks.values())
      for (const node of Object.values(n)) if (node && typeof node === 'object') own.add(node);
    for (const s of k.sends.values()) own.add(s.gain).add(s.pan);
    for (const v of k.voices.values()) {
      own.add(v.gain).add(v.pan);
      for (const source of v.sources) own.add(source);
    }
    const loose = m.ctx.made.filter((n) => n.outs.size > 0 && !own.has(n) && n.kind !== 'splitter');
    expect(loose.length, `${when}: nodes left playing into something`).toBe(0);
    // Whatever a kept node plays into is kept as well: nothing plays into a node that was let go.
    for (const n of own)
      for (const to of n.outs)
        expect(
          own.has(to) || to.kind === 'destination' || to.kind === 'analyser' || to.kind === 'splitter',
          when,
        ).toBe(true);
    const buses = new Set(plan.buses.map((b) => b.key));
    const sends = new Set(plan.sends.map((s) => s.key));
    const top = new Set(tracksOf(project).audio.map((t) => t.id));
    for (const key of k.tracks.keys())
      expect(top.has(key) || buses.has(key), `${when}: track ${key}`).toBe(true);
    for (const key of k.sends.keys()) expect(sends.has(key), `${when}: compound clip ${key}`).toBe(true);
  }

  it('lets go of every node of a compound clip, a track inside or a clip inside that is no longer played', async () => {
    const { q, C, E, seq, outer, t1, t2, home } = scene();
    const m = await mixed(q);
    tidy(m, q, 'at first');
    const live = () => m.ctx.made.filter((n) => n.outs.size > 0 && n.kind !== 'source').length;
    const full = live();
    const inner = (p: Project, seqId: ID, edits: Edit[]): Project =>
      viewOf(apply(viewOf(p, seqId), edits), p.seq);
    /** The steps of a session: each is a project, played as the player plays it after an edit. */
    const steps: [string, Project][] = [
      ['a track inside muted', inner(q, seq, [{ op: 'updateTrack', id: t2, patch: { muted: true } }])],
      ['a track inside deleted', inner(q, seq, [{ op: 'removeTrack', id: t1 }])],
      ['all as it was', q],
      ['one compound clip deleted', apply(q, [{ op: 'removeClip', id: C }])],
      ['the compound clip inside the other deleted', inner(q, outer, [{ op: 'removeClip', id: 'D' }])],
      ['the track of one muted', apply(q, [{ op: 'updateTrack', id: home, patch: { muted: true } }])],
      ['the track of one deleted', apply(q, [{ op: 'removeTrack', id: home }])],
      ['one at another speed', patch(q, E, { speed: 2 })],
      ['its sequence deleted', apply(q, [{ op: 'removeSequence', id: seq }])],
      ['all as it was again', q],
      [
        'only the clip of the timeline',
        apply(q, [
          { op: 'removeClip', id: C },
          { op: 'removeClip', id: E },
        ]),
      ],
    ];
    for (const [what, next] of steps) {
      if (m.graph.update(next)) m.graph.start(next, session());
      tidy(m, next, `${what}, before the next look`);
      await m.graph.pump();
      tidy(m, next, what);
    }
    // Stopped, every voice is gone.
    m.graph.stop();
    expect(kept(m.graph).voices.size).toBe(0);
    expect(m.ctx.playing().length).toBe(0);
    // Played whole once more: as many nodes at work as the first time, after all that.
    m.graph.start(q, session());
    await m.graph.pump();
    tidy(m, q, 'in the end');
    expect(live()).toBe(full);
    // And a project without compound clips leaves nothing of them.
    const flat = apply(q, [
      { op: 'removeClip', id: C },
      { op: 'removeClip', id: E },
    ]);
    m.graph.start(flat, session());
    await m.graph.pump();
    tidy(m, flat, 'without compound clips');
    expect(kept(m.graph).sends.size).toBe(0);
    expect([...kept(m.graph).tracks.keys()].sort()).toEqual(['a1', 'a2', 'a3', 'a4']);
  });

  it('lets go of every node of a piece that no longer carries on another, and keeps the pieces of a run on its tracks', async () => {
    const { q, C, seq, outer, t1, home } = scene();
    // `C` cut in three by the operation an editor cuts with: frames 100 to 130, to 170, to 200.
    const one = splitClips(q, [C], 130);
    const two = splitClips(apply(q, one.edits), one.created, 170);
    const cut = apply(apply(q, one.edits), two.edits);
    const [B, D] = [one.created[0], two.created[0]];
    expect(
      audioPlan(cut)
        .sends.filter((s) => s.mix === C)
        .map((s) => s.key),
    ).toEqual([C, B, D]);
    const m = await mixed(cut);
    const k = kept(m.graph);
    /** Every track inside a compound clip gives its sound to the gain of each piece of its run, and to nothing else. */
    const fanned = (project: Project, when: string): void => {
      const plan = audioPlan(project);
      for (const [key, n] of k.tracks) {
        const bus = plan.buses.find((b) => b.key === key);
        if (!bus || bus.into === null) continue;
        const want = new Set(piecesOf(plan, bus.into).map((piece) => k.sends.get(piece.key)!.gain));
        expect(want.size, `${when}: ${key}`).toBeGreaterThan(0);
        const fader = n.fader as FakeNode;
        const pan = n.pan as FakeNode;
        expect((n.panned ? pan : fader).outs, `${when}: ${key}`).toEqual(want);
        if (n.panned) expect(fader.outs, `${when}: ${key}`).toEqual(new Set([pan]));
        else expect(pan.outs.size, `${when}: ${key}`).toBe(0);
      }
    };
    tidy(m, cut, 'at first');
    fanned(cut, 'at first');
    const live = () => m.ctx.made.filter((n) => n.outs.size > 0 && n.kind !== 'source').length;
    const full = live();
    const inner = (p: Project, seqId: ID, edits: (view: Project) => Edit[]): Project => {
      const view = viewOf(p, seqId);
      return viewOf(apply(view, edits(view)), p.seq);
    };
    const again = splitClips(cut, [D], 185);
    /** The steps of a session: each is a project, played as the player plays it after an edit. */
    const steps: [string, Project][] = [
      ['the middle piece moved away', apply(cut, placeClips(cut, [{ id: B, start: 400, trackId: home }]))],
      ['all as it was', cut],
      ['the last piece slipped', patch(cut, D, { sourceIn: cut.clips[D].sourceIn - 5 / 30 })],
      ['the middle piece at another speed', patch(cut, B, { speed: 2 })],
      ['the middle piece switched off', patch(cut, B, { enabled: false })],
      ['the first piece deleted', apply(cut, [{ op: 'removeClip', id: C }])],
      [
        'the last piece on another track',
        apply(cut, placeClips(cut, [{ id: D, start: 170, trackId: 'a1' }])),
      ],
      ['the last piece cut again', apply(cut, again.edits)],
      ['a cut moved', apply(cut, rollEdit(cut, C, B, 9))],
      [
        'a pan on a track inside',
        inner(cut, seq, () => [{ op: 'updateTrack', id: t1, patch: { pan: 0.4 } }]),
      ],
      ['a pan on a piece', patch(cut, B, { pan: -0.5 })],
      [
        'every piece deleted',
        apply(
          cut,
          [C, B, D].map((id): Edit => ({ op: 'removeClip', id })),
        ),
      ],
      ['all as it was again', cut],
      [
        'the compound clip inside the other cut',
        inner(cut, outer, (view) => splitClips(view, ['D'], 150).edits),
      ],
      ['its track muted', apply(cut, [{ op: 'updateTrack', id: home, patch: { muted: true } }])],
      ['its sequence deleted', apply(cut, [{ op: 'removeSequence', id: seq }])],
    ];
    for (const [what, next] of steps) {
      if (m.graph.update(next)) m.graph.start(next, session());
      tidy(m, next, `${what}, before the next look`);
      fanned(next, `${what}, before the next look`);
      await m.graph.pump();
      tidy(m, next, what);
      fanned(next, what);
      // A send for every piece that plays, and not one more than the plan has.
      expect(k.sends.size, what).toBeLessThanOrEqual(audioPlan(next).sends.length);
    }
    // Played whole once more: as many nodes at work as the first time, after all that.
    m.graph.start(cut, session());
    await m.graph.pump();
    tidy(m, cut, 'in the end');
    fanned(cut, 'in the end');
    expect(live()).toBe(full);
    expect([...k.sends.keys()].sort()).toEqual([...kept((await mixed(cut)).graph).sends.keys()].sort());
  });

  it('keeps as much after many edits as a mixer that was made for the last of them', async () => {
    const { q, C, E, seq, t1, t2 } = scene();
    const m = await mixed(q);
    let seed = 12345;
    const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
    const pick = <T>(list: readonly T[]): T => list[Math.floor(rnd() * list.length)];
    let now = q;
    for (let step = 0; step < 150; step++) {
      const view = viewOf(now, seq);
      const here = (edits: Edit[]): Project => viewOf(apply(view, edits), now.seq);
      const next = pick<() => Project>([
        () => patch(now, pick([C, E]), { enabled: !now.clips[C].enabled }),
        () => patch(now, pick([C, E]), { start: 90 + Math.floor(rnd() * 40) }),
        () => patch(now, pick([C, E]), { trackId: pick(['a1', 'a2', 'a3']) }),
        () => patch(now, pick([C, E]), { pan: pick([0, 0.5]) }),
        () => here([{ op: 'updateTrack', id: pick([t1, t2]), patch: { muted: rnd() < 0.5 } }]),
        () => here([{ op: 'updateTrack', id: pick([t1, t2]), patch: { pan: pick([0, -0.5]) } }]),
        () => here([{ op: 'updateClip', id: pick(['x', 'y']), patch: { volume: -Math.floor(rnd() * 9) } }]),
        () =>
          apply(now, [{ op: 'updateTrack', id: pick(['a1', 'a2', 'a3']), patch: { muted: rnd() < 0.3 } }]),
        () =>
          put(now, {
            ...q.clips[C],
            id: `n${step}`,
            start: 100 + Math.floor(rnd() * 200),
            trackId: pick(['a1', 'a2', 'a3']),
          }),
        () => {
          // Only the clips added above: the ids of the compound clips are random, and may begin with an n.
          const extra = Object.keys(now.clips).filter((id) => /^n\d+$/.test(id));
          return extra.length ? apply(now, [{ op: 'removeClip', id: pick(extra) }]) : now;
        },
      ])();
      if (m.graph.update(next)) m.graph.start(next, session());
      await m.graph.pump();
      now = next;
      tidy(m, now, `step ${step}`);
    }
    // Begun anew, it has at work what a mixer made for this project has, and no more.
    m.graph.start(now, session());
    await m.graph.pump();
    const fresh = await mixed(now);
    const working = (mix: Mix): Record<string, number> => {
      const out: Record<string, number> = {};
      for (const n of mix.ctx.made) if (n.outs.size > 0 && !n.stopped) out[n.kind] = (out[n.kind] ?? 0) + 1;
      return out;
    };
    // It plays what that one plays, through at least what that one has. What it has beyond that
    // is a compound clip or a track inside one that the plan still has and nothing plays through
    // now (`tidy` holds it to the plan): those stay until the plan lets go of them.
    expect(working(m).source).toBe(working(fresh).source);
    for (const key of kept(fresh.graph).tracks.keys()) expect(kept(m.graph).tracks.has(key), key).toBe(true);
    for (const key of kept(fresh.graph).sends.keys()) expect(kept(m.graph).sends.has(key), key).toBe(true);
    expect([...kept(m.graph).voices.keys()].sort()).toEqual([...kept(fresh.graph).voices.keys()].sort());
  });
});

describe('the stretch a compound clip shows of a clip', () => {
  /**
   * `x` over frames 100 to 160 and `y` over 160 to 220 on one track, made into a compound clip
   * that is then trimmed to frames 112 to 205: it begins inside `x` and ends inside `y`.
   */
  function trimmed(init: { x?: Partial<Clip>; y?: Partial<Clip> } = {}) {
    const p = put(
      stage(),
      clip('x', 'audio', 'a1', 100, 60, init.x),
      clip('y', 'audio', 'a1', 160, 60, { sourceIn: 100, ...init.y }),
    );
    const m = make(p, ['x', 'y']);
    const C = (m.snd as Clip).id;
    let t = apply(m.q, trimClips(m.q, [C], 'start', 12));
    t = apply(t, trimClips(t, [C], 'end', -15));
    expect([t.clips[C].start, t.clips[C].duration]).toEqual([112, 93]);
    return { p, t, C, seq: m.seq };
  }

  /** What a mix plays, by the sample of the timeline: a mix that begins at `from` seconds has its sample 0 there. */
  const onTimeline = (m: Mix, from: number, since = -Infinity): Map<number, number> =>
    new Map(
      [...heardOn(m.ctx)]
        .map(([n, v]): [number, number] => [n + Math.round(from * RATE), v])
        .filter(([n]) => n >= since),
    );

  const same = (a: Map<number, number>, b: Map<number, number>): string => {
    if (a.size !== b.size) return `${a.size} samples against ${b.size}`;
    for (const [n, v] of a) if (b.get(n) !== v) return `sample ${n}: ${v} against ${b.get(n)}`;
    return '';
  };
  const cut = (m: Map<number, number>, from: number, to: number): Map<number, number> =>
    new Map([...m].filter(([n]) => n >= from && n < to));

  for (const reverse of [false, true]) {
    it(`is what plays in every chunk of a render that carries its decodes along, ${reverse ? 'backwards' : 'forwards'}`, async () => {
      const { p, t, C } = trimmed({ x: { reverse }, y: { reverse } });
      const flat = cut(onTimeline(await mixed(p), 0), at(112), at(205));
      // Chunks of a second and a half, each with half a second before it rendered again, as an
      // export has them: borders at 4.5 s inside `x` and at 6 s inside `y`.
      const runs = new AudioRuns(9);
      runs.lookBack = 0.5;
      asked = [];
      vi.mocked(Sound.prototype.buffers).mockImplementation(countingSound(RATE, MEDIA.duration, asked));
      const whole = new Map<number, number>();
      for (let start = 0; start < 9; start += 1.5) {
        const from = Math.max(0, start - 0.5);
        const m = await mixed(t, from, start + 1.5, runs);
        for (const [n, v] of onTimeline(m, from, Math.round(start * RATE))) {
          expect(whole.has(n), `sample ${n} in two chunks`).toBe(false);
          whole.set(n, v);
        }
        // Nothing of it is reported, and nothing is scheduled outside what it shows.
        expect(m.problems).toEqual([]);
        for (const n of onTimeline(m, from).keys()) expect(n >= at(112) && n < at(205)).toBe(true);
      }
      runs.dispose();
      expect(same(whole, flat)).toBe('');
      // Forwards one decode serves a clip through all the chunks; none begins before what is shown.
      if (!reverse) {
        expect(asked.length).toBe(2);
        expect(Math.min(...asked.map(([from]) => from))).toBeCloseTo(12 / 30, 6);
      }
      // The clip itself is not asked for more than the compound clip shows of it.
      const shown = [(160 - 112) / 30, (205 - 160) / 30];
      const most = asked.reduce((sum, [from, to]) => sum + (to - from), 0);
      if (!reverse) expect(most).toBeLessThan(shown[0] + shown[1] + 0.1);
    });
  }

  for (const reverse of [false, true]) {
    it(`is all the file is asked for in a render made in one go, ${reverse ? 'backwards' : 'forwards'}`, async () => {
      const { t } = trimmed({ x: { reverse }, y: { reverse } });
      await mixed(t);
      // Forwards: of `x` from 12 frames in to its end, of `y` its first 45 frames. Backwards a
      // clip begins with the end of its stretch of the file: of `x` all but the last 12 frames of
      // that, of `y` its last 45.
      const want = reverse
        ? [
            [0, 48 / 30],
            [100 + 15 / 30, 102],
          ]
        : [
            [12 / 30, 2],
            [100, 100 + 45 / 30],
          ];
      const got = [...asked].sort((a, b) => a[0] - b[0]);
      expect(got.length).toBe(2);
      got.forEach(([from, to], i) => {
        expect(from).toBeCloseTo(want[i][0], 9);
        expect(to).toBeCloseTo(want[i][1], 9);
      });
    });
  }

  /**
   * The file's sound from a decoder that fails at `where` seconds whenever it reads up to within
   * a second of there: a decoder reads a little beyond what it is asked for.
   */
  const failingAt = (where: number) => {
    const plain = countingSound(RATE, MEDIA.duration, asked);
    return async function* (
      from: number | undefined,
      to: number | undefined,
      report: (trouble: SoundTrouble) => void,
    ) {
      yield* plain(from, to, report);
      if ((from ?? 0) <= where && where <= (to ?? Infinity) + 1)
        report({ lost: 'rest', from: where, cause: 'broken' });
    };
  };

  for (const reverse of [false, true])
    for (const chunks of [false, true]) {
      it(`leaves out of its reports what a decoder loses beyond it, ${reverse ? 'backwards' : 'forwards'}${chunks ? ', in chunks' : ''}`, async () => {
        const { t, C } = trimmed({ x: { reverse }, y: { reverse } });
        // Where what is shown ends in the file: forwards 45 frames into `y`, backwards 12 frames
        // before the end of the stretch that `x` plays from its end.
        const edge = reverse ? 48 / 30 : 100 + 45 / 30;
        const told = async (where: number): Promise<AudioProblem[]> => {
          vi.mocked(Sound.prototype.buffers).mockImplementation(failingAt(where));
          if (!chunks) return (await mixed(t)).problems.map(([problem]) => problem);
          const runs = new AudioRuns(9);
          runs.lookBack = 0.5;
          const all: AudioProblem[] = [];
          for (let start = 0; start < 9; start += 1.5) {
            const m = await mixed(t, Math.max(0, start - 0.5), start + 1.5, runs);
            all.push(...m.problems.map(([problem]) => problem));
          }
          runs.dispose();
          return all;
        };
        // Lost a hundredth of a second after what is shown: nothing that is heard is missing.
        expect(await told(edge + 0.01)).toEqual([]);
        // Lost that much before: it is, and the clip that shows it says so.
        const inside = await told(edge - 0.01);
        expect(inside.length).toBeGreaterThan(0);
        for (const problem of inside)
          expect(problem).toMatchObject({
            clipId: C,
            key: `${C}/${reverse ? 'x' : 'y'}`,
            reason: 'decode-error',
            cause: 'broken',
          });
      });
    }

  it('has no voice before it begins and none after it has ended, while the clip itself lies there', async () => {
    const { t } = trimmed();
    const ctx = new FakeContext(RATE);
    const graph = new AudioGraph(ctx.real, fakeLibrary([MEDIA.id], RATE), true);
    // From frame 102, looking a fifth of a second ahead: `x` began at 100, and is shown from 112.
    graph.start(t, session(3.4));
    await graph.pump(0.2);
    expect(kept(graph).voices.size).toBe(0);
    // From frame 210: `y` goes on to 220, and was shown up to 205.
    graph.start(t, session(7));
    await graph.pump(1000);
    expect(kept(graph).voices.size).toBe(0);
    expect(ctx.made.filter((n) => n.kind === 'source')).toEqual([]);
    // In between there is one.
    graph.start(t, session(5));
    await graph.pump(0.2);
    expect([...kept(graph).voices.keys()]).toEqual([expect.stringMatching(/\/x$/)]);
    graph.dispose();
  });

  it('is what a preview plays that begins in the middle of it', async () => {
    const { p, t } = trimmed();
    const flat = onTimeline(await mixed(p), 0);
    // From 3 s, before it begins: all it shows. From 5 s, inside `x`: from there on.
    for (const from of [3, 5]) {
      const m = await previewed(t, from);
      const want = cut(flat, Math.max(at(112), from * RATE), at(205));
      expect(same(onTimeline(m, from), want), `from ${from} s`).toBe('');
      m.graph.dispose();
    }
  });

  it('is what plays where the browser is left to change the speed itself', async () => {
    // Shuttling at twice the speed nothing is converted here: each buffer is given a rate to play at.
    const { t } = trimmed();
    const m = await previewed(t, 3, 2);
    const spans = m.ctx
      .playing()
      .map((n) => {
        expect(n.playbackRate.value).toBe(2);
        const { when, duration } = n.started!;
        // Seconds of the timeline: the mix began at 3 s and runs at twice the speed.
        return [3 + when * 2, 3 + when * 2 + duration!];
      })
      .sort((a, b) => a[0] - b[0]);
    expect(spans.length).toBeGreaterThan(10);
    expect(spans[0][0]).toBeCloseTo(112 / 30, 9);
    expect(spans[spans.length - 1][1]).toBeCloseTo(205 / 30, 9);
    for (let i = 1; i < spans.length; i++) expect(spans[i][0]).toBeCloseTo(spans[i - 1][1], 9);
    m.graph.dispose();
  });

  it('leaves the fades of a compound clip inside where they are when the one around it is trimmed', async () => {
    const p = put(stage(), clip('x', 'audio', 'a1', 100, 100));
    const inner = make(p, ['x']);
    const C = (inner.snd as Clip).id;
    const shaped = patch(inner.q, C, {
      fadeIn: 30,
      fadeOut: 20,
      volume: -3,
      keyframes: { volume: [{ t: 50, v: -9, e: 'linear' }] },
    });
    const outer = make(shaped, [C]);
    const D = (outer.snd as Clip).id;
    const whole = await mixed(outer.q);
    // Trimmed into the fade in of the compound clip inside, and into its fade out.
    let t = apply(outer.q, trimClips(outer.q, [D], 'start', 12));
    t = apply(t, trimClips(t, [D], 'end', -9));
    const cutShort = await mixed(t);
    const envelope = (m: Mix) => kept(m.graph).sends.get(`${D}/${C}`)!.gain.gain.events;
    expect(envelope(whole).length).toBeGreaterThan(20);
    expect(envelope(cutShort)).toEqual(envelope(whole));
    // The one around it has its own, over what is left of it.
    const own = kept(cutShort.graph)
      .sends.get(D)!
      .gain.gain.events.filter((e) => e[0] !== 'cancel');
    expect(own[1]).toEqual(['set', 1, framesToSeconds(112, t.settings)]);
    // And the clip plays the samples it played, from the twelfth frame on.
    const heard = heardOn(cutShort.ctx);
    expect(heard.size).toBe(at(100 - 12 - 9));
    expect(heard.get(at(112))).toBe(at(12) + 1);
  });
});

describe('the pan of a clip and of a compound clip', () => {
  const keys = (...points: [number, number][]): Clip['keyframes'] => ({
    pan: points.map(([t, v]) => ({ t, v, e: 'linear' as const })),
  });
  const send = (m: Mix, key: ID) => kept(m.graph).sends.get(key)!;
  /** Whether the compound clip plays through its panner, and not past it. */
  const panned = (m: Mix, key: ID): boolean => [...send(m, key).gain.outs][0] === send(m, key).pan;

  it('goes through its panner for pan keyframes alone, set before it plays or while it does', async () => {
    const { q, C } = scene();
    const swept = patch(q, C, { keyframes: keys([0, -1], [50, 1]) });
    expect(swept.clips[C].pan).toBe(0);
    expect(panned(await mixed(q), C)).toBe(false);
    expect(panned(await mixed(swept), C)).toBe(true);
    const m = await mixed(q);
    const sources = m.ctx.playing().length;
    expect(m.graph.update(swept)).toBe(false);
    expect(panned(m, C)).toBe(true);
    expect(send(m, C).pan.pan.events.at(-1)).toEqual(['ramp', 1, framesToSeconds(150, q.settings)]);
    expect(m.ctx.playing().length).toBe(sources);
  });

  it('leaves nothing of the way a clip was going when that is given another', async () => {
    const p = put(stage(), clip('x', 'audio', 'a1', 0, 300, { keyframes: keys([0, -1], [200, 1]) }));
    const m = await previewed(p, 0);
    const { events } = (kept(m.graph).voices.get('x')!.pan as FakeNode & { pan: FakeParam }).pan;
    expect(events.some((e) => e[0] === 'ramp')).toBe(true);
    const from = events.length;
    expect(m.graph.update(patch(p, 'x', { keyframes: {}, pan: 0.25 }))).toBe(false);
    expect(events[from]).toEqual(['cancel', m.ctx.currentTime]);
    expect(events.slice(from + 1).every((e) => e[1] === 0.25)).toBe(true);
    m.graph.dispose();
  });

  it('is written over what was written for it before, when it changes and when the mix begins anew', async () => {
    const { q, C } = scene();
    const m = await mixed(patch(q, C, { keyframes: keys([0, -1], [50, 1]) }));
    const events = send(m, C).pan.pan.events;
    expect(events.filter((e) => e[0] === 'ramp')).toEqual([['ramp', 1, framesToSeconds(150, q.settings)]]);
    // Other keyframes: what was written for the first is taken back from now on, then these. The pan
    // is set for now and for where the compound clip begins, and only from there does it move.
    let from = events.length;
    const other = patch(q, C, { keyframes: keys([10, 0.5]) });
    expect(m.graph.update(other)).toBe(false);
    expect(events.slice(from).map((e) => e[0])).toEqual(['cancel', 'set', 'set', 'ramp']);
    expect(events[from]).toEqual(['cancel', 0]);
    expect(events.at(-1)!.slice(0, 2)).toEqual(['ramp', 0.5]);
    expect(events.at(-1)![2]).toBeCloseTo(framesToSeconds(110, q.settings), 9);
    // And once more for the mix that begins after this one.
    from = events.length;
    m.graph.start(other, session());
    expect(events.slice(from).map((e) => e[0])).toEqual(['cancel', 'set', 'set', 'ramp']);
  });
});

describe('sound that is missing', () => {
  it('is reported under the clip itself when its sequence is the timeline being played', async () => {
    const p = put(
      stage(),
      clip('x', 'audio', 'a1', 100, 50),
      clip('g', 'audio', 'a1', 150, 50, { assetId: 'gone' }),
    );
    const m = make(p, ['x', 'g']);
    const C = (m.snd as Clip).id;
    // From the timeline: under the compound clip. Opened: under the clip, as on any timeline.
    expect((await mixed(m.q)).problems.map(([problem]) => problem)).toStrictEqual([
      { clipId: C, key: `${C}/g`, assetId: 'gone', reason: 'missing' },
    ]);
    const opened = viewOf(m.q, m.seq);
    expect(sequenceOf(m.q, m.seq)!.clips.g).toBe(opened.clips.g);
    expect((await mixed(opened)).problems.map(([problem]) => problem)).toStrictEqual([
      { clipId: 'g', assetId: 'gone', reason: 'missing' },
    ]);
    // A track made for the purpose changes nothing about who is named.
    const more = apply(m.q, [{ op: 'addTrack', track: { ...makeTrack('audio', 9), id: 'a9' } }]);
    const [[problem]] = (await mixed(more)).problems;
    expect(Object.hasOwn(more.clips, problem.clipId)).toBe(true);
  });
});
