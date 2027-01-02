/**
 * Lining files up by their sound: which belong together, what is read of them and when, how it is given
 * up, with a worker and without one. The files are made here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WrappedAudioBuffer } from 'mediabunny';
import { type Aligned, alignFiles, findBeats } from '../src/audio/ears';
import { type EarAnswer, type EarAsk, Hands } from '../src/audio/hands';
import { Sound } from '../src/audio/sound';
import type { MediaLibrary, OpenMedia } from '../src/media/library';
import { RATE, recorded, withIn, without } from './devices';
import { FakeBuffer } from './fake-audio';
import { add, talk } from './recording';
import { song } from './songs';

const EVENT = add(talk(100, 5, RATE).sound, talk(100, 6, RATE, 200, 2).sound);
const ELSEWHERE = talk(60, 21, RATE, 160).sound;
const FILES: Record<string, Float32Array<ArrayBuffer>> = {
  recorder: recorded(EVENT, { from: 0, seconds: 100, noise: 0.004 }),
  first: recorded(EVENT, { from: 4, seconds: 40, noise: 0.02, seed: 2, ppm: 90 }),
  second: recorded(EVENT, { from: 55.25, seconds: 40, noise: 0.02, seed: 3 }),
  third: recorded(EVENT, { from: 20, seconds: 40, noise: 0.02, seed: 4 }),
  stopped: without(recorded(EVENT, { from: 2, seconds: 90, noise: 0.01, seed: 8 }), 40, 45),
  stranger: talk(30, 70, RATE).sound,
  /** The same half minute twice, as from a loudspeaker, and a camera that has recorded one of the two. */
  loop: withIn(recorded(EVENT, { from: 0, seconds: 75, noise: 0.002 }), EVENT.slice(5 * RATE, 35 * RATE), 40),
  round: recorded(EVENT, { from: 8, seconds: 20, noise: 0.01, seed: 9 }),
  /** A camera that was carried from the one event to another, and one that was at the other all the time. */
  carried: withIn(recorded(EVENT, { from: 30, seconds: 62, seed: 10 }), ELSEWHERE.slice(0, 44 * RATE), 18),
  elsewhere: recorded(ELSEWHERE, { from: 2, seconds: 40, noise: 0.01, seed: 11 }),
  nothing: new Float32Array(20 * RATE),
  word: EVENT.slice(3 * RATE, 5 * RATE),
  song: song({ seconds: 24, bpm: 118, drums: true }).sound,
};
const START = 0.25;

/** Every read of a file, in seconds; null for a read of all of it. */
let read: [id: string, from: number | null][] = [];
/** Called before each block that is read. */
let onBlock: ((id: string) => void) | null = null;
/** Files that open, and of whose sound nothing can be decoded. */
const damaged = new Set<string>();
let opened: Map<string, OpenMedia>;
let library: MediaLibrary;

beforeEach(() => {
  read = [];
  onBlock = null;
  damaged.clear();
  opened = new Map();
  library = {
    patience: null,
    open: async (id: string) => {
      if (id === 'mute') return { assetId: id, local: true, audio: null, audioDecodable: false };
      if (!FILES[id]) return 'missing';
      if (!opened.has(id))
        opened.set(id, {
          assetId: id,
          local: true,
          offPage: null,
          audio: { computeDuration: async () => START + FILES[id].length / RATE },
          audioDecodable: true,
          audioStart: START,
          audioEnds: null,
        } as unknown as OpenMedia);
      return opened.get(id);
    },
  } as unknown as MediaLibrary;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(Sound.prototype, 'buffers').mockImplementation(async function* (this: Sound, from, to, report) {
    read.push([this.assetId, from ?? null]);
    const x = FILES[this.assetId];
    if (damaged.has(this.assetId)) return report({ lost: 'all', from: START, cause: 'EncodingError' });
    const size = 4096;
    for (
      let i = Math.max(0, Math.floor((((from ?? 0) - START) * RATE) / size) * size);
      i < x.length;
      i += size
    ) {
      const timestamp = START + i / RATE;
      if (timestamp >= (to ?? Infinity)) return;
      onBlock?.(this.assetId);
      const buffer = new FakeBuffer(2, Math.min(size, x.length - i), RATE);
      // The two channels are not the same, and what is listened to is their mean.
      buffer.data[0].set(x.subarray(i, i + size).map((v) => 1.5 * v));
      buffer.data[1].set(x.subarray(i, i + size).map((v) => 0.5 * v));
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

const names = ({ groups, unsure }: Aligned): unknown => ({
  groups: groups.map((group) => group.map(({ id }) => id)),
  unsure: Object.fromEntries(unsure.map(({ id, why }) => [id, why])),
});

/** The worker, as the page sees it. */
class StandIn {
  static made: StandIn[] = [];
  static breaks = 0;
  onmessage: ((e: { data: EarAnswer }) => void) | null = null;
  onerror: (() => void) | null = null;
  ended = false;
  asked = 0;
  private readonly hands = new Hands();
  constructor() {
    StandIn.made.push(this);
  }
  postMessage(ask: EarAsk): void {
    this.asked++;
    setTimeout(() => {
      if (this.ended) return;
      if (StandIn.breaks && this.asked >= StandIn.breaks) this.onerror?.();
      else this.onmessage?.({ data: { number: ask.number, made: this.hands.do(ask.job) } });
    }, 0);
  }
  terminate(): void {
    this.ended = true;
  }
}

describe('files of one event', () => {
  it('come on the clock of the first, and those that have nothing in common by way of the others', async () => {
    const parts: number[] = [];
    const aligned = await alignFiles(library, ['first', 'recorder', 'second', 'stranger', 'gone', 'mute'], {
      onProgress: (part) => parts.push(part),
    });
    expect(names(aligned)).toEqual({
      groups: [['first', 'recorder', 'second']],
      unsure: { gone: 'missing', mute: 'silent', stranger: 'strange' },
    });
    const [first, recorder, second] = aligned.groups[0];
    const fast = 1 + 90e-6;
    expect(first.runs).toEqual([{ from: 0, to: 40, at: 0, rate: 1 }]);
    // Second 10 of the recorder is second 6 of the first camera, by its own clock.
    expect(recorder.runs[0].at + 10 * recorder.runs[0].rate).toBeCloseTo(6 * fast, 3);
    expect(second.runs[0].at + 20 * second.runs[0].rate).toBeCloseTo(71.25 * fast, 2);
    // How far it is only goes up, and it gets there.
    expect(parts).toEqual([...parts].sort((a, b) => a - b));
    expect(parts.length).toBeGreaterThan(5);
    expect(parts.at(-1)).toBe(1);
  });

  it('make a group of their own when the first is no friend of theirs', async () => {
    const aligned = await alignFiles(library, ['stranger', 'third', 'first', 'nothing', 'word']);
    expect(names(aligned)).toEqual({
      groups: [['third', 'first']],
      unsure: { stranger: 'strange', nothing: 'silent', word: 'short' },
    });
    expect(aligned.groups[0][1].runs[0].at).toBeCloseTo(-16, 2);
  });

  it('are told in parts where one was stopped, also by way of another', async () => {
    const { groups } = await alignFiles(library, ['stopped', 'recorder']);
    expect(groups).toHaveLength(1);
    const [, { runs }] = groups[0];
    expect(runs).toHaveLength(2);
    expect(runs[0].at).toBeCloseTo(-2, 2);
    expect(runs[1].at).toBeCloseTo(-7, 2);
  });
});

describe('a file that has a likeliest place beside another', () => {
  it('has something in common with it, and nobody says otherwise of the other', async () => {
    const { groups, unsure } = await alignFiles(library, ['loop', 'round', 'stranger']);
    expect(groups).toEqual([]);
    expect(unsure.map(({ id, why, maybe }) => [id, why, maybe?.beside])).toEqual([
      ['round', 'twice', 'loop'],
      ['stranger', 'strange', undefined],
    ]);
  });

  it('leaves the other with a doubt when it goes with a third one instead', async () => {
    const { groups, unsure } = await alignFiles(library, ['recorder', 'carried', 'elsewhere']);
    expect(groups.map((group) => group.map(({ id }) => id))).toEqual([['carried', 'elsewhere']]);
    expect(unsure).toEqual([{ id: 'recorder', why: 'partly', maybe: null }]);
  });
});

describe('the listening', () => {
  const whole = (): string[] => read.filter(([, from]) => from === null).map(([id]) => id);

  it('is done once for each file, until the file is another one', async () => {
    await alignFiles(library, ['third', 'first', 'third']);
    expect(whole()).toEqual(['third', 'first']);
    // Only a few seconds here and there are read again for the waves.
    expect(read.length).toBeGreaterThan(4);
    await alignFiles(library, ['third', 'first', 'second']);
    expect(whole()).toEqual(['third', 'first', 'second']);
    opened.delete('first');
    await alignFiles(library, ['third', 'first']);
    expect(whole()).toEqual(['third', 'first', 'second', 'first']);
  });

  it('ends at once when it is given up, with the reason, and leaves nothing half known', async () => {
    const given = new AbortController();
    let blocks = 0;
    onBlock = () => ++blocks === 20 && given.abort('enough');
    await expect(alignFiles(library, ['third', 'first'], { signal: given.signal })).rejects.toBe('enough');
    expect(blocks).toBeLessThan(23);
    onBlock = null;
    read = [];
    expect((await alignFiles(library, ['third', 'first'])).groups).toHaveLength(1);
    expect(whole()).toEqual(['third', 'first']);
  });

  it('says that a file could not be read that breaks off, and lines up the others', async () => {
    onBlock = (id) => {
      if (id === 'second') throw new Error('the disk is gone');
    };
    expect(names(await alignFiles(library, ['third', 'second', 'first']))).toEqual({
      groups: [['third', 'first']],
      unsure: { second: 'unreadable' },
    });
  });

  it('tells a file that gives no sound because it is damaged from one that is silent', async () => {
    damaged.add('second');
    expect(names(await alignFiles(library, ['third', 'second', 'first', 'nothing']))).toEqual({
      groups: [['third', 'first']],
      unsure: { second: 'unreadable', nothing: 'silent' },
    });
  });

  it('forgets what it had heard of a file that breaks off in the middle, before it hears the next', async () => {
    const whole = await alignFiles(library, ['third', 'first']);
    opened.clear();
    let blocks = 0;
    onBlock = (id) => {
      // Fifteen seconds of it have been handed over by then.
      if (id === 'second' && ++blocks > (15 * RATE) / 4096) throw new Error('the disk is gone');
    };
    const { groups, unsure } = await alignFiles(library, ['second', 'third', 'first']);
    expect(unsure.map(({ id, why }) => [id, why])).toEqual([['second', 'unreadable']]);
    expect(groups).toEqual(whole.groups);
  });
});

describe('the worker', () => {
  beforeEach(() => {
    StandIn.made = [];
    StandIn.breaks = 0;
    vi.stubGlobal('Worker', StandIn);
  });

  it('does all of the arithmetic, and is let go of at the end', async () => {
    const aligned = await alignFiles(library, ['third', 'first']);
    expect(aligned.groups[0][1].runs[0].at).toBeCloseTo(-16, 2);
    expect(StandIn.made).toHaveLength(1);
    expect(StandIn.made[0].ended).toBe(true);
    expect(StandIn.made[0].asked).toBeGreaterThan(40);
  });

  it('is let go of when it is given up, in the middle of what it does', async () => {
    const given = new AbortController();
    const wait = alignFiles(library, ['third', 'first'], {
      signal: given.signal,
      onProgress: (_, doing) => doing === 'comparing' && given.abort('enough'),
    });
    await expect(wait).rejects.toBe('enough');
    expect(StandIn.made[0].ended).toBe(true);
  });

  // The last one: once a worker has broken none is started again.
  it('is done without when it breaks, from the beginning', async () => {
    StandIn.breaks = 10;
    const aligned = await alignFiles(library, ['third', 'first']);
    expect(aligned.groups[0][1].runs[0].at).toBeCloseTo(-16, 2);
    expect(StandIn.made).toHaveLength(1);
    expect(StandIn.made[0].ended).toBe(true);
  });
});

describe('finding the beats of a file', () => {
  it('counts them from where the media of the file begins, reads it once, and says how far it is', async () => {
    const parts: number[] = [];
    const found = await findBeats(library, 'song', { onProgress: (part) => parts.push(part) });
    expect(read).toEqual([['song', null]]);
    const { beats } = song({ seconds: 24, bpm: 118, drums: true });
    expect(found.beats!.at.length).toBeGreaterThan(44);
    for (const ms of found.beats!.at)
      expect(Math.min(...beats.map((s) => Math.abs(1000 * s - ms)))).toBeLessThan(25);
    expect(parts).toEqual(parts.slice().sort((a, b) => a - b));
    expect(parts[parts.length - 1]).toBe(1);
  });

  it('says why there are none', async () => {
    expect(await findBeats(library, 'stranger')).toEqual({ beats: null, why: 'none' });
    expect(await findBeats(library, 'nothing')).toEqual({ beats: null, why: 'none' });
    expect(await findBeats(library, 'mute')).toEqual({ beats: null, why: 'silent' });
    expect(await findBeats(library, 'gone')).toEqual({ beats: null, why: 'missing' });
    damaged.add('song');
    expect(await findBeats(library, 'song')).toEqual({ beats: null, why: 'unreadable' });
    // Also where it is on a server, and not on this device: it was to be had, and is what is broken.
    opened.set('song', { ...opened.get('song')!, local: false });
    expect(await findBeats(library, 'song')).toEqual({ beats: null, why: 'unreadable' });
  });

  it('is given up at once while the server with the file does not answer, and so is lining up', async () => {
    const slow = { ...library, open: () => new Promise(() => {}) } as unknown as MediaLibrary;
    const giving = new AbortController();
    const { signal } = giving;
    const both = [findBeats(slow, 'song', { signal }), alignFiles(slow, ['first', 'third'], { signal })];
    setTimeout(() => giving.abort('enough'), 5);
    for (const one of both) await expect(one).rejects.toBe('enough');
  }, 5000);

  it('is given up at once, with the reason, in the middle of the file', async () => {
    const giving = new AbortController();
    let blocks = 0;
    onBlock = () => {
      if (++blocks === 20) giving.abort('enough');
    };
    await expect(findBeats(library, 'song', { signal: giving.signal })).rejects.toBe('enough');
    expect(blocks).toBeLessThan(24);
    await expect(findBeats(library, 'song', { signal: giving.signal })).rejects.toBe('enough');
  });
});
