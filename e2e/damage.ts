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
