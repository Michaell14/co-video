/**
 * What the viewer says when the picture under the playhead is black for want of its file, or is
 * not whole because there are more compound clips in it than one frame may hold.
 */
import {
  clipLabel,
  resolveFrame,
  type Asset,
  type ClipLayer,
  type FrameDesc,
  type Project,
} from '@tandem/core';
import { decoderGap, type DecoderGap } from '@tandem/engine';
import { inside } from '../collab/place';
import { undecodable } from '../library/fault';

/**
 * Why a file has no picture to give: it is on neither this device nor the server, or this page
 * cannot decode it.
 */
export type PictureFault = 'offline' | 'undecodable';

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

/** Both of them for the picture at `frame`. See `missingPictureAt` for the first. */
export function pictureGapsAt(
  project: Project,
  frame: number,
  faultOf: (asset: Asset) => PictureFault | null,
): PictureGaps {
  const desc = resolveFrame(project, frame);
  return { missing: missingIn(project, desc, faultOf, null), partial: !!desc.partial };
}

/**
 * The topmost clip on screen at `frame` whose picture cannot be shown, if there is one. `faultOf`
 * says what is wrong with a file, or null for one that is fine or still on its way. Both clips of
 * a transition are on screen, the incoming one on top. A clip whose file is no longer listed in
 * the project at all is offline under the name it took from that file. A compound clip has no
 * file of its own: what it shows at that frame is looked through in its place.
 */
export function missingPictureAt(
  project: Project,
  frame: number,
  faultOf: (asset: Asset) => PictureFault | null,
): MissingPicture | null {
  return pictureGapsAt(project, frame, faultOf).missing;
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
  missing: Pick<MissingPicture, 'name' | 'why'>,
  gap: DecoderGap | null = decoderGap('video'),
): string =>
  missing.why === 'offline' ? `Media offline: ${missing.name}` : undecodable(missing.name, 'video', gap);

/** What is added to that line for a file inside a compound clip: which one it is in. */
export const pictureWithin = (missing: Pick<MissingPicture, 'within'>): string => inside(missing.within);

/** The line for a picture that is not whole. An export leaves the same clips out. */
export const PARTIAL_NOTICE =
  'Too many compound clips on this frame: some are not drawn. Disable or delete a few.';
