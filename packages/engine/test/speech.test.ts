/**
 * Listening to files for where somebody speaks: one after the other, each of them once, and what
 * comes of a file that is not there, changes, or takes its time. The files are made here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WrappedAudioBuffer } from 'mediabunny';
import { add, filtered, noise, scaled, voice } from '../../core/test/signals';
import { SpeechFinder } from '../src/audio/speech';
import { Sound } from '../src/audio/sound';
import type { MediaLibrary } from '../src/media/library';
import { ConnectionLost } from '../src/media/patience';
import * as turns from '../src/turn';
import { FakeBuffer } from './fake-audio';

vi.mock('../src/turn', { spy: true });

const RATE = 16000;

/** A file: its sound in stretches, each with where it begins (track time) and its rate. */
interface File {
  start?: number;
  parts: { at: number; x: Float32Array; rate?: number }[];
}
let files: Record<string, File | 'missing' | 'unreadable' | 'undecodable' | 'silent' | 'damaged'> = {};
/** Every file that was read, in order. */
let read: string[] = [];
/** What a read waits for before it gives anything. */
let hold: Promise<void> | null = null;

beforeEach(() => {
  read = [];
  hold = null;
  files = {};
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(Sound.prototype, 'buffers').mockImplementation(async function* (this: Sound, _from, _to, report) {
    read.push(this.assetId);
    if (hold) await hold;
    if (files[this.assetId] === 'damaged') return report({ lost: 'all', from: 0, cause: 'EncodingError' });
    const file = files[this.assetId] as File;
    for (const { at, x, rate = RATE } of file.parts)
      for (let i = 0; i < x.length; i += 1024) {
        const block = x.subarray(i, i + 1024);
        const buffer = new FakeBuffer(1, block.length, rate);
        buffer.data[0].set(block);
        yield {
          buffer: buffer as unknown as AudioBuffer,
          timestamp: at + i / rate,
          duration: block.length / rate,
        } satisfies WrappedAudioBuffer;
      }
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

const library = {
  patience: null,
  open: async (id: string) => {
    const file = files[id] ?? 'missing';
    if (file === 'missing' || file === 'unreadable') return file;
    return {
      assetId: id,
      local: true,
      audio: file === 'silent' ? null : { computeDuration: async () => 10 },
      audioDecodable: file !== 'undecodable',
      audioStart: typeof file === 'object' ? (file.start ?? 0) : 0,
    };
  },
} as unknown as MediaLibrary;

const talk = (seconds: number, words: [number, number][], rate = RATE): Float32Array =>
  voice(seconds, words, rate);

function expectSpans(
  got: SpeechFinder['of'] extends (id: string) => infer R ? R : never,
  wanted: number[][],
) {
  expect(got, JSON.stringify(got)).toHaveLength(wanted.length);
  got!.forEach(([from, to], i) => {
    expect(Math.abs(from - wanted[i][0]), JSON.stringify(got)).toBeLessThan(0.1);
    expect(Math.abs(to - wanted[i][1]), JSON.stringify(got)).toBeLessThan(0.1);
  });
}

describe('listening for somebody who speaks', () => {
  it('begins with the first question, and says when it knows', async () => {
    files.a = { parts: [{ at: 0, x: talk(4, [[1, 2.5]]) }] };
    const finder = new SpeechFinder(library);
    expect(finder.progress()).toBe(1);
    expect(finder.known('a')).toBeNull();
    expect(read).toEqual([]);
    const told: [number, number][] = [];
    finder.subscribe(() => told.push([finder.version, finder.progress()]));
    expect(finder.of('a')).toBeNull();
    expect(finder.progress()).toBeLessThan(1);
    await finder.ready(['a']);
    expectSpans(finder.of('a'), [[1, 2.5]]);
    expect(finder.known('a')).toBe(finder.of('a'));
    expect(told.at(-1)).toEqual([1, 1]);
    expect(read).toEqual(['a']);
  });

  it('lets the page have a turn between the looks it takes at all of a file', async () => {
    files.a = { parts: [{ at: 0, x: talk(4, [[1, 2.5]]) }] };
    vi.spyOn(performance, 'now').mockReturnValue(0);
    vi.mocked(turns.pageTurn).mockClear();
    await new SpeechFinder(library).ready(['a']);
    // None is due for the time that the listening itself takes, on a clock that stands still.
    expect(turns.pageTurn).toHaveBeenCalledTimes(2);
  });

  it('finds the short pauses over a noise as well, for a text that is laid along what is said', async () => {
    const words = [
      [1, 1.9],
      [2.3, 3.2],
      [3.7, 4.4],
    ] as [number, number][];
    const x = add(talk(5, words), noise(5 * RATE, 3, 0.03));
    files.a = {
      parts: [
        { at: 0, x },
        { at: 30, x },
      ],
    };
    const finder = new SpeechFinder(library);
    expect(finder.said('a')).toBeNull();
    await finder.ready(['a']);
    expectSpans(finder.said('a'), [...words, ...words.map(([a, b]) => [a + 30, b + 30])]);
    expect(finder.talk('a')!.length).toBeLessThan(6);
    // What one has found out, another one that is given it knows as well.
    expect(new SpeechFinder(library, finder).said('a')).toBe(finder.said('a'));
    expect(read).toEqual(['a']);
    files.a = 'missing';
    finder.forget('a');
    await finder.ready(['a']);
    expect([finder.said('a'), finder.unheard('a')]).toEqual([[], true]);
  });

  it('listens to one file at a time and to each of them once', async () => {
    for (const id of ['a', 'b', 'c']) files[id] = { parts: [{ at: 0, x: talk(1, [[0.2, 0.8]]) }] };
    let open = (): void => {};
    hold = new Promise((resolve) => (open = resolve));
    const finder = new SpeechFinder(library);
    for (const id of ['a', 'b', 'c', 'a']) finder.of(id);
    const ready = finder.ready(['a', 'b', 'c']);
    await vi.waitFor(() => expect(read).toEqual(['a']));
    await new Promise((r) => setTimeout(r, 20));
    expect(read).toEqual(['a']);
    expect(finder.progress()).toBe(0);
    open();
    await ready;
    expect(read).toEqual(['a', 'b', 'c']);
    expect(finder.version).toBe(3);
  });

  it('goes no further with a file that was given up, but for somebody else who waits for it', async () => {
    for (const id of ['a', 'b', 'c']) files[id] = { parts: [{ at: 0, x: talk(1, [[0.2, 0.8]]) }] };
    let open = (): void => {};
    hold = new Promise((resolve) => (open = resolve));
    const finder = new SpeechFinder(library);
    const both = new AbortController();
    const given = finder.ready(['a', 'b'], both.signal).catch(() => 'given up');
    const other = finder.ready(['c']);
    await vi.waitFor(() => expect(read).toEqual(['a']));
    both.abort();
    finder.leave(['a', 'b']);
    expect(await given).toBe('given up');
    open();
    await other;
    expect(read).toEqual(['a', 'c']);
    expect([finder.known('a'), finder.known('b')]).toEqual([null, null]);
    // Two wait for one file, and one of them goes: it is found out for the other.
    const waits = finder.ready(['b']);
    finder.leave(['b']);
    await waits;
    expect(finder.known('b')).toHaveLength(1);
    expect(finder.known('a')).toBeNull();
  });

  it('does not wait for a server that does not answer once the file is given up', async () => {
    for (const id of ['a', 'b']) files[id] = { parts: [{ at: 0, x: talk(1, [[0.2, 0.8]]) }] };
    const open = vi.fn((id: string) => (id === 'a' ? new Promise(() => {}) : library.open(id)));
    const finder = new SpeechFinder({ patience: null, open } as unknown as MediaLibrary);
    finder.of('a');
    const other = finder.ready(['b']);
    await vi.waitFor(() => expect(open).toHaveBeenCalled());
    finder.leave(['a']);
    await other;
    expect(finder.known('b')).toHaveLength(1);
    expect(finder.known('a')).toBeNull();
  }, 5000);

  it('counts from where the media begins, and keeps the places behind a gap and a change of the decoder', async () => {
    files.a = {
      start: 0.5,
      parts: [
        // What a decoder gives to get going, in front of the file.
        { at: 0, x: talk(0.5, [[0, 0.5]]) },
        { at: 0.5, x: talk(2, [[1, 1.8]]) },
        // A second without a packet, then another rate.
        { at: 3.5, x: talk(2, [[0.5, 1.5]]) },
        { at: 5.5, x: talk(2, [[0.5, 1.5]], 48000), rate: 48000 },
        // And a minute without any.
        { at: 67.5, x: talk(3, [[1, 2]]) },
      ],
    };
    const finder = new SpeechFinder(library);
    await finder.ready(['a']);
    expectSpans(finder.of('a'), [
      [1, 1.8],
      [3.5, 4.5],
      [5.5, 6.5],
      [68, 69],
    ]);
  });

  it('does not listen through a hole of months, which a broken file can have', async () => {
    files.a = {
      parts: [
        { at: 0, x: talk(2, [[0.5, 1.5]]) },
        { at: 1e7, x: talk(2, [[0.5, 1.5]]) },
      ],
    };
    const finder = new SpeechFinder(library);
    await finder.ready(['a']);
    expectSpans(finder.of('a'), [
      [0.5, 1.5],
      [1e7 + 0.5, 1e7 + 1.5],
    ]);
  });

  it('finds nobody in a file without sound, or that cannot be had, and does not try that all the time', async () => {
    files = { mute: 'silent', odd: 'undecodable', torn: 'unreadable' };
    const finder = new SpeechFinder(library);
    await finder.ready(['mute', 'odd', 'torn', 'gone']);
    for (const id of ['mute', 'odd', 'torn', 'gone']) expect(finder.of(id)).toEqual([]);
    expect(read).toEqual([]);
    // One that is not there may be on its way. It is listened to when it has come.
    expect(finder.known('gone')).toBeNull();
    expect(finder.known('odd')).toEqual([]);
    files.gone = { parts: [{ at: 0, x: talk(2, [[0.5, 1.5]]) }] };
    expect(finder.of('gone')).toEqual([]);
    const { version } = finder;
    finder.forget('gone');
    expect(finder.version).toBe(version + 1);
    expect(finder.of('gone')).toBeNull();
    await finder.ready(['gone']);
    expectSpans(finder.of('gone'), [[0.5, 1.5]]);
  });

  it('knows why nothing was heard in a file: it is still to come, it is broken, or nothing here plays it', async () => {
    files = { mute: 'silent', odd: 'undecodable', torn: 'unreadable', bad: 'damaged' };
    const finder = new SpeechFinder(library);
    const all = ['mute', 'odd', 'torn', 'bad', 'gone'];
    const why = (of = finder): unknown[] => all.map((id) => of.whyUnheard(id));
    expect(why()).toEqual([null, null, null, null, null]);
    await finder.ready(all);
    expect(why()).toEqual([null, 'undecodable', 'unreadable', 'unreadable', 'away']);
    expect(all.map((id) => finder.unheard(id))).toEqual([false, true, true, true, true]);
    // One that goes by what this one has heard, as an export does, knows it as well.
    expect(why(new SpeechFinder(library, finder))).toEqual(why());
    files.gone = { parts: [{ at: 0, x: talk(2, [[0.5, 1.5]]) }] };
    finder.forget('gone');
    await finder.ready(['gone']);
    expect(finder.whyUnheard('gone')).toBeNull();
  });

  it('looks again after a while for a file that was not there', async () => {
    const finder = new SpeechFinder(library);
    await finder.ready(['late']);
    files.late = { parts: [{ at: 0, x: talk(2, [[0.5, 1.5]]) }] };
    const { now } = performance;
    let later = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now.call(performance) + later);
    expect(finder.of('late')).toEqual([]);
    expect(finder.progress()).toBe(1);
    later = 6000;
    // Until it is known, nobody speaks in it, as before.
    expect(finder.of('late')).toEqual([]);
    await vi.waitFor(() => expectSpans(finder.of('late'), [[0.5, 1.5]]));
    expect(read).toEqual(['late']);
  });

  it('begins again with a file that changes while it is listened to', async () => {
    files.a = { parts: [{ at: 0, x: talk(2, [[0.2, 0.8]]) }] };
    let open = (): void => {};
    hold = new Promise((resolve) => (open = resolve));
    const finder = new SpeechFinder(library);
    finder.of('a');
    await vi.waitFor(() => expect(read).toEqual(['a']));
    files.a = { parts: [{ at: 0, x: talk(2, [[1.2, 1.8]]) }] };
    finder.forget('a');
    open();
    await finder.ready(['a']);
    expect(read).toEqual(['a', 'a']);
    expectSpans(finder.of('a'), [[1.2, 1.8]]);
  });

  it('ends a wait that is called off, with its reason, and any wait when it is over', async () => {
    files.a = { parts: [{ at: 0, x: talk(1, [[0.2, 0.8]]) }] };
    hold = new Promise(() => {});
    const finder = new SpeechFinder(library);
    const stop = new AbortController();
    const waits = finder.ready(['a'], stop.signal);
    stop.abort(new Error('enough'));
    await expect(waits).rejects.toThrow('enough');
    await expect(finder.ready(['a'], stop.signal)).rejects.toThrow('enough');
    const other = finder.ready(['a']);
    finder.dispose();
    await other;
    expect(finder.of('a')).toBeNull();
  });

  it('knows what belongs to the words besides, by the seconds of the file, and which file it could not hear', async () => {
    // A breath before the second word, seven seconds behind a gap in which there are no packets.
    const air = scaled(filtered(noise(4 * RATE, 3, 1), 'high', 1500, RATE), 0.006);
    const breath = air.map((v, i) => (i > 1.6 * RATE && i < 1.95 * RATE ? v : 0));
    files.a = {
      parts: [
        { at: 0, x: talk(3, [[1, 2]]) },
        { at: 20, x: add(talk(4, [[2, 3]]), breath) },
      ],
    };
    const finder = new SpeechFinder(library);
    expect(finder.talk('a')).toBeNull();
    await finder.ready(['a']);
    expect(read).toEqual(['a']);
    expectSpans(finder.of('a'), [
      [1, 2],
      [22, 23],
    ]);
    expectSpans(finder.talk('a'), [
      [1, 2],
      [21.6, 23],
    ]);
    expect(finder.unheard('a')).toBe(false);
    // An export asks one that asks another.
    expect(new SpeechFinder(library, finder).talk('a')).toBe(finder.talk('a'));
    files.quiet = 'silent';
    await finder.ready(['gone', 'quiet']);
    for (const id of ['gone', 'quiet']) expect(finder.talk(id)).toEqual([]);
    expect(finder.unheard('gone')).toBe(true);
    expect(finder.unheard('quiet')).toBe(false);
  });

  it('takes from another what that one knows, and does not have it listen', async () => {
    for (const id of ['a', 'b']) files[id] = { parts: [{ at: 0, x: talk(1, [[0.2, 0.8]]) }] };
    const first = new SpeechFinder(library);
    await first.ready(['a']);
    const second = new SpeechFinder(library, first);
    expect(second.known('a')).toBe(first.of('a'));
    await second.ready(['a', 'b']);
    expect(read).toEqual(['a', 'b']);
    expect(first.known('b')).toBeNull();
  });

  it('goes on after a file whose server went away in the middle', async () => {
    files.b = { parts: [{ at: 0, x: talk(1, [[0.2, 0.8]]) }] };
    files.a = {
      parts: [
        {
          at: 0,
          get x(): Float32Array {
            throw new Error('connection lost');
          },
        },
      ],
    };
    const finder = new SpeechFinder(library);
    await finder.ready(['a', 'b']);
    expect(finder.of('a')).toEqual([]);
    expectSpans(finder.of('b'), [[0.2, 0.8]]);
  });

  it('gives up on a server that does not answer where the library does, and on nothing that lies here', async () => {
    files.a = { parts: [{ at: 0, x: talk(1, [[0.2, 0.8]]) }] };
    const during = vi.fn(async () => {
      throw new ConnectionLost();
    });
    const { open } = library;
    const strict = (local: boolean): MediaLibrary =>
      ({
        patience: { during },
        open: async (id: string) => ({ ...((await open(id)) as object), local }),
      }) as unknown as MediaLibrary;
    const here = new SpeechFinder(strict(true));
    await here.ready(['a']);
    expectSpans(here.of('a'), [[0.2, 0.8]]);
    expect(during).not.toHaveBeenCalled();
    const far = new SpeechFinder(strict(false));
    await far.ready(['a']);
    expect(far.of('a')).toEqual([]);
    // It may answer again later.
    expect(far.known('a')).toBeNull();
  });

  it('lets the page draw while it listens, and says how far it is', async () => {
    files.a = { parts: [{ at: 0, x: talk(10, [[1, 9]]) }] };
    // As on a slow machine: every look at the clock is five milliseconds after the last.
    let clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (clock += 5));
    const finder = new SpeechFinder(library);
    const far: number[] = [];
    let drawn = 0;
    const page = setInterval(() => {
      drawn++;
      far.push(finder.progress());
    }, 0);
    await finder.ready(['a']);
    clearInterval(page);
    expect(drawn).toBeGreaterThan(3);
    expect(far.some((x) => x > 0.2 && x < 0.9)).toBe(true);
    expect(far).toEqual(far.toSorted((a, b) => a - b));
  });
});
