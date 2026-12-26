/**
 * Files that were cut off: a copy that broke off half way, a download that did not finish, a card
 * pulled out too early. Where a file has its index in front, as a film from most cameras and
 * programs does after it was prepared for the web, it still opens and claims its full length. The
 * packets the index lists behind the cut are simply not there, and whatever reads them gets nothing,
 * without an error.
 */
import {
  EncodedPacketSink,
  FlacInputFormat,
  IsobmffInputFormat,
  MatroskaInputFormat,
  WaveInputFormat,
  type Input,
  type InputAudioTrack,
  type InputTrack,
  type InputVideoTrack,
} from 'mediabunny';

/**
 * Seconds: a file that is without less than this at its end is taken for whole. Nobody sees or hears
 * it, and an index can be off by a packet or two.
 */
export const CUT_SHORT = 0.25;

/** The end is found to within this many seconds, which is less than the frames of any film are apart. */
const CLOSE_ENOUGH = 0.004;

/**
 * Whether the file has an index that lists packets it may not have. Of the others, the packets that
 * are there are all that anything is known of, and to look for the last can mean reading them all.
 */
const isIndexed = async (track: InputTrack): Promise<boolean> =>
  (await track.input.getFormat()) instanceof IsobmffInputFormat;

/**
 * Where the packets of a track that are in the file end, in its timestamps (seconds), or null when
 * all of them are there. Costs one packet's read for a file that is whole.
 */
export async function endOfCut(track: InputTrack): Promise<number | null> {
  if (!(await isIndexed(track))) return null;
  const packets = new EncodedPacketSink(track);
  const last = await packets.getPacket(Infinity, { metadataOnly: true });
  if (!last || (await packets.getPacket(Infinity))) return null;
  // Tracks lie in a file side by side, piece by piece, so what is there is what comes first.
  let there = await packets.getFirstPacket();
  if (!there) return (await packets.getFirstPacket({ metadataOnly: true }))?.timestamp ?? 0;
  let gone = last.timestamp;
  while (gone - there.timestamp > CLOSE_ENOUGH) {
    const middle: number = (there.timestamp + gone) / 2;
    const packet = await packets.getPacket(middle);
    if (packet && packet.timestamp > there.timestamp) there = packet;
    // The one there is lasts beyond the middle: the next begins behind it, and is looked for there.
    else if (packet) {
      const next = await packets.getNextPacket(there);
      if (!next || next.timestamp <= there.timestamp) break;
      there = next;
    } else gone = middle;
  }
  const end = there.timestamp + there.duration;
  return last.timestamp + last.duration - end > CUT_SHORT ? end : null;
}

/** The timestamp of the last packet a track has by its index, whether it is in the file or not. Null where there is no index. */
export async function lastByIndex(track: InputTrack): Promise<number | null> {
  if (!(await isIndexed(track))) return null;
  const last = await new EncodedPacketSink(track).getPacket(Infinity, { metadataOnly: true });
  return last?.timestamp ?? null;
}

/** How long a film or a sound is, and where it ends when it was cut off: see `Asset.videoEnds`. */
export interface Extent {
  /** Seconds. Of a file that was cut off, what it says it lasts. */
  duration: number;
  videoEnds: number | null;
  audioEnds: number | null;
}

/** Tracks that end this many seconds apart at most were cut at one place: they lie in a file in pieces, by turns. */
const BY_TURNS = 1.5;

/** The extent of a file that is being imported, whose time zero is `origin` in its timestamps. */
export async function extentOf(
  file: Blob,
  input: Input,
  video: InputVideoTrack | null,
  audio: InputAudioTrack | null,
  origin: number,
): Promise<Extent> {
  const since = (at: number): number => Math.max(0, at - origin);
  // The timestamp at which the last track ends, by the index where there is one.
  const duration = since(await input.computeDuration());
  const listed = async (track: InputTrack | null) => {
    const at = track && (await endOfCut(track).catch(() => null));
    return at === null ? null : since(at);
  };
  const [videoEnds, audioEnds] = [await listed(video), await listed(audio)];
  if (videoEnds !== null || audioEnds !== null) return { duration, videoEnds, audioEnds };

  // Without an index a file has the packets it has, but it can say how long it is or how large.
  const claimed = await lengthClaimed(file, input, duration, origin).catch(() => null);
  if (claimed === null || claimed - duration <= CUT_SHORT) return { duration, videoEnds, audioEnds };
  // One that had ended long before that was as long as it was to be.
  const ends = async (track: InputTrack | null) => {
    const at = track && since(await track.computeDuration());
    return at !== null && at > duration - BY_TURNS ? at : null;
  };
  return { duration: claimed, videoEnds: await ends(video), audioEnds: await ends(audio) };
}

/**
 * How long a file is that has no index and says that there should be more of it, in seconds, or null
 * for one that does not. Only what a file is bound to have right is taken for its word: a player
 * that shows the length of an MP3 has it from a note that many programs leave as it was when they
 * shorten the file.
 */
async function lengthClaimed(
  file: Blob,
  input: Input,
  duration: number,
  origin: number,
): Promise<number | null> {
  const format = await input.getFormat();
  if (format instanceof MatroskaInputFormat) {
    if (!((await segmentEnd(file)) > file.size)) return null;
    const said = await input.getDurationFromMetadata();
    return said === null ? null : said - origin;
  }
  if (format instanceof FlacInputFormat) return input.getDurationFromMetadata();
  if (format instanceof WaveInputFormat) {
    const said = new DataView(await file.slice(4, 8).arrayBuffer()).getUint32(0, true);
    // One that was written as it was recorded, by a program that could not go back, says nothing of it.
    if (said === 0xffffffff) return null;
    return (duration * (said + 8)) / file.size;
  }
  return null;
}

/** The byte at which the contents of a Matroska or WebM file end by its own account. `NaN` when it does not say. */
async function segmentEnd(file: Blob): Promise<number> {
  const head = new DataView(await file.slice(0, 4096).arrayBuffer());
  let pos = 0;
  /** The number at `pos`, whose first byte says by its leading zeros how many bytes it has. */
  const read = (marked: boolean): number => {
    const first = head.getUint8(pos);
    const bytes = Math.clz32(first) - 23;
    let n = marked ? first : first & (0xff >> bytes);
    let open = !marked && n === 0xff >> bytes;
    for (let i = 1; i < bytes; i++) {
      const b = head.getUint8(pos + i);
      n = n * 256 + b;
      open &&= b === 0xff;
    }
    pos += bytes;
    // All ones: it was not known when the file was begun.
    return open ? NaN : n;
  };
  while (pos < head.byteLength) {
    const id = read(true);
    const size = read(false);
    if (id === 0x18538067) return pos + size;
    pos += size;
    if (Number.isNaN(pos)) break;
  }
  return NaN;
}

/**
 * Whether a file of the kind that has an index (MP4, QuickTime) has none. It is written last, so what
 * was cut off, or was being recorded when the camera lost its power, is without.
 */
export async function lacksIndex(file: Blob): Promise<boolean> {
  let pos = 0;
  for (let boxes = 0; pos + 8 <= file.size && boxes < 64; boxes++) {
    const head = new DataView(await file.slice(pos, pos + 16).arrayBuffer());
    const type = String.fromCharCode(...[4, 5, 6, 7].map((i) => head.getUint8(i)));
    if (!/^[a-z0-9]{4}$/i.test(type)) return pos > 0;
    if (type === 'moov') return pos + head.getUint32(0) > file.size;
    const size = head.getUint32(0);
    if (size === 0) return true;
    pos += size === 1 && head.byteLength >= 16 ? Number(head.getBigUint64(8)) : Math.max(8, size);
  }
  return pos > 0;
}
