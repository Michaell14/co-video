/**
 * Rows of the inspector that can be asked for by name: the palette finds "volume" and "crop", and
 * the panel then opens at that row with the keyboard in it. Nothing about the film changes by that.
 */
import {
  canSteady,
  clipAt,
  linkedIds,
  lookOf,
  pictureFrame,
  tracksOf,
  type Clip,
  type ID,
  type Project,
} from '@tandem/core';
import { hasCurve } from '../features/inspector/curve';
import { goesAlong } from './followFrame';
import { hiddenAreas } from './hiding';
import { hasPicture, isFilm, lookTargets } from './looks';

interface Row {
  /** The section of the inspector it is in, by the id that section folds under. */
  section: string;
  /** Whether the inspector has this row for a clip. */
  has: (c: Clip) => boolean;
  /** What is said when there is no clip to show it for. */
  without: string;
  /** The inspector has it only where every selected clip does, so the others are left out. */
  shared?: true;
}

const placed = (c: Clip): boolean => hasPicture(c) && c.type !== 'adjustment';
const isTitle = (c: Clip): boolean => c.type === 'text' && !!c.text;

/** The rows by the property they show, which is also what the panel marks them with (`data-row`). */
export const ROWS = {
  font: { section: 'text', has: isTitle, without: 'Select a title or a caption to change its letters.' },
  words: {
    section: 'text',
    has: isTitle,
    without: 'Select a title or a caption to choose how its words are shown.',
  },
  arrange: {
    section: 'arrange',
    has: isFilm,
    without: 'Select videos or pictures to arrange them on one screen.',
  },
  slow: { section: 'arrange', has: isFilm, without: 'Select a video or a picture to let it move slowly.' },
  scaleX: {
    section: 'transform',
    has: placed,
    without: 'Select a clip with a picture to change its size.',
  },
  x: {
    section: 'transform',
    has: placed,
    without: 'Select a clip with a picture to move it in the frame.',
  },
  follow: {
    section: 'transform',
    has: goesAlong,
    without: 'Select the title or the picture that is to go along.',
    shared: true,
  },
  steady: {
    section: 'transform',
    has: (c) => canSteady(c) || (c.type === 'video' && !!c.seqId),
    without: 'Select a video to take the shaking out of it.',
  },
  flip: { section: 'transform', has: placed, without: 'Select a clip with a picture to flip it.' },
  rotation: { section: 'transform', has: placed, without: 'Select a clip with a picture to rotate it.' },
  opacity: {
    section: 'composite',
    has: hasPicture,
    without: 'Select a clip with a picture to change its opacity.',
  },
  blend: {
    section: 'composite',
    has: placed,
    without: 'Select a clip with a picture to blend it with what is below.',
  },
  mask: { section: 'mask', has: hasPicture, without: 'Select a clip with a picture to mask it.' },
  hidden: {
    section: 'hidden',
    has: (c) => hiddenAreas(c).length > 0,
    without: 'Hide an area of a clip first.',
    shared: true,
  },
  'fx:look:amount': {
    section: 'look',
    has: (c) => !!lookOf(c),
    without: 'Select a clip that has a look to change how strong it is.',
    shared: true,
  },
  cropL: { section: 'crop', has: isFilm, without: 'Select a video or a picture to crop it.' },
  speed: {
    section: 'speed',
    has: (c) => (c.type === 'video' || c.type === 'audio') && !c.freeze,
    without: 'Select a video or a sound to change its speed.',
  },
  curve: {
    section: 'curve',
    has: hasCurve,
    without: 'Select a clip that has two keyframes, to shape the way from one to the other.',
  },
  volume: {
    section: 'audio',
    has: (c) => c.type === 'audio',
    without: 'Select a clip with sound to change its volume.',
  },
} satisfies Record<string, Row>;

export type RowName = keyof typeof ROWS;

/** Where a row was found: the clips to have selected for it, or why there is none. */
export type RowTargets = { select: ID[] } | { locked: boolean };

/**
 * The clips to show a row for: the selection, where one of its clips has it, with the linked sound
 * of its clips when it is the volume that is meant. With nothing selected it is what a look would go
 * on with the playhead at `frame`, or its linked sound; for the letters the title that is on top there;
 * and for the volume of a film that is silent, the one sound that is heard there, where it is one.
 */
export function rowTargets(p: Project, row: RowName, selection: readonly ID[], frame: number): RowTargets {
  const { has, shared }: Row = ROWS[row];
  const withSound = (ids: readonly ID[]): ID[] => {
    if (row !== 'volume' || ids.some((id) => has(p.clips[id]))) return [...ids];
    const sounds = ids.flatMap((id) => linkedIds(p, id)).filter((id) => has(p.clips[id]));
    return [...new Set([...ids, ...sounds])];
  };
  const chosen = withSound(selection.filter((id) => p.clips[id]));
  const having = chosen.filter((id) => has(p.clips[id]));
  if (chosen.length) return having.length ? { select: shared ? having : chosen } : { locked: false };
  if (has === isTitle) return titleAt(p, frame);
  const { clips, locked } = lookTargets(p, [], frame);
  const found = withSound(clips);
  if (found.some((id) => has(p.clips[id]))) return { select: found };
  if (row === 'volume') {
    const at = pictureFrame(p, frame);
    const heard = tracksOf(p)
      .audio.filter((t) => !t.muted)
      .map((t) => ({ track: t, clip: clipAt(p, t.id, at) }))
      .filter(({ clip }) => clip?.enabled);
    if (heard.length === 1 && !heard[0].track.locked) return { select: [heard[0].clip!.id] };
    return { locked: heard.length === 1 };
  }
  return { locked };
}

/** The title that is seen on top at `frame`, of the tracks that can be worked on. */
function titleAt(p: Project, frame: number): RowTargets {
  const at = pictureFrame(p, frame);
  const there = tracksOf(p)
    .video.filter((t) => !t.hidden)
    .flatMap((track) => {
      const clip = clipAt(p, track.id, at);
      return clip?.enabled && isTitle(clip) ? [{ track, clip }] : [];
    });
  const top = there.findLast(({ track }) => !track.locked);
  return top ? { select: [top.clip.id] } : { locked: there.length > 0 };
}
