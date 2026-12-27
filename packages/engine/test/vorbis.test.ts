/**
 * Vorbis sound that is read from part-way in lies where it lies when the file is read from the front
 * (`vorbis.ts`, and `overGaps`, which goes by it on the page and in the worker). The packets are those of
 * real files. The decoder is a stand-in, as Node has none: it starts where Mediabunny starts one, gives
 * nothing for its first packet and counts from the time of that one.
 */
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  ALL_FORMATS,
  BlobSource,
  EncodedPacketSink,
  Input,
  type EncodedPacket,
  type InputAudioTrack,
} from 'mediabunny';
import { overGaps } from '../src/audio/gaps';
import { vorbisFrom } from '../src/audio/vorbis';

/** What one packet gives. `packet` is its number in the file. */
interface Sound {
  timestamp: number;
  duration: number;
  packet: number;
}

/** A file's packets, by number: when each is played by what the file says, and how long it lasts. */
interface Table {
  at: number[];
  lasts: number[];
}

/** Where a decoder is started for sound from `from` on (`mediaSamplesInRange` in Mediabunny's `media-sink.ts`). */
function startOf({ at }: Table, lead: number, from: number): number {
  const last = (time: number): number => at.findLastIndex((t) => t <= time + 1e-9);
  const wanted = last(from);
  return Math.max(0, last((wanted < 0 ? from : at[wanted]) - lead));
}

/** What the decoder gives for the packets of `table`: from the one that `from` lies in, up to `to`. */
async function* decoder(table: Table, lead: number, from = -Infinity, to = Infinity) {
  const start = startOf(table, lead, from);
  let time = table.at[start];
  for (let packet = start + 1; packet < table.at.length && time < to; packet++) {
    const duration = table.lasts[packet];
    if (time + duration > from) yield { timestamp: time, duration, packet };
    time += duration;
  }
}

async function open(name: string) {
  const bytes = await readFile(fileURLToPath(new URL(`../../../e2e/fixtures/${name}`, import.meta.url)));
  const input = new Input({ source: new BlobSource(new Blob([bytes])), formats: ALL_FORMATS });
  const track = (await input.getPrimaryAudioTrack())!;
  const table: Table = { at: [], lasts: [] };
  for await (const packet of new EncodedPacketSink(track).packets()) {
    table.at.push(packet.timestamp);
    table.lasts.push(packet.duration);
  }
  return { track, table, lead: (await track.getPreRollDuration())! };
}

/** The sound of `track` from `from` to `to` as it is played, and what was asked of the decoder. */
async function read(
  { track, table, lead }: { track: InputAudioTrack; table: Table; lead: number },
  from?: number,
  to?: number,
) {
  const asked: [number | undefined, number | undefined][] = [];
  const given: Sound[] = [];
  const dropped: Sound[] = [];
  const decode = (a?: number, b?: number) => {
    asked.push([a, b]);
    return decoder(table, lead, a, b);
  };
  const hands = {
    move: (item: Sound, time: number) => void (item.timestamp = time),
    drop: (item: Sound) => void dropped.push(item),
  };
  for await (const item of overGaps<Sound>(track, decode, from, to, hands)) given.push(item);
  return { asked, given, dropped };
}

describe('Vorbis sound from part-way in', () => {
  it.each([
    // Its packets are long and short in turns: what a decoder starts on depends on the place.
    ['beat-vorbis.ogg', 1e-6],
    // WebM gives the times of its packets in whole milliseconds, for two packets here.
    ['sweep-vorbis.webm', 1e-3],
  ])('is in the place it has from the front: %s', async (name, off) => {
    const file = await open(name);
    const whole = (await read(file)).given;
    expect(whole).toHaveLength(file.table.at.length - 1);
    const placed = new Map(whole.map((s) => [s.packet, s.timestamp]));
    let far = 0;
    for (let from = 0.01; from < 5; from += 0.0371) {
      const to = from + 0.3;
      const { given } = await read(file, from, to);
      for (const s of given) {
        expect(Math.abs(s.timestamp - placed.get(s.packet)!), `${s.packet} from ${from}`).toBeLessThan(off);
        far = Math.max(far, Math.abs(s.timestamp - placed.get(s.packet)!));
      }
      // All of the stretch, and nothing in front of it. Behind it may lie what a rounded time lets in.
      const wanted = whole.filter((s) => s.timestamp + s.duration > from + off && s.timestamp < to - off);
      expect(given.map((s) => s.packet)).toEqual(expect.arrayContaining(wanted.map((s) => s.packet)));
      expect(given[0].timestamp + given[0].duration).toBeGreaterThan(from);
      expect(given.length - wanted.length).toBeLessThanOrEqual(2);
      // Without all this it is early by up to a packet.
      const plain: Sound[] = [];
      for await (const s of decoder(file.table, file.lead, from, to)) plain.push(s);
      expect(placed.get(plain[0].packet)! - plain[0].timestamp).toBeGreaterThan(-1e-3);
    }
    expect(far).toBeLessThan(off);
  });

  it('asks as it was asked for the sound of another codec, and from the front', async () => {
    const opus = await open('tone.ogg');
    const { asked, dropped } = await read(opus, 1.2, 1.7);
    expect(asked).toEqual([[1.2, 1.7]]);
    expect(dropped).toEqual([]);
    const vorbis = await open('beat-vorbis.ogg');
    expect((await read(vorbis, 0, 1)).asked).toEqual([[0, 1]]);
    expect((await read(vorbis, undefined, 1)).asked).toEqual([[undefined, 1]]);
  });

  it('is found for any order of long and short packets', async () => {
    let seed = 7;
    const chance = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
    let moved = 0;
    for (let round = 0; round < 300; round++) {
      // A packet lasts a quarter of its own block and a quarter of the one before it.
      const blocks = Array.from({ length: 40 }, () => (chance() < 0.4 ? 256 : 2048));
      const lasts = blocks.map((b, i) => (b + (blocks[i - 1] ?? b)) / 4 / 44100);
      const at = lasts.map((_, i) => lasts.slice(0, i).reduce((a, b) => a + b, 0));
      const lead = chance() < 0.5 ? 0 : 2048 / 44100;
      const packet = (i: number): EncodedPacket | null =>
        i in at ? ({ timestamp: at[i], duration: lasts[i], i } as unknown as EncodedPacket) : null;
      const last = (time: number): number => at.findLastIndex((t) => t <= time + 1e-9);
      const sink = {
        getFirstPacket: async () => packet(0),
        getNextPacket: async (p: EncodedPacket & { i?: number }) => packet(p.i! + 1),
        getPacket: async (time: number) => packet(last(time)),
        getKeyPacket: async (time: number) => packet(last(time)),
      } as unknown as EncodedPacketSink;
      const track = {
        getCodec: async () => 'vorbis',
        getPreRollDuration: async () => lead,
      } as unknown as InputAudioTrack;
      const from = chance() * at.at(-1)!;
      const found = await vorbisFrom(track, sink, from);
      const { ask, early } = found ?? { ask: from, early: 0 };
      if (found) moved++;
      const start = startOf({ at, lasts }, lead, ask);
      // From the front, each packet but the first is heard this long before the file's own time for it.
      expect(early).toBeCloseTo(lasts[start] - lasts[0], 9);
      // The first that the decoder gives begins where the sound that is wanted begins, or before it.
      expect(at[start] + early).toBeLessThanOrEqual(from + 1e-9 + (start ? 0 : lasts[0]));
      expect(ask).toBeLessThanOrEqual(from - early + 1e-9);
    }
    expect(moved).toBeGreaterThan(100);
  });
});
