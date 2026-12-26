/** A crossfade on the timeline: a bar over the cut between two sounds, with the two curves it goes by. */
import type { ProjectSettings } from '@tandem/core';
import { crossfadeTip, type CrossfadeState } from '../../state/crossfades';
import { tip } from '../../ui/core';
import './crossfade.css';

/** From this width on, in CSS pixels, there is room to tell the two curves apart. */
const CURVES_MIN_W = 24;

interface CrossfadeBarProps {
  heard: CrossfadeState;
  ppf: number;
  /** The least it is drawn at, so that it can be taken hold of. */
  grip: number;
  selected: boolean;
  settings: ProjectSettings;
}

/**
 * The bar covers the frames that were asked for, as the bar of a picture's transition does, and its
 * edge is where the pointer takes it. The frames in which nothing goes over are hatched: the files
 * have no more sound there, or no clip touches this one. The curves run over what is left, as the two sounds
 * do: one down, one up. Between the two halves of one take nothing goes over, and there are none.
 */
export function CrossfadeBar({ heard, ppf, grip, selected, settings }: CrossfadeBarProps) {
  const { state, before, after, wanted } = heard;
  const said = crossfadeTip(heard, settings);
  const alone = state === 'alone';
  const width = Math.max(grip, (wanted.before + wanted.after) * ppf);
  const left = alone ? 0 : wanted.before - before;
  const right = alone ? wanted.after : wanted.after - after;
  const over = alone ? 0 : (before + after) * ppf;
  return (
    <div
      className="clip__trans clip__trans--in"
      data-handle="trans-in"
      data-sound={state}
      data-selected={selected}
      style={{ left: -wanted.before * ppf, width }}
      {...(said ? tip(said) : {})}
    >
      {left > 0 && <b style={{ left: 0, width: left * ppf }} />}
      {right > 0 && <b style={{ right: 0, width: right * ppf }} />}
      {over >= CURVES_MIN_W && state !== 'through' && (
        <svg
          className="clip__curves"
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          aria-hidden="true"
          style={{ left: left * ppf, width: over }}
        >
          <path d="M0 100C33.300 47.600 66.700 0 100 0" />
          <path d="M0 0C33.300 0 66.700 47.600 100 100" />
        </svg>
      )}
      <i data-trans-edge />
    </div>
  );
}
