import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FIXTURES } from './helpers';

const ENGINE = join(dirname(fileURLToPath(import.meta.url)), '../packages/engine/package.json');

/** The demuxer the engine reads files with. Only the engine has it as a dependency. */
const demuxer = (): typeof import('../packages/engine/node_modules/mediabunny') =>
  createRequire(ENGINE)('mediabunny');

export interface Packet {
  part: 'video' | 'audio';
  /** Seconds. */
  at: number;
  key: boolean;
  /** Where its bytes lie in the file. */
  offset: number;
  size: number;
}

/** The packets of a media file in the order they lie in it. */
export async function packetsOf(file: Buffer): Promise<Packet[]> {
  const { ALL_FORMATS, BufferSource, EncodedPacketSink, Input } = demuxer();
  const input = new Input({ formats: ALL_FORMATS, source: new BufferSource(file) });
  const found: Packet[] = [];
  for (const track of await input.getTracks()) {
    let from = 0;
    for await (const packet of new EncodedPacketSink(track).packets()) {
      const offset = file.indexOf(packet.data, from);
      if (offset < 0) throw new Error('A packet does not lie in the file as it was read.');
      from = offset + 1;
      const { timestamp: at, type } = packet;
      found.push({
        part: track.type as Packet['part'],
        at,
        key: type === 'key',
        offset,
        size: packet.data.length,
      });
    }
  }
  input.dispose();
  return found.sort((a, b) => a.offset - b.offset);
}

/** A copy of a fixture whose packets of `part` between two times (seconds) hold nothing but zeros, as after a bad sector. */
export async function damaged(
  name: string,
  spans: [number, number][],
  part: Packet['part'] | 'both' = 'video',
): Promise<Buffer> {
  const file = Buffer.from(readFileSync(join(FIXTURES, name)));
  for (const p of await packetsOf(file)) {
    if (part !== 'both' && p.part !== part) continue;
    if (spans.some(([from, to]) => p.at >= from - 1e-6 && p.at < to - 1e-6))
      file.fill(0, p.offset, p.offset + p.size);
  }
  return file;
}

/**
 * A copy of a WebM fixture in which not a picture is damaged but the file around it: what stands in front
 * of the picture at `at` (seconds) now says that it is a number, and one longer than there can be.
 */
export async function unreadable(name: string, at: number): Promise<Buffer> {
  const file = Buffer.from(readFileSync(join(FIXTURES, name)));
  const { offset } = (await packetsOf(file)).find((p) => p.part === 'video' && p.at >= at - 1e-3)!;
  const block = file.lastIndexOf(0xa3, offset);
  if (offset - block > 8) throw new Error('The picture does not lie in a block of its own.');
  file.set([0xe7, 0xc2], block);
  return file;
}

type EncodedPacket = import('../packages/engine/node_modules/mediabunny').EncodedPacket;

/**
 * A WebM fixture written anew with other packets: `instead` is given each of them, and says what is to
 * lie in its place. Nothing is decoded or encoded for it.
 */
export async function rewritten(
  name: string,
  instead: (packet: EncodedPacket, part: Packet['part']) => EncodedPacket[],
): Promise<Buffer> {
  const {
    ALL_FORMATS,
    BufferSource,
    BufferTarget,
    EncodedAudioPacketSource,
    EncodedPacketSink,
    EncodedVideoPacketSource,
    Input,
    Output,
    WebMOutputFormat,
  } = demuxer();
  const input = new Input({
    formats: ALL_FORMATS,
    source: new BufferSource(readFileSync(join(FIXTURES, name))),
  });
  const output = new Output({ format: new WebMOutputFormat(), target: new BufferTarget() });
  const video = (await input.getPrimaryVideoTrack())!;
  const audio = (await input.getPrimaryAudioTrack())!;
  const picture = new EncodedVideoPacketSource('vp9');
  const sound = new EncodedAudioPacketSource('opus');
  output.addVideoTrack(picture);
  output.addAudioTrack(sound);
  await output.start();
  const all: { at: number; add: () => Promise<void> }[] = [];
  const videoConfig = { decoderConfig: (await video.getDecoderConfig())! };
  for await (const packet of new EncodedPacketSink(video).packets())
    for (const p of instead(packet, 'video'))
      all.push({ at: p.timestamp, add: () => picture.add(p, videoConfig) });
  const audioConfig = { decoderConfig: (await audio.getDecoderConfig())! };
  for await (const packet of new EncodedPacketSink(audio).packets())
    for (const p of instead(packet, 'audio'))
      all.push({ at: p.timestamp, add: () => sound.add(p, audioConfig) });
  // In the order of their times, and those of one time as they were given.
  for (const { add } of all.sort((a, b) => a.at - b.at)) await add();
  picture.close();
  sound.close();
  await output.finalize();
  input.dispose();
  return Buffer.from(output.target.buffer!);
}

/** A packet of VP9 whose picture is not to be shown, only kept for others to build on. */
export function unshown(packet: EncodedPacket): EncodedPacket {
  const data = packet.data.slice();
  data[0] &= ~0x02;
  return packet.clone({ data });
}
