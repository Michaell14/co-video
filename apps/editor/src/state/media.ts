/** What the interface says about an asset's file, where more than one place has to say the same. */
import { closedOff, type Asset } from '@tandem/core';
import type { Arrival } from '../session/arriving';
import type { MediaStatus } from '../session/mediaStore';

/**
 * Whether the file of `asset` can be had right now: there is a copy on this device, or the project
 * is shared and the server holds it. An asset whose record is there but whose file is on neither
 * (a project file opened on another device, media that never finished uploading) is offline: the
 * media pool, the timeline and whatever else shows the asset go by this one rule.
 */
export function mediaAvailable(asset: Asset, status: Pick<MediaStatus, 'local'>, shared: boolean): boolean {
  return status.local || (asset.uploaded && shared);
}

/** What is said of a file that somebody else is sending: it is on its way, and nothing is wrong. */
export const arrivalNotice = ({ who, percent }: Arrival, file = 'this'): string =>
  `${closedOff(who)} is uploading ${file}, ${percent}%`;

/**
 * What is said of a file that is nowhere to be had. One that never got to the server is on the
 * device of whoever brought it, and comes when that is here again: `here` are the names of the
 * people in a shared project, this person's own among them. Unless a part of it cannot be read there
 * (`Asset.partUnread`): then it does not come, and anybody with another copy can put that in. One that was on this device and is
 * `unreadable` now, because it was changed or moved while it was being imported or the browser
 * cleared its copy away, is waited for in vain. Whoever may change the project (`mayEdit`) can do
 * something about that.
 */
export function offlineNotice(
  asset: Asset,
  places: string,
  here: readonly string[] | null,
  unreadable = false,
  mayEdit = true,
): string {
  if (unreadable)
    return `Media offline: its file can no longer be read${mayEdit ? '. Relink it in the library' : ''}`;
  const maker = asset.createdBy;
  if (asset.partUnread && !asset.uploaded)
    return `Media offline: part of the file can’t be read ${maker ? `on ${closedOff(maker)}’s computer` : 'where it is'}${mayEdit ? '. Relink it with another copy' : ''}`;
  return here && maker && !asset.uploaded && !here.includes(maker)
    ? `Media offline: waiting for ${closedOff(maker)}’s device to send it`
    : `Media offline: not on ${places}`;
}
