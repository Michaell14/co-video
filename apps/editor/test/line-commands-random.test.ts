/**
 * Edits of the timeline at random, one after another, through the commands and the drops that make
 * them: on shots whose picture and sound are cut at different frames, some of them inside a compound
 * clip, with a title above and music below. Whatever comes after whatever, no two clips may lie on
 * each other, no picture may lose its sound or go out of sync with it, what makes room may lose
 * nothing, music and titles stay whole where nothing is laid down on their own track, and music that
 * was cut goes on there all the same, and one step back has to bring back all of what was there before.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addCompoundToTimeline,
  addGenerator,
  applyEdits,
  ASSET_DEFAULTS,
  clamp,
  clipEnd,
  clipsOnTrack,
  DEFAULT_TEXT,
  emptyProject,
  isRefused,
  linkedIds,
  makeClip,
  makeTrack,
  overlappingClips,
  sequenceEnd,
  sourceTimeAt,
  tracksOf,
  trackVolumeAt,
  type Asset,
  type Clip,
  type ID,
  type Project,
  type ProjectStore,
  type TrackKey,
} from '@tandem/core';
import { compoundFit } from '../src/features/timeline/compoundDrop';
import { filesLoad } from '../src/features/library/pool';
import { landFiles, landMove, landNew, type Landing, type Load } from '../src/features/timeline/landing';
import { laneShift } from '../src/features/timeline/moves';
import { currentSession } from '../src/session/hooks';
import { cmd, effectiveSelection, withMarkers } from '../src/state/commands';
import { cutsOn } from '../src/state/edits';
import { useUI } from '../src/state/ui';
import { compound, storeOf } from './compound-stage';
import { open } from './session-stage';

vi.mock('../src/ui/core', async (original) => ({
  ...(await original<typeof import('../src/ui/core')>()),
  toast: vi.fn(),
}));

const ui = () => useUI.getState();

/** The same numbers for the same seed, so that a run that fails can be looked at again. */
class Dice {
  constructor(private state: number) {}
  /** At least 0 and below 1. */
  next(): number {
    this.state = (Math.imul(this.state, 1664525) + 1013904223) >>> 0;
    return this.state / 2 ** 32;
  }
  whole = (from: number, to: number): number => from + Math.floor(this.next() * (to - from + 1));
  chance = (share: number): boolean => this.next() < share;
  one = <T>(of: readonly T[]): T => of[this.whole(0, of.length - 1)];
}

/** Volume points of a track, somewhere on the timeline. */
const line = (dice: Dice): TrackKey[] =>
  [...new Set(Array.from({ length: 5 }, () => dice.whole(0, 700)))]
    .sort((a, b) => a - b)
    .map((f) => ({ t: f / 30, v: -dice.whole(0, 30), e: dice.chance(0.3) ? 'hold' : 'linear' }));

const film = (id: ID, seconds: number, more: Partial<Asset> = {}): Asset => ({
  ...ASSET_DEFAULTS,
  id,
  name: `${id}.mp4`,
  kind: 'video',
  duration: seconds,
  hasVideo: true,
  hasAudio: true,
  fps: 30,
  ...more,
});
const FILES = [
  film('film', 600),
  film('new', 3),
  film('mute', 2, { hasAudio: false }),
  film('song', 20, { kind: 'audio', hasVideo: false }),
  film('still', 0, { kind: 'image', hasAudio: false }),
];

/**
 * Four to seven shots in a row. The sound of about half of them begins before or after the picture
 * does, and it always shows the same second of the file as the picture beside it.
 */
function stage(dice: Dice, locks: boolean): ProjectStore {
  const track = (id: ID, kind: 'video' | 'audio', order: number) => ({ ...makeTrack(kind, order), id });
  const shots = dice.whole(4, 7);
  const clips: Clip[] = [];
  let [cut, heard] = [0, 0];
  for (let i = 0; i < shots; i++) {
    const [start, end] = [cut, cut + dice.whole(40, 160)];
    const until = end + (dice.chance(0.5) ? dice.whole(-25, 25) : 0);
    const speed = dice.chance(0.15) ? 2 : 1;
    const reverse = dice.chance(0.12);
    const from = 100 + i * 50;
    const half = (type: 'video' | 'audio', trackId: ID, start: number, end: number): Clip =>
      makeClip(type, trackId, {
        id: `${type}${i}`,
        name: `shot ${i}`,
        assetId: 'film',
        start,
        duration: end - start,
        linkId: `link${i}`,
        speed,
        reverse,
        sourceIn: from + ((reverse ? cut - end : start - cut) / 30) * speed + (reverse ? 40 : 0),
      });
    clips.push(half('video', 'v1', start, end), half('audio', 'a1', heard, until));
    [cut, heard] = [end, until];
    if (dice.chance(0.1)) cut = heard = Math.max(cut, heard) + dice.whole(10, 60);
  }
  const text = { ...DEFAULT_TEXT, content: 'Title' };
  clips.push(makeClip('text', 'v2', { id: 'title', start: dice.whole(0, 200), duration: 60, text }));
  clips.push(makeClip('audio', 'a2', { id: 'music', assetId: 'song', start: 0, duration: 500 }));
  const store = storeOf(
    applyEdits(emptyProject({ fpsNum: 30, fpsDen: 1 }), [
      ...FILES.map((asset) => ({ op: 'addAsset', asset }) as const),
      ...[
        track('v1', 'video', 0),
        track('v2', 'video', 1),
        track('a1', 'audio', 0),
        track('a2', 'audio', 1),
      ].map((track) => ({ op: 'addTrack', track }) as const),
      ...['a1', 'a2'].map((id) => ({ op: 'updateTrack', id, patch: { volumeKeys: line(dice) } }) as const),
      ...clips.map((clip) => ({ op: 'addClip', clip }) as const),
    ]),
  );
  const inside = dice.whole(0, shots - 1);
  compound(store, [`video${inside}`, `audio${inside}`], 'Scene');
  for (const id of ['v1', 'v2', 'a1', 'a2'])
    if (locks && dice.chance(0.15)) store.commit([{ op: 'updateTrack', id, patch: { locked: true } }]);
  return store;
}

/** Every picture with each of its sounds, as `picture|sound`. */
function pairs(p: Project): Map<string, [picture: Clip, sound: Clip]> {
  const found = new Map<string, [Clip, Clip]>();
  for (const picture of Object.values(p.clips)) {
    if (picture.type === 'audio' || !picture.linkId) continue;
    for (const id of linkedIds(p, picture.id))
      if (p.clips[id].type === 'audio') found.set(`${picture.id}|${id}`, [picture, p.clips[id]]);
  }
  return found;
}

/** The pairs that do not show and sound the same second of their file at one frame. */
const outOfSync = (p: Project): string[] =>
  Array.from(pairs(p))
    .filter(([, [a, b]]) => a.assetId === b.assetId && a.seqId === b.seqId && !a.freeze)
    .filter(([, [a, b]]) => {
      const seconds = sourceTimeAt(a, -a.start, p) - sourceTimeAt(b, -b.start, p);
      return Math.abs((seconds * 30) / a.speed) > 0.5;
    })
    .map(([pair]) => pair);

/**
 * The sounds that are still where they were in their own row, whole and as long as they were, and
 * are not as loud all along as they were: the volume points of their track have gone elsewhere.
 */
const otherwiseLoud = (before: Project, after: Project, left: readonly ID[]): string[] =>
  Object.values(before.clips).flatMap((was) => {
    const now = after.clips[was.id];
    if (was.type !== 'audio' || !now || left.includes(was.id)) return [];
    if (now.trackId !== was.trackId || now.duration !== was.duration) return [];
    const level = (p: Project, c: Clip, f: number) => trackVolumeAt(p.tracks[c.trackId], (c.start + f) / 30);
    const off = Array.from({ length: was.duration }, (_, f) => f).find(
      (f) => Math.abs(level(before, was, f) - level(after, now, f)) > 0.011,
    );
    return off === undefined
      ? []
      : [`${was.id} is at ${level(after, now, off)} dB in frame ${off}, not at ${level(before, was, off)}`];
  });

/** The pairs of which neither half lies over any of the other. */
const farApart = (p: Project): string[] =>
  Array.from(pairs(p))
    .filter(([, [a, b]]) => Math.min(clipEnd(a), clipEnd(b)) <= Math.max(a.start, b.start))
    .map(([pair]) => pair);

const frames = (p: Project): number => Object.values(p.clips).reduce((sum, c) => sum + c.duration, 0);

/** What a step was, to be read when something is wrong after it, and what the checks go by. */
interface Step {
  what: string;
  /** The clips that were taken somewhere else by hand. */
  moved: ID[];
  /** Those of them that did not go in between others, and so left the volume points of their track behind. */
  left: ID[];
  /** How many frames there have to be more afterwards, where nothing may be lost. */
  adds: number | null;
  /** The clips that were laid down somewhere: by hand, new, or as a copy. Null for a step that lays none. */
  laid: readonly ID[] | null;
}

type Row = 'video' | 'audio';
const rowOf = (c: Clip): Row => (c.type === 'audio' ? 'audio' : 'video');

/** A place someone aims at: a cut of the track, where it has any, or anywhere at all. */
const aim = (dice: Dice, p: Project, cuts: readonly number[]): number =>
  cuts.length && dice.chance(0.6) ? dice.one(cuts) : anywhere(dice, p);
const anywhere = (dice: Dice, p: Project): number =>
  dice.chance(0.5)
    ? dice.one(Object.values(p.clips).flatMap((c) => [c.start, clipEnd(c)]))
    : dice.whole(0, sequenceEnd(p));

function lay(store: ProjectStore, landing: Landing): void {
  if (landing.refused || !landing.edits.length) return;
  store.commit(withMarkers(store.get(), { edits: landing.edits, spans: landing.spans }));
}

/** Drag a clip, with what belongs to it, as the lanes do. */
function dragged(dice: Dice, store: ProjectStore, step: Step): void {
  const p = store.get();
  const ids = Object.keys(p.clips);
  const held = p.clips[dice.one(ids)];
  const taken = effectiveSelection(p, [held.id, ...(dice.chance(0.2) ? [dice.one(ids)] : [])]);
  const clips = taken.map((id) => p.clips[id]).filter((c) => !p.tracks[c.trackId].locked);
  if (!clips.includes(held)) return;
  const lanes = tracksOf(p)[rowOf(held)];
  const shift = laneShift(lanes, clips, dice.chance(0.6) ? 0 : dice.whole(-1, 1));
  const trackOf = (c: Clip): ID => {
    const at = lanes.findIndex((t) => t.id === c.trackId);
    return at < 0 ? c.trackId : lanes[at + shift].id;
  };
  const copy = dice.chance(0.2);
  const moving = new Set(clips.map((c) => c.id));
  const onto = trackOf(held);
  const leads = Math.min(...clips.filter((c) => trackOf(c) === onto).map((c) => c.start));
  const to = aim(dice, p, cutsOn(p, onto, copy ? undefined : moving));
  const by = Math.max(to - leads, -Math.min(...clips.map((c) => c.start)));
  const landing = landMove(
    p,
    clips.map((c) => ({ id: c.id, start: c.start + by, trackId: trackOf(c) })),
    {
      ripple: ui().rippleMode,
      other: dice.chance(0.3),
      linked: true,
      onto,
      begins: leads + by,
      copy,
      byPicture: held.type !== 'audio',
    },
  );
  step.what += ` ${[...moving].join('+')} to ${onto}@${leads + by}: ${landing.mode}`;
  const inserts = landing.mode?.startsWith('Insert');
  if (!copy) step.moved = [...moving];
  if (!copy && !inserts) step.left = step.moved;
  if (inserts) step.adds = copy ? clips.reduce((sum, c) => sum + c.duration, 0) : 0;
  step.laid = copy ? landing.created : step.moved;
  lay(store, landing);
}

/** Drop something new on a lane: a file or several, a compound clip or a title. */
function dropped(dice: Dice, store: ProjectStore, step: Step): void {
  const p = store.get();
  const { video, audio } = tracksOf(p);
  const track = dice.one([...video, ...audio]);
  const frame = aim(dice, p, cutsOn(p, track.id));
  const rules = { ripple: ui().rippleMode, other: dice.chance(0.3), linked: true };
  const on = (row: Row): ID | undefined => (track.kind === row && !track.locked ? track.id : undefined);
  const what = dice.one(['new', 'mute', 'still', 'song', 'compound', 'title', 'computer']);
  step.what += ` ${what} on ${track.id}@${frame}`;
  if (what === 'computer') {
    const files = [p.assets.new, p.assets.song, p.assets.still].slice(0, dice.whole(1, 3));
    const landing = landFiles(p, files, { ...rules, seq: p.seq, frame, trackId: track.id });
    step.laid = landing.created;
    lay(store, landing);
    return;
  }
  let load: Load;
  if (what === 'compound') {
    const seq = Object.values(p.clips).find((c) => c.seqId)?.seqId;
    if (!seq) return;
    const { frames: length, picture, sound } = compoundFit(p, seq);
    const place: Load['place'] = (on, at) => {
      const r = addCompoundToTimeline(on, seq, at);
      return isRefused(r) ? { edits: [], created: [] } : r;
    };
    load = { length, first: length, picture, sound, alone: !picture, place };
  } else if (what === 'title') {
    const place: Load['place'] = (on, at) =>
      addGenerator(on, 'text', { frame: at.frame, trackId: at.videoTrackId, duration: 150 });
    load = { length: 150, first: 150, picture: true, sound: false, alone: false, place };
  } else load = filesLoad(p, p.assets[what], dice.chance(0.3) ? [p.assets.new, p.assets.song] : []);
  const landing = landNew(p, load, { ...rules, frame, videoTrackId: on('video'), audioTrackId: on('audio') });
  step.what += `: ${landing.mode}`;
  step.laid = landing.created;
  lay(store, landing);
}

/** A command that lays something down, which is what it leaves selected. */
const lays =
  (command: (dice: Dice, store: ProjectStore, step: Step) => void) =>
  (dice: Dice, store: ProjectStore, step: Step): void => {
    command(dice, store, step);
    step.laid = [...ui().selection];
  };

/** Put a file from the source monitor on the timeline, with marks in either, both or none. */
function fromSource(dice: Dice, store: ProjectStore, step: Step): void {
  const asset = store.get().assets[dice.one(['new', 'mute', 'still', 'song'])];
  const how = dice.one(['insert', 'over', 'free'] as const);
  const some = (from: number, to: number): number | null => (dice.chance(0.5) ? dice.whole(from, to) : null);
  const marks = { in: some(0, 1), out: some(2, 4), at: null };
  const range = { in: some(0, 300), out: some(301, 600) };
  ui().set({ sourceAsset: asset.id, sourceMarks: { [asset.id]: marks } });
  currentSession()?.player?.setRange(range.in === null && range.out === null ? null : range);
  step.what += ` ${asset.id} ${how} ${marks.in}-${marks.out} at ${range.in}-${range.out}`;
  const { clips } = store.get();
  cmd.addFromSource(how);
  // The selection is left alone, and the playhead stands behind what was laid down.
  const end = currentSession()?.player?.getFrame();
  const made = Object.values(store.get().clips).filter((c) => !clips[c.id] && c.assetId === asset.id);
  step.laid = made.filter((c) => clipEnd(c) === end).map((c) => c.id);
  ui().set({ sourceAsset: null, sourceMarks: {} });
  currentSession()?.player?.setRange(null);
}

const COMMANDS: Record<string, (dice: Dice, store: ProjectStore, step: Step) => void> = {
  split: () => cmd.split(),
  insert: fromSource,
  overwrite: fromSource,
  paste: lays((dice, store) => {
    ui().select(effectiveSelection(store.get(), [dice.one(Object.keys(store.get().clips))]));
    cmd.copy();
    if (dice.chance(0.5)) cmd.paste();
    else cmd.pasteInsert();
  }),
  duplicate: lays(() => cmd.duplicate()),
  freeze: lays(() => cmd.freezeFrame()),
  delete: () => cmd.delete(false),
  rippleDelete: () => cmd.delete(true),
  trim: (dice) => cmd.trimEdge(dice.whole(-30, 30)),
  drag: dragged,
  dragAgain: dragged,
  drop: dropped,
  dropAgain: dropped,
};

/**
 * The clips that belong to nothing else and are not whole any more, although the ones in `laid` were
 * put on other tracks: music, titles and stills have nothing to do with what is put in beside them.
 */
function touched(before: Project, after: Project, laid: readonly ID[]): string[] {
  const own = new Set([...laid, ...laid.map((id) => after.clips[id]?.trackId)]);
  return Object.values(before.clips)
    .filter((was) => !own.has(was.id) && !own.has(was.trackId) && linkedIds(before, was.id).length === 1)
    .filter((was) => {
      const now = after.clips[was.id];
      return now?.duration !== was.duration || now.sourceIn !== was.sourceIn;
    })
    .map((was) => `${was.id} was cut for what was put beside it`);
}

/** Two clips that lie together and are one song that was cut there: it goes on where it was cut. */
const goOn = (p: Project, a: Clip | undefined, b: Clip | undefined): boolean =>
  !!a &&
  !!b &&
  a.trackId === b.trackId &&
  clipEnd(a) === b.start &&
  Math.abs(sourceTimeAt(a, a.duration, p) - sourceTimeAt(b, 0, p)) < 0.01;

/**
 * The songs in which there is a pause now that was not there, although what was laid down went on
 * other tracks.
 */
function broken(before: Project, after: Project, laid: readonly ID[]): string[] {
  const own = new Set([...laid, ...laid.map((id) => after.clips[id]?.trackId)]);
  const songs = Object.values(before.clips).filter(
    (c) => before.assets[c.assetId ?? '']?.kind === 'audio' && !own.has(c.id) && !own.has(c.trackId),
  );
  return songs.flatMap((a) =>
    songs
      .filter((b) => goOn(before, a, b) && !goOn(after, after.clips[a.id], after.clips[b.id]))
      .map((b) => `there is a pause between ${a.id} and ${b.id}, where a song was cut`),
  );
}

/** What is wrong after a step that made `after` out of `before`. */
function wrong(before: Project, after: Project, { moved, left, adds, laid }: Step): string[] {
  const found: string[] = [];
  for (const id of overlappingClips(after).keys()) found.push(`${id} lies on another clip`);
  for (const c of Object.values(after.clips))
    if (!Number.isInteger(c.start) || !Number.isInteger(c.duration) || c.start < 0 || c.duration < 1)
      found.push(`${c.id} begins at ${c.start} and lasts ${c.duration}`);
  if (adds !== null && frames(after) !== frames(before) + adds)
    found.push(`${frames(before)} frames became ${frames(after)}`);
  for (const it of otherwiseLoud(before, after, left)) found.push(it);
  if (laid)
    for (const it of [...touched(before, after, laid), ...broken(before, after, laid)]) found.push(it);
  // A partner on a locked track is left out when its clip is dragged, as the number on both says.
  // What is out of sync then stays so in every piece of it.
  const parted = moved.filter((id) =>
    linkedIds(before, id).some((other) => before.tracks[before.clips[other].trackId].locked),
  );
  if (!parted.length && !outOfSync(before).length)
    for (const pair of outOfSync(after)) found.push(`${pair} is out of sync`);
  // Dragging can bring a pair that touches nowhere, and so can a trim that takes all they shared.
  if (!farApart(before).length && !moved.length)
    for (const pair of farApart(after)) found.push(`${pair} are linked and lie apart`);
  return found;
}

const told = (p: Project): string =>
  Object.values(tracksOf(p))
    .flat()
    .map((t) => {
      const clips = clipsOnTrack(p, t.id).map((c) => `${c.id}/${c.linkId}[${c.start}-${clipEnd(c)}]`);
      return `  ${t.id}${t.locked ? ' (locked)' : ''}: ${clips.join(' ')}`;
    })
    .join('\n');

/** Make up to `steps` edits and return what went wrong first, with how the timeline was. */
function run(seed: number, steps: number, locks: boolean, done: Map<string, number>): string | null {
  const dice = new Dice(seed);
  const store = stage(dice, locks);
  const player = open(store);
  ui().set({ selection: [], selectedGap: null, clipboard: [] });
  for (let i = 0; i < steps; i++) {
    const before = store.get();
    const ids = Object.keys(before.clips);
    if (!ids.length) return null;
    player.frame = clamp(anywhere(dice, before), 0, sequenceEnd(before));
    ui().set({ rippleMode: dice.chance(0.3) });
    ui().select(dice.chance(0.6) ? effectiveSelection(before, [dice.one(ids)]) : []);
    const name = dice.one(Object.keys(COMMANDS));
    const step: Step = { what: name, moved: [], left: [], adds: null, laid: null };
    const depth = store.undoManager.undoStack.length;
    COMMANDS[name](dice, store, step);
    const after = store.get();
    if (after === before) continue;
    done.set(name, (done.get(name) ?? 0) + 1);
    const found = wrong(before, after, name === 'trim' ? { ...step, moved: ids } : step);
    const made = store.undoManager.undoStack.length - depth;
    if (made !== 1) found.push(`${made} steps to take back`);
    cmd.undo();
    const back = [store.get().clips, store.get().tracks];
    if (JSON.stringify(back) !== JSON.stringify([before.clips, before.tracks])) {
      // The order of the keys is not part of what a project says.
      try {
        expect(back).toEqual([before.clips, before.tracks]);
      } catch {
        found.push('one step back is not where it was');
      }
    }
    // Now and then it stays undone, and what comes next goes on from there.
    if (dice.chance(0.8)) cmd.redo();
    if (found.length)
      return `seed ${seed}, step ${i}, ${step.what}: ${found.join(', ')}\n${told(before)}\n became\n${told(after)}`;
  }
  return null;
}

describe('edits at random', () => {
  beforeEach(() => ui().set({ linkedSelection: true, seqPath: [], selectedTransition: null, dialog: null }));

  it.each([
    ['with every track open', false, 1],
    ['with some tracks locked', true, 1001],
  ])('keep pairs together and lose nothing, %s', (_, locks, first) => {
    const done = new Map<string, number>();
    for (let seed = first; seed < first + 50; seed++) expect(run(seed, 20, locks, done)).toBeNull();
    // Every one of them did something: an edit that is always refused proves nothing.
    expect([...done.keys()].sort()).toEqual(Object.keys(COMMANDS).sort());
  });
});
