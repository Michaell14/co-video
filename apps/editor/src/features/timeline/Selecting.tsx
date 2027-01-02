/**
 * Selecting several clips with a finger (`state/selecting.ts`): how many there are, and the way out of it.
 * It stands in the row over the timeline in the place of the zoom, for which there are two fingers, so
 * that nothing on the lanes moves when it comes or goes.
 */
import { useEffect } from 'react';
import { useProject } from '../../session/hooks';
import { doneSelecting, isSelecting, selectSeveral } from '../../state/selecting';
import { useUI } from '../../state/ui';
import { Button, type MenuEntry } from '../../ui/core';

/** The menu of a clip that a finger has asked for: with the way to select more of them on top. */
export const touchedMenu = (items: MenuEntry[]): MenuEntry[] =>
  !items.length || isSelecting() ? items : [{ label: 'Select several', onSelect: selectSeveral }, ...items];

export function Selecting() {
  const selection = useUI((s) => s.selection);
  // What somebody else has taken away meanwhile does not count.
  const count = useProject((p) => selection.filter((id) => p.clips[id]).length);
  // Nor is there anything to add to once the last one has gone, by an undo or because somebody took it.
  useEffect(() => {
    if (!count) doneSelecting();
  }, [count]);
  if (!count) return null;
  return (
    <div className="tl__several" role="group" aria-label="Select several clips">
      <span aria-live="polite">{count === 1 ? '1 clip selected' : `${count} clips selected`}</span>
      <Button size="sm" className="hit" onClick={doneSelecting}>
        Done
      </Button>
    </div>
  );
}
