import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyEdits, ASSET_DEFAULTS, emptyProject, type Asset } from '@tandem/core';
import {
  describeProblem,
  encoderAccepts,
  videoEncoding,
  warningLog,
  type ExportProblem,
  type VideoEncodingSettings,
} from '../src/export';

afterEach(() => {
  vi.unstubAllGlobals();
});

const settings = (patch: Partial<VideoEncodingSettings> = {}): VideoEncodingSettings => ({
  videoCodec: 'avc',
  width: 1920,
  height: 1080,
  fpsNum: 30000,
  fpsDen: 1001,
  videoBitrate: 8_000_000,
  keyFrameInterval: 2,
  hardwareAcceleration: 'no-preference',
  dynamicRange: 'sdr',
  ...patch,
});

describe('videoEncoding', () => {
  it('sets an 8-bit encoder up from the settings and leaves its codec string to be worked out', () => {
    expect(videoEncoding(settings({ hardwareAcceleration: 'prefer-software', keyFrameInterval: 5 }))).toEqual(
      {
        codec: 'avc',
        width: 1920,
        height: 1080,
        frameRate: 30000 / 1001,
        bitrate: 8_000_000,
        keyFrameInterval: 5,
        options: {
          hardwareAcceleration: 'prefer-software',
          latencyMode: 'quality',
          fullCodecString: undefined,
        },
      },
    );
  });

  it('names the depth and the transfer of a 10-bit picture in the codec string', () => {
    const string = (patch: Partial<VideoEncodingSettings>) =>
      videoEncoding(settings({ fpsNum: 30, fpsDen: 1, ...patch })).options.fullCodecString;
    expect(string({ videoCodec: 'vp9', dynamicRange: 'pq' })).toBe('vp09.02.40.10.01.09.16.09.00');
    expect(string({ videoCodec: 'vp9', dynamicRange: 'hlg' })).toBe('vp09.02.40.10.01.09.18.09.00');
    expect(string({ videoCodec: 'av1', dynamicRange: 'pq' })).toBe('av01.0.08M.10.0.110.09.16.09.0');
    expect(string({ videoCodec: 'av1', dynamicRange: 'hlg' })).toBe('av01.0.08M.10.0.110.09.18.09.0');
    expect(string({ videoCodec: 'hevc', dynamicRange: 'pq' })).toBe('hvc1.2.4.L120.B0');
    // The level in it is the one the size and the frame rate of the export need.
    expect(string({ videoCodec: 'vp9', dynamicRange: 'pq', fpsNum: 60 })).toBe(
      'vp09.02.41.10.01.09.16.09.00',
    );
    expect(string({ videoCodec: 'vp9', dynamicRange: 'pq', width: 320, height: 180 })).toBe(
      'vp09.02.31.10.01.09.16.09.00',
    );
    expect(string({ videoCodec: 'hevc', dynamicRange: 'hlg', width: 3840, height: 2160, fpsNum: 60 })).toBe(
      'hvc1.2.4.L153.B0',
    );
    // The same settings in SDR are an 8-bit picture, whatever the codec could carry.
    expect(string({ videoCodec: 'vp9', dynamicRange: 'sdr' })).toBeUndefined();
  });

  it('names a level that has room for the size and for the frame rate of a 10-bit picture', () => {
    const level = (videoCodec: 'vp9' | 'av1' | 'hevc', width: number, height: number, fpsNum: number) =>
      videoEncoding(
        settings({ videoCodec, width, height, fpsNum, fpsDen: 1, dynamicRange: 'pq' }),
      ).options.fullCodecString!.match(videoCodec === 'hevc' ? /L(\d+)/ : /^\w+\.\d+\.(\d+)/)![1];
    // Levels 5.x hold no picture of 8K, however slow it is.
    expect(level('vp9', 7680, 4320, 24)).toBe('60');
    expect(level('vp9', 7680, 4320, 60)).toBe('61');
    // Pictures of HD, at more of them in a second than any level 4 has.
    expect(level('av1', 1920, 1080, 60)).toBe('09');
    expect(level('av1', 1920, 1080, 120)).toBe('12');
    expect(level('av1', 1080, 1920, 240)).toBe('13');
    expect(level('hevc', 1920, 1080, 60)).toBe('123');
    expect(level('hevc', 1920, 1080, 120)).toBe('150');
    // And of 4K, at more than any level 5 has.
    expect(level('av1', 3840, 2160, 120)).toBe('14');
    expect(level('av1', 3840, 2160, 240)).toBe('17');
    expect(level('hevc', 3840, 2160, 240)).toBe('183');
    // What no level has room for is asked for at the highest.
    expect(level('av1', 7680, 4320, 240)).toBe('18');
    expect(level('hevc', 8192, 8192, 30)).toBe('186');
  });

  it('gives the encoder a whole number of bits a second', () => {
    // 4.1 Mbps as a product of two numbers is a hair short of a whole number of bits.
    expect(4.1 * 1e6).not.toBe(4_100_000);
    expect(videoEncoding(settings({ videoBitrate: 4.1 * 1e6 })).bitrate).toBe(4_100_000);
    expect(videoEncoding(settings({ videoBitrate: 1_234_567.5 })).bitrate).toBe(1_234_568);
  });
});

describe('encoderAccepts', () => {
  /**
   * A browser's encoder that notes what it is asked and answers with `supported`. Every answer is
   * remembered for as long as the page lives (here: this file) by the library that asks, so each
   * case asks about settings that no other case has.
   */
  function encoder(supported: (config: VideoEncoderConfig) => boolean): VideoEncoderConfig[] {
    const asked: VideoEncoderConfig[] = [];
    vi.stubGlobal('VideoEncoder', {
      isConfigSupported: async (config: VideoEncoderConfig) => {
        asked.push(config);
        return { supported: supported(config), config };
      },
    });
    return asked;
  }

  it('asks about an 8-bit export with the size, rate, bitrate and choice of encoder it will have', async () => {
    const asked = encoder(() => true);
    const answer = await encoderAccepts(
      settings({ videoBitrate: 6_100_000.4, hardwareAcceleration: 'prefer-hardware' }),
    );
    expect(answer).toBe(true);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({
      width: 1920,
      height: 1080,
      bitrate: 6_100_000,
      framerate: 30000 / 1001,
      latencyMode: 'quality',
      hardwareAcceleration: 'prefer-hardware',
    });
    expect(asked[0].codec).toMatch(/^avc1\./);
  });

  it('asks about a 10-bit export under the codec string it is encoded with', async () => {
    const asked = encoder(() => true);
    const hdr = settings({ videoCodec: 'vp9', dynamicRange: 'hlg', fpsNum: 60, fpsDen: 1 });
    expect(await encoderAccepts(hdr)).toBe(true);
    expect(asked.map((config) => config.codec)).toEqual([videoEncoding(hdr).options.fullCodecString]);
    expect(asked[0].codec).toBe('vp09.02.41.10.01.09.18.09.00');
    expect(asked[0]).toMatchObject({ framerate: 60, bitrate: 8_000_000, latencyMode: 'quality' });
  });

  it('answers no when the encoder refuses, and when there is none to ask', async () => {
    const asked = encoder((config) => (config.bitrate ?? 0) <= 50_000_000);
    expect(await encoderAccepts(settings({ videoBitrate: 50_000_000 }))).toBe(true);
    expect(await encoderAccepts(settings({ videoBitrate: 50_100_000 }))).toBe(false);
    expect(asked).toHaveLength(2);

    vi.unstubAllGlobals();
    expect(await encoderAccepts(settings({ videoBitrate: 3_300_000 }))).toBe(false);
  });

  it('takes settings that cannot be put to an encoder at all as refused', async () => {
    const asked = encoder(() => true);
    expect(await encoderAccepts(settings({ width: 0 }))).toBe(false);
    expect(await encoderAccepts(settings({ videoBitrate: 0 }))).toBe(false);
    expect(await encoderAccepts(settings({ fpsNum: 0 }))).toBe(false);
    // H.264 has no odd sizes.
    expect(await encoderAccepts(settings({ width: 1919 }))).toBe(false);
    expect(asked).toHaveLength(0);
  });
});

describe('warningLog', () => {
  const picture = { clipId: 'c1', assetId: 'a1', part: 'video', reason: 'decode-error' } as const;

  it('tells of a stretch once, and of one that turns out to be the rest as that', () => {
    const told: string[] = [];
    const { warnings, add } = warningLog(emptyProject(), (w) => told.push(`${w.lost} ${w.frame}`));
    for (const frame of [40, 41, 42]) add({ ...picture, lost: 'stretch', from: 1.3 }, frame);
    expect(warnings).toMatchObject([{ lost: 'stretch', frame: 40 }]);
    for (const frame of [60, 61]) add({ ...picture, lost: 'rest', from: 1.3 }, frame);
    // Said of the same place in the film, and in the words for it.
    expect(warnings).toMatchObject([{ lost: 'rest', frame: 40 }]);
    expect(warnings[0].message).toContain('stopped decoding');
    expect(told).toEqual(['stretch 40']);
  });

  it('tells apart a stretch and, further on, a place from which there is nothing more', () => {
    const { warnings, add } = warningLog(emptyProject());
    add({ ...picture, lost: 'stretch', from: 1.3 }, 40);
    add({ ...picture, lost: 'stretch', from: 2.3 }, 70);
    add({ ...picture, lost: 'rest', from: 3.3 }, 100);
    expect(warnings.map((w) => `${w.lost} ${w.frame}`)).toEqual(['stretch 40', 'rest 100']);
  });
});

describe('describeProblem', () => {
  const asset: Asset = {
    ...ASSET_DEFAULTS,
    id: 'a1',
    name: 'holiday.mp4',
    kind: 'video',
    createdAt: 0,
    createdBy: 'test',
    folderId: null,
    uploaded: false,
  };
  const project = applyEdits(emptyProject(), [{ op: 'addAsset', asset }]);
  const said = (patch: Partial<ExportProblem>) =>
    describeProblem(project, {
      clipId: 'c1',
      assetId: 'a1',
      part: 'audio',
      reason: 'decode-error',
      ...patch,
    });

  it('says how much of a clip’s sound would not decode: a stretch, the rest, or all of it', () => {
    expect(said({ lost: 'stretch' })).toBe(
      'A stretch of the audio in “holiday.mp4” could not be decoded, so the export is silent there.',
    );
    expect(said({ lost: 'rest' })).toBe(
      'The audio in “holiday.mp4” stopped decoding part-way through, so the export is silent from there.',
    );
    expect(said({ lost: 'all' })).toBe(
      'The audio in “holiday.mp4” could not be decoded, so it is missing from the export.',
    );
  });

  it('keeps what the decoder said out of the sentence: that is a detail of its own', () => {
    expect(said({ lost: 'all', cause: 'EncodingError: Decoding error.' })).not.toContain('EncodingError');
  });

  it('says of a picture that stopped decoding what the export shows instead', () => {
    expect(said({ part: 'video' })).toBe(
      '“holiday.mp4” stopped decoding, so the export holds its last good frame from there, or leaves it out where there is none.',
    );
  });

  it('says how much of a picture is missing where it is back later, and of a file that was cut off', () => {
    expect(said({ part: 'video', lost: 'stretch' })).toBe(
      'A stretch of the picture in “holiday.mp4” could not be decoded, so the export holds the last good frame there, or leaves it out where there is none.',
    );
    expect(said({ part: 'video', lost: 'rest', cut: true })).toBe(
      '“holiday.mp4” is incomplete: its picture ends too early, so the export holds the last frame there is.',
    );
    expect(said({ lost: 'rest', cut: true })).toBe(
      '“holiday.mp4” is incomplete: its sound ends too early, so the export is silent from there.',
    );
  });

  it('tells sound that has no decoder here from sound whose decoder failed', () => {
    expect(said({ reason: 'undecodable' })).toBe(
      'This browser cannot decode the audio in “holiday.mp4”, so it is missing from the export.',
    );
    expect(said({ reason: 'missing' })).toBe(
      '“holiday.mp4” is not on this device or the server, so it is missing from the export.',
    );
  });

  it('names the place that the project is on, or none where it is on this device only', () => {
    const missing = (patch: Partial<ExportProblem>, server?: string | null) =>
      describeProblem(
        project,
        { clipId: 'c1', assetId: 'a1', part: 'video', reason: 'missing', ...patch },
        server,
      );
    expect(missing({}, 'Mia’s computer')).toContain('is not on this device or Mia’s computer, so');
    expect(missing({}, null)).toContain('is not on this device, so');
    expect(missing({ reason: 'unreachable' }, 'Mia’s computer')).toContain('no connection to Mia’s computer');
    expect(missing({ reason: 'unreachable', lost: 'stretch' }, 'Mia’s computer')).toContain(
      'The connection to Mia’s computer was lost',
    );
    for (const lost of [undefined, 'stretch' as const])
      expect(missing({ reason: 'unreachable', lost }, null)).not.toMatch(/null|server/);
  });

  it('still has a sentence for a file that has left the project', () => {
    expect(said({ assetId: 'gone', lost: 'all' })).toBe(
      'The audio in a file that is no longer in the project could not be decoded, so it is missing from the export.',
    );
    expect(said({ assetId: 'gone', part: 'video' })).toMatch(
      /^A file that is no longer in the project stopped/,
    );
  });
});
