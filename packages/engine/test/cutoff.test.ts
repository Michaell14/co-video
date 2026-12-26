import { readFileSync } from 'node:fs';
import {
  ALL_FORMATS,
  BlobSource,
  BufferSource,
  BufferTarget,
  EncodedPacketSink,
  EncodedVideoPacketSource,
  Input,
  Mp4OutputFormat,
  Output,
  type InputTrack,
} from 'mediabunny';
import { describe, expect, it, vi } from 'vitest';
import { endOfCut, extentOf, lacksIndex, lastByIndex, type Extent } from '../src/media/cutoff';

/** Four seconds of picture, 30 frames each, and of sound, with the index in front. */
const whole = readFileSync(new URL('../../../e2e/fixtures/testsrc.mp4', import.meta.url));

const open = (file: Uint8Array): Input =>
  new Input({ formats: ALL_FORMATS, source: new BufferSource(new Uint8Array(file)) });

async function timesOf(track: InputTrack): Promise<number[]> {
  const times: number[] = [];
  for await (const packet of new EncodedPacketSink(track).packets()) times.push(packet.timestamp);
  return times;
}

/** The first time at which a packet of `all` is not in the file. Pictures lie in it in the order they are decoded in. */
async function firstMissing(track: InputTrack, all: InputTrack): Promise<number> {
  const there = new Set(await timesOf(track));
  return Math.min(...(await timesOf(all)).filter((t) => !there.has(t)));
}

describe('endOfCut', () => {
  it('finds nothing wrong with a file that is whole', async () => {
    const input = open(whole);
    for (const track of await input.getTracks()) expect(await endOfCut(track)).toBeNull();
  });

  it.each([0.25, 0.5, 0.8, 0.9])('finds where the packets end in a file cut at %f of it', async (part) => {
    const input = open(whole.subarray(0, Math.round(whole.length * part)));
    const tracks = await input.getTracks();
    expect(tracks).toHaveLength(2);
    const all = await open(whole).getTracks();
    for (const [i, track] of tracks.entries()) {
      const end = await endOfCut(track);
      expect(end).toBeCloseTo(await firstMissing(track, all[i]), 2);
      expect(end).toBeLessThan(4);
      // It goes on claiming the rest.
      expect(await lastByIndex(track)).toBeGreaterThan(3.9);
    }
  });

  it('is right to the packet, wherever the cut is', async () => {
    const all = await open(whole).getTracks();
    const times = await Promise.all(all.map(timesOf));
    for (let part = 0.1; part < 0.9; part += 0.02) {
      const tracks = await open(whole.subarray(0, Math.round(whole.length * part))).getTracks();
      for (const [i, track] of tracks.entries()) {
        const there = await timesOf(track);
        // A picture lies in front of the ones between it and the last that are made from it, and those
        // can be missing when it is there.
        const end = await endOfCut(track);
        const where = `${track.type} at ${part.toFixed(2)}`;
        expect(end, where).toBeGreaterThan(Math.min(...times[i].filter((t) => !there.includes(t))) - 0.01);
        expect(end, where).toBeLessThan(Math.max(...there) + 0.04);
      }
    }
  });

  it('finds it where the pictures are not evenly apart', async () => {
    const video = (await open(whole).getPrimaryVideoTrack())!;
    const picture = (await new EncodedPacketSink(video).getFirstPacket())!;
    const times = [0, 2, 2.04, 2.08, 2.12, 2.16, 2.6];
    const output = new Output({
      format: new Mp4OutputFormat({ fastStart: 'in-memory' }),
      target: new BufferTarget(),
    });
    const source = new EncodedVideoPacketSource('avc');
    output.addVideoTrack(source);
    await output.start();
    const about = { decoderConfig: (await video.getDecoderConfig())! };
    for (const timestamp of times) await source.add(picture.clone({ timestamp }), about);
    await output.finalize();
    const film = Buffer.from(output.target.buffer!);
    const first = film.indexOf(picture.data);
    for (let there = 1; there < times.length - 1; there++) {
      const cut = film.subarray(0, first + there * picture.data.length + 5);
      const track = (await open(cut).getPrimaryVideoTrack())!;
      expect(await timesOf(track)).toHaveLength(there);
      expect(await endOfCut(track), `with ${there} of them`).toBeCloseTo(times[there], 2);
    }
  });

  it('says of a file with nothing but its index that there is nothing in it', async () => {
    const input = open(whole);
    const first = await new EncodedPacketSink((await input.getPrimaryVideoTrack())!).getFirstPacket();
    const at = whole.indexOf(first!.data);
    const track = await open(whole.subarray(0, at + 10)).getPrimaryVideoTrack();
    expect(await endOfCut(track!)).toBe(first!.timestamp);
  });

  it('takes a file for whole that is without its last packet only', async () => {
    const tracks = await open(whole.subarray(0, whole.length - 10)).getTracks();
    const last = await Promise.all(tracks.map((t) => new EncodedPacketSink(t).getPacket(Infinity)));
    expect(last).toContain(null);
    for (const track of tracks) expect(await endOfCut(track)).toBeNull();
  });

  it('does not guess about a file without an index: what it has is what it has', async () => {
    const file = readFileSync(new URL('../../../e2e/fixtures/testsrc.webm', import.meta.url));
    const track = await open(file.subarray(0, file.length / 2)).getPrimaryVideoTrack();
    // To look for the last packet there can mean reading the whole of a film.
    const looks = vi.spyOn(EncodedPacketSink.prototype, 'getPacket');
    expect(await endOfCut(track!)).toBeNull();
    expect(await lastByIndex(track!)).toBeNull();
    expect(looks).not.toHaveBeenCalled();
    looks.mockRestore();
  });
});

/** Ten seconds of silence as a WAV file, with the size it says it has. */
function wav(says?: number): Buffer {
  const rate = 8000;
  const data = Buffer.alloc(rate * 10 * 2);
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(says ?? 36 + data.length, 4);
  head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36);
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

/**
 * Silence of `frames` times 4096 samples as a FLAC file that says it has `says` samples: 44100 of them
 * a second, 16 bits each, one channel.
 */
function flac(frames: number, says: number): Buffer {
  const crc = (bytes: number[], bits: number, by: number): number => {
    const top = 2 ** (bits - 1);
    let rest = 0;
    for (const byte of bytes) {
      rest ^= byte << (bits - 8);
      for (let i = 0; i < 8; i++) rest = (rest & top ? (rest << 1) ^ by : rest << 1) & (top * 2 - 1);
    }
    return rest;
  };
  const about = Buffer.alloc(34);
  about.writeUInt16BE(4096, 0);
  about.writeUInt16BE(4096, 2);
  about.writeUInt32BE(((44100 << 12) | (15 << 4)) >>> 0, 10);
  about.writeUInt32BE(says, 14);
  const parts = [Buffer.from('fLaC'), Buffer.from([0x80, 0, 0, 34]), about];
  for (let n = 0; n < frames; n++) {
    const head = [0xff, 0xf8, 0xc9, 0x08, n];
    const frame = [...head, crc(head, 8, 0x07), 0, 0, 0];
    const sum = crc(frame, 16, 0x8005);
    parts.push(Buffer.from([...frame, sum >> 8, sum & 0xff]));
  }
  return Buffer.concat(parts);
}

/** Four seconds as WebM, with a longer `Duration` than it has, and a size it was given before anything was known. */
function webmThatSays(seconds: number, unknownSize = false): Buffer {
  const file = Buffer.from(readFileSync(new URL('../../../e2e/fixtures/testsrc.webm', import.meta.url)));
  const at = file.indexOf(Buffer.from([0x44, 0x89, 0x88]));
  file.writeDoubleBE(seconds * 1000, at + 3);
  if (unknownSize) {
    const segment = file.indexOf(Buffer.from([0x18, 0x53, 0x80, 0x67])) + 4;
    expect(file[segment]).toBe(1);
    file.fill(0xff, segment + 1, segment + 8);
  }
  return file;
}

describe('extentOf', () => {
  const extent = async (bytes: Uint8Array): Promise<Extent> => {
    const file = new Blob([new Uint8Array(bytes)]);
    const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
    const [video, audio] = [await input.getPrimaryVideoTrack(), await input.getPrimaryAudioTrack()];
    const origin = await (video ?? audio)!.getFirstTimestamp();
    return extentOf(file, input, video, audio, origin);
  };
  const fixture = (name: string): Buffer =>
    readFileSync(new URL(`../../../e2e/fixtures/${name}`, import.meta.url));

  it('has nothing to say of files that are whole, whatever they are', async () => {
    for (const name of [
      'testsrc.mp4',
      'testsrc.webm',
      'late-audio.mkv',
      'recorder.webm',
      'sweep-vorbis.webm',
      'offset.mpegts',
      'tone.ogg',
      'stereo-441.mp4',
    ])
      expect(await extent(fixture(name)), name).toMatchObject({ videoEnds: null, audioEnds: null });
    expect(await extent(wav())).toMatchObject({ videoEnds: null, audioEnds: null });
  });

  it('gives a film that was cut off the length it says it has, and where its picture and sound end', async () => {
    const mp4 = await extent(whole.subarray(0, whole.length / 2));
    expect(mp4.duration).toBeCloseTo(4, 1);
    const webm = fixture('testsrc.webm');
    const half = await extent(webm.subarray(0, webm.length / 2));
    expect(half.duration).toBeCloseTo(4, 1);
    for (const cut of [mp4, half])
      for (const end of [cut.videoEnds, cut.audioEnds]) {
        expect(end).toBeGreaterThan(1.5);
        expect(end).toBeLessThan(2.5);
      }
  });

  it('takes sound that was to end long before the cut for whole', async () => {
    // Its sound ends half a second before its picture, and the cut comes after both have begun.
    const mkv = fixture('late-audio.mkv');
    const cut = await extent(mkv.subarray(0, mkv.length / 2));
    expect(cut.duration).toBeCloseTo(3, 1);
    expect(cut.videoEnds).toBeCloseTo(1, 1);
  });

  it('goes by the size a WAV file says it has, unless it was written by a program that did not know', async () => {
    const file = wav();
    const cut = await extent(file.subarray(0, file.length / 4));
    expect(cut.duration).toBeCloseTo(10, 1);
    expect(cut.audioEnds).toBeCloseTo(2.5, 1);
    expect(cut.videoEnds).toBeNull();
    const open = wav(0xffffffff);
    const part = await extent(open.subarray(0, open.length / 4));
    expect(part).toMatchObject({ audioEnds: null, duration: expect.closeTo(2.5, 1) });
  });

  it('has where the sound of a FLAC file ends that has fewer samples than it says', async () => {
    const seconds = (samples: number): number => samples / 44100;
    const whole = await extent(flac(100, 100 * 4096));
    expect(whole).toMatchObject({ audioEnds: null, duration: expect.closeTo(seconds(409600), 2) });
    const cut = await extent(flac(40, 100 * 4096));
    expect(cut.duration).toBeCloseTo(seconds(409600), 2);
    expect(cut.audioEnds).toBeCloseTo(seconds(40 * 4096), 1);
  });

  it('does not take the word of a WebM for its length that is there to its last byte', async () => {
    const whole = { videoEnds: null, audioEnds: null, duration: expect.closeTo(4, 1) };
    expect(await extent(webmThatSays(10))).toMatchObject(whole);
    // Written as it was recorded, and its length put in later: how large it was to be is not known.
    const live = webmThatSays(10, true);
    expect(await extent(live)).toMatchObject(whole);
    const cut = webmThatSays(10);
    expect(await extent(cut.subarray(0, cut.length / 2))).toMatchObject({ duration: 10 });
  });

  it('knows a sound that was over long before the cut from one that the cut has ended', async () => {
    const file = webmThatSays(4);
    // From its second on, its sound belongs to a track that there is none of.
    const input = open(file);
    const track = (await input.getPrimaryAudioTrack())!;
    let from = 0;
    for await (const { data, timestamp } of new EncodedPacketSink(track).packets()) {
      from = file.indexOf(data, from + 1);
      if (timestamp >= 1) file[from - 4] = 0x89;
    }
    const cut = await extent(file.subarray(0, file.length * 0.8));
    expect(cut).toMatchObject({ audioEnds: null, duration: expect.closeTo(4, 1) });
    expect(cut.videoEnds).toBeGreaterThan(2.6);
  });

  it('does not count what is missing at the very end', async () => {
    const file = wav();
    expect(await extent(file.subarray(0, file.length - 1600))).toMatchObject({ audioEnds: null });
  });
});

describe('lacksIndex', () => {
  const at = (type: string): number => whole.indexOf(type) - 4;

  it('tells a film whose index is not there from one that has it', async () => {
    expect(await lacksIndex(new Blob([new Uint8Array(whole)]))).toBe(false);
    // The same film as cameras write it, with the index behind the pictures.
    const [index, data] = [at('moov'), at('mdat')];
    expect(index).toBeLessThan(data);
    const camera = Buffer.concat([
      whole.subarray(0, index),
      whole.subarray(data),
      whole.subarray(index, data),
    ]);
    expect(await lacksIndex(new Blob([new Uint8Array(camera)]))).toBe(false);
    expect(await lacksIndex(new Blob([new Uint8Array(camera.subarray(0, whole.length / 2))]))).toBe(true);
    // Cut inside the index itself.
    expect(await lacksIndex(new Blob([new Uint8Array(camera.subarray(0, camera.length - 100))]))).toBe(true);
    expect(await lacksIndex(new Blob(['not a film at all']))).toBe(false);
  });

  it('finds its way past pictures of any size, and to the end where they have none yet', async () => {
    const [index, data] = [at('moov'), at('mdat')];
    const size = whole.readUInt32BE(data);
    // The size of the pictures as films of more than four gigabytes have it, and as one being recorded does.
    const large = Buffer.alloc(16);
    large.writeUInt32BE(1, 0);
    large.write('mdat', 4);
    large.writeBigUInt64BE(BigInt(size + 8), 8);
    const pictures = whole.subarray(data + 8, data + size);
    const front = whole.subarray(0, index);
    const film = Buffer.concat([front, large, pictures, whole.subarray(index, data)]);
    expect(await lacksIndex(new Blob([new Uint8Array(film)]))).toBe(false);
    const begun = Buffer.concat([front, Buffer.from([0, 0, 0, 0]), Buffer.from('mdat'), pictures]);
    expect(await lacksIndex(new Blob([new Uint8Array(begun)]))).toBe(true);
  });
});
