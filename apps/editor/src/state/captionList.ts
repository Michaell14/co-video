/** Which captions the list in the right-hand column shows, and whether there is anything for it to show. */
import { create } from 'zustand';
import { clipsOnTrack, displayTracks, type Clip, type ID, type Project, type Track } from '@tandem/core';
import { isPhone } from '../features/share/device';
import { isCaptionTrack } from './edits';
import type { Workspace } from './ui';

/** The track whose captions are listed, once somebody has chosen one or selected a caption of it. */
export const useCaptionList = create<{ track: ID | null }>(() => ({ track: null }));

/** The captions of a track, in the order they are read in. */
export const captionsOf = (p: Project, track: ID): Clip[] => clipsOnTrack(p, track).filter((c) => c.text);

/** The tracks of the open timeline that have captions, as they stand in it from the top. */
export const captionTracks = (p: Project): Track[] =>
  displayTracks(p).filter((t) => isCaptionTrack(t) && clipsOnTrack(p, t.id).some((c) => c.text));

/**
 * Whether the list of captions can be opened: only where films are cut, as the other two workspaces have
 * panels of their own, and only while the open timeline has captions. On a phone there is no room for a
 * list, a picture and the keyboard that types into it.
 */
export const listsCaptions = (p: Project, workspace: Workspace): boolean =>
  workspace === 'edit' && !isPhone() && captionTracks(p).length > 0;
