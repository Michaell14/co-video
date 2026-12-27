/** A small project with one compound clip in a store of its own, for tests that open it. */
import * as Y from 'yjs';
import {
  ASSET_DEFAULTS,
  DEFAULT_GRADE,
  DEFAULT_TEXT,
  ProjectStore,
  applyEdits,
  emptyProject,
  isRefused,
  makeClip,
  makeCompound,
  makeTrack,
  type Asset,
  type Clip,
  type ClipType,
  type Edit,
  type ID,
  type MarkedRange,
  type Project,
  type TrackKind,
} from '@tandem/core';
import type { SequenceHost } from '../src/state/sequences';

/** The moment the compound clips of these tests are made at. */
export const NOW = 1_700_000_000_000;

const file = (id: ID, kind: Asset['kind'] = 'video'): Asset => ({
  ...ASSET_DEFAULTS,
  id,
  name: `${id}.${kind === 'lut' ? 'cube' : 'mp4'}`,
  kind,
  duration: 600,
  width: 1920,
  height: 1080,
  fps: 30,
  hasVideo: kind === 'video',
  hasAudio: kind === 'video',
  createdAt: 1,
});

const track = (id: ID, kind: TrackKind, order: number) => ({ ...makeTrack(kind, order), id });

const clip = (
  id: ID,
  type: ClipType,
  trackId: ID,
  start: number,
  duration: number,
  init: Partial<Clip> = {},
): Clip => makeClip(type, trackId, { id, start, duration, ...init });

/**
 * A project at 30 frames a second, as it is before any compound clip is made:
 *
 * - `v1`: `a` over 100–160 (the file `outer`), `b` over 200–260 and `c` over 260–320 (the file
 *   `inner`; `b` is graded with the LUT `lut`), and the title `cap` over 400–460
 * - `v2`: the title `t` over 200–260
 * - `a1`: the sound `s` over 200–320 (the file `inner`)
 *
 * and the file `spare`, which no clip uses.
 */
export function plain(): Project {
  const b = clip('b', 'video', 'v1', 200, 60, { assetId: 'inner' });
  const title = (id: ID, trackId: ID, start: number, content: string): Clip =>
    clip(id, 'text', trackId, start, 60, { text: { ...DEFAULT_TEXT, content } });
  const edits: Edit[] = [
    { op: 'addAsset', asset: file('outer') },
    { op: 'addAsset', asset: file('inner') },
    { op: 'addAsset', asset: file('lut', 'lut') },
    { op: 'addAsset', asset: file('spare') },
    { op: 'addTrack', track: track('v1', 'video', 0) },
    { op: 'addTrack', track: track('v2', 'video', 1) },
    { op: 'addTrack', track: track('a1', 'audio', 0) },
    { op: 'addClip', clip: clip('a', 'video', 'v1', 100, 60, { assetId: 'outer' }) },
    { op: 'addClip', clip: { ...b, grade: { ...DEFAULT_GRADE, lutId: 'lut' } } },
    { op: 'addClip', clip: clip('c', 'video', 'v1', 260, 60, { assetId: 'inner', sourceIn: 2 }) },
    { op: 'addClip', clip: title('cap', 'v1', 400, 'Outside') },
    { op: 'addClip', clip: title('t', 'v2', 200, 'Inside') },
    { op: 'addClip', clip: clip('s', 'audio', 'a1', 200, 120, { assetId: 'inner' }) },
  ];
  return applyEdits(emptyProject({ name: 'Stage', fpsNum: 30, fpsDen: 1 }), edits);
}

/** A store on a document of its own that holds `p`. */
export function storeOf(p: Project): ProjectStore {
  const store = new ProjectStore(new Y.Doc());
  store.initIfEmpty(p.settings);
  store.replaceAll(p);
  return store;
}

export interface Staged {
  store: ProjectStore;
  /** The sequence of the compound clip made of `b`, `c`, `t` and `s`, which spans 200–320. */
  seq: ID;
  /** Its picture and its sound on the main timeline. */
  pic: ID;
  snd: ID;
}

/** Make a compound clip of `ids` in what `store` shows, as one undo step. Returns its sequence and halves. */
export function compound(store: ProjectStore, ids: ID[], name?: string): { seq: ID; created: ID[] } {
  const made = makeCompound(store.get(), ids, { now: NOW, name });
  if (isRefused(made)) throw new Error(made.refused);
  store.commit(made.edits);
  return { seq: made.seq, created: made.created };
}

/** `plain()` in a store, with `b`, `c`, `t` and `s` made into the compound clip “Scene”. */
export function staged(): Staged {
  const store = storeOf(plain());
  const { seq, created } = compound(store, ['b', 'c', 't', 's'], 'Scene');
  const halves = created.map((id) => store.get().clips[id]);
  return {
    store,
    seq,
    pic: halves.find((c) => c.type === 'video')!.id,
    snd: halves.find((c) => c.type === 'audio')!.id,
  };
}

/** A playhead and a marked range, as much of a player as going in and out asks for. */
export interface Deck {
  frame: number;
  range: MarkedRange | null;
  getFrame(): number;
  getState(): { range: MarkedRange | null };
  seek(frame: number): void;
  setRange(range: MarkedRange | null): void;
  /** The project it plays, for the commands that ask the player for it. */
  getProject?: () => Project;
}

export function deck(frame = 0): Deck {
  const d: Deck = {
    frame,
    range: null,
    getFrame: () => d.frame,
    getState: () => ({ range: d.range }),
    seek: (f) => void (d.frame = f),
    setRange: (r) => void (d.range = r),
  };
  return d;
}

/** The store with a playhead beside it: what goes in and out of compound clips. */
export const hostOf = (store: ProjectStore, player: Deck = deck()): SequenceHost & { player: Deck } => ({
  store,
  player,
});
