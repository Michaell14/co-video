import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyEdits,
  ASSET_DEFAULTS,
  emptyProject,
  makeClip,
  makeTrack,
  sourceTimeAt,
  viewOf,
  type Asset,
  type Clip,
  type Edit,
  type ID,
  type Project,
} from '@tandem/core';
import {
  fileNotice,
  lossInside,
  missingShare,
  moreClips,
  pictureLossChip,
  pictureLossNotice,
  pictureLossSpoken,
  soundLossNotice,
  soundLossSpoken,
} from '../src/features/library/fault';
import { endTogether } from '../src/features/inspector/PictureTrouble';
import { chipsOf, compoundFacts } from '../src/features/timeline/compoundChips';
import { describeClip } from '../src/features/timeline/describe';
import { FilmstripCache, TimelineMedia } from '../src/features/timeline/mediaCache';
import { missingParts } from '../src/features/timeline/missingParts';
import { gravestGap, PictureMarks } from '../src/features/timeline/pictureLoss';
import { staged } from './compound-stage';

const CAUSE = 'EncodingError: Decoding error.';

/**
 * Thirty frames a second. The file `file` lasts twenty seconds, and on V1 lies the clip `take` of it,
 * its seconds 2 to 10, over the frames 60 to 300 of the timeline.
 */
function project(clip: Partial<Clip> = {}, asset: Partial<Asset> = {}): Project {
  return applyEdits(emptyProject(), [
    {
      op: 'addAsset',
      asset: { ...ASSET_DEFAULTS, id: 'file', name: 'take.mp4', kind: 'video', duration: 20, ...asset },
    },
    { op: 'addTrack', track: { ...makeTrack('video', 0), id: 'v1' } },
    { op: 'addTrack', track: { ...makeTrack('audio', 0), id: 'a1' } },
    {
      op: 'addClip',
      clip: makeClip('video', 'v1', {
        id: 'take',
        name: 'take.mp4',
        assetId: 'file',
        start: 60,
        duration: 240,
        sourceIn: 2,
        ...clip,
      }),
    },
  ]);
}

const marks = () => new PictureMarks(() => {});

const gaps = (known: PictureMarks, p: Project, id: ID = 'take'): string[] =>
  known.of(p.clips[id], p).map((gap) => `${gap.lost} ${gap.from}-${gap.to}${gap.cut ? ' cut' : ''}`);

describe('picture a clip is without', () => {
  it('is where the clip shows the damaged part of its file, however it was cut since', () => {
    const known = marks();
    known.files.lose('file', { from: 5, to: 6.5, cause: CAUSE });
    const p = project();
    expect(known.of(p.clips.take, p)).toEqual([
      { lost: 'stretch', from: 150, to: 195, assetId: 'file', cut: false, cause: CAUSE },
    ]);
    expect(gaps(known, project({ start: 0 }))).toEqual(['stretch 90-135']);
    // It ends in the middle of the damage, begins in it, lies in it, and has nothing of it.
    expect(gaps(known, project({ duration: 100 }))).toEqual(['rest 150-160']);
    expect(gaps(known, project({ sourceIn: 6 }))).toEqual(['stretch 60-75']);
    expect(gaps(known, project({ sourceIn: 5.5, duration: 20 }))).toEqual(['all 60-80']);
    expect(gaps(known, project({ duration: 90 }))).toEqual([]);
    expect(gaps(known, project({ sourceIn: 6.5 }))).toEqual([]);
  });

  it('follows the clock of the clip: sped up, backwards, along a ramp and as one held frame', () => {
    const known = marks();
    known.files.lose('file', { from: 5, to: 6 });
    expect(gaps(known, project({ speed: 2, duration: 120 }))).toEqual(['stretch 105-120']);
    // The file's seconds 2 to 10 from their end: second 6 is passed after four seconds.
    expect(gaps(known, project({ reverse: true }))).toEqual(['stretch 180-210']);
    expect(gaps(known, project({ freeze: true, sourceIn: 5.5 }))).toEqual(['all 60-300']);
    expect(gaps(known, project({ freeze: true, sourceIn: 4 }))).toEqual([]);
    // From normal speed at second 2 to four times that at second 10, forwards and backwards.
    for (const reverse of [false, true]) {
      const p = project({
        ramp: [
          { m: 2, v: 1 },
          { m: 10, v: 4 },
        ],
        duration: 100,
        reverse,
      });
      const [gap] = known.of(p.clips.take, p);
      const second = (frame: number) => sourceTimeAt(p.clips.take, frame - 60, p);
      const inside = [gap.from, gap.to - 1].map(second);
      const outside = [gap.from - 1, gap.to].map(second);
      expect(inside.every((s) => s >= 5 && s < 6)).toBe(true);
      expect(outside.some((s) => s >= 5 && s < 6)).toBe(false);
    }
  });

  it('is everything from where a file was cut off, which its asset says before anything is played', () => {
    const p = project({}, { videoEnds: 7 });
    const known = marks();
    expect(gaps(known, p)).toEqual(['rest 210-300 cut']);
    expect(gaps(known, project({ sourceIn: 12 }, { videoEnds: 7 }))).toEqual(['all 60-300 cut']);
    expect(gaps(known, project({ reverse: true }, { videoEnds: 7 }))).toEqual(['stretch 60-150 cut']);
    // Past the end of the file a clip holds the last frame, which is one of those that are missing.
    expect(gaps(known, project({ sourceIn: 25 }, { videoEnds: 7 }))).toEqual(['all 60-300 cut']);
    expect(gaps(known, project({ sourceIn: 25 }))).toEqual([]);
    // The preview finds the same, and it is not said twice.
    known.files.lose('file', { from: 7, to: Infinity, cut: true });
    expect(gaps(known, p)).toEqual(['rest 210-300 cut']);
    expect(known.ofFile(p.assets.file)).toHaveLength(1);
  });

  it('is the end of the file where that is damaged, for a clip that holds its last frame', () => {
    const known = marks();
    // What is damaged there ends with a frame that lasts a little longer than the file says it does.
    known.files.lose('file', { from: 19, to: 20.02 });
    expect(gaps(known, project({ sourceIn: 25 }))).toEqual(['all 60-300']);
    expect(gaps(known, project({ sourceIn: 17 }))).toEqual(['rest 120-300']);
  });

  it('is worked out anew when the file or the frames of the project are others', () => {
    const known = marks();
    const p = project({}, { videoEnds: 7 });
    expect(gaps(known, p)).toEqual(['rest 210-300 cut']);
    const slower = applyEdits(p, [{ op: 'settings', patch: { fpsNum: 24 } }]);
    expect(slower.clips.take).toBe(p.clips.take);
    expect(gaps(known, slower)).toEqual(['rest 180-300 cut']);
    const other = applyEdits(slower, [{ op: 'updateAsset', id: 'file', patch: { videoEnds: 8 } }]);
    expect(other.clips.take).toBe(p.clips.take);
    expect(gaps(known, other)).toEqual(['rest 204-300 cut']);
  });

  it('is told of as it changes, and taken back when the picture turns out to be there', () => {
    const told: ID[] = [];
    const known = new PictureMarks((id) => told.push(id));
    const p = project();
    expect(known.of(p.clips.take, p)).toBe(known.of(p.clips.take, p));
    known.files.lose('file', { from: 5, to: Infinity });
    expect(gaps(known, p)).toEqual(['rest 150-300']);
    // Asked again of the same clip, it is the same answer and not another like it.
    expect(known.of(p.clips.take, p)).toBe(known.of(p.clips.take, p));
    known.files.shown('file', 6, 6.04);
    expect(gaps(known, p)).toEqual(['stretch 150-180']);
    known.files.forget('file');
    expect(gaps(known, p)).toEqual([]);
    expect(told).toEqual(['file', 'file', 'file']);
  });

  it('is one where two stretches all but touch on the timeline, and the gravest is the one that is marked', () => {
    const known = marks();
    known.files.lose('file', { from: 3, to: 4 });
    known.files.lose('file', { from: 4.1, to: 5 });
    known.files.lose('file', { from: 9, to: Infinity });
    const p = project();
    expect(gaps(known, p)).toEqual(['stretch 90-150', 'rest 270-300']);
    expect(gravestGap(known.of(p.clips.take, p))?.from).toBe(270);
    expect(gravestGap([])).toBeNull();
  });
});

describe('picture a compound clip is without', () => {
  // At thirty frames a second: inside lie `b` over 200–260 (the file `inner` from its second 0) and `c`
  // over 260–320 (the same from its second 2), and the picture of it lies over 200–320.
  const { store, seq, pic } = staged();
  const p = store.get();
  const known = () => {
    const m = marks();
    m.files.lose('inner', { from: 0.5, to: 1 });
    return m;
  };
  const change = (id: ID, patch: Partial<Clip>, on = p): Project =>
    applyEdits(on, [{ op: 'updateClip', id, patch }]);

  it('is what the clips inside are without, where it shows them', () => {
    const m = known();
    expect(gaps(m, p, pic)).toEqual(['stretch 215-230']);
    m.files.lose('inner', { from: 3, to: Infinity });
    expect(gaps(m, p, pic)).toEqual(['stretch 215-230', 'rest 290-320']);
    expect(m.of(p.clips[pic], p)[0].assetId).toBe('inner');
    // Moved, trimmed at its front, twice as fast, and backwards.
    expect(gaps(m, change(pic, { start: 300 }), pic)).toEqual(['stretch 315-330', 'rest 390-420']);
    const { sourceIn } = p.clips[pic];
    expect(gaps(known(), change(pic, { sourceIn: sourceIn + 20 / 30, duration: 100 }), pic)).toEqual([
      'stretch 200-210',
    ]);
    expect(gaps(known(), change(pic, { speed: 2, duration: 60 }), pic)).toEqual(['stretch 208-215']);
    expect(gaps(known(), change(pic, { reverse: true }), pic)).toEqual(['stretch 290-305']);
  });

  it('is said of the clip itself when the compound clip is opened', () => {
    const inside = viewOf(p, seq);
    expect(gaps(known(), inside, 'b')).toEqual(['stretch 215-230']);
    expect(gaps(known(), inside, 'c')).toEqual([]);
  });

  it('leaves out what would not be seen: a clip that is switched off, a track that is hidden', () => {
    const m = known();
    const into = (edits: Edit[]) => applyEdits(viewOf(p, seq), edits);
    const off = into([{ op: 'updateClip', id: 'b', patch: { enabled: false } }]);
    expect(gaps(m, viewOf(off, 'main'), pic)).toEqual([]);
    const track = viewOf(p, seq).clips.b.trackId;
    const hidden = into([{ op: 'updateTrack', id: track, patch: { hidden: true } }]);
    expect(gaps(m, viewOf(hidden, 'main'), pic)).toEqual([]);
    expect(gaps(m, p, pic)).toEqual(['stretch 215-230']);
  });

  it('is that of what lies inside now', () => {
    const m = known();
    expect(gaps(m, p, pic)).toEqual(['stretch 215-230']);
    const inside = viewOf(p, seq);
    const moved = applyEdits(inside, [{ op: 'updateClip', id: 'b', patch: { sourceIn: 0.2 } }]);
    const outside = viewOf(moved, 'main');
    expect(outside.clips[pic]).toBe(p.clips[pic]);
    expect(gaps(m, outside, pic)).toEqual(['stretch 209-224']);
  });

  it('is nothing where the compound clip shows nothing: it lies in itself', () => {
    const inside = viewOf(p, seq);
    const track = inside.clips.b.trackId;
    const itself = makeClip('video', track, {
      id: 'round',
      start: 320,
      duration: 60,
      sourceIn: 200 / 30,
      seqId: seq,
    });
    const round = viewOf(applyEdits(inside, [{ op: 'addClip', clip: itself }]), 'main');
    const longer = change(pic, { duration: 260 }, round);
    expect(gaps(known(), longer, pic)).toEqual(['stretch 215-230']);
  });

  it('is not looked for without end in one of very many clips', () => {
    const many = (id: ID, within: Partial<Clip>, on: Project): Project => {
      const track = { ...makeTrack('video', 0), id: `${id}-v`, seq: id };
      const clips = Array.from({ length: 200 }, (_, i) =>
        makeClip('video', track.id, { id: `${id}-${i}`, start: i, duration: 1, ...within }),
      );
      return applyEdits(on, [
        { op: 'addSequence', sequence: { ...on.sequences[seq], id, name: id } },
        { op: 'addTrack', track },
        ...clips.map((clip): Edit => ({ op: 'addClip', clip })),
      ]);
    };
    // Two hundred that each show two hundred, one on the other.
    const both = many(
      'outer',
      { seqId: 'inner' },
      many('inner', { assetId: 'inner', sourceIn: 0.6, start: 0 }, p),
    );
    const m = known();
    const asked = vi.spyOn(m.files, 'of');
    expect(gaps(m, change(pic, { seqId: 'outer', sourceIn: 0, duration: 200 }, both), pic)).toHaveLength(1);
    expect(asked.mock.calls.length).toBeLessThan(25_000);
  });

  it('is known of a file that was cut off, whose asset alone says so', () => {
    const cut = applyEdits(p, [{ op: 'updateAsset', id: 'inner', patch: { videoEnds: 1 } }]);
    // `b` stops after a second, and all of `c` lies behind that.
    expect(gaps(marks(), cut, pic)).toEqual(['rest 230-320 cut']);
  });

  it('is on its chip and in its read-out', () => {
    const facts = compoundFacts(p, p.clips[pic])!;
    const [chip] = chipsOf(p.clips[pic], facts, {
      missing: false,
      undecodable: false,
      gap: null,
      soundLost: null,
      pictureLost: 'stretch',
      lossCut: false,
      overlapping: false,
      drift: null,
      speed: null,
      speeds: null,
    });
    expect([chip.id, chip.texts, chip.warn]).toEqual(['lost', ['Picture gap', ''], true]);
    expect(chip.tip).toBe(
      'A file inside is damaged, so a part of its picture is missing; replace the file to see it.',
    );
    const lost = { pictureLost: { lost: 'rest' as const, from: 230, cut: true } };
    expect(describeClip(p.clips[pic], 'V1', p.settings, lost, facts)).toContain(
      'a file inside is incomplete, its picture ends at 0:07.20',
    );
  });
});

describe('sound of a file that was cut off', () => {
  const media = () => new TimelineMedia(async () => null);
  vi.stubGlobal('requestAnimationFrame', () => 0);

  /** `project` with the sound of the same seconds of the file on A1. */
  const heard = (asset: Partial<Asset>, clip: Partial<Clip> = {}): Project => {
    const p = project({}, asset);
    const sound = { ...p.clips.take, id: 'snd', type: 'audio' as const, trackId: 'a1', ...clip };
    return applyEdits(p, [{ op: 'addClip', clip: sound }]);
  };

  it('is known before it is played, with where it ends, and is no matter of a decoder', () => {
    const p = heard({ audioEnds: 7 });
    expect(media().soundLost(p.clips.snd, p)).toEqual([
      { lost: 'rest', frame: 210, to: 300, cause: '', cut: true },
    ]);
    const late = heard({ audioEnds: 7 }, { sourceIn: 12 });
    expect(media().soundLost(late.clips.snd, late)[0]).toMatchObject({ lost: 'all', frame: 60 });
    const back = heard({ audioEnds: 7 }, { reverse: true });
    expect(media().soundLost(back.clips.snd, back)[0]).toMatchObject({ lost: 'stretch', frame: 60, to: 150 });
    const whole = heard({});
    expect(media().soundLost(whole.clips.snd, whole)).toEqual([]);
  });

  it('is not said once more when it is played, and is by a file nobody knew it of', () => {
    const problem = {
      clipId: 'snd',
      assetId: 'file',
      reason: 'decode-error',
      lost: 'stretch',
      at: 7,
      cut: true,
      cause: '',
    } as const;
    const known = media();
    const p = heard({ audioEnds: 7 });
    known.heard(problem, p);
    expect(known.soundLost(p.clips.snd, p)).toHaveLength(1);
    const other = media();
    const q = heard({});
    other.heard(problem, q);
    expect(other.soundLost(q.clips.snd, q)).toEqual([{ lost: 'rest', frame: 210, cause: '', cut: true }]);
  });

  it('is found out when the file is opened, by a project that does not say so, and forgotten with the file', () => {
    const m = media();
    const p = heard({});
    const told = vi.fn();
    m.subscribeFaults(told);
    const opened = { video: {}, videoDecodable: true, audio: {}, audioDecodable: true };
    // What the filmstrip and the waveform do with each file they open.
    m['noteFault']('file', { ...opened, videoEnds: 8, audioEnds: 7 } as never);
    expect(told).toHaveBeenCalled();
    expect(m.endOf(p.assets.file)).toBe(7);
    expect(m.soundLost(p.clips.snd, p)).toMatchObject([{ lost: 'rest', frame: 210, cut: true }]);
    expect(m.pictureLost(p.clips.take, p)).toMatchObject([{ lost: 'rest', from: 240, cut: true }]);
    m.refresh('file');
    expect(m.endOf(p.assets.file)).toBeNull();
    expect(m.soundLost(p.clips.snd, p)).toEqual([]);
    expect(m.pictureLost(p.clips.take, p)).toEqual([]);
  });

  it('is what a compound clip that plays it is without', () => {
    const { store, snd, seq } = staged();
    const p = applyEdits(store.get(), [{ op: 'updateAsset', id: 'inner', patch: { audioEnds: 2 } }]);
    expect(media().soundLost(p.clips[snd], p)).toEqual([
      { lost: 'rest', frame: 260, to: 320, cause: '', cut: true },
    ]);
    // Of a part of it, only what is heard there. And where two sounds inside end, the first of them.
    const part = applyEdits(p, [
      { op: 'updateClip', id: snd, patch: { sourceIn: p.clips[snd].sourceIn + 80 / 30, duration: 20 } },
    ]);
    expect(media().soundLost(part.clips[snd], part)).toEqual([
      { lost: 'all', frame: 200, to: 220, cause: '', cut: true },
    ]);
    const inside = Object.values(viewOf(p, seq).clips).find((c) => c.type === 'audio')!;
    const later = { ...inside, id: 'later', start: 240, duration: 80, sourceIn: 0 };
    const two = applyEdits(p, [{ op: 'addClip', clip: later }]);
    expect(media().soundLost(two.clips[snd], two)).toMatchObject([{ frame: 260, to: 320 }]);
  });
});

describe('a shot whose picture and sound end at one place', () => {
  vi.stubGlobal('requestAnimationFrame', () => 0);

  it('is spoken of once, unless the two are of two shots or of two files', () => {
    const p = applyEdits(project({ linkId: 'shot' }, { videoEnds: 8, audioEnds: 8.2 }), []);
    const { take } = p.clips;
    const sound = { ...take, id: 'snd', type: 'audio' as const, trackId: 'a1' };
    const media = new TimelineMedia(async () => null);
    const together = (snd: Clip, asset: Partial<Asset> = {}) => {
      const q = applyEdits(p, [
        { op: 'updateAsset', id: 'file', patch: asset },
        { op: 'addClip', clip: snd },
      ]);
      return [...endTogether(media, [q.clips.take, q.clips.snd], q)].sort();
    };
    expect(together(sound)).toEqual(['snd', 'take']);
    expect(together({ ...sound, linkId: 'other' })).toEqual([]);
    expect(together({ ...sound, linkId: null })).toEqual([]);
    expect(together({ ...sound, assetId: 'music' })).toEqual([]);
    // Its sound goes on to the end.
    expect(together(sound, { audioEnds: undefined })).toEqual([]);
  });
});

describe('what is known to be missing in a stretch of the timeline', () => {
  vi.stubGlobal('requestAnimationFrame', () => 0);

  /** `project` with the sound of the take on A1, damaged at 5 to 6 and cut off at 8. */
  const both = (): { p: Project; media: TimelineMedia } => {
    const p = project({}, { videoEnds: 8, audioEnds: 8.2 });
    const sound = { ...p.clips.take, id: 'snd', type: 'audio' as const, trackId: 'a1' };
    const media = new TimelineMedia(async () => null);
    media.pictures.files.lose('file', { from: 5, to: 6, cause: CAUSE });
    return { p: applyEdits(p, [{ op: 'addClip', clip: sound }]), media };
  };

  it('is listed in the order of the timeline, the picture and the sound of each clip', () => {
    const { p, media } = both();
    const of = { clipId: 'take', name: 'take.mp4', assetId: 'file', file: 'take.mp4', part: 'picture' };
    expect(missingParts(p, media)).toEqual([
      { ...of, from: 150, to: 180, lost: 'stretch', cut: false, cause: CAUSE },
      { ...of, from: 240, to: 300, lost: 'rest', cut: true, cause: '' },
      { ...of, clipId: 'snd', part: 'sound', from: 246, to: 300, lost: 'rest', cut: true, cause: '' },
    ]);
  });

  it('is only what lies in the stretch, and ends where that does', () => {
    const { p, media } = both();
    const range = (from: number, to: number) =>
      missingParts(p, media, from, to).map((m) => `${m.part} ${m.from}-${m.to}`);
    expect(range(160, 250)).toEqual(['picture 160-180', 'picture 240-250', 'sound 246-250']);
    expect(range(180, 240)).toEqual([]);
    expect(range(300, 400)).toEqual([]);
  });

  it('leaves out what is not seen or heard anyway', () => {
    const { p, media } = both();
    const with_ = (...edits: Edit[]) => missingParts(applyEdits(p, edits), media).map((m) => m.part);
    expect(with_({ op: 'updateTrack', id: 'v1', patch: { hidden: true } })).toEqual(['sound']);
    expect(with_({ op: 'updateTrack', id: 'a1', patch: { muted: true } })).toEqual(['picture', 'picture']);
    expect(with_({ op: 'updateClip', id: 'snd', patch: { audioMuted: true } })).toHaveLength(2);
    expect(with_({ op: 'updateClip', id: 'take', patch: { enabled: false } })).toEqual(['sound']);
  });

  it('has the sound that did not decode, as far as the mixer could say where', () => {
    const { p, media } = both();
    media.heard(
      {
        clipId: 'snd',
        assetId: 'file',
        reason: 'decode-error',
        lost: 'stretch',
        at: 100 / 30,
        cause: CAUSE,
      },
      p,
    );
    expect(missingParts(p, media)[0]).toMatchObject({ part: 'sound', from: 100, to: null, cut: false });
  });

  it('goes into compound clips, and names the file inside', () => {
    const { store, pic } = staged();
    const media = new TimelineMedia(async () => null);
    media.pictures.files.lose('inner', { from: 0.5, to: 1 });
    expect(missingParts(store.get(), media)).toEqual([
      {
        part: 'picture',
        clipId: pic,
        name: 'Scene',
        assetId: 'inner',
        file: 'inner.mp4',
        from: 215,
        to: 230,
        lost: 'stretch',
        cut: false,
        cause: '',
      },
    ]);
  });
});

/**
 * What the fake decoder is asked for, and the seconds at which it breaks, at which it gives nothing, and
 * at which the file is taken from it.
 */
const film = {
  asked: [] as number[],
  breaks: [] as number[],
  blank: [] as number[],
  gone: [] as number[],
  opened: 0,
};

vi.mock('@tandem/engine', async (original) => {
  const real = await original<typeof import('@tandem/engine')>();
  class CanvasSink {
    constructor() {
      film.opened++;
    }
    async *canvasesAtTimestamps(times: number[]) {
      for (const t of times) {
        film.asked.push(t);
        if (film.gone.includes(t))
          throw Object.assign(new Error('Input has been disposed.'), { name: 'InputDisposedError' });
        if (film.breaks.some((b) => Math.abs(b - t) < 0.01)) throw new Error('Decoding error.');
        yield film.blank.includes(t) ? null : { canvas: { t } };
      }
    }
  }
  return { ...real, CanvasSink };
});

describe('the filmstrip of a file that is not perfect', () => {
  afterEach(() => vi.unstubAllGlobals());

  const strip = (shownAt?: (id: string, t: number) => number | null) => {
    vi.stubGlobal('requestAnimationFrame', () => 0);
    vi.stubGlobal('createImageBitmap', async (c: { t: number }) => ({ t: c.t, close() {} }));
    Object.assign(film, { asked: [], breaks: [], blank: [], gone: [], opened: 0 });
    const library = { get: async () => ({ video: {}, videoDecodable: true, videoStart: 0 }) };
    return new FilmstripCache(library as never, undefined, shownAt);
  };
  const settled = () => new Promise((done) => setTimeout(done, 30));
  const at = (f: FilmstripCache, t: number) => (f.get('file', t, 1) as unknown as { t: number } | null)?.t;

  it('loses the thumbnails that do not decode and no others, and does not ask for them again', async () => {
    const f = strip();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    film.breaks = [3];
    for (let t = 0; t < 6; t++) at(f, t);
    await settled();
    // In place of the one that is lost stands the nearest there is, as for one that is still to come.
    expect([0, 1, 2, 3, 4, 5].map((t) => at(f, t))).toEqual([0, 1, 2, 0, 4, 5]);
    await settled();
    expect(film.asked.filter((t) => t === 3)).toHaveLength(2);
    expect(console.warn).toHaveBeenCalledTimes(1);
    // Another file, or the same one again, is another chance.
    film.breaks = [];
    f.forget('file');
    at(f, 3);
    await settled();
    expect(at(f, 3)).toBe(3);
  });

  it('asks again for those that were not made because the file was closed meanwhile', async () => {
    const f = strip();
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    warned.mockClear();
    film.gone = [1];
    for (let t = 0; t < 3; t++) at(f, t);
    await settled();
    film.gone = [];
    for (let t = 0; t < 3; t++) at(f, t);
    await settled();
    expect([0, 1, 2].map((t) => at(f, t))).toEqual([0, 1, 2]);
    expect(warned).not.toHaveBeenCalled();
  });

  it('does not ask again and again for one of which the decoder says nothing', async () => {
    const f = strip();
    film.blank = [0, 1];
    for (let paint = 0; paint < 4; paint++) {
      for (let t = 0; t < 3; t++) at(f, t);
      await settled();
    }
    expect(film.asked).toEqual([0, 1, 2]);
    expect(at(f, 0)).toBeUndefined();
    expect(at(f, 2)).toBe(2);
  });

  it('shows the last good picture where the file is known to have none, as the viewer does', async () => {
    const known = marks();
    known.files.lose('file', { from: 2, to: 4 });
    const f = strip((id, t) => known.shownAt(id, t));
    for (let t = 0; t < 6; t++) at(f, t);
    await settled();
    expect([0, 1, 2, 3, 4, 5].map((t) => at(f, t))).toEqual([0, 1, 1.999, 1.999, 4, 5]);
    // Once it is known better, they are made again.
    known.files.forget('file');
    f.revise('file');
    at(f, 2);
    await settled();
    expect(at(f, 2)).toBe(2);
    expect(at(f, 1)).toBe(1);
  });

  it('shows nothing where there is no good picture in front', async () => {
    const known = marks();
    known.files.lose('file', { from: 0, to: 2 });
    const f = strip((id, t) => known.shownAt(id, t));
    for (let t = 0; t < 4; t++) at(f, t);
    await settled();
    expect(film.asked).toEqual([2, 3]);
    expect([0, 1, 2].map((t) => at(f, t))).toEqual([undefined, undefined, 2]);
  });
});

describe('the words for it', () => {
  it('are a mark of two words, a part of a read-out, and a sentence', () => {
    expect((['stretch', 'rest', 'all'] as const).map(pictureLossChip)).toEqual([
      'Picture gap',
      'Picture stops',
      'No picture',
    ]);
    expect(pictureLossSpoken('stretch', '0:05.00', false)).toBe(
      'a stretch of its picture from 0:05.00 is damaged',
    );
    expect(pictureLossSpoken('rest', '0:07.00', true)).toBe(
      'its file is incomplete, its picture ends at 0:07.00',
    );
    expect(pictureLossNotice('stretch', null, false)).toBe(
      'A stretch of the picture of this clip is damaged. The last good frame is held there.',
    );
    expect(pictureLossNotice('rest', 'take.mp4', true)).toBe(
      'The file of “take.mp4” is incomplete: its picture ends too early. Its last frame is held from there.',
    );
    expect(soundLossNotice('rest', null, true)).toBe(
      'The file of this clip is incomplete: its sound ends too early. The clip is silent from there.',
    );
    expect(soundLossSpoken('rest', '0:07.00', true)).toBe(
      'its file is incomplete, its sound ends at 0:07.00',
    );
    expect(pictureLossNotice('stretch', null, true)).toBe(
      'The file of this clip is incomplete: a stretch of its picture is missing.',
    );
    expect(pictureLossNotice('all', null, true)).toBe(
      'The file of this clip is incomplete, and the part this clip shows is missing.',
    );
    expect(pictureLossSpoken('all', '0:07.00', false)).toBe('this part of its file is damaged, no picture');
    expect(pictureLossSpoken('all', '0:07.00', false, true)).toBe('the file inside is damaged, no picture');
    expect(lossInside('picture', 'take.mp4', true)).toBe(
      '“take.mp4” inside is incomplete: a part of its picture is missing.',
    );
    expect(lossInside('sound', 'take.mp4', false)).toBe(
      '“take.mp4” inside is damaged: a part of its sound is missing.',
    );
  });

  it('go for one clip more as well as for many', () => {
    expect(moreClips(1)).toBe('The same goes for 1 more of the selected clips.');
    expect(moreClips(12)).toBe('The same goes for 12 more of the selected clips.');
  });

  it('say how much of a file is missing as one would say it', () => {
    const said = (ends: number) => missingShare(100, ends);
    expect(said(50)).toBe('about half of it is missing, from 0:50 on');
    expect(said(74)).toBe('about a quarter of it is missing, from 1:14 on');
    expect(said(97)).toBe('the end of it is missing, from 1:37 on');
    expect(said(0)).toBe('almost all of it is missing, from 0:00 on');
    expect(said(25)).toBe('about three quarters of it is missing, from 0:25 on');
    expect(said(68)).toBe('about a third of it is missing, from 1:08 on');
    // To the second that is nearest.
    expect(said(59.7)).toBe('about a third of it is missing, from 1:00 on');
    expect(said(60.4)).toBe('about a third of it is missing, from 1:00 on');
    expect(fileNotice({ duration: 100 }, 40, true)).toBe(
      'Incomplete: about two thirds of it is missing, from 0:40 on',
    );
    expect(fileNotice({ duration: 100 }, null, true)).toBe('Damaged: a part of its picture is missing');
    expect(fileNotice({ duration: 100 }, null, false)).toBeNull();
  });
});
