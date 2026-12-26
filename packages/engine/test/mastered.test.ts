/**
 * The finished sound: what an export makes of its mix, chunk by chunk, and what the worklet makes of
 * the same in a preview. Both go through the one `MasterChain`, and come to the same samples.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MasterChain, dbToGain, emptyProject, type Project } from '@tandem/core';
import { apart, noise } from '../../core/test/signals';
import { Mastering } from '../src/audio/mastered';
import { FakeBuffer } from './fake-audio';

const RATE = 48000;

beforeEach(() => {
  vi.stubGlobal(
    'AudioBuffer',
    class extends FakeBuffer {
      constructor(o: AudioBufferOptions) {
        // As a browser does.
        if (!o.length) throw new Error('NotSupportedError');
        super(o.numberOfChannels!, o.length, o.sampleRate);
      }
    },
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

const project = (settings: Partial<Project['settings']> = {}): Project => emptyProject(settings);

/** Noise on two channels, which swells and falls: `top` is its highest level. */
function mix(seconds: number, top: number): Float32Array[] {
  const n = Math.round(seconds * RATE);
  return [1, 2].map((seed) => noise(n, seed, 0.3 * top).map((v, i) => v * Math.sin(i / 20000) ** 2));
}

/** The mix given in chunks of these lengths, in samples, and all that comes out of it. */
function mastered(planes: Float32Array[], p: Project, cuts: number[]): Float32Array[] {
  const mastering = new Mastering(p, RATE);
  const out: Float32Array[][] = [];
  let at = 0;
  cuts.forEach((length, i) => {
    const chunk = new FakeBuffer(2, length, RATE);
    planes.forEach((plane, c) => chunk.data[c].set(plane.subarray(at, at + length)));
    at += length;
    const given = mastering.pass(chunk as unknown as AudioBuffer, i === cuts.length - 1);
    if (given) out.push([given.getChannelData(0), given.getChannelData(1)]);
    // What was handed in is the caller's: it is not written over.
    expect(apart(chunk.data[0], planes[0].subarray(at - length, at))).toBe(0);
  });
  return [0, 1].map((c) => {
    const whole = new Float32Array(out.reduce((n, planes) => n + planes[c].length, 0));
    let to = 0;
    for (const planes of out) {
      whole.set(planes[c], to);
      to += planes[c].length;
    }
    return whole;
  });
}

describe('the sound of an export on its way through the master', () => {
  it('is to the bit what went in, as long and in its place, where nothing is over the ceiling', () => {
    const planes = mix(2, 0.3);
    const out = mastered(planes, project(), [RATE, RATE]);
    for (const c of [0, 1]) {
      expect(out[c]).toHaveLength(planes[c].length);
      expect(apart(out[c], planes[c])).toBe(0);
    }
  });

  it('is the same in chunks of 4, 4 and 1.7 seconds as in one of 9.7', () => {
    const planes = mix(9.7, 1);
    const p = project({ masterVolume: 9 });
    const n = planes[0].length;
    expect(n).toBe(465_600);
    const whole = mastered(planes, p, [n]);
    const cut = mastered(planes, p, [4 * RATE, 4 * RATE, n - 8 * RATE]);
    for (const c of [0, 1]) {
      expect(whole[c]).toHaveLength(n);
      expect(cut[c]).toHaveLength(n);
      expect(apart(whole[c], cut[c])).toBe(0);
    }
    // And the limiter had something to do in it.
    const loudest = whole[0].reduce((a, v) => Math.max(a, Math.abs(v)), 0);
    expect(loudest).toBeLessThanOrEqual(dbToGain(-0.9));
    expect(loudest).toBeGreaterThan(dbToGain(-3));
  });

  it('goes by the fader and the switch of the project', () => {
    const planes = mix(1, 0.3);
    const gain = Math.fround(dbToGain(-6));
    const quieter = mastered(planes, project({ masterVolume: -6 }), [RATE]);
    expect(
      apart(
        quieter[0],
        planes[0].map((v) => v * gain),
      ),
    ).toBe(0);
    const loud = mix(1, 3);
    const free = mastered(loud, project({ limiter: false }), [RATE]);
    expect(apart(free[1], loud[1])).toBe(0);
    expect(apart(mastered(loud, project(), [RATE])[1], loud[1])).toBeGreaterThan(0.1);
  });

  it('loses nothing of a sound shorter than what the limiter holds back', () => {
    const planes = mix(100 / RATE, 0.3);
    planes[0].fill(0.25);
    expect(apart(mastered(planes, project(), [40, 60])[0], planes[0])).toBe(0);
  });
});

describe('the worklet of a preview', () => {
  /** What the browser's audio thread would have registered from the file, as it would make it. */
  async function worklet(processorOptions?: object) {
    let made: (new (o: object) => Processor) | null = null;
    vi.stubGlobal('sampleRate', RATE);
    vi.stubGlobal(
      'AudioWorkletProcessor',
      class {
        port = { onmessage: null, postMessage: vi.fn() };
      },
    );
    vi.stubGlobal('registerProcessor', (name: string, processor: typeof made) => {
      expect(name).toBe('tandem-master');
      made = processor;
    });
    await import('../src/audio/master.worklet');
    return new made!({ processorOptions });
  }
  interface Processor {
    port: { onmessage: (e: { data: unknown }) => void; postMessage: ReturnType<typeof vi.fn> };
    process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
  }
  /** Play `planes` through it in blocks of 128 samples, as a browser does. No input at all once they are over. */
  function through(node: Processor, planes: Float32Array[], samples: number): Float32Array[] {
    const out = [new Float32Array(samples), new Float32Array(samples)];
    for (let i = 0; i + 128 <= samples; i += 128) {
      const block = [new Float32Array(128), new Float32Array(128)];
      const input = i < planes[0].length ? planes.map((p) => p.slice(i, i + 128)) : [];
      expect(node.process([input], [block])).toBe(true);
      block.forEach((b, c) => out[c].set(b, i));
    }
    return out;
  }

  it('gives the samples an export has, later by what the limiter holds back', async () => {
    const planes = mix(3 * 1.28, 1);
    const n = planes[0].length;
    const node = await worklet({ limiter: true, ceilingDb: -1 });
    const { latency } = new MasterChain(RATE);
    // The fader of a preview is a gain in front of it.
    const gain = Math.fround(dbToGain(9));
    const played = through(
      node,
      planes.map((p) => p.map((v) => v * gain)),
      n + 128 * 4,
    );
    const file = mastered(planes, project({ masterVolume: 9 }), [n]);
    for (const c of [0, 1]) expect(apart(played[c].subarray(latency, latency + n), file[c])).toBe(0);
  });

  it('tells ten times a second what has gone through, while it counts and not before', async () => {
    const node = await worklet();
    const planes = mix(1.28, 1);
    through(node, planes, RATE);
    expect(node.port.postMessage).not.toHaveBeenCalled();
    node.port.onmessage({ data: { counting: true } });
    through(node, planes, 128 * 375);
    expect(node.port.postMessage.mock.calls.length).toBeGreaterThanOrEqual(9);
    expect(node.port.postMessage.mock.calls.length).toBeLessThanOrEqual(10);
    const [reading] = node.port.postMessage.mock.calls[3];
    expect(reading.energies).toHaveLength(1);
    expect(reading.energies[0]).toBeGreaterThan(0);
    node.port.onmessage({ data: { counting: false } });
    const said = node.port.postMessage.mock.calls.length;
    through(node, planes, RATE);
    expect(node.port.postMessage.mock.calls).toHaveLength(said);
  });

  it('counts silence as well, and plays sound that comes after a long one', async () => {
    const node = await worklet();
    node.port.onmessage({ data: { counting: true } });
    through(node, [new Float32Array(0), new Float32Array(0)], RATE);
    expect(node.port.postMessage.mock.calls.length).toBeGreaterThanOrEqual(9);
    node.port.onmessage({ data: { counting: false } });
    through(node, [new Float32Array(0), new Float32Array(0)], RATE * 4);
    // Once nothing is left of the last sound, silence is let past and costs nothing.
    const chain = (await import('@tandem/core')).MasterChain;
    const worked = vi.spyOn(chain.prototype, 'process');
    through(node, [new Float32Array(0), new Float32Array(0)], RATE);
    expect(worked).not.toHaveBeenCalled();
    const planes = mix(0.64, 0.3);
    const { latency } = new MasterChain(RATE);
    const played = through(node, planes, planes[0].length + 512);
    expect(worked).toHaveBeenCalled();
    expect(apart(played[0].subarray(latency, latency + planes[0].length), planes[0])).toBe(0);
  });

  it('gives one channel to both sides, and changes the ceiling when it is told to', async () => {
    const node = await worklet({ limiter: false, ceilingDb: -1 });
    const [one] = mix(1.28, 3);
    const n = one.length;
    const { latency } = new MasterChain(RATE);
    const free = through(node, [one], n + 512);
    expect(apart(free[0], free[1])).toBe(0);
    expect(apart(free[0].subarray(latency, latency + n), one)).toBe(0);
    node.port.onmessage({ data: { limiter: true, ceilingDb: -6 } });
    const held = through(node, [one], n + 512);
    expect(held[0].reduce((a, v) => Math.max(a, Math.abs(v)), 0)).toBeLessThanOrEqual(dbToGain(-5.9));
  });
});
