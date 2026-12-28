import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import {
  ASSET_DEFAULTS,
  CLIP_DEFAULTS,
  DEFAULT_COMPRESSOR,
  DEFAULT_DUCK,
  DEFAULT_EQ,
  DEFAULT_GRADE,
  DEFAULT_MASK,
  DEFAULT_SETTINGS,
  DEFAULT_SHAPE,
  DEFAULT_TEXT,
  MAIN,
  MAX_NAME_LENGTH,
  MAX_THUMB_LENGTH,
  ProjectStore,
  RAMP_MAX,
  RAMP_MEDIA,
  RAMP_MIN,
  RAMP_POINTS,
  ReviewStore,
  addAssetToTimeline,
  addGenerator,
  addTrack,
  applyEdits,
  baseValue,
  changeFrameRate,
  clipEnd,
  clipGainAt,
  clipsOnTrack,
  clipsUnderFrame,
  dbToGain,
  displayTracks,
  formatTimecode,
  framesToSeconds,
  gainBreakpoints,
  initials,
  makeClip,
  makeEffect,
  makeTrack,
  makeTransition,
  parseProjectFile,
  pasteClips,
  rampTable,
  removeTrack,
  resolveFrame,
  retime,
  sequenceEnd,
  serializeProject,
  setRamp,
  setSpeed,
  shapeRamp,
  slipClips,
  snapPoints,
  sourceTimeAt,
  splitClips,
  streamIn,
  timeMap,
  toEdl,
  tracksOf,
  trimClips,
  trimRange,
  viewOf,
  withLinked,
} from '../src';
import type { Asset, Clip, Edit, Project, ProjectSettings, RampPoint, Track } from '../src';
import { connect } from './helpers';

describe('ProjectStore', () => {
  it('initialises a new document once', () => {
    const s = new ProjectStore();
    s.initIfEmpty({ name: 'Demo', width: 3840, height: 2160 });
    expect(s.get().settings.width).toBe(3840);
    expect(tracksOf(s.get()).video).toHaveLength(2);
    expect(tracksOf(s.get()).audio).toHaveLength(2);
    s.initIfEmpty({ name: 'Other' });
    expect(s.get().settings.name).toBe('Demo');
    // Initialisation is not an undo step.
    expect(s.canUndo).toBe(false);
  });

  it('round-trips clips and omits default fields from the document', () => {
    const s = new ProjectStore();
    s.initIfEmpty();
    const track = tracksOf(s.get()).video[0];
    const clip = makeClip('video', track.id, { start: 10, duration: 50, opacity: 0.5 });
    s.commit([{ op: 'addClip', clip }]);
    expect(s.get().clips[clip.id]).toEqual(clip);
    const stored = (s.doc.getMap('clips').get(clip.id) as Y.Map<unknown>).toJSON();
    expect(stored.opacity).toBe(0.5);
    expect('rotation' in stored).toBe(false);
  });

  it('composes several edits to one entity inside a single commit', () => {
    const s = new ProjectStore();
    s.initIfEmpty();
    const track = tracksOf(s.get()).video[0];
    const clip = makeClip('video', track.id, { start: 0, duration: 50 });
    s.commit([
      { op: 'addClip', clip },
      { op: 'updateClip', id: clip.id, patch: { start: 25 } },
      { op: 'updateClip', id: clip.id, patch: { opacity: 0.25 } },
    ]);
    expect(s.get().clips[clip.id].start).toBe(25);
    expect(s.get().clips[clip.id].opacity).toBe(0.25);
  });

  it('notifies subscribers once per commit and keeps untouched clips referentially stable', () => {
    const s = new ProjectStore();
    s.initIfEmpty();
    const track = tracksOf(s.get()).video[0];
    const a = makeClip('video', track.id, { start: 0, duration: 10 });
    const b = makeClip('video', track.id, { start: 10, duration: 10 });
    s.commit([
      { op: 'addClip', clip: a },
      { op: 'addClip', clip: b },
    ]);
    let calls = 0;
    s.subscribe(() => calls++);
    const before = s.get().clips[b.id];
    s.commit([
      { op: 'updateClip', id: a.id, patch: { x: 0.1 } },
      { op: 'updateClip', id: a.id, patch: { y: 0.2 } },
    ]);
    expect(calls).toBe(1);
    expect(s.get().clips[b.id]).toBe(before);
    expect(s.get().clips[a.id].x).toBe(0.1);
  });

  it('undoes and redoes, merging gesture commits into one step', () => {
    const s = new ProjectStore();
    s.initIfEmpty();
    const track = tracksOf(s.get()).video[0];
    const clip = makeClip('video', track.id, { duration: 10 });
    s.commit([{ op: 'addClip', clip }]);
    s.commit([{ op: 'updateClip', id: clip.id, patch: { x: 0.1 } }]);
    for (const x of [0.2, 0.3, 0.4])
      s.commit([{ op: 'updateClip', id: clip.id, patch: { x } }], { merge: true });
    expect(s.get().clips[clip.id].x).toBe(0.4);
    s.undo();
    expect(s.get().clips[clip.id].x).toBe(0);
    s.undo();
    expect(s.get().clips[clip.id]).toBeUndefined();
    s.redo();
    s.redo();
    expect(s.get().clips[clip.id].x).toBe(0.4);
  });

  it('converges between two peers with per-field merging', () => {
    const a = new ProjectStore();
    a.initIfEmpty();
    const b = new ProjectStore();
    connect(a.doc, b.doc);
    expect(tracksOf(b.get()).video).toHaveLength(2);

    const track = tracksOf(a.get()).video[0];
    const clip = makeClip('video', track.id, { duration: 100 });
    a.commit([{ op: 'addClip', clip }]);
    expect(b.get().clips[clip.id]).toEqual(clip);

    // Concurrent edits to different fields of the same clip both survive.
    a.commit([{ op: 'updateClip', id: clip.id, patch: { start: 40 } }]);
    b.commit([
      { op: 'updateClip', id: clip.id, patch: { opacity: 0.3, effects: [makeEffect('gaussianBlur')] } },
    ]);
    for (const s of [a, b]) {
      const c = s.get().clips[clip.id];
      expect(c.start).toBe(40);
      expect(c.opacity).toBe(0.3);
      expect(c.effects).toHaveLength(1);
    }
    expect(a.get().clips).toEqual(b.get().clips);
  });

  it("only undoes the local user's edits", () => {
    const a = new ProjectStore();
    a.initIfEmpty();
    const b = new ProjectStore();
    connect(a.doc, b.doc);
    const track = tracksOf(a.get()).video[0];
    const ca = makeClip('video', track.id, { start: 0, duration: 10 });
    const cb = makeClip('video', track.id, { start: 50, duration: 10 });
    a.commit([{ op: 'addClip', clip: ca }]);
    b.commit([{ op: 'addClip', clip: cb }]);
    a.undo();
    expect(a.get().clips[ca.id]).toBeUndefined();
    expect(a.get().clips[cb.id]).toBeDefined();
    expect(b.get().clips[ca.id]).toBeUndefined();
    expect(b.get().clips[cb.id]).toBeDefined();
  });

  it('ignores malformed remote data instead of crashing', () => {
    const s = new ProjectStore();
    s.initIfEmpty();
    const evil = new Y.Map<unknown>();
    s.doc.transact(() => {
      evil.set('trackId', tracksOf(s.get()).video[0].id);
      evil.set('type', 'video');
      evil.set('start', 'banana');
      evil.set('duration', -50);
      evil.set('speed', 0);
      evil.set('effects', 'not-an-array');
      s.doc.getMap('clips').set('evil', evil);
      s.doc.getMap('clips').set('junk', 42 as never);
    });
    const c = s.get().clips.evil;
    expect(c.start).toBe(0);
    expect(c.duration).toBe(1);
    expect(c.speed).toBe(1);
    expect(c.effects).toEqual([]);
    expect(s.get().clips.junk).toBeUndefined();
  });

  /** Everything the renderer, the timeline and the common edits do with a snapshot. */
  const exercise = (p: Project): void => {
    const end = sequenceEnd(p);
    for (const f of [0, 1, Math.floor(end / 2), end - 1, end]) resolveFrame(p, f);
    snapPoints(p, new Set());
    changeFrameRate(p, 24, 1);
    toEdl(p);
    formatTimecode(end, p.settings);
    for (const c of Object.values(p.clips)) {
      for (const path of Object.keys(c.keyframes)) baseValue(c, path);
      baseValue(c, 'fx:nope:amount');
      clipGainAt(c, 0);
      gainBreakpoints(c);
      trimRange(p, [c.id], 'end', false);
      setSpeed(p, [c.id], 2);
      splitClips(p, [c.id], c.start + 1);
      slipClips(p, [c.id], 3);
      setRamp(p, [c.id], { ramps: { [c.id]: shapeRamp('hero', c.sourceIn, c.sourceIn + 4, c.reverse) } });
      setRamp(p, [c.id], { ramps: { [c.id]: null } });
    }
  };

  it('repairs malformed nested clip data so nothing downstream can throw', () => {
    const garbage: unknown[] = [
      null,
      5,
      -1e308,
      'x',
      true,
      [],
      [null],
      [[null]],
      [5, 'a'],
      {},
      { a: null },
      { x: [null] },
      { x: [{ t: 'soon', v: 1 }] },
      { x: 7 },
    ];
    const nested: Record<string, unknown[]> = {
      text: [
        { animIn: null, animOut: 5 },
        { gradient: 5, stroke: null, shadow: 'x', bg: [] },
        { align: 'diagonal', boxWidth: 'wide', size: 'big', content: 7 },
        { animIn: { type: 9, duration: 'long' } },
      ],
      grade: [
        { curves: { m: [null], r: 5, g: [[0, 'a']], b: [[0.5, 0.5]] } },
        { curves: null, lift: 'x', gamma: [1, 2], zones: null, hueSat: [[1, 1], null, [0, 0]] },
        { lutId: {}, lutIntensity: 'full' },
      ],
      shape: [
        { gradient: null, kind: 'blob', sides: 1e9 },
        { sides: -4, w: 'wide' },
      ],
      mask: [{ type: 5, x: 'left' }, { feather: null }],
      effects: [
        [{ id: 'a', type: 'gaussianBlur', enabled: 'yes', params: null }],
        [{ id: 'b', type: 'gaussianBlur', params: { radius: {}, list: [1, null] } }, { id: 5 }, 'x'],
      ],
      keyframes: [
        { x: [{ t: 10, v: 1, e: [9, 9, 9] }, { t: 0, v: 0, e: 'bouncy' }, null, { t: NaN, v: 1 }] },
        { 'fx:a:radius': [{ t: 0, v: 3 }] },
      ],
      transIn: [{ type: 5 }, { type: 'crossDissolve', duration: 'long' }, { type: 'crossDissolve' }],
      transOut: [{ type: 'crossDissolve', duration: -5, params: [null] }],
      // The first twice over: cases alternate between a video clip and a title.
      ramp: [0, 1]
        .map((): unknown => [
          { m: 9, v: 1e308 },
          null,
          { m: 'soon', v: 1 },
          { m: 2, v: -4 },
          { m: NaN, v: 1 },
          [3, 1],
          { m: 4, v: 2, e: 0 },
        ])
        .concat(
          [[{ m: 1, v: 1 }]],
          [
            [
              { m: 1, v: 1 },
              { m: 1.0001, v: 9 },
            ],
          ],
        ),
      keepPitch: ['yes', 1],
    };
    const s = new ProjectStore();
    s.initIfEmpty();
    const track = tracksOf(s.get()).video[0];
    const cases: [string, unknown][] = [];
    for (const key of Object.keys(CLIP_DEFAULTS)) for (const g of garbage) cases.push([key, g]);
    for (const [key, list] of Object.entries(nested)) for (const g of list) cases.push([key, g]);
    cases.forEach(([key, value], i) => {
      const m = new Y.Map<unknown>();
      s.doc.transact(() => {
        m.set('trackId', track.id);
        m.set('type', i % 2 ? 'text' : 'video');
        m.set('start', i * 20);
        m.set('duration', 20);
        m.set('text', { ...DEFAULT_TEXT });
        m.set(key, value);
        s.doc.getMap('clips').set(`c${i}`, m);
      });
    });
    const p = s.get();
    expect(Object.keys(p.clips)).toHaveLength(cases.length);
    expect(() => exercise(p)).not.toThrow();

    // The repaired values are well-formed, not merely survivable.
    const byCase = (key: string, n: number): Clip =>
      p.clips[`c${cases.findIndex(([k, v]) => k === key && v === nested[key][n])}`];
    expect(byCase('keyframes', 0).keyframes).toEqual({
      x: [
        { t: 0, v: 0, e: 'linear' },
        { t: 10, v: 1, e: 'linear' },
      ],
    });
    expect(byCase('text', 0).text!.animIn).toEqual(DEFAULT_TEXT.animIn);
    expect(byCase('text', 2).text).toEqual(DEFAULT_TEXT);
    expect(byCase('grade', 0).grade!.curves).toEqual(DEFAULT_GRADE.curves);
    expect(byCase('grade', 1).grade!.hueSat).toEqual([
      [0, 0],
      [1, 1],
    ]);
    expect(byCase('grade', 1).grade!.zones).toEqual(DEFAULT_GRADE.zones);
    expect(byCase('shape', 0).shape).toEqual({ ...DEFAULT_SHAPE, sides: 64 });
    expect(byCase('mask', 0).mask).toEqual(DEFAULT_MASK);
    expect(byCase('effects', 1).effects).toEqual([
      { id: 'b', type: 'gaussianBlur', enabled: true, params: {} },
    ]);
    expect(byCase('transIn', 1).transIn).toBeNull();
    expect(byCase('transOut', 0).transOut).toEqual({ type: 'crossDissolve', duration: 1, params: {} });
    // Whatever is stored, a title has no ramp, and video has one only where two points and more are left.
    const ramps = cases.flatMap(([key], i) =>
      key === 'ramp' ? [[i % 2 ? 'text' : 'video', p.clips[`c${i}`].ramp]] : [],
    );
    expect(ramps.filter(([, ramp]) => ramp !== null)).toEqual([
      [
        'video',
        [
          { m: 2, v: RAMP_MIN },
          { m: 4, v: 2 },
          { m: 9, v: RAMP_MAX },
        ],
      ],
    ]);
    expect(cases.filter(([key], i) => key === 'keepPitch' && p.clips[`c${i}`].keepPitch !== null)).toEqual([
      ['keepPitch', true],
    ]);

    // The same repairs apply to an imported project file.
    const file = JSON.parse(serializeProject(p));
    cases.forEach(([key, value], i) => (file.project.clips[`c${i}`][key] = value));
    const loaded = parseProjectFile(JSON.stringify(file))!;
    expect(Object.keys(loaded.clips)).toHaveLength(cases.length);
    expect(() => exercise(loaded)).not.toThrow();
    expect(loaded.clips).toEqual(p.clips);
  });

  /**
   * A clip, a track and an asset in which no field has its default value. A still has no ramp, and
   * neither has a title: `ramped` is the same clip as video that runs, on a ramp.
   */
  const everyFieldSet = (trackId: string) => {
    const fx = makeEffect('gaussianBlur');
    const clip = makeClip('text', trackId, {
      assetId: 'asset9',
      start: 12,
      duration: 90,
      sourceIn: 1.5,
      speed: 2,
      keepPitch: false,
      reverse: true,
      freeze: true,
      name: 'Title',
      label: '#ef4444',
      enabled: false,
      linkId: 'link1',
      x: 0.1,
      y: -0.2,
      scaleX: 1.5,
      scaleY: 0.5,
      rotation: 30,
      anchorX: 0.25,
      anchorY: 0.75,
      opacity: 0.8,
      blend: 'soft-light',
      fit: 'cover',
      flipH: true,
      flipV: true,
      cropL: 0.1,
      cropT: 0.2,
      cropR: 0.3,
      cropB: 0.4,
      volume: -6,
      pan: 0.5,
      fadeIn: 5,
      fadeOut: 7,
      audioMuted: true,
      clearVoice: 35,
      effects: [fx, { ...makeEffect('gaussianBlur'), enabled: false }],
      grade: {
        ...DEFAULT_GRADE,
        lift: [0.1, 0, -0.1, 0.02],
        curves: {
          ...DEFAULT_GRADE.curves,
          m: [
            [0, 0.05],
            [0.5, 0.6],
            [1, 0.95],
          ],
        },
        zones: { ...DEFAULT_GRADE.zones, mid: 0.5 },
        lutId: 'lut1',
      },
      mask: { ...DEFAULT_MASK, type: 'rect', invert: true },
      steady: { enabled: false, strength: 0.5, zoom: 1.08, path: 'AgAA', of: '1024-12500-3840x2160' },
      keyframes: {
        x: [
          { t: 0, v: 0, e: 'hold' },
          { t: 30, v: 0.2, e: [0.2, 0, 0, 1.4] },
        ],
        [`fx:${fx.id}:radius`]: [{ t: 10, v: 12, e: 'easeInOut' }],
        opacity: [],
      },
      transIn: makeTransition('crossDissolve', 12),
      transOut: makeTransition('dipToBlack', 8),
      text: {
        ...DEFAULT_TEXT,
        content: 'Hello',
        align: 'left',
        boxWidth: 0.5,
        stroke: { enabled: true, color: '#112233', width: 0.1 },
        animIn: { type: 'slideUp', duration: 20 },
      },
      shape: { ...DEFAULT_SHAPE, kind: 'star', sides: 7 },
    });
    const track: Track = {
      ...makeTrack('audio', 3, 'Dialogue'),
      muted: true,
      solo: true,
      locked: true,
      hidden: true,
      height: 80,
      volume: -3,
      pan: -0.5,
      eq: { ...DEFAULT_EQ, enabled: true, mid: 4 },
      compressor: { ...DEFAULT_COMPRESSOR, enabled: true, ratio: 6 },
      speech: true,
      duck: { ...DEFAULT_DUCK, enabled: true, amount: -15 },
      volumeKeys: [
        { t: 0.25, v: -6, e: 'easeInOut' },
        { t: 3, v: 0, e: 'hold' },
      ],
    };
    const asset: Asset = {
      id: 'asset9',
      name: 'shot.mov',
      kind: 'video',
      size: 1024,
      mime: 'video/quicktime',
      duration: 12.5,
      width: 3840,
      height: 2160,
      fps: 23.976,
      rotation: 90,
      hasVideo: true,
      hasAudio: true,
      audioChannels: 2,
      audioSampleRate: 48000,
      videoCodec: 'hvc1',
      audioCodec: 'mp4a',
      color: { primaries: 'bt2020', transfer: 'pq', matrix: 'bt2020-ncl', fullRange: false },
      hdr: true,
      inputColorSpace: 'rec2020-pq',
      folderId: 'folder1',
      createdAt: 1700000000000,
      createdBy: 'u1',
      thumb: 'data:image/webp;base64,AAAA',
      uploaded: true,
    };
    const ramp: RampPoint[] = [
      { m: -2.5, v: 0.1 },
      { m: 1.5, v: 3.125 },
      { m: 1.501, v: 10 },
    ];
    const ramped: Clip = { ...clip, id: 'ramped', type: 'video', freeze: false, keepPitch: true, ramp };
    return { clip, ramped, track, asset };
  };

  it('keeps every well-formed field exactly as written', () => {
    const s = new ProjectStore();
    s.initIfEmpty();
    const { clip, ramped, track, asset } = everyFieldSet(tracksOf(s.get()).video[0].id);
    // A field added to the model has to be added above too, or this test cannot vouch for it.
    const unset = (entity: object, defaults: object): string[] =>
      Object.entries(defaults)
        .filter(([key, d]) => JSON.stringify((entity as Record<string, unknown>)[key]) === JSON.stringify(d))
        .map(([key]) => key);
    // `seqId` is not among them: the document has no clip that shows a sequence yet. Nor is the
    // sequence of a track, which a track of the main timeline does not store.
    expect(unset(clip, CLIP_DEFAULTS)).toEqual(['ramp', 'seqId']);
    expect(unset(ramped, CLIP_DEFAULTS)).toEqual(['freeze', 'seqId']);
    expect(unset(asset, ASSET_DEFAULTS)).toEqual([]);
    expect(unset(track, makeTrack('video', 0))).toEqual(['seq']);

    const marker = { id: 'm1', frame: 48, name: 'Beat', color: '#ef4444', note: 'On the snare' };
    const folder = { id: 'folder1', name: 'Day 1', parentId: 'root' };
    const settings: ProjectSettings = {
      name: 'Feature',
      width: 4096,
      height: 1716,
      fpsNum: 24000,
      fpsDen: 1001,
      sampleRate: 96000,
      background: '#101010',
      colorMode: 'hdr-pq',
      toneMap: 'bt2390',
      peakNits: 4000,
      refWhiteNits: 100,
      masterVolume: -2.5,
      limiter: false,
      ceiling: -1.5,
      loudnessTarget: 'podcast',
    };
    s.commit([
      { op: 'settings', patch: settings },
      { op: 'addAsset', asset },
      { op: 'addTrack', track },
      { op: 'addClip', clip },
      { op: 'addClip', clip: ramped },
      { op: 'setMarker', marker },
      { op: 'addFolder', folder },
    ]);
    const p = s.get();
    expect(p.settings).toEqual(settings);
    expect(p.assets[asset.id]).toEqual(asset);
    expect(p.tracks[track.id]).toEqual(track);
    expect(p.clips[clip.id]).toEqual(clip);
    expect(p.clips.ramped).toEqual(ramped);
    expect(p.markers.m1).toEqual(marker);
    expect(p.folders.folder1).toEqual(folder);
    expect(parseProjectFile(serializeProject(p))).toEqual(p);
    // A second store on the same document reads the same thing.
    expect(new ProjectStore(s.doc).get()).toEqual(p);
  });

  it('keeps nested values referentially stable when other fields of the clip change', () => {
    const a = new ProjectStore();
    a.initIfEmpty();
    const b = new ProjectStore();
    connect(a.doc, b.doc);
    const { clip, ramped } = everyFieldSet(tracksOf(a.get()).video[0].id);
    a.commit([
      { op: 'addClip', clip },
      { op: 'addClip', clip: ramped },
    ]);
    const nested = ['effects', 'grade', 'mask', 'keyframes', 'transIn', 'transOut', 'text', 'shape'] as const;
    for (const s of [a, b]) {
      const before = s.get().clips[clip.id];
      const rampBefore = s.get().clips.ramped.ramp;
      const table = rampTable(rampBefore!);
      a.commit([
        { op: 'updateClip', id: clip.id, patch: { opacity: 0.4, start: 40 } },
        { op: 'updateClip', id: 'ramped', patch: { opacity: 0.4, start: 40, sourceIn: 2, duration: 30 } },
      ]);
      const after = s.get().clips[clip.id];
      expect(after).not.toBe(before);
      expect(after.opacity).toBe(0.4);
      // The renderer keys its curve and text caches on these.
      for (const key of nested) expect(after[key], key).toBe(before[key]);
      expect(after.grade!.curves).toBe(before.grade!.curves);
      // The clock of a ramp is laid out once for the array, and found again after a trim or a slip.
      expect(s.get().clips.ramped.sourceIn).toBe(2);
      expect(s.get().clips.ramped.ramp).toBe(rampBefore);
      expect(rampTable(s.get().clips.ramped.ramp!)).toBe(table);
      a.commit([
        { op: 'updateClip', id: clip.id, patch: { opacity: 0.8, start: 12 } },
        { op: 'updateClip', id: 'ramped', patch: { opacity: 0.8, start: 12, sourceIn: 1.5, duration: 90 } },
      ]);
    }
    // Replacing one nested value changes that one only.
    const before = b.get().clips[clip.id];
    a.commit([{ op: 'updateClip', id: clip.id, patch: { mask: { ...DEFAULT_MASK, feather: 0.3 } } }]);
    const after = b.get().clips[clip.id];
    expect(after.mask).not.toBe(before.mask);
    expect(after.mask!.feather).toBe(0.3);
    for (const key of nested) if (key !== 'mask') expect(after[key], key).toBe(before[key]);
  });

  it('repairs malformed markers, folders, tracks and settings', () => {
    const s = new ProjectStore();
    s.initIfEmpty();
    s.commit([
      { op: 'setMarker', marker: { id: 'good', frame: 48, name: 'Beat', color: '#fff', note: 'n' } },
    ]);
    const good = s.get().markers.good;
    s.doc.transact(() => {
      const markers = s.doc.getMap('markers');
      markers.set('null', null);
      markers.set('text', 'marker');
      markers.set('noFrame', { name: 'x' });
      markers.set('loose', { frame: 12.4, name: 5, color: null });
      const folders = s.doc.getMap('folders');
      folders.set('null', null);
      folders.set('loose', { name: 9, parentId: 3 });
      const t = new Y.Map<unknown>();
      t.set('kind', 'audio');
      t.set('eq', { enabled: 'yes', low: 'boomy' });
      t.set('compressor', [1, 2]);
      t.set('order', 'first');
      s.doc.getMap('tracks').set('t', t);
      const settings = s.doc.getMap('settings');
      settings.set('fpsNum', 0);
      settings.set('width', -5);
      settings.set('height', 1e9);
      settings.set('sampleRate', 3);
      settings.set('colorMode', 'technicolor');
      settings.set('toneMap', null);
    });
    const p = s.get();
    expect(Object.keys(p.markers).sort()).toEqual(['good', 'loose']);
    expect(p.markers.loose).toEqual({ id: 'loose', frame: 12, name: '', color: '#f59e0b', note: '' });
    // Markers nobody touched keep their identity.
    expect(p.markers.good).toBe(good);
    expect(p.folders).toEqual({ loose: { id: 'loose', name: '', parentId: null } });
    expect(p.tracks.t.eq).toEqual({
      enabled: false,
      low: 0,
      mid: 0,
      high: 0,
      lowFreq: 120,
      midFreq: 1200,
      highFreq: 8000,
    });
    expect(p.tracks.t.compressor).toBeNull();
    expect(p.tracks.t.order).toBe(0);
    expect(p.settings).toMatchObject({
      fpsNum: 30,
      fpsDen: 1,
      width: 16,
      height: 16384,
      sampleRate: 8000,
      colorMode: 'sdr',
      toneMap: 'none',
    });
    expect(formatTimecode(90, p.settings)).toBe('00:00:03:00');
    expect(() => exercise(p)).not.toThrow();

    const file = JSON.parse(serializeProject(p));
    file.project.markers = { a: null, b: { frame: 3 } };
    file.project.folders = 'none';
    file.project.settings = { fpsNum: 30000, fpsDen: 0, width: 'wide' };
    const loaded = parseProjectFile(JSON.stringify(file))!;
    expect(Object.keys(loaded.markers)).toEqual(['b']);
    expect(loaded.folders).toEqual({});
    expect(loaded.settings).toMatchObject({ fpsNum: 30, fpsDen: 1, width: 1920 });
    expect(() => exercise(loaded)).not.toThrow();
  });

  it('never lets an entity id replace the prototype of a snapshot record', () => {
    const s = new ProjectStore();
    s.initIfEmpty();
    const track = tracksOf(s.get()).video[0];
    s.doc.transact(() => {
      const m = new Y.Map<unknown>();
      m.set('trackId', track.id);
      m.set('type', 'video');
      s.doc.getMap('clips').set('__proto__', m);
      const onProto = new Y.Map<unknown>();
      onProto.set('trackId', 'constructor');
      onProto.set('type', 'video');
      s.doc.getMap('clips').set('c', onProto);
      s.doc.getMap('markers').set('__proto__', { frame: 5 });
    });
    const p = s.get();
    expect(Object.keys(p.clips)).toEqual([]);
    expect(Object.getPrototypeOf(p.clips)).toBe(Object.prototype);
    expect(Object.getPrototypeOf(p.markers)).toBe(Object.prototype);
    const file = `{"format":"tandem-project","project":{"tracks":{"__proto__":{"kind":"video"}}}}`;
    const loaded = parseProjectFile(file)!;
    expect(Object.getPrototypeOf(loaded.tracks)).toBe(Object.prototype);
    expect(Object.keys(loaded.tracks)).toEqual([]);
  });

  it('only accepts inline images as asset posters', () => {
    const s = new ProjectStore();
    s.initIfEmpty();
    const put = (id: string, thumb: unknown) => {
      const m = new Y.Map<unknown>();
      m.set('kind', 'video');
      m.set('name', id);
      m.set('thumb', thumb);
      s.doc.getMap('assets').set(id, m);
    };
    s.doc.transact(() => {
      put('ok', 'data:image/jpeg;base64,AAAA');
      put('remote', 'https://tracker.example/pixel.png');
      put('script', 'javascript:alert(1)');
      put('svg', 'data:image/svg+xml;base64,AAAA');
    });
    const a = s.get().assets;
    expect(a.ok.thumb).toBe('data:image/jpeg;base64,AAAA');
    expect(a.remote.thumb).toBeNull();
    expect(a.script.thumb).toBeNull();
    expect(a.svg.thumb).toBeNull();
  });

  it('reads a poster of the size the editor makes, and no poster where megabytes were put', () => {
    const s = new ProjectStore();
    s.initIfEmpty();
    const header = 'data:image/jpeg;base64,';
    const poster = (length: number): string => header + 'A'.repeat(length - header.length);
    const asset = (id: string, thumb: string): Asset => ({
      ...ASSET_DEFAULTS,
      id,
      kind: 'video',
      name: id,
      thumb,
    });
    s.commit([
      { op: 'addAsset', asset: asset('usual', poster(8000)) },
      { op: 'addAsset', asset: asset('largest', poster(MAX_THUMB_LENGTH)) },
      { op: 'addAsset', asset: asset('over', poster(MAX_THUMB_LENGTH + 1)) },
      { op: 'addAsset', asset: asset('huge', poster(5_000_000)) },
    ]);
    const a = s.get().assets;
    expect(a.usual.thumb).toHaveLength(8000);
    expect(a.largest.thumb).toHaveLength(MAX_THUMB_LENGTH);
    expect(a.over.thumb).toBeNull();
    expect(a.huge.thumb).toBeNull();
    // A project file is read the same way, and so is the document by everyone else.
    expect(parseProjectFile(serializeProject(s.get()))!.assets.huge.thumb).toBeNull();
    const peer = new ProjectStore();
    Y.applyUpdate(peer.doc, Y.encodeStateAsUpdate(s.doc));
    expect(peer.get().assets.huge.thumb).toBeNull();
    expect(peer.get().assets.largest.thumb).toHaveLength(MAX_THUMB_LENGTH);
  });

  it('keeps where a file that was cut off ends, and nothing that is no such place', () => {
    const s = new ProjectStore();
    s.initIfEmpty();
    const asset = (id: string, rest: object) =>
      ({ ...ASSET_DEFAULTS, id, kind: 'video', name: id, duration: 20, ...rest }) as Asset;
    s.commit([
      { op: 'addAsset', asset: asset('whole', {}) },
      { op: 'addAsset', asset: asset('cut', { videoEnds: 0, audioEnds: 9.5 }) },
      { op: 'addAsset', asset: asset('odd', { videoEnds: 'soon', audioEnds: -1 }) },
    ]);
    for (const p of [s.get(), parseProjectFile(serializeProject(s.get()))!]) {
      expect(p.assets.cut).toMatchObject({ videoEnds: 0, audioEnds: 9.5 });
      for (const id of ['whole', 'odd']) {
        expect(p.assets[id]).not.toHaveProperty('videoEnds');
        expect(p.assets[id]).not.toHaveProperty('audioEnds');
      }
    }
  });

  it('knows of a file that a part of it cannot be read, until that is over', () => {
    const s = new ProjectStore();
    s.initIfEmpty();
    const file = (id: string, rest: object) =>
      ({ ...ASSET_DEFAULTS, id, kind: 'video', name: id, ...rest }) as Asset;
    s.commit([
      { op: 'addAsset', asset: file('bad', {}) },
      { op: 'addAsset', asset: file('odd', { partUnread: 'yes' }) },
    ]);
    for (const id of ['bad', 'odd']) expect(s.get().assets[id]).not.toHaveProperty('partUnread');
    const says = (partUnread: boolean): void =>
      s.commit([{ op: 'updateAsset', id: 'bad', patch: { partUnread } }], { undoable: false });
    says(true);
    for (const p of [s.get(), parseProjectFile(serializeProject(s.get()))!])
      expect(p.assets.bad).toMatchObject({ partUnread: true });
    says(false);
    const other = new ProjectStore();
    Y.applyUpdate(other.doc, Y.encodeStateAsUpdate(s.doc));
    expect(other.get().assets.bad).not.toHaveProperty('partUnread');
  });

  it('keeps the date and the end of a file through a project file, a version and two joined documents', () => {
    const known = { recordedAt: 1_700_000_000_000, videoEnds: 4.25, audioEnds: 9.5 };
    const one = new ProjectStore();
    one.initIfEmpty();
    const other = new ProjectStore();
    Y.applyUpdate(other.doc, Y.encodeStateAsUpdate(one.doc));
    const asset = (id: string): Asset => ({
      ...ASSET_DEFAULTS,
      ...known,
      id,
      kind: 'video',
      name: id,
      duration: 20,
    });
    // Each of two people brings a file that was cut off while they are apart.
    one.commit([{ op: 'addAsset', asset: asset('mine') }]);
    other.commit([{ op: 'addAsset', asset: asset('theirs') }]);
    Y.applyUpdate(one.doc, Y.encodeStateAsUpdate(other.doc));
    Y.applyUpdate(other.doc, Y.encodeStateAsUpdate(one.doc));
    // What a version holds is put in the place of a project the way a project file is.
    const version = parseProjectFile(serializeProject(one.get()))!;
    const restored = new ProjectStore();
    restored.initIfEmpty();
    restored.replaceAll(version);
    for (const p of [one.get(), other.get(), version, restored.get()])
      for (const id of ['mine', 'theirs']) expect(p.assets[id]).toMatchObject(known);
  });

  it('cuts names to a length that can be drawn, and leaves the text of a title alone', () => {
    const s = new ProjectStore();
    s.initIfEmpty();
    const long = 'n'.repeat(1_000_000);
    const [v1] = tracksOf(s.get()).video;
    const title = makeClip('text', v1.id, {
      id: 'title',
      duration: 30,
      name: long,
      text: { ...DEFAULT_TEXT, content: long },
    });
    s.commit([
      { op: 'settings', patch: { name: long } },
      {
        op: 'addAsset',
        asset: { ...ASSET_DEFAULTS, id: 'a', kind: 'video', name: long, createdBy: long },
      },
      { op: 'addFolder', folder: { id: 'f', name: long, parentId: null } },
      { op: 'setMarker', marker: { id: 'm', frame: 10, name: long, color: '#ff5d5d', note: '' } },
      { op: 'updateTrack', id: v1.id, patch: { name: long } },
      { op: 'addClip', clip: title },
    ]);
    const check = (p: Project): void => {
      expect(p.settings.name).toHaveLength(MAX_NAME_LENGTH);
      expect(p.assets.a.name).toHaveLength(MAX_NAME_LENGTH);
      expect(p.assets.a.createdBy).toHaveLength(MAX_NAME_LENGTH);
      expect(p.folders.f.name).toHaveLength(MAX_NAME_LENGTH);
      expect(p.markers.m.name).toHaveLength(MAX_NAME_LENGTH);
      expect(p.tracks[v1.id].name).toHaveLength(MAX_NAME_LENGTH);
      expect(p.clips.title.name).toHaveLength(MAX_NAME_LENGTH);
      expect(p.clips.title.text!.content).toHaveLength(1_000_000);
    };
    check(s.get());
    check(parseProjectFile(serializeProject(s.get()))!);
    const peer = new ProjectStore();
    Y.applyUpdate(peer.doc, Y.encodeStateAsUpdate(s.doc));
    check(peer.get());
    // Readers only: what was written is still what the document holds.
    expect(s.doc.getMap('settings').get('name')).toHaveLength(1_000_000);

    // A name of an ordinary length is the very string that was written, up to the limit exactly.
    const exact = 'e'.repeat(MAX_NAME_LENGTH);
    const marker = s.get().markers.m;
    s.commit([
      { op: 'settings', patch: { name: 'Summer cut' } },
      { op: 'setMarker', marker: { ...marker, name: exact } },
    ]);
    expect(s.get().settings.name).toBe('Summer cut');
    expect(s.get().markers.m.name).toBe(exact);
    // A character of two code units is not cut in half.
    const clapper = 'x'.repeat(MAX_NAME_LENGTH - 1) + '🎬 and more';
    s.commit([{ op: 'setMarker', marker: { ...marker, name: clapper } }]);
    expect(s.get().markers.m.name).toBe('x'.repeat(MAX_NAME_LENGTH - 1));
  });

  it('makes initials of a name, and a question mark of what is none', () => {
    expect(initials('Swift Falcon')).toBe('SF');
    expect(initials('  otter ')).toBe('OT');
    expect(initials('')).toBe('?');
    expect(initials('🦊')).toBe('🦊');
    expect(initials('🦊 Ann')).toBe('🦊A');
    expect(initials('Ann 🦊')).toBe('A🦊');
    for (const junk of [12345, null, undefined, { name: 'x' }, ['a', 'b']]) expect(initials(junk)).toBe('?');
  });

  describe('numbers an engine has to accept', () => {
    /** Every number that is kept within a range, as [where it is, lowest, highest]. */
    const ranges: [string, number, number][] = [
      ['track.volume', -60, 24],
      ['track.pan', -1, 1],
      ['track.eq.low', -24, 24],
      ['track.eq.mid', -24, 24],
      ['track.eq.high', -24, 24],
      ['track.eq.lowFreq', 20, 20000],
      ['track.eq.midFreq', 20, 20000],
      ['track.eq.highFreq', 20, 20000],
      ['track.compressor.threshold', -100, 0],
      ['track.compressor.ratio', 1, 20],
      ['track.compressor.attack', 0, 1],
      ['track.compressor.release', 0, 1],
      ['track.compressor.knee', 0, 40],
      ['track.compressor.makeup', -24, 24],
      ['track.duck.amount', -48, 0],
      ['track.duck.down', 0.02, 10],
      ['track.duck.up', 0.02, 10],
      ['clip.volume', -60, 24],
      ['clip.pan', -1, 1],
      ['clip.text.size', 0, 100],
      ['clip.text.weight', 1, 1000],
      ['clip.text.lineHeight', 0, 100],
      ['clip.text.letterSpacing', -1, 100],
      ['clip.text.boxWidth', 0, 100],
      ['clip.text.stroke.width', 0, 100],
      ['clip.text.shadow.blur', 0, 100],
      ['clip.text.shadow.x', -100, 100],
      ['clip.text.shadow.y', -100, 100],
      ['clip.text.shadow.opacity', 0, 1],
      ['clip.text.bg.opacity', 0, 1],
      ['clip.text.bg.padX', 0, 100],
      ['clip.text.bg.padY', 0, 100],
      ['clip.text.bg.radius', 0, 100],
      ['clip.shape.w', 0, 100],
      ['clip.shape.h', 0, 100],
      ['clip.shape.strokeWidth', 0, 100],
      ['clip.shape.radius', 0, 1],
    ];
    const at = (root: unknown, path: string[]): unknown =>
      path.reduce<unknown>((o, key) => (o as Record<string, unknown>)[key], root);
    /** A copy of `root` with the value at `path` replaced. */
    const withValue = (root: unknown, path: string[], value: unknown): unknown =>
      path.length
        ? {
            ...(root as object),
            [path[0]]: withValue((root as Record<string, unknown>)[path[0]], path.slice(1), value),
          }
        : value;

    /** What a store reads when its audio track, or its clip with a title and a shape, holds `value` at `where`. */
    const reading = (where: string, value: unknown) => {
      const [entity, ...path] = where.split('.');
      const entities: Record<string, unknown> = {
        track: {
          ...makeTrack('audio', 0),
          eq: DEFAULT_EQ,
          compressor: DEFAULT_COMPRESSOR,
          duck: DEFAULT_DUCK,
        },
        clip: makeClip('text', 'v', { duration: 30, text: DEFAULT_TEXT, shape: DEFAULT_SHAPE }),
      };
      entities[entity] = withValue(entities[entity], path, value);
      const s = new ProjectStore();
      s.doc.transact(() => {
        for (const [map, id, fields] of [
          ['tracks', 'v', makeTrack('video', 0)],
          ['tracks', 'a', entities.track],
          ['clips', 'c', entities.clip],
        ] as const) {
          const m = new Y.Map<unknown>();
          for (const [k, v] of Object.entries(fields as object)) if (k !== 'id') m.set(k, v);
          s.doc.getMap(map).set(id, m);
        }
      });
      const p = new ProjectStore(s.doc).get();
      expect(s.get()).toEqual(p);
      return { p, read: at(entity === 'track' ? p.tracks.a : p.clips.c, path) };
    };

    it('keeps each of them inside the range its engine works in', () => {
      for (const [where, lo, hi] of ranges) {
        expect([where, reading(where, 1e308).read]).toEqual([where, hi]);
        expect([where, reading(where, 1e39).read]).toEqual([where, hi]);
        expect([where, reading(where, -1e308).read]).toEqual([where, lo]);
        expect([where, reading(where, -1e39).read]).toEqual([where, lo]);
        // Anything that is not a number at all leaves the default, which is inside the range.
        const fallback = reading(where, undefined).read;
        if (fallback !== null) expect(fallback as number).toBeGreaterThanOrEqual(lo);
        if (fallback !== null) expect(fallback as number).toBeLessThanOrEqual(hi);
        for (const junk of [NaN, Infinity, -Infinity, '12', [1], {}]) {
          expect([where, junk, reading(where, junk).read]).toEqual([where, junk, fallback]);
        }
        // A value inside the range is the value that was written.
        const inside = where === 'clip.text.weight' ? 300 : lo + (hi - lo) / 4;
        expect([where, reading(where, inside).read]).toEqual([where, inside]);
        expect([where, reading(where, lo).read]).toEqual([where, lo]);
        expect([where, reading(where, hi).read]).toEqual([where, hi]);
      }
      // A weight is a whole number, and a title without a box width sizes to its text.
      expect(reading('clip.text.weight', 449.6).read).toBe(450);
      expect(reading('clip.text.boxWidth', null).read).toBeNull();
    });

    it('gives every gain it hands to the audio graph a finite value', () => {
      for (const db of [1e39, 1e308, -1e308, 400]) {
        const track = reading('track.volume', db).p.tracks.a;
        expect(Number.isFinite(dbToGain(track.volume))).toBe(true);
        const makeup = reading('track.compressor.makeup', db).p.tracks.a.compressor!.makeup;
        expect(Number.isFinite(dbToGain(makeup))).toBe(true);

        const { p } = reading('clip.keyframes', {
          volume: [
            { t: 0, v: db, e: 'linear' },
            { t: 10, v: -db, e: 'linear' },
          ],
          pan: [{ t: 0, v: db, e: 'linear' }],
          opacity: [{ t: 0, v: 0.5, e: 'linear' }],
        });
        const clip = p.clips.c;
        for (const k of clip.keyframes.volume) expect(Math.abs(k.v)).toBeLessThanOrEqual(60);
        expect(Math.abs(clip.keyframes.pan[0].v)).toBe(1);
        expect(clip.keyframes.opacity).toEqual([{ t: 0, v: 0.5, e: 'linear' }]);
        for (const f of [0, 5, 10, 29]) expect(Number.isFinite(clipGainAt(clip, f))).toBe(true);
      }
    });

    it('takes a font family only when it can stand between quotes', () => {
      for (const font of [
        'a"b',
        "a'b",
        'a\\',
        'line\nbreak',
        'tab\there',
        '\u0000',
        '',
        'x'.repeat(101),
        7,
        null,
      ]) {
        expect([font, reading('clip.text.font', font).read]).toEqual([font, DEFAULT_TEXT.font]);
      }
      for (const font of ['Inter Variable', 'DM Serif Display', 'Noto Sans JP', 'x'.repeat(100)]) {
        expect(reading('clip.text.font', font).read).toBe(font);
      }
    });

    /**
     * What is read of a clip of running video, sixty frames of a sixty-second file on V1, that holds
     * `fields`: by the store that wrote them and by one that opens the document, which agree.
     */
    const video = (fields: Record<string, unknown>): Project => {
      const s = new ProjectStore();
      s.doc.transact(() => {
        for (const [map, id, entity] of [
          ['tracks', 'v', makeTrack('video', 0)],
          ['assets', 'file', { ...ASSET_DEFAULTS, name: 'take.mp4', kind: 'video', duration: 60 }],
          [
            'clips',
            'c',
            { ...makeClip('video', 'v', { assetId: 'file', start: 100, duration: 60 }), ...fields },
          ],
        ] as const) {
          const m = new Y.Map<unknown>();
          for (const [k, v] of Object.entries(entity)) if (k !== 'id') m.set(k, v);
          s.doc.getMap(map).set(id, m);
        }
      });
      const p = new ProjectStore(s.doc).get();
      expect(s.get()).toEqual(p);
      expect(parseProjectFile(serializeProject(p))).toEqual(p);
      return p;
    };

    /** Every number of every clip update among `edits` is one. */
    const finite = (edits: Edit[]): void => {
      for (const e of edits) {
        if (e.op !== 'updateClip') continue;
        const { keyframes, ramp, ...patch } = e.patch;
        const times = Object.values(keyframes ?? {}).flatMap((list) => list.map((k) => k.t));
        const points = (ramp ?? []).flatMap((q) => [q.m, q.v]);
        const numbers = [...Object.values(patch), ...times, ...points].filter((n) => typeof n === 'number');
        expect(numbers.filter((n) => !Number.isFinite(n))).toEqual([]);
      }
    };

    /** The edits that work out a length or an in point from the clock of the clip `c`. */
    const retimings = (p: Project): Edit[] => {
      const c = p.clips.c;
      return [
        ...setRamp(p, ['c'], { ramps: { c: shapeRamp('bullet', 2, 9, c.reverse) } }),
        ...setRamp(p, ['c'], { ramps: { c: null } }),
        ...setSpeed(p, ['c'], 3),
        ...setSpeed(p, ['c'], 0.05, !c.reverse),
        ...slipClips(p, ['c'], 40),
        ...slipClips(p, ['c'], -40),
        { op: 'updateClip', id: 'c', patch: retime(c, c.start + 7, clipEnd(c) - 5, p) },
        { op: 'updateClip', id: 'c', patch: retime(c, c.start - 7, clipEnd(c) + 5, p) },
      ];
    };

    it('reads a ramp as one that has a clock, or as none', () => {
      const many = Array.from({ length: 100_000 }, (_, i) => ({ m: i / 100, v: 1 + (i % 7) }));
      const stored: [unknown, RampPoint[] | null][] = [
        [
          [
            { m: 1e308, v: 1e308 },
            { m: -1e308, v: 1e308 },
            { m: 0, v: 1e308 },
          ],
          [
            { m: -RAMP_MEDIA, v: RAMP_MAX },
            { m: 0, v: RAMP_MAX },
            { m: RAMP_MEDIA, v: RAMP_MAX },
          ],
        ],
        [
          [
            { m: 0, v: 0 },
            { m: 0, v: 0 },
            { m: 5, v: 0 },
          ],
          [
            { m: 0, v: RAMP_MIN },
            { m: 5, v: RAMP_MIN },
          ],
        ],
        [
          [
            { m: 1, v: -3 },
            { m: 2, v: -1e308 },
          ],
          [
            { m: 1, v: RAMP_MIN },
            { m: 2, v: RAMP_MIN },
          ],
        ],
        [many, many.slice(0, RAMP_POINTS)],
        [
          [
            { m: 9, v: 1 },
            { m: 5, v: 2 },
            { m: 1, v: 3 },
          ],
          [
            { m: 1, v: 3 },
            { m: 5, v: 2 },
            { m: 9, v: 1 },
          ],
        ],
        [
          [
            { m: 3, v: 1 },
            { m: 3, v: 2 },
            { m: 3, v: 3 },
          ],
          null,
        ],
        [[{ m: 3, v: 1 }], null],
        [[1, 2, 3], null],
        [[], null],
        ['ramp', null],
        [{ m: 3, v: 1 }, null],
        [7, null],
      ];
      for (const [value, read] of stored) {
        for (const reverse of [false, true]) {
          const p = video({ ramp: value, reverse, sourceIn: 3 });
          const c = p.clips.c;
          expect(c.ramp).toEqual(read);
          for (let u = -200; u <= c.duration + 200; u += 13) {
            expect(Number.isFinite(sourceTimeAt(c, u, p))).toBe(true);
          }
          expect(sourceTimeAt(c, 1, p)).not.toBe(sourceTimeAt(c, 0, p));
          expect(() => exercise(p)).not.toThrow();
          finite(retimings(p));
          finite(changeFrameRate(p, 24, 1));
        }
      }
    });

    it('keeps the in point of a clip on a ramp, or of sound that keeps its pitch, where a clock resolves it', () => {
      const ramp = [
        { m: 1, v: 10 },
        { m: 4, v: 0.1 },
      ];
      for (const sourceIn of [1e308, -1e308, 2e307, -3e7]) {
        for (const fields of [
          { ramp },
          { ramp, reverse: true, keepPitch: false },
          { keepPitch: true },
          { keepPitch: true, type: 'audio', speed: 0.05 },
        ]) {
          const p = video({ sourceIn, ...fields });
          const c = p.clips.c;
          expect(c.sourceIn).toBe(Math.sign(sourceIn) * RAMP_MEDIA);
          for (let u = -90; u <= c.duration + 90; u++)
            expect(Number.isFinite(sourceTimeAt(c, u, p))).toBe(true);
          // Where the mixer starts reading the clip's stream.
          expect(Number.isFinite(timeMap(c).stream(c.sourceIn))).toBe(true);
          expect(Number.isFinite(streamIn(c))).toBe(true);
          const edits = retimings(p);
          finite(edits);
          for (const e of edits) finite(retimings(applyEdits(p, [e])));
          expect(() => exercise(p)).not.toThrow();
        }
        // A speed nobody could set is still read as it is, and the clock the mixer plays by is of one it could.
        const fast = video({ sourceIn, keepPitch: true, type: 'audio', speed: 1e308 }).clips.c;
        expect(Math.abs(timeMap(fast).stream(fast.sourceIn))).toBe(RAMP_MEDIA / 100);
        // A clip with neither is read as it always was: there is no clock of it to overflow.
        for (const fields of [{}, { keepPitch: false }, { keepPitch: 'yes' }, { ramp: [{ m: 1, v: 1 }] }]) {
          expect(video({ sourceIn, ...fields }).clips.c.sourceIn).toBe(sourceIn);
        }
        // Nor has a still or a title a ramp, whatever is stored.
        expect(video({ sourceIn, ramp, freeze: true }).clips.c).toMatchObject({ ramp: null, sourceIn });
        expect(video({ sourceIn, ramp, type: 'text' }).clips.c).toMatchObject({ ramp: null, sourceIn });
      }
      // Inside the range an in point is the one that was written, before the file or after it.
      for (const sourceIn of [-RAMP_MEDIA, -12.5, 0, 59.75, 1234.5, RAMP_MEDIA]) {
        expect(video({ sourceIn, ramp }).clips.c.sourceIn).toBe(sourceIn);
      }
    });

    it('reads a ramp only on what has media that runs', () => {
      const ramp = [
        { m: 1, v: 0.5 },
        { m: 4, v: 2 },
      ];
      for (const type of ['video', 'audio']) expect(video({ ramp, type }).clips.c.ramp).toEqual(ramp);
      for (const type of ['image', 'text', 'shape', 'solid', 'adjustment']) {
        const p = video({ ramp, type, keepPitch: true });
        expect(p.clips.c).toMatchObject({ type, ramp: null, keepPitch: true });
        expect(() => exercise(p)).not.toThrow();
      }
      const still = video({ ramp, freeze: true });
      expect(still.clips.c.ramp).toBeNull();
      expect(sourceTimeAt(still.clips.c, 40, still)).toBe(still.clips.c.sourceIn);
      // Whether sound keeps its pitch is yes, no, or never said.
      for (const keepPitch of [true, false, null])
        expect(video({ keepPitch }).clips.c.keepPitch).toBe(keepPitch);
      for (const junk of [0, 1, 'true', [], {}])
        expect(video({ keepPitch: junk }).clips.c.keepPitch).toBeNull();
    });

    it('reads neither from a document made before there were ramps, and writes neither until a speed or a ramp is set', () => {
      const s = new ProjectStore();
      s.initIfEmpty();
      const [v1] = tracksOf(s.get()).video;
      const [a1] = tracksOf(s.get()).audio;
      const picture = makeClip('video', v1.id, { start: 0, duration: 90, sourceIn: 2, linkId: 'take' });
      const sound = makeClip('audio', a1.id, { start: 0, duration: 90, sourceIn: 2, linkId: 'take' });
      // As an older build wrote them: without the two keys.
      const { ramp: _ramp, keepPitch: _keepPitch, ...before } = picture;
      s.commit([
        { op: 'addClip', clip: before as Clip },
        { op: 'addClip', clip: sound },
      ]);
      const keys = (): string[] =>
        Object.keys(s.get().clips).flatMap((id) =>
          Object.keys((s.doc.getMap('clips').get(id) as Y.Map<unknown>).toJSON()).filter(
            (key) => key === 'ramp' || key === 'keepPitch',
          ),
        );
      expect(keys()).toEqual([]);
      expect(s.get().clips[picture.id]).toEqual(picture);
      expect(s.get().clips[sound.id]).toMatchObject({ ramp: null, keepPitch: null });
      // Edits that do not concern them leave the document without them, pieces of the clips included.
      s.commit([{ op: 'updateClip', id: picture.id, patch: { opacity: 0.5, ramp: null, keepPitch: null } }]);
      s.commit(splitClips(s.get(), [picture.id, sound.id], 30).edits);
      s.commit(slipClips(s.get(), [picture.id, sound.id], 5));
      s.commit(setSpeed(s.get(), [sound.id], 1));
      s.commit(changeFrameRate(s.get(), 24, 1));
      expect(Object.keys(s.get().clips)).toHaveLength(4);
      expect(keys()).toEqual([]);
      // A change of speed says as well that the clip is on no ramp: the two are one value with the
      // length. And of a sound it says that it keeps its pitch.
      s.commit(setSpeed(s.get(), [picture.id], 2));
      expect(keys()).toEqual(['ramp']);
      s.commit(setSpeed(s.get(), [sound.id], 2));
      expect(keys().sort()).toEqual(['keepPitch', 'ramp', 'ramp']);
      expect(s.get().clips[sound.id]).toMatchObject({ ramp: null, keepPitch: true });
      // A ramp is stored where it is set, on the picture and on the sound linked to it.
      s.commit(setRamp(s.get(), [picture.id], { ramps: { [picture.id]: shapeRamp('rampUp', 2, 3, false) } }));
      expect(keys().sort()).toEqual(['keepPitch', 'ramp', 'ramp']);
    });

    it('reads a project file the same way', () => {
      const { p } = reading('track.volume', 0);
      const file = JSON.parse(serializeProject(p));
      file.project.tracks.a.volume = 1e39;
      file.project.tracks.a.eq = { ...DEFAULT_EQ, lowFreq: -5, high: 1e300 };
      file.project.clips.c.text = { ...DEFAULT_TEXT, weight: 1e21, font: 'a"b' };
      file.project.clips.c.shape = { ...DEFAULT_SHAPE, w: 1e308, h: 1e308, radius: -5 };
      const loaded = parseProjectFile(JSON.stringify(file))!;
      expect(loaded.tracks.a.volume).toBe(24);
      expect(loaded.tracks.a.eq).toMatchObject({ lowFreq: 20, high: 24 });
      expect(loaded.clips.c.text).toMatchObject({ weight: 1000, font: DEFAULT_TEXT.font });
      expect(loaded.clips.c.shape).toMatchObject({ w: 100, h: 100, radius: 0 });
    });
  });

  describe('colours', () => {
    const remote = 'url(https://tracker.example/pixel.png)';
    const hostile: unknown[] = [
      remote,
      `#fff url(https://tracker.example/pixel.png)`,
      `#${'f'.repeat(1_000_000)}`,
      'red',
      'rgb(255, 0, 0)',
      'var(--accent)',
      '#12345',
      '#ggg',
      '',
      ' #ffffff',
      '#ffffff\n',
      0xffffff,
      ['#ffffff'],
      { r: 1 },
    ];

    /** A store whose document holds `fields` as a clip called `c`, written the way a peer could. */
    const withClip = (type: string, fields: Record<string, unknown>): ProjectStore => {
      const s = new ProjectStore();
      s.initIfEmpty();
      const m = new Y.Map<unknown>();
      s.doc.transact(() => {
        m.set('trackId', tracksOf(s.get()).video[0].id);
        m.set('type', type);
        for (const [key, value] of Object.entries(fields)) m.set(key, value);
        s.doc.getMap('clips').set('c', m);
      });
      return s;
    };

    it('reads a clip label, a marker colour and the background as hex or not at all', () => {
      for (const bad of hostile) {
        const s = withClip('video', { label: bad });
        s.doc.transact(() => {
          s.doc.getMap('markers').set('m', { frame: 10, name: 'Beat', color: bad, note: '' });
          s.doc.getMap('settings').set('background', bad);
        });
        const p = s.get();
        expect(p.clips.c.label, String(bad).slice(0, 40)).toBeNull();
        expect(p.markers.m.color).toBe('#f59e0b');
        expect(p.settings.background).toBe('#000000');
        expect(parseProjectFile(serializeProject(p))).toEqual(p);
      }
    });

    it('keeps hex colours and writes them out in full, in lower case', () => {
      const forms: [string, string][] = [
        ['#ef4444', '#ef4444'],
        ['#EF4444', '#ef4444'],
        ['#1af', '#11aaff'],
        ['#FA0', '#ffaa00'],
        ['#00000080', '#00000080'],
        ['#C6F84FCC', '#c6f84fcc'],
      ];
      for (const [written, read] of forms) {
        const s = withClip('video', { label: written });
        s.doc.transact(() => {
          s.doc.getMap('markers').set('m', { frame: 10, name: 'Beat', color: written, note: '' });
          s.doc.getMap('settings').set('background', written);
        });
        const p = s.get();
        expect(p.clips.c.label).toBe(read);
        expect(p.markers.m.color).toBe(read);
        expect(p.settings.background).toBe(read);
      }
      // No label is a value of its own: the chip takes the colour of its type.
      expect(withClip('video', { label: null }).get().clips.c.label).toBeNull();
    });

    it('reads the colours of titles, shapes, effects and transitions the same way', () => {
      const overlay = makeEffect('fill');
      const unknown = {
        id: 'fx9',
        type: 'fromTheFuture',
        enabled: true,
        params: { color: remote, amount: 1 },
      };
      const s = withClip('text', {
        text: {
          ...DEFAULT_TEXT,
          color: remote,
          gradient: { enabled: true, from: '#ABC', to: remote, angle: 30 },
          stroke: { enabled: true, color: remote, width: 0.1 },
          shadow: { ...DEFAULT_TEXT.shadow, color: remote },
          bg: { ...DEFAULT_TEXT.bg, enabled: true, color: '#00000080' },
        },
        shape: {
          ...DEFAULT_SHAPE,
          fill: remote,
          stroke: '#0F0',
          gradient: { enabled: true, from: remote, to: '#a855f7', angle: 45 },
        },
        effects: [
          { ...overlay, params: { ...overlay.params, color: remote } },
          { ...makeEffect('duotone'), params: { shadow: '#1B1464', highlight: remote, amount: 0.5 } },
          unknown,
        ],
        transIn: { ...makeTransition('dipToBlack', 12), params: { color: remote } },
        transOut: { ...makeTransition('flash', 8), params: { color: '#FFF', intensity: 2 } },
      });
      const c = s.get().clips.c;
      expect(c.text).toEqual({
        ...DEFAULT_TEXT,
        gradient: { enabled: true, from: '#aabbcc', to: DEFAULT_TEXT.gradient.to, angle: 30 },
        stroke: { enabled: true, color: DEFAULT_TEXT.stroke.color, width: 0.1 },
        bg: { ...DEFAULT_TEXT.bg, enabled: true, color: '#00000080' },
      });
      expect(c.shape).toEqual({
        ...DEFAULT_SHAPE,
        stroke: '#00ff00',
        gradient: { enabled: true, from: DEFAULT_SHAPE.gradient.from, to: '#a855f7', angle: 45 },
      });
      // A colour nobody can use gives way to the one the effect starts with.
      expect(c.effects[0].params).toEqual(overlay.params);
      expect(c.effects[1].params).toEqual({ shadow: '#1b1464', highlight: '#ff5e62', amount: 0.5 });
      expect(c.transIn!.params).toEqual({ color: '#000000' });
      expect(c.transOut!.params).toEqual({ color: '#ffffff', intensity: 2 });
      // An effect this version does not know has no schema to say which strings are colours, and
      // nothing draws controls for it.
      expect(c.effects[2]).toEqual(unknown);
      expect(JSON.stringify({ ...c, effects: c.effects.slice(0, 2) })).not.toContain('tracker.example');
      expect(parseProjectFile(serializeProject(s.get()))).toEqual(s.get());
      expect(() => exercise(s.get())).not.toThrow();
    });

    it('reads a hostile project file like a hostile document', () => {
      const s = withClip('shape', { label: '#ef4444', shape: { ...DEFAULT_SHAPE, fill: '#123456' } });
      s.commit([{ op: 'setMarker', marker: { id: 'm', frame: 3, name: '', color: '#10b981', note: '' } }]);
      const file = JSON.parse(serializeProject(s.get()));
      expect(parseProjectFile(JSON.stringify(file))).toEqual(s.get());
      file.project.clips.c.label = remote;
      file.project.clips.c.shape.fill = remote;
      file.project.markers.m.color = remote;
      file.project.settings.background = remote;
      const loaded = parseProjectFile(JSON.stringify(file))!;
      expect(loaded.clips.c.label).toBeNull();
      expect(loaded.clips.c.shape!.fill).toBe(DEFAULT_SHAPE.fill);
      expect(loaded.markers.m.color).toBe('#f59e0b');
      expect(loaded.settings.background).toBe('#000000');
      expect(JSON.stringify(loaded)).not.toContain('tracker.example');
    });
  });

  it('saves and loads project files', () => {
    const s = new ProjectStore();
    s.initIfEmpty({ name: 'File test' });
    const track = tracksOf(s.get()).video[0];
    s.commit([{ op: 'addClip', clip: makeClip('text', track.id, { duration: 30 }) }]);
    const text = serializeProject(s.get());
    const loaded = parseProjectFile(text)!;
    expect(loaded.settings.name).toBe('File test');
    expect(Object.keys(loaded.clips)).toHaveLength(1);
    expect(parseProjectFile('{"nope":1}')).toBeNull();
    expect(parseProjectFile('not json')).toBeNull();

    const t = new ProjectStore();
    t.initIfEmpty();
    t.replaceAll(loaded);
    expect(t.get().settings.name).toBe('File test');
    expect(Object.keys(t.get().clips)).toHaveLength(1);
    t.undo();
    expect(Object.keys(t.get().clips)).toHaveLength(0);
  });
});

/** A clip that counts something in frames wherever a clip can. */
const timed = (trackId: string): Clip =>
  makeClip('text', trackId, {
    start: 30,
    duration: 60,
    fadeIn: 10,
    fadeOut: 20,
    keyframes: {
      opacity: [
        { t: 0, v: 0, e: 'linear' },
        { t: 15, v: 1, e: 'hold' },
      ],
    },
    transIn: makeTransition('crossDissolve', 12),
    transOut: makeTransition('dipToBlack', 6),
    text: {
      ...DEFAULT_TEXT,
      animIn: { type: 'fade', duration: 15 },
      animOut: { type: 'fade', duration: 9 },
    },
  });
/** `timed` after going from 30 to 60 frames a second. */
const doubled = (c: Clip): Clip => ({
  ...c,
  start: 60,
  duration: 120,
  fadeIn: 20,
  fadeOut: 40,
  keyframes: {
    opacity: [
      { t: 0, v: 0, e: 'linear' },
      { t: 30, v: 1, e: 'hold' },
    ],
  },
  transIn: { ...c.transIn!, duration: 24 },
  transOut: { ...c.transOut!, duration: 12 },
  text: { ...c.text!, animIn: { type: 'fade', duration: 30 }, animOut: { type: 'fade', duration: 18 } },
});

describe('clips whose track is gone', () => {
  /** Two stores that only exchange updates when `sync()` is called. */
  const offlinePair = () => {
    const a = new ProjectStore();
    a.initIfEmpty();
    const b = new ProjectStore();
    const sync = () => {
      Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc), 'remote');
      Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc), 'remote');
    };
    sync();
    return { a, b, sync };
  };

  it('hides a clip when the track under it is undone away and returns it on redo', () => {
    const a = new ProjectStore();
    a.initIfEmpty();
    const b = new ProjectStore();
    connect(a.doc, b.doc);
    const base = tracksOf(a.get()).video[0];
    const keep = makeClip('video', base.id, { start: 0, duration: 50 });
    a.commit([{ op: 'addClip', clip: keep }]);

    const added = addTrack(b.get(), 'video');
    b.commit(added.edits);
    const clip = makeClip('video', added.trackId, { start: 300, duration: 100 });
    a.commit([{ op: 'addClip', clip }]);
    expect(b.get().clips[clip.id]).toEqual(clip);
    const keptBefore = a.get().clips[keep.id];

    b.undo();
    for (const s of [a, b]) {
      const p = s.get();
      expect(p.tracks[added.trackId]).toBeUndefined();
      expect(p.clips[clip.id]).toBeUndefined();
      expect(sequenceEnd(p)).toBe(50);
      expect(snapPoints(p, new Set())).toEqual([0, 50]);
      expect(clipsUnderFrame(p, 350)).toEqual([]);
      expect(displayTracks(p).map((t) => t.id)).not.toContain(added.trackId);
    }
    // The clip nobody touched is the very same object.
    expect(a.get().clips[keep.id]).toBe(keptBefore);
    // The clip is still in the document, waiting for its track.
    expect(a.doc.getMap('clips').has(clip.id)).toBe(true);

    b.redo();
    for (const s of [a, b]) {
      expect(s.get().tracks[added.trackId]).toBeDefined();
      expect(s.get().clips[clip.id]).toEqual(clip);
      expect(sequenceEnd(s.get())).toBe(400);
    }
    expect(a.get().clips).toEqual(b.get().clips);
  });

  it('hides a clip added while someone else deleted its track, until the delete is undone', () => {
    const { a, b, sync } = offlinePair();
    const track = tracksOf(a.get()).video[1];
    const old = makeClip('video', track.id, { start: 0, duration: 40 });
    a.commit([{ op: 'addClip', clip: old }]);
    sync();

    a.commit(removeTrack(a.get(), track.id));
    const late = makeClip('video', track.id, { start: 100, duration: 60 });
    b.commit([{ op: 'addClip', clip: late }]);
    expect(b.get().clips[late.id]).toEqual(late);
    sync();
    for (const s of [a, b]) {
      expect(s.get().tracks[track.id]).toBeUndefined();
      expect(Object.keys(s.get().clips)).toEqual([]);
      expect(sequenceEnd(s.get())).toBe(0);
      expect(() => resolveFrame(s.get(), 120)).not.toThrow();
    }

    a.undo();
    sync();
    for (const s of [a, b]) {
      expect(s.get().tracks[track.id]).toBeDefined();
      expect(s.get().clips[old.id]).toEqual(old);
      expect(s.get().clips[late.id]).toEqual(late);
    }
    expect(a.get()).toEqual(b.get());
  });

  it('follows a clip that is moved onto a missing track and back', () => {
    const { a, b, sync } = offlinePair();
    const [v1, v2] = tracksOf(a.get()).video;
    const clip = makeClip('video', v1.id, { start: 0, duration: 40 });
    a.commit([{ op: 'addClip', clip }]);
    sync();
    a.commit(removeTrack(a.get(), v2.id));
    b.commit([{ op: 'updateClip', id: clip.id, patch: { trackId: v2.id } }]);
    sync();
    expect(a.get().clips[clip.id]).toBeUndefined();
    expect(b.get().clips[clip.id]).toBeUndefined();
    b.undo();
    sync();
    expect(a.get().clips[clip.id]).toEqual(clip);
    expect(b.get().clips[clip.id]).toEqual(clip);
  });

  it('keeps the clip map and untouched clips referentially stable across track changes', () => {
    const s = new ProjectStore();
    s.initIfEmpty();
    const [v1, v2] = tracksOf(s.get()).video;
    const one = makeClip('video', v1.id, { start: 0, duration: 10 });
    const two = makeClip('video', v2.id, { start: 0, duration: 10 });
    s.commit([
      { op: 'addClip', clip: one },
      { op: 'addClip', clip: two },
    ]);
    const clips = s.get().clips;
    let calls = 0;
    s.subscribe(() => calls++);

    // Changing a track, or adding and removing an empty one, leaves the clip map alone.
    s.commit([{ op: 'updateTrack', id: v1.id, patch: { name: 'Main', muted: true } }]);
    const extra = addTrack(s.get(), 'audio');
    s.commit(extra.edits);
    s.commit(removeTrack(s.get(), extra.trackId));
    expect(s.get().clips).toBe(clips);
    expect(calls).toBe(3);

    // Removing only the track (as an undo of "add track" does) drops its clip and nothing else.
    s.commit([{ op: 'removeTrack', id: v2.id }]);
    expect(calls).toBe(4);
    expect(s.get().clips).not.toBe(clips);
    expect(Object.keys(s.get().clips)).toEqual([one.id]);
    expect(s.get().clips[one.id]).toBe(clips[one.id]);

    // An edit to the hidden clip changes nothing anyone can see, so nobody is notified.
    const hidden = s.get().clips;
    s.commit([{ op: 'updateClip', id: two.id, patch: { opacity: 0.5 } }]);
    expect(s.get().clips).toBe(hidden);
    expect(calls).toBe(4);

    s.undo();
    s.undo();
    expect(s.get().clips[two.id]).toEqual(two);
    expect(s.get().clips[one.id]).toBe(clips[one.id]);
  });

  it('reads an existing document without its trackless clips and drops them from project files', () => {
    const s = new ProjectStore();
    s.initIfEmpty();
    const [v1, v2] = tracksOf(s.get()).video;
    const one = makeClip('video', v1.id, { start: 0, duration: 10 });
    const two = makeClip('video', v2.id, { start: 0, duration: 99 });
    s.commit([
      { op: 'addClip', clip: one },
      { op: 'addClip', clip: two },
    ]);
    const file = serializeProject(s.get());
    s.commit([{ op: 'removeTrack', id: v2.id }]);

    const reopened = new ProjectStore(s.doc);
    expect(Object.keys(reopened.get().clips)).toEqual([one.id]);
    expect(sequenceEnd(reopened.get())).toBe(10);

    const edited = JSON.parse(file);
    delete edited.project.tracks[v2.id];
    expect(Object.keys(parseProjectFile(JSON.stringify(edited))!.clips)).toEqual([one.id]);
  });

  it('lists the hidden clips, as they are now', () => {
    const { a, b, sync } = offlinePair();
    const [v1, v2] = tracksOf(a.get()).video;
    const shown = makeClip('video', v1.id, { start: 0, duration: 10 });
    const one = makeClip('video', v2.id, { start: 0, duration: 40 });
    const two = makeClip('text', v2.id, { start: 50, duration: 20, text: DEFAULT_TEXT });
    a.commit([shown, one, two].map((clip): Edit => ({ op: 'addClip', clip })));
    sync();
    expect(a.hiddenClips()).toEqual([]);

    a.commit([{ op: 'removeTrack', id: v2.id }]);
    a.commit([{ op: 'updateClip', id: one.id, patch: { name: 'Kept' } }]);
    sync();
    const byId = (list: Clip[]) => list.slice().sort((x, y) => (x.id < y.id ? -1 : 1));
    for (const s of [a, b, new ProjectStore(a.doc)]) {
      expect(byId(s.hiddenClips())).toEqual(byId([{ ...one, name: 'Kept' }, two]));
      expect(Object.keys(s.get().clips)).toEqual([shown.id]);
    }

    // Giving one a track that exists is all it takes to have it back.
    b.commit([{ op: 'updateClip', id: two.id, patch: { trackId: v1.id } }]);
    sync();
    for (const s of [a, b]) {
      expect(s.hiddenClips()).toEqual([{ ...one, name: 'Kept' }]);
      expect(s.get().clips[two.id]).toEqual({ ...two, trackId: v1.id });
    }
    a.commit([{ op: 'removeClip', id: one.id }]);
    expect(a.hiddenClips()).toEqual([]);
  });

  it('re-times hidden clips with the frame rate, for everyone', () => {
    const a = new ProjectStore();
    a.initIfEmpty();
    const b = new ProjectStore();
    connect(a.doc, b.doc);
    const [v1, v2] = tracksOf(a.get()).video;
    const shown = timed(v1.id);
    const hidden = timed(v2.id);
    a.commit([
      { op: 'addClip', clip: shown },
      { op: 'addClip', clip: hidden },
    ]);
    a.commit([{ op: 'removeTrack', id: v2.id }]);
    expect(b.hiddenClips()).toEqual([hidden]);

    // Someone else changes the rate while the clip has no track.
    b.commit(changeFrameRate(b.get(), 60, 1));
    for (const s of [a, b]) {
      expect(s.get().settings.fpsNum).toBe(60);
      expect(s.get().clips[shown.id]).toEqual(doubled(shown));
      expect(s.hiddenClips()).toEqual([doubled(hidden)]);
    }

    // The track comes back: its clip is where it was in real time, like the one that never left.
    a.undo();
    for (const s of [a, b]) {
      expect(s.hiddenClips()).toEqual([]);
      expect(s.get().clips[hidden.id]).toEqual(doubled(hidden));
    }
    expect(a.get()).toEqual(b.get());
    expect(new ProjectStore(b.doc).get()).toEqual(b.get());
  });

  it('re-times a clip that waits for an undone track to be added again', () => {
    const a = new ProjectStore();
    a.initIfEmpty();
    const b = new ProjectStore();
    connect(a.doc, b.doc);
    const added = addTrack(a.get(), 'video');
    a.commit(added.edits);
    const clip = makeClip('video', added.trackId, { start: 100, duration: 50, fadeOut: 25 });
    b.commit([{ op: 'addClip', clip }]);
    a.undo();
    expect(a.hiddenClips()).toEqual([clip]);

    b.commit(changeFrameRate(b.get(), 24, 1));
    a.redo();
    for (const s of [a, b]) {
      expect(s.get().clips[clip.id]).toEqual({ ...clip, start: 80, duration: 40, fadeOut: 20 });
      expect(framesToSeconds(sequenceEnd(s.get()), s.get().settings)).toBe(5);
    }
  });

  it('undoes and redoes the re-timing of hidden clips with the rate change', () => {
    const s = new ProjectStore();
    s.initIfEmpty();
    const v2 = tracksOf(s.get()).video[1];
    const clip = timed(v2.id);
    s.commit([{ op: 'addClip', clip }]);
    s.commit([{ op: 'removeTrack', id: v2.id }]);
    s.commit(changeFrameRate(s.get(), 60, 1));
    expect(s.hiddenClips()).toEqual([doubled(clip)]);

    s.undo();
    expect(s.get().settings.fpsNum).toBe(30);
    expect(s.hiddenClips()).toEqual([clip]);
    s.undo();
    expect(s.get().clips[clip.id]).toEqual(clip);

    s.redo();
    s.redo();
    expect(s.get().settings.fpsNum).toBe(60);
    expect(s.hiddenClips()).toEqual([doubled(clip)]);
    expect(s.canRedo).toBe(false);
  });

  it('leaves hidden clips alone unless the rate really changes', () => {
    const s = new ProjectStore();
    s.initIfEmpty();
    const v2 = tracksOf(s.get()).video[1];
    // Half a frame of fade would be rounded by a re-timing.
    const clip = makeClip('video', v2.id, { start: 30, duration: 60, fadeIn: 2.5 });
    s.commit([{ op: 'addClip', clip }]);
    s.commit([{ op: 'removeTrack', id: v2.id }]);
    const stored = () => JSON.stringify((s.doc.getMap('clips').get(clip.id) as Y.Map<unknown>).toJSON());
    const before = stored();

    s.commit([{ op: 'settings', patch: { name: 'Renamed', background: '#101010' } }]);
    s.commit(changeFrameRate(s.get(), 30, 1));
    s.commit(changeFrameRate(s.get(), 30000, 1000));
    // There and back inside one commit is no change at all.
    s.commit([...changeFrameRate(s.get(), 60, 1), { op: 'settings', patch: { fpsNum: 30, fpsDen: 1 } }]);
    expect(stored()).toBe(before);
    expect(s.hiddenClips()).toEqual([clip]);

    // Two changes in one commit count as the one they add up to.
    s.commit([...changeFrameRate(s.get(), 60, 1), { op: 'settings', patch: { fpsNum: 15, fpsDen: 1 } }]);
    expect(s.hiddenClips()).toEqual([{ ...clip, start: 15, duration: 30, fadeIn: 1 }]);
  });
});

describe('undo and redo across a change of frame rate', () => {
  /** Two stores that see each other's edits as they are made, on a project of 30 frames a second. */
  const pair = () => {
    const a = new ProjectStore();
    a.initIfEmpty();
    const b = new ProjectStore();
    connect(a.doc, b.doc);
    return { a, b };
  };
  const marker = (frame: number) => ({ id: 'm1', frame, name: 'Beat', color: '#f59e0b', note: '' });

  it('brings a deleted track back with its clips where they were in real time', () => {
    const { a, b } = pair();
    const [v1, v2] = tracksOf(a.get()).video;
    const stays = timed(v1.id);
    const goes = timed(v2.id);
    a.commit([
      { op: 'addClip', clip: stays },
      { op: 'addClip', clip: goes },
    ]);
    // Deleting a track takes its clips out of the document: nothing is left to re-time.
    a.commit(removeTrack(a.get(), v2.id));
    expect(b.hiddenClips()).toEqual([]);
    b.commit(changeFrameRate(b.get(), 60, 1));

    a.undo();
    for (const s of [a, b]) {
      expect(s.get().tracks[v2.id]).toBeDefined();
      expect(s.get().clips[stays.id]).toEqual(doubled(stays));
      expect(s.get().clips[goes.id]).toEqual(doubled(goes));
    }
    expect(a.get()).toEqual(b.get());
    expect(new ProjectStore(b.doc).get()).toEqual(b.get());

    // The re-timing belongs to the undo: one redo takes all of it away, one undo brings it back.
    expect(a.undoManager.redoStack).toHaveLength(1);
    a.redo();
    expect(a.canRedo).toBe(false);
    for (const s of [a, b]) {
      expect(s.get().tracks[v2.id]).toBeUndefined();
      expect(Object.keys(s.get().clips)).toEqual([stays.id]);
      expect(s.hiddenClips()).toEqual([]);
    }
    a.undo();
    expect(b.get().clips[goes.id]).toEqual(doubled(goes));
    expect(a.get()).toEqual(b.get());
  });

  it('keeps one time base on a track that got a clip while it was being deleted', () => {
    const a = new ProjectStore();
    a.initIfEmpty({ fpsNum: 60, fpsDen: 1 });
    const b = new ProjectStore();
    const sync = () => {
      Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc), 'remote');
      Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc), 'remote');
    };
    sync();
    const track = tracksOf(a.get()).video[1];
    const old = makeClip('video', track.id, { start: 0, duration: 80 });
    a.commit([{ op: 'addClip', clip: old }]);
    sync();
    a.commit(removeTrack(a.get(), track.id));
    const late = makeClip('video', track.id, { start: 100, duration: 60 });
    b.commit([{ op: 'addClip', clip: late }]);
    sync();
    // The late clip waits without a track and is re-timed; the deleted one is not there to be.
    b.commit(changeFrameRate(b.get(), 30, 1));
    sync();

    a.undo();
    sync();
    for (const s of [a, b]) {
      expect(s.get().clips[old.id]).toEqual({ ...old, duration: 40 });
      expect(s.get().clips[late.id]).toEqual({ ...late, start: 50, duration: 30 });
    }
    expect(a.get()).toEqual(b.get());
  });

  it('re-times a single field that an undo puts back', () => {
    const { a, b } = pair();
    const v1 = tracksOf(a.get()).video[0];
    const clip = makeClip('video', v1.id, { start: 30, duration: 60, fadeIn: 15 });
    a.commit([{ op: 'addClip', clip }]);
    a.commit([{ op: 'updateClip', id: clip.id, patch: { start: 0 } }]);
    a.commit([{ op: 'updateClip', id: clip.id, patch: { fadeIn: 0 } }]);
    // Neither zero is touched by the change of rate, so both undos go through.
    b.commit(changeFrameRate(b.get(), 60, 1));
    expect(a.get().clips[clip.id]).toMatchObject({ start: 0, duration: 120, fadeIn: 0 });

    a.undo();
    expect(b.get().clips[clip.id]).toMatchObject({ start: 0, duration: 120, fadeIn: 30 });
    a.undo();
    expect(b.get().clips[clip.id]).toMatchObject({ start: 60, duration: 120, fadeIn: 30 });
    a.redo();
    a.redo();
    expect(b.get().clips[clip.id]).toMatchObject({ start: 0, duration: 120, fadeIn: 0 });
    expect(a.canRedo).toBe(false);
    expect(a.get()).toEqual(b.get());
  });

  it('lets an earlier step take away what came back re-timed', () => {
    const { a, b } = pair();
    const v2 = tracksOf(a.get()).video[1];
    const clip = makeClip('video', v2.id, { start: 30, duration: 60 });
    a.commit([{ op: 'addClip', clip }]);
    a.commit([
      { op: 'updateClip', id: clip.id, patch: { fadeIn: 15, transIn: makeTransition('crossDissolve', 12) } },
    ]);
    a.commit(removeTrack(a.get(), v2.id));
    b.commit(changeFrameRate(b.get(), 60, 1));

    a.undo();
    expect(b.get().clips[clip.id]).toMatchObject({ start: 60, fadeIn: 30, transIn: { duration: 24 } });
    // The step before gave the clip its fade and transition. Undoing it removes them, re-timed as
    // they are, and does not reach past them for the step that added the clip.
    a.undo();
    expect(b.get().clips[clip.id]).toEqual({ ...clip, start: 60, duration: 120 });
    a.undo();
    expect(b.get().clips[clip.id]).toBeUndefined();
    expect(b.get().tracks[v2.id]).toBeDefined();

    a.redo();
    a.redo();
    expect(b.get().clips[clip.id]).toMatchObject({ start: 60, fadeIn: 30, transIn: { duration: 24 } });
    a.redo();
    expect(a.canRedo).toBe(false);
    expect(b.get().tracks[v2.id]).toBeUndefined();
    expect(a.get()).toEqual(b.get());
  });

  it('re-times a marker that comes back', () => {
    const { a, b } = pair();
    a.commit([{ op: 'setMarker', marker: marker(30) }]);
    a.commit([{ op: 'removeMarker', id: 'm1' }]);
    b.commit(changeFrameRate(b.get(), 60, 1));
    a.undo();
    expect(b.get().markers.m1).toEqual(marker(60));
    a.redo();
    expect(b.get().markers.m1).toBeUndefined();
    a.undo();
    expect(b.get().markers.m1).toEqual(marker(60));

    // And one that a redo brings back, after the step that added it was undone at the other rate.
    a.undo();
    expect(b.get().markers.m1).toBeUndefined();
    b.commit(changeFrameRate(b.get(), 30, 1));
    a.redo();
    expect(b.get().markers.m1).toEqual(marker(30));
    expect(a.get()).toEqual(b.get());
  });

  it('re-times what a redo puts back', () => {
    const { a, b } = pair();
    const v1 = tracksOf(a.get()).video[0];
    const clip = timed(v1.id);
    a.commit([{ op: 'addClip', clip }]);
    a.undo();
    b.commit(changeFrameRate(b.get(), 60, 1));
    a.redo();
    expect(a.get().clips[clip.id]).toEqual(doubled(clip));
    expect(b.get().clips[clip.id]).toEqual(doubled(clip));
    a.undo();
    expect(b.get().clips[clip.id]).toBeUndefined();
  });

  it('re-times what others did since when a change of rate is undone, and gives it back on redo', () => {
    const { a, b } = pair();
    const v1 = tracksOf(a.get()).video[0];
    const old = timed(v1.id);
    a.commit([{ op: 'addClip', clip: old }]);
    b.commit(changeFrameRate(b.get(), 60, 1));
    // Made at 60 frames a second, and no part of the change that B is about to undo.
    const late = makeClip('video', v1.id, { start: 240, duration: 120, fadeOut: 30 });
    a.commit([
      { op: 'addClip', clip: late },
      { op: 'updateClip', id: old.id, patch: { start: 600 } },
      { op: 'setMarker', marker: marker(300) },
    ]);
    const at60 = a.get();

    b.undo();
    for (const s of [a, b]) {
      expect(s.get().settings.fpsNum).toBe(30);
      expect(s.get().clips[late.id]).toEqual({ ...late, start: 120, duration: 60, fadeOut: 15 });
      expect(s.get().clips[old.id]).toEqual({ ...old, start: 300 });
      expect(s.get().markers.m1).toEqual(marker(150));
    }
    b.redo();
    expect(b.canRedo).toBe(false);
    expect(a.get()).toEqual(at60);
    expect(b.get()).toEqual(at60);
  });

  it('returns to the numbers of the rate that returns', () => {
    const { a, b } = pair();
    const [v1, v2] = tracksOf(a.get()).video;
    const stays = timed(v1.id);
    const goes = timed(v2.id);
    a.commit([
      { op: 'addClip', clip: stays },
      { op: 'addClip', clip: goes },
    ]);
    a.commit(removeTrack(a.get(), v2.id));
    b.commit(changeFrameRate(b.get(), 60, 1));
    a.undo();
    b.undo();
    for (const s of [a, b]) {
      expect(s.get().settings.fpsNum).toBe(30);
      expect(s.get().clips[stays.id]).toEqual(stays);
      expect(s.get().clips[goes.id]).toEqual(goes);
    }
  });

  it('undoes a change of rate exactly, also where the change left a value as it was', () => {
    const s = new ProjectStore();
    s.initIfEmpty({ fpsNum: 60, fpsDen: 1 });
    const v1 = tracksOf(s.get()).video[0];
    // Half of one frame rounds to one frame: at 30 frames a second all of this reads the same.
    const tiny = makeClip('video', v1.id, {
      start: 1,
      duration: 1,
      fadeIn: 1,
      transIn: makeTransition('crossDissolve', 1),
    });
    const odd = makeClip('video', v1.id, { start: 3, duration: 5, fadeIn: 2.5, fadeOut: 1 });
    s.commit([
      { op: 'addClip', clip: tiny },
      { op: 'addClip', clip: odd },
      { op: 'setMarker', marker: marker(1) },
    ]);
    const at60 = s.get();
    s.commit(changeFrameRate(s.get(), 30, 1));
    const at30 = s.get();
    expect(at30.clips[tiny.id]).toEqual(tiny);
    expect(at30.clips[odd.id]).toMatchObject({ start: 2, duration: 2, fadeIn: 1, fadeOut: 1 });

    s.undo();
    expect(s.get()).toEqual(at60);
    s.redo();
    expect(s.get()).toEqual(at30);
    s.undo();
    expect(s.get()).toEqual(at60);
  });

  it('starts a new step when the rate changes under a gesture', () => {
    const { a, b } = pair();
    const v1 = tracksOf(a.get()).video[0];
    const clip = makeClip('video', v1.id, { start: 30, duration: 60 });
    a.commit([{ op: 'addClip', clip }]);
    a.beginGesture();
    for (const start of [40, 50])
      a.commit([{ op: 'updateClip', id: clip.id, patch: { start } }], { merge: true });
    expect(a.undoManager.undoStack).toHaveLength(2);
    b.commit(changeFrameRate(b.get(), 60, 1));
    for (const start of [120, 140])
      a.commit([{ op: 'updateClip', id: clip.id, patch: { start } }], { merge: true });
    expect(a.undoManager.undoStack).toHaveLength(3);

    // What was dragged at 60 frames a second, then what was dragged at 30.
    a.undo();
    expect(b.get().clips[clip.id].start).toBe(100);
    a.undo();
    expect(b.get().clips[clip.id].start).toBe(60);
    a.redo();
    a.redo();
    expect(b.get().clips[clip.id].start).toBe(140);
  });
});

describe('ReviewStore', () => {
  it('syncs comments and replies', () => {
    const a = new ReviewStore();
    const b = new ReviewStore();
    connect(a.doc, b.doc);
    const id = a.add({
      frame: 120,
      text: 'Tighten this cut',
      authorId: 'u1',
      authorName: 'Ana',
      authorColor: '#f00',
      x: null,
      y: null,
    });
    a.add({
      frame: 10,
      text: 'Love the open',
      authorId: 'u1',
      authorName: 'Ana',
      authorColor: '#f00',
      x: 0.5,
      y: 0.5,
    });
    expect(b.get().map((c) => c.frame)).toEqual([10, 120]);
    b.reply(id, { text: 'Done', authorId: 'u2', authorName: 'Ben', authorColor: '#0f0' });
    b.update(id, { resolved: true });
    const c = a.get().find((x) => x.id === id)!;
    expect(c.replies).toHaveLength(1);
    expect(c.resolved).toBe(true);
    a.remove(id);
    expect(b.get()).toHaveLength(1);
  });
});

describe('the project a store shows', () => {
  /** A view of the main timeline: its records and those of its one sequence are the same objects. */
  const mainView = (p: Project): void => {
    expect(p.seq).toBe(MAIN);
    expect(Object.keys(p.sequences)).toEqual([MAIN]);
    expect(p.sequences[MAIN].id).toBe(MAIN);
    expect(p.sequences[MAIN].tracks).toBe(p.tracks);
    expect(p.sequences[MAIN].clips).toBe(p.clips);
    expect(p.sequences[MAIN].markers).toBe(p.markers);
    for (const t of Object.values(p.tracks)) expect(t.seq).toBe(MAIN);
    for (const c of Object.values(p.clips)) expect(c.seqId).toBeNull();
  };
  /** The keys of a track's map, in the order they are written in: what they have always been. */
  const TRACK_KEYS = [
    'kind',
    'name',
    'order',
    'muted',
    'solo',
    'locked',
    'hidden',
    'height',
    'volume',
    'pan',
    'eq',
    'compressor',
  ];
  const trackMaps = (s: ProjectStore): Y.Map<unknown>[] =>
    Array.from((s.doc.getMap('tracks') as Y.Map<Y.Map<unknown>>).values());

  it('is a view of the main timeline through everything that changes it', () => {
    const a = new ProjectStore();
    mainView(a.get());
    expect(a.get().tracks).toEqual({});
    a.initIfEmpty();
    const b = new ProjectStore();
    connect(a.doc, b.doc);
    const [v1, v2] = tracksOf(a.get()).video;
    const clip = makeClip('video', v1.id, { start: 0, duration: 30 });
    const steps: (() => void)[] = [
      () => a.commit([{ op: 'addClip', clip }]),
      () => a.commit([{ op: 'updateClip', id: clip.id, patch: { start: 10 } }]),
      () => b.commit([{ op: 'updateTrack', id: v1.id, patch: { name: 'Picture' } }]),
      () =>
        a.commit([{ op: 'setMarker', marker: { id: 'm', frame: 3, name: '', color: '#ef4444', note: '' } }]),
      () => a.commit([{ op: 'addFolder', folder: { id: 'f', name: 'Day 1', parentId: null } }]),
      () => b.commit([{ op: 'settings', patch: { name: 'Renamed', fpsNum: 24 } }]),
      () =>
        a.commit([
          { op: 'addAsset', asset: { ...ASSET_DEFAULTS, id: 'file', name: 'a.mp4', kind: 'video' } },
        ]),
      () => a.commit(addTrack(a.get(), 'audio').edits),
      // The track goes with a clip still on it: the clip is hidden, and comes back with the track.
      () => b.commit([{ op: 'updateClip', id: clip.id, patch: { trackId: v2.id } }]),
      () => b.commit([{ op: 'removeTrack', id: v2.id }]),
      () => b.undo(),
      () => a.undo(),
      () => a.redo(),
      () => a.commit([{ op: 'removeMarker', id: 'm' }]),
      () => a.replaceAll(b.get()),
      () => a.undo(),
    ];
    for (const step of steps) {
      step();
      mainView(a.get());
      mainView(b.get());
      expect(b.get()).toEqual(a.get());
    }
    // A store that opens the document later reads the same view.
    const late = new ProjectStore(a.doc);
    mainView(late.get());
    expect(late.get()).toEqual(a.get());
  });

  it('makes its main sequence anew only when the tracks, clips or markers change', () => {
    const s = new ProjectStore();
    s.initIfEmpty();
    const [v1] = tracksOf(s.get()).video;
    const clip = makeClip('video', v1.id, { start: 0, duration: 30 });
    s.commit([{ op: 'addClip', clip }]);

    let before = s.get();
    s.commit([{ op: 'settings', patch: { name: 'Renamed' } }]);
    s.commit([{ op: 'addAsset', asset: { ...ASSET_DEFAULTS, id: 'file', name: 'a.mp4', kind: 'video' } }]);
    s.commit([{ op: 'addFolder', folder: { id: 'f', name: 'Day 1', parentId: null } }]);
    expect(s.get()).not.toBe(before);
    expect(s.get().sequences).toBe(before.sequences);
    expect(s.get().clips).toBe(before.clips);

    s.commit([{ op: 'updateClip', id: clip.id, patch: { start: 5 } }]);
    expect(s.get().sequences[MAIN]).not.toBe(before.sequences[MAIN]);
    expect(s.get().clips).not.toBe(before.clips);
    expect(s.get().tracks).toBe(before.tracks);
    expect(s.get().markers).toBe(before.markers);
    mainView(s.get());

    before = s.get();
    s.commit([{ op: 'setMarker', marker: { id: 'm', frame: 3, name: '', color: '#ef4444', note: '' } }]);
    expect(s.get().markers).not.toBe(before.markers);
    expect(s.get().clips).toBe(before.clips);
    expect(s.get().tracks).toBe(before.tracks);
    mainView(s.get());

    before = s.get();
    s.commit([{ op: 'updateTrack', id: v1.id, patch: { muted: true } }]);
    expect(s.get().tracks).not.toBe(before.tracks);
    expect(s.get().clips).toBe(before.clips);
    expect(s.get().markers).toBe(before.markers);
    mainView(s.get());

    // The same object until something changes it, and the view from the main timeline is itself.
    expect(s.get()).toBe(s.get());
    expect(viewOf(s.get(), MAIN)).toBe(s.get());
  });

  it("holds no word of a sequence in a fresh project's track maps", () => {
    const s = new ProjectStore();
    s.initIfEmpty();
    expect(trackMaps(s)).toHaveLength(4);
    for (const map of trackMaps(s)) {
      expect(map.has('seq')).toBe(false);
      expect(Array.from(map.keys())).toEqual(TRACK_KEYS);
    }
    for (const t of Object.values(s.get().tracks)) expect(t.seq).toBe(MAIN);
    expect(s.doc.getMap('meta').get('schema')).toBe(1);
  });

  it('writes a track of the main timeline as it always was, however the track comes to be written', () => {
    const s = new ProjectStore();
    s.initIfEmpty();
    const [v1] = tracksOf(s.get()).video;
    // Added by an operation, added as an edit, patched with its sequence named, and written
    // again when the whole project is replaced.
    s.commit(addTrack(s.get(), 'video').edits);
    const track = makeTrack('audio', 5, 'Music');
    s.commit([{ op: 'addTrack', track }]);
    s.commit([{ op: 'updateTrack', id: v1.id, patch: { name: 'Picture', seq: 'elsewhere' } }]);
    s.commit([{ op: 'updateTrack', id: track.id, patch: { seq: MAIN, volume: -3 } }]);
    const check = () => {
      expect(trackMaps(s)).toHaveLength(6);
      for (const map of trackMaps(s)) expect(Array.from(map.keys()).sort()).toEqual([...TRACK_KEYS].sort());
      expect(s.get().tracks[v1.id]).toEqual({ ...v1, name: 'Picture' });
      expect(s.get().tracks[track.id]).toEqual({ ...track, volume: -3 });
    };
    check();
    s.replaceAll(s.get());
    check();
    s.replaceAll(parseProjectFile(serializeProject(s.get()))!);
    check();
    s.undo();
    check();
  });

  it('writes, byte for byte, the document that was written before there were sequences', () => {
    // The same project written twice under one client id: by the store, and by hand the way
    // the store wrote it then, every key of a track's map in the order of the track's fields.
    const byStore = new Y.Doc();
    byStore.clientID = 7;
    const s = new ProjectStore(byStore);
    s.initIfEmpty({ name: 'Bytes' });
    const added = makeTrack('audio', 2, 'Music');
    const clip = makeClip('video', tracksOf(s.get()).video[0].id, { id: 'clip1', start: 4, duration: 20 });
    s.commit([{ op: 'addTrack', track: added }], { undoable: false });
    s.commit([{ op: 'addClip', clip }], { undoable: false });
    s.commit([{ op: 'updateClip', id: clip.id, patch: { ...clip, start: 9 } }], { undoable: false });

    const byHand = new Y.Doc();
    byHand.clientID = 7;
    const write = (track: Track) => {
      const map = new Y.Map<unknown>();
      for (const key of TRACK_KEYS) map.set(key, (track as unknown as Record<string, unknown>)[key]);
      byHand.getMap('tracks').set(track.id, map);
    };
    byHand.transact(() => {
      byHand.getMap('meta').set('schema', 1);
      // Without the settings of the sound, which stand at what they are for every project without them.
      const { masterVolume: _, limiter: __, ceiling: ___, loudnessTarget: ____, ...rest } = DEFAULT_SETTINGS;
      for (const [k, v] of Object.entries({ ...rest, name: 'Bytes' })) byHand.getMap('settings').set(k, v);
      const starters = Object.values(s.get().tracks).filter((t) => t.id !== added.id);
      expect(starters).toHaveLength(4);
      // In the order the store wrote them: pictures first, each kind from the bottom up.
      for (const track of [...tracksOf(s.get()).video, ...tracksOf(s.get()).audio]) {
        if (track.id !== added.id) write(track);
      }
    });
    byHand.transact(() => write(added));
    byHand.transact(() => {
      const map = new Y.Map<unknown>();
      map.set('start', 4);
      map.set('duration', 20);
      map.set('trackId', clip.trackId);
      map.set('type', 'video');
      byHand.getMap('clips').set('clip1', map);
    });
    byHand.transact(() => (byHand.getMap('clips').get('clip1') as Y.Map<unknown>).set('start', 9));

    expect(Array.from(Y.encodeStateAsUpdate(byStore))).toEqual(Array.from(Y.encodeStateAsUpdate(byHand)));
    // The store listens to the two maps that compound clips are kept in, and has written to neither.
    expect(Array.from(byStore.share.keys()).sort()).toEqual(
      [
        'assets',
        'clips',
        'folders',
        'markers',
        'meta',
        'seqTracks',
        'sequences',
        'settings',
        'tracks',
      ].sort(),
    );
    expect(byStore.getMap('sequences').size).toBe(0);
    expect(byStore.getMap('seqTracks').size).toBe(0);
  });

  it('writes on a clip that shows no sequence nothing that says so', () => {
    const s = new ProjectStore();
    s.initIfEmpty();
    const clip = makeClip('video', tracksOf(s.get()).video[0].id, { start: 0, duration: 30 });
    expect(clip.seqId).toBeNull();
    s.commit([{ op: 'addClip', clip }]);
    s.commit([{ op: 'updateClip', id: clip.id, patch: { ...clip, start: 5, seqId: null } }]);
    const map = s.doc.getMap('clips').get(clip.id) as Y.Map<unknown>;
    expect(map.has('seqId')).toBe(false);
    expect(Array.from(map.keys()).sort()).toEqual(['duration', 'start', 'trackId', 'type']);
    expect(s.get().clips[clip.id]).toEqual({ ...clip, start: 5 });
    s.replaceAll(s.get());
    expect((s.doc.getMap('clips').get(clip.id) as Y.Map<unknown>).has('seqId')).toBe(false);
  });

  it('reads a track of the main timeline as one, whatever its map says of a sequence', () => {
    const s = new ProjectStore();
    s.initIfEmpty();
    const [v1] = tracksOf(s.get()).video;
    s.doc.transact(() => {
      (s.doc.getMap('tracks').get(v1.id) as Y.Map<unknown>).set('seq', 'elsewhere');
    }, 'peer');
    expect(s.get().tracks[v1.id]).toEqual(v1);
    expect(new ProjectStore(s.doc).get().tracks[v1.id].seq).toBe(MAIN);
    mainView(s.get());
  });

  it('keeps a track made for another sequence off the main timeline', () => {
    const s = new ProjectStore();
    s.initIfEmpty();
    const before = s.get();
    const inner = makeTrack('video', 0, undefined, 'inside');
    s.commit([{ op: 'addTrack', track: inner }]);
    expect(s.doc.getMap('tracks').has(inner.id)).toBe(false);
    expect(Object.hasOwn(s.get().tracks, inner.id)).toBe(false);
    expect(tracksOf(s.get())).toEqual(tracksOf(before));
  });

  it('writes the whole project to the document, whichever sequence the project it is given shows', () => {
    const s = new ProjectStore();
    s.initIfEmpty();
    const track = makeTrack('video', 0);
    const clip = makeClip('video', track.id, { start: 0, duration: 30 });
    const given = applyEdits(s.get(), [
      ...Object.keys(s.get().tracks).map((id): Edit => ({ op: 'removeTrack', id })),
      { op: 'addTrack', track },
      { op: 'addClip', clip },
      { op: 'addSequence', sequence: { id: 'inside', name: 'Compound 1', createdAt: 0 } },
    ]);
    /** A view of the main timeline of a project that has the compound clip as well. */
    const mainOfBoth = (p: Project): void => {
      expect(p.seq).toBe(MAIN);
      expect(Object.keys(p.sequences).sort()).toEqual(['inside', MAIN].sort());
      expect(p.sequences[MAIN].tracks).toBe(p.tracks);
      expect(p.sequences[MAIN].clips).toBe(p.clips);
      expect(p.sequences[MAIN].markers).toBe(p.markers);
      expect(p.sequences.inside).toMatchObject({ id: 'inside', name: 'Compound 1', tracks: {}, clips: {} });
    };
    s.replaceAll(viewOf(given, 'inside'));
    expect(s.get().tracks).toEqual({ [track.id]: track });
    expect(s.get().clips).toEqual({ [clip.id]: clip });
    mainOfBoth(s.get());
    // A copy with records changed by hand is written as the copy has them.
    const moved = { ...clip, start: 50 };
    s.replaceAll({ ...given, clips: { [clip.id]: moved } });
    expect(s.get().clips).toEqual({ [clip.id]: moved });
    mainOfBoth(s.get());
  });

  it('writes a project file in the layout it always had', () => {
    const s = new ProjectStore();
    s.initIfEmpty();
    const [v1] = tracksOf(s.get()).video;
    const clip = makeClip('video', v1.id, { start: 0, duration: 30 });
    s.commit([
      { op: 'addClip', clip },
      { op: 'setMarker', marker: { id: 'm', frame: 3, name: '', color: '#ef4444', note: '' } },
    ]);
    const text = serializeProject(s.get());
    const file = JSON.parse(text);
    expect(file.format).toBe('tandem-project');
    expect(file.schema).toBe(1);
    expect(Object.keys(file.project)).toEqual([
      'settings',
      'assets',
      'tracks',
      'clips',
      'folders',
      'markers',
    ]);
    for (const t of Object.values(file.project.tracks)) {
      expect(Object.keys(t as object).sort()).toEqual([...TRACK_KEYS, 'id'].sort());
    }
    for (const key of ['"seq"', '"seqId"', '"sequences"']) expect(text).not.toContain(key);
    // A project with a compound clip is the same file from whichever of its sequences it shows:
    // this one, and the compound clip after it.
    const withInner = applyEdits(s.get(), [
      { op: 'addSequence', sequence: { id: 'inside', name: 'Compound 1', createdAt: 0 } },
    ]);
    const both = JSON.parse(serializeProject(viewOf(withInner, 'inside')));
    expect(serializeProject(viewOf(withInner, 'inside'))).toBe(serializeProject(withInner));
    expect(both.schema).toBe(2);
    expect(Object.keys(both.project)).toEqual([...Object.keys(file.project), 'sequences']);
    const { sequences, ...mainOnly } = both.project;
    expect(mainOnly).toEqual(file.project);
    expect(sequences).toEqual({ inside: { name: 'Compound 1', createdAt: 0, tracks: {}, clips: {} } });
    const read = parseProjectFile(text)!;
    mainView(read);
    expect(read).toEqual(s.get());
    expect(serializeProject(read)).toBe(text);
  });

  it('reads a file from before there were sequences as a view of its main timeline', () => {
    const track = { id: 'v', kind: 'video', name: 'V', order: 0 };
    const text = JSON.stringify({
      format: 'tandem-project',
      schema: 1,
      project: {
        settings: { name: 'Old' },
        assets: {},
        tracks: { v: track },
        clips: {
          c: { id: 'c', trackId: 'v', type: 'video', start: 0, duration: 10 },
          lost: { id: 'lost', trackId: 'gone', type: 'video', start: 0, duration: 10 },
        },
        folders: {},
        markers: {},
      },
    });
    const p = parseProjectFile(text)!;
    mainView(p);
    expect(p.settings.name).toBe('Old');
    expect(p.tracks.v).toMatchObject({ ...track, seq: MAIN });
    expect(Object.keys(p.clips)).toEqual(['c']);
    expect(p.clips.c.seqId).toBeNull();
  });
});

describe('a project from before there were sequences', () => {
  // What the code wrote before it knew of sequences, for the piece of work below under the same
  // ids: the document as one update, and the project file.
  const BEFORE = JSON.parse(
    readFileSync(new URL('./fixtures/before-sequences.json', import.meta.url), 'utf8'),
  ) as { update: string; file: string };
  /** The same text, said without printing two long texts when it is not. */
  const sameText = (now: string, then: string, what: string): void =>
    expect(now === then, `${what}: ${now.length} characters now, ${then.length} then`).toBe(true);

  /** Ids that are the same on every run, for as long as the function it returns has not been called. */
  function fixedIds(): () => void {
    let seed = 20240607;
    const spy = vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation((bytes) => {
      const out = bytes as unknown as Uint8Array;
      for (let i = 0; i < out.length; i++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        out[i] = seed >>> 24;
      }
      return bytes;
    });
    return () => spy.mockRestore();
  }

  /**
   * A short piece of work on a new project, by one person: media on the starter tracks and on tracks
   * that operations add, a title, a split, a trim, a slip, a track and a clip patched with all of
   * their fields, a marker, a paste, a change of frame rate taken back, a track removed and brought
   * back, and the whole project replaced by its own file.
   */
  function sessionBefore(): ProjectStore {
    const doc = new Y.Doc();
    doc.clientID = 1001;
    const s = new ProjectStore(doc);
    s.initIfEmpty({ name: 'Before sequences', fpsNum: 30000, fpsDen: 1001 });
    const take: Asset = {
      ...ASSET_DEFAULTS,
      id: 'take',
      name: 'take.mp4',
      kind: 'video',
      duration: 12.5,
      width: 1920,
      height: 1080,
      fps: 29.97,
      hasVideo: true,
      hasAudio: true,
    };
    s.commit([
      { op: 'addAsset', asset: take },
      { op: 'addFolder', folder: { id: 'day1', name: 'Day 1', parentId: null } },
    ]);
    // The same frames three times over: on the starter tracks, then on tracks the operation adds.
    for (let i = 0; i < 3; i++) {
      s.commit(addAssetToTimeline(s.get(), take, { frame: 10, sourceIn: 1, sourceOut: 6 }).edits);
    }
    // A title that has no name of its own was called that then.
    s.commit(addGenerator(s.get(), 'text', { frame: 10, duration: 45, init: { name: 'Text' } }).edits);
    s.commit(addTrack(s.get(), 'audio').edits);
    const [v1] = tracksOf(s.get()).video;
    const first = clipsOnTrack(s.get(), v1.id)[0];
    s.commit(splitClips(s.get(), withLinked(s.get(), [first.id]), 70).edits);
    s.commit(trimClips(s.get(), [first.id], 'start', 12));
    s.commit(slipClips(s.get(), [first.id], 9));
    s.commit([
      { op: 'updateTrack', id: v1.id, patch: { ...s.get().tracks[v1.id], name: 'Picture', muted: true } },
      { op: 'updateClip', id: first.id, patch: { ...s.get().clips[first.id], opacity: 0.5 } },
      { op: 'setMarker', marker: { id: 'beat', frame: 48, name: 'Beat', color: '#ef4444', note: '' } },
    ]);
    s.commit(pasteClips(s.get(), [s.get().clips[first.id]], 400).edits);
    s.commit(changeFrameRate(s.get(), 25, 1));
    s.undo();
    s.commit(removeTrack(s.get(), tracksOf(s.get()).audio.at(-1)!.id));
    s.undo();
    s.replaceAll(parseProjectFile(serializeProject(s.get()))!);
    return s;
  }

  /** The file as it is written now: a title says of itself how it grows, and what it was in another frame. */
  const asWrittenNow = (file: string): string =>
    file
      .replace(/"letterSpacing":[^,]+,/g, '$&"grow":"middle",')
      .replace(/"boxWidth":[^,]+,/g, '$&"fitted":null,');

  /**
   * Every change in an update as text, in the order it is written in: whose it is, what it is of and
   * what it writes, a title without what it says of itself only now.
   */
  const changesIn = (update: Uint8Array): string[] =>
    Y.decodeUpdate(update).structs.map((struct) => {
      const { id, length, parentSub, content } = struct as Y.Item & { content?: { arr?: unknown[] } };
      const written = JSON.stringify(content?.arr, (key, value) =>
        key === 'grow' || key === 'fitted' ? undefined : value,
      );
      return `${id.client}:${id.clock}+${length} ${parentSub} ${content?.constructor.name} ${written}`;
    });

  /** The project of a file as a store shows it now: every track on the main timeline, no clip showing a sequence. */
  const withNewFields = (file: string): unknown => {
    const p = JSON.parse(asWrittenNow(file)).project;
    for (const t of Object.values(p.tracks) as Record<string, unknown>[])
      Object.assign(t, { seq: MAIN, speech: false, duck: null, volumeKeys: null });
    Object.assign(p.settings, { masterVolume: 0, limiter: true, ceiling: -1, loudnessTarget: 'youtube' });
    for (const c of Object.values(p.clips) as Record<string, unknown>[]) {
      Object.assign(c, { seqId: null, steady: null, clearVoice: 0 });
      if (c.text) Object.assign(c.text, { spoken: DEFAULT_TEXT.spoken, words: null });
    }
    return p;
  };

  it('is written as it was then, to the document and to a file, but for what a title says only now', () => {
    const restore = fixedIds();
    try {
      const s = sessionBefore();
      expect(Object.keys(s.get().tracks)).toHaveLength(8);
      expect(Object.keys(s.get().clips)).toHaveLength(10);
      expect(JSON.parse(serializeProject(s.get()))).toEqual(JSON.parse(asWrittenNow(BEFORE.file)));
      sameText(serializeProject(s.get()), asWrittenNow(BEFORE.file), 'the file');
      const before = changesIn(Buffer.from(BEFORE.update, 'base64'));
      expect(before.length).toBeGreaterThan(100);
      expect(changesIn(Y.encodeStateAsUpdate(s.doc))).toEqual(before);
    } finally {
      restore();
    }
  });

  it('opens as the project it was, seen from its main timeline, and is not written to', () => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Buffer.from(BEFORE.update, 'base64'));
    let written = 0;
    doc.on('update', () => written++);
    const s = new ProjectStore(doc);
    const p = s.get();
    expect(p.seq).toBe(MAIN);
    expect(Object.keys(p.sequences)).toEqual([MAIN]);
    expect(p.sequences[MAIN].tracks).toBe(p.tracks);
    expect(p.sequences[MAIN].clips).toBe(p.clips);
    expect(p.sequences[MAIN].markers).toBe(p.markers);
    // What it had then, and the fields that are new.
    const { sequences: _, seq: __, ...records } = p;
    expect(JSON.parse(JSON.stringify(records))).toEqual(withNewFields(BEFORE.file));
    expect(s.hiddenClips()).toEqual([]);
    sameText(serializeProject(p), asWrittenNow(BEFORE.file), 'the file');
    s.initIfEmpty();
    expect(written).toBe(0);
    expect(doc.getMap('meta').get('schema')).toBe(1);
  });

  it('reads its file as that project, and writes the file again as it was', () => {
    const p = parseProjectFile(BEFORE.file)!;
    expect(p.seq).toBe(MAIN);
    expect(Object.keys(p.sequences)).toEqual([MAIN]);
    expect(p.sequences[MAIN].tracks).toBe(p.tracks);
    expect(p.sequences[MAIN].clips).toBe(p.clips);
    const { sequences: _, seq: __, ...records } = p;
    expect(JSON.parse(JSON.stringify(records))).toEqual(withNewFields(BEFORE.file));
    sameText(serializeProject(p), asWrittenNow(BEFORE.file), 'the file');
    // Put into a document, it is the project the document had.
    const s = new ProjectStore();
    s.replaceAll(p);
    expect(s.get()).toEqual(p);
    sameText(serializeProject(s.get()), asWrittenNow(BEFORE.file), 'the file');
    const was = new Y.Doc();
    Y.applyUpdate(was, Buffer.from(BEFORE.update, 'base64'));
    for (const map of ['settings', 'assets', 'tracks', 'clips', 'folders', 'markers']) {
      const then = asWrittenNow(JSON.stringify(was.getMap(map).toJSON()));
      expect(JSON.parse(JSON.stringify(s.doc.getMap(map).toJSON()))).toEqual(JSON.parse(then));
    }
  });
});
