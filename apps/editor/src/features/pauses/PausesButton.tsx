/** The way from clips in the inspector to the pauses in what is said in them. */
import type { ID } from '@tandem/core';
import { useProject } from '../../session/hooks';
import { cmd } from '../../state/commands';
import { soundsOf, whyNoPauses } from '../../state/hearCommands';
import { Button } from '../../ui/core';

export function PausesButton({ ids }: { ids: readonly ID[] }) {
  const p = useProject((now) => now);
  return (
    <div className="insp__acts">
      <Button
        size="sm"
        off={whyNoPauses(p, ids)}
        onClick={() => cmd.removePauses({ clips: soundsOf(p, ids) })}
      >
        Remove pauses…
      </Button>
    </div>
  );
}
