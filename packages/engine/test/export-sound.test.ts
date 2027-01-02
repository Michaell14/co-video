/**
 * An export and the sound inside compound clips: which files the pre-flight finds to be needed,
 * under which clip of the main timeline it tells of each and at which frame, and that the export
 * itself then tells of the same ones.
 *
 * No file is opened and nothing is heard. The library is stood in for: a file's id says whether it
 * is there and what is wrong with it (`fault`). The export renders on the stand-in context of
 * `fake-audio.ts`, where the real mixer builds its graph for every chunk and reports what it
 * cannot play, and writes a WAV file of silence.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ASSET_DEFAULTS,
  MAIN,
  MAX_NEST,
  applyEdits,
  audibleTracks,
  audioPlan,
  clipEnd,
  everySequence,
  instanceState,
  isRefused,
  makeCompound,
  makeTrack,
  placeClips,
  rootOf,
  secondsToFrame,
  sequenceEnd,
  slipClips,
  splitClips,
  tracksOf,
  trimClips,
  viewOf,
} from '@tandem/core';
import type { Asset, Clip, Edit, ID, Project, Track } from '@tandem/core';
import { clip, make, put, stage } from '../../core/test/compound-helpers';
import { int, pick, randomProject, resetIds, seeded, some } from '../../core/test/compound-random';
import { runsAmong } from '../../core/test/mixdown-helpers';
import { Sound, type SoundTrouble } from '../src/audio/sound';
import { SpeechFinder } from '../src/audio/speech';
import {
  ExportCancelled,
  checkExportMedia,
  exportProject,
  leavesNoise,
  type ExportSettings,
  type ExportWarning,
} from '../src/export';
import { MediaLibrary, type MediaResolver, type OpenMedia } from '../src/media/library';
import { FakeBuffer, FakeContext, countingSound } from './fake-audio';

const RATE = 48000;

/** A rendered buffer, as the export hands it to the file it writes. */
class Rendered extends FakeBuffer {
  constructor(o: { numberOfChannels: number; length: number; sampleRate: number }) {
    super(o.numberOfChannels, o.length, o.sampleRate);
  }
  override copyFromChannel(into: Float32Array, c: number, from = 0): void {
    into.set(this.data[c].subarray(from, from + into.length));
  }
}

/** The context a chunk is rendered on: the mixer builds on it, and what comes out of it is silence. */
class Offline extends FakeContext {
  constructor(
    _channels: number,
    readonly length: number,
    rate: number,
  ) {
    super(rate);
  }
  startRendering = async (): Promise<Rendered> =>
    new Rendered({ numberOfChannels: 2, length: this.length, sampleRate: this.sampleRate });
}

/**
 * What is wrong with a file, by its id: one that begins with `gone` is nowhere, with `torn` cannot
 * be opened, with `odd` has sound that this browser cannot decode, and with `mute` has no sound at
 * all. Every other file is there and plays.
 */
function fault(assetId: string): ExportWarning['reason'] | 'silent' | null {
  if (assetId.startsWith('gone')) return 'missing';
  if (assetId.startsWith('torn')) return 'unreadable';
  if (assetId.startsWith('odd')) return 'undecodable';
  return assetId.startsWith('mute') ? 'silent' : null;
}

const resolver: MediaResolver = async (id) => (fault(id) === 'missing' ? null : { blob: new Blob([]) });

/** Where a decoder gives up: at which second of the file, and how. */
interface Break {
  where: number;
  lost: SoundTrouble['lost'];
}
/** The file whose decoder gives up, for the tests that have one give up, and where: once, or `also` further on. */
let breaks: (Break & { file: string; also?: Break }) | null = null;

beforeEach(() => {
  breaks = null;
  vi.spyOn(MediaLibrary.prototype, 'open').mockImplementation(async (assetId: string) => {
    const wrong = fault(assetId);
    if (wrong === 'missing' || wrong === 'unreadable') return wrong;
    return {
      assetId,
      video: { canDecode: async () => true },
      videoDecodable: true,
      audio:
        wrong === 'silent' ? null : { getSampleRate: async () => RATE, computeDuration: async () => 700 },
      audioDecodable: wrong !== 'undecodable',
      audioStart: 0,
    } as unknown as OpenMedia;
  });
  const plain = countingSound(RATE, 700);
  vi.spyOn(Sound.prototype, 'buffers').mockImplementation(async function* (this: Sound, from, to, report) {
    // A read that begins behind the damage does not meet it.
    const ahead: Break[] =
      breaks?.file === this.assetId ? [breaks, ...(breaks.also ? [breaks.also] : [])] : [];
    while (ahead.length && (from ?? 0) > ahead[0].where) ahead.shift();
    for await (const block of plain(from, to, report)) {
      if (ahead.length && block.timestamp + block.duration > ahead[0].where) {
        // Said when it happens, as a decoder says it: after the sound in front of it was given.
        const broken = ahead.shift()!;
        report({ lost: broken.lost, from: broken.where, cause: 'broken' });
        if (broken.lost === 'stretch') continue;
        return;
      }
      yield block;
    }
  });
  vi.stubGlobal('OfflineAudioContext', Offline);
  vi.stubGlobal('AudioBuffer', Rendered);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const settings = (patch: Partial<ExportSettings> = {}): ExportSettings => ({
  container: 'wav',
  videoCodec: 'avc',
  audioCodec: 'pcm-s16',
  width: 320,
  height: 180,
  fpsNum: 30,
  fpsDen: 1,
  videoBitrate: 1_000_000,
  audioBitrate: 96_000,
  range: null,
  includeVideo: false,
  includeAudio: true,
  dynamicRange: 'sdr',
  keyFrameInterval: 2,
  hardwareAcceleration: 'no-preference',
  ...patch,
});

const line = (w: ExportWarning): string => `${w.clipId} ${w.assetId} ${w.part}:${w.reason}@${w.frame}`;

/** What the pre-flight tells of: `clip file part:reason@frame`, in its order. */
async function looked(p: Project, patch: Partial<ExportSettings> = {}): Promise<string[]> {
  return (await checkExportMedia(p, resolver, settings(patch))).map(line);
}

/** What the export itself tells of, in the order it met it, and the frames of sound it wrote. */
async function exported(p: Project, patch: Partial<ExportSettings> = {}): Promise<ExportWarning[]> {
  const told: ExportWarning[] = [];
  const out = await exportProject(p, resolver, settings(patch), { onWarning: (w) => told.push(w) });
  // Every warning is handed over the moment it is met, and is in the result.
  expect(told).toEqual(out.warnings);
  return out.warnings;
}

const file = (id: string): Asset => ({
  ...ASSET_DEFAULTS,
  id,
  name: `${id}.wav`,
  kind: 'audio',
  duration: 600,
  hasAudio: true,
});
const withFiles = (p: Project, ...ids: string[]): Project =>
  applyEdits(
    p,
    ids.map((id): Edit => ({ op: 'addAsset', asset: file(id) })),
  );
const apply = (p: Project, edits: Edit[]): Project => applyEdits(p, edits);
/** `p` with the clip `id` of the sequence `seq` (the main timeline, without one) changed. */
const patchClip = (p: Project, id: ID, change: Partial<Clip>, seq: ID = MAIN): Project =>
  rootOf(apply(viewOf(p, seq), [{ op: 'updateClip', id, patch: change }]));
const patchTrack = (p: Project, id: ID, change: Partial<Track>, seq: ID = MAIN): Project =>
  rootOf(apply(viewOf(p, seq), [{ op: 'updateTrack', id, patch: change }]));
/** A sound clip of the file `assetId` on the track `trackId`, with the id `id`. */
const snd = (
  id: ID,
  trackId: ID,
  assetId: string,
  start: number,
  duration: number,
  init: Partial<Clip> = {},
) => clip(id, 'audio', trackId, start, duration, { assetId, ...init });

/**
 * The files the sound of the main timeline of `root` is without between the frames `from` and `to`,
 * found the slow way, one frame at a time: each clip under the frame on a track that is heard, and
 * for the sound of a compound clip at normal speed whatever is heard at the frame of its sequence
 * it plays there. A file is told of under the clip of the main timeline it is heard through, at
 * the first frame it is heard there.
 *
 * Compound clips that continue one another play their sequence once, so a clip inside them is one
 * clip whichever of them it is heard through: it is told of where it is first heard, under the one
 * that lies under that frame.
 */
function walked(root: Project, from = 0, to = sequenceEnd(root)): string[] {
  /** For each clip that sounds, by the compound clips it is inside: the clip it is heard through, its file and the frame. */
  const first = new Map<string, { top: ID; assetId: string; at: number }>();
  const walk = (
    at: number,
    view: Project,
    frame: number,
    path: readonly ID[],
    prefix: string,
    top: Clip | null,
    lo: number,
    hi: number,
  ): void => {
    const audible = audibleTracks(view);
    const heard = (c: Clip): boolean =>
      c.type === 'audio' && c.enabled && !c.audioMuted && audible.has(c.trackId);
    const played = (c: Clip): boolean =>
      c.seqId != null &&
      !(c.speed !== 1 || c.ramp || c.reverse || c.freeze) &&
      instanceState(root, c, path) === 'ok';
    const runs = runsAmong(
      root,
      Object.values(view.clips).filter((c) => heard(c) && played(c) && c.start < hi && clipEnd(c) > lo),
    );
    for (const c of Object.values(view.clips)) {
      if (!heard(c) || frame < c.start || frame >= clipEnd(c)) continue;
      if (c.seqId == null) {
        const key = prefix + c.id;
        if (c.assetId && !first.has(key)) first.set(key, { top: (top ?? c).id, assetId: c.assetId, at });
        continue;
      }
      const run = runs.find((r) => r.includes(c));
      if (!run) continue;
      const by = secondsToFrame(c.sourceIn, root.settings) - c.start;
      walk(
        at,
        viewOf(root, c.seqId),
        frame + by,
        [...path, c.seqId],
        `${prefix}${run[0].id}/`,
        top ?? c,
        Math.max(lo, run[0].start) + by,
        Math.min(hi, clipEnd(run[run.length - 1])) + by,
      );
    }
  };
  for (let f = from; f < to; f++) walk(f, root, f, [MAIN], '', null, -Infinity, Infinity);
  const told = new Map<string, number>();
  for (const { top, assetId, at } of first.values()) {
    const wrong = fault(assetId);
    if (!wrong || wrong === 'silent') continue;
    const key = `${top} ${assetId} audio:${wrong}`;
    told.set(key, Math.min(told.get(key) ?? Infinity, at));
  }
  return Array.from(told, ([key, at]) => `${key}@${at}`).sort();
}

/** The warnings of an export that a pre-flight can know of: those about a file as a whole. */
const ofFiles = (warnings: ExportWarning[]): ExportWarning[] =>
  warnings.filter((w) => w.reason !== 'decode-error');

/**
 * What the pre-flight tells of for the sound of `p`, after seeing that it is what the slow way
 * finds, and that the export itself then tells of the same: the same clips, files and reasons at
 * the same frames, with the same sentences.
 */
async function told(p: Project, patch: Partial<ExportSettings> = {}): Promise<string[]> {
  const root = rootOf(p);
  const before = await checkExportMedia(p, resolver, settings(patch));
  const from = Math.max(0, patch.range?.in ?? 0);
  const to = Math.min(patch.range?.out ?? sequenceEnd(root), sequenceEnd(root));
  expect(before.map(line).sort()).toEqual(walked(root, from, to));
  const during = ofFiles(await exported(p, patch));
  const byLine = (a: ExportWarning, b: ExportWarning): number => (line(a) < line(b) ? -1 : 1);
  expect([...during].sort(byLine)).toEqual([...before].sort(byLine));
  for (const w of before) {
    expect(Object.hasOwn(root.clips, w.clipId), w.clipId).toBe(true);
    expect(w.message).toContain(root.assets[w.assetId].name);
  }
  return before.map(line);
}

/**
 * Two sounds one after the other on `a1`, made into one compound clip, which takes their place on
 * `a1`: `x` over frames 0 to 60, of a file that plays, and `y` over 60 to 120, of the file `of`.
 * `C` is the compound clip, `seq` the sequence it plays.
 */
function scene(of: string, more: Clip[] = []) {
  const files = [...new Set(['fine', of, ...more.map((c) => c.assetId as string)])];
  const p = put(
    withFiles(stage(), ...files),
    snd('x', 'a1', 'fine', 0, 60),
    snd('y', 'a1', of, 60, 60),
    ...more,
  );
  const m = make(p, ['x', 'y', ...more.map((c) => c.id)]);
  expect(m.pic).toBeUndefined();
  return { q: m.q, C: m.snd!.id, seq: m.seq };
}

/** `q` with the compound clip `id` cut at each of `frames`, and the pieces from left to right. */
function cut(q: Project, id: ID, frames: number[]) {
  const ids = [id];
  for (const frame of frames) {
    const r = splitClips(q, [ids[ids.length - 1]], frame);
    expect(r.created).toHaveLength(1);
    q = apply(q, r.edits);
    ids.push(r.created[0]);
  }
  return { q, ids };
}

describe('the stand-ins of this file', () => {
  it('let an export run to its end and write a file', async () => {
    const p = put(withFiles(stage(), 'fine'), snd('x', 'a1', 'fine', 0, 150));
    const out = await exportProject(p, resolver, settings());
    expect(out.warnings).toEqual([]);
    expect(out.extension).toBe('.wav');
    // Five seconds of two channels of 16-bit sound, and a header.
    expect(out.blob!.size).toBeGreaterThanOrEqual(5 * RATE * 4);
    expect(out.blob!.size).toBeLessThan(5 * RATE * 4 + 200);
  });

  it('let an export of sound alone say how far it is', async () => {
    const p = put(withFiles(stage(), 'fine'), snd('x', 'a1', 'fine', 0, 300));
    const steps: string[] = [];
    await exportProject(p, resolver, settings(), {
      onProgress: ({ phase, frame, totalFrames }) => steps.push(`${phase} ${frame}/${totalFrames}`),
    });
    // Ten seconds, four at a time.
    expect(steps).toEqual([
      'preparing 0/300',
      'rendering 0/300',
      'rendering 120/300',
      'rendering 240/300',
      'finalizing 300/300',
      'done 300/300',
    ]);
  });

  it('tell of a clip of the main timeline as an export always has', async () => {
    const p = put(
      withFiles(stage(), 'gone', 'torn', 'odd', 'mute', 'fine'),
      snd('a', 'a1', 'gone', 10, 30),
      snd('b', 'a1', 'torn', 50, 30),
      snd('c', 'a2', 'odd', 20, 30),
      snd('d', 'a2', 'mute', 60, 30),
      snd('e', 'a2', 'fine', 100, 200),
    );
    expect(await told(p)).toEqual([
      'a gone audio:missing@10',
      'c odd audio:undecodable@20',
      'b torn audio:unreadable@50',
    ]);
    // From where each enters the range.
    expect(await told(p, { range: { in: 25, out: 55 } })).toEqual([
      'a gone audio:missing@25',
      'c odd audio:undecodable@25',
      'b torn audio:unreadable@50',
    ]);
  });

  it('tell of no clip that begins on the frame the range ends before, at any frame rate', async () => {
    for (const [fpsNum, fpsDen] of [
      [30, 1],
      [30000, 1001],
      [24000, 1001],
      [60000, 1001],
    ]) {
      const base = put(
        withFiles(stage(), 'gone', 'fine'),
        snd('a', 'a1', 'fine', 0, 102),
        snd('b', 'a1', 'gone', 102, 60),
      );
      const p = { ...base, settings: { ...base.settings, fpsNum, fpsDen } };
      for (let from = 0; from < 102; from += 6) {
        const at = `${fpsNum}/${fpsDen} from ${from}`;
        expect(await told(p, { range: { in: from, out: 102 } }), at).toEqual([]);
        expect(await told(p, { range: { in: from, out: 103 } }), at).toEqual(['b gone audio:missing@102']);
      }
    }
  });
});

describe('a sound file that is only inside a compound clip', () => {
  it('is told of under the compound clip, where it first sounds: missing, unreadable or undecodable', async () => {
    for (const [of, reason] of [
      ['gone', 'missing'],
      ['torn', 'unreadable'],
      ['odd', 'undecodable'],
    ] as const) {
      const { q, C } = scene(of);
      expect(await told(q), of).toEqual([`${C} ${of} audio:${reason}@60`]);
    }
    // A file without sound is no loss, and one that plays is none.
    expect(await told(scene('mute').q)).toEqual([]);
    expect(await told(scene('fine').q)).toEqual([]);
  });

  it('is named in the sentence, which is the one a clip of the main timeline gets', async () => {
    const { q, C } = scene('gone');
    const [inside] = await checkExportMedia(q, resolver, settings());
    const flat = put(withFiles(stage(), 'gone'), snd('y', 'a1', 'gone', 60, 60));
    const [plain] = await checkExportMedia(flat, resolver, settings());
    expect(inside.message).toBe(
      '“gone.wav” is not on this device or the server, so it is missing from the export.',
    );
    expect(inside).toEqual({ ...plain, clipId: C });
    const [during] = await exported(q);
    expect(during).toEqual(inside);
  });

  it('is told of where the compound clip puts it on the main timeline', async () => {
    const { q, C } = scene('gone');
    // Moved as a whole, and then with its first 70 frames trimmed away.
    const moved = apply(q, placeClips(q, [{ id: C, start: 200, trackId: 'a2' }]));
    expect(await told(moved)).toEqual([`${C} gone audio:missing@260`]);
    const trimmed = apply(moved, trimClips(moved, [C], 'start', 70));
    expect(trimmed.clips[C].start).toBe(270);
    expect(await told(trimmed)).toEqual([`${C} gone audio:missing@270`]);
    // Slipped: the same frames of the main timeline play the sequence from 20 frames earlier on.
    const slipped = apply(trimmed, slipClips(trimmed, [C], -20));
    expect(secondsToFrame(slipped.clips[C].sourceIn, slipped.settings)).toBe(50);
    expect(await told(slipped)).toEqual([`${C} gone audio:missing@280`]);
  });

  it('is not looked at where it is not heard in the range', async () => {
    const { q, C } = scene('gone');
    expect(await told(q, { range: { in: 0, out: 60 } })).toEqual([]);
    expect(await told(q, { range: { in: 0, out: 61 } })).toEqual([`${C} gone audio:missing@60`]);
    expect(await told(q, { range: { in: 75, out: 100 } })).toEqual([`${C} gone audio:missing@75`]);
    // The compound clip goes on after the range: what it plays there is not needed.
    const later = scene('fine', [snd('z', 'a2', 'gone', 300, 30)]);
    expect(await told(later.q, { range: { in: 0, out: 300 } })).toEqual([]);
    expect(await told(later.q)).toEqual([`${later.C} gone audio:missing@300`]);
    // And what has just ended where the range begins is not heard in it.
    const before = scene('fine', [snd('z', 'a2', 'gone', 10, 30)]);
    expect(await told(before.q, { range: { in: 40, out: 100 } })).toEqual([]);
    expect(await told(before.q, { range: { in: 39, out: 100 } })).toEqual([
      `${before.C} gone audio:missing@39`,
    ]);
  });

  it('is not looked at when the part of the sequence it is in is trimmed away', async () => {
    const { q, C } = scene('gone');
    const short = apply(q, trimClips(q, [C], 'end', -60));
    expect(clipEnd(short.clips[C])).toBe(60);
    expect(await told(short)).toEqual([]);
    expect(await told(apply(q, trimClips(q, [C], 'end', -59)))).toEqual([`${C} gone audio:missing@60`]);
    // The other end: a compound clip that begins after the file has played.
    const late = scene('fine', [snd('z', 'a2', 'gone', 0, 30)]);
    const begun = apply(late.q, trimClips(late.q, [late.C], 'start', 30));
    expect(await told(begun)).toEqual([]);
    expect(await told(late.q)).toEqual([`${late.C} gone audio:missing@0`]);
  });

  it('is not looked at on a track inside that is muted, or silenced by another that is solo', async () => {
    const { q, C, seq } = scene('fine', [snd('z', 'a2', 'gone', 10, 30)]);
    const inside = viewOf(q, seq);
    const [own, other] = [inside.clips.z.trackId, inside.clips.x.trackId];
    expect(own).not.toBe(other);
    expect(await told(q)).toEqual([`${C} gone audio:missing@10`]);
    expect(await told(patchTrack(q, own, { muted: true }, seq))).toEqual([]);
    expect(await told(patchTrack(q, other, { solo: true }, seq))).toEqual([]);
    expect(await told(patchTrack(q, own, { solo: true }, seq))).toEqual([`${C} gone audio:missing@10`]);
    // Nor a clip inside that is switched off, or muted.
    expect(await told(patchClip(q, 'z', { enabled: false }, seq))).toEqual([]);
    expect(await told(patchClip(q, 'z', { audioMuted: true }, seq))).toEqual([]);
  });

  it('is not looked at when the compound clip is silent: at another speed, backwards, muted or switched off', async () => {
    const { q, C } = scene('gone');
    for (const change of [
      { speed: 2 },
      { speed: 0.5 },
      { reverse: true },
      { audioMuted: true },
      { enabled: false },
    ] satisfies Partial<Clip>[])
      expect(await told(patchClip(q, C, change)), JSON.stringify(change)).toEqual([]);
    expect(await told(patchTrack(q, 'a1', { muted: true }))).toEqual([]);
    expect(await told(patchTrack(q, 'a2', { solo: true }))).toEqual([]);
    // A sequence that is gone plays nothing.
    expect(await told(apply(q, [{ op: 'removeSequence', id: q.clips[C].seqId as ID }]))).toEqual([]);
  });

  it('is told of once under each compound clip it is heard through, and under its own clip beside them', async () => {
    const { q, C, seq } = scene('gone');
    // The same sequence a second time, later and on the other track, and the file on the main timeline as well.
    const again = clip('again', 'audio', 'a2', 300, 100, { assetId: null, seqId: seq });
    const p = put(q, again, snd('own', 'a2', 'gone', 30, 20));
    expect(await told(p)).toEqual([
      `${C} gone audio:missing@60`,
      'own gone audio:missing@30',
      'again gone audio:missing@360',
    ]);
    // At once, one over the other: two sounds, and a warning for each.
    const over = put(q, { ...again, start: 20 });
    expect(await told(over)).toEqual([`${C} gone audio:missing@60`, 'again gone audio:missing@80']);
  });
});

describe('several files, and several clips of one file, inside one compound clip', () => {
  it('two different files that are missing give two warnings', async () => {
    const { q, C } = scene('gone', [snd('z', 'a2', 'gone-too', 20, 30), snd('w', 'a2', 'torn', 80, 30)]);
    expect(await told(q)).toEqual([
      `${C} gone-too audio:missing@20`,
      `${C} gone audio:missing@60`,
      `${C} torn audio:unreadable@80`,
    ]);
  });

  it('one missing file used by two clips inside gives one, where the first of them sounds', async () => {
    const { q, C } = scene('gone', [
      snd('a-later', 'a2', 'gone', 90, 30),
      snd('z-first', 'a2', 'gone', 5, 30),
    ]);
    expect(await told(q)).toEqual([`${C} gone audio:missing@5`]);
    // In a range the earliest clip is not in, the first that sounds there.
    expect(await told(q, { range: { in: 40, out: 150 } })).toEqual([`${C} gone audio:missing@60`]);
    expect(await told(q, { range: { in: 20, out: 150 } })).toEqual([`${C} gone audio:missing@20`]);
    expect(await told(q, { range: { in: 100, out: 150 } })).toEqual([`${C} gone audio:missing@100`]);
  });
});

describe('a compound clip with a great many sounds inside', () => {
  it('has the files that are missing told of like any other', async () => {
    // 400 compound clips, apart from one another, each of the same 350 sounds: 140,000 to be played.
    const track = (seq: string): Track => ({ ...makeTrack('audio', 0, undefined, seq), id: `${seq}-t` });
    const one = (id: string, on: string, seqId: string, start: number, duration: number): Edit => ({
      op: 'addClip',
      clip: clip(id, 'audio', on, start, duration, { assetId: null, seqId }),
    });
    const sounds = Array.from({ length: 350 }, (_, i): Edit => {
      const init = { assetId: i === 200 ? 'gone' : 'fine' };
      return { op: 'addClip', clip: clip(`s${i}`, 'audio', 'few-t', i, 1, init) };
    });
    const p = apply(withFiles(stage(), 'gone', 'fine'), [
      ...['many', 'few'].flatMap((id): Edit[] => [
        { op: 'addSequence', sequence: { id, name: id, createdAt: 0 } },
        { op: 'addTrack', track: track(id) },
      ]),
      ...sounds,
      ...Array.from({ length: 400 }, (_, i) => one(`m${i}`, 'many-t', 'few', i * 400, 350)),
      one('C', 'a1', 'many', 10, 400 * 400),
    ]);
    expect(audioPlan(p).voices.length).toBeGreaterThan(130_000);
    expect(await looked(p)).toEqual(['C gone audio:missing@210']);
  }, 30_000);
});

describe('a sound file inside a compound clip inside a compound clip', () => {
  it('is told of under the outermost, the clip of the main timeline', async () => {
    const { q, C, seq } = scene('gone');
    const outer = make(q, [C]);
    const O = outer.snd!.id;
    expect(Object.hasOwn(outer.q.clips, C)).toBe(false);
    expect(await told(outer.q)).toEqual([`${O} gone audio:missing@60`]);
    // Each level puts it somewhere else: the inner one plays from 15 frames later, the outer one is moved.
    const inner = viewOf(outer.q, outer.seq);
    const shifted = rootOf(
      apply(inner, placeClips(inner, [{ id: C, start: 15, trackId: inner.clips[C].trackId }])),
    );
    const moved = apply(shifted, placeClips(shifted, [{ id: O, start: 100, trackId: 'a2' }]));
    // The outer clip still shows 120 frames of its sequence: the last 15 of the inner one are cut.
    expect(await told(moved)).toEqual([`${O} gone audio:missing@175`]);
    expect(await told(moved, { range: { in: 180, out: 190 } })).toEqual([`${O} gone audio:missing@180`]);
    // And each level can silence it.
    expect(await told(patchClip(moved, C, { speed: 2 }, outer.seq))).toEqual([]);
    expect(await told(patchClip(moved, 'y', { enabled: false }, seq))).toEqual([]);
    expect(await told(patchClip(moved, O, { audioMuted: true }))).toEqual([]);
  });

  it(`is found ${MAX_NEST} deep, and no deeper, as it is played`, async () => {
    // A compound clip of a compound clip of …, with the missing file at the bottom.
    let { q, C } = scene('gone');
    for (let level = 1; level < MAX_NEST; level++) {
      const next = make(q, [C]);
      [q, C] = [next.q, next.snd!.id];
    }
    expect(await told(q)).toEqual([`${C} gone audio:missing@60`]);
    // One level more, put together by hand, as no operation would: a sequence that plays the same
    // as the outermost clip does, and a clip of the main timeline that plays that sequence.
    const within = { ...makeTrack('audio', 0, undefined, 'wrap'), id: 'within' };
    const deeper = apply(q, [
      { op: 'addSequence', sequence: { id: 'wrap', name: 'wrap', createdAt: 0 } },
      { op: 'addTrack', track: within },
      { op: 'addClip', clip: { ...q.clips[C], id: 'copy', trackId: within.id } },
      { op: 'addClip', clip: clip('wrapper', 'audio', 'a2', 300, 120, { assetId: null, seqId: 'wrap' }) },
    ]);
    expect(Object.keys(viewOf(deeper, 'wrap').clips)).toEqual(['copy']);
    expect(await told(deeper)).toEqual([`${C} gone audio:missing@60`]);
  });

  it('ends where a compound clip would play a sequence it is itself inside', async () => {
    const { q, C, seq } = scene('gone');
    const inside = viewOf(q, seq);
    // Inside the sequence, a clip that plays that same sequence.
    const back = clip('back', 'audio', inside.clips.x.trackId, 200, 50, { assetId: null, seqId: seq });
    const looped = rootOf(put(inside, back));
    const long = patchClip(looped, C, { duration: 250 });
    expect(await told(long)).toEqual([`${C} gone audio:missing@60`]);
  });
});

describe('a sound file inside compound clips that continue one another', () => {
  it('is told of under the piece it sounds in', async () => {
    const { q, C } = scene('gone');
    // Cut before the file sounds: it is heard through the second piece alone.
    const early = cut(q, C, [30]);
    expect(await told(early.q)).toEqual([`${early.ids[1]} gone audio:missing@60`]);
    // Cut after it has sounded, in a longer compound clip: through the first alone.
    const long = scene('gone', [snd('z', 'a2', 'fine', 120, 60)]);
    const late = cut(long.q, long.C, [150]);
    expect(await told(late.q)).toEqual([`${late.ids[0]} gone audio:missing@60`]);
  });

  it('is told of once when it sounds on across the cut: under the piece in whose frames it first sounds', async () => {
    const { q, C } = scene('gone');
    const { q: two, ids } = cut(q, C, [90]);
    expect(await told(two)).toEqual([`${ids[0]} gone audio:missing@60`]);
    // From a range that begins inside it, before the cut and after it.
    expect(await told(two, { range: { in: 80, out: 120 } })).toEqual([`${ids[0]} gone audio:missing@80`]);
    expect(await told(two, { range: { in: 90, out: 120 } })).toEqual([`${ids[1]} gone audio:missing@90`]);
    expect(await told(two, { range: { in: 100, out: 120 } })).toEqual([`${ids[1]} gone audio:missing@100`]);
    expect(await told(two, { range: { in: 0, out: 60 } })).toEqual([]);
    // Cut in three inside it: still once.
    const three = cut(q, C, [80, 100]);
    expect(await told(three.q)).toEqual([`${three.ids[0]} gone audio:missing@60`]);
    expect(await told(three.q, { range: { in: 85, out: 120 } })).toEqual([
      `${three.ids[1]} gone audio:missing@85`,
    ]);
  });

  it('is told of under each piece that a clip of it first sounds in', async () => {
    // Two clips of the file: one sounds across the cut at 90, the other only after it.
    const { q, C } = scene('gone', [snd('z', 'a2', 'gone', 100, 40)]);
    const { q: two, ids } = cut(q, C, [90]);
    expect(await told(two)).toEqual([`${ids[0]} gone audio:missing@60`, `${ids[1]} gone audio:missing@100`]);
    // In a range that begins after the cut both first sound in the second piece.
    expect(await told(two, { range: { in: 95, out: 140 } })).toEqual([`${ids[1]} gone audio:missing@95`]);
  });

  it('is told of again where the pieces no longer continue one another', async () => {
    const { q, C } = scene('gone');
    const { q: two, ids } = cut(q, C, [90]);
    // Moved apart by a frame, each piece plays the sequence for itself.
    const apartBy = apply(two, placeClips(two, [{ id: ids[1], start: 91, trackId: 'a1' }]));
    expect(await told(apartBy)).toEqual([
      `${ids[0]} gone audio:missing@60`,
      `${ids[1]} gone audio:missing@91`,
    ]);
    // And slipped, though it still begins where the first ends.
    const slipped = apply(two, slipClips(two, [ids[1]], -10));
    expect(await told(slipped)).toEqual([
      `${ids[0]} gone audio:missing@60`,
      `${ids[1]} gone audio:missing@90`,
    ]);
  });

  it('is told of under the clip of the main timeline when the pieces lie inside a compound clip', async () => {
    const { q, C } = scene('gone');
    const { q: two, ids } = cut(q, C, [90]);
    const outer = make(two, ids);
    const O = outer.snd!.id;
    expect(await told(outer.q)).toEqual([`${O} gone audio:missing@60`]);
    // And when the outer one is itself cut, in the frames of the second inner piece.
    const pieces = cut(outer.q, O, [100]);
    expect(await told(pieces.q)).toEqual([`${pieces.ids[0]} gone audio:missing@60`]);
    expect(await told(pieces.q, { range: { in: 105, out: 120 } })).toEqual([
      `${pieces.ids[1]} gone audio:missing@105`,
    ]);
  });
});

describe('the timeline an export is handed', () => {
  it('makes no difference: the sound of the main timeline is looked through, whichever sequence is open', async () => {
    const { q, C, seq } = scene('gone', [snd('z', 'a2', 'torn', 20, 30)]);
    const main = await told(q);
    expect(main).toEqual([`${C} torn audio:unreadable@20`, `${C} gone audio:missing@60`]);
    expect(await told(viewOf(q, seq))).toEqual(main);
    const range = { range: { in: 30, out: 70 } };
    expect(await told(viewOf(q, seq), range)).toEqual(await told(q, range));
  });
});

describe('sound inside a compound clip that stops decoding during the export', () => {
  const reported = async (p: Project, patch: Partial<ExportSettings> = {}) =>
    (await exported(p, patch)).map((w) => `${line(w)} ${w.lost}`);

  it('is told of under the compound clip, at the frame the sound is lost, as for a clip of the main timeline', async () => {
    // `y` plays its file from the start, from frame 60 on: half a second in is frame 75.
    breaks = { file: 'cracked', where: 0.5, lost: 'rest' };
    const flat = put(withFiles(stage(), 'cracked'), snd('y', 'a1', 'cracked', 60, 60));
    const [plain] = await exported(flat);
    expect(line(plain)).toBe('y cracked audio:decode-error@75');
    const { q, C } = scene('cracked');
    const [inside, ...others] = await exported(q);
    expect(others).toEqual([]);
    expect(inside).toEqual({ ...plain, clipId: C });
    expect(inside.message).toBe(
      'The audio in “cracked.wav” stopped decoding part-way through, so the export is silent from there.',
    );
    // The pre-flight opens files and decodes nothing: it cannot know.
    expect(await looked(q)).toEqual([]);
  });

  it('is told of where its clip begins when no one can say where it is lost, as for one that plays backwards', async () => {
    breaks = { file: 'cracked', where: 0.5, lost: 'rest' };
    const back = snd('y', 'a1', 'cracked', 60, 60, { reverse: true });
    const flat = put(withFiles(stage(), 'cracked'), back);
    expect(await reported(flat)).toEqual(['y cracked audio:decode-error@60 stretch']);
    // The compound clip begins with the export, a second before the clip that is without its sound.
    const p = put(withFiles(stage(), 'fine', 'cracked'), snd('x', 'a1', 'fine', 0, 60), back);
    const m = make(p, ['x', 'y']);
    const C = m.snd!.id;
    expect(await reported(m.q)).toEqual([`${C} cracked audio:decode-error@60 stretch`]);
    // In a range that begins after it, that is where the range begins.
    expect(await reported(m.q, { range: { in: 70, out: 120 } })).toEqual([
      `${C} cracked audio:decode-error@70 stretch`,
    ]);
  });

  it('is told of for a stretch that is lost and for the rest of it, each under the piece it is lost in', async () => {
    const { q, C } = scene('cracked');
    const { q: two, ids } = cut(q, C, [90]);
    breaks = { file: 'cracked', where: 0.5, lost: 'stretch', also: { where: 1.5, lost: 'rest' } };
    expect(await reported(q)).toEqual([
      `${C} cracked audio:decode-error@75 stretch`,
      `${C} cracked audio:decode-error@105 rest`,
    ]);
    expect(await reported(two)).toEqual([
      `${ids[0]} cracked audio:decode-error@75 stretch`,
      `${ids[1]} cracked audio:decode-error@105 rest`,
    ]);
  });

  it('is told of once in compound clips that continue one another: under the first that is without it', async () => {
    const { q, C } = scene('cracked');
    const { q: two, ids } = cut(q, C, [90]);
    // Lost in the frames of the first piece, and so in the second from its first frame on.
    breaks = { file: 'cracked', where: 0.5, lost: 'rest' };
    expect(await reported(two)).toEqual([`${ids[0]} cracked audio:decode-error@75 rest`]);
    // Lost in the frames of the second: the first has all of it.
    breaks = { file: 'cracked', where: 1.5, lost: 'rest' };
    expect(await reported(two)).toEqual([`${ids[1]} cracked audio:decode-error@105 rest`]);
    // A stretch that cannot be decoded is in one piece.
    breaks = { file: 'cracked', where: 0.5, lost: 'stretch' };
    expect(await reported(two)).toEqual([`${ids[0]} cracked audio:decode-error@75 stretch`]);
    breaks = { file: 'cracked', where: 1.5, lost: 'stretch' };
    expect(await reported(two)).toEqual([`${ids[1]} cracked audio:decode-error@105 stretch`]);
    // In a range that begins after the first piece, the second is the first without it.
    breaks = { file: 'cracked', where: 1.4, lost: 'rest' };
    expect(await reported(two, { range: { in: 100, out: 120 } })).toEqual([
      `${ids[1]} cracked audio:decode-error@102 rest`,
    ]);
  });

  it('is told of once however many pieces and stretches of the export follow', async () => {
    // Twenty seconds of one file inside a compound clip cut into four, and an export made five stretches at a time.
    const p = put(withFiles(stage(), 'cracked'), snd('y', 'a1', 'cracked', 0, 600));
    const m = make(p, ['y']);
    const { q, ids } = cut(m.q, m.snd!.id, [100, 250, 400]);
    breaks = { file: 'cracked', where: 2, lost: 'rest' };
    expect(await reported(q)).toEqual([`${ids[0]} cracked audio:decode-error@60 rest`]);
    breaks = { file: 'cracked', where: 9, lost: 'rest' };
    expect(await reported(q)).toEqual([`${ids[2]} cracked audio:decode-error@270 rest`]);
    // Two clips of the file inside, each lost for itself: a warning under the piece each is first lost in.
    const both = put(
      withFiles(stage(), 'cracked'),
      snd('y', 'a1', 'cracked', 0, 600),
      snd('z', 'a2', 'cracked', 300, 300),
    );
    const made = make(both, ['y', 'z']);
    const pieces = cut(made.q, made.snd!.id, [100, 250, 400]);
    breaks = { file: 'cracked', where: 4, lost: 'rest' };
    expect(await reported(pieces.q)).toEqual([
      `${pieces.ids[1]} cracked audio:decode-error@120 rest`,
      `${pieces.ids[3]} cracked audio:decode-error@420 rest`,
    ]);
  });
});

describe('sound that stops coming from the server during the export', () => {
  /** The stretches of the file that decoders were started for, and how many of them were closed. */
  let asked: [number, number][];
  let closed: number;
  /** The connection comes back. */
  let back: () => void;

  // Twenty seconds of a file, of which five have come when the connection is lost.
  const p = put(withFiles(stage(), 'far'), snd('x', 'a1', 'far', 0, 600));
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    asked = [];
    closed = 0;
    let libraries: MediaLibrary[] = [];
    let up = false;
    const down = new Promise<void>((resolve) => {
      back = () => {
        up = true;
        for (const library of libraries) library.patience!.heard();
        libraries = [];
        resolve();
      };
    });
    const open = vi.mocked(MediaLibrary.prototype.open).getMockImplementation()!;
    vi.spyOn(MediaLibrary.prototype, 'open').mockImplementation(function (this: MediaLibrary, id, inTime) {
      libraries.push(this);
      return open.call(this, id, inTime);
    });
    const plain = countingSound(RATE, 700, asked);
    vi.spyOn(Sound.prototype, 'buffers').mockImplementation(async function* (from, to, report) {
      try {
        for await (const block of plain(from, to, report)) {
          if (!up && block.timestamp > 5) await down;
          yield block;
        }
      } finally {
        closed++;
      }
    });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('is waited for only so long, and the export ends without it', async () => {
    let over = false;
    const out = exportProject(p, resolver, settings()).finally(() => (over = true));
    await vi.advanceTimersByTimeAsync(29_000);
    expect(over).toBe(false);
    // Once it is given up on, what comes after is not waited for as long again.
    await vi.advanceTimersByTimeAsync(5000);
    expect(over).toBe(true);
    const { warnings } = await out;
    expect(warnings.map(line)).toEqual(['x far audio:unreachable@120']);
    expect(warnings[0].message).toBe(
      'The connection to the server was lost for a stretch of the audio in “far.wav”, so the export is silent there.',
    );
    // No decoder is left open once it has what it was waiting for.
    back();
    await vi.advanceTimersByTimeAsync(0);
    expect(closed).toBe(asked.length);
  });

  it('is there again in what the export renders after the connection is back', async () => {
    const out = exportProject(p, resolver, settings());
    await vi.advanceTimersByTimeAsync(30_100);
    back();
    expect((await out).warnings.map(line)).toEqual(['x far audio:unreachable@120']);
    // One decode up to the loss, and one from the four seconds that follow the ones that were lost.
    expect(asked).toHaveLength(2);
    expect(asked[1][0]).toBeCloseTo(7.5, 1);
    expect(closed).toBe(2);
  });

  it('is not waited for by an export that is cancelled', async () => {
    const cancel = new AbortController();
    const told: ExportWarning[] = [];
    const out = exportProject(p, resolver, settings(), {
      signal: cancel.signal,
      onWarning: (w) => told.push(w),
    });
    const end = expect(out).rejects.toBeInstanceOf(ExportCancelled);
    await vi.advanceTimersByTimeAsync(1000);
    cancel.abort();
    await end;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(told).toEqual([]);
  });
});

describe('a take inside a compound clip with a picture half and a sound half', () => {
  const take = (id: string): Asset => ({ ...file(id), name: `${id}.mp4`, kind: 'video', hasVideo: true });
  const film: Partial<ExportSettings> = { container: 'mp4', audioCodec: 'aac', includeVideo: true };
  /** A picture and its sound over frames 10 to 70, linked, made into a compound clip. */
  function pair(of: string) {
    const p = put(
      apply(stage(), [{ op: 'addAsset', asset: take(of) }]),
      clip('pv', 'video', 'v1', 10, 60, { assetId: of, linkId: 'take' }),
      clip('pa', 'audio', 'a1', 10, 60, { assetId: of, linkId: 'take' }),
    );
    const m = make(p, ['pv', 'pa']);
    return { q: m.q, pic: m.pic!.id, snd: m.snd!.id };
  }
  const found = async (p: Project, patch: Partial<ExportSettings> = {}) =>
    (await checkExportMedia(p, resolver, settings({ ...film, ...patch }))).map(line).sort();

  it('is told of under each half for what that half is without', async () => {
    const gone = pair('gone-take');
    expect(await found(gone.q)).toEqual(
      [`${gone.pic} gone-take video:missing@10`, `${gone.snd} gone-take audio:missing@10`].sort(),
    );
    const torn = pair('torn-take');
    expect(await found(torn.q)).toEqual(
      [`${torn.pic} torn-take video:unreadable@10`, `${torn.snd} torn-take audio:unreadable@10`].sort(),
    );
    // A file whose picture plays and whose sound cannot be decoded: the sound half alone.
    const odd = pair('odd-take');
    expect(await found(odd.q)).toEqual([`${odd.snd} odd-take audio:undecodable@10`]);
  });

  it('is told of for the halves an export carries, each where it lies', async () => {
    const { q, pic, snd: sound } = pair('gone-take');
    expect(await found(q, { includeAudio: false })).toEqual([`${pic} gone-take video:missing@10`]);
    expect(await found(q, { includeVideo: false })).toEqual([`${sound} gone-take audio:missing@10`]);
    expect(await found(q, { container: 'wav' })).toEqual([`${sound} gone-take audio:missing@10`]);
    // The sound half moved away from the picture, and the picture hidden or the sound muted.
    const moved = apply(q, [{ op: 'updateClip', id: sound, patch: { start: 40 } }]);
    expect(await found(moved)).toEqual(
      [`${pic} gone-take video:missing@10`, `${sound} gone-take audio:missing@40`].sort(),
    );
    expect(await found(moved, { range: { in: 80, out: 100 } })).toEqual([
      `${sound} gone-take audio:missing@80`,
    ]);
    expect(await found(patchTrack(moved, 'v1', { hidden: true }))).toEqual([
      `${sound} gone-take audio:missing@40`,
    ]);
    expect(await found(patchTrack(moved, 'a1', { muted: true }))).toEqual([
      `${pic} gone-take video:missing@10`,
    ]);
    // What the sound half is told of is what an export of the sound alone then tells of.
    expect(await told(moved)).toEqual([`${sound} gone-take audio:missing@40`]);
  });
});

/** How many projects the random test tries. They are the same on every run; `FUZZ_SEEDS` asks for more. */
const SEEDS = Number(process.env.FUZZ_SEEDS ?? 150);

describe('projects put together at random', () => {
  const FILES = ['gone1', 'gone2', 'torn1', 'odd1', 'mute1', 'fine1', 'fine2'];

  it('are told of alike by the pre-flight, by the export and by a walk over every frame', async () => {
    let warnings = 0;
    let inside = 0;
    let inRuns = 0;
    let ranged = 0;
    let fromInside = 0;
    let lost = 0;
    let lostInside = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      resetIds();
      const rnd = seeded(seed * 2750159);
      const label = `seed ${seed}`;
      let p = randomProject(rnd, { fps: seed % 3 === 0 ? [30000, 1001] : undefined, touching: 0.6 });
      // Every sound plays one of the files, some of which are not there or will not play.
      p = apply(
        withFiles(p, ...FILES),
        Object.values(p.clips)
          .filter((c) => c.type === 'audio')
          .map((c): Edit => ({ op: 'updateClip', id: c.id, patch: { assetId: pick(rnd, FILES) } })),
      );
      // Make compound clips, some of them of clips inside the ones made before.
      for (let round = 0; round < 3; round++) {
        const view = viewOf(p, round === 0 ? MAIN : pick(rnd, Object.keys(everySequence(p))));
        const all = Object.values(view.clips);
        if (!all.length) continue;
        const ids = some(rnd, all, pick(rnd, [0.2, 0.5, 0.9])).map((c) => c.id);
        if (!ids.length) ids.push(pick(rnd, all).id);
        const r = makeCompound(view, ids, { now: 0 });
        if (isRefused(r)) continue;
        p = rootOf(apply(view, r.edits));
      }
      // Change the compound clips as an editor would, and the tracks around and inside them.
      for (const seq of Object.keys(everySequence(p))) {
        let view = viewOf(p, seq);
        for (const c of Object.values(view.clips)) {
          if (c.type !== 'audio' || c.seqId == null || !view.clips[c.id]) continue;
          const now = view.clips[c.id];
          const roll = rnd();
          if (roll < 0.2) {
            const to = pick(rnd, tracksOf(view).audio).id;
            view = apply(
              view,
              placeClips(view, [{ id: c.id, start: now.start + int(rnd, 40) - 10, trackId: to }]),
            );
          } else if (roll < 0.35) view = apply(view, trimClips(view, [c.id], 'start', 1 + int(rnd, 12)));
          else if (roll < 0.5) view = apply(view, trimClips(view, [c.id], 'end', -1 - int(rnd, 12)));
          else if (roll < 0.8)
            view = apply(view, splitClips(view, [c.id], now.start + 1 + int(rnd, now.duration)).edits);
          else if (roll < 0.85) view = apply(view, [{ op: 'updateClip', id: c.id, patch: { speed: 2 } }]);
        }
        for (const t of tracksOf(view).audio) {
          if (t.muted && rnd() < 0.7)
            view = apply(view, [{ op: 'updateTrack', id: t.id, patch: { muted: false } }]);
          if (rnd() < 0.06) view = apply(view, [{ op: 'updateTrack', id: t.id, patch: { solo: true } }]);
        }
        p = rootOf(view);
      }
      const end = sequenceEnd(p);
      if (end < 2) continue;
      const sends = new Map(audioPlan(p).sends.map((s) => [s.key, s]));
      const count = (lines: string[]): void => {
        warnings += lines.length;
        for (const l of lines) {
          const id = l.slice(0, l.indexOf(' '));
          if (p.clips[id].seqId != null) inside++;
          if (sends.get(id)?.mix !== undefined) inRuns++;
        }
      };
      count(await told(p).catch((e) => Promise.reject(new Error(`${label}: ${e.message}`))));
      // A range inside the timeline, which begins in the middle of clips and ends in the middle of others.
      const from = int(rnd, end - 1);
      const range = { in: from, out: from + 1 + int(rnd, end - from) };
      const part = await told(p, { range }).catch((e) =>
        Promise.reject(new Error(`${label} ${range.in}…${range.out}: ${e.message}`)),
      );
      ranged += part.length;
      count(part);
      // Handed the view of a sequence, an export is still of the main timeline.
      const seqs = Object.keys(everySequence(p)).filter((id) => id !== MAIN);
      if (seqs.length && seed % 5 === 0) {
        expect(await looked(viewOf(p, pick(rnd, seqs))), label).toEqual(await looked(p));
        fromInside++;
      }

      // A decoder that gives up in a file that plays, somewhere in what one of its clips plays.
      const voices = audioPlan(p).voices.filter((v) => fault(v.clip.assetId as string) === null);
      if (!voices.length) continue;
      const v = pick(rnd, voices);
      const fps = p.settings.fpsNum / p.settings.fpsDen;
      breaks = {
        file: v.clip.assetId as string,
        where: v.clip.sourceIn + (v.from - v.clip.start + int(rnd, v.to - v.from)) / fps,
        lost: pick(rnd, ['rest', 'rest', 'stretch'] as const),
      };
      const during = await exported(p);
      breaks = null;
      // The files are told of as before, and what was lost is told of under clips of the main timeline.
      expect(ofFiles(during).map(line).sort(), label).toEqual(walked(p));
      const seen = new Set<string>();
      for (const w of during) {
        if (w.reason !== 'decode-error') continue;
        const at = p.clips[w.clipId];
        expect(at, `${label} ${line(w)}`).toBeDefined();
        expect(w.frame, `${label} ${line(w)}`).toBeGreaterThanOrEqual(at.start);
        expect(w.frame, `${label} ${line(w)}`).toBeLessThan(clipEnd(at));
        expect(w.message).toContain(`${w.assetId}.wav`);
        expect(seen.has(`${w.clipId} ${w.lost}`), `${label} ${line(w)}`).toBe(false);
        seen.add(`${w.clipId} ${w.lost}`);
        lost++;
        if (at.seqId != null) lostInside++;
      }
    }
    // The projects went where they were meant to.
    expect(warnings).toBeGreaterThan(SEEDS * 1.5);
    expect(inside).toBeGreaterThan(SEEDS);
    expect(inRuns).toBeGreaterThan(SEEDS / 5);
    expect(ranged).toBeGreaterThan(SEEDS / 3);
    expect(fromInside).toBeGreaterThan(SEEDS / 10);
    expect(lost).toBeGreaterThan(SEEDS / 3);
    expect(lostInside).toBeGreaterThan(SEEDS / 5);
  }, 120_000);
});

describe('two sounds that cross', () => {
  /** `x` over frames 0 to 100 and `y` from there to 200, with a crossfade of 18 frames between them. */
  const cross = (one: string, other: string): Project =>
    put(
      withFiles(stage(), one, other),
      snd('x', 'a1', one, 0, 100, { sourceIn: 10 }),
      snd('y', 'a1', other, 100, 100, {
        sourceIn: 10,
        transIn: { type: 'crossfade', duration: 18, params: {} },
      }),
    );

  it('are told of where they are first heard, which is before the later one begins', async () => {
    const p = cross('fine', 'gone');
    expect(await looked(p)).toEqual(['y gone audio:missing@91']);
    expect((await exported(p)).map(line)).toEqual(['y gone audio:missing@91']);
  });

  it('are both in a range that only the crossfade reaches into', async () => {
    const p = cross('gone', 'torn');
    const first = { range: { in: 0, out: 95 } };
    expect((await looked(p, first)).sort()).toEqual(['x gone audio:missing@0', 'y torn audio:unreadable@91']);
    expect((await exported(p, first)).map(line).sort()).toEqual(await looked(p, first));
    const second = { range: { in: 105, out: 200 } };
    expect((await looked(p, second)).sort()).toEqual([
      'x gone audio:missing@105',
      'y torn audio:unreadable@105',
    ]);
    expect((await exported(p, second)).map(line).sort()).toEqual(await looked(p, second));
    const behind = { range: { in: 109, out: 200 } };
    expect(await looked(p, behind)).toEqual(['y torn audio:unreadable@109']);
  });
});

describe('the sound of the file', () => {
  it('has been through the fader and the limiter of the project, and is as long as the mix', async () => {
    // A mix that goes twice as high as a file can hold.
    vi.stubGlobal(
      'OfflineAudioContext',
      class extends Offline {
        override startRendering = async (): Promise<Rendered> => {
          const out = new Rendered({ numberOfChannels: 2, length: this.length, sampleRate: this.sampleRate });
          for (const plane of out.data) plane.forEach((_, i) => (plane[i] = 2 * Math.sin(i / 40)));
          return out;
        };
      },
    );
    /** The samples of the file that is written of two seconds. */
    const written = async (sound: Partial<Project['settings']>): Promise<Int16Array> => {
      const plain = put(withFiles(stage(), 'a'), snd('a', 'a1', 'a', 0, 60));
      const p = applyEdits(plain, [{ op: 'settings', patch: sound }]);
      const { blob } = await exportProject(p, resolver, settings());
      const bytes = await blob!.arrayBuffer();
      const at = Buffer.from(bytes).indexOf('data') + 8;
      return new Int16Array(bytes.slice(at, at + 4 * 2 * RATE));
    };
    const highest = (x: Int16Array): number =>
      20 * Math.log10(x.subarray(9600).reduce((a, b) => Math.max(a, b)) / 32768);
    const held = await written({});
    expect(held.length).toBe(2 * 2 * RATE);
    expect(highest(held)).toBeCloseTo(-1, 1);
    expect(highest(await written({ ceiling: -3 }))).toBeCloseTo(-3, 1);
    expect(highest(await written({ masterVolume: -12 }))).toBeCloseTo(-12 + 6.02, 1);
    expect(highest(await written({ limiter: false }))).toBeCloseTo(0, 1);
  });
});

describe('an export with music that goes down while somebody speaks', () => {
  const p = patchTrack(
    patchTrack(
      put(
        withFiles(stage(), 'voice', 'music'),
        snd('v', 'a1', 'voice', 0, 60),
        snd('m', 'a2', 'music', 0, 60),
      ),
      'a1',
      { speech: true },
    ),
    'a2',
    { duck: { enabled: true, amount: -12, down: 0.3, up: 0.6 } },
  );
  const seen: string[] = [];
  const onProgress = ({ phase, listening }: { phase: string; listening?: number }): void => {
    const step = listening === undefined ? phase : `${phase} ${listening === 1 ? 'heard' : 'listens'}`;
    if (seen.at(-1) !== step) seen.push(step);
  };
  beforeEach(() => {
    seen.length = 0;
    // The file is short, or listening to it here would take seconds.
    breaks = { file: 'voice', where: 6, lost: 'rest' };
  });

  /** How often the voice has been read. */
  const reads = (): number =>
    (vi.mocked(Sound.prototype.buffers).mock.contexts as Sound[]).filter((s) => s.assetId === 'voice').length;

  it('listens for that first, to the file of whoever speaks, and says so', async () => {
    const listened = vi.spyOn(SpeechFinder.prototype, 'of');
    await exportProject(p, resolver, settings(), { onProgress });
    expect(seen).toEqual([
      'preparing',
      'preparing listens',
      'preparing heard',
      'rendering',
      'finalizing',
      'done',
    ]);
    expect(new Set(listened.mock.calls.map(([id]) => id))).toEqual(new Set(['voice']));
  });

  it('does not listen to what the open project has listened to', async () => {
    const speech = new SpeechFinder(new MediaLibrary(resolver));
    await speech.ready(['voice']);
    const before = reads();
    await exportProject(p, resolver, settings(), { onProgress, speech });
    expect(seen).toEqual(['preparing', 'rendering', 'finalizing', 'done']);
    // Read once more, to be heard in the export itself.
    expect(reads()).toBe(before + 1);
  });

  it('can be cancelled while it listens', async () => {
    vi.mocked(Sound.prototype.buffers).mockImplementation(async function* () {
      await new Promise(() => {});
      yield* [];
    });
    const cancel = new AbortController();
    const out = exportProject(p, resolver, settings(), { onProgress, signal: cancel.signal });
    const end = expect(out).rejects.toBeInstanceOf(ExportCancelled);
    await new Promise((r) => setTimeout(r, 20));
    // Said although nothing of the file has come: whoever waits knows what for.
    expect(seen).toEqual(['preparing', 'preparing listens']);
    cancel.abort();
    await end;
  });

  it('has the mix follow what was heard', async () => {
    const made: FakeContext[] = [];
    vi.stubGlobal(
      'OfflineAudioContext',
      class extends Offline {
        constructor(channels: number, length: number, rate: number) {
          super(channels, length, rate);
          made.push(this);
        }
      },
    );
    const speech = new SpeechFinder(new MediaLibrary(resolver));
    vi.spyOn(speech, 'known').mockReturnValue([[1, 1.5]]);
    await exportProject(p, resolver, settings(), { speech });
    // Not down to nothing, which is where a sound goes that breaks off.
    const down = made[0].made.filter((n) =>
      n.gain.events.some((e) => e[0] === 'ramp' && e[1] > 0 && e[1] < 0.26),
    );
    expect(down).toHaveLength(1);
  });
});

describe('clips with Clear voice', () => {
  const clear = { clearVoice: 50 };
  /** What the noise of a file is like, by its id: `quiet` was listened to, `never` has no pause, `lost` is not known. */
  const listened = (): void => {
    vi.spyOn(SpeechFinder.prototype, 'ready').mockResolvedValue();
    vi.spyOn(SpeechFinder.prototype, 'print').mockReturnValue(null);
    vi.spyOn(SpeechFinder.prototype, 'knownPrint').mockImplementation((id) =>
      id.startsWith('lost') || fault(id)
        ? null
        : {
            rate: RATE,
            channels: 1,
            places: [{ at: 0, levels: [], holds: new Float32Array(), tones: [] }],
            guessed: id === 'never',
          },
    );
    vi.spyOn(SpeechFinder.prototype, 'whyNoiseUnheard').mockImplementation((id) =>
      id.startsWith('lost') || fault(id) ? 'away' : null,
    );
  };
  const noisy = (warnings: ExportWarning[]): string[] => warnings.map(line);

  it('are told of where their noise is still there, and where less of it is gone', async () => {
    listened();
    const p = put(
      withFiles(stage(), 'quiet', 'never', 'lost', 'mute'),
      snd('a', 'a1', 'quiet', 0, 60, clear),
      snd('b', 'a1', 'never', 60, 60, clear),
      snd('c', 'a1', 'lost', 120, 60, clear),
      snd('d', 'a1', 'lost', 180, 60),
      snd('e', 'a2', 'lost', 210, 60, clear),
    );
    const warnings = await exported(p, { range: { in: 70, out: 300 } });
    expect(noisy(warnings)).toEqual([
      'b never audio:no-pause@70',
      'c lost audio:noise@120',
      'e lost audio:noise@210',
    ]);
    expect(warnings.map((w) => w.message).slice(0, 2)).toEqual([
      'Nobody pauses in “never.wav”, so Clear voice has taken out less of its noise.',
      'The noise in “lost.wav” could not be listened to, so Clear voice has not taken it out.',
    ]);
    expect(warnings.every(leavesNoise)).toBe(true);
  });

  it('are not told of for their noise where nothing of them is heard', async () => {
    listened();
    breaks = { file: 'lost2', where: 0, lost: 'all' };
    const p = put(
      withFiles(stage(), 'gone', 'lost1', 'lost2'),
      snd('a', 'a1', 'gone', 0, 60, clear),
      snd('b', 'a1', 'lost1', 60, 60, clear),
      snd('c', 'a1', 'lost2', 120, 60, clear),
      snd('d', 'a2', 'lost1', 0, 60, { ...clear, audioMuted: true }),
    );
    expect(noisy(await exported(p))).toEqual([
      'a gone audio:missing@0',
      'c lost2 audio:decode-error@120',
      'b lost1 audio:noise@60',
    ]);
  });

  it('are told of under the compound clip they are heard through', async () => {
    listened();
    const { q, C, seq } = scene('lost');
    const p = patchClip(q, 'y', clear, seq);
    expect(noisy(await exported(p))).toEqual([`${C} lost audio:noise@60`]);
  });
});
