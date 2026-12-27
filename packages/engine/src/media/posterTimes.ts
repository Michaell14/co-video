/** Which picture of a video its poster is made of. */
import { EncodedPacketSink, type InputVideoTrack } from 'mediabunny';

/** How far into a video a key frame for its poster is looked for, in seconds. */
const LOOK_S = 5;

/**
 * The times of the pictures a poster of `video` can be made of, the best first. That is a key frame
 * near one second in, which decodes by itself: in front of it there can be hundreds of pictures up to
 * the key frame before. The first picture of a video is passed over, because it is so often black.
 * Where it is the only key frame for a while, and where the key frame turns out to be damaged, it is
 * the picture a tenth of the way in, one second at most, with all that lead up to it.
 */
export async function posterTimes(video: InputVideoTrack, duration: number): Promise<number[]> {
  const first = await video.getFirstTimestamp();
  const wanted = first + Math.min(1, duration * 0.1);
  const packets = new EncodedPacketSink(video);
  const key = await packets.getKeyPacket(wanted, { metadataOnly: true });
  if (!key) return [wanted];
  if (key.timestamp > first) return [key.timestamp, wanted];
  // Packet by packet, and no further than this: in a file that has no index, the next key frame of a
  // recording that has only one would be looked for to the end of the file.
  const last = first + Math.min(LOOK_S, duration / 2);
  for await (const packet of packets.packets(key, undefined, { metadataOnly: true })) {
    if (packet.timestamp > last) break;
    if (packet.type === 'key' && packet.timestamp > first) return [packet.timestamp, wanted];
  }
  return [wanted];
}
