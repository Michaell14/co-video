/**
 * Where the pieces of a cut compound clip meet, over a whole session: a cut that is taken back and
 * made again while it plays, edits made one after the other at random, and a long programme cut into
 * very many pieces, of which only those near what plays may cost anything. What a sample is let
 * through by is read off the nodes that were built (`fake-audio.ts`), all the way to the speakers,
 * and held against the document itself.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_COMPRESSOR,
  DEFAULT_EQ,
  MAIN,
  applyEdits,
  audibleTracks,
  audioPlan,
  clipEnd,
  dbToGain,
  deleteClips,
  framesToSeconds,
  rollEdit,
  rootOf,
  secondsToFrame,
  secondsToFrames,
  sequenceOf,
  slipClips,
  splitClips,
  trimClips,
  viewOf,
} from '@tandem/core';
import type { Clip, Edit, ID, Project } from '@tandem/core';
import { MEDIA, clip, make, put, stage } from '../../core/test/compound-helpers';
import { seeded } from '../../core/test/compound-random';
import { wild, wildProject } from '../../core/test/mixdown-wild';
import { AudioGraph, type Session } from '../src/audio/graph';
import { Sound } from '../src/audio/sound';
import { FakeContext, countingSound, curveOf, fakeLibrary, wayOut, type FakeNode } from './fake-audio';

const RATE = 48000;

beforeEach(() => {
  vi.spyOn(Sound.prototype, 'buffers').mockImplementation(countingSound(RATE, MEDIA.duration));
});
afterEach(() => {
  vi.restoreAllMocks();
});

const apply = (p: Project, edits: Edit[]): Project => applyEdits(p, edits);
const patch = (p: Project, id: ID, change: Partial<Clip>): Project =>
  apply(p, [{ op: 'updateClip', id, patch: change }]);
const session = (startSec: number, t0 = 0, endSec = 1e6): Session => ({ startSec, t0, rate: 1, endSec });

/** What the mixer keeps, by the keys of the plan: its own maps, read from outside for these tests. */
interface Kept {
  tracks: Map<string, { input: FakeNode; fader: FakeNode; pan: FakeNode; into: string | null }>;
  sends: Map<string, { gain: FakeNode; pan: FakeNode }>;
  voices: Map<string, { gain: FakeNode; sources: Set<FakeNode>; done: boolean; feeding: boolean }>;
}
const kept = (graph: AudioGraph): Kept => graph as unknown as Kept;

/** Every voice a mixer has made has scheduled all it has. */
const settled = (graph: AudioGraph): Promise<void> =>
  vi.waitFor(
    () => {
      expect([...kept(graph).voices.values()].every((v) => v.done && !v.feeding)).toBe(true);
    },
    { interval: 1, timeout: 60_000 },
  );

/** A preview that plays `project` from `from` seconds, looked after as a player does: an edit, a moment later, a look ahead. */
class Preview {
  readonly ctx = new FakeContext(RATE);
  readonly graph = new AudioGraph(this.ctx.real, fakeLibrary([MEDIA.id], RATE), true);
  /** How many times the mix was begun anew for an edit. */
  restarts = 0;
  /** Whether there are voices that have scheduled a moment only, and wait there. */
  private brief = false;
  constructor(
    public project: Project,
    /** The second of the timeline that plays at context time 0. */
    private from: number,
    /** How many seconds ahead each look schedules. */
    readonly ahead = 1000,
  ) {
    this.graph.start(project, session(from));
  }
  /** The context time at which `frame` plays. */
  timeOf(frame: number): number {
    return framesToSeconds(frame, this.project.settings) - this.from;
  }
  /** The first frame that is still to come whole. */
  get frame(): number {
    return Math.ceil(secondsToFrames(this.from + this.ctx.currentTime, this.project.settings) - 1e-6);
  }
  async look(): Promise<void> {
    void this.graph.pump(this.ahead);
    if (this.ahead >= 1000 && !this.brief) await settled(this.graph);
  }
  async edit(next: Project): Promise<void> {
    this.project = next;
    if (this.graph.update(next)) {
      this.restarts++;
      this.brief = false;
      this.graph.start(next, session(this.from + this.ctx.currentTime, this.ctx.currentTime));
    }
    await this.look();
  }
  /** Go on at `sec` seconds of the timeline instead, with `ahead` seconds of it looked at so far. */
  async jump(sec: number, ahead: number): Promise<void> {
    this.graph.start(this.project, session(sec, this.ctx.currentTime));
    this.from = sec - this.ctx.currentTime;
    this.brief = ahead < 1000;
    void this.graph.pump(ahead);
    if (!this.brief) await settled(this.graph);
  }
  /** A moment later, when what was taken down for a jump or an edit is over. */
  passes(): void {
    this.ctx.currentTime += 0.01;
    void this.graph.pump(0);
  }
  /** Stopped, changed into `next` while nothing plays, and played from `sec` seconds on. */
  async resume(next: Project, sec: number): Promise<void> {
    this.graph.stop();
    this.graph.update(next);
    this.project = next;
    await this.jump(sec, this.ahead);
  }
}

/**
 * Every way a node's sound takes to the speakers that is not shut off at context time `time`, by
 * the sends it goes through, and how loud it comes out of them: the product of their gains.
 */
function open(graph: AudioGraph, from: FakeNode, time: number): Map<string, number> {
  const names = new Map([...kept(graph).sends].map(([key, s]) => [s.gain, key]));
  const out = new Map<string, number>();
  const walk = (node: FakeNode, way: string[], loud: number): void => {
    if (node.kind === 'destination') {
      const name = way.join(' > ');
      if (out.has(name)) throw new Error(`two ways through ${name}`);
      out.set(name, loud);
      return;
    }
    const send = names.get(node);
    const here = send === undefined ? 1 : curveOf(node.gain)(time);
    if (here === 0) return;
    // An analyser and the splitter in front of one listen in, and lead nowhere.
    for (const next of node.outs) walk(next, send === undefined ? way : [...way, send], loud * here);
  };
  walk(from, [], 1);
  return out;
}

/**
 * The compound clips each sound is heard through at `frame` of the timeline `root` shows, from the
 * inside out, by walking the document: for every clip of a file under the frame, the compound
 * clips it is reached by.
 */
function reached(root: Project, frame: number): string[] {
  const out: string[] = [];
  const walk = (view: Project, at: number, way: ID[], path: ID[]): void => {
    const audible = audibleTracks(view);
    for (const c of Object.values(view.clips)) {
      if (c.type !== 'audio' || !c.enabled || c.audioMuted || !audible.has(c.trackId)) continue;
      if (at < c.start || at >= clipEnd(c)) continue;
      if (c.seqId == null) out.push(`${c.id} by ${way.join(' > ')}`);
      else if (c.speed === 1 && !path.includes(c.seqId) && sequenceOf(root, c.seqId))
        walk(
          viewOf(root, c.seqId),
          at - c.start + secondsToFrame(c.sourceIn, root.settings),
          [c.id, ...way],
          [...path, c.seqId],
        );
    }
  };
  walk(root, frame, [], [root.seq]);
  return out.sort();
}

/** The same as the mixer has it at `frame`: the ways that are open from every voice that sounds there. */
function letThrough(graph: AudioGraph, project: Project, frame: number, time: number): string[] {
  const out: string[] = [];
  for (const v of audioPlan(project).voices) {
    if (frame < v.from || frame >= v.to) continue;
    const voice = kept(graph).voices.get(v.key);
    if (!voice) throw new Error(`no voice ${v.key}`);
    for (const way of open(graph, voice.gain, time).keys())
      out.push(
        `${v.clip.id} by ${way
          .split(' > ')
          .map((key) => key.slice(key.lastIndexOf('/') + 1))
          .join(' > ')}`,
      );
  }
  return out.sort();
}

/** That from now on every sound of the document is heard through the compound clips over it, and no other way. */
function asItLies(m: Preview, stride: () => number, until: number, label: string): number {
  let looked = 0;
  for (let frame = m.frame; frame < until; frame += stride()) {
    const want = reached(m.project, frame);
    // Just after the frame begins and just before it ends.
    for (const part of [0.001, 0.999])
      expect(
        letThrough(m.graph, m.project, frame, m.timeOf(frame + part)),
        `${label} frame ${frame}`,
      ).toEqual(want);
    looked += want.length;
  }
  return looked;
}

/** Whether two lists hold the very same things in the same order: not things that are alike. */
const same = (a: readonly unknown[], b: readonly unknown[]): boolean =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/** Nothing is left at work that the mixer does not keep, and what it keeps of compound clips is in the plan. */
function tidy(p: Preview): void {
  p.passes();
  const k = kept(p.graph);
  const plan = audioPlan(p.project);
  const own = new Set<unknown>([p.graph.master, p.graph.monitor]);
  for (const n of k.tracks.values()) for (const node of Object.values(n)) own.add(node);
  for (const s of k.sends.values()) own.add(s.gain).add(s.pan);
  for (const v of k.voices.values()) {
    for (const node of Object.values(v)) own.add(node);
    for (const source of v.sources) own.add(source);
  }
  // A source that was made too late to be heard is never started: nothing holds it, and it goes.
  const idle = (n: FakeNode): boolean => n.kind === 'splitter' || (n.kind === 'source' && !n.started);
  const silence = p.ctx.made.filter((n) => n.kind === 'constant');
  const loose = p.ctx.made.filter((n) => n.outs.size > 0 && !idle(n) && !own.has(n) && !silence.includes(n));
  expect(loose.length).toBe(0);
  // Neither does the silence that a preview has under everything hold what is gone.
  expect(silence.flatMap((n) => [...n.outs]).filter((n) => !own.has(n)).length).toBe(0);
  const sends = new Set(plan.sends.map((s) => s.key));
  const buses = new Set(plan.buses.map((b) => b.key));
  for (const key of k.sends.keys()) expect(sends.has(key), key).toBe(true);
  for (const [key, n] of k.tracks) if (n.into !== null) expect(buses.has(key), key).toBe(true);
}

/** Sound on two tracks over frames 0 to `length`, made into the compound clip `C`, which shows the sequence `seq`. */
function scene(length: number) {
  const p = put(
    stage(),
    clip('x', 'audio', 'a1', 0, length),
    clip('y', 'audio', 'a2', 0, length, { sourceIn: 100 }),
  );
  const m = make(p, ['x', 'y']);
  return { q: m.q, C: (m.snd as Clip).id, seq: m.seq };
}

/** `p` with the compound clip `id` cut at each of `frames`: the project, and the pieces in order. */
function pieces(p: Project, id: ID, frames: number[]): { p: Project; ids: ID[] } {
  const ids = [id];
  for (const frame of frames) {
    const cut = splitClips(p, [ids[ids.length - 1]], frame);
    p = apply(p, cut.edits);
    ids.push(cut.created[0]);
  }
  return { p, ids };
}

describe('the level of each piece of a cut compound clip', () => {
  it('is what the piece has by itself from its first sample to its last, in the middle of a fade or not', async () => {
    let looked = 0;
    let shaped = 0;
    for (const [fpsNum, fpsDen] of [
      [30, 1],
      [30000, 1001],
      [24000, 1001],
    ]) {
      const { q, C } = scene(300);
      const cut = pieces({ ...q, settings: { ...q.settings, fpsNum, fpsDen } }, C, [47, 48, 90, 131]);
      const own: Partial<Clip>[] = [
        { volume: -6, fadeIn: 20 },
        { fadeIn: 1 },
        { fadeIn: 30, fadeOut: 25 },
        {
          keyframes: {
            volume: [
              { t: 0, v: -20, e: 'linear' },
              { t: 25, v: 3, e: 'linear' },
              { t: 60, v: -9, e: 'linear' },
            ],
          },
        },
        { fadeIn: 12, volume: 2 },
      ];
      const p = apply(
        cut.p,
        cut.ids.map((id, i) => ({ op: 'updateClip', id, patch: own[i] })),
      );
      const second = fpsNum / fpsDen;
      // From before all of it, from the middle of the third piece's fade in, and of the fourth's way up.
      for (const from of [0, 55.3 / second, 100 / second]) {
        const curve = async (project: Project, id: ID) => {
          const ctx = new FakeContext(RATE);
          const graph = new AudioGraph(ctx.real, fakeLibrary([MEDIA.id], RATE), false);
          graph.start(project, session(from, 0, 295 / second));
          await graph.pump();
          const send = kept(graph).sends.get(id);
          return send && curveOf(send.gain.gain);
        };
        for (const [i, id] of cut.ids.entries()) {
          const c = p.clips[id];
          // The first sample at or after a frame, counted from where the mix begins.
          const sampleOf = (frame: number) => Math.ceil((frame / second - from) * RATE - 1e-4);
          const [first, end] = [sampleOf(c.start), sampleOf(Math.min(290, clipEnd(c)))];
          if (end <= 0) continue;
          const others = cut.ids.filter((other) => other !== id);
          const alone = await curve(
            apply(
              p,
              others.map((other) => ({ op: 'removeClip', id: other })),
            ),
            id,
          );
          const inRun = await curve(p, id);
          for (let n = Math.max(0, first); n < end; n += n < first + 40 || n > end - 40 ? 1 : 97) {
            const [is, should] = [inRun!(n / RATE), alone!(n / RATE)];
            if (Math.abs(is - should) > 1e-9)
              throw new Error(`piece ${i} at ${second} from ${from}, sample ${n}: ${is}, not ${should}`);
            looked++;
            if (should > 0.001 && should < 0.999) shaped++;
          }
          // And nothing of it on the samples to either side.
          if (first > 0) expect(inRun!((first - 1) / RATE)).toBe(i === 0 ? alone!((first - 1) / RATE) : 0);
          if (i < cut.ids.length - 1) expect(inRun!(end / RATE)).toBe(0);
        }
      }
    }
    expect(looked).toBeGreaterThan(10_000);
    expect(shaped).toBeGreaterThan(looked / 4);
  });
});

describe('a cut that is taken back while the compound clip plays', () => {
  it('leaves everything playing, and the clip as if it had not been cut', async () => {
    const { q, C } = scene(300);
    const m = new Preview(q, 1);
    await m.look();
    const k = kept(m.graph);
    const voices = [...k.voices.values()];
    const tracks = [...k.tracks.values()];
    const sources = m.ctx.playing();
    expect(sources.length).toBeGreaterThan(2);
    const working = () => m.ctx.made.filter((n) => n.outs.size > 0).length;
    const before = working();
    const cut = splitClips(q, [C], 150);
    const again = apply(q, cut.edits);
    const D = cut.created[0];
    // Cut, taken back, made again and taken back again, a moment after each other; the last time
    // where it already plays through the second piece.
    for (const [time, next, ways] of [
      [0.5, again, [C, D]],
      [1, q, [C, C]],
      [2, again, [C, D]],
      [4.5, q, [C, C]],
      [5, again, [C, D]],
    ] as [number, Project, ID[]][]) {
      m.ctx.currentTime = time;
      await m.edit(next);
      expect(m.restarts).toBe(0);
      // The very same voices, tracks and sources, none of them stopped.
      expect(same([...k.voices.values()], voices)).toBe(true);
      expect(same([...k.tracks.values()], tracks)).toBe(true);
      expect(same(m.ctx.playing(), sources)).toBe(true);
      for (const [frame, by] of [
        [149, ways[0]],
        [150, ways[1]],
        [290, ways[1]],
      ] as [number, ID][]) {
        // The middle of the frame, where that is still to come.
        const at = (frame + 0.5) / 30 - 1;
        if (at < time) continue;
        for (const v of voices) expect([...open(m.graph, v.gain, at)]).toEqual([[by, 1]]);
      }
      if (next !== q) continue;
      expect(working()).toBe(before);
      expect([...k.sends.keys()]).toEqual([C]);
      // Cut off nowhere: after its end it is as open as before, for what the tracks still give out.
      expect([...open(m.graph, voices[0].gain, 60)]).toEqual([[C, 1]]);
    }
    m.graph.dispose();
  });
});

describe('pieces that are in the mix from when another place played', () => {
  /** A compound clip in three pieces of a hundred frames. */
  const three = () => {
    const { q, C } = scene(300);
    return pieces(q, C, [100, 200]);
  };

  it('are shut until they begin when what comes before them comes back before they are heard', async () => {
    const { p, ids } = three();
    const without = patch(p, ids[0], { enabled: false });
    // Heard from the second piece on, and then sent back to the start, where nothing plays yet.
    const m = new Preview(without, 5);
    await m.look();
    m.ctx.currentTime = 1;
    await m.jump(1, 0.05);
    // What was made for the place before has gone with it.
    const k = kept(m.graph);
    expect([k.voices.size, k.sends.size]).toEqual([0, 0]);
    // Now the first piece is switched on: the second carries on it, and is not to be heard with it.
    await m.edit(p);
    expect(m.restarts).toBe(0);
    expect(asItLies(m, () => 1, 300, 'back')).toBe(2 * 270);
  });

  it('take in the pieces of cuts that were made while nothing played', async () => {
    const { q, C } = scene(300);
    const m = new Preview(q, 1);
    await m.look();
    const cut = pieces(q, C, [100, 200]);
    m.ctx.currentTime = 1;
    await m.resume(cut.p, 2);
    // Every piece has its gain now, and the tracks inside play into each of them.
    expect([...kept(m.graph).sends.keys()]).toEqual(cut.ids);
    expect(asItLies(m, () => 1, 300, 'cut')).toBe(2 * 240);
    // And let go of them when the cuts are taken back the same way.
    await m.resume(q, 2);
    expect([...kept(m.graph).sends.keys()]).toEqual([C]);
    expect(asItLies(m, () => 1, 300, 'whole')).toBe(2 * 240);
    tidy(m);
  });
});

describe('edits one after the other while compound clips play', () => {
  it('leave each sound heard through the compound clips that lie over it, whatever was done before', async () => {
    let looked = 0;
    let steps = 0;
    let restarts = 0;
    let joined = 0;
    for (let seed = 1; seed <= 12; seed++) {
      let state = seed * 7;
      const rnd = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296;
      const pick = <T>(list: readonly T[]): T => list[Math.floor(rnd() * list.length)];
      // `C`, cut in two, inside another compound clip, and the same sequence once more beside it.
      const s = scene(300);
      const twin = { ...s.q.clips[s.C], id: 'twin', start: 40, trackId: 'a1' };
      const first = splitClips(s.q, [s.C], 100);
      const outer = make(put(apply(s.q, first.edits), twin), [s.C, ...first.created]);
      const m = new Preview(outer.q, 0);
      await m.look();
      const history = [m.project];
      for (let step = 0; step < 14; step++) {
        m.ctx.currentTime += 0.31;
        const here = m.project;
        const view = viewOf(here, pick([MAIN, MAIN, outer.seq]));
        const all = Object.values(view.clips).filter((c) => c.seqId != null && c.type === 'audio');
        const c = all.length ? pick(all) : null;
        const right = c && all.find((o) => o.trackId === c.trackId && o.start === clipEnd(c));
        const edits: Edit[] = [];
        const kind = rnd();
        if (!c) edits.length = 0;
        else if (kind < 0.35)
          edits.push(...splitClips(view, [c.id], c.start + 1 + Math.floor(rnd() * c.duration)).edits);
        else if (kind < 0.5 && right)
          edits.push(...rollEdit(view, c.id, right.id, Math.floor(rnd() * 40) - 20));
        else if (kind < 0.6)
          edits.push({ op: 'updateClip', id: c.id, patch: { volume: -Math.floor(rnd() * 9) } });
        else if (kind < 0.66) edits.push({ op: 'updateClip', id: c.id, patch: { enabled: !c.enabled } });
        else if (kind < 0.72) edits.push(...slipClips(view, [c.id], pick([-1, 1, 3])));
        else if (kind < 0.78) edits.push(...trimClips(view, [c.id], 'end', -5));
        else if (kind < 0.82) edits.push(...deleteClips(view, [c.id]));
        // Or the last thing that was done, taken back.
        else if (history.length > 1) history.pop();
        const next = edits.length ? rootOf(apply(view, edits)) : history[history.length - 1];
        if (edits.length) history.push(next);
        // As a player does that plays on, that has just been sent to another place, or that was
        // stopped for the change.
        const how = rnd();
        if (how < 0.2) await m.resume(next, rnd() * 9);
        else {
          if (how < 0.4) await m.jump(rnd() * 9, 0.02);
          await m.edit(next);
        }
        tidy(m);
        joined += audioPlan(next).sends.filter((x) => x.next !== undefined).length;
        steps++;
        looked += asItLies(m, () => 1 + Math.floor(rnd() * 6), 345, `seed ${seed} step ${step}`);
      }
      restarts += m.restarts;
      m.graph.dispose();
    }
    // Edits that ask for the mix anew and many more that do not, over many cuts.
    expect(restarts).toBeGreaterThan(10);
    expect(steps - restarts).toBeGreaterThan(70);
    expect(joined).toBeGreaterThan(200);
    expect(looked).toBeGreaterThan(5000);
  });
});

describe('documents no one edited by hand, one put in the place of another while it plays', () => {
  it('leave a mixer with what the plan has and nothing else, and each sound where the document has it', async () => {
    let looked = 0;
    let restarts = 0;
    let steps = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const rnd = seeded(seed * 49979687);
      // Every other one with ids that look like the keys of things inside other clips.
      const keys = seed % 2 === 0;
      const fps = [30, 1] as const;
      let sequences = wild(rnd, fps, keys);
      const m = new Preview(wildProject(sequences, fps), 0);
      await m.look();
      tidy(m);
      for (let step = 0; step < 6; step++) {
        m.ctx.currentTime += 0.21;
        // Another document altogether, or this one with another one's sequence in it.
        const other = wild(rnd, fps, keys);
        const names = Object.keys(sequences).filter((id) => id !== MAIN && other[id]);
        const id = names[Math.floor(rnd() * names.length)];
        sequences = rnd() < 0.4 || !id ? other : { ...sequences, [id]: other[id] };
        await m.edit(wildProject(sequences, fps));
        steps++;
        tidy(m);
        if (keys) continue;
        looked += asItLies(m, () => 1 + Math.floor(rnd() * 3), 80, `seed ${seed} step ${step}`);
      }
      restarts += m.restarts;
      m.graph.dispose();
    }
    expect(restarts).toBeGreaterThan(50);
    expect(steps - restarts).toBeGreaterThan(20);
    expect(looked).toBeGreaterThan(500);
  });
});

describe('a long programme that is one compound clip cut at every shot', () => {
  /** An hour cut every 108 frames, the pieces at levels that go round by six: -1, -2 … -6. */
  const PIECES = 1000;
  const EACH = 108;
  const LENGTH = PIECES * EACH;
  function programme(pieces: number): { p: Project; ids: ID[] } {
    const { q, C, seq } = scene(LENGTH);
    // The film is ten minutes long: six clips of it one after the other on each track.
    const view = viewOf(q, seq);
    const inside: Edit[] = [];
    for (const c of Object.values(view.clips)) {
      inside.push({ op: 'removeClip', id: c.id });
      for (let i = 0; i < 6; i++)
        inside.push({
          op: 'addClip',
          clip: { ...c, id: `${c.id}${i}`, start: (i * LENGTH) / 6, duration: LENGTH / 6, sourceIn: 0 },
        });
    }
    let p = rootOf(apply(view, inside));
    const whole = p.clips[C];
    const each = LENGTH / pieces;
    const ids = Array.from({ length: pieces }, (_, i) => (i ? `piece${i}` : C));
    p = apply(p, [
      { op: 'updateClip', id: C, patch: { duration: each, volume: -1 } },
      ...ids.slice(1).map((id, i): Edit => ({
        op: 'addClip',
        clip: {
          ...whole,
          id,
          start: (i + 1) * each,
          duration: each,
          sourceIn: whole.sourceIn + framesToSeconds((i + 1) * each, p.settings),
          volume: -1 - ((i + 1) % 6),
        },
      })),
    ]);
    if (pieces > 1) expect(audioPlan(p).sends.every((s) => s.mix === C)).toBe(true);
    expect(audioPlan(p).sends.length).toBe(pieces);
    return { p, ids };
  }
  /** The one way open from every voice at timeline time `sec`, and how loud. */
  function heard(graph: AudioGraph, sec: number, time: number): [string, number] {
    const ways = [...kept(graph).voices.values()].map((v) => [...open(graph, v.gain, time)]);
    expect(ways.length).toBeGreaterThan(0);
    for (const way of ways) expect(way, `at ${sec} s`).toHaveLength(1);
    expect(new Set(ways.map((way) => way[0][0])).size).toBe(1);
    return ways[0][0];
  }
  const under = (sec: number): number => Math.floor((sec * 30 + 1e-6) / EACH);

  it('costs a chunk of an export what lies around the chunk, and not the whole of it', async () => {
    const { p, ids } = programme(PIECES);
    const made: number[] = [];
    for (const project of [programme(1).p, p]) {
      const ctx = new FakeContext(RATE);
      const graph = new AudioGraph(ctx.real, fakeLibrary([MEDIA.id], RATE), false);
      graph.start(project, session(1799.5, 0, 1804));
      await graph.pump();
      const count = ctx.count();
      made.push(ctx.made.length - (count.source ?? 0));
      if (project !== p) continue;
      for (let sec = 1799.5; sec < 1804; sec += 0.0917) {
        const i = under(sec);
        const [way, loud] = heard(graph, sec, sec - 1799.5);
        expect(way).toBe(ids[i]);
        expect(loud).toBeCloseTo(dbToGain(-1 - (i % 6)), 9);
      }
    }
    // Two nodes for a piece, and a piece for every 3.6 seconds of about a minute: not two thousand.
    expect(made[1] - made[0]).toBeGreaterThan(4);
    expect(made[1] - made[0]).toBeLessThan(2 * 25);
  });

  it('is whole in a mix that is made in one go, however long that is', async () => {
    const { p, ids } = programme(PIECES);
    const ctx = new FakeContext(RATE);
    const graph = new AudioGraph(ctx.real, fakeLibrary([MEDIA.id], RATE), false);
    // Two minutes: all of it is scheduled now, and nothing looks again on the way.
    graph.start(p, session(100, 0, 220));
    await graph.pump();
    for (let sec = 100; sec < 220; sec += 0.713)
      expect(heard(graph, sec, sec - 100)[0]).toBe(ids[under(sec)]);
  });

  it('lets go of what is no piece of anything too, once it is far behind', async () => {
    // A compound clip in one piece at the start, and long after it a clip of the timeline itself.
    const { q } = scene(60);
    const m = new Preview(put(q, clip('late', 'audio', 'a1', 0, 3000)), 0, 2);
    await m.look();
    const send = [...kept(m.graph).sends.values()][0];
    const { gain } = m.ctx.count();
    const inner = () => [...kept(m.graph).tracks.values()].filter((n) => n.into !== null);
    // What an EQ or a compressor inside still gives when its clips are over is heard to its end.
    for (; m.ctx.currentTime < 32; m.ctx.currentTime += 0.5) await m.look();
    expect([...kept(m.graph).sends.values()]).toEqual([send]);
    expect(inner().map((n) => n.fader.outs.has(send.gain))).toEqual([true, true]);
    for (; m.ctx.currentTime < 80; m.ctx.currentTime += 0.5) await m.look();
    expect(kept(m.graph).sends.size).toBe(0);
    expect(inner()).toEqual([]);
    expect(send.gain.outs.size).toBe(0);
    // And nothing is made for that, nor for the clip that plays on.
    expect(m.ctx.count().gain).toBe(gain);
    tidy(m);
    m.graph.dispose();
  });

  it('costs a preview what lies around the place that plays, wherever that has come to', async () => {
    const { p, ids } = programme(PIECES);
    // As a player looks after it: two seconds ahead, five times a second.
    const m = new Preview(p, 0, 2);
    const k = kept(m.graph);
    const seen = new Set<string>();
    let most = 0;
    const playFor = async (seconds: number): Promise<void> => {
      for (const end = m.ctx.currentTime + seconds; m.ctx.currentTime < end; m.ctx.currentTime += 0.2) {
        await m.look();
        await Promise.resolve();
        // What is heard until long after the next look, and the end of what is scheduled by now.
        for (const later of [0.01, 0.21, 1, 1.99]) {
          const sec = m.ctx.currentTime + later;
          const [way, loud] = heard(m.graph, sec, sec);
          expect(way, `at ${sec} s`).toBe(ids[under(sec)]);
          expect(loud).toBeCloseTo(dbToGain(-1 - (under(sec) % 6)), 6);
          seen.add(way);
        }
        most = Math.max(most, k.sends.size);
        // The tracks inside play into the pieces it has, and into nothing that was let go.
        const gains = new Set([...k.sends.values()].map((s) => s.gain));
        for (const n of k.tracks.values())
          if (n.into !== null)
            expect(n.fader.outs.size === gains.size && [...n.fader.outs].every((to) => gains.has(to))).toBe(
              true,
            );
      }
    };
    await playFor(80);
    expect(seen.size).toBe(under(80 + 1.99) + 1);
    expect(most).toBeLessThan(25);
    expect(m.ctx.made.filter((n) => n.stopped).length).toBe(0);
    tidy(m);
    m.graph.dispose();
  });
});

describe('compound clips all over a long film, listened to here and there', () => {
  const PLACES = 50;
  /** Frames from one to the next: two minutes. */
  const APART = 3600;

  /**
   * One compound clip on `PLACES` places of a timeline, ten seconds long. Inside it is another, and
   * in that one two tracks with an EQ and a compressor each.
   */
  function film(): Project {
    const { q, C, seq } = scene(300);
    const set = {
      eq: { ...DEFAULT_EQ, enabled: true },
      compressor: { ...DEFAULT_COMPRESSOR, enabled: true },
    };
    const view = viewOf(q, seq);
    const inside = Object.keys(view.tracks).map((id): Edit => ({ op: 'updateTrack', id, patch: set }));
    const outer = make(viewOf(rootOf(apply(view, inside)), MAIN), [C]);
    const one = outer.snd as Clip;
    return apply(
      outer.q,
      Array.from({ length: PLACES - 1 }, (_, i) => ({
        op: 'addClip',
        clip: { ...one, id: `place${i + 1}`, start: (i + 1) * APART },
      })),
    );
  }

  /** How many nodes of each kind are at work: connected, and not a source that is over. */
  const working = (m: Preview): Record<string, number> => {
    const out: Record<string, number> = {};
    for (const n of m.ctx.made) if (n.outs.size > 0 && !n.stopped) out[n.kind] = (out[n.kind] ?? 0) + 1;
    return out;
  };

  /** All that the sound now playing goes through, and what each node is set to. */
  const ways = (m: Preview): string[] =>
    [...kept(m.graph).voices.values()].map(({ gain }) =>
      wayOut(gain)
        .map((n) =>
          [
            n.kind,
            ...[n.gain, n.pan, n.frequency, n.threshold, n.ratio, n.knee, n.attack, n.release].map(
              ({ value }) => value,
            ),
          ].join(' '),
        )
        .join('\n'),
    );

  it('keep no more at work in a preview than the place that plays has', async () => {
    const p = film();
    const second = APART / 30;
    const m = new Preview(p, 0);
    await m.jump(1, 2);
    const first = working(m);
    const through = ways(m);
    expect(first).toMatchObject({ biquad: 6, compressor: 2 });
    expect(through).toHaveLength(2);
    for (let i = 1; i < PLACES; i++) {
      m.ctx.currentTime += 0.5;
      await m.jump(i * second + 1, 2);
      m.passes();
      expect(working(m), `place ${i}`).toEqual(first);
      expect(ways(m), `place ${i}`).toEqual(through);
      tidy(m);
    }
    // Back at the first of them all is as it was there.
    m.ctx.currentTime += 0.5;
    await m.jump(1, 1000);
    asItLies(m, () => 7, 300, 'the first again');
    expect(ways(m).slice(0, 2)).toEqual(through);
    m.graph.dispose();
  });

  it('are made in time and let go of again while a preview plays on over them', async () => {
    const p = film();
    const second = APART / 30;
    const m = new Preview(p, 0, 2);
    let most = 0;
    const plan = audioPlan(p);
    for (; m.ctx.currentTime < 3 * second + 12; m.ctx.currentTime += 0.2) {
      await m.look();
      await Promise.resolve();
      const k = kept(m.graph);
      most = Math.max(most, k.sends.size);
      // Whatever sounds until long after the next look has its whole way to the speakers.
      for (const later of [0.01, 0.21, 1.9]) {
        const frame = Math.floor((m.ctx.currentTime + later) * 30);
        const heard = plan.voices.filter((v) => v.from <= frame && frame < v.to);
        for (const v of heard)
          expect(wayOut(k.voices.get(v.key)!.gain).at(-1)!.kind, `frame ${frame}`).toBe('destination');
      }
    }
    // The compound clip and the one inside it, at one place at a time.
    expect(most).toBe(2);
    expect(kept(m.graph).sends.size).toBe(2);
    tidy(m);
    m.graph.dispose();
  });

  it('are gone from the mix as soon as an edit takes them away from where it plays', async () => {
    const p = film();
    const m = new Preview(p, 0, 2);
    await m.look();
    const inMix = () => [...kept(m.graph).tracks.values()].filter((n) => n.into !== null).length;
    expect([kept(m.graph).sends.size, inMix()]).toEqual([2, 3]);
    m.ctx.currentTime = 1;
    // The one that plays goes to the end of the film, and comes back.
    const outer = Object.values(p.clips).find((c) => c.start === 0 && c.type === 'audio')!;
    await m.edit(patch(p, outer.id, { start: PLACES * APART }));
    expect([kept(m.graph).sends.size, inMix()]).toEqual([0, 0]);
    await m.edit(p);
    expect([kept(m.graph).sends.size, inMix()]).toEqual([2, 3]);
    asItLies(m, () => 7, 40, 'back again');
    m.graph.dispose();
  });

  it('stay for sound that is made ready long before it is heard', async () => {
    const p = film();
    const second = APART / 30;
    // The next place is a minute away, further than what a compound clip has nodes for.
    const m = new Preview(p, second - 60, 70);
    const voices = () => [...kept(m.graph).voices.values()].filter((v) => v.gain.outs.size > 0);
    for (; m.ctx.currentTime < 59; m.ctx.currentTime += 4) {
      await m.look();
      await Promise.resolve();
      expect(voices().length).toBe(2);
    }
    for (const { gain } of voices()) expect(wayOut(gain).at(-1)!.kind).toBe('destination');
    m.graph.dispose();
  });

  it('are all there for a render, which makes the ones that it plays and no others', async () => {
    const p = film();
    const ctx = new FakeContext(RATE);
    const graph = new AudioGraph(ctx.real, fakeLibrary([MEDIA.id], RATE), false);
    graph.start(p, session(0, 0, 250));
    await graph.pump();
    expect(kept(graph).sends.size).toBe(6);
    // At three places, each with one track inside and two more inside that.
    expect([...kept(graph).tracks.values()].filter((n) => n.into !== null)).toHaveLength(9);
    graph.dispose();
  });
});
