/**
 * Sound in its place behind a gap in the file.
 *
 * The packets of a sound mostly follow one another without a break, but not always: a recorder
 * leaves out a silence or loses its breath, and of a damaged file some packets cannot be found any
 * more. The packets behind such a gap say when they are played. Chromium's `AudioDecoder` does not
 * listen: it takes the time of its first packet, and counts samples from there on. Everything
 * behind a gap of a second then comes a second early, to the end of the file, and a voice is out of
 * step with its picture for good.
 *
 * So what comes out of the decoder is held against the packets it comes from, and moved to where they
 * say. A decoder that gives the right times itself is left alone. Vorbis is out of place in its own way
 * as soon as it is not read from the front, and is put right here too (see `vorbis.ts`).
 */
import { EncodedPacketSink, type EncodedPacket, type InputAudioTrack } from 'mediabunny';
import { vorbisFrom } from './vorbis';

/**
 * As long as sound is out of step with its file by less than this (seconds), it is let be: times in a
 * file are rounded, and a recorder takes them from a clock that is not that of its samples. Nobody
 * sees that much on a picture.
 */
const GAP = 0.04;

/**
 * Where this much of a packet is missing between two, one was lost. Single ones are short, but they add
 * up, and the place to make good for all so far is where the sound is broken anyway.
 */
const LOST = 0.75;

/** Gaps in a row that are gone back over: where a recorder leaves out silence there is a packet now and then. */
const MOST_LOOKS = 64;

const TIMES = { metadataOnly: true } as const;

/** Buffers of sound as a decoder gives them. */
interface Timed {
  readonly timestamp: number;
  readonly duration: number;
}

/**
 * Where to have a read begin that is to have the sound from `from` on. A decoder is given a few packets
 * more, in front of the first that is wanted, to get going on, and it counts from the first of all. When
 * there is a gap among those, or `from` lies in one, the read has to begin in front of the gap: only
 * there are the decoder's times those of the file.
 */
async function inFrontOfGaps(track: InputAudioTrack, sink: EncodedPacketSink, from: number): Promise<number> {
  const lead = (await track.getPreRollDuration()) ?? 0;
  let start = from;
  for (let looks = 0; looks < MOST_LOOKS; looks++) {
    const wanted = await sink.getPacket(start, TIMES);
    const first = wanted && (await sink.getPacket(wanted.timestamp - lead, TIMES));
    if (!wanted) return start;
    const packets: EncodedPacket[] = [];
    for await (const packet of sink.packets(first ?? wanted, undefined, TIMES)) {
      packets.push(packet);
      if (packet.timestamp > wanted.timestamp) break;
    }
    const apart = packets.slice(1).map((p, i) => p.timestamp - packets[i].timestamp);
    // How long a packet lasts. What one says of itself may be the time until the next.
    const lasts = Math.min(...apart, ...packets.map((p) => p.duration).filter((d) => d > 0));
    const gap = apart.findIndex((d, i) => d - lasts >= GAP && packets[i].timestamp < start);
    if (gap < 0) return start;
    start = packets[gap].timestamp;
  }
  return start;
}

/**
 * The buffers `read(from, to)` gives for the track, each at the time its packet has in the file: `move`
 * puts one there, and `drop` is given those that are of no use.
 */
export async function* overGaps<T extends Timed>(
  track: InputAudioTrack,
  read: (from?: number, to?: number) => AsyncIterable<T>,
  from: number | undefined,
  to: number | undefined,
  { move, drop }: { move: (item: T, to: number) => void; drop: (item: T) => void },
): AsyncGenerator<T, void, unknown> {
  const sink = new EncodedPacketSink(track);
  const clear = from === undefined ? from : await inFrontOfGaps(track, sink, from);
  const late = clear === undefined ? null : await vorbisFrom(track, sink, clear);
  const start = late?.ask ?? clear;
  let packets: AsyncGenerator<EncodedPacket, void, unknown> | null = null;
  /** The packet that was given last and the one behind it, by their times. */
  let last = -Infinity;
  let next = -Infinity;
  /** Where what was given last ends, how long it was, and by how much the decoder's times are off. */
  let end = -Infinity;
  let lasted = 0;
  let by = late?.early ?? 0;
  /** By how much what is given is early still. */
  let early = 0;
  try {
    for await (const item of read(start, to === undefined ? to : to - by)) {
      const { duration } = item;
      let at = item.timestamp + by;
      if (!packets) {
        const first = await sink.getPacket(at + duration / 2, TIMES);
        packets = sink.packets(first ?? undefined, undefined, TIMES);
      } else {
        while (next < end + early - lasted / 2) {
          last = next;
          next = (await packets.next()).value?.timestamp ?? Infinity;
        }
        // Not where it is there already: some decoders give the times of the packets themselves.
        const lost = next < Infinity && next - last - lasted >= Math.min(GAP, LOST * lasted);
        if (lost) early = Math.max(0, next - at);
        if (early >= GAP) {
          const rate = await track.getSampleRate();
          by += Math.round(early * rate) / rate;
          at = item.timestamp + by;
          early = 0;
        }
      }
      end = at + duration;
      lasted = duration;
      if (to !== undefined && at >= to) {
        drop(item);
        return;
      }
      if ((late || start !== from) && end <= from!) {
        drop(item);
        continue;
      }
      if (by) move(item, at);
      yield item;
    }
  } finally {
    await packets?.return();
  }
}
