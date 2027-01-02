/**
 * A preview that stops, jumps, loops or comes to its end does not click: what plays goes down within
 * a few milliseconds, and a sound that it comes into in the middle comes up as fast. A sound that
 * begins where the play does keeps its first sample, and a render has nothing of all this. What is
 * written to the nodes is read off (see `fake-audio.ts`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyEdits, clipGainAt, dbToGain, type Clip, type Easing, type Project } from '@tandem/core';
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

describe('a voice that is cut', () => {
  /** How long it takes on either side of the cut, in seconds. */
  const CUT = 0.003;
  /** `two()` on a track that somebody speaks on: a cut 11 seconds into the timeline. */
  const spoken = (init: Partial<Clip> = {}): Project =>
    applyEdits(two(), [
      { op: 'updateTrack', id: 'a1', patch: { speech: true } },
      { op: 'updateClip', id: 'y', patch: init },
    ]);
  /** The levels of both voices at these seconds of the timeline, in a play from `sec` on. */
  const levels = async (p: Project, preview: boolean, sec: number, ...at: number[]) => {
    const m = await new Mix(p, preview).play(sec);
    const of = (id: string): number[] => {
      const v = [...m.kept.entries()].find(([key]) => key.endsWith(id));
      const level = v && curveOf(v[1].gain.gain);
      return level ? at.map((t) => level(t - sec)) : [];
    };
    const got = { x: of('x'), y: of('y') };
    m.graph.dispose();
    return got;
  };
  const near = (...values: number[]) => values.map((v) => expect.closeTo(v, 6));

  it('goes down in three milliseconds before the cut and comes up in three after it', async () => {
    const cut = 11;
    for (const preview of [true, false]) {
      const { x } = await levels(spoken(), preview, 8, cut - CUT, cut - CUT / 2, cut - CUT / 4, cut);
      expect(x).toEqual(near(1, 0.5, 0.25, 0));
      const { y } = await levels(spoken(), preview, 9.5, cut, cut + CUT / 4, cut + CUT / 2, cut + CUT, 13);
      expect(y).toEqual(near(0, 0.25, 0.5, 1, 1));
      // One that is come into on its way up goes on from there.
      const late = await levels(spoken(), preview, cut + CUT / 3, cut + CUT / 3, cut + CUT);
      expect(late.y).toEqual(near(1 / 3, 1));
    }
    // Where nothing follows, it takes as long as for every other sound.
    const { y } = await levels(spoken(), false, 12, 21 - SOFT, 21 - SOFT / 2, 21);
    expect(y).toEqual(near(1, 0.5, 0));
  });

  it('does so at the level it has there, on the way of its volume', async () => {
    const volume = [
      { t: 0, v: 0, e: 'linear' as const },
      { t: 300, v: 6, e: 'linear' as const },
    ];
    const { y } = await levels(spoken({ keyframes: { volume } }), false, 9.5, 11 + CUT / 2, 16);
    expect(y).toEqual([expect.closeTo(0.5, 3), expect.closeTo(dbToGain(3), 4)]);
  });

  it('is whole where the take goes on, and where it is music', async () => {
    // `x` plays its file from second 10 to second 20.
    const at = [11 - CUT / 2, 11, 11 + CUT / 2];
    const on = await levels(spoken({ sourceIn: 20 }), false, 9.5, ...at);
    expect([on.x[0], on.y[1], on.y[2]]).toEqual([1, 1, 1]);
    const music = await levels(two(), false, 9.5, ...at);
    expect([music.x[0], music.y[1], music.y[2]]).toEqual([1, 1, 1]);
  });

  it('leaves a volume that moves, and a fade, as they are up to those few milliseconds', async () => {
    // Either is written as a row of straight lines. Were they others with a soft end than without one, all
    // of the sound would be a little louder or softer.
    const same = async (one: Project, other: Project, frames: number) => {
      const at = Array.from({ length: 80 }, (_, i) => 11 + CUT + ((frames / 30 - CUT - SOFT) * i) / 79);
      const [a, b] = [await levels(one, false, 9.5, ...at), await levels(other, false, 9.5, ...at)];
      a.y.forEach((v, i) => expect(v, `at ${at[i]}`).toBeCloseTo(b.y[i], 9));
    };
    /** `y` made shorter, with the rest of its take behind it: nothing happens at its end. */
    const followed = (frames: number, init: Partial<Clip>): Project =>
      applyEdits(two(), [
        { op: 'updateClip', id: 'y', patch: { ...init, duration: frames } },
        {
          op: 'addClip',
          clip: clip('z', 'audio', 'a1', 330 + frames, 100, { sourceIn: 100 + frames / 30 }),
        },
      ]);
    const alone = (p: Project) => applyEdits(p, [{ op: 'removeClip', id: 'z' }]);
    const volume = [
      { t: 0, v: -30, e: 'linear' as const },
      { t: 40, v: 6, e: 'linear' as const },
    ];
    const moves = followed(40, { keyframes: { volume } });
    const voice = applyEdits(moves, [{ op: 'updateTrack', id: 'a1', patch: { speech: true } }]);
    for (const p of [alone(moves), voice, alone(voice)]) await same(p, moves, 40);
    // One that is shorter than its fade is still on its way up when it breaks off.
    const short = followed(5, { fadeIn: 12 });
    await same(alone(short), short, 5);
  });

  it('is written anew while it plays when what it is cut to changes', async () => {
    const p = spoken();
    const m = await new Mix(p).play(9.5);
    const level = () => curveOf([...m.kept.values()][0].gain.gain)(1.5 - CUT / 2);
    expect(level()).toBeCloseTo(0.5, 6);
    m.ctx.currentTime = 0.5;
    // `y` is taken to where `x` leaves off: another clip has changed, and `x` goes on over the cut.
    const q = applyEdits(p, [{ op: 'updateClip', id: 'y', patch: { sourceIn: 20 } }]);
    m.graph.update(q);
    expect(level()).toBeCloseTo(1, 6);
    // With `y` gone it breaks off, and takes the longer way.
    m.graph.update(applyEdits(p, [{ op: 'removeClip', id: 'y' }]));
    expect(level()).toBeCloseTo(CUT / 2 / SOFT, 6);
    m.graph.dispose();
  });
});

describe('a volume with keyframes', () => {
  /** `y`, eleven seconds into the timeline and ten long, with a way of eight seconds from -30 dB to -6 dB. */
  const moving = (e: Easing, init: Partial<Clip> = {}): Project =>
    applyEdits(two(), [
      {
        op: 'updateClip',
        id: 'y',
        patch: {
          keyframes: {
            volume: [
              { t: 30, v: -30, e },
              { t: 270, v: -6, e: 'linear' },
            ],
          },
          ...init,
        },
      },
    ]);
  /** What is heard of it, in decibels, these seconds after its beginning. */
  const heard = async (p: Project, preview: boolean, sec: number, at: number[]): Promise<number[]> => {
    const m = await new Mix(p, preview).play(sec);
    const [, voice] = [...m.kept.entries()].find(([key]) => key.endsWith('y'))!;
    const level = curveOf(voice.gain.gain);
    m.graph.dispose();
    return at.map((t) => 20 * Math.log10(level(11 + t - sec)));
  };

  it('waits where it is held, and jumps at the next keyframe', async () => {
    const near = (values: number[]) => values.map((v) => expect.closeTo(v, 3));
    for (const preview of [true, false])
      for (const sec of [0, 12, 19.5])
        expect(await heard(moving('hold'), preview, sec, [8.6, 8.9, 8.99, 9, 9.5])).toEqual(
          near([-30, -30, -30, -6, -6]),
        );
    // With a fade that ends on the way, and where the next keyframe lies behind the end of the clip.
    expect(await heard(moving('hold', { fadeIn: 60 }), true, 0, [2, 5, 8.99, 9])).toEqual(
      near([-30, -30, -30, -6]),
    );
    expect(await heard(moving('hold', { duration: 200 }), true, 0, [3, 6.6])).toEqual(near([-30, -30]));
  });

  it('follows a curve that is steep', async () => {
    const at = Array.from({ length: 1000 }, (_, i) => i / 100);
    // The last one is as steep as the panel lets one draw it: all of the way in a few moments of the middle.
    const curves: Easing[] = [
      [0.8, 0, 0.2, 1],
      [1, 0, 0, 1],
    ];
    for (const e of curves) {
      const clip = moving(e).clips.y;
      const level = await heard(moving(e), true, 0, at);
      const off = level.map((v, i) => Math.abs(v - 20 * Math.log10(clipGainAt(clip, at[i] * 30))));
      expect(Math.max(...off), String(e)).toBeLessThan(0.7);
    }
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
