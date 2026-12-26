import { describe, expect, it } from 'vitest';
import {
  ASSET_DEFAULTS,
  applyEdits,
  emptyProject,
  makeClip,
  makeTrack,
  type Clip,
  type Project,
} from '@tandem/core';
import type { ExportWarning } from '@tandem/engine';
import type { MissingPart } from '../src/features/timeline/missingParts';
import {
  awaitedNotice,
  comingNotice,
  describeBitrate,
  groupProblems,
  hasUnseen,
  highestAccepted,
  knownLosses,
  refusalNotice,
  usableCodec,
  whyExportFailed,
} from '../src/features/export/plan';

const warning = (clipId: string, assetId: string, frame: number, init: Partial<ExportWarning> = {}) =>
  ({
    clipId,
    assetId,
    part: 'video',
    reason: 'missing',
    frame,
    message: `“${assetId}” is not on this device or the server, so it is missing from the export.`,
    ...init,
  }) satisfies ExportWarning;

describe('usableCodec', () => {
  it('keeps the wanted codec where the browser can encode it', () => {
    expect(usableCodec('avc', ['avc', 'vp9'])).toBe('avc');
  });

  it('falls back to the first supported codec, never to one that is not', () => {
    // A preset asking for H.264 on an export that only 10-bit encoders can make.
    expect(usableCodec('avc', ['hevc', 'vp9', 'av1'])).toBe('hevc');
    expect(usableCodec('av1', ['vp9'])).toBe('vp9');
  });

  it('has no codec while the encoders are unknown or when there is none', () => {
    expect(usableCodec('avc', null)).toBeNull();
    expect(usableCodec('avc', [])).toBeNull();
  });
});

describe('groupProblems', () => {
  it('gathers the clips that share a file and a fault under one sentence, in timeline order', () => {
    const groups = groupProblems([
      warning('c3', 'beach.mp4', 300),
      warning('c1', 'holiday.mp4', 40),
      warning('c2', 'beach.mp4', 120),
      warning('c2', 'beach.mp4', 120),
    ]);
    expect(groups.map((g) => [g.message.slice(1, 11), g.places])).toEqual([
      ['holiday.mp', [{ clipId: 'c1', frame: 40 }]],
      [
        'beach.mp4”',
        [
          { clipId: 'c2', frame: 120 },
          { clipId: 'c3', frame: 300 },
        ],
      ],
    ]);
  });

  it('keeps different faults of one file apart', () => {
    const groups = groupProblems([
      warning('c1', 'beach.mp4', 0),
      warning('c1', 'beach.mp4', 12, { reason: 'timeout', message: 'slow' }),
      warning('c4', 'beach.mp4', 0, { part: 'audio', message: 'audio' }),
    ]);
    expect(groups.map((g) => g.key)).toEqual([
      'beach.mp4|video|missing',
      'beach.mp4|audio|missing',
      'beach.mp4|video|timeout',
    ]);
  });

  it('keeps sound that is lost in part apart from sound that is lost for good', () => {
    const failed = (clipId: string, frame: number, lost: ExportWarning['lost']) =>
      warning(clipId, 'beach.mp4', frame, {
        part: 'audio',
        reason: 'decode-error',
        lost,
        message: `${lost}`,
      });
    const groups = groupProblems([
      failed('c1', 10, 'stretch'),
      failed('c2', 90, 'stretch'),
      failed('c1', 50, 'rest'),
    ]);
    expect(groups.map((g) => [g.message, g.places.map((p) => p.frame)])).toEqual([
      ['stretch', [10, 90]],
      ['rest', [50]],
    ]);
  });

  it('gathers the compound clips that show nothing by the reason, apart from any file', () => {
    const nothing = (clipId: string, frame: number, reason: ExportWarning['reason']) =>
      warning(clipId, '', frame, { part: 'compound', reason, message: `${reason}` });
    const groups = groupProblems([
      warning('c1', 'beach.mp4', 0),
      nothing('c1', 30, 'missing'),
      nothing('c2', 90, 'missing'),
      nothing('c2', 60, 'loop'),
    ]);
    expect(groups.map((g) => [g.key, g.places])).toEqual([
      ['beach.mp4|video|missing', [{ clipId: 'c1', frame: 0 }]],
      [
        '|compound|missing',
        [
          { clipId: 'c1', frame: 30 },
          { clipId: 'c2', frame: 90 },
        ],
      ],
      ['|compound|loop', [{ clipId: 'c2', frame: 60 }]],
    ]);
    // One more of them, found when the export is asked for, has not been seen yet.
    expect(hasUnseen([nothing('c3', 0, 'missing')], [nothing('c1', 30, 'missing')])).toBe(true);
    expect(hasUnseen([nothing('c1', 30, 'loop')], [nothing('c1', 30, 'missing')])).toBe(true);
  });

  it('lists what the decoder said under a sentence, each answer once', () => {
    const failed = (clipId: string, cause?: string) =>
      warning(clipId, 'beach.mp4', 0, { part: 'audio', reason: 'decode-error', lost: 'all', cause });
    expect(groupProblems([warning('c0', 'beach.mp4', 0)])[0].causes).toEqual([]);
    expect(
      groupProblems([
        failed('c1', 'EncodingError: Decoding error.'),
        failed('c2', 'EncodingError: Decoding error.'),
        failed('c3'),
        failed('c4', 'NotSupportedError: Unsupported configuration.'),
      ])[0].causes,
    ).toEqual(['EncodingError: Decoding error.', 'NotSupportedError: Unsupported configuration.']);
  });
});

describe('knownLosses', () => {
  const take: Partial<Clip> = { assetId: 'film', start: 100, duration: 60, name: 'film.mp4' };
  const project: Project = applyEdits(emptyProject(), [
    {
      op: 'addAsset',
      asset: { ...ASSET_DEFAULTS, id: 'film', name: 'film.mp4', kind: 'video', createdAt: 1 },
    },
    { op: 'addTrack', track: { ...makeTrack('video', 0), id: 'v1' } },
    { op: 'addTrack', track: { ...makeTrack('audio', 0), id: 'a1' } },
    { op: 'addClip', clip: makeClip('video', 'v1', { ...take, id: 'pic' }) },
    { op: 'addClip', clip: makeClip('audio', 'a1', { ...take, id: 'snd' }) },
  ]);
  const lost = (init: Partial<MissingPart>): MissingPart => ({
    part: 'picture',
    clipId: 'pic',
    name: 'film.mp4',
    assetId: 'film',
    file: 'film.mp4',
    from: 120,
    to: 130,
    lost: 'stretch',
    cut: false,
    cause: '',
    ...init,
  });

  it('says what the export will say of a damaged stretch, and of a file that was cut off', () => {
    const cause = 'EncodingError: Decoding error.';
    const found = knownLosses(
      project,
      [
        lost({ cause }),
        lost({ from: 140, to: 160, lost: 'rest', cut: true }),
        lost({ part: 'sound', clipId: 'snd', from: 150, to: 160, lost: 'rest', cut: true }),
      ],
      [],
    );
    expect(found.map((w) => [w.clipId, w.part, w.frame, w.lost, w.cut, w.cause, w.message])).toEqual([
      [
        'pic',
        'video',
        120,
        'stretch',
        undefined,
        cause,
        'A stretch of the picture in “film.mp4” could not be decoded, so the export holds the last good frame there, or leaves it out where there is none.',
      ],
      [
        'pic',
        'video',
        140,
        'rest',
        true,
        undefined,
        '“film.mp4” is incomplete: its picture ends too early, so the export holds the last frame there is.',
      ],
      [
        'snd',
        'audio',
        150,
        'rest',
        true,
        undefined,
        '“film.mp4” is incomplete: its sound ends too early, so the export is silent from there.',
      ],
    ]);
    // Three sentences, each with its place.
    expect(groupProblems(found)).toHaveLength(3);
  });

  it('begins with the clip where nobody can say where the silence begins', () => {
    const [w] = knownLosses(project, [lost({ part: 'sound', clipId: 'snd', from: null, to: null })], []);
    expect(w.frame).toBe(100);
  });

  it('names the compound clip where the file inside is not known', () => {
    const inside = { part: 'sound', clipId: 'snd', name: 'Scene', assetId: null, file: null } as const;
    const say = (cut: boolean) => knownLosses(project, [lost({ ...inside, cut })], [])[0].message;
    expect(say(false)).toBe('Some of the sound in “Scene” is damaged, so the export is silent there.');
    expect(say(true)).toBe(
      'Some of the sound in “Scene” is not there, because a file ends too early, so the export is silent there.',
    );
    // Two compound clips are two things to look at.
    const two = knownLosses(project, [lost(inside), lost({ ...inside, clipId: 'pic', name: 'Other' })], []);
    expect(groupProblems(two).map((g) => g.places.length)).toEqual([1, 1]);
  });

  it('leaves out what the export has nothing of at all', () => {
    const gone = [warning('pic', 'film', 100)];
    const parts = [lost({ cut: true }), lost({ part: 'sound', clipId: 'snd', cut: true })];
    expect(knownLosses(project, parts, gone).map((w) => w.clipId)).toEqual(['snd']);
  });
});

describe('a file that somebody is sending', () => {
  const project: Project = applyEdits(emptyProject(), [
    { op: 'addAsset', asset: { ...ASSET_DEFAULTS, id: 'dusk', name: 'dusk.mp4', kind: 'video' } },
    { op: 'addAsset', asset: { ...ASSET_DEFAULTS, id: 'dawn', name: 'dawn.mp4', kind: 'video' } },
  ]);
  const arriving = new Map([['dusk', { who: 'Ada', percent: 35 }]]);

  it('can be waited for, which is said once for its picture and its sound', () => {
    const found = [
      warning('c1', 'dusk', 30),
      warning('c2', 'dusk', 30, { part: 'audio' }),
      warning('c3', 'dawn', 90),
    ];
    const [coming, lost, ...more] = groupProblems(found, comingNotice(project, arriving));
    expect(more).toEqual([]);
    expect(coming).toMatchObject({
      message: 'Ada is uploading “dusk.mp4” (35%). Wait for it, or export without it.',
      places: [{ clipId: 'c1' }, { clipId: 'c2' }],
      coming: true,
    });
    // The other one nobody is sending: that one is nowhere.
    expect(lost.message).toBe(found[2].message);
    expect(lost.coming).toBeUndefined();
  });

  it('is said how far it is while an export waits for it, and when nobody sends it any more', () => {
    expect(awaitedNotice(project, arriving, 'dusk')).toBe('Ada is uploading “dusk.mp4” (35%).');
    expect(awaitedNotice(project, new Map(), 'dusk')).toBe(
      '“dusk.mp4” is not here yet, and nobody is sending it at the moment.',
    );
  });

  it('is named as what an export was without, and not as lost', () => {
    const said = comingNotice(project, arriving, true);
    expect(said(warning('c1', 'dusk', 30))).toBe(
      'Ada was still uploading “dusk.mp4”, so it is missing from the export.',
    );
    // What is wrong with a file that is here has nothing to do with its upload.
    expect(said(warning('c1', 'dusk', 30, { reason: 'undecodable' }))).toBeNull();
  });
});

describe('hasUnseen', () => {
  const shown = [warning('c1', 'a.mp4', 0), warning('c2', 'b.mp4', 50)];

  it('is false for the same problems or fewer', () => {
    expect(hasUnseen(shown, shown)).toBe(false);
    expect(hasUnseen([shown[1]], shown)).toBe(false);
    expect(hasUnseen([], shown)).toBe(false);
  });

  it('is true for another clip or another fault', () => {
    expect(hasUnseen([...shown, warning('c3', 'a.mp4', 90)], shown)).toBe(true);
    expect(hasUnseen([warning('c1', 'a.mp4', 0, { reason: 'undecodable' })], shown)).toBe(true);
    expect(hasUnseen(shown, [])).toBe(true);
  });
});

describe('highestAccepted', () => {
  /** An encoder that takes up to `ceiling`, and the numbers it was asked about. */
  const encoder = (ceiling: number) => {
    const asked: number[] = [];
    return { asked, accepts: async (n: number) => (asked.push(n), n <= ceiling) };
  };

  it('finds the ceiling under a number that is refused', async () => {
    for (const ceiling of [2, 3, 1999, 2000, 2881, 3999]) {
      expect(await highestAccepted(2, 4000, encoder(ceiling).accepts)).toBe(ceiling);
    }
  });

  it('asks about a handful of numbers, not about each', async () => {
    const { asked, accepts } = encoder(2880);
    await highestAccepted(2, 4000, accepts);
    expect(asked.length).toBeLessThanOrEqual(13);
    expect(new Set(asked).size).toBe(asked.length);
  });

  it('has none where even the lowest is refused, or there is nothing below the refused number', async () => {
    expect(await highestAccepted(2, 4000, encoder(1).accepts)).toBeNull();
    const { asked, accepts } = encoder(100);
    expect(await highestAccepted(2, 2, accepts)).toBeNull();
    expect(asked).toEqual([]);
  });
});

describe('what the dialog says about settings the encoder refuses', () => {
  const asked = { codec: 'H.264 (AVC)', size: '320×180', bitrate: 400e6, hardware: 'no-preference' } as const;

  it('writes a bitrate the way its field shows it', () => {
    expect(describeBitrate(200e6)).toBe('200 Mbps');
    expect(describeBitrate(12_500_000)).toBe('12.5 Mbps');
    expect(describeBitrate(4_099_999)).toBe('4.1 Mbps');
  });

  it('names the ceiling for this codec and size where the bitrate is over it', () => {
    expect(refusalNotice({ accepted: false, limit: 200e6, acceleration: false }, asked)).toBe(
      'H.264 (AVC) at 320×180 takes at most 200 Mbps in this browser. Lower the bitrate, or choose another codec.',
    );
  });

  it('points at the choice of encoder where that is what stands in the way', () => {
    const verdict = { accepted: false, limit: null, acceleration: true } as const;
    expect(refusalNotice(verdict, { ...asked, hardware: 'prefer-hardware' })).toBe(
      'This browser has no GPU encoder for H.264 (AVC) at 320×180. Set Acceleration to Automatic.',
    );
    expect(refusalNotice(verdict, { ...asked, hardware: 'prefer-software' })).toBe(
      'This browser has no software encoder for H.264 (AVC) at 320×180. Set Acceleration to Automatic.',
    );
  });

  it('says what was refused where neither explains it', () => {
    expect(refusalNotice({ accepted: false, limit: null, acceleration: false }, asked)).toBe(
      'This browser’s H.264 (AVC) encoder does not take 320×180 at 400 Mbps. Choose another codec, size or frame rate.',
    );
  });
});

describe('an export that ended without a file', () => {
  it('says what to do about a full disk, and otherwise what the browser said', () => {
    expect(whyExportFailed(new DOMException('Quota.', 'QuotaExceededError'))).toBe(
      'The disk you are saving to is full. Make room on it or choose another one, then export again.',
    );
    expect(whyExportFailed(new Error('The encoder stopped.'))).toBe('The encoder stopped.');
    for (const nothing of [new Error(), null, 'oops'])
      expect(whyExportFailed(nothing)).toBe('The browser gave no reason.');
  });
});
