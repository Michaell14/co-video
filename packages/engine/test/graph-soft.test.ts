/**
 * A preview that stops, jumps, loops or comes to its end does not click: what plays goes down within
 * a few milliseconds, and a sound that it comes into in the middle comes up as fast. A sound that
 * begins where the play does keeps its first sample, and a render has nothing of all this. What is
 * written to the nodes is read off (see `fake-audio.ts`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyEdits, dbToGain, type Clip, type Project } from '@tandem/core';
import { MEDIA, clip, make, put, stage } from '../../core/test/compound-helpers';
import { AudioGraph, type AudioProblem } from '../src/audio/graph';
import { Sound } from '../src/audio/sound';
import { FakeContext, countingSound, curveOf, fakeLibrary, wayOut, type FakeNode } from './fake-audio';

const RATE = 48000;
/** How long it takes, in seconds. */
const SOFT = 0.005;

beforeEach(() => {
  vi.spyOn(Sound.prototype, 'buffers').mockImplementation(countingSound(RATE, MEDIA.duration));
});
afterEach(() => {
  vi.restoreAllMocks();
});

interface Voices {
  voices: Map<string, { door: FakeNode; gain: FakeNode; sources: Set<FakeNode>; done: boolean }>;
}

/** A graph on a stand-in for a browser's context, looked after as a player does. */
class Mix {
  readonly ctx = new FakeContext(RATE);
  readonly graph: AudioGraph;
  constructor(
    readonly project: Project,
    preview = true,
  ) {
    this.graph = new AudioGraph(this.ctx.real, fakeLibrary([MEDIA.id], RATE), preview);
  }
  /** Play from `sec` seconds of the timeline on, from now on, up to `endSec`. */
  async play(sec: number, endSec = 100, t0 = this.ctx.currentTime): Promise<this> {
    this.graph.start(this.project, { startSec: sec, t0, rate: 1, endSec });
    return this.look();
  }
  async look(): Promise<this> {
    void this.graph.pump(1000);
    await vi.waitFor(() => expect([...this.kept.values()].every((v) => v.done)).toBe(true), { interval: 1 });
    return this;
  }
  get kept(): Voices['voices'] {
    return (this.graph as unknown as Voices).voices;
  }
  /** The voice of the clip that lies on the timeline, or of the only one inside a compound clip. */
  get voice() {
    return [...this.kept.values()][0];
  }
}

const leads = (node: FakeNode): string => wayOut(node).at(-1)!.kind;
/** The timeline's second up to which the buffers of a voice play that began with `sec` at `t0`. */
const lasts = (sources: Iterable<FakeNode>): number =>
  Math.max(...[...sources].map(({ started }) => started!.when + started!.duration!));

/** One clip over frames 30 to 330 of `a1`, and one over 330 to 630 of the same track. */
const two = (): Project =>
  put(
    stage(),
    clip('x', 'audio', 'a1', 30, 300, { sourceIn: 10 }),
    clip('y', 'audio', 'a1', 330, 300, { sourceIn: 100 }),
  );

describe('a preview that jumps', () => {
  it('takes down what plays while what follows comes up, and lets go of it after that', async () => {
    const m = await new Mix(two()).play(1);
    m.ctx.currentTime = 1;
    const old = m.voice;
    const sources = [...old.sources];
    await m.play(5);
    const [down, up] = [curveOf(old.door.gain), curveOf(m.voice.door.gain)];
    expect(m.voice).not.toBe(old);
    // The place where it was and the place where it is: together they are as loud as one of them.
    for (const part of [0, 0.25, 0.5, 0.75, 1]) {
      expect(down(1 + part * SOFT)).toBeCloseTo(1 - part, 9);
      expect(up(1 + part * SOFT)).toBeCloseTo(part, 9);
    }
    expect(up(3)).toBe(1);
    // All that was still to come of it is taken back, but only from then on.
    expect(new Set(sources.map((s) => s.stopsAt))).toEqual(new Set([1 + SOFT]));
    expect(leads(old.door)).toBe('destination');
    m.ctx.currentTime = 1.01;
    await m.look();
    expect([old.door.outs.size, old.gain.outs.size]).toEqual([0, 0]);
    m.graph.dispose();
  });

  it('begins a clip with its first sample where it jumps to its start, and where it plays from rest', async () => {
    const m = await new Mix(two()).play(5);
    expect(m.voice.door.gain.events).toEqual([]);
    m.ctx.currentTime = 1;
    await m.play(11);
    expect([...m.kept.keys()]).toEqual(['y']);
    expect(m.voice.door.gain.events).toEqual([]);
    m.graph.stop();
    m.ctx.currentTime = 2;
    await m.play(5);
    expect(m.voice.door.gain.events).toEqual([]);
    m.graph.dispose();
  });

  it('goes down from where it is when it jumps again before the sound is up', async () => {
    const m = await new Mix(two()).play(1);
    m.ctx.currentTime = 1;
    await m.play(5);
    const old = m.voice;
    m.ctx.currentTime = 1 + 0.4 * SOFT;
    await m.play(7);
    const at = curveOf(old.door.gain);
    expect(at(m.ctx.currentTime)).toBeCloseTo(0.4, 9);
    expect(at(m.ctx.currentTime + SOFT / 2)).toBeCloseTo(0.2, 9);
    expect(at(m.ctx.currentTime + SOFT)).toBe(0);
    m.graph.dispose();
  });

  it('leaves the last of a compound clip as loud as that one is, wherever it goes', async () => {
    const both = put(stage(), clip('x', 'audio', 'a1', 30, 300));
    const { q, snd } = make(both, ['x']);
    const C = snd as Clip;
    const p = applyEdits(q, [
      { op: 'updateClip', id: C.id, patch: { volume: -20 } },
      { op: 'addClip', clip: { ...C, id: 'loud', start: 600, volume: 0 } },
    ]);
    const m = await new Mix(p).play(2, 100);
    const old = [...m.kept.values()].find((v) => v.gain.outs.size)!;
    const send = wayOut(old.door).filter((n) => n.kind === 'gain');
    const loud = () => send.map((n) => curveOf(n.gain)(m.ctx.currentTime + SOFT / 2));
    m.ctx.currentTime = 1;
    const before = loud();
    expect(before.some((v) => Math.abs(v - dbToGain(-20)) < 1e-6)).toBe(true);
    await m.play(22);
    expect(leads(old.door)).toBe('destination');
    // The door is half shut by then, and nothing else on the way has moved.
    expect(loud()[0]).toBeCloseTo(0.5, 9);
    expect(loud().slice(1)).toEqual(before.slice(1));
    m.graph.dispose();
  });

  it('has a fader with points go from the one place to the other as fast', async () => {
    const p = applyEdits(two(), [
      {
        op: 'updateTrack',
        id: 'a1',
        patch: {
          volumeKeys: [
            { t: 0, v: -30, e: 'hold' },
            { t: 4, v: 0, e: 'linear' },
          ],
        },
      },
    ]);
    const m = await new Mix(p).play(5);
    const { fader } = (m.graph as unknown as { tracks: Map<string, { fader: FakeNode }> }).tracks.get('a1')!;
    m.ctx.currentTime = 1;
    await m.play(2);
    const at = curveOf(fader.gain);
    expect(at(1)).toBeCloseTo(1, 9);
    expect(at(1 + SOFT)).toBeCloseTo(dbToGain(-30), 9);
    // From rest it begins where it is to be.
    m.graph.stop();
    m.ctx.currentTime = 2;
    await m.play(5);
    expect(curveOf(fader.gain)(2)).toBeCloseTo(1, 9);
    m.graph.dispose();
  });
});

describe('a preview that ends', () => {
  it('goes down when it is stopped, and is gone from the mix a moment later', async () => {
    const m = await new Mix(two()).play(1);
    m.ctx.currentTime = 1;
    const old = m.voice;
    m.graph.stop();
    const at = curveOf(old.door.gain);
    expect([at(1), at(1 + SOFT / 2), at(1 + SOFT)]).toEqual([1, 0.5, 0].map((v) => expect.closeTo(v, 9)));
    expect(leads(old.door)).toBe('destination');
    m.ctx.currentTime = 1.1;
    // Nothing looks after it any more, and it goes all the same.
    await vi.waitFor(() => expect(old.door.outs.size).toBe(0));
    m.graph.dispose();
  });

  it('is whole up to the end of a range, and goes down behind it', async () => {
    const m = await new Mix(two()).play(1, 3);
    const at = curveOf(m.voice.door.gain);
    expect([at(0), at(2), at(2 + SOFT / 2), at(2 + SOFT)]).toEqual(
      [1, 1, 0.5, 0].map((v) => expect.closeTo(v, 9)),
    );
    expect(lasts(m.voice.sources)).toBeCloseTo(2 + SOFT, 4);
    m.graph.dispose();
  });

  it('says nothing of what does not decode behind the end of a range, which nobody was to hear', async () => {
    const plain = countingSound(RATE, MEDIA.duration);
    // `x` plays its file from second 10 on, a second into the timeline. The range ends at 13 of the file.
    const told = async (where: number, speed = 1): Promise<number> => {
      vi.mocked(Sound.prototype.buffers).mockImplementation(async function* (from, to, report) {
        yield* plain(from, to, report);
        // A decoder is given a packet or two more than it is asked for.
        if (where <= to! + 0.05) report({ lost: 'stretch', from: where, cause: 'broken' });
      });
      const m = new Mix(applyEdits(two(), [{ op: 'updateClip', id: 'x', patch: { speed } }]));
      const problems: AudioProblem[] = [];
      m.graph.onProblem = (problem) => problems.push(problem);
      await m.play(0, 4);
      m.graph.dispose();
      return problems.length;
    };
    expect(await told(13 - 0.002)).toBe(1);
    expect(await told(13 + 0.002)).toBe(0);
    expect(await told(13 + 0.02)).toBe(0);
    expect(await told(16 - 0.002, 2)).toBe(1);
    expect(await told(16 + 0.002, 2)).toBe(0);
  });

  it('plays nothing behind the end of a clip, whether a range ends there or not', async () => {
    const m = await new Mix(two()).play(1, 11);
    expect([...m.kept.keys()]).toEqual(['x']);
    expect(m.voice.door.gain.events).toEqual([]);
    expect(lasts(m.voice.sources)).toBeCloseTo(10, 4);
    m.graph.dispose();
  });

  it('is cut where it ends in a render, which has no doors', async () => {
    const m = await new Mix(two(), false).play(5, 7);
    expect(m.voice.door).toBe(m.voice.gain);
    expect(lasts(m.voice.sources)).toBeCloseTo(2, 4);
  });
});

describe('a sound that breaks off', () => {
  /** The level of the voice of `id` so many seconds before its clip is over, in a play from `sec` on. */
  const before = async (p: Project, id: string, preview: boolean, sec: number, ...at: number[]) => {
    const m = await new Mix(p, preview).play(sec);
    const v = [...m.kept.entries()].find(([key]) => key.endsWith(id))![1];
    const { start, duration } = p.clips[id] ?? { start: 330, duration: 300 };
    const level = curveOf(v.gain.gain);
    const levels = at.map((s) => level((start + duration) / 30 - s - sec));
    m.graph.dispose();
    return levels;
  };
  const patch = (p: Project, id: string, change: Partial<Clip>) =>
    applyEdits(p, [{ op: 'updateClip', id, patch: change }]);

  it('goes down in the last few milliseconds, in a preview and in a render, wherever they begin', async () => {
    for (const preview of [true, false]) {
      const half = [0.5, 0.25, 0].map((v) => expect.closeTo(v, 9));
      for (const sec of [0, 12, 20.9])
        expect(await before(two(), 'y', preview, sec, SOFT / 2, SOFT / 4, 0)).toEqual(half);
      // One that begins within them comes in on the same way down.
      expect(await before(two(), 'y', preview, 20.998, SOFT / 4, 0)).toEqual(half.slice(1));
    }
    expect(await before(two(), 'y', true, 12, SOFT, 0.1, 5)).toEqual([1, 1, 1]);
    // At the level it has, which here is going up to twice as much and has come to half of that.
    const loud = patch(two(), 'y', {
      volume: dbToGain(0),
      keyframes: {
        volume: [
          { t: 0, v: 0, e: 'linear' },
          { t: 300, v: 6, e: 'linear' },
        ],
      },
    });
    const [half] = await before(loud, 'y', false, 12, SOFT / 2);
    expect(half).toBeCloseTo(dbToGain(6) / 2, 2);
  });

  it('is as it was made where another sound follows, and where it has a fade', async () => {
    expect(await before(two(), 'x', true, 2, SOFT, SOFT / 2, 0.0001)).toEqual([1, 1, 1]);
    const [, end] = await before(patch(two(), 'y', { fadeOut: 30 }), 'y', false, 12, 0.5, SOFT / 2);
    expect(end).toBeCloseTo(Math.sin(((Math.PI / 2) * SOFT) / 2), 3);
  });

  it('begins with its first sample at full level, so that a beat keeps its attack', async () => {
    const m = await new Mix(two(), false).play(0);
    expect(curveOf(m.voice.gain.gain)(1)).toBe(1);
    m.graph.dispose();
  });
});

it('brings up a sound that comes too late for its beginning', async () => {
  const m = await new Mix(two()).play(1, 100, -0.25);
  const at = curveOf(m.voice.door.gain);
  expect([at(0), at(SOFT / 2), at(SOFT)]).toEqual([0, 0.5, 1].map((v) => expect.closeTo(v, 9)));
  m.graph.dispose();
});

describe('the levels of a preview', () => {
  /** What the source of silence plays into. */
  const awake = (m: Mix): Set<FakeNode> =>
    new Set(m.ctx.made.filter((n) => n.kind === 'constant').flatMap((n) => [...n.outs]));

  it('take hold while nothing plays: there is silence under every track and every voice', async () => {
    const m = await new Mix(two()).play(1);
    const [silence, ...more] = m.ctx.made.filter((n) => n.kind === 'constant');
    expect(more).toEqual([]);
    expect([silence.offset.value, silence.started !== null, silence.stopped]).toEqual([0, true, false]);
    const { tracks } = m.graph as unknown as { tracks: Map<string, { input: FakeNode }> };
    expect(tracks.size).toBeGreaterThan(1);
    const under = awake(m);
    for (const n of tracks.values()) expect(under.has(n.input)).toBe(true);
    for (const v of m.kept.values()) expect(under.has(v.door)).toBe(true);
    expect(under.size).toBe(tracks.size + m.kept.size);
    // A voice that has been heard to its end has no more levels to keep.
    const { voice } = m;
    const last = [...voice.sources].at(-1)!;
    for (const source of [...voice.sources]) {
      expect(awake(m).has(voice.door)).toBe(true);
      source.onended!();
    }
    expect(last.outs.size).toBe(0);
    expect(awake(m).has(voice.door)).toBe(false);
    m.graph.dispose();
    expect([silence.stopped, silence.outs.size]).toEqual([true, 0]);
  });

  it('are left to the sound itself in a render', async () => {
    const m = await new Mix(two(), false).play(1);
    expect(m.ctx.made.some((n) => n.kind === 'constant')).toBe(false);
  });
});
