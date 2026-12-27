/**
 * A preview's voices on a page that is short of time. Clocks are the test's own: the page takes
 * turns of a set length, whatever waits for the page (a timer, a decoder that has a packet) is
 * heard at the end of a turn, and the mixer's context runs on the same clock. What the mixer tells
 * its sources to play, and when, is what is heard (see `fake-audio.ts`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WrappedAudioBuffer } from 'mediabunny';
import type { Clip } from '@tandem/core';
import { MEDIA, clip, make, put, stage } from '../../core/test/compound-helpers';
import type { NoisePrint } from '../src/audio/noise';
import { FakeBuffer, FakeContext } from './fake-audio';

/** Seconds in a packet of sound. */
const PACKET = 0.02;

const page = {
  /** How long a turn of the page is (milliseconds). */
  turn: 50,
  /** How many packets the page's decoder gives in a turn. A browser's gives one. */
  packets: 1,
  /** How long it is before the page's decoder gives its first (milliseconds). */
  start: 0,
  /** How long the worker's takes for that. */
  workerStart: 0,
  /** Set for a page that takes no turns of a set length: for how much of how long a frame it draws (ms). */
  frame: null as [draws: number, of: number] | null,
  /** A stretch in which the page has no turn at all, as readings of its clock (milliseconds). */
  still: [0, 0],
  /** Where each packet is a turn of its own: how long the page takes over one (milliseconds). */
  each: 0,
  /** The rate of the file's sound. */
  rate: 48000,
  /** Where in the file (seconds) its sound begins. */
  begins: 0,
  /** The packet from which on no decoder gives anything, and the one from which on they do again. */
  bad: Infinity,
  good: Infinity,
  /** The packet with which the worker breaks. */
  breaks: Infinity,
  /** How many reads are under way, of the page's decoder and of the worker's. */
  open: 0,
  workerOpen: 0,
  /** Every read of the page's decoder and of the worker's, as where in the file it began. */
  asked: [] as number[],
  worker: [] as number[],
};

/** The packet of the file that begins at `n * PACKET`: sample `i` of the file is `i + 1`. */
function packet(n: number): WrappedAudioBuffer {
  const length = Math.round(page.rate * PACKET);
  const buffer = new FakeBuffer(1, length, page.rate);
  for (let i = 0; i < length; i++) buffer.data[0][i] = n * length + i + 1;
  return { buffer: buffer as unknown as AudioBuffer, timestamp: n * PACKET, duration: PACKET };
}

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** When the page has done all that it was given to do so far, on its clock. */
let through = 0;
/** One after the other, each after `ms` of the page's time. */
function queued(ms: number): Promise<void> {
  through = Math.max(through, performance.now()) + ms;
  return new Promise((r) => inTurn(r, through - performance.now()));
}
let inTurn: (fn: () => void, ms: number) => void;
/** `ms` from now, or when the page has drawn the frame that it is drawing by then. */
function betweenFrames(ms: number): number {
  const [draws, of] = page.frame!;
  const at = performance.now() + ms;
  return at + Math.max(0, draws - (at % of));
}

/** Packets from the one that holds `from` up to `to`, `each` of them for every turn of the page. */
async function* packets(from: number, to: number, each: number, start: number, of: 'open' | 'workerOpen') {
  page[of]++;
  try {
    if (start) await wait(start);
    for (let n = Math.floor(from / PACKET + 1e-9), k = 0; n * PACKET < to; n++, k++) {
      if (page.each) await queued(page.each);
      else if (k % each === 0) await wait(0);
      if (n >= page.bad && n < page.good) throw new DOMException('Decoding error.', 'EncodingError');
      if (of === 'workerOpen' && n >= page.breaks) {
        offPage.usable = false;
        throw new OffPageLost();
      }
      yield packet(n);
    }
  } finally {
    page[of]--;
  }
}

vi.mock('mediabunny', async (original) => ({
  ...(await original<object>()),
  AudioBufferSink: class {
    buffers(from: number, to: number) {
      page.asked.push(from);
      return packets(Math.max(0, from), Math.min(to, MEDIA.duration), page.packets, page.start, 'open');
    }
  },
  // The packets follow one another without a gap, so there is nothing to be learnt from them.
  EncodedPacketSink: class {
    getPacket = async () => null;
    async *packets() {}
  },
}));

const { AudioGraph } = await import('../src/audio/graph');
const { forgetSound } = await import('../src/audio/sound');
const { OffPageLost } = await import('../src/audio/offpage');
const { cleanAhead } = await import('../src/audio/clean');
const { Stretcher } = await import('../src/audio/stretch');
type Stretcher = InstanceType<typeof Stretcher>;

/** What stands in for a worker's way to the file: four seconds of sound for every turn of the page. */
const offPage = {
  usable: true,
  /** The file is read from a server. */
  far: false,
  buffers(from: number, to: number) {
    page.worker.push(from);
    if (!offPage.usable) throw new OffPageLost();
    return packets(Math.max(0, from), Math.min(to, MEDIA.duration), 200, page.workerStart, 'workerOpen');
  },
};

const library = () =>
  ({
    open: async () => ({
      audio: {
        getSampleRate: async () => page.rate,
        getFirstTimestamp: async () => 0,
        getCodec: async () => 'aac',
        getPreRollDuration: async () => 0,
      },
      audioDecodable: true,
      audioStart: page.begins,
      offPage,
    }),
  }) as never;

const now = (): number => performance.now() / 1000;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  vi.advanceTimersByTime(1000);
  // A page on which something always waits comes to a timer when its turn is over.
  const later = globalThis.setTimeout;
  inTurn = later;
  through = 0;
  vi.stubGlobal('setTimeout', (fn: () => void, ms = 0) => {
    let ends = Math.floor((performance.now() + ms) / page.turn + 1) * page.turn;
    if (page.frame) ends = betweenFrames(Math.max(ms, 1));
    const [from, to] = page.still;
    if (ends > from && ends < to) ends = to;
    return later(fn, ends - performance.now());
  });
  // And so it does to a message.
  let messages = 0;
  vi.stubGlobal(
    'MessageChannel',
    class {
      readonly port1 = { onmessage: null as (() => void) | null, close: () => {} };
      readonly port2 = {
        postMessage: () => {
          const heard = () => this.port1.onmessage?.();
          if (page.each) void queued(0).then(heard);
          // Many come through in no time where nothing else is waiting.
          else if (page.frame && ++messages % 20) void Promise.resolve().then(heard);
          else if (page.frame) inTurn(heard, betweenFrames(1) - performance.now());
          else setTimeout(heard, 0);
        },
      };
    },
  );
  vi.stubGlobal(
    'AudioBuffer',
    class extends FakeBuffer {
      constructor(o: AudioBufferOptions) {
        super(o.numberOfChannels!, o.length, o.sampleRate);
      }
    },
  );
  Object.assign(page, {
    turn: 50,
    packets: 1,
    start: 0,
    workerStart: 0,
    frame: null,
    still: [0, 0],
    each: 0,
  });
  Object.assign(page, { rate: 48000, begins: 0, bad: Infinity, good: Infinity, breaks: Infinity });
  Object.assign(page, { asked: [], worker: [], open: 0, workerOpen: 0 });
  Object.assign(offPage, { usable: true, far: false });
  forgetSound(MEDIA.id);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** A preview's mixer on a context that runs on the page's clock. */
function preview() {
  const ctx = new FakeContext(48000);
  Object.defineProperty(ctx, 'currentTime', { get: now });
  const graph = new AudioGraph(ctx.real, library(), true);
  graph.hearing = { version: 0, of: () => [], print: () => noise };
  return { ctx, graph };
}

/** The noise of the file, for clips with Clear voice. */
const noise: NoisePrint = {
  rate: 48000,
  channels: 1,
  places: [
    { at: 0, levels: [new Float32Array(1025).fill(1)], holds: new Float32Array(1025).fill(1), tones: [] },
  ],
  guessed: false,
};

interface Heard {
  /** The reads that were under way at the end, of the page's decoder and of the worker's. */
  open: number[];
  /** The stretches that are heard, in seconds from where the play began, those that meet as one. */
  stretches: [number, number][];
  /** What the sources were told, in order: when, from where in their buffer and for how long. */
  told: string[];
  /** The first sample each of them plays: the output sample it is on, and what it is. */
  first: [number, number][];
}

/** Play the first `seconds` of `project` as the player does, and say what is heard of them. */
async function play(
  { ctx, graph }: ReturnType<typeof preview>,
  project: ReturnType<typeof stage>,
  seconds: number,
): Promise<Heard> {
  const from = ctx.made.length;
  const t0 = now();
  graph.start(project, { startSec: 0, t0, rate: 1, endSec: 60 });
  for (let next = t0; now() < t0 + seconds - 1e-9; next += 0.2) {
    // The player does so by a timer, which has no turn either while the page stands still.
    const [from, to] = page.still;
    if (performance.now() <= from || performance.now() >= to) void graph.pump();
    await vi.advanceTimersByTimeAsync(200);
  }
  const open = [page.open, page.workerOpen];
  const played = ctx.made
    .slice(from)
    .filter((n) => n.kind === 'source' && n.started && !n.stopped)
    .map(({ started, playbackRate, buffer }) => {
      const { when, offset, duration } = started!;
      const value = buffer!.data[0][Math.round(offset * buffer!.sampleRate)];
      return { when: when - t0, offset, seconds: duration! / playbackRate.value, value };
    });
  const stretches: [number, number][] = [];
  for (const { when, seconds } of [...played].sort((a, b) => a.when - b.when)) {
    const last = stretches.at(-1);
    if (last && when - last[1] < 1e-3) last[1] = Math.max(last[1], when + seconds);
    else stretches.push([when, when + seconds]);
  }
  graph.stop();
  return {
    open,
    stretches,
    told: played.map((p) => `${p.when.toFixed(6)} ${p.offset.toFixed(6)} ${p.seconds.toFixed(6)}`),
    first: played.map((p) => [Math.round(p.when * 48000), p.value]),
  };
}

const sounding = (init: Partial<Clip> = {}, duration = 180) =>
  put(stage(), clip('x', 'audio', 'a1', 0, duration, init));

/** Six seconds of sound in every way a voice reads a file. */
const WAYS: [name: string, project: () => ReturnType<typeof stage>, rate?: number][] = [
  ['as it is', () => sounding()],
  ['converted to the mix’s rate', () => sounding(), 44100],
  [
    'on a speed ramp',
    () =>
      sounding({
        ramp: [
          { m: 0, v: 0.5 },
          { m: 6, v: 2 },
        ] as Clip['ramp'],
      }),
  ],
  ['at another speed with its pitch kept', () => sounding({ speed: 2, keepPitch: true })],
  ['backwards', () => sounding({ reverse: true })],
  ['without its noise', () => sounding({ clearVoice: 50 })],
  [
    'without its noise, at another speed with its pitch kept',
    () => sounding({ clearVoice: 50, speed: 2, keepPitch: true }),
  ],
  [
    'inside a compound clip',
    () => {
      const p = put(
        stage(),
        clip('x', 'audio', 'a1', 0, 180),
        clip('y', 'audio', 'a1', 330, 30, { sourceIn: 60 }),
      );
      return make(p, ['x', 'y']).q;
    },
  ],
];

/**
 * Sound of which much is read before the first is heard: how much of the file that is (seconds),
 * and how many packets a page that keeps up with it decodes in a turn of 12 ms.
 */
const DEEP: [name: string, project: () => ReturnType<typeof stage>, read: number, packets: number][] = [
  ['backwards for a minute', () => sounding({ reverse: true }, 1800), 60, 10],
  ['backwards for four minutes', () => sounding({ reverse: true }, 7200), 240, 10],
  ['eight times as fast with its pitch kept', () => sounding({ speed: 8, keepPitch: true }, 600), 16, 40],
  [
    'backwards on a speed ramp with its pitch kept',
    () =>
      sounding(
        {
          reverse: true,
          keepPitch: true,
          ramp: [
            { m: 0, v: 2 },
            { m: 90, v: 10 },
          ] as Clip['ramp'],
        },
        450,
      ),
    90,
    40,
  ],
  [
    'on a speed ramp from ten times as fast',
    () =>
      sounding(
        {
          ramp: [
            { m: 0, v: 10 },
            { m: 60, v: 10 },
            { m: 90, v: 1 },
          ] as Clip['ramp'],
        },
        450,
      ),
    1,
    40,
  ],
];

describe('a clip in a preview whose page takes longer over a turn than a packet of sound lasts', () => {
  it.each(WAYS)('is heard, played %s', async (_name, project, rate = 48000) => {
    page.rate = rate;
    const { stretches, open } = await play(preview(), project(), 5);
    // Late, and from then on without a break.
    expect(stretches.length).toBe(1);
    expect(stretches[0][0]).toBeLessThan(1);
    expect(stretches[0][1]).toBeGreaterThan(4.99);
    // The page was asked first, and the worker once it was seen that the page does not keep up,
    // from where the playhead was by then.
    expect(page.asked.length).toBe(1);
    expect(page.worker.length).toBe(1);
    // The page has let go of it, and so does the worker once it is stopped.
    expect(open[0]).toBe(0);
    await vi.advanceTimersByTimeAsync(1000);
    expect([page.open, page.workerOpen]).toEqual([0, 0]);
  });

  it.each(WAYS)('is heard of a file whose sound begins later, played %s', async (_name, project) => {
    page.begins = 5;
    const { stretches } = await play(preview(), project(), 5);
    expect(page.worker.length).toBe(1);
    expect(stretches.at(-1)![0]).toBeLessThan(1);
    expect(stretches.at(-1)![1]).toBeGreaterThan(4.99);
  });

  it.each(WAYS)('is never heard where only the page can decode, played %s', async (_name, project, rate) => {
    page.rate = rate ?? 48000;
    offPage.usable = false;
    const { stretches } = await play(preview(), project(), 5);
    expect(stretches).toEqual([]);
    // To begin anew would be no use: the voice is left as it is.
    expect(page.asked.length).toBe(1);
    expect(page.worker).toEqual([]);
  });

  it.each(DEEP)('is heard soon, played %s', async (_name, project) => {
    // A packet for each frame of a page that draws all the time: more than is heard meanwhile, and
    // not nearly what has to be read before anything is.
    page.turn = 16;
    const { stretches } = await play(preview(), project(), 6);
    expect(page.asked.length).toBe(1);
    expect(page.worker.length).toBe(1);
    expect(stretches.at(-1)![0]).toBeLessThan(2);
    expect(stretches.at(-1)![1]).toBeGreaterThan(5.99);
  });

  it('is on the samples it would have been on, from the first that is heard', async () => {
    const { first } = await play(preview(), sounding(), 5);
    expect(first.length).toBeGreaterThan(200);
    for (const [at, value] of first) expect(value).toBe(at + 1);
  });

  it('is decoded by the worker from the start the next time it is played', async () => {
    const mix = preview();
    await play(mix, sounding(), 2);
    const { stretches } = await play(mix, sounding(), 3);
    expect(page.asked.length).toBe(1);
    expect(page.worker.length).toBe(2);
    expect(stretches.length).toBe(1);
    expect(stretches[0][0]).toBeLessThan(0.2);
  });

  it('is left to the page where its decoder makes up for that itself', async () => {
    // As a decoder does that gives long packets, or many at once.
    Object.assign(page, { packets: 8, start: 100 });
    const { stretches } = await play(preview(), sounding(), 5);
    expect(page.worker).toEqual([]);
    expect(page.asked.length).toBe(1);
    expect(stretches.at(-1)![0]).toBeLessThan(1);
    expect(stretches.at(-1)![1]).toBeGreaterThan(4.99);
  });

  it.each<[string, number, number]>([
    // Of 20 ms each, for each two turns of 18 ms.
    ['begun anew where that takes it long', 2, 1],
    ['left to the page where it is there soon', 3, 0],
  ])('whose decoder gains on the playhead is %s', async (_name, packets, anew) => {
    // The page has time while the file is on its way, and none from when that has come.
    Object.assign(page, { turn: 4, packets, start: 600 });
    inTurn(() => (page.turn = 18), 590);
    const { stretches } = await play(preview(), sounding(), 5);
    expect(page.asked.length).toBe(1);
    expect(page.worker.length).toBe(anew);
    expect(stretches.at(-1)![0]).toBeLessThan(2);
    expect(stretches.at(-1)![1]).toBeGreaterThan(4.99);
  });

  it('is begun anew as soon where its decoder gave its first since it was looked at', async () => {
    page.start = 250;
    await play(preview(), sounding(), 2);
    expect(page.worker).toEqual([expect.closeTo(0.4, 1)]);
  });

  it.each<[string, () => ReturnType<typeof stage>]>([
    ['as it is', () => sounding()],
    ['backwards', () => sounding({ reverse: true })],
    ['with its pitch kept', () => sounding({ speed: 2, keepPitch: true })],
  ])('is not begun anew while its file is on its way, played %s', async (_name, project) => {
    // A worker would only ask the server for the file again. Once it is there it is decoded at once.
    Object.assign(page, { packets: 50, start: 1100 });
    const { stretches } = await play(preview(), project(), 5);
    expect(page.worker).toEqual([]);
    expect(stretches.at(-1)![0]).toBeLessThan(2.1);
    expect(stretches.at(-1)![1]).toBeGreaterThan(4.99);
  });

  describe('and whose decoder gives nothing for many turns', () => {
    beforeEach(() => {
      // Some twenty turns of a page that takes this long over each frame, and two for the worker.
      Object.assign(page, { turn: 400, start: 8000, workerStart: 800 });
    });

    it.each(WAYS)('is heard long before that has, played %s', async (_name, project, rate) => {
      page.rate = rate ?? 48000;
      const { stretches } = await play(preview(), project(), 6);
      expect(page.asked.length).toBe(1);
      expect(page.worker.length).toBe(1);
      // To its end, which is six seconds in.
      expect(stretches.length).toBe(1);
      expect(stretches[0][0]).toBeLessThan(5.5);
      expect(stretches[0][1]).toBeGreaterThan(5.9);
    });

    it('is waited for where its file is read from a server', async () => {
      // That may be all it waits for, and a worker would ask for the file once more.
      offPage.far = true;
      const { open } = await play(preview(), sounding(), 7);
      expect(page.worker).toEqual([]);
      expect(open).toEqual([1, 0]);
    });

    it('is left to the page if that was busy only as the play began', async () => {
      Object.assign(page, { turn: 50, start: 2000, packets: 10 });
      inTurn(() => (page.turn = 4), 900);
      const { stretches } = await play(preview(), sounding(), 5);
      expect(page.worker).toEqual([]);
      expect(page.asked.length).toBe(1);
      expect(stretches.at(-1)![1]).toBeGreaterThan(4.99);
    });

    it('is left to the page if that stood still once', async () => {
      // From just after it was first looked at until just before it is again.
      const at = performance.now();
      Object.assign(page, { turn: 4, start: 3000, packets: 10, still: [at + 210, at + 2390] });
      const { stretches } = await play(preview(), sounding(), 5);
      expect(page.worker).toEqual([]);
      expect(page.asked.length).toBe(1);
      expect(stretches.at(-1)![1]).toBeGreaterThan(4.99);
    });
  });

  describe('and whose file is read from a server', () => {
    beforeEach(() => {
      offPage.far = true;
      // It has to open the file and to ask for its sound itself.
      page.workerStart = 1500;
    });

    it('is left to the page if that was busy for a moment only', async () => {
      inTurn(() => (page.turn = 4), 400);
      const { stretches } = await play(preview(), sounding(), 5);
      expect(page.asked.length).toBe(1);
      expect(stretches.length).toBe(1);
      expect(stretches[0][0]).toBeLessThan(1);
      expect(stretches[0][1]).toBeGreaterThan(4.99);
      // The worker was asked to get ready, from about where the clip was, and was not needed.
      expect(page.worker).toEqual([expect.closeTo(0.2, 0)]);
    });

    it.each(WAYS)(
      'goes on with the page until the worker has it, played %s',
      async (_name, project, rate) => {
        page.rate = rate ?? 48000;
        // Once it has the file open it gives what it is asked for at once.
        inTurn(() => (page.workerStart = 0), 1400);
        const { stretches } = await play(preview(), project(), 6);
        expect(page.asked.length).toBe(1);
        // Once to get ready, from where the page was, and once for the clip itself.
        expect(page.worker.length).toBe(2);
        expect(page.worker[0]).toBeGreaterThan(Math.max(0, page.asked[0]) + 0.05);
        expect(stretches.at(-1)![0]).toBeGreaterThan(1.5);
        expect(stretches.at(-1)![0]).toBeLessThan(2.6);
        expect(stretches.at(-1)![1]).toBeGreaterThan(5.99);
      },
    );

    it('is left to the page once more where that is busy again far from where the worker is ready', async () => {
      // Busy as the play begins, for long enough that the worker has the sound there, and for a
      // while much later. By then the worker would have to ask the server for another place.
      const at = performance.now();
      for (const [after, turn, packets] of [
        [1900, 4, 1],
        [10_000, 50, 1],
        [14_300, 4, 10],
      ])
        inTurn(() => Object.assign(page, { turn, packets }), at + after - performance.now());
      page.packets = 2;
      const { stretches } = await play(preview(), sounding({}, 900), 20);
      expect(page.asked.length).toBe(1);
      // It was asked to get ready both times, and needed neither time.
      expect(page.worker.length).toBe(2);
      expect(page.worker[1]).toBeGreaterThan(page.worker[0] + 10);
      expect(stretches.length).toBe(2);
      expect(stretches[1][0]).toBeLessThan(14.7);
      expect(stretches[1][1]).toBeGreaterThan(19.99);
    });

    it('is left to the page where the worker cannot get at it', async () => {
      page.breaks = 0;
      await play(preview(), sounding(), 5);
      expect(page.asked.length).toBe(1);
      expect(page.worker.length).toBe(1);
    });

    it('asks no more of the worker once it is not played any more', async () => {
      // Which breaks if it is made to read on, for all of what it would get ready.
      page.breaks = 60;
      const { open } = await play(preview(), sounding(), 1);
      expect(open).toEqual([1, 1]);
      await vi.advanceTimersByTimeAsync(3000);
      expect([page.open, page.workerOpen]).toEqual([0, 0]);
      expect(offPage.usable).toBe(true);
    });
  });

  it('is begun anew where the page has no more than a moment to itself between two frames', async () => {
    // Many messages come through in that moment, and a packet or two.
    page.frame = [39, 40];
    const { stretches } = await play(preview(), sounding(), 5);
    expect(page.worker.length).toBe(1);
    expect(stretches.at(-1)![0]).toBeLessThan(1);
    expect(stretches.at(-1)![1]).toBeGreaterThan(4.99);
  });

  it('is begun anew with all that play beside it', async () => {
    const clips = Array.from({ length: 12 }, (_, i) => clip(`x${i}`, 'audio', 'a1', 0, 180, { sourceIn: i }));
    await play(preview(), put(stage(), ...clips), 2);
    expect(page.asked.length).toBe(12);
    expect(page.worker.map((at) => at - page.worker[0])).toEqual(clips.map((_, i) => expect.closeTo(i, 6)));
  });

  it('is asked of the worker once, however late the worker is', async () => {
    page.workerStart = 1500;
    const { stretches } = await play(preview(), sounding(), 5);
    expect(page.worker.length).toBe(1);
    expect(stretches.length).toBe(1);
    expect(stretches[0][0]).toBeLessThan(2.1);
    expect(stretches[0][1]).toBeGreaterThan(4.99);
  });

  it('goes on in the page from where the worker was when that breaks', async () => {
    // Three seconds in, by when the page has time again.
    page.breaks = 150;
    const mix = preview();
    await play(mix, sounding(), 1);
    Object.assign(page, { turn: 4, packets: 10 });
    const { stretches, first } = await play(mix, sounding(), 5);
    expect(page.asked.slice(1)).toEqual([expect.closeTo(3, 6)]);
    expect(stretches).toEqual([[expect.closeTo(0, 1), expect.any(Number)]]);
    expect(stretches[0][1]).toBeGreaterThan(4.99);
    for (const [at, value] of first) expect(value).toBe(at + 1);
  });

  it('is begun anew also after a decoder that had failed goes on', async () => {
    // The first packet is lost. What follows is decoded by the first look, and comes too late.
    Object.assign(page, { bad: 0, good: 1 });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { stretches } = await play(preview(), sounding(), 5);
    expect(page.worker.length).toBe(1);
    expect(stretches.at(-1)![0]).toBeLessThan(1);
    expect(stretches.at(-1)![1]).toBeGreaterThan(4.99);
  });

  it('is over where its file is, and not begun anew for the silence behind it', async () => {
    page.packets = 10;
    const { stretches } = await play(preview(), sounding({ sourceIn: MEDIA.duration - 2 }), 5);
    expect(stretches.at(-1)![1]).toBeCloseTo(2, 2);
    expect(page.asked.length).toBe(1);
    expect(page.worker).toEqual([]);
  });

  it('is not taken for one that falls behind while its turn to play has not come', async () => {
    Object.assign(page, { packets: 10, start: 900 });
    const p = put(stage(), clip('x', 'audio', 'a1', 45, 90));
    const { stretches } = await play(preview(), p, 4);
    expect(page.worker).toEqual([]);
    expect(stretches.length).toBe(1);
    expect(stretches[0][0]).toBeCloseTo(1.5, 4);
  });

  it.each<[string, Partial<Clip>]>([
    ['as it is', {}],
    ['with its pitch kept', { speed: 1.25, keepPitch: true }],
  ])(
    'is told of as lost when it is, without what was found out being asked for again, played %s',
    async (_name, init) => {
      page.bad = 0;
      const told = async (): Promise<[lost: string, after: number][]> => {
        const { ctx, graph } = preview();
        const found: [string, number][] = [];
        const t0 = now();
        graph.onProblem = (problem) => found.push([problem.lost ?? '', now() - t0]);
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        await play({ ctx, graph }, sounding(init, 600), 3);
        return found;
      };
      offPage.usable = false;
      const [[lost, after]] = await told();
      const starts = page.asked;
      page.asked = [];
      offPage.usable = true;
      forgetSound(MEDIA.id);
      expect(await told()).toEqual([[lost, expect.closeTo(after, 1)]]);
      // Some of the starts by the page and the rest by the worker, each once.
      expect(page.worker.length).toBeGreaterThan(0);
      expect([...page.asked, ...page.worker].map((at) => at.toFixed(3))).toEqual(
        starts.map((at) => at.toFixed(3)),
      );
    },
  );

  it('is judged with Clear voice by all that is read of it, and that is more than is heard', async () => {
    Object.assign(page, { turn: 4, packets: 10 });
    const readOf = async (init: Partial<Clip>): Promise<{ at: number; needs: number }> => {
      const mix = preview();
      const t0 = now();
      mix.graph.start(sounding(init), { startSec: 0, t0, rate: 1, endSec: 60 });
      void mix.graph.pump();
      await vi.advanceTimersByTimeAsync(500);
      const { voices } = mix.graph as unknown as {
        voices: Map<string, { read: { at: number; needs: number } }>;
      };
      const { at, needs } = [...voices.values()][0].read;
      mix.graph.stop();
      return { at: at - t0, needs };
    };
    const ahead = cleanAhead(noise);
    const clear = await readOf({ clearVoice: 50 });
    expect(clear.needs).toBeCloseTo(ahead, 6);
    expect(clear.at).toBeGreaterThan(1);
    // What the noise is told from goes by at the speed of the clip.
    const kept = { speed: 2, keepPitch: true };
    const [clean, plain] = [await readOf({ ...kept, clearVoice: 50 }), await readOf(kept)];
    expect(clean.needs - plain.needs).toBeCloseTo(ahead / 2, 6);
  });

  it('is decoded in the page by a render, which has the time it takes', async () => {
    const ctx = new FakeContext(48000);
    const graph = new AudioGraph(ctx.real, library(), false);
    graph.start(sounding({}, 60), { startSec: 0, t0: 0, rate: 1, endSec: 2 });
    const done = graph.pump();
    await vi.advanceTimersByTimeAsync(20_000);
    await done;
    expect(page.asked.length).toBe(1);
    expect(page.worker).toEqual([]);
    expect(ctx.playing().length).toBe(100);
  });
});

describe('a clip in a preview whose page keeps up', () => {
  it.each(WAYS)('is scheduled as if there were no worker, played %s', async (_name, project, rate) => {
    Object.assign(page, { turn: 4, packets: 10, rate: rate ?? 48000 });
    const { told } = await play(preview(), project(), 5);
    offPage.usable = false;
    forgetSound(MEDIA.id);
    const without = await play(preview(), project(), 5);
    expect(told.length).toBeGreaterThan(40);
    expect(told).toEqual(without.told);
    expect(page.worker).toEqual([]);
  });

  it.each(DEEP)(
    'is not taken for one that falls behind while it is read, played %s',
    async (_name, project, read, packets) => {
      // A page that has the next frame to draw as soon as one is done, and time for them in between.
      Object.assign(page, { turn: 12, packets });
      const { stretches } = await play(preview(), project(), 6);
      expect(page.worker).toEqual([]);
      expect(page.asked.length).toBe(1);
      // Heard not long after that much is read, and from then on without a break.
      expect(stretches.length).toBe(1);
      expect(stretches[0][0]).toBeLessThan(((read / PACKET / packets) * page.turn * 2.5) / 1000 + 0.2);
      expect(stretches[0][1]).toBeGreaterThan(5.99);
    },
  );

  it('makes up for a late start by itself', async () => {
    Object.assign(page, { turn: 4, packets: 10, start: 250 });
    const { stretches } = await play(preview(), sounding(), 5);
    // Behind when it is first looked at, and no more the next time.
    expect(page.worker).toEqual([]);
    expect(stretches.length).toBe(1);
    expect(stretches[0][0]).toBeGreaterThan(0.25);
    expect(stretches[0][0]).toBeLessThan(0.4);
    expect(stretches[0][1]).toBeGreaterThan(4.99);
  });

  it('is left to the page however late its file comes', async () => {
    Object.assign(page, { turn: 4, packets: 10, start: 1500 });
    const { stretches } = await play(preview(), sounding(), 5);
    // The page has turns to spare: what the voice waits for a worker would have to wait for as well.
    expect(page.worker).toEqual([]);
    expect(page.asked.length).toBe(1);
    expect(stretches.length).toBe(1);
    expect(stretches[0][0]).toBeLessThan(1.6);
    expect(stretches[0][1]).toBeGreaterThan(4.99);
  });

  it('is left to the page once that goes on after it stood still', async () => {
    const at = performance.now();
    Object.assign(page, { turn: 4, packets: 1, still: [at + 1000, at + 5000] });
    const { stretches } = await play(preview(), sounding({}, 600), 10);
    expect(page.worker).toEqual([]);
    expect(page.asked.length).toBe(1);
    // What was scheduled is heard, and then nothing until the page has decoded all that is over.
    expect(stretches.length).toBe(2);
    expect(stretches[0][1]).toBeGreaterThan(2.9);
    expect(stretches[1][0]).toBeLessThan(6);
    expect(stretches[1][1]).toBeGreaterThan(9.99);
  });

  it('is left to the page that draws for most of each frame and has turns in between', async () => {
    // Its file comes late, and more so in a worker. The page itself has time for it.
    Object.assign(page, { frame: [12, 16], start: 1500, packets: 5 });
    const { stretches } = await play(preview(), sounding(), 5);
    expect(page.worker).toEqual([]);
    expect(stretches.at(-1)![0]).toBeLessThan(2);
    expect(stretches.at(-1)![1]).toBeGreaterThan(4.99);
  });

  it('is not judged by the moment between two looks that follow one another', async () => {
    Object.assign(page, { turn: 12, packets: 10, start: 250 });
    const { graph } = preview();
    graph.start(sounding(), { startSec: 0, t0: now(), rate: 1, endSec: 60 });
    // As when an edit is made a moment after the player has looked ahead.
    for (const ms of [200, 12, 188, 12, 188]) {
      void graph.pump();
      await vi.advanceTimersByTimeAsync(ms);
    }
    expect(page.worker).toEqual([]);
    graph.stop();
  });

  it.each([false, true])(
    'is left to the page where many play and to decode them is all that it does (backwards: %s)',
    async (reverse) => {
      Object.assign(page, { turn: 1, each: 0.7 });
      const clips = Array.from({ length: 30 }, (_, i) =>
        clip(`x${i}`, 'audio', 'a1', 0, 180, { sourceIn: i, reverse }),
      );
      await play(preview(), put(stage(), ...clips), 3);
      // A round of all takes the page as long as a packet lasts. It takes a worker no less.
      expect(page.worker).toEqual([]);
      expect(page.asked.length).toBe(30);
    },
  );

  it.each<[string, Partial<Clip>]>([
    ['forwards', {}],
    ['backwards', { reverse: true }],
  ])('is left to the page where the sound itself is what holds that, played %s', async (_name, init) => {
    // More work than there is time for, with each packet. A worker would only decode those.
    Object.assign(page, { turn: 12, packets: 10 });
    const clock = performance.now.bind(performance);
    let worked = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => clock() + worked);
    const { push } = Stretcher.prototype;
    vi.spyOn(Stretcher.prototype, 'push').mockImplementation(function (this: Stretcher, ...packet) {
      push.apply(this, packet);
      worked += 12;
    });
    await play(preview(), sounding({ speed: 2, keepPitch: true, ...init }), 5);
    expect(worked).toBeGreaterThan(1000);
    expect(page.worker).toEqual([]);
    expect(page.asked.length).toBe(1);
  });

  it('is not taken for one that falls behind while its turn to play has not come', async () => {
    Object.assign(page, { turn: 4, packets: 10, start: 900 });
    const p = put(stage(), clip('x', 'audio', 'a1', 45, 90));
    const { stretches } = await play(preview(), p, 4);
    expect(page.worker).toEqual([]);
    expect(stretches.length).toBe(1);
    expect(stretches[0][0]).toBeCloseTo(1.5, 4);
  });
});
