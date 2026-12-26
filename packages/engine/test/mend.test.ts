import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EncodedPacketSink } from 'mediabunny';
import { inputFor } from '../src/media/input';
import { Mended } from '../src/media/mend';

const KB = 2 ** 10;
const unreadable = () => new DOMException('The requested file could not be read.', 'NotReadableError');

/** A file on a disk that cannot read the bytes between `from` and `to`, and what it was asked for. */
class OnBadDisk extends Blob {
  static readonly asked: [from: number, to: number][] = [];
  constructor(
    private readonly content: Uint8Array<ArrayBuffer>,
    private readonly dead: { places: [from: number, to: number][] },
    private readonly from = 0,
    private readonly to = content.length,
  ) {
    super([content.subarray(from, to)]);
  }
  override slice(from = 0, to = this.size): Blob {
    return new OnBadDisk(this.content, this.dead, this.from + from, Math.min(this.to, this.from + to));
  }
  private read(from: number, to: number): Uint8Array<ArrayBuffer> {
    OnBadDisk.asked.push([from, to]);
    if (this.dead.places.some(([a, b]) => from < b && to > a)) throw unreadable();
    return this.content.slice(from, to);
  }
  override async arrayBuffer(): Promise<ArrayBuffer> {
    return this.read(this.from, this.to).buffer;
  }
  override stream(): ReadableStream<Uint8Array<ArrayBuffer>> {
    let pos = this.from;
    return new ReadableStream({
      pull: (out) => {
        if (pos >= this.to) return out.close();
        // A browser reads ahead, and is told of the error before it has handed over what lies in front of it.
        const next = Math.min(this.to, pos + 100 * KB);
        out.enqueue(this.read(pos, next));
        pos = next;
      },
    });
  }
}

const some = (length: number): Uint8Array<ArrayBuffer> =>
  Uint8Array.from({ length }, (_, i) => 1 + ((i * 7) % 251));

const streamed = async (blob: Blob): Promise<Uint8Array> =>
  new Uint8Array(await new Response(blob.stream()).arrayBuffer());

/** The stretches of zeros in what was read, which has none of its own. */
function zeros(bytes: Uint8Array): [from: number, to: number][] {
  const found: [number, number][] = [];
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i]) continue;
    const last = found.at(-1);
    if (last?.[1] === i) last[1]++;
    else found.push([i, i + 1]);
  }
  return found;
}

beforeEach(() => {
  OnBadDisk.asked.length = 0;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('a file of which a part cannot be read', () => {
  const bytes = some(900 * KB);
  const ways: [string, (blob: Blob) => Promise<Uint8Array>][] = [
    ['in a stream', streamed],
    ['at once', async (blob) => new Uint8Array(await blob.arrayBuffer())],
  ];

  it.each(ways)('has zeros there, read %s, and is what it was everywhere else', async (_, read) => {
    const file = new OnBadDisk(bytes, { places: [[300 * KB, 301 * KB]] });
    const got = await read(new Mended(file));
    expect(got).toHaveLength(bytes.length);
    // No more than the piece it lies in.
    const [[from, to], ...others] = zeros(got);
    expect(others).toEqual([]);
    expect(from).toBeGreaterThanOrEqual(256 * KB);
    expect(from).toBeLessThanOrEqual(300 * KB);
    expect(to).toBe(320 * KB);
    expect(got.every((b, i) => b === 0 || b === bytes[i])).toBe(true);
  });

  it.each(ways)('is read as it is, %s, where nothing is wrong with it', async (_, read) => {
    const file = new OnBadDisk(bytes, { places: [] });
    expect(await read(new Mended(file))).toEqual(bytes);
    expect(await read(new Mended(file).slice(5, 400 * KB))).toEqual(bytes.slice(5, 400 * KB));
    expect(await read(new Mended(file).slice(100, 200).slice(10, 20))).toEqual(bytes.slice(110, 120));
  });

  it('gives up more at a time the longer the place is, and does not ask for it again', async () => {
    const long = some(5000 * KB);
    const file = new OnBadDisk(long, { places: [[1000 * KB, 3000 * KB]] });
    const mended = new Mended(file);
    const [[from, to], ...others] = zeros(await streamed(mended));
    expect(others).toEqual([]);
    expect(from).toBeGreaterThan(900 * KB);
    expect(to).toBeGreaterThanOrEqual(3000 * KB);
    expect(to).toBeLessThan(5000 * KB);
    const failed = () => OnBadDisk.asked.filter(([a, b]) => a < 3000 * KB && b > 1000 * KB).length;
    // The stream that broke off, and then 64, 64, 128, 256, 512 and 1024 kB.
    expect(failed()).toBeLessThan(9);
    OnBadDisk.asked.length = 0;
    // Whichever part of it is read next, and by whom.
    expect(zeros(await streamed(mended.slice(200 * KB)))).toEqual([[from - 200 * KB, to - 200 * KB]]);
    expect(failed()).toBe(0);
  });

  it('is asked again after a minute, and is whole when it can be read by then', async () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(1000);
    const dead = { places: [[300 * KB, 301 * KB]] as [number, number][] };
    const mended = new Mended(new OnBadDisk(bytes, dead));
    expect(zeros(await streamed(mended))).toHaveLength(1);
    dead.places = [];
    now.mockReturnValue(30_000);
    expect(zeros(await streamed(mended))).toHaveLength(1);
    now.mockReturnValue(62_000);
    expect(await streamed(mended)).toEqual(bytes);
  });

  it.each(ways)('is not made up when the file has gone altogether, read %s', async (_, read) => {
    const mended = new Mended(new OnBadDisk(bytes, { places: [[0, Infinity]] }));
    await expect(read(mended)).rejects.toMatchObject({ name: 'NotReadableError' });
  });

  it('is as long as it was said to be when it has become shorter meanwhile', async () => {
    const file = new OnBadDisk(bytes, { places: [] });
    const short = new Mended(file);
    const cut = vi.spyOn(OnBadDisk.prototype as any, 'read').mockImplementation(function (this: any, a, b) {
      return bytes.slice(Math.min(a as number, 500 * KB), Math.min(b as number, 500 * KB));
    });
    const got = await streamed(short);
    cut.mockRestore();
    expect(got).toHaveLength(bytes.length);
    expect(zeros(got)).toEqual([[500 * KB, 900 * KB]]);
  });

  it('gives a demuxer everything behind the place, however near', async () => {
    const film = new Uint8Array(readFileSync(new URL('../../../e2e/fixtures/testsrc.mp4', import.meta.url)));
    const read = async (file: Blob): Promise<number[]> => {
      const track = (await inputFor({ blob: file }).getPrimaryVideoTrack())!;
      const whole: number[] = [];
      for await (const packet of new EncodedPacketSink(track).packets())
        if (packet.data.some((b) => b !== 0)) whole.push(Math.round(packet.timestamp * 30));
      return whole;
    };
    const all = await read(new Blob([film]));
    expect(all).toHaveLength(120);
    const middle = Math.floor(film.length / 2);
    const left = await read(new OnBadDisk(film, { places: [[middle, middle + 100]] }));
    expect(left.length).toBeLessThan(120);
    expect(left[0]).toBe(0);
    expect(Math.max(...left)).toBe(119);
  });
});
