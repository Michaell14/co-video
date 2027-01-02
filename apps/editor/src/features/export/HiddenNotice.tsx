/**
 * What the export dialog says of a film in which something is hidden. An area can lie beside what it is to
 * cover, and nobody but the person who knows what that is can see it: so the film is to be looked through.
 */
import { VenetianMask } from 'lucide-react';
import { useMemo } from 'react';
import { formatTimecode, type Project } from '@tandem/core';
import { barePlaces, hiddenPlaces, unsurePlaces } from '../../state/hiding';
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
  // Where the area went by guess, or no longer went along.
  const unsure = useMemo(
    () =>
      unsurePlaces(project)
        .filter(({ from, to }) => to > span.in && from < span.out)
        .map(({ from }) => Math.max(from, span.in)),
    [project, span.in, span.out],
  );
  // The same recording once more, with nothing over it.
  const bare = useMemo(
    () =>
      barePlaces(project)
        .filter(({ from, to }) => to > span.in && from < span.out)
        .map(({ from }) => Math.max(from, span.in)),
    [project, span.in, span.out],
  );
  if (!places.length && !bare.length) return null;
  return (
    <div className="callout exp__hidden" role="group" aria-label="Hidden areas">
      <VenetianMask />
      <div>
        <b>
          {places.length
            ? `Something is hidden in ${some(places.length, 'clip', 'clips')}.`
            : 'Something is hidden in this project.'}
        </b>
        {unsure.length > 0 && (
          <>
            <p>
              <b>Look here first.</b> What is hidden was out of sight or lost there, and the area may lie
              beside it.
            </p>
            <Places project={project} frames={[...new Set(unsure)]} onShow={onShow} />
          </>
        )}
        {bare.length > 0 && (
          <>
            <p>
              {some(bare.length, 'more clip shows', 'more clips show')} the same recording with nothing
              hidden. Look whether it is to be seen there.
            </p>
            <Places project={project} frames={bare} onShow={onShow} />
          </>
        )}
        {places.length > 0 && (
          <>
            <p>
              Look {places.length === 1 ? 'it' : 'them'} through once before you export: a face can come out
              from under what covers it.
            </p>
            <Places
              project={project}
              frames={places.map(({ from }) => Math.max(from, span.in))}
              onShow={onShow}
            />
          </>
        )}
      </div>
    </div>
  );
}

function Places({
  project,
  frames,
  onShow,
}: {
  project: Project;
  frames: readonly number[];
  onShow: (frame: number) => void;
}) {
  return (
    <p className="exp__hiddenat">
      {frames.slice(0, MOST).map((frame, i) => (
        <button
          key={i}
          type="button"
          className="exp__place"
          onClick={() => onShow(frame)}
          {...tip('Go there on the timeline')}
        >
          <span className="mono">{formatTimecode(frame, project.settings)}</span>
        </button>
      ))}
      {frames.length > MOST && <span>and {frames.length - MOST} more</span>}
    </p>
  );
}
