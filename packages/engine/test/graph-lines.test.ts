/**
 * The gains of a track that are lines over time: one that goes down while somebody speaks, and a
 * fader with points. And the end of a preview's mix, behind which no track lies any more.
 * What is written to the parameters is read off (see `fake-audio.ts`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_COMPRESSOR,
  applyEdits,
  audioPlan,
  dbToGain,
  duckingOf,
  trackVolumeAt,
  type Clip,
  type Hearing,
  type ID,
  type Project,
  type Spans,
  type Track,
  type TrackDuck,
} from '@tandem/core';
import { MEDIA, clip, make, put, stage } from '../../core/test/compound-helpers';
import { AudioGraph } from '../src/audio/graph';
import { Sound } from '../src/audio/sound';
import {
  FakeContext,
  countingSound,
  curveOf,
  fakeLibrary,
  type FakeNode,
  type FakeParam,
} from './fake-audio';

const RATE = 48000;

beforeEach(() => {
  vi.spyOn(Sound.prototype, 'buffers').mockImplementation(countingSound(RATE, MEDIA.duration));
});
afterEach(() => {
  vi.restoreAllMocks();
});

interface Nodes {
  comp: FakeNode;
  makeup: FakeNode;
  duck: FakeNode | null;
  fader: FakeNode;
}
const nodes = (graph: AudioGraph, key: ID): Nodes =>
  (graph as unknown as { tracks: Map<string, Nodes> }).tracks.get(key)!;

const DUCK: TrackDuck = { enabled: true, amount: -12, down: 0.3, up: 0.6 };
/** Somebody who knows where in the file somebody speaks, and can come to know something else. */
class Knows implements Hearing {
  version = 0;
  constructor(private spans: Spans | null) {}
  of = (): Spans | null => this.spans;
  now(spans: Spans): void {
    this.spans = spans;
    this.version++;
  }
}

/** A voice on `a1`, which is marked, and music under it on `a2`, which goes down for it: 100 seconds of both. */
function talk(music: Partial<Track> = {}): Project {
  return put(
    stage({ a1: { speech: true }, a2: { duck: DUCK, ...music } }),
    clip('v', 'audio', 'a1', 0, 3000),
    clip('m', 'audio', 'a2', 0, 3000, { sourceIn: 200 }),
  );
}
const patch = (p: Project, id: ID, to: Partial<Track>): Project =>
  applyEdits(p, [{ op: 'updateTrack', id, patch: to }]);

/** Every half a minute somebody speaks for two seconds, first at 5. */
const SPANS: Spans = Array.from({ length: 6 }, (_, i) => [5 + i * 30, 7 + i * 30] as const);

/** The gain a track that goes down is to have at a second of the timeline. */
function duckAt(p: Project, key: ID, heard: Hearing): (sec: number) => number {
  const bus = audioPlan(p).buses.find((b) => b.key === key)!;
  const { line } = duckingOf(p, bus, heard)!;
  return (sec) => dbToGain(line.at(sec));
}

/** Whether a parameter goes by `want`, in seconds of the timeline, over `[from, to)`. */
function expectAlong(
  param: FakeParam,
  want: (sec: number) => number,
  from: number,
  to: number,
  timeOf: (sec: number) => number = (sec) => sec - from,
): void {
  const got = curveOf(param);
  for (let sec = from + 0.001; sec < to; sec += 0.0373) {
    const [a, b] = [20 * Math.log10(got(timeOf(sec))), 20 * Math.log10(want(sec))];
    expect(Math.abs(a - b), `${a} for ${b} at ${sec}`).toBeLessThan(0.1);
  }
}

function render(p: Project, from: number, to: number, hearing: Hearing | null = null) {
  const ctx = new FakeContext(RATE);
  const graph = new AudioGraph(ctx.real, fakeLibrary([MEDIA.id], RATE), false);
  graph.hearing = hearing;
  graph.start(p, { startSec: from, t0: 0, rate: 1, endSec: to });
  return { ctx, graph };
}

function preview(p: Project, from: number, hearing: Hearing | null, rate = 1) {
  const ctx = new FakeContext(RATE);
  const graph = new AudioGraph(ctx.real, fakeLibrary([MEDIA.id], RATE), true);
  graph.hearing = hearing;
  graph.start(p, { startSec: from, t0: 0, rate, endSec: 100 });
  return { ctx, graph };
}

describe('a track that goes down while somebody speaks', () => {
  it('has its gain behind the compressor and before the fader, and no other track has one', () => {
    const p = talk({ compressor: { ...DEFAULT_COMPRESSOR, enabled: true } });
    const { graph } = render(p, 0, 20, new Knows(SPANS));
    const music = nodes(graph, 'a2');
    expect([...music.makeup.outs]).toEqual([music.duck]);
    expect([...music.duck!.outs]).toEqual([music.fader]);
    const voice = nodes(graph, 'a1');
    expect(voice.duck).toBeNull();
  });

  it('follows its line from wherever a render begins', () => {
    const p = talk();
    const heard = new Knows(SPANS);
    for (const from of [0, 4.7, 4.83, 6, 7.3, 20, 36]) {
      const { graph } = render(p, from, from + 12, heard);
      expectAlong(nodes(graph, 'a2').duck!.gain, duckAt(p, 'a2', heard), from, from + 12);
    }
  });

  it('is written along the same ways by whoever begins in the middle', () => {
    const heard = new Knows(SPANS);
    const whole = curveOf(nodes(render(talk(), 0, 12, heard).graph, 'a2').duck!.gain);
    const late = curveOf(nodes(render(talk(), 4.75, 12, heard).graph, 'a2').duck!.gain);
    for (let sec = 4.75; sec < 12; sec += 0.0131)
      expect(Math.abs(whole(sec) - late(sec - 4.75)), `at ${sec}`).toBeLessThan(1e-12);
  });

  it('is at the right place at another speed', () => {
    const heard = new Knows(SPANS);
    const { graph } = preview(talk(), 3, heard, 2);
    expectAlong(nodes(graph, 'a2').duck!.gain, duckAt(talk(), 'a2', heard), 3, 40, (sec) => (sec - 3) / 2);
  });

  it('is written a minute ahead in a preview, and on from there as it plays', () => {
    const heard = new Knows(SPANS);
    const { ctx, graph } = preview(talk(), 0, heard);
    const { gain } = nodes(graph, 'a2').duck!;
    const last = (): number => Math.max(...gain.events.map((e) => (e[0] === 'cancel' ? 0 : e[2])));
    expect(last()).toBeGreaterThan(60);
    expect(last()).toBeLessThan(66);
    void graph.pump();
    const written = gain.events.length;
    ctx.currentTime = 20;
    void graph.pump();
    expect(gain.events).toHaveLength(written);
    ctx.currentTime = 40;
    void graph.pump();
    expect(gain.events.length).toBeGreaterThan(written);
    expect(gain.written).toBe(1);
    expectAlong(gain, duckAt(talk(), 'a2', heard), 0, 99);
    graph.dispose();
  });

  it('plays at its level while the file is being listened to, and glides to its line when it has been', () => {
    const heard = new Knows(null);
    const { ctx, graph } = preview(talk(), 0, heard);
    const { gain } = nodes(graph, 'a2').duck!;
    expect(curveOf(gain)(6)).toBe(1);
    ctx.currentTime = 6;
    graph.listened();
    expect(curveOf(gain)(6.5)).toBe(1);
    heard.now(SPANS);
    graph.listened();
    const at = curveOf(gain);
    expect(at(6)).toBe(1);
    expect(at(6.015)).toBeCloseTo((1 + dbToGain(-12)) / 2, 6);
    expect(at(6.03)).toBeCloseTo(dbToGain(-12), 6);
    const want = duckAt(talk(), 'a2', heard);
    for (let sec = 6.04; sec < 60; sec += 0.031) expect(Math.abs(at(sec) - want(sec))).toBeLessThan(0.02);
    // Nothing is written while nothing new is known.
    const written = gain.events.length;
    graph.listened();
    expect(graph.update(talk())).toBe(false);
    expect(gain.events).toHaveLength(written);
    graph.dispose();
  });

  it('glides back when it is told to stop going down, without starting any sound anew', () => {
    const p = talk();
    const { ctx, graph } = preview(p, 0, new Knows(SPANS));
    ctx.currentTime = 6;
    const music = nodes(graph, 'a2');
    expect(graph.update(patch(p, 'a2', { duck: { ...DUCK, enabled: false } }))).toBe(false);
    const at = curveOf(music.duck!.gain);
    expect(at(6)).toBeCloseTo(dbToGain(-12), 6);
    expect(at(6.03)).toBe(1);
    expect(at(36)).toBe(1);
    // From another depth to another: from where it is.
    expect(graph.update(patch(p, 'a2', { duck: { ...DUCK, amount: -24 } }))).toBe(false);
    expect(curveOf(music.duck!.gain)(36)).toBeCloseTo(dbToGain(-24), 6);
    graph.dispose();
  });

  it('goes on from where it is when it is told something else in the middle of gliding', () => {
    const p = talk();
    const { ctx, graph } = preview(p, 0, new Knows(SPANS));
    const { gain } = nodes(graph, 'a2').duck!;
    ctx.currentTime = 6;
    graph.update(patch(p, 'a2', { duck: { ...DUCK, enabled: false } }));
    const before = curveOf(gain)(6.015);
    expect(before).toBeCloseTo((1 + dbToGain(-12)) / 2, 6);
    ctx.currentTime = 6.015;
    graph.update(patch(p, 'a2', { duck: DUCK }));
    const at = curveOf(gain);
    expect(at(6.015)).toBeCloseTo(before, 6);
    expect(at(6.03)).toBeCloseTo((before + dbToGain(-12)) / 2, 6);
    expect(at(6.045)).toBeCloseTo(dbToGain(-12), 6);
    graph.dispose();
  });

  it('has no gain in the way any more once the mix is begun anew without it', () => {
    const p = talk();
    const { graph } = preview(p, 0, new Knows(SPANS));
    graph.start(patch(p, 'a2', { duck: { ...DUCK, enabled: false } }), {
      startSec: 0,
      t0: 0,
      rate: 1,
      endSec: 100,
    });
    const music = nodes(graph, 'a2');
    expect(music.duck).toBeNull();
    expect((music as unknown as { input: FakeNode }).input.outs.has(music.fader)).toBe(true);
    graph.dispose();
  });

  it('goes down inside a compound clip by who speaks in there, at the frames of the timeline', async () => {
    const m = make(talk(), ['v', 'm']);
    const C = (m.snd as Clip).id;
    // The compound clip lies elsewhere and shows its sequence from its fourth second on.
    const p = applyEdits(m.q, [
      { op: 'updateClip', id: C, patch: { start: 300, sourceIn: 4, duration: 900 } },
    ]);
    const heard = new Knows(SPANS);
    const { graph } = render(p, 0, 30, heard);
    await graph.pump();
    const key = audioPlan(p).buses.find((b) => b.into !== null && b.track.duck?.enabled)!.key;
    const { gain } = nodes(graph, key).duck!;
    const at = curveOf(gain);
    // Somebody speaks at 5 to 7 seconds of the sequence, which is 11 to 13 of the timeline.
    expect(at(9)).toBe(1);
    expect(at(12)).toBeCloseTo(dbToGain(-12), 9);
    expect(at(15)).toBe(1);
  });
});

describe('a track with volume points', () => {
  const KEYS = [
    { t: 2, v: -6, e: 'linear' as const },
    { t: 4, v: -30, e: 'ease' as const },
    { t: 8, v: 3, e: 'hold' as const },
    { t: 11, v: 0, e: 'linear' as const },
  ];

  it('has its fader go by them, and not by its volume', () => {
    const p = patch(put(stage(), clip('m', 'audio', 'a1', 0, 3000)), 'a1', { volume: -9, volumeKeys: KEYS });
    const want = (sec: number): number => dbToGain(trackVolumeAt(p.tracks.a1, sec));
    for (const from of [0, 2.5, 5, 9])
      expectAlong(nodes(render(p, from, 14).graph, 'a1').fader.gain, want, from, 10.99);
    const { gain } = nodes(render(p, 0, 14).graph, 'a1').fader;
    expect(curveOf(gain)(1)).toBeCloseTo(dbToGain(-6), 9);
    expect(curveOf(gain)(13)).toBeCloseTo(1, 9);
  });

  it('follows them where they are moved, glides to its volume without them, and is silent when muted', () => {
    const p = patch(put(stage(), clip('m', 'audio', 'a1', 0, 3000)), 'a1', { volume: -9, volumeKeys: KEYS });
    const { ctx, graph } = preview(p, 0, null);
    ctx.currentTime = 1;
    const { gain } = nodes(graph, 'a1').fader;
    const other = patch(p, 'a1', { volumeKeys: [{ t: 0, v: -20, e: 'linear' }] });
    expect(graph.update(other)).toBe(false);
    expect(curveOf(gain)(1)).toBeCloseTo(dbToGain(-6), 9);
    expect(curveOf(gain)(1.03)).toBeCloseTo(dbToGain(-20), 9);
    ctx.currentTime = 2;
    graph.update(patch(p, 'a1', { volumeKeys: null }));
    expect(curveOf(gain)(2)).toBeCloseTo(dbToGain(-20), 9);
    expect(curveOf(gain)(2.03)).toBeCloseTo(dbToGain(-9), 9);
    ctx.currentTime = 3;
    graph.update(patch(p, 'a1', { muted: true }));
    expect(curveOf(gain)(3.03)).toBe(0);
    graph.dispose();
  });

  it('has them written a minute ahead in a preview, and on from there as it plays', () => {
    const far = Array.from({ length: 24 }, (_, i) => ({
      t: i * 4,
      v: i % 2 ? -20 : 0,
      e: 'linear' as const,
    }));
    const p = patch(put(stage(), clip('m', 'audio', 'a1', 0, 3000)), 'a1', { volumeKeys: far });
    const { ctx, graph } = preview(p, 0, null);
    const { gain } = nodes(graph, 'a1').fader;
    expect(Math.max(...gain.events.map((e) => (e[0] === 'cancel' ? 0 : e[2])))).toBeLessThan(66);
    ctx.currentTime = 40;
    void graph.pump();
    expectAlong(gain, (sec) => dbToGain(trackVolumeAt(p.tracks.a1, sec)), 0, 99);
    graph.dispose();
  });

  it('is read later inside a compound clip that lies later', async () => {
    const both = put(stage(), clip('m', 'audio', 'a1', 0, 600), clip('n', 'audio', 'a2', 0, 600));
    const m = make(patch(both, 'a1', { volumeKeys: KEYS }), ['m', 'n']);
    const q = applyEdits(m.q, [{ op: 'updateClip', id: (m.snd as Clip).id, patch: { start: 150 } }]);
    const { graph } = render(q, 0, 20);
    await graph.pump();
    const bus = audioPlan(q).buses.find((b) => b.into !== null && b.track.volumeKeys?.length)!;
    const at = curveOf(nodes(graph, bus.key).fader.gain);
    expect(at(5 + 1)).toBeCloseTo(dbToGain(-6), 9);
    expect(at(5 + 4)).toBeCloseTo(dbToGain(-30), 9);
    expect(at(5 + 8)).toBeCloseTo(dbToGain(3), 9);
  });
});
