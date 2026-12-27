import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { InputAudioTrack, WrappedAudioBuffer } from 'mediabunny';
import type { SoundTrouble } from '../src/audio/sound';

const RATE = 44100;
const BLOCK = 1024;
const PACKET = BLOCK / RATE;

/** What stands in for a track: its packets by number, which of them a decoder trips over, and what was started. */
interface Fake {
  packets: number;
  /** Packets in front of the track's time 0: the encoder's priming, which the file leaves out. */
  origin: number;
  /** Packets the WebCodecs decoder fails on. */
  bad: Set<number>;
  /** How far ahead of what it has given a decoder is when it fails: those buffers are lost with it. */
  ahead: number;
  /** Starts of the WebCodecs decoder: the packet each began at. */
  starts: number[];
  /** The browser's own decoder for the track: absent, or the packets it fails on. */
  other: Set<number> | null;
  otherStarts: number[];
  /** The packets in front of which the file has a gap, and how many packets long each is. */
  gaps: [packet: number, long: number][];
  /** The decoder takes the time of its first packet and counts from there, as Chromium's does. */
  counts: boolean;
}

/** When a packet is played by what the file says, in packets from time 0. */
const placeOf = ({ origin, gaps }: Fake, packet: number) =>
  gaps.reduce((place, [at, long]) => place + (packet >= at ? long : 0), packet - origin);

/** One packet decoded, with its number in place of samples. */
const buffer = (packet: number, place: number): WrappedAudioBuffer => ({
  buffer: { length: BLOCK, sampleRate: RATE, duration: PACKET, packet } as unknown as AudioBuffer,
  timestamp: place * PACKET,
  duration: PACKET,
});

/** The last packet that begins at `time` or before, by number. */
function packetAt(fake: Fake, time: number | undefined) {
  let packet = time === undefined ? 0 : Math.floor(time / PACKET + fake.origin + 1e-9);
  while (packet > 0 && time !== undefined && placeOf(fake, packet) * PACKET > time + 1e-9) packet--;
  return packet;
}

/** As a sink answers: from the packet that holds `from` (after one to get going) up to `to`, failing on a bad one. */
async function* decode(fake: Fake, bad: Set<number>, from?: number, to = Infinity, lead = 1) {
  const first = Math.max(0, Math.min(fake.packets - 1, packetAt(fake, from)));
  const begin = Math.max(0, first - lead);
  /** When the decoder says a packet is played. */
  const said = (p: number) => (fake.counts ? placeOf(fake, begin) + p - begin : placeOf(fake, p));
  const pending: number[] = [];
  for (let p = begin; p < fake.packets && said(p) * PACKET < to; p++) {
    if (bad.has(p)) {
      // What the decoder had not handed over yet goes with it.
      for (const kept of pending.splice(0, Math.max(0, pending.length - fake.ahead)))
        yield buffer(kept, said(kept));
      throw new DOMException(`Packet ${p} is damaged.`, 'EncodingError');
    }
    if (p >= first && (from === undefined || (said(p) + 1) * PACKET > from + 1e-9)) pending.push(p);
    while (pending.length > fake.ahead) {
      const kept = pending.shift()!;
      yield buffer(kept, said(kept));
    }
  }
  for (const kept of pending) yield buffer(kept, said(kept));
}

vi.mock('mediabunny', () => ({
  AudioBufferSink: class {
    constructor(private readonly fake: Fake) {}
    buffers(from?: number, to?: number) {
      this.fake.starts.push(packetAt(this.fake, from));
      return decode(this.fake, this.fake.bad, from, to);
    }
  },
  EncodedPacketSink: class {
    constructor(private readonly fake: Fake) {}
    private packet(p: number) {
      return { timestamp: placeOf(this.fake, p) * PACKET, duration: PACKET, p };
    }
    async getPacket(at: number) {
      return at < -this.fake.origin * PACKET
        ? null
        : this.packet(Math.min(this.fake.packets - 1, packetAt(this.fake, at)));
    }
    async *packets(from?: { p: number }) {
      for (let p = from?.p ?? 0; p < this.fake.packets; p++) yield this.packet(p);
    }
  },
}));

vi.mock('../src/audio/adts', () => ({
  aacByBrowser: async (fake: Fake) =>
    fake.other && {
      buffers(from?: number, to?: number) {
        fake.otherStarts.push(packetAt(fake, from));
        return decode(fake, fake.other!, from, to, 3);
      },
    },
}));

const { Sound, forgetSound } = await import('../src/audio/sound');

function track(init: Partial<Fake> = {}) {
  const fake: Fake = {
    packets: 400,
    origin: 0,
    bad: new Set(),
    ahead: 0,
    starts: [],
    other: null,
    otherStarts: [],
    gaps: [],
    counts: true,
    ...init,
  };
  // The mocks read the fake through the track they are handed.
  return Object.assign(fake, {
    getCodec: async () => 'aac',
    getPreRollDuration: async () => PACKET,
    getFirstTimestamp: async () => -fake.origin * PACKET,
    getSampleRate: async () => RATE,
  }) as Fake & {
    getPreRollDuration(): Promise<number>;
    getFirstTimestamp(): Promise<number>;
    getSampleRate(): Promise<number>;
  };
}

/** A read of `fake` from `from` to `to` (seconds): the packets given and what was told, by number. */
async function read(fake: Fake, from?: number, to?: number, assetId = 'file') {
  const sound = new Sound(assetId, fake as unknown as InputAudioTrack);
  const given: number[] = [];
  const told: string[] = [];
  for await (const wb of sound.buffers(from, to, (t) =>
    told.push(`${t.lost} from ${Math.round(t.from / PACKET + fake.origin)}: ${t.cause}`),
  ))
    given.push(Math.round(wb.timestamp / PACKET + fake.origin));
  return { given, told, sound };
}

const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i);

describe('Sound', () => {
  beforeEach(() => {
    forgetSound('file');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('gives what the decoder gives when nothing fails, and says nothing', async () => {
    const fake = track();
    const { given, told, sound } = await read(fake, 10 * PACKET, 50 * PACKET);
    expect(given).toEqual(range(10, 50));
    expect(told).toEqual([]);
    expect(fake.starts).toEqual([10]);
    expect(sound.rate).toBe(RATE);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('leaves out a packet that will not decode and the two a new start needs, and goes on behind them', async () => {
    const fake = track({ bad: new Set([100]) });
    const { given, told } = await read(fake);
    // The decoder is started again where it stopped, which fails at once, then three packets on:
    // one for it to get going on, and that one must not be the damaged one.
    expect(given).toEqual([...range(0, 100), ...range(103, 400)]);
    expect(told).toEqual(['stretch from 100: EncodingError: Packet 100 is damaged.']);
    expect(fake.starts).toEqual([0, 100, 103]);
  });

  it('loses with a failing decoder what it had decoded and not handed over, and no more than that', async () => {
    const fake = track({ bad: new Set([100]), ahead: 4 });
    const { given, told } = await read(fake);
    // Started again behind the last buffer it got; the four that were on their way are lost each time.
    expect(fake.starts).toEqual([0, 96, 99, 102]);
    expect(given).toEqual([...range(0, 96), ...range(102, 400)]);
    expect(told).toEqual(['stretch from 96: EncodingError: Packet 100 is damaged.']);
  });

  it('steps twice as far each time over a longer stretch of damage', async () => {
    const fake = track({ bad: new Set(range(100, 130)) });
    const { given, told } = await read(fake);
    expect(fake.starts).toEqual([0, 100, 103, 106, 112, 124, 148]);
    expect(given).toEqual([...range(0, 100), ...range(148, 400)]);
    expect(told).toEqual(['stretch from 100: EncodingError: Packet 100 is damaged.']);
  });

  it('reports each stretch of a file that is damaged in several places', async () => {
    const fake = track({ bad: new Set([50, 300]) });
    const { given, told } = await read(fake);
    expect(given).toEqual([...range(0, 50), ...range(53, 300), ...range(303, 400)]);
    expect(told.map((t) => t.split(':')[0])).toEqual(['stretch from 50', 'stretch from 300']);
  });

  it('gives up on a decoder that fails wherever it is started, after a bounded number of starts', async () => {
    const fake = track({ packets: 100_000, bad: new Set(range(0, 100_000)) });
    const { given, told } = await read(fake);
    expect(given).toEqual([]);
    expect(told).toEqual(['all from 0: EncodingError: Packet 0 is damaged.']);
    expect(fake.starts).toHaveLength(11);
    // And one that fails for good part-way through: what came before is given.
    const half = track({ packets: 100_000, bad: new Set(range(200, 100_000)) });
    const second = await read(half);
    expect(second.given).toEqual(range(0, 200));
    expect(second.told).toEqual(['rest from 200: EncodingError: Packet 200 is damaged.']);
    expect(half.starts).toHaveLength(12);
  });

  it('does not start beyond the end of what was asked for', async () => {
    const fake = track({ bad: new Set(range(0, 400)) });
    const { given, told } = await read(fake, 0, 20 * PACKET);
    expect(given).toEqual([]);
    expect(told).toEqual(['all from 0: EncodingError: Packet 0 is damaged.']);
    // Then a good three packets on (a packet is taken to be 25 ms long until one has been
    // decoded), and twice and four times as far; the next start would be at packet 25.
    expect(fake.starts).toEqual([0, 3, 6, 13]);
  });

  it('takes a failure behind the last packet for what it is: nothing is missing', async () => {
    // A decoder that fails as it is closed, having given everything. Started again, it has nothing more.
    const fake = track({ packets: 50 });
    const sound = new Sound('file', fake as unknown as InputAudioTrack);
    let starts = 0;
    const sink = {
      async *buffers(from?: number) {
        const first = starts++ === 0;
        yield* decode(fake, fake.bad, from);
        if (first) throw new DOMException('The decoder could not be flushed.', 'EncodingError');
      },
    };
    (sound as unknown as { sink: unknown }).sink = sink;
    const given: number[] = [];
    const told: string[] = [];
    for await (const wb of sound.buffers(undefined, undefined, (t) => told.push(t.lost)))
      given.push(Math.round(wb.timestamp / PACKET));
    expect(given).toEqual(range(0, 50));
    expect(told).toEqual([]);
    expect(starts).toBe(2);
  });

  it('asks the browser’s own decoder when the other gives nothing at all, and stays with it for the file', async () => {
    const fake = track({ bad: new Set(range(0, 400)), other: new Set() });
    const first = await read(fake, 20 * PACKET, 60 * PACKET);
    expect(first.given).toEqual(range(20, 60));
    expect(first.told).toEqual([]);
    expect(fake.starts).toEqual([20]);
    expect(fake.otherStarts).toEqual([20]);
    // Said once, with what the WebCodecs decoder said.
    const lines = vi.mocked(console.warn).mock.calls.map((call) => String(call[0]));
    expect(lines.filter((line) => line.includes('browser’s own decoder'))).toEqual([
      '[audio] file: the WebCodecs decoder failed (EncodingError: Packet 19 is damaged.); its sound is decoded by the browser’s own decoder instead',
    ]);
    // The next read of the file, by whoever, does not try the decoder that failed.
    const again = await read(fake, 100 * PACKET, 110 * PACKET);
    expect(again.given).toEqual(range(100, 110));
    expect(fake.starts).toEqual([20]);
    expect(
      vi.mocked(console.warn).mock.calls.filter((call) => String(call[0]).includes('own decoder')),
    ).toHaveLength(1);
    // Until the file changes.
    forgetSound('file');
    await read(fake, 0, 10 * PACKET);
    expect(fake.starts).toEqual([20, 0]);
  });

  it('lets a read begun before the file changed learn nothing for the file as it is now', async () => {
    const fake = track({ bad: new Set(range(0, 400)), other: new Set() });
    const sound = new Sound('file', fake as unknown as InputAudioTrack);
    const old = sound.buffers(0, 60 * PACKET, () => {});
    // On the browser's own decoder from its first buffer.
    await old.next();
    expect(fake.otherStarts).toEqual([0]);
    // The file is read anew (it was replaced, or its decoder works again) while a voice that is
    // stopping takes one more buffer from the read it had.
    forgetSound('file');
    fake.bad.clear();
    await old.next();
    await old.return(undefined);
    const fresh = await read(fake, 100 * PACKET, 110 * PACKET);
    expect(fresh.given).toEqual(range(100, 110));
    // The new read asks the WebCodecs decoder first, and the console was told once.
    expect(fake.starts).toEqual([0, 100]);
    expect(
      vi.mocked(console.warn).mock.calls.filter((call) => String(call[0]).includes('own decoder')),
    ).toHaveLength(1);
  });

  it('takes sound that begins later than what was asked for as that, not as a hole', async () => {
    // Asked from five packets before the track's first: the decoder that takes over begins where
    // the other failed, and what it gives first is the first there is.
    const fake = track({ bad: new Set(range(0, 400)), other: new Set() });
    const { given, told } = await read(fake, -5 * PACKET, 40 * PACKET);
    expect(given).toEqual(range(0, 40));
    expect(told).toEqual([]);
  });

  it('goes on with the decoder it has when the browser’s own gives nothing either', async () => {
    const fake = track({ bad: new Set([0, 1]), other: new Set(range(0, 400)) });
    const { given, told } = await read(fake);
    expect(fake.otherStarts).toEqual([0]);
    // From where it would have gone on without the other: three packets on, as for one bad packet.
    expect(fake.starts).toEqual([0, 3]);
    expect(given).toEqual(range(3, 400));
    expect(told).toEqual(['stretch from 0: EncodingError: Packet 0 is damaged.']);
    // And when neither gives anything, the sound is missing, after as many starts of the WebCodecs
    // decoder as without the other.
    const dead = track({
      packets: 100_000,
      bad: new Set(range(0, 100_000)),
      other: new Set(range(0, 100_000)),
    });
    const none = await read(dead);
    expect(none.told).toEqual(['all from 0: EncodingError: Packet 0 is damaged.']);
    expect(dead.starts).toHaveLength(11);
    expect(dead.otherStarts).toHaveLength(1);
  });

  it('asks the browser’s own decoder before giving up on one that stopped for good part-way through', async () => {
    const fake = track({ packets: 100_000, bad: new Set(range(200, 100_000)), other: new Set() });
    fake.packets = 2000;
    const { given, told } = await read(fake);
    expect(given).toEqual(range(0, 2000));
    expect(told).toEqual([]);
    expect(fake.otherStarts).toEqual([200]);
  });

  it('leaves out what the browser’s own decoder cannot decode either, once it has taken over', async () => {
    const fake = track({ bad: new Set(range(0, 400)), other: new Set([150]) });
    const { given, told } = await read(fake);
    // Its stretches begin three packets before what is wanted of them.
    expect(given.slice(0, 150)).toEqual(range(0, 150));
    expect(given.at(-1)).toBe(399);
    expect(given).not.toContain(150);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatch(/^stretch from 150: /);
  });

  it('has given nothing of a file when its decoder gives what lies in front of the sound and fails on the sound itself', async () => {
    // Two packets of priming, then the sound, of which the WebCodecs decoder decodes nothing.
    const fake = track({ origin: 2, bad: new Set(range(2, 400)), other: new Set() });
    const { given, told } = await read(fake);
    // The browser's own decoder is asked at once, and takes over where the other stopped.
    expect(given).toEqual(range(0, 400));
    expect(told).toEqual([]);
    expect(fake.starts).toEqual([0]);
    expect(fake.otherStarts).toEqual([2]);
    // With no other decoder: nothing of the file, after as many starts as for a decoder that
    // gives nothing at all; the priming it gave is all there is.
    forgetSound('file');
    const dead = track({ origin: 2, bad: new Set(range(2, 400)) });
    const none = await read(dead);
    expect(none.given).toEqual([0, 1]);
    expect(none.told).toEqual(['all from 2: EncodingError: Packet 2 is damaged.']);
    expect(dead.starts).toHaveLength(12);
    // So is the packet that begins the sound, which a decoder needs to get going on.
    forgetSound('file');
    const first = await read(track({ origin: 2, bad: new Set(range(3, 400)) }));
    expect(first.given).toEqual([0, 1, 2]);
    expect(first.told).toEqual(['all from 3: EncodingError: Packet 3 is damaged.']);
    // One packet behind it is sound, which then stops.
    forgetSound('file');
    const second = await read(track({ origin: 2, bad: new Set(range(4, 400)) }));
    expect(second.given).toEqual([0, 1, 2, 3]);
    expect(second.told).toEqual(['rest from 4: EncodingError: Packet 4 is damaged.']);
  });

  it('asks the browser’s own decoder for the rest of what was asked for once the other will give no more of it', async () => {
    // A short read, over before the WebCodecs decoder has used up its starts.
    const fake = track({ bad: new Set(range(200, 400)), other: new Set() });
    const { given, told } = await read(fake, 0, 260 * PACKET);
    expect(given).toEqual(range(0, 260));
    expect(told).toEqual([]);
    expect(fake.starts).toEqual([0, 200, 203, 206, 212, 224, 248]);
    expect(fake.otherStarts).toEqual([200]);
    // Without one, the rest of what was asked for is a stretch the read is without.
    forgetSound('file');
    const alone = track({ bad: new Set(range(200, 400)) });
    const without = await read(alone, 0, 260 * PACKET);
    expect(without.given).toEqual(range(0, 200));
    expect(without.told).toEqual(['stretch from 200: EncodingError: Packet 200 is damaged.']);
  });

  it('says of a file that was cut off that the rest is not in it, whoever asks for it', async () => {
    // A hundred packets are in the file, which is known, and four hundred are asked for.
    const fake = track({ packets: 100 });
    const ends = 100 * PACKET;
    const reads = async (from?: number, to?: number) => {
      const sound = new Sound('file', fake as unknown as InputAudioTrack, undefined, ends);
      const told: SoundTrouble[] = [];
      let given = 0;
      for await (const _ of sound.buffers(from, to, (t) => told.push(t))) given++;
      return { given, told };
    };
    const cut = [{ lost: 'rest', from: ends, cause: '', cut: true }];
    expect(await reads()).toEqual({ given: 100, told: cut });
    expect(await reads(50 * PACKET, 400 * PACKET)).toEqual({ given: 50, told: cut });
    expect(fake.starts).toEqual([0, 50]);
    // Behind the end nothing is looked for: the search would begin at the front of the file.
    expect(await reads(200 * PACKET, 300 * PACKET)).toEqual({ given: 0, told: cut });
    expect(fake.starts).toEqual([0, 50]);
    // What is there is whole, and an end that is missed by a hair is not worth a word.
    expect(await reads(0, 90 * PACKET)).toMatchObject({ told: [] });
    expect(await reads(0, 105 * PACKET)).toMatchObject({ told: [] });
  });

  describe('in a file with a gap in it', () => {
    /** Which packets a read gives, once each was seen to be at the time the file has for it. */
    async function placed(fake: Fake, from?: number, to?: number) {
      const sound = new Sound('file', fake as unknown as InputAudioTrack);
      const given: number[] = [];
      for await (const wb of sound.buffers(from, to, () => {})) {
        const { packet } = wb.buffer as unknown as { packet: number };
        expect(wb.timestamp, `packet ${packet}`).toBeCloseTo(placeOf(fake, packet) * PACKET, 4);
        given.push(packet);
      }
      return given;
    }

    it('puts what lies behind it where the file has it, for a decoder that only counts as for one that does not', async () => {
      for (const counts of [true, false]) {
        const fake = track({ gaps: [[100, 30]], counts });
        expect(await placed(fake)).toEqual(range(0, 400));
        // As far as it was asked for: up to the packet at that time, of which there are fewer.
        expect(await placed(fake, 0, 200 * PACKET)).toEqual(range(0, 170));
      }
    });

    it.each([80, 98, 99, 100, 115, 129, 130, 131, 132, 200])(
      'gives what there is from packet %i of the time on, in and around the gap',
      async (at) => {
        for (const counts of [true, false]) {
          const fake = track({ gaps: [[100, 30]], counts });
          const first = at < 100 ? at : Math.max(100, at - 30);
          expect(await placed(fake, at * PACKET, 260 * PACKET)).toEqual(range(first, 230));
          expect(fake.starts).toHaveLength(1);
        }
      },
    );

    it('leaves alone what is only a packet that came a little late', async () => {
      const late = track({ gaps: [[100, 1]] });
      const times: number[] = [];
      const sound = new Sound('file', late as unknown as InputAudioTrack);
      for await (const wb of sound.buffers(undefined, undefined, () => {})) times.push(wb.timestamp / PACKET);
      expect(times.map((t) => Math.round(t))).toEqual(range(0, 400));
    });

    it('does not let one lost packet after the other add up', async () => {
      const lost = range(1, 20).map((n): [number, number] => [n * 20, 1]);
      const fake = track({ gaps: lost });
      const sound = new Sound('file', fake as unknown as InputAudioTrack);
      let last = -Infinity;
      for await (const wb of sound.buffers(undefined, undefined, () => {})) {
        const { packet } = wb.buffer as unknown as { packet: number };
        // Never as much early as anybody would see, and never one over the other.
        const early = placeOf(fake, packet) - wb.timestamp / PACKET;
        expect(early, `packet ${packet}`).toBeGreaterThan(-0.01);
        expect(early * PACKET, `packet ${packet}`).toBeLessThan(0.04);
        expect(wb.timestamp).toBeGreaterThan(last + PACKET * 0.99);
        last = wb.timestamp;
      }
    });

    it('goes on behind damage on either side of it', async () => {
      const fake = track({ gaps: [[100, 30]], bad: new Set([98, 200]) });
      const given = await placed(fake);
      // A new start steps on in time, so in the gap a few of them come to nothing.
      const back = given[98];
      expect(back).toBeLessThan(120);
      expect(given).toEqual([...range(0, 98), ...range(back, 200), ...range(203, 400)]);
    });
  });

  it('lets the end of the file itself through', async () => {
    const fake = track();
    const sound = new Sound('file', fake as unknown as InputAudioTrack);
    const gone = Object.assign(new Error('Input has been disposed.'), { name: 'InputDisposedError' });
    const sink = {
      buffers: () =>
        (async function* () {
          yield buffer(0, 0);
          throw gone;
        })(),
    };
    (sound as unknown as { sink: unknown }).sink = sink;
    const given: number[] = [];
    await expect(
      (async () => {
        for await (const wb of sound.buffers(0, undefined, () => {})) given.push(wb.timestamp);
      })(),
    ).rejects.toBe(gone);
    expect(given).toEqual([0]);
  });
});
