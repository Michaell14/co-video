/**
 * Listening to the noise of a file for Clear voice: when it is done, what is read for it, what comes
 * of a file that changes meanwhile or has none, with a worker and without one. The files are made here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WrappedAudioBuffer } from 'mediabunny';
import type { PrintAnswer, PrintAsk } from '../src/audio/prints';
import * as noises from '../src/audio/noise';
import { SpeechFinder } from '../src/audio/speech';
import { Sound } from '../src/audio/sound';
import type { MediaLibrary } from '../src/media/library';
import { FakeBuffer } from './fake-audio';
import { add, hum, noise, talk } from './recording';

const RATE = 16000;
const SECONDS = 12;
const own = talk(SECONDS, 5, RATE);
const din = (level: number): Float32Array =>
  add(own.sound, hum(own.sound.length, RATE, 50, 0.02), noise(own.sound.length, 3, level));

let files: Record<string, { x: Float32Array; channels?: number } | 'missing' | 'undecodable'> = {};
/** Every read of a file, in seconds; undefined for a read of all of it. */
let read: [id: string, from: number | undefined, to: number | undefined][] = [];
/** The files that break off when all of them is read. */
const torn = new Set<string>();
const START = 0.25;

beforeEach(() => {
  files = {};
  read = [];
  torn.clear();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(Sound.prototype, 'buffers').mockImplementation(async function* (this: Sound, from, to) {
    read.push([this.assetId, from, to]);
    const { x, channels = 1 } = files[this.assetId] as { x: Float32Array; channels?: number };
    for (let i = 0; i < x.length; i += 1024) {
      const timestamp = START + i / RATE;
      if (from === undefined && torn.has(this.assetId) && timestamp > 5) throw new Error('the disk is gone');
      const block = x.subarray(i, i + 1024);
      if (timestamp + block.length / RATE <= (from ?? -Infinity)) continue;
      if (timestamp >= (to ?? Infinity)) return;
      const buffer = new FakeBuffer(channels, block.length, RATE);
      for (const data of buffer.data) data.set(block);
      yield {
        buffer: buffer as unknown as AudioBuffer,
        timestamp,
        duration: buffer.duration,
      } satisfies WrappedAudioBuffer;
    }
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const library = {
  patience: null,
  open: async (id: string) => {
    const file = files[id] ?? 'missing';
    if (file === 'missing') return file;
    return {
      assetId: id,
      local: true,
      audio: { computeDuration: async () => START + SECONDS },
      audioDecodable: file !== 'undecodable',
      audioStart: START,
    };
  },
} as unknown as MediaLibrary;

/** A worker that works things out when `go` says so. */
class StandIn {
  static made: StandIn[] = [];
  static go = true;
  onmessage: ((e: { data: PrintAnswer }) => void) | null = null;
  onerror: (() => void) | null = null;
  ended = false;
  asked = 0;
  constructor() {
    StandIn.made.push(this);
  }
  postMessage({ number, quiet, sound, rate, guessed }: PrintAsk): void {
    this.asked++;
    if (!StandIn.go) return;
    setTimeout(() => {
      if (!this.ended)
        this.onmessage?.({ data: { number, places: noises.noisesIn(quiet, sound, rate, guessed) } });
    }, 0);
  }
  terminate(): void {
    this.ended = true;
  }
}
beforeEach(() => {
  StandIn.made = [];
  StandIn.go = true;
});

describe('listening to the noise of a file', () => {
  it('begins with the first question, and reads only the pauses once it knows who speaks where', async () => {
    files.a = { x: din(0.01) };
    const finder = new SpeechFinder(library);
    const parts: number[] = [];
    finder.subscribe(() => parts.push(finder.progress()));
    expect(finder.knownPrint('a')).toBeNull();
    expect(finder.print('a')).toBeNull();
    await finder.ready([], undefined, ['a']);
    const print = finder.print('a')!;
    expect(print.rate).toBe(RATE);
    expect(print.channels).toBe(1);
    expect(print.guessed).toBe(false);
    expect(print.places.length).toBeGreaterThan(0);
    expect(print.places[0].tones.length).toBeGreaterThan(3);
    expect(finder.knownPrint('a')).toBe(print);
    // One read of all of it, for who speaks where, and then the pauses.
    expect(read[0]).toEqual(['a', undefined, undefined]);
    expect(read.length).toBeGreaterThan(3);
    for (const [, from, to] of read.slice(1))
      for (const [a, b] of own.spans) expect(to! - START <= a || from! - START >= b).toBe(true);
    // It never goes back, and is not done when only the first half of it is.
    expect(parts).toEqual(parts.slice().sort((a, b) => a - b));
    expect(parts.some((part) => part > 0.6 && part < 1)).toBe(true);
    expect(parts.at(-1)).toBe(1);
  });

  it('does not listen for speech once more, nor to the noise of a file nobody has asked for', async () => {
    files.a = { x: din(0.01) };
    const before = new SpeechFinder(library);
    await before.ready(['a']);
    expect(read).toHaveLength(1);
    expect(before.knownPrint('a')).toBeNull();
    const finder = new SpeechFinder(library, before);
    const version = finder.version;
    await finder.ready(['a'], undefined, ['a']);
    expect(read.filter(([, from]) => from === undefined)).toHaveLength(1);
    expect(finder.version).toBeGreaterThan(version);
    // And what one has found out, the next one knows.
    expect(new SpeechFinder(library, finder).knownPrint('a')).toBe(finder.knownPrint('a'));
  });

  it('finds none in a file that is silent, and asks again for one that is not there', async () => {
    files.quiet = { x: new Float32Array(SECONDS * RATE) };
    files.broken = 'undecodable';
    const finder = new SpeechFinder(library);
    await finder.ready([], undefined, ['quiet', 'broken', 'gone']);
    for (const id of ['quiet', 'broken', 'gone']) expect(finder.print(id)!.places, id).toEqual([]);
    expect(finder.knownPrint('quiet')).not.toBeNull();
    expect(finder.knownPrint('gone')).toBeNull();
    expect(['quiet', 'broken', 'gone'].map((id) => finder.noiseUnheard(id))).toEqual([false, false, true]);
    files.gone = { x: din(0.01) };
    const now = performance.now();
    vi.spyOn(performance, 'now').mockImplementation(() => now + 6000);
    await finder.ready([], undefined, ['gone']);
    await vi.waitFor(() => expect(finder.knownPrint('gone')?.places.length).toBeGreaterThan(0));
  });

  it('does not take the voice for the noise where it is not known when somebody speaks', async () => {
    files.a = { x: din(0.01) };
    torn.add('a');
    const finder = new SpeechFinder(library);
    await finder.ready([], undefined, ['a']);
    expect(finder.knownPrint('a')).toBeNull();
    expect([finder.noiseUnheard('a'), finder.whyNoiseUnheard('a')]).toEqual([true, 'away']);
    expect(finder.print('a')!.places).toEqual([]);
    // When it can be read again, the pauses are listened to and nothing else.
    torn.clear();
    const now = performance.now();
    vi.spyOn(performance, 'now').mockImplementation(() => now + 6000);
    await finder.ready([], undefined, ['a']);
    await vi.waitFor(() => expect(finder.knownPrint('a')?.places.length).toBeGreaterThan(0));
    expect(finder.whyNoiseUnheard('a')).toBeNull();
  });

  it('knows who speaks in a file also where its noise could not be worked out', async () => {
    files.a = { x: din(0.01) };
    vi.spyOn(noises, 'quietOf').mockImplementation(() => {
      throw new Error('no');
    });
    const finder = new SpeechFinder(library);
    await finder.ready(['a'], undefined, ['a']);
    expect([finder.whyUnheard('a'), finder.unheard('a')]).toEqual([null, false]);
    expect(finder.whyNoiseUnheard('a')).toBe('away');
  });

  it('starts anew with a file that has changed', async () => {
    files.a = { x: din(0.01) };
    const finder = new SpeechFinder(library);
    await finder.ready([], undefined, ['a']);
    const first = finder.print('a')!;
    files.a = { x: din(0.04) };
    finder.forget('a');
    expect(finder.knownPrint('a')).toBeNull();
    await finder.ready([], undefined, ['a']);
    const louder = (finder.print('a')!.places[0].levels[0][200] ?? 0) / first.places[0].levels[0][200];
    expect(louder).toBeGreaterThan(8);
  });

  it('has a worker do the work, one for a file, and lets it go', async () => {
    vi.stubGlobal('Worker', StandIn);
    files.a = { x: din(0.01) };
    const finder = new SpeechFinder(library);
    await finder.ready([], undefined, ['a']);
    expect(StandIn.made).toHaveLength(1);
    expect(StandIn.made[0].asked).toBeGreaterThan(0);
    expect(StandIn.made[0].ended).toBe(true);
    expect(finder.print('a')!.places.length).toBeGreaterThan(0);
  });

  it('ends at once when it is given up, however long the worker would take', async () => {
    vi.stubGlobal('Worker', StandIn);
    StandIn.go = false;
    files.a = { x: din(0.01) };
    const finder = new SpeechFinder(library);
    const ctrl = new AbortController();
    const ready = finder.ready([], ctrl.signal, ['a']);
    await vi.waitFor(() => expect(StandIn.made[0]?.asked).toBeGreaterThan(0));
    ctrl.abort(new Error('enough'));
    await expect(ready).rejects.toThrow('enough');
    expect(StandIn.made[0].ended).toBe(false);
    // Another file in its place: the work on the old one is of no use, and stops.
    StandIn.go = true;
    finder.forget('a');
    await vi.waitFor(() => expect(finder.knownPrint('a')).not.toBeNull());
    expect(StandIn.made).toHaveLength(2);
    expect(StandIn.made[0].ended).toBe(true);
    StandIn.go = false;
    files.b = { x: din(0.01) };
    finder.print('b');
    await vi.waitFor(() => expect(StandIn.made[2]?.asked).toBeGreaterThan(0));
    finder.dispose();
    expect(StandIn.made[2].ended).toBe(true);
  });

  it('leaves the noise of a file that somebody has given up on, though the mixer asks, until somebody wants it', async () => {
    vi.stubGlobal('Worker', StandIn);
    StandIn.go = false;
    files.a = { x: din(0.01) };
    const finder = new SpeechFinder(library);
    finder.print('a');
    await vi.waitFor(() => expect(StandIn.made[0]?.asked).toBeGreaterThan(0));
    finder.leave(['a'], true);
    // The mixer asks for as long as it plays the clip.
    expect(finder.print('a')).toBeNull();
    expect([finder.noiseLeft('a'), finder.progress()]).toEqual([true, 1]);
    StandIn.go = true;
    await finder.ready([], undefined, ['a']);
    expect(finder.knownPrint('a')!.places.length).toBeGreaterThan(0);
    expect(finder.noiseLeft('a')).toBe(false);
    // One that has changed is a file nobody has given up on.
    finder.forget('a');
    finder.leave(['a'], true);
    finder.forget('a');
    expect(finder.noiseLeft('a')).toBe(false);
  });

  it('works it out on the page where the worker breaks', async () => {
    class Broken extends StandIn {
      override postMessage(ask: PrintAsk): void {
        this.asked = ask.number;
        setTimeout(() => this.onerror?.(), 0);
      }
    }
    vi.stubGlobal('Worker', Broken);
    files.a = { x: din(0.01) };
    files.b = { x: din(0.01) };
    const finder = new SpeechFinder(library);
    await finder.ready([], undefined, ['a', 'b']);
    expect(finder.print('a')!.places.length).toBeGreaterThan(0);
    expect(finder.print('b')!.places.length).toBeGreaterThan(0);
    // It is not tried again.
    expect(StandIn.made).toHaveLength(1);
  });

  it('goes on without the noise of a file that nobody can work out, and says so', async () => {
    const whole = vi.spyOn(noises, 'noisesIn').mockImplementation(() => {
      throw new RangeError('Array buffer allocation failed');
    });
    files.a = { x: din(0.01) };
    files.b = { x: din(0.01) };
    const finder = new SpeechFinder(library);
    await finder.ready([], undefined, ['a']);
    expect(finder.print('a')!.places).toEqual([]);
    expect(finder.noiseUnheard('a')).toBe(true);
    whole.mockRestore();
    await finder.ready([], undefined, ['b']);
    expect(finder.knownPrint('b')!.places.length).toBeGreaterThan(0);
  });
});
