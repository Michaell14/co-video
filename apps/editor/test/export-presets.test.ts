import { describe, expect, it } from 'vitest';
import type { CodecSupport } from '@tandem/engine';
import {
  gives,
  heightFor,
  heightsFor,
  playsLess,
  presetsFor,
  sizeAt,
  type Draft,
  type Outcome,
  type Subject,
} from '../src/features/export/presets';

const film = (width: number, height: number, native: Subject['native'] = 'sdr'): Subject => ({
  width,
  height,
  native,
});
const ALL: CodecSupport = { video: ['avc', 'hevc', 'vp9', 'av1'], audio: ['aac', 'opus'] };
const NO_AAC: CodecSupport = { video: ['avc', 'vp9', 'av1'], audio: ['opus', 'flac'] };
const NEITHER: CodecSupport = { video: ['vp9', 'av1'], audio: ['opus'] };

const cards = (p: Subject, can?: CodecSupport) => presetsFor(p, can).map((c) => c.id);
const card = (p: Subject, id: string, can?: CodecSupport) => {
  const found = presetsFor(p, can).find((c) => c.id === id);
  if (!found) throw new Error(`no card ${id}`);
  return found;
};
const size = (p: Subject, id: string) => {
  const { width, height } = sizeAt(p, card(p, id).sets.height!);
  return `${width}x${height}`;
};

describe('the cards of the export dialog', () => {
  it('make a small file of H.264 and AAC in an MP4, 720 on the shorter side', () => {
    expect(card(film(1920, 1080), 'small')).toMatchObject({
      label: 'Small file',
      hint: 'For sharing, 720p MP4',
      sets: {
        container: 'mp4',
        videoCodec: 'avc',
        audioCodec: 'aac',
        audioKbps: 128,
        height: 720,
        quality: 'medium',
        dynamicRange: 'sdr',
      },
    });
    expect(size(film(3840, 2160), 'small')).toBe('1280x720');
    // Upright, square, and a project that is smaller already.
    expect(size(film(1080, 1920), 'small')).toBe('720x1280');
    expect(size(film(1080, 1080), 'small')).toBe('720x720');
    expect(size(film(1080, 1350), 'small')).toBe('720x900');
    expect(size(film(640, 360), 'small')).toBe('640x360');
    expect(card(film(640, 360), 'small').hint).toBe('For sharing, 360p MP4');
    // Whoever it is shared with can see it, whatever the project is.
    expect(card(film(3840, 2160, 'pq'), 'small').sets.dynamicRange).toBe('sdr');
  });

  it('count the web size by the shorter side, and are called what they give', () => {
    expect(size(film(3840, 2160), 'web')).toBe('1920x1080');
    expect(card(film(3840, 2160), 'web').label).toBe('Web 1080p');
    expect(size(film(2160, 3840), 'web')).toBe('1080x1920');
    expect(size(film(3440, 1440), 'web')).toBe('2580x1080');
    // An HDR project of 720 lines is tone-mapped for the web, and stays as small as it is.
    const small = film(1280, 720, 'pq');
    expect(size(small, 'web')).toBe('1280x720');
    expect(card(small, 'web').label).toBe('Web 720p');
    expect(card(small, 'web').sets.dynamicRange).toBe('sdr');
  });

  it('make a 4K master that is no longer than what players take, whatever the shape', () => {
    expect(size(film(1920, 1080), '4k')).toBe('3840x2160');
    expect(size(film(1080, 1920), '4k')).toBe('2160x3840');
    expect(size(film(4096, 2160), '4k')).toBe('4096x2160');
    expect(size(film(2560, 1080), '4k')).toBe('4096x1728');
    expect(size(film(7680, 4320), '4k')).toBe('3840x2160');
  });

  it('are one card where two come to the same settings', () => {
    expect(cards(film(1920, 1080))).toEqual(['match', '4k', 'small', 'audio', 'gif']);
    expect(card(film(1920, 1080), 'match').hint).toBe('MP4, plays everywhere');
    expect(cards(film(1080, 1920))).toEqual(['match', '4k', 'small', 'audio', 'gif']);
    expect(cards(film(1280, 720))).toEqual(['match', '4k', 'small', 'audio', 'gif']);
    // With another size or another dynamic range they are two.
    expect(cards(film(3840, 2160))).toEqual(['match', 'web', '4k', 'small', 'audio', 'gif']);
    expect(card(film(3840, 2160), 'match').hint).toBe('Project size and frame rate');
    expect(cards(film(1920, 1080, 'pq'))).toEqual(['match', 'web', '4k', 'small', 'hdr', 'audio', 'gif']);
    for (const p of [film(1920, 1080), film(720, 720), film(3840, 2160, 'hlg'), film(1080, 1920, 'pq')]) {
      const all = presetsFor(p);
      for (const a of all) expect(all.filter((b) => gives(a, b.sets) && gives(b, a.sets))).toEqual([a]);
    }
  });

  it('do not promise what this browser cannot write', () => {
    const uhd = film(3840, 2160);
    expect(card(uhd, 'web', ALL).hint).toBe('H.264 MP4, plays everywhere');
    expect(card(uhd, 'web', NO_AAC).hint).toBe('MP4 for websites');
    expect(card(film(1920, 1080), 'match', NEITHER).hint).toBe('Project size, MP4');
    for (const p of [uhd, film(1920, 1080)])
      expect(presetsFor(p, NO_AAC).some((c) => c.hint.includes('everywhere'))).toBe(false);
  });

  it('make a sound that can be sent where the browser has AAC, and a WAV where it has not', () => {
    for (const p of [film(1920, 1080), film(3840, 2160, 'pq')]) {
      expect(card(p, 'audio', ALL)).toMatchObject({
        hint: 'M4A, plays everywhere',
        sets: { container: 'm4a', audioCodec: 'aac', audioKbps: 192 },
      });
      expect(card(p, 'audio', NO_AAC)).toMatchObject({
        hint: 'Uncompressed WAV',
        sets: { container: 'wav' },
      });
    }
  });

  it('are lit when the settings are theirs, and by nothing else', () => {
    const p = film(3840, 2160);
    const other: Draft = {
      container: 'webm',
      videoCodec: 'av1',
      audioCodec: 'opus',
      height: 480,
      fps: '24',
      quality: 'low',
      customMbps: 3,
      audioKbps: 96,
      range: 'inout',
      dynamicRange: 'pq',
      hardware: 'prefer-software',
      gifSide: 640,
    };
    for (const chosen of presetsFor(p)) {
      const draft = { ...other, ...chosen.sets };
      expect(presetsFor(p).filter((c) => gives(c, draft))).toEqual([chosen]);
      // The range and the kind of encoder are no matter of the cards.
      expect(draft).toMatchObject({ range: 'inout', hardware: 'prefer-software' });
      if (chosen.id === 'audio' || chosen.id === 'gif') continue;
      expect(gives(chosen, { ...draft, customMbps: 4 })).toBe(false);
      expect(gives(chosen, { ...draft, audioCodec: 'opus' })).toBe(false);
      expect(gives(chosen, { ...draft, quality: 'low' })).toBe(false);
    }
  });
});

describe('the sizes that are offered', () => {
  it('are the usual ones by the shorter side, for every shape', () => {
    expect(heightsFor(film(1920, 1080), 1080)).toEqual([480, 720, 1080, 1440, 2160, 4320]);
    expect(heightsFor(film(1080, 1920), 1920)).toEqual([854, 1280, 1920, 2560, 3840, 7680]);
    expect(heightsFor(film(1080, 1350), 1350)).toEqual([600, 900, 1350, 1800, 2700, 5400]);
  });

  it('have the project and what is chosen among them, so that the field is never empty', () => {
    expect(heightsFor(film(320, 180), 180)).toContain(180);
    const wide = film(2560, 1080);
    for (const c of presetsFor(wide))
      if (c.sets.height) expect(heightsFor(wide, c.sets.height)).toContain(c.sets.height);
    expect(heightsFor(film(1000, 750), 750)).toEqual([480, 720, 750, 1080, 1440, 2160, 4320]);
    expect(heightFor(film(1000, 1500), 720)).toBe(1080);
  });
});

describe('a browser that cannot write what plays everywhere', () => {
  const mp4: Outcome = { container: 'mp4', hdr: false, video: 'H.264 (AVC)', audio: 'Opus' };

  it('says what the sound will be, and where to go', () => {
    expect(playsLess(mp4, NO_AAC, NO_AAC)).toBe(
      'This browser has no AAC: the sound becomes Opus, which some phones do not play. Use Chrome on Windows or a Mac.',
    );
    expect(playsLess({ ...mp4, container: 'mov' }, NO_AAC, NO_AAC)).toMatch(/has no AAC/);
  });

  it('says the same of the picture, and of both in one line', () => {
    expect(playsLess({ ...mp4, video: 'VP9' }, NEITHER, NEITHER)).toBe(
      'This browser has no H.264 and no AAC: the file gets VP9 and Opus, which some phones do not play. Use Chrome on Windows or a Mac.',
    );
    expect(playsLess({ ...mp4, video: 'VP9', audio: null }, NEITHER, NEITHER)).toMatch(
      /^This browser has no H\.264: the picture becomes VP9/,
    );
    // Too large for its H.264 encoder is no matter of the browser.
    expect(playsLess({ ...mp4, video: 'AV1' }, { ...ALL, video: ['av1'] }, ALL)).toMatch(
      /in this size.*Choose a smaller resolution/,
    );
  });

  it('says nothing where nothing is wrong, or known, or promised', () => {
    expect(playsLess(mp4, ALL, ALL)).toBeNull();
    expect(playsLess(mp4, null, null)).toBeNull();
    expect(playsLess(mp4, null, NO_AAC)).toBeNull();
    // A film without a sound has none that would not play.
    expect(playsLess({ ...mp4, audio: null }, NO_AAC, NO_AAC)).toBeNull();
    expect(playsLess({ ...mp4, container: 'webm' }, NO_AAC, NO_AAC)).toBeNull();
    expect(playsLess({ ...mp4, container: 'wav' }, NO_AAC, NO_AAC)).toBeNull();
    // HDR is ten bits, which H.264 is not asked for.
    expect(
      playsLess({ ...mp4, hdr: true, video: 'H.265 (HEVC)' }, { ...ALL, video: ['hevc'] }, ALL),
    ).toBeNull();
  });
});
