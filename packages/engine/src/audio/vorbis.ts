/**
 * Vorbis sound in its place when a file is read from part-way in.
 *
 * What a packet of Vorbis holds is heard only together with the packet before it, so a decoder gives
 * nothing for the first one it is handed. Its first sound is given the time of that packet all the
 * same, and all it gives is early by what the packet lasts. That is so from the front of the file as
 * well, where the first packet is a short one, and this is where the sound of the file is taken to
 * be: that is how it plays when nobody has cut it. A read from further on is put in the same place.
 * Left alone, a song that is split would jump ahead by 20 ms behind the cut.
 *
 * Should mediabunny come to do this by itself, it would be done twice, and `e2e/engine-media.spec.ts`
 * says so.
 */
import type { EncodedPacket, EncodedPacketSink, InputAudioTrack } from 'mediabunny';

const TIMES = { metadataOnly: true } as const;

/** Packets lie one of two lengths apart: it takes one look more to come to one that is long enough. */
const MOST_LOOKS = 4;

/**
 * What to ask a sink for that is to give the sound of `track` from the second `from` on: from where it
 * has to be asked (`ask`), and by how much what it gives is then early (`early`). Null for sound that is
 * in its place.
 */
export async function vorbisFrom(
  track: InputAudioTrack,
  sink: EncodedPacketSink,
  from: number,
): Promise<{ ask: number; early: number } | null> {
  if ((await track.getCodec()) !== 'vorbis') return null;
  const first = await sink.getFirstPacket(TIMES);
  if (!first) return null;
  const lead = (await track.getPreRollDuration()) ?? 0;
  /** Until the packet behind it. What one says of its own length may be rounded otherwise. */
  const lasts = async (packet: EncodedPacket): Promise<number> => {
    const next = await sink.getNextPacket(packet, TIMES);
    return next ? next.timestamp - packet.timestamp : packet.duration;
  };
  const base = await lasts(first);
  /** By how much sound is early that is asked for from `at` on: the decoder is started where mediabunny starts it. */
  const earlyFrom = async (at: number): Promise<number> => {
    const wanted = await sink.getPacket(at, TIMES);
    const begun = await sink.getKeyPacket((wanted?.timestamp ?? at) - lead, TIMES);
    return begun ? (await lasts(begun)) - base : 0;
  };
  let ask = from;
  let early = await earlyFrom(ask);
  // Asked for that much sooner, the decoder can be started on another packet.
  for (let looks = 0; ask > from - early && looks < MOST_LOOKS; looks++) {
    ask = from - early;
    early = await earlyFrom(ask);
  }
  return early || ask !== from ? { ask, early } : null;
}
