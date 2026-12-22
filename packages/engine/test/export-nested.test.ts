/**
 * The pre-flight of an export and compound clips: which files it finds to be needed, under which
 * clip it tells of them, and at which frame. Nothing is rendered and no file is opened: the
 * resolver here has no file at all, so every file the pre-flight looks for comes back as missing,
 * and the list of warnings is the list of what it looked for.
 */
import { describe, expect, it } from 'vitest';
import {
  applyEdits,
  ASSET_DEFAULTS,
  audibleTracks,
  clipEnd,
  DEFAULT_GRADE,
  emptyProject,
  framesToSeconds,
  makeClip,
  makeTrack,
  MAX_NEST,
  resolveFrame,
  sequenceEnd,
  viewOf,
  type Asset,
  type Clip,
  type ClipLayer,
  type Edit,
  type FrameDesc,
  type Project,
  type Track,
} from '@tandem/core';
import { checkExportMedia, type ExportSettings } from '../src/export';

const FPS = 30;
const projectSettings = { width: 320, height: 180, fpsNum: FPS, fpsDen: 1 };

const exportSettings = (patch: Partial<ExportSettings> = {}): ExportSettings => ({
  container: 'mp4',
  videoCodec: 'avc',
  audioCodec: 'aac',
  width: 320,
  height: 180,
  fpsNum: FPS,
  fpsDen: 1,
  videoBitrate: 1_000_000,
  audioBitrate: 96_000,
  range: null,
  includeVideo: true,
  includeAudio: true,
  dynamicRange: 'sdr',
  keyFrameInterval: 2,
  hardwareAcceleration: 'no-preference',
  ...patch,
});

/**
 * What the pre-flight looked for: `clip file part@frame`, in the order it tells of them. A compound
 * clip that draws nothing is told of beside the files, as `clip why compound@frame`.
 */
async function looked(p: Project, patch: Partial<ExportSettings> = {}): Promise<string[]> {
  const warnings = await checkExportMedia(p, async () => null, exportSettings(patch));
  for (const w of warnings) {
    if (w.part === 'compound') expect(w.assetId).toBe('');
    else expect(w.reason).toBe('missing');
  }
  return warnings.map(
    (w) => `${w.clipId} ${w.part === 'compound' ? w.reason : w.assetId} ${w.part}@${w.frame}`,
  );
}

const asset = (id: string, kind: Asset['kind'] = 'video'): Asset => ({
  ...ASSET_DEFAULTS,
  id,
  name: `${id}.bin`,
  kind,
  duration: kind === 'video' || kind === 'audio' ? 60 : 0,
  hasVideo: kind === 'video',
  hasAudio: kind === 'video' || kind === 'audio',
});

const add = (clip: Clip): Edit => ({ op: 'addClip', clip });
const sequence = (id: string): Edit => ({ op: 'addSequence', sequence: { id, name: id, createdAt: 0 } });
const tracks = (seq: string, n = 3, patch: Partial<Track> = {}): Track[] =>
  Array.from({ length: n }, (_, i) => ({ ...makeTrack('video', i, undefined, seq), ...patch }));
const video = (id: string, trackId: string, assetId: string, start: number, duration: number, init = {}) =>
  makeClip('video', trackId, { id, assetId, start, duration, ...init });
/** A clip that shows the sequence `seq` from its frame `from` on. */
const instance = (
  id: string,
  trackId: string,
  seq: string,
  start: number,
  duration: number,
  from: number,
  init: Partial<Clip> = {},
): Clip =>
  makeClip('video', trackId, {
    id,
    seqId: seq,
    assetId: null,
    start,
    duration,
    sourceIn: framesToSeconds(from, emptyProject(projectSettings).settings),
    ...init,
  });

const base = (ids: string[]): Edit[] => ids.map((id) => ({ op: 'addAsset', asset: asset(id) }));

/**
 * What an export would meet, found the slow way: every frame of the range resolved as the export
 * resolves it, and for each file a layer needs the first frame at which a layer needs it, told
 * under the clip of the main timeline the layer is drawn through. And for each compound clip that
 * has no frame to draw, however deep it lies, why it has none, told in the same way.
 */
function met(p: Project, from = 0, to = sequenceEnd(p)): string[] {
  const first = new Map<string, number>();
  const walk = (desc: FrameDesc, frame: number, through?: Clip, path: readonly string[] = []): void => {
    for (const layer of desc.layers) {
      for (const l of layer.kind === 'clip' ? [layer.layer] : [layer.a, layer.b]) {
        if (!l) continue;
        const top = through ?? l.clip;
        const note = (assetId: string, part: string): void => {
          const key = `${top.id} ${assetId} ${part}`;
          if (!first.has(key)) first.set(key, frame);
        };
        const { clip }: ClipLayer = l;
        if (l.inner !== undefined) {
          const seq = clip.seqId as string;
          if (l.inner) walk(l.inner, frame, top, [...path, seq]);
          else if (!Object.hasOwn(p.sequences, seq)) note('missing', 'compound');
          else note(path.includes(seq) || seq === 'main' ? 'loop' : 'deep', 'compound');
        } else if ((clip.type === 'video' || clip.type === 'image') && clip.assetId)
          note(clip.assetId, clip.type);
        if (clip.grade?.lutId) note(clip.grade.lutId, 'lut');
      }
    }
  };
  for (let f = from; f < to; f++) walk(resolveFrame(p, f), f);
  return Array.from(first, ([key, frame]) => `${key}@${frame}`).sort();
}

describe('a project without compound clips', () => {
  /** The files an export needs as they were found before there were compound clips, word for word. */
  function before(project: Project, settings: ExportSettings, hasSound: boolean): string[] {
    const startFrame = Math.max(0, settings.range?.in ?? 0);
    const endFrame = Math.max(
      startFrame,
      Math.min(settings.range?.out ?? sequenceEnd(project), sequenceEnd(project)),
    );
    const audioOnly = settings.container === 'wav' || !settings.includeVideo;
    const wantAudio = settings.includeAudio && (audioOnly || hasSound);
    const audible = audibleTracks(project);
    const uses: { clip: Clip; assetId: string; part: string }[] = [];
    for (const clip of Object.values(project.clips)) {
      if (!clip.enabled || clip.start >= endFrame || clipEnd(clip) <= startFrame) continue;
      const track = project.tracks[clip.trackId];
      if (!track) continue;
      if (clip.type === 'audio') {
        if (wantAudio && clip.assetId && !clip.audioMuted && audible.has(track.id))
          uses.push({ clip, assetId: clip.assetId, part: 'audio' });
        continue;
      }
      if (audioOnly || track.hidden) continue;
      if ((clip.type === 'video' || clip.type === 'image') && clip.assetId)
        uses.push({ clip, assetId: clip.assetId, part: clip.type });
      if (clip.grade?.lutId) uses.push({ clip, assetId: clip.grade.lutId, part: 'lut' });
    }
    uses.sort((a, b) => a.clip.start - b.clip.start);
    return uses.map(
      ({ clip, assetId, part }) => `${clip.id} ${assetId} ${part}@${Math.max(clip.start, startFrame)}`,
    );
  }

  it('is looked through exactly as before, in the same order, for every range and kind of export', async () => {
    const v = tracks('main', 3);
    v[2] = { ...v[2], hidden: true };
    const a = [makeTrack('audio', 0), { ...makeTrack('audio', 1), muted: true }];
    const look = { ...DEFAULT_GRADE, lutId: 'look' };
    const p = applyEdits(emptyProject(projectSettings), [
      ...base(['one', 'two', 'three']),
      { op: 'addAsset', asset: asset('still', 'image') },
      { op: 'addAsset', asset: asset('look', 'lut') },
      { op: 'addAsset', asset: asset('song', 'audio') },
      ...[...v, ...a].map((track): Edit => ({ op: 'addTrack', track })),
      // Added out of order, and several starting on the same frame.
      add(video('late', v[0].id, 'two', 60, 30, { grade: look })),
      add(video('first', v[0].id, 'one', 0, 30)),
      add(video('gap', v[0].id, 'three', 40, 10, { enabled: false })),
      add(makeClip('image', v[1].id, { id: 'pic', assetId: 'still', start: 0, duration: 45, grade: look })),
      add(makeClip('text', v[1].id, { id: 'title', start: 45, duration: 20 })),
      add(video('unseen', v[2].id, 'three', 0, 90)),
      add(makeClip('audio', a[0].id, { id: 'music', assetId: 'song', start: 0, duration: 90 })),
      add(
        makeClip('audio', a[0].id, { id: 'hush', assetId: 'one', start: 90, duration: 10, audioMuted: true }),
      ),
      add(makeClip('audio', a[1].id, { id: 'off', assetId: 'two', start: 0, duration: 90 })),
      add(makeClip('audio', a[0].id, { id: 'voice', assetId: 'three', start: 60, duration: 30 })),
    ]);
    const kinds: Partial<ExportSettings>[] = [
      {},
      { includeAudio: false },
      { includeVideo: false },
      { container: 'wav' },
      { range: { in: 10, out: 50 } },
      { range: { in: 45, out: 61 } },
      { range: { in: 70, out: 400 } },
      { range: { in: 20, out: 20 } },
      { range: { in: 95, out: 200 } },
      { range: { in: 300, out: 400 } },
    ];
    let found = 0;
    for (const patch of kinds) {
      const now = await looked(p, patch);
      expect(now, JSON.stringify(patch)).toEqual(before(p, exportSettings(patch), true));
      found += now.length;
    }
    // The comparison is of lists with something in them.
    expect(await looked(p)).toEqual([
      'first one video@0',
      'pic still image@0',
      'pic look lut@0',
      'music song audio@0',
      'late two video@60',
      'late look lut@60',
      'voice three audio@60',
    ]);
    expect(found).toBeGreaterThan(30);
  });
});

describe('files used inside a compound clip', () => {
  /**
   * The sequence X: `early` (file one) over its frames 100…130 and `later` (file two) over
   * 130…160 on one track, a still with a look above them over 110…150, and on a hidden track a
   * clip of file three. `main` puts clips on the main timeline.
   */
  function withX(main: (v: Track[]) => Clip[], more: Edit[] = []): Project {
    const v = tracks('main');
    const x = tracks('X');
    x[2] = { ...x[2], hidden: true };
    return applyEdits(emptyProject(projectSettings), [
      ...base(['one', 'two', 'three', 'four']),
      { op: 'addAsset', asset: asset('still', 'image') },
      { op: 'addAsset', asset: asset('look', 'lut') },
      ...v.map((track): Edit => ({ op: 'addTrack', track })),
      sequence('X'),
      ...x.map((track): Edit => ({ op: 'addTrack', track })),
      add(video('early', x[0].id, 'one', 100, 30)),
      add(video('later', x[0].id, 'two', 130, 30)),
      add(
        makeClip('image', x[1].id, {
          id: 'pic',
          assetId: 'still',
          start: 110,
          duration: 40,
          grade: { ...DEFAULT_GRADE, lutId: 'look' },
        }),
      ),
      add(video('unseen', x[2].id, 'three', 100, 60)),
      add(video('off', x[1].id, 'three', 150, 10, { enabled: false })),
      ...more,
      ...main(v).map(add),
    ]);
  }

  it('are found, told of under the clip that shows the compound, at the frame where each first shows', async () => {
    const p = withX((v) => [instance('show', v[0].id, 'X', 40, 60, 100)]);
    expect(await looked(p)).toEqual([
      'show one video@40',
      'show still image@50',
      'show look lut@50',
      'show two video@70',
    ]);
    expect((await looked(p)).sort()).toEqual(met(p));
    // The clip named is one of the main timeline, where it can be pointed at.
    for (const line of await looked(p)) expect(p.clips[line.split(' ')[0]]).toBeDefined();
  });

  it('are the same whichever timeline the project handed in shows', async () => {
    const p = withX((v) => [instance('show', v[0].id, 'X', 40, 60, 100)]);
    expect(await looked(viewOf(p, 'X'))).toEqual(await looked(p));
    expect(await looked(viewOf(p, 'X'), { range: { in: 60, out: 75 } })).toEqual(
      await looked(p, { range: { in: 60, out: 75 } }),
    );
  });

  it('are left alone where no clip shows them: trimmed away, out of the range, or only in the library', async () => {
    // Only the frames 135…149 of X.
    const trimmed = withX((v) => [instance('show', v[0].id, 'X', 0, 15, 135)]);
    expect(await looked(trimmed)).toEqual(['show two video@0', 'show still image@0', 'show look lut@0']);
    expect((await looked(trimmed)).sort()).toEqual(met(trimmed));
    // Of `early` its last frame only, and of `later` its first.
    const across = withX((v) => [instance('show', v[0].id, 'X', 0, 2, 129)]);
    expect((await looked(across)).filter((line) => line.endsWith('video@0'))).toEqual(['show one video@0']);
    expect((await looked(across)).sort()).toEqual(met(across));
    // The range of the export cuts as a trim does.
    const whole = withX((v) => [instance('show', v[0].id, 'X', 40, 60, 100)]);
    expect(await looked(whole, { range: { in: 75, out: 85 } })).toEqual([
      'show two video@75',
      'show still image@75',
      'show look lut@75',
    ]);
    expect(await looked(whole, { range: { in: 0, out: 40 } })).toEqual([]);
    expect(await looked(whole, { includeVideo: false })).toEqual([]);
    // No clip of the main timeline shows X at all.
    const unused = withX((v) => [video('plain', v[0].id, 'four', 0, 30)]);
    expect(await looked(unused)).toEqual(['plain four video@0']);
    // Nor is one that begins where the export ends.
    const after = withX((v) => [video('plain', v[0].id, 'four', 40, 30)]);
    expect(await looked(after, { range: { in: 0, out: 40 } })).toEqual([]);
  });

  it('are left alone behind a hidden track or a disabled clip, inside the compound clip or outside', async () => {
    const hidden = withX((v) => [instance('show', v[0].id, 'X', 0, 60, 100)]);
    const track = Object.values(hidden.tracks).find((t) => t.order === 0)!;
    const off = applyEdits(hidden, [{ op: 'updateTrack', id: track.id, patch: { hidden: true } }]);
    expect(await looked(off)).toEqual([]);
    const disabled = applyEdits(hidden, [{ op: 'updateClip', id: 'show', patch: { enabled: false } }]);
    expect(await looked(disabled)).toEqual([]);
    // File three is used in X only on its hidden track and by a disabled clip.
    expect((await looked(hidden)).some((line) => line.includes('three'))).toBe(false);
  });

  it('count once for each clip that shows the compound, however many clips in it use the file', async () => {
    const again = (v: Track[]): Clip[] => [
      instance('left', v[0].id, 'X', 0, 60, 100),
      instance('right', v[0].id, 'X', 60, 30, 100),
    ];
    // A second clip of file one in X, shown after the first.
    const p = withX(again);
    const x = Object.values(viewOf(p, 'X').tracks).find((t) => t.order === 1)!;
    const twice = applyEdits(p, [add(video('repeat', x.id, 'one', 150, 10))]);
    expect(met(twice)).toContain('left one video@0');
    expect(await looked(twice)).toEqual([
      'left one video@0',
      'left still image@10',
      'left look lut@10',
      'left two video@30',
      'right one video@60',
      'right still image@70',
      'right look lut@70',
    ]);
    expect((await looked(twice)).sort()).toEqual(met(twice));
  });

  it('are found at the right frame through a compound clip that is reversed, fast, slow or held', async () => {
    const cases: [string, Partial<Clip>, number, string[]][] = [
      // Backwards from frame 159 of X: file two first, then the still, then file one.
      [
        'reversed',
        { reverse: true },
        60,
        ['show two video@0', 'show still image@10', 'show look lut@10', 'show one video@30'],
      ],
      // Two frames of X to one of the timeline.
      [
        'fast',
        { speed: 2 },
        30,
        ['show one video@0', 'show still image@5', 'show look lut@5', 'show two video@15'],
      ],
      // And one to two.
      [
        'slow',
        { speed: 0.5 },
        120,
        ['show one video@0', 'show still image@20', 'show look lut@20', 'show two video@60'],
      ],
      // Its first frame, held: frame 100 of X and nothing after it.
      ['held', { freeze: true }, 60, ['show one video@0']],
    ];
    for (const [name, init, duration, want] of cases) {
      const p = withX((v) => [instance('show', v[0].id, 'X', 0, duration, 100, init)]);
      expect(await looked(p), name).toEqual(want);
      expect((await looked(p)).sort(), name).toEqual(met(p));
    }
    // Moved along the timeline and cut by the range, backwards: frames 149 down to 130 of X.
    const p = withX((v) => [instance('show', v[0].id, 'X', 200, 60, 100, { reverse: true })]);
    const range = { in: 210, out: 230 };
    expect(await looked(p, { range })).toEqual([
      'show two video@210',
      'show still image@210',
      'show look lut@210',
    ]);
    expect((await looked(p, { range })).sort()).toEqual(met(p, 210, 230));
  });

  it('a look on the compound clip itself is the clip’s own file', async () => {
    const p = withX((v) => [
      instance('show', v[0].id, 'X', 0, 10, 100, { grade: { ...DEFAULT_GRADE, lutId: 'look' } }),
    ]);
    expect(await looked(p)).toEqual(['show one video@0', 'show look lut@0']);
    expect((await looked(p)).sort()).toEqual(met(p));
  });

  it('a short clip that a fast compound clip steps over is checked all the same: it lies in what is shown', async () => {
    // Sixteen frames of X to one of the timeline: 100, 116, 132, 148. `brief` is frames 120…123.
    const x = tracks('X', 1);
    const p = applyEdits(
      withX((v) => [instance('show', v[0].id, 'X', 0, 4, 100, { speed: 16 })]),
      [{ op: 'addTrack', track: { ...x[0], order: 5 } }, add(video('brief', x[0].id, 'four', 120, 4))],
    );
    expect(met(p)).not.toContain('show four video@2');
    expect(await looked(p)).toContain('show four video@2');
  });
});

describe('compound clips inside compound clips', () => {
  /** Main shows X1, which shows X2, and so on down to `depth`; each sequence also has a clip of its own file. */
  function chain(depth: number, close?: string): Project {
    const edits: Edit[] = [...base(Array.from({ length: depth + 1 }, (_, i) => `file${i}`))];
    for (let level = 0; level <= depth; level++) {
      const seq = level === 0 ? 'main' : `X${level}`;
      if (level > 0) edits.push(sequence(seq));
      const [lower, upper] = tracks(seq, 2);
      edits.push({ op: 'addTrack', track: lower }, { op: 'addTrack', track: upper });
      edits.push(add(video(`clip${level}`, upper.id, `file${level}`, 0, 50)));
      // Each level shows the next from five frames in, and comes in five frames later.
      if (level < depth) edits.push(add(instance(`show${level + 1}`, lower.id, `X${level + 1}`, 5, 40, 5)));
      else if (close) edits.push(add(instance('back', lower.id, close, 0, 50, 0)));
    }
    return applyEdits(emptyProject(projectSettings), edits);
  }

  it('are followed to the bottom, every file told of under the clip of the main timeline', async () => {
    const p = chain(3);
    expect(await looked(p)).toEqual([
      'clip0 file0 video@0',
      'show1 file1 video@5',
      'show1 file2 video@5',
      'show1 file3 video@5',
    ]);
    expect((await looked(p)).sort()).toEqual(met(p));
    expect(await looked(chain(MAX_NEST))).toHaveLength(MAX_NEST + 1);
    expect((await looked(chain(MAX_NEST))).sort()).toEqual(met(chain(MAX_NEST)));
  });

  it('too deep to be drawn, a compound clip’s files are not needed', async () => {
    const p = chain(MAX_NEST + 1);
    const found = await looked(p);
    expect(found).toHaveLength(MAX_NEST + 2);
    expect(found.some((line) => line.includes(`file${MAX_NEST + 1}`))).toBe(false);
    expect(found.at(-1)).toBe('show1 deep compound@5');
    expect(found.sort()).toEqual(met(p));
  });

  it('a compound clip that shows itself, or one further up, ends there', async () => {
    for (const close of ['X2', 'X1', 'main']) {
      const p = chain(2, close);
      const found = await looked(p);
      expect(found, close).toEqual([
        'clip0 file0 video@0',
        'show1 file1 video@5',
        'show1 file2 video@5',
        'show1 loop compound@5',
      ]);
      expect(found.sort(), close).toEqual(met(p));
    }
  });

  it('a compound clip whose sequence is gone needs nothing, and a file it once used is not asked for', async () => {
    const p = applyEdits(chain(2), [{ op: 'removeSequence', id: 'X2' }]);
    expect(await looked(p)).toEqual([
      'clip0 file0 video@0',
      'show1 file1 video@5',
      'show1 missing compound@5',
    ]);
    expect((await looked(p)).sort()).toEqual(met(p));
  });
});

describe('a compound clip that draws nothing', () => {
  /**
   * `whole` shows X, which is gone, from frame 100 on; `part` shows O from frame 300 on, in which a
   * clip that shows X lies at 40 to 80 beside one of a file. `again` shows O too.
   */
  function gone(): Project {
    const [t] = tracks('main', 1);
    const [low, high] = tracks('O', 2);
    return applyEdits(emptyProject(projectSettings), [
      ...base(['a']),
      sequence('O'),
      { op: 'addTrack', track: t },
      { op: 'addTrack', track: low },
      { op: 'addTrack', track: high },
      add(video('a', low.id, 'a', 0, 200)),
      add(instance('inside', high.id, 'X', 40, 40, 0)),
      add(instance('twice', high.id, 'X', 90, 40, 0)),
      add(instance('whole', t.id, 'X', 100, 50, 0)),
      add(instance('part', t.id, 'O', 300, 200, 0)),
      add(instance('again', t.id, 'O', 600, 60, 30)),
    ]);
  }

  it('is told of itself, and one inside another under the one on the main timeline, once for each', async () => {
    const p = gone();
    const found = await looked(p);
    expect(found).toEqual([
      'whole missing compound@100',
      'part a video@300',
      'part missing compound@340',
      'again a video@600',
      'again missing compound@610',
    ]);
    expect(found.sort()).toEqual(met(p));
  });

  it('is left alone where the export does not come to it', async () => {
    const p = gone();
    const compounds = async (q: Project, patch: Partial<ExportSettings> = {}): Promise<string[]> =>
      (await looked(q, patch)).filter((line) => line.includes(' compound@'));
    expect(await compounds(p, { range: { in: 150, out: 340 } })).toEqual([]);
    expect(await compounds(p, { range: { in: 149, out: 341 } })).toEqual([
      'whole missing compound@149',
      'part missing compound@340',
    ]);
    // An export of sound alone has no picture to be empty.
    expect(await compounds(p, { includeVideo: false })).toEqual([]);
    const off = applyEdits(p, [{ op: 'updateClip', id: 'whole', patch: { enabled: false } }]);
    expect(await compounds(off)).toHaveLength(2);
    const hidden = applyEdits(p, [
      { op: 'updateTrack', id: Object.keys(p.tracks)[0], patch: { hidden: true } },
    ]);
    expect(await compounds(hidden)).toEqual([]);
  });

  it('is left alone where a fast compound clip steps over it', async () => {
    // Sixteen frames of O to one of the timeline: 0, 16, 32, 48. The one that is gone has 33…42.
    const [t] = tracks('main', 1);
    const [o] = tracks('O', 1);
    const p = applyEdits(emptyProject(projectSettings), [
      sequence('O'),
      { op: 'addTrack', track: t },
      { op: 'addTrack', track: o },
      add(instance('inside', o.id, 'X', 33, 10, 0)),
      add(instance('fast', t.id, 'O', 0, 4, 0, { speed: 16 })),
    ]);
    expect(met(p)).toEqual([]);
    expect(await looked(p)).toEqual([]);
    const wider = applyEdits(p, [{ op: 'updateClip', id: 'fast', patch: { sourceIn: 0.1 } }]);
    expect(await looked(wider)).toEqual(met(wider));
    expect(met(wider)).toEqual(['fast missing compound@2']);
  });

  it('is told of with a sentence for each reason, that says what to do', async () => {
    const p = gone();
    const [t] = tracks('main', 1);
    const [o] = tracks('L', 1);
    const q = applyEdits(p, [
      sequence('L'),
      { op: 'addTrack', track: t },
      { op: 'addTrack', track: o },
      add(instance('loop', o.id, 'L', 0, 30, 0)),
      add(instance('looped', t.id, 'L', 0, 30, 0)),
    ]);
    const said = (await checkExportMedia(q, async () => null, exportSettings())).filter(
      (w) => w.part === 'compound',
    );
    expect(said.map((w) => [w.clipId, w.reason, w.message])).toEqual([
      ['looped', 'loop', expect.stringContaining('A compound clip lies inside itself')],
      ['whole', 'missing', expect.stringContaining('The contents of a compound clip no longer exist')],
      ['part', 'missing', said[1].message],
      ['again', 'missing', said[1].message],
    ]);
  });

  it('is nothing to tell of when it is only empty: that is what is in it', async () => {
    const [t] = tracks('main', 1);
    const p = applyEdits(emptyProject(projectSettings), [
      sequence('E'),
      { op: 'addTrack', track: t },
      add(instance('empty', t.id, 'E', 0, 30, 0)),
    ]);
    expect(await looked(p)).toEqual([]);
  });
});

describe('compound clips that show one another many times over', () => {
  /** `n` clips on each of the timelines main, X1 … X4: of the next one down, and in the last of a file each. */
  function wide(n: number): Project {
    const edits: Edit[] = base(Array.from({ length: n }, (_, i) => `file${i}`));
    for (let level = 0; level <= MAX_NEST; level++) {
      const seq = level === 0 ? 'main' : `X${level}`;
      if (level > 0) edits.push(sequence(seq));
      const [t] = tracks(seq, 1);
      edits.push({ op: 'addTrack', track: t });
      // Each clip shows the whole of the next timeline, so nothing in it goes unseen.
      const long = 10 * n ** (MAX_NEST - level);
      for (let i = 0; i < n; i++)
        edits.push(
          add(
            level < MAX_NEST
              ? instance(`show${level}-${i}`, t.id, `X${level + 1}`, i * long, long, 0)
              : video(`clip${i}`, t.id, `file${i}`, i * long, long),
          ),
        );
    }
    return applyEdits(emptyProject(projectSettings), edits);
  }

  /** `p`, and how often the start of a clip in one of its sequences has been read since. */
  function counted(p: Project): { p: Project; reads: () => number } {
    let reads = 0;
    const watched = (clip: Clip): Clip =>
      new Proxy(clip, {
        get(of, key) {
          if (key === 'start') reads++;
          return Reflect.get(of, key) as unknown;
        },
      });
    const sequences = Object.fromEntries(
      Object.entries(p.sequences).map(([id, s]) => [
        id,
        { ...s, clips: Object.fromEntries(Object.entries(s.clips).map(([k, c]) => [k, watched(c)])) },
      ]),
    );
    return { p: { ...p, sequences }, reads: () => reads };
  }

  const files = (lines: string[]): string[] => [...new Set(lines.map((line) => line.split(' ')[1]))].sort();

  it('have each file told of once for each clip of the main timeline', async () => {
    const p = wide(5);
    const found = await looked(p);
    expect(found).toHaveLength(25);
    expect(found.slice(0, 6)).toEqual([
      ...[0, 1, 2, 3, 4].map((i) => `show0-0 file${i} video@${i * 10}`),
      'show0-1 file0 video@6250',
    ]);
  });

  it('are done with in bounded time, and still every file is named', async () => {
    // 20 clips on each of 5 timelines: 3.2 million showings of the 20 files.
    const small = counted(wide(20));
    const found = await looked(small.p);
    expect(files(found)).toEqual(Array.from({ length: 20 }, (_, i) => `file${i}`).sort());
    // Where the first compound clip shows each of them is found all the same.
    expect(found.slice(0, 3)).toEqual([
      'show0-0 file0 video@0',
      'show0-0 file1 video@10',
      'show0-0 file2 video@20',
    ]);
    // Three times the clips on each has 81 times the showings, and costs no more than before.
    const big = counted(wide(60));
    expect(files(await looked(big.p))).toHaveLength(60);
    expect(small.reads()).toBeLessThan(1_000_000);
    expect(big.reads()).toBeLessThan(small.reads() * 1.2);
  });

  it('name no file that is not shown, also where one is cut into hundreds of pieces', async () => {
    // A long sequence of 600 clips of a file each, and 600 pieces of its first half on the timeline.
    const [t] = tracks('long', 1);
    const [m] = tracks('main', 1);
    const n = 600;
    const p = applyEdits(emptyProject(projectSettings), [
      ...base(Array.from({ length: n }, (_, i) => `file${i}`)),
      sequence('long'),
      { op: 'addTrack', track: t },
      { op: 'addTrack', track: m },
      ...Array.from({ length: n }, (_, i) => add(video(`clip${i}`, t.id, `file${i}`, i * 20, 20))),
      ...Array.from({ length: n }, (_, i) => add(instance(`piece${i}`, m.id, 'long', i * 10, 10, i * 10))),
    ]);
    expect(await looked(p)).toEqual(
      Array.from({ length: n }, (_, i) => `piece${i} file${Math.floor(i / 2)} video@${i * 10}`),
    );
  });

  it('are done with in bounded time also where each shows next to nothing of very many clips', async () => {
    // 125,000 showings of one clip out of a thousand.
    const n = 1_000;
    const edits: Edit[] = base(Array.from({ length: n }, (_, i) => `file${i}`));
    for (const [level, seq] of ['main', 'X1', 'X2', 'long'].entries()) {
      if (level > 0) edits.push(sequence(seq));
      const [t] = tracks(seq, 1);
      edits.push({ op: 'addTrack', track: t });
      const long = 10 * 50 ** (2 - level);
      for (let i = 0; i < (seq === 'long' ? n : 50); i++)
        edits.push(
          add(
            seq === 'long'
              ? video(`clip${i}`, t.id, `file${i}`, i * 10, 10)
              : instance(`${seq}-${i}`, t.id, ['X1', 'X2', 'long'][level], i * long, long, 0),
          ),
        );
    }
    const { p, reads } = counted(applyEdits(emptyProject(projectSettings), edits));
    expect((await looked(p))[0]).toBe('main-0 file0 video@0');
    expect(reads()).toBeLessThan(15_000_000);
  });

  it('name a file and an empty compound clip that the search would have come to last', async () => {
    const p = wide(20);
    const [t] = tracks('X4', 1);
    const [m] = tracks('main', 1);
    const last = applyEdits(p, [
      ...base(['last', 'after', 'unseen']),
      { op: 'addAsset', asset: asset('look', 'lut') },
      sequence('late'),
      { op: 'addTrack', track: t },
      { op: 'addTrack', track: m },
      ...tracks('late', 1).flatMap((track): Edit[] => [
        { op: 'addTrack', track },
        add(video('zz-after', track.id, 'after', 0, 100, { grade: { ...DEFAULT_GRADE, lutId: 'look' } })),
        add(instance('zz-gone', track.id, 'nowhere', 100, 100, 0)),
        // N3 shows N4, which lies too deep where N3 is reached by way of N1 and N2.
        add(instance('zz-n3', track.id, 'N3', 200, 100, 0)),
        add(instance('zz-n1', track.id, 'N1', 300, 100, 0)),
        add(video('zz-off', track.id, 'unseen', 400, 100, { enabled: false })),
      ]),
      ...tracks('late', 2, { hidden: true })
        .slice(1)
        .flatMap((track): Edit[] => [
          { op: 'addTrack', track },
          add(video('zz-hidden', track.id, 'unseen', 0, 100)),
        ]),
      ...['N1', 'N2', 'N3', 'N4'].map(sequence),
      ...['N1', 'N2', 'N3', 'N4'].flatMap((seq, i): Edit[] =>
        tracks(seq, 1).flatMap((track): Edit[] => [
          { op: 'addTrack', track },
          add(
            seq === 'N4'
              ? video('zz-n', track.id, 'after', 0, 100)
              : instance(`zz-in${seq}`, track.id, `N${i + 2}`, 0, 100, 0),
          ),
        ]),
      ),
      add(video('zz-last', t.id, 'last', 1_000, 5)),
      add(instance('zz-late', m.id, 'late', 5_000_000, 500, 0)),
    ]);
    const found = await looked(last);
    // The clip at the very end is told of where it begins: by then the search has stopped.
    expect(found.slice(-4).sort()).toEqual([
      'zz-late after video@5000000',
      'zz-late deep compound@5000000',
      'zz-late look lut@5000000',
      'zz-late missing compound@5000000',
    ]);
    // And nothing of a clip that is off, or on a track that is hidden.
    expect(files(found)).not.toContain('unseen');
    // No place lies before the range of the export.
    const cut = await looked(last, { range: { in: 1_000, out: 5_000_500 } });
    expect(cut).toContain('show0-0 last video@1000');
    expect(cut.filter((line) => Number(line.split('@')[1]) < 1_000)).toEqual([]);
  });
});
