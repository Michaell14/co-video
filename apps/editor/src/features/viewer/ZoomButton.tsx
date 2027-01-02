/** The button over the picture that zooms in on a place, and back out where it is zoomed in. */
import { ZoomIn, ZoomOut } from 'lucide-react';
import { useProject, useSessionMeta, useThrottledFrame } from '../../session/hooks';
import { useTapping } from '../../state/captionBar';
import { pressZoom } from '../../state/seeCommands';
import type { Session } from '../../session/session';
import { useUI } from '../../state/ui';
import { useZoomFrame, zoomNow } from '../../state/zoomFrame';
import { offProps, offTip, tip, type MenuEntry } from '../../ui/core';

/** The same whichever of the two it does next: the tip can be up while that changes. */
const HINT = 'At the playhead: zooms in on a place in the picture, and back out again.';

/** What the button does, for the menu that holds it where the bar has no room. */
export function zoomEntry(session: Session): MenuEntry {
  const { selection } = useUI.getState();
  const frame = Math.floor(session.player?.getFrame() ?? 0);
  const { next, why } = zoomNow(session.store.get(), selection, frame, session.getMeta());
  const open = useZoomFrame.getState().open !== null;
  return {
    label: next === 'back' && !open ? 'Zoom back' : 'Zoom',
    checked: open || undefined,
    off: open ? null : why,
    onSelect: pressZoom,
  };
}

export function ZoomButton({ goes, words }: { goes: number; words: number }) {
  const frame = useThrottledFrame(8);
  const selection = useUI((s) => s.selection);
  const who = useSessionMeta();
  const open = useZoomFrame((z) => z.open !== null);
  const project = useProject((p) => p);
  // While captions are tapped the button says so.
  useTapping();
  const { next, why } = zoomNow(project, selection, frame, who);
  const off = open ? null : why;
  const back = next === 'back' && !open;
  return (
    <button
      type="button"
      className="btn btn--ghost btn--sm zoombtn"
      data-goes={goes}
      data-zoom
      aria-pressed={back ? undefined : open}
      aria-description={HINT}
      onClick={pressZoom}
      {...(off
        ? { ...tip(offTip('Zoom', off), undefined, 'top', { why: true }), ...offProps(off) }
        : tip(HINT, undefined, 'top'))}
    >
      {back ? <ZoomOut /> : <ZoomIn />}
      <span className="zoombtn__words" data-words={words}>
        {/* As wide whichever of the two it says: nothing in the bar moves with the playhead. */}
        <span>{back ? 'Zoom back' : 'Zoom'}</span>
        <span aria-hidden>Zoom back</span>
      </span>
    </button>
  );
}
