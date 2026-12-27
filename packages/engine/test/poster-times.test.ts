import { readFileSync } from 'node:fs';
import { ALL_FORMATS, BlobSource, EncodedPacketSink, Input } from 'mediabunny';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { posterTimes } from '../src/media/posterTimes';

const { packets } = EncodedPacketSink.prototype;

/** The times for a file of the repository, and how many of its packets were gone over to find them. */
async function timesOf(path: string): Promise<{ times: number[]; gone: number }> {
  const file = readFileSync(new URL(`../../../${path}`, import.meta.url));
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(new Blob([file])) });
  const video = (await input.getPrimaryVideoTrack())!;
  let gone = 0;
  vi.spyOn(EncodedPacketSink.prototype, 'packets').mockImplementation(async function* (
    this: EncodedPacketSink,
    ...args
  ) {
    for await (const packet of packets.apply(this, args)) {
      gone++;
      yield packet;
    }
  });
  const times = await posterTimes(video, (await video.computeDuration()) - (await video.getFirstTimestamp()));
  input.dispose();
  return { times: times.map((t) => +t.toFixed(3)), gone };
}

afterEach(() => vi.restoreAllMocks());

describe('the picture of a video its poster is made of', () => {
  it('is a key frame that is not the first one, and only then the one a tenth of the way in', async () => {
    // Four seconds with a key frame for each: the one in front of 0.4 s is the first picture.
    expect((await timesOf('e2e/fixtures/testsrc.mp4')).times).toEqual([1, 0.4]);
    // Long enough to be wanted at one second, and the key frame before that is not the first.
    expect((await timesOf('apps/editor/public/samples/dusk.mp4')).times).toEqual([0.967, 0.6]);
    // The clock of a transport stream begins somewhere.
    expect((await timesOf('e2e/fixtures/offset.mpegts')).times).toEqual([102.4, 101.7]);
  });

  it('is the one a tenth of the way in where the next key frame is far off, and that is not looked for', async () => {
    // One key frame in six seconds, as recordings of a screen have: looked at up to the middle.
    const single = await timesOf('e2e/fixtures/long-gop.webm');
    expect(single.times).toEqual([0.6]);
    expect(single.gone).toBeLessThan(95);
    // This one has another behind the middle.
    expect((await timesOf('e2e/fixtures/recorder.webm')).times).toEqual([0.429]);
  });
});
