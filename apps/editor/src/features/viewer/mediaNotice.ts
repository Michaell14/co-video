/**
 * What the viewer says when the picture under the playhead is black for want of its file, or is
 * not whole because there are more compound clips in it than one frame may hold.
 */
import {
  clipLabel,
  pictureFrame,
  resolveFrame,
  type Asset,
  type ClipLayer,
  type FrameDesc,
  type Project,
} from '@tandem/core';
import { decoderGap, type DecoderGap } from '@tandem/engine';
import type { Arrival } from '../../session/arriving';
import { arrivalNotice } from '../../state/media';
import { inside } from '../collab/place';
import { undecodable } from '../library/fault';

/**
 * Why a file has no picture to give: it is on neither this device nor the server, it was on this
 * device and can no longer be read, this page cannot decode it, or somebody else is sending it at
 * this moment.
 */
export type PictureFault = 'offline' | 'unreadable' | 'undecodable' | Arrival;

export interface MissingPicture {
  /** What the file is called. */
  name: string;
  why: PictureFault;
  /**
   * The compound clip it is in, by the name that clip has on the timeline that is open: the one a
   * person finds under the playhead and opens to get to the file. Null for a clip that lies on
   * that timeline itself.
   */
  within: string | null;
}

/** What is not in the picture under the playhead although it is on the timeline. */
export interface PictureGaps {
  missing: MissingPicture | null;
  /** Whether some of its compound clips draw nothing, for want of room in one frame (`FRAME_LIMIT`). */
  partial: boolean;
}

/**
 * What is not in the picture at `frame`: the topmost clip on screen whose picture cannot be shown,
 * if there is one, and whether the picture is whole. `faultOf` says what is wrong with a file, or
 * null for one that is fine or still on its way. Both clips of a transition are on screen, the
 * incoming one on top. A clip whose file is no longer listed in the project at all is offline under
 * the name it took from that file. A compound clip has no file of its own: what it shows at that
 * frame is looked through in its place.
 */
export function pictureGapsAt(
  project: Project,
  frame: number,
  faultOf: (asset: Asset) => PictureFault | null,
): PictureGaps {
  const desc = resolveFrame(project, pictureFrame(project, frame));
  return { missing: missingIn(project, desc, faultOf, null), partial: !!desc.partial };
}

function missingIn(
  project: Project,
  { layers }: FrameDesc,
  faultOf: (asset: Asset) => PictureFault | null,
  within: string | null,
): MissingPicture | null {
  for (let i = layers.length - 1; i >= 0; i--) {
    const l = layers[i];
    for (const layer of l.kind === 'clip' ? [l.layer] : [l.b, l.a]) {
      if (!layer) continue;
      const missing = layer.inner
        ? missingIn(project, layer.inner, faultOf, within ?? clipLabel(project, layer.clip))
        : missingFrom(project, layer, faultOf, within);
      if (missing) return missing;
    }
  }
  return null;
}

/** What is wrong with the file of one clip, if it has one and something is. */
function missingFrom(
  project: Project,
  { clip }: ClipLayer,
  faultOf: (asset: Asset) => PictureFault | null,
  within: string | null,
): MissingPicture | null {
  if (!clip.assetId || (clip.type !== 'video' && clip.type !== 'image')) return null;
  const asset = project.assets[clip.assetId];
  if (!asset) return { name: clip.name, why: 'offline', within };
  const why = faultOf(asset);
  return why && { name: asset.name, why, within };
}

/**
 * The one line that says it. A picture that cannot be decoded is not put down to its file when
 * the page has no video decoder at all (`gap`): the words are those the pool and the inspector use.
 */
export const pictureNotice = (
  missing: Pick<MissingPicture, 'name' | 'why'> & Partial<Pick<MissingPicture, 'within'>>,
  gap: DecoderGap | null = decoderGap('video'),
): string => {
  // How far a file has got comes last, after the compound clip it is in.
  if (typeof missing.why === 'object')
    return arrivalNotice(missing.why, `${missing.name}${inside(missing.within)}`);
  return missing.why === 'undecodable'
    ? undecodable(missing.name, 'video', gap)
    : `Media offline: ${missing.name}${missing.why === 'unreadable' ? ' can no longer be read' : ''}`;
};

/** What is added to that line for a file inside a compound clip: which one it is in. */
export const pictureWithin = (missing: Pick<MissingPicture, 'within'>): string => inside(missing.within);

/** The line for a picture that is not whole. An export leaves the same clips out. */
export const PARTIAL_NOTICE =
  'Too many compound clips on this frame: some are not drawn. Disable or delete a few.';
