/**
 * Which clips a look goes on, and the edits that put it there. Pure functions of the project: the
 * library, the palette, the inspector and a drop on the timeline all go by them.
 */
import {
  clipsOnTrack,
  lookOf,
  tracksOf,
  withLook,
  withLookOf,
  type Clip,
  type Edit,
  type ID,
  type Project,
} from '@tandem/core';
import { clipsAtFrame } from './edits';

/** Whether a clip has a picture a look can lie over. */
export const hasPicture = (c: Clip): boolean => c.type !== 'audio';

/** Whether a clip is part of the film itself and not of what is laid over it: a video, a picture, a compound clip. */
export const isFilm = (c: Clip): boolean => c.type === 'video' || c.type === 'image';

export interface LookTargets {
  /** The clips a look goes on. The first is the one whose look is shown as chosen. */
  clips: ID[];
  /** Nothing was selected: the clip was found under the playhead, and is selected by the act. */
  found: boolean;
  /** There are none, and only because the tracks of those there would be are locked. */
  locked: boolean;
}

/**
 * The clips a look that is chosen now goes on: the selected ones that have a picture. With none
 * selected it is the topmost video, picture or compound clip that is seen at `frame`, because
 * whoever wants a look means the film and not the title that happens to lie over it; only where
 * there is no such clip is it the topmost title, shape or adjustment layer. Locked tracks are left
 * out.
 */
export function lookTargets(p: Project, selection: readonly ID[], frame: number): LookTargets {
  const free = (c: Clip): boolean => !p.tracks[c.trackId]?.locked;
  const chosen = selection.map((id) => p.clips[id]).filter((c): c is Clip => !!c && hasPicture(c));
  if (chosen.length) {
    const clips = chosen.filter(free).map((c) => c.id);
    return { clips, found: false, locked: !clips.length };
  }
  const seen = clipsAtFrame(p, frame).filter(
    (c) => hasPicture(c) && c.enabled && !p.tracks[c.trackId]?.hidden,
  );
  const open = seen.filter(free);
  const clip = open.find(isFilm) ?? open[0];
  return { clips: clip ? [clip.id] : [], found: true, locked: !clip && seen.length > 0 };
}

/**
 * The look `ids` have in common, null as `look` when none of them has one, and whether it is switched
 * on for all of them. Null when they differ. The look may be one this build does not know: ask
 * `getLook`, which then has no answer.
 */
export function sharedLook(p: Project, ids: readonly ID[]): { look: string | null; on: boolean } | null {
  const insts = ids
    .map((id) => p.clips[id])
    .filter((c) => !!c)
    .map(lookOf);
  const looks = new Set(insts.map((inst) => (inst ? String(inst.params.look) : null)));
  if (looks.size > 1) return null;
  const [look = null] = looks;
  return { look, on: look !== null && insts.every((inst) => inst?.enabled) };
}

/**
 * The edits that give the clips the look `look`, or take it off with null. A clip that is that way
 * already has none, so an empty list means that there is nothing to do and nothing to say.
 */
export function lookEdits(p: Project, ids: readonly ID[], look: string | null): Edit[] {
  return patches(p, ids, (clip) => withLook(clip, look));
}

/**
 * The edits that give every other video, picture and compound clip of the open timeline the look of
 * `clipId`, as strong as it is there. `clips` is how many have it then, `clipId` with them, and
 * `locked` how many are left as they are because their track is locked.
 */
export function lookForAll(p: Project, clipId: ID): { edits: Edit[]; clips: number; locked: number } {
  const from = p.clips[clipId];
  if (!from || !lookOf(from)) return { edits: [], clips: 0, locked: 0 };
  const film = otherFilm(p, clipId);
  const free = film.filter((c) => !p.tracks[c.trackId]?.locked).map((c) => c.id);
  return {
    edits: patches(p, free, (clip) => withLookOf(clip, from)),
    clips: free.length + 1,
    locked: film.length - free.length,
  };
}

/** Whether `lookForAll` has anywhere to go from this clip: what decides whether it is offered. */
export const hasOthersForLook = (p: Project, clipId: ID): boolean => lookForAll(p, clipId).edits.length > 0;

const otherFilm = (p: Project, clipId: ID): Clip[] =>
  tracksOf(p)
    .video.flatMap((t) => clipsOnTrack(p, t.id))
    .filter((c) => c.id !== clipId && isFilm(c));

function patches(p: Project, ids: readonly ID[], patch: (clip: Clip) => Partial<Clip>): Edit[] {
  const edits: Edit[] = [];
  for (const id of ids) {
    const clip = p.clips[id];
    const change = clip ? patch(clip) : {};
    if (Object.keys(change).length) edits.push({ op: 'updateClip', id, patch: change });
  }
  return edits;
}
