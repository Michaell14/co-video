/** The switch "All 124 captions" in the panel of one caption, and what says which sections it is for. */
import type { ReactNode } from 'react';
import { TableOfContents } from 'lucide-react';
import type { Clip } from '@tandem/core';
import { captionsBeside, useAllCaptions } from '../../state/allCaptions';
import { cmd } from '../../state/commands';
import { IconButton, Labelled, LabelText, Switch } from '../../ui/core';
import { isPhone } from '../share/device';
import { useLiveList } from './live';

export interface Along {
  /** The clips that a setting which goes along is for, the selected ones first. */
  clips: Clip[];
  /** How many captions the switch is about. Without a switch it is 0. */
  count: number;
}

/** The selected clips, and the captions beside them if one caption is selected and the switch is on. */
export function useAlong(selected: Clip[]): Along {
  const on = useAllCaptions((s) => s.on);
  const one = selected.length === 1 ? selected[0].id : null;
  const all = useLiveList((p) => (one ? captionsBeside(p, one).map((id) => p.clips[id]) : []));
  return { clips: on && all.length ? all : selected, count: all.length };
}

const named = (count: number): string => `All ${count} captions`;

export function AllCaptionsSwitch({ count }: { count: number }) {
  const on = useAllCaptions((s) => s.on);
  return (
    <Labelled className="insp__all">
      <LabelText>{named(count)}</LabelText>
      {!isPhone() && (
        <IconButton label="Show all captions as a list" onClick={() => cmd.showCaptions()}>
          <TableOfContents />
        </IconButton>
      )}
      <Switch
        checked={on}
        onChange={(next) => useAllCaptions.setState({ on: next })}
        hint="Letters, colours, box and place change in all of them. The words and the time are those of this one."
      />
    </Labelled>
  );
}

/** The name of a section, with what it is for where that is more than the one caption that is selected. */
export function sectionFor({ clips, count }: Along, name: string): ReactNode {
  if (!count || clips.length < 2) return name;
  return (
    <>
      {name} <span className="insp__of">{named(count).toLowerCase()}</span>
    </>
  );
}
