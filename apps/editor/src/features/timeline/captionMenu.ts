/** What the menu of a title has that no other clip has. */
import { SPOKEN_STYLES, type Clip, type ID, type Project } from '@tandem/core';
import { currentSession } from '../../session/hooks';
import { captionsBeside, useAllCaptions } from '../../state/allCaptions';
import { cmd } from '../../state/commands';
import { isCaptionTrack } from '../../state/edits';
import { sayDone } from '../../state/sayDone';
import { sharedWords, showWordsIn, SPOKEN_NAMES } from '../../state/spokenWords';
import { toast, type MenuEntry } from '../../ui/core';

/**
 * How the words of a title are shown while they are spoken. As in the inspector it is for all captions
 * while that switch is on and one of them is selected, and the menu says so.
 */
export function wordEntries(p: Project, c: Clip, selection: readonly ID[]): MenuEntry[] {
  const beside = useAllCaptions.getState().on && selection.length < 2 ? captionsBeside(p, c.id) : [];
  const ids = beside.length ? beside : selection;
  const { style } = sharedWords(p, ids);
  return [
    beside.length > 0 && { heading: `All ${beside.length} captions` },
    ...SPOKEN_STYLES.map((way) => ({
      label: SPOKEN_NAMES[way],
      radio: true,
      checked: style === way,
      onSelect: () => {
        const s = currentSession();
        if (!s) return;
        const { done, said } = showWordsIn(s, ids, { style: way });
        if (done) sayDone(s, said);
        else if (said) toast(said, 'info');
      },
    })),
    'separator',
    isCaptionTrack(p.tracks[c.trackId]) && {
      label: 'All captions as a list',
      wide: true,
      onSelect: () => cmd.showCaptions(),
    },
  ];
}
