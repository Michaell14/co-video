/** The beats of a song in the section Audio: how fast it goes, and the menu that puts them right. */
import type { Clip } from '@tandem/core';
import { useProject } from '../../session/hooks';
import { beatEntries } from '../../state/beatCommands';
import { isSong, tempo } from '../../state/beats';
import { cmd } from '../../state/commands';
import { useWork, whyNoWork } from '../../state/working';
import { Button, MenuButton } from '../../ui/core';
import { Row } from './controls';

/** There for clips of one song. A voice has no beats, so there is nothing about them beside it. */
export function BeatsRow({ clips }: { clips: readonly Clip[] }) {
  const p = useProject((now) => now);
  useWork();
  const [first] = clips;
  const file = first.assetId ? p.assets[first.assetId] : undefined;
  if (!file || !isSong(p, first) || clips.some((c) => c.assetId !== file.id)) return null;
  return (
    <Row label="Beats">
      {file.beats ? (
        <>
          <span className="insp__read insp__speech">{tempo(file.beats)}</span>
          <MenuButton className="btn btn--sm" label="Change the beats" items={() => beatEntries(first)}>
            Change…
          </MenuButton>
        </>
      ) : (
        <Button size="sm" off={whyNoWork()} onClick={() => void cmd.markBeats(first.id)}>
          Mark the beats
        </Button>
      )}
    </Row>
  );
}
