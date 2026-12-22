/** Why the text field of a title went away from under someone who was typing into it. */
import { findClip, MAIN, type ID } from '@tandem/core';
import { currentSession } from '../session/hooks';
import { refusalNotice } from './access';
import { LOCKED_TRACK } from './commands';
import { timelineName } from './sequences';
import { useUI } from './ui';

/**
 * What to say of the title `clip`, which was being typed into while the timeline `seq` was open:
 * asked once the field has gone, of the project as it is by then. Null when nothing happened to the
 * title, or what did has been said (its compound clip was removed: see `followSequences`).
 */
export function whyTitleWent(clip: ID, seq: ID): string | null {
  const s = currentSession();
  if (!s) return null;
  if (!s.canEdit) return refusalNotice(s.getMeta());
  const p = s.store.get();
  if (seq !== MAIN && !Object.hasOwn(p.sequences, seq)) return null;
  const found = findClip(p, clip);
  if (!found) {
    return s.store.hiddenClips().some((c) => c.id === clip)
      ? 'The track of this title was removed.'
      : 'This title was removed.';
  }
  if (found.seq !== seq) {
    return found.seq === MAIN
      ? 'This title is now on the main timeline.'
      : `This title is now inside “${timelineName(p, found.seq)}”.`;
  }
  if (p.seq !== seq) {
    const { following } = useUI.getState();
    const peer = s.peers.get().find(({ clientId }) => clientId === following);
    return peer ? `You followed ${peer.user.name} to another timeline.` : null;
  }
  return p.tracks[found.clip.trackId]?.locked ? LOCKED_TRACK : null;
}
