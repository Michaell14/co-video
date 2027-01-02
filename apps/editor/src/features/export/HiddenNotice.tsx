/**
 * What the export dialog says of a film in which something is hidden. An area can lie beside what it is to
 * cover, and nobody but the person who knows what that is can see it: so the film is to be looked through.
 */
import { VenetianMask } from 'lucide-react';
import { useMemo } from 'react';
import { formatTimecode, type Project } from '@tandem/core';
import { hiddenPlaces } from '../../state/hiding';
import { some } from '../../state/works';
import { tip } from '../../ui/core';

/** The most places that can be gone to from here. */
const MOST = 12;

export function HiddenNotice({
  project,
  span,
  onShow,
}: {
  /** The project, seen from its main timeline, and what of it is exported. */
  project: Project;
  span: { in: number; out: number };
  /** Go to a frame of the main timeline. */
  onShow: (frame: number) => void;
}) {
  const places = useMemo(
    () => hiddenPlaces(project).filter(({ from, to }) => to > span.in && from < span.out),
    [project, span.in, span.out],
  );
  if (!places.length) return null;
  return (
    <div className="callout exp__hidden" role="group" aria-label="Hidden areas">
      <VenetianMask />
      <div>
        <b>Something is hidden in {some(places.length, 'clip', 'clips')}.</b>
        <p>
          Look {places.length === 1 ? 'it' : 'them'} through once before you export: a face can come out from
          under what covers it.
        </p>
        <p className="exp__hiddenat">
          {places.slice(0, MOST).map(({ id, from }) => (
            <button
              key={id}
              type="button"
              className="exp__place"
              onClick={() => onShow(Math.max(from, span.in))}
              {...tip('Go there on the timeline')}
            >
              <span className="mono">{formatTimecode(Math.max(from, span.in), project.settings)}</span>
            </button>
          ))}
          {places.length > MOST && <span>and {places.length - MOST} more</span>}
        </p>
      </div>
    </div>
  );
}
