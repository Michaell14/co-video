import { useLostClips, useSession, useSessionMeta } from '../../session/hooks';
import { commit } from '../../state/props';
import { Button } from '../../ui/core';
import { discardEdits, restoreEdits } from './lostClipEdits';

/**
 * Says so when the project holds clips that no track shows (see `lostClipEdits`), and offers to put
 * them on a track again or to remove them. Only to people who can do either.
 */
export function LostClips() {
  const session = useSession();
  // Access can change while the project is open, and the notice comes and goes with it.
  useSessionMeta();
  const lost = useLostClips();
  if (!lost.length || !session.canEdit) return null;
  // What is done is done to the clips as they are by then, not as they were when last looked at.
  const restore = () => commit(restoreEdits(session.store.get(), session.store.hiddenClips()));
  const discard = () => commit(discardEdits(session.store.hiddenClips()));
  return (
    <div className="tl__lost" role="status">
      <span>
        {lost.length === 1 ? 'A clip has lost its track.' : `${lost.length} clips have lost their track.`}
      </span>
      <Button size="sm" onClick={restore}>
        Restore to a new track
      </Button>
      <Button size="sm" variant="ghost" onClick={discard}>
        Discard
      </Button>
    </div>
  );
}
