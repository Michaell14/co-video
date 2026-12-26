import { readFileSync } from 'node:fs';
import { ALL_FORMATS, BlobSource, BufferSource, EncodedPacketSink, Input, type InputTrack } from 'mediabunny';
import { describe, expect, it } from 'vitest';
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

  it('says of a file with nothing but its index that there is nothing in it', async () => {
    const input = open(whole);
    const first = await new EncodedPacketSink((await input.getPrimaryVideoTrack())!).getFirstPacket();
    const at = whole.indexOf(first!.data);
    const track = await open(whole.subarray(0, at + 10)).getPrimaryVideoTrack();
    expect(await endOfCut(track!)).toBeCloseTo(first!.timestamp, 6);
  });

  it('does not guess about a file without an index: what it has is what it has', async () => {
    const file = readFileSync(new URL('../../../e2e/fixtures/testsrc.webm', import.meta.url));
    const track = await open(file.subarray(0, file.length / 2)).getPrimaryVideoTrack();
    expect(await endOfCut(track!)).toBeNull();
    expect(await lastByIndex(track!)).toBeNull();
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
});
