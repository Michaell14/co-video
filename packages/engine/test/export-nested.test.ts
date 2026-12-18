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

/** What the pre-flight looked for: `clip file part@frame`, in the order it tells of them. */
async function looked(p: Project, patch: Partial<ExportSettings> = {}): Promise<string[]> {
  const warnings = await checkExportMedia(p, async () => null, exportSettings(patch));
  for (const w of warnings) expect(w.reason).toBe('missing');
  return warnings.map((w) => `${w.clipId} ${w.assetId} ${w.part}@${w.frame}`);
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
 * under the clip of the main timeline the layer is drawn through.
 */
function met(p: Project, from = 0, to = sequenceEnd(p)): string[] {
  const first = new Map<string, number>();
  const walk = (desc: FrameDesc, frame: number, through?: Clip): void => {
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
          if (l.inner) walk(l.inner, frame, top);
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
    expect(found).toHaveLength(MAX_NEST + 1);
    expect(found.some((line) => line.includes(`file${MAX_NEST + 1}`))).toBe(false);
    expect(found.sort()).toEqual(met(p));
  });

  it('a compound clip that shows itself, or one further up, ends there', async () => {
    for (const close of ['X2', 'X1', 'main']) {
      const p = chain(2, close);
      const found = await looked(p);
      expect(found, close).toEqual(['clip0 file0 video@0', 'show1 file1 video@5', 'show1 file2 video@5']);
      expect(found.sort(), close).toEqual(met(p));
    }
  });

  it('a compound clip whose sequence is gone needs nothing, and a file it once used is not asked for', async () => {
    const p = applyEdits(chain(2), [{ op: 'removeSequence', id: 'X2' }]);
    expect(await looked(p)).toEqual(['clip0 file0 video@0', 'show1 file1 video@5']);
    expect((await looked(p)).sort()).toEqual(met(p));
  });
});
