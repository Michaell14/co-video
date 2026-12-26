/**
 * The one transition there is for sounds, in the library beside those for pictures. It is not one of
 * `TRANSITIONS`: it has no picture to show itself on and no settings, and goes on other clips.
 */
import { tip } from '../../ui/core';
import { find } from '../search/find';

const NAME = 'Crossfade';
const ABOUT = 'Fades one sound into the next with no dip. Drag onto a cut between two sounds.';

/** Whether the tile is among what somebody looks for. It is found by the words of its command. */
export const findsCrossfade = (query: string): boolean =>
  find([NAME], query, (name) => ({
    key: 'tr:crossfade',
    name,
    description: ABOUT,
    under: ['tr:*', 'cmd:crossfade'],
  })).length > 0;

/** `drag` is what makes it a tile of the library: it can be dragged and pressed. */
export function CrossfadeTile({ drag }: { drag: React.ButtonHTMLAttributes<HTMLButtonElement> }) {
  return (
    <button className="fx" {...tip(ABOUT)} {...drag}>
      <svg className="fx__thumb fx__curves" viewBox="0 0 96 54" aria-hidden="true">
        <path d="M0 40C16 14 32 10 48 10H96V54H0Z" />
        <path d="M0 10H48C64 10 80 14 96 40V54H0Z" />
        <path d="M14 42C36 23 56 12 82 12" />
        <path d="M14 12C40 12 60 23 82 42" />
      </svg>
      <span>{NAME}</span>
    </button>
  );
}
