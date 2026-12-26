import { useSyncExternalStore } from 'react';
import { TriangleAlert } from 'lucide-react';
import { clipLabel, formatTimecode, type Clip, type ID, type Project } from '@tandem/core';
import { useSession } from '../../session/hooks';
import { cmd } from '../../state/commands';
import { useLiveSelect } from './live';
import { BETTER_COPY, incompleteBoth, lossInside, pictureLossNotice } from '../library/fault';
import { clipName } from '../timeline/describe';
import type { TimelineMedia } from '../timeline/mediaCache';
import { gravestGap, type LossKind } from '../timeline/pictureLoss';

/** The most places that are named one by one: a file can be damaged all over. */
const MOST_PLACES = 4;
/** And the most clips, of a selection of many. */
const MOST_CLIPS = 3;

/**
 * The clips of the selected shots whose picture and whose sound both end where their file was cut off:
 * one sentence, beside the picture, does for the two.
 */
export function endTogether(media: TimelineMedia, clips: readonly Clip[], p: Project): ReadonlySet<ID> {
  const cut = (gaps: readonly { lost: LossKind; cut?: boolean }[]): boolean =>
    gaps.some((gap) => gap.cut && gap.lost === 'rest');
  const pictures = new Map<ID, Clip>();
  for (const c of clips)
    if (c.type === 'video' && c.linkId !== null && cut(media.pictureLost(c, p))) pictures.set(c.linkId, c);
  const both = new Set<ID>();
  for (const c of clips) {
    const picture = c.linkId === null || c.type !== 'audio' ? undefined : pictures.get(c.linkId);
    if (picture && picture.assetId === c.assetId && cut(media.soundLost(c, p)))
      both.add(picture.id).add(c.id);
  }
  return both;
}

/**
 * What the selected clips are without of their picture, in a sentence for each of them, with where on
 * the timeline that is and what the decoder said, and what can be done about it. The mark on the
 * timeline says the same in two words. Of a compound clip it is said of the file inside.
 */
export function PictureTrouble({ clips }: { clips: Clip[] }) {
  const session = useSession();
  useSyncExternalStore(session.thumbs.subscribeFaults, session.thumbs.getFaultsVersion);
  // Asked as a word, the panel is drawn again when the places change and not with every edit.
  useLiveSelect((p) =>
    clips
      .flatMap((c) => session.thumbs.pictureLost(c, p).map(({ from, to, cut }) => `${from}-${to}${cut}`))
      .join(' '),
  );
  const project = session.effectiveProject();
  const { settings } = project;
  const lost = clips.flatMap((clip) => {
    const gaps = session.thumbs.pictureLost(clip, project);
    const worst = gravestGap(gaps);
    return worst ? [{ clip, gaps, worst }] : [];
  });
  // Of sound that is cut off the clip says so itself, and what to do about it is said here.
  const cutSound = clips.some((clip) => session.thumbs.soundLost(clip, project).some((gap) => gap.cut));
  if (!lost.length && !cutSound) return null;
  const several = clips.filter((c) => c.type === 'video').length > 1;
  const both = endTogether(session.thumbs, clips, project);
  return (
    <>
      {lost.slice(0, MOST_CLIPS).map(({ clip, gaps, worst }) => {
        const file = project.assets[worst.assetId]?.name ?? '';
        const name = clip.seqId != null ? clipLabel(project, clip) : clipName(clip);
        const more = gaps.length - MOST_PLACES;
        return (
          <p key={clip.id} className="insp__trouble" data-picture-lost={worst.lost}>
            <TriangleAlert />
            <span>
              {clip.seqId != null
                ? lossInside('picture', file, worst.cut)
                : both.has(clip.id)
                  ? incompleteBoth(several ? name : null)
                  : pictureLossNotice(worst.lost, several ? name : null, worst.cut)}
              <span className="insp__cause">
                At{' '}
                {gaps.slice(0, MOST_PLACES).map(({ from }, i) => {
                  const timecode = formatTimecode(from, settings);
                  return (
                    <span key={from}>
                      {i > 0 && ', '}
                      <button
                        type="button"
                        className="insp__linkbtn mono"
                        aria-label={`Move the playhead to ${timecode}`}
                        onClick={() => cmd.seek(from)}
                      >
                        {timecode}
                      </button>
                    </span>
                  );
                })}
                {more > 0 && ` and ${more} more`}
              </span>
              {worst.cause && (
                <span className="insp__cause">
                  Cause: <span className="mono">{worst.cause}</span>
                </span>
              )}
            </span>
          </p>
        );
      })}
      {lost.length > MOST_CLIPS && (
        <p className="insp__better">And so are {lost.length - MOST_CLIPS} more of the selected clips.</p>
      )}
      {session.canEdit && <p className="insp__better">{BETTER_COPY}</p>}
    </>
  );
}
