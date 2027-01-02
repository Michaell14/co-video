/** Why the text field of a title went away from under someone who was typing into it. */
import { closedOff, findClip, MAIN, type ID } from '@tandem/core';
import { currentSession } from '../session/hooks';
import { takenBy } from '../session/news';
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
  const by = takenBy(s.peers.get(), clip)?.user.name;
  const who = by && closedOff(by);
  if (!found) {
    const track = s.store.hiddenClips().some((c) => c.id === clip);
    if (who) return track ? `${who} removed the track of this title.` : `${who} removed this title.`;
    return track ? 'The track of this title was removed.' : 'This title was removed.';
  }
  if (found.seq !== seq) {
    const there = found.seq === MAIN ? 'on the main timeline' : `inside “${timelineName(p, found.seq)}”`;
    return who ? `${who} put this title ${there}.` : `This title is now ${there}.`;
  }
  if (p.seq !== seq) {
    const { following } = useUI.getState();
    const peer = s.peers.get().find(({ clientId }) => clientId === following);
    return peer ? `You followed ${closedOff(peer.user.name)} to another timeline.` : null;
  }
  return p.tracks[found.clip.trackId]?.locked ? LOCKED_TRACK : null;
}
