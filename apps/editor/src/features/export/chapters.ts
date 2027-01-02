/**
 * The markers as the chapters of a video on YouTube: lines like `1:05 The harbour`, to be pasted into its
 * description. YouTube takes them when the first is at 0:00, there are three at least and each lasts
 * ten seconds. The first is seen to here; of the others it is said when they are not so.
 */
import { formatClock, framesToSeconds, rootOf, sequenceEnd, type Project } from '@tandem/core';
import { copyText } from '../share/copy';

/** What YouTube asks for. */
const LEAST = 3;
const SHORTEST = 10;

export interface Chapters {
  count: number;
  /** One line for each. */
  text: string;
  /** Why YouTube will not take them, or null when it will. */
  wrong: string | null;
}

/** A name on one line. YouTube takes no pointed brackets in a description, so they become others. */
const oneLine = (name: string): string =>
  name.replace(/\s+/g, ' ').replaceAll('<', '‹').replaceAll('>', '›').trim();

/** Whether a marker still has the name it was put there with. */
const unnamed = (name: string): boolean => !name || /^Marker \d+$/.test(name);

/**
 * The chapters of what is between two frames of the main timeline, which is all of it unless said
 * otherwise. Null when there is no marker in it.
 */
export function chaptersOf(given: Project, span?: { in: number; out: number }): Chapters | null {
  const project = rootOf(given);
  const from = span?.in ?? 0;
  const to = span?.out ?? sequenceEnd(project);
  const markers = Object.values(project.markers).sort((a, b) => a.frame - b.frame);
  const marks = markers.filter((m) => m.frame >= from && m.frame < to);
  if (!marks.length) return null;
  // A part that begins in the middle of a chapter goes on with that one.
  const running = markers.filter((m) => m.frame < from).at(-1);
  // Half a frame more: at 29.97 frames a second none is on the minute, and the nearest one means it.
  const seconds = (frame: number): number => framesToSeconds(frame - from + 0.5, project.settings);
  const all = marks.map((m) => ({ at: Math.floor(seconds(m.frame)), name: oneLine(m.name) }));
  // What comes before the first marker is a chapter too, unless it is too short to be one: then that
  // of the marker begins with the film.
  if (all[0].at >= SHORTEST) all.unshift({ at: 0, name: running ? oneLine(running.name) : 'Start' });
  else all[0].at = 0;
  const named = all.map(({ at, name }, i) => ({ at, name: unnamed(name) ? `Chapter ${i + 1}` : name }));
  const short = named.find(({ at }, i) => (named[i + 1]?.at ?? seconds(to)) - at < SHORTEST);
  return {
    count: named.length,
    text: named.map(({ at, name }) => `${formatClock(at)} ${name}`).join('\n'),
    wrong:
      named.length < LEAST
        ? 'YouTube wants three at least.'
        : short
          ? `YouTube wants ten seconds for each, and “${short.name}” is shorter.`
          : null,
  };
}

/** Copy them, and say what is to be done with them. */
export const copyChapters = ({ count, text, wrong }: Chapters, whole = false): Promise<boolean> =>
  copyText(
    text,
    `${count} ${count === 1 ? 'chapter' : 'chapters'}${whole ? ' of the whole film' : ''} copied. ${
      wrong ?? 'Paste them into the description of your video on YouTube.'
    }`,
  );
