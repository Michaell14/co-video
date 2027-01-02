/**
 * Which clips a look goes on, and the edits that put it there. Pure functions of the project: the
 * library, the palette, the inspector and a drop on the timeline all go by them.
 */
import {
  clipsOnTrack,
  getLook,
  lookOf,
  pictureFrame,
  tracksOf,
  withLook,
  withLookOf,
  type Clip,
  type Edit,
  type ID,
  type Project,
} from '@tandem/core';
import { clipsAtFrame } from './edits';
import { isSmall } from './overlays';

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
 * What is meant by whoever has selected nothing, topmost first: the videos, pictures and compound
 * clips that are seen with the playhead at `frame` (at the very end of the film that is the last
 * frame, see `pictureFrame`), because the film is meant and not the title that happens to lie over
 * it, nor the logo in its corner. Only where there is no such clip is it the titles, shapes and
 * adjustment layers. Those on locked tracks are among them: where the film is there and cannot be
 * changed, what lies over it is still not what is meant.
 */
export function meantAt(p: Project, frame: number): Clip[] {
  const at = pictureFrame(p, frame);
  const seen = clipsAtFrame(p, at).filter((c) => hasPicture(c) && c.enabled && !p.tracks[c.trackId]?.hidden);
  const film = seen.filter(isFilm);
  const large = film.filter((c) => !isSmall(p, c, at));
  return [large, film, seen].find((some) => some.length) ?? [];
}

/**
 * The clips a look that is chosen now goes on: the selected ones that have a picture, or with none
 * selected the first of those that are meant (see `meantAt`). Locked tracks are left out.
 */
export function lookTargets(p: Project, selection: readonly ID[], frame: number): LookTargets {
  const free = (c: Clip): boolean => !p.tracks[c.trackId]?.locked;
  const chosen = selection.map((id) => p.clips[id]).filter((c): c is Clip => !!c && hasPicture(c));
  if (chosen.length) {
    const clips = chosen.filter(free).map((c) => c.id);
    return { clips, found: false, locked: !clips.length };
  }
  const meant = meantAt(p, frame);
  const clip = meant.find(free);
  return { clips: clip ? [clip.id] : [], found: true, locked: !clip && meant.length > 0 };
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

/** What switches the look of a clip on or off. It stays its own, and as strong as it was. */
export function lookSwitched(clip: Clip, on: boolean): Partial<Clip> {
  const has = lookOf(clip);
  if (!has || has.enabled === on) return {};
  return { effects: clip.effects.map((e) => (e === has ? { ...e, enabled: on } : e)) };
}

/**
 * The edits that give every other video, picture and compound clip of the open timeline the look of
 * `clipId`, as strong as it is there, but for a logo in a corner. `clips` is how many have it then, `clipId` with them, and
 * `locked` how many are left as they are because their track is locked. A look that is switched off
 * is nothing to give: the others would show what the clip itself does not.
 */
export function lookForAll(p: Project, clipId: ID): { edits: Edit[]; clips: number; locked: number } {
  const from = p.clips[clipId];
  if (!from || !lookOf(from)?.enabled) return { edits: [], clips: 0, locked: 0 };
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

/**
 * A picture that is small from its beginning to its end is a logo, whose colours are its own. A small
 * video is somebody in the corner, and part of the film.
 */
const isLogo = (p: Project, c: Clip): boolean =>
  c.type === 'image' && [0, 0.5, 1].every((t) => isSmall(p, c, c.start + Math.round((c.duration - 1) * t)));

const otherFilm = (p: Project, clipId: ID): Clip[] =>
  tracksOf(p)
    .video.flatMap((t) => clipsOnTrack(p, t.id))
    .filter((c) => c.id !== clipId && isFilm(c) && !isLogo(p, c));

function patches(p: Project, ids: readonly ID[], patch: (clip: Clip) => Partial<Clip>): Edit[] {
  const edits: Edit[] = [];
  for (const id of ids) {
    const clip = p.clips[id];
    const change = clip ? patch(clip) : {};
    if (Object.keys(change).length) edits.push({ op: 'updateClip', id, patch: change });
  }
  return edits;
}

// ───────────────────────────────────────────────────────────── what is said ──

/** What a look is called. One that came with a newer version of the editor has no name here. */
export const lookName = (id: string): string => getLook(id)?.name ?? 'A newer look';

/** Added to the name of a clip that was given something and is not in the picture now: nothing is seen to change. */
export const NOT_HERE = ', which is not at the playhead';

/** Whether none of the clips is in the picture with the playhead at `frame`. */
export function isAway(p: Project, ids: readonly ID[], frame: number): boolean {
  const at = pictureFrame(p, frame);
  return !clipsAtFrame(p, at).some((c) => ids.includes(c.id));
}

/**
 * What is told once `clips` clips were given the look `look`, or were freed of theirs with null. The
 * one clip that may not be the one that was meant is called by its name, `named`, and `away` says that it
 * is not in the picture now.
 */
export function lookNotice(look: string | null, clips: number, named?: string, away = false): string {
  const which = clips > 1 ? `${clips} clips` : named && `“${named}”${away ? NOT_HERE : ''}`;
  if (look === null) return which ? `Look removed from ${which}` : 'Look removed';
  return which ? `${lookName(look)} added to ${which}` : `${lookName(look)} added`;
}

/** What is told once a look went on the other clips, by what `lookForAll` answered. */
export function lookForAllNotice(look: string, { clips, locked }: { clips: number; locked: number }): string {
  if (!locked) return `${lookName(look)} is now on all ${clips} clips.`;
  const stay =
    locked === 1
      ? '1 more is on a locked track and stays as it is.'
      : `${locked} more are on locked tracks and stay as they are.`;
  return `${lookName(look)} is now on ${clips} clips. ${stay}`;
}
