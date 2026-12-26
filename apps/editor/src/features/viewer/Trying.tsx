/** The name of the look that is being tried on, in the corner of the viewer. */
import { Aperture } from 'lucide-react';
import { lookName } from '../../state/looks';
import { useTrial } from '../library/trying';

/** A screen reader has just read the name of the tile, so this is for the eye alone. */
export function Trying() {
  const trial = useTrial();
  if (!trial) return null;
  return (
    <div className="viewer__trying" aria-hidden>
      <Aperture />
      <span>
        {!trial.seen
          ? 'Move the playhead onto the clip to see the look.'
          : trial.look === null
            ? 'Without a look'
            : `Trying ${lookName(trial.look)}`}
      </span>
    </div>
  );
}
