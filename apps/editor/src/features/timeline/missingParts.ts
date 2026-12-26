/**
 * What is known to be missing in a stretch of the timeline, in one list: for whoever is about to play
 * it out for good. A file that is damaged or was cut off still opens, and an export of it goes through;
 * this is what that export will be without, as far as anybody can tell before it is made.
 */
import { audibleTracks, clipEnd, clipLabel, type Clip, type ID, type Project } from '@tandem/core';
import type { TimelineMedia } from './mediaCache';
import type { LossKind } from './pictureLoss';

/** A part of the picture or the sound of one clip that is not there. */
export interface MissingPart {
  part: 'picture' | 'sound';
  /** The clip on the timeline, and the name it goes by there. */
  clipId: ID;
  name: string;
  /** The file that is without it: for a compound clip one inside, else the clip's own. Null for a sound inside. */
  assetId: ID | null;
  file: string | null;
  /**
   * The frames of the timeline that are without it, within the stretch that was asked about. Of sound
   * that did not decode it can be unknown where it begins (`from` is null: somewhere in the clip) and
   * where it is back (`to` is null).
   */
  from: number | null;
  to: number | null;
  /** A part of the clip with more behind it, everything from some place on, or all of it. */
  lost: LossKind;
  /** It is not in the file, which was cut off. Else the file is damaged there. */
  cut: boolean;
  /** What the decoder said, or nothing. */
  cause: string;
}

/** What `TimelineMedia` knows of clips. */
type Known = Pick<TimelineMedia, 'pictureLost' | 'soundLost'>;

/**
 * Everything the frames `[from, to)` of the timeline that `project` shows are known to be without, in
 * the order of the timeline. That is what the file of a clip in there does not hold, although it is
 * here and opens: a damaged stretch that the preview has come upon, and the end of a file that was cut
 * off. Clips that are switched off, or whose track is not shown or not heard, are not in it.
 *
 * What cannot be opened at all, being offline or in a format this page has no decoder for, is not in
 * it either: `checkExportMedia` finds that.
 */
export function missingParts(project: Project, known: Known, from = 0, to = Infinity): MissingPart[] {
  const audible = audibleTracks(project);
  const parts: MissingPart[] = [];
  const add = (clip: Clip, found: Omit<MissingPart, 'clipId' | 'name' | 'file'>): void => {
    // Where it is not known where a stretch lies, it is somewhere in the clip.
    if ((found.from ?? clip.start) >= to || (found.to ?? clipEnd(clip)) <= from) return;
    parts.push({
      ...found,
      clipId: clip.id,
      name: clipLabel(project, clip),
      file: (found.assetId && project.assets[found.assetId]?.name) || null,
      from: found.from === null ? null : Math.max(from, found.from),
      to: found.to === null ? null : Math.min(to, found.to),
    });
  };
  for (const clip of Object.values(project.clips)) {
    if (!clip.enabled || clip.start >= to || clipEnd(clip) <= from) continue;
    if (clip.type === 'video' && project.tracks[clip.trackId]?.hidden === false)
      for (const gap of known.pictureLost(clip, project))
        add(clip, {
          part: 'picture',
          assetId: gap.assetId,
          from: gap.from,
          to: gap.to,
          lost: gap.lost,
          cut: gap.cut,
          cause: gap.cause,
        });
    if (clip.type === 'audio' && !clip.audioMuted && audible.has(clip.trackId))
      for (const gap of known.soundLost(clip, project))
        add(clip, {
          part: 'sound',
          assetId: clip.assetId,
          from: gap.frame,
          // From where a decoder stopped nothing follows, to the end of the clip.
          to: gap.to ?? (gap.lost === 'stretch' ? null : clipEnd(clip)),
          lost: gap.lost,
          cut: !!gap.cut,
          cause: gap.cause,
        });
  }
  const begins = (p: MissingPart): number => p.from ?? project.clips[p.clipId].start;
  return parts.sort((a, b) => begins(a) - begins(b) || (a.part < b.part ? -1 : a.part > b.part ? 1 : 0));
}
