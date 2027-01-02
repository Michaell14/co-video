/**
 * Which clips the Colour panel changes, and which one of them it shows. Pure functions of the
 * project: they go by the rule by which a look is put on clips (`lookTargets`).
 */
import {
  calledTrack,
  clipEnd,
  closedOff,
  lookOf,
  pictureFrame,
  type Clip,
  type ID,
  type Project,
} from '@tandem/core';
import { hasPicture, isFilm, lookName, lookTargets, meantAt } from '../../state/looks';

export interface Graded {
  /** The clip whose grade the panel shows. One on a locked track is shown and not changed. */
  shown: Clip | null;
  /** The clips a control changes, in the order they were selected in. */
  ids: ID[];
  /** How many of those that are selected stay as they are, because their tracks are locked. */
  locked: number;
  /**
   * Why the clip that is shown is not in the picture, when it is not: the playhead stands somewhere
   * else, its track is hidden, or it is switched off.
   */
  away: 'time' | 'track' | 'off' | null;
}

export const NOTHING_GRADED: Graded = { shown: null, ids: [], locked: 0, away: null };

/** Why `clip` is not in the picture with the playhead at `frame`, or null when it is. */
export function awayFrom(p: Project, clip: Clip, frame: number): Graded['away'] {
  const at = pictureFrame(p, frame);
  if (at < clip.start || at >= clipEnd(clip)) return 'time';
  if (p.tracks[clip.trackId]?.hidden) return 'track';
  return clip.enabled ? null : 'off';
}

/**
 * What the panel is about: the selected clips that have a picture, or else the shot under the
 * playhead. Where there are shots among the selected, titles, shapes and adjustment layers are left
 * out: whoever selects everything and makes it warmer means the film. The one that is shown is the
 * first that is in the picture, or else the first.
 */
export function graded(p: Project, selection: readonly ID[], frame: number): Graded {
  const chosen = selection.map((id) => p.clips[id]).filter((c): c is Clip => !!c && hasPicture(c));
  const film = chosen.filter(isFilm);
  const meant = film.length ? film : chosen;
  if (!meant.length) {
    const { clips, locked } = lookTargets(p, [], frame);
    if (clips.length) return { shown: p.clips[clips[0]], ids: clips, locked: 0, away: null };
    // A lock keeps every control off the clip, but what is in the picture is still what the panel shows.
    const [shown = null] = locked ? meantAt(p, frame) : [];
    return { shown, ids: [], locked: shown ? 1 : 0, away: null };
  }
  const open = meant.filter((c) => !p.tracks[c.trackId]?.locked);
  const among = open.length ? open : meant;
  const shown = among.find((c) => !awayFrom(p, c, frame)) ?? among[0];
  return {
    shown,
    ids: open.map((c) => c.id),
    locked: meant.length - open.length,
    away: awayFrom(p, shown, frame),
  };
}

/** Whether the panel would look the same: the same clip, not changed, with the same others beside it. */
export const sameGraded = (a: Graded, b: Graded): boolean =>
  a.shown === b.shown &&
  a.locked === b.locked &&
  a.away === b.away &&
  a.ids.length === b.ids.length &&
  a.ids.every((id, i) => id === b.ids[i]);

/** The clips `ids` for as long as a control is held, wherever the playhead goes meanwhile. */
export function heldGraded(p: Project, held: Graded): Graded | null {
  const shown = held.shown && p.clips[held.shown.id];
  if (!shown) return null;
  return {
    ...held,
    shown,
    ids: held.ids.filter((id) => p.clips[id] && !p.tracks[p.clips[id].trackId]?.locked),
  };
}

// ───────────────────────────────────────────────────────────── what is said ──

/** What the panel calls what it changes: `Shot 4`, `Shot 4 and 2 more`. */
export const calledGraded = (name: string, clips: number): string =>
  clips > 1 ? `${closedOff(name)} and ${clips - 1} more` : name;

/** Why what is changed is not to be seen, and what a click does about it. */
export function awayNotice(p: Project, { shown, away }: Graded): string {
  if (!shown || !away) return '';
  if (away === 'time') return 'Not in the picture: go to it';
  if (away === 'off') return 'Not in the picture: the clip is disabled';
  const track = p.tracks[shown.trackId];
  return `Not in the picture: ${calledTrack(p, track)} is hidden`;
}

/** What is said when some of the selected clips cannot be changed. */
export const lockedNotice = (locked: number): string =>
  locked === 1
    ? '1 of them is on a locked track and stays as it is.'
    : `${locked} of them are on locked tracks and stay as they are.`;

/**
 * The line about the look that lies over what is changed, or null when there is none. Clips that are
 * changed together can have different ones, or only some of them one: how many is what there is to know
 * then, since their switch is for all of those.
 */
export function lookLine(clips: readonly Clip[]): string | null {
  const looks = clips.map(lookOf).filter((look) => !!look);
  if (!looks.length) return null;
  const [some, all] = [looks.length, clips.length];
  if (some < all) return `${some} of these ${all} clips ${some === 1 ? 'has' : 'have'} a look.`;
  if (new Set(looks.map((look) => String(look.params.look))).size > 1)
    return `These ${all} clips have different looks.`;
  const on = looks.filter((look) => look.enabled).length;
  if (on && on < all) return `Their look is on for ${on} of ${all} clips.`;
  const name = lookName(String(looks[0].params.look));
  return on ? `${name} lies over this grade.` : `${name} is switched off.`;
}
