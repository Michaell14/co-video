/**
 * A file as a project of its own: one clip that shows all of it, at its own size and rate. That is
 * what the player of the source monitor plays, so a file looks and sounds there as it will on the
 * timeline, and every step is one frame of the file.
 */
import {
  FRAME_RATE_PRESETS,
  addAssetToTimeline,
  applyEdits,
  emptyProject,
  fpsOf,
  sequenceEnd,
  type Asset,
  type Edit,
  type Fps,
  type MarkedRange,
  type Project,
  type ProjectSettings,
} from '@tandem/core';
import { isVector } from '@tandem/engine';
import type { SourceMarks } from '../../state/ui';

/** What the monitor's player holds while no file is open: nothing, and next to no memory for it. */
export const NO_FILE: Project = emptyProject({ width: 16, height: 16, limiter: false });

/** The size of a file that has no picture. Nothing is drawn of it. */
const NO_PICTURE = { width: 1280, height: 720 };

/** A drawing is mostly see-through, and mostly black: it has the ground of its poster in the pool. */
const DRAWING_GROUND = '#777777';

/**
 * The frame rate a file is stepped through at: its own, as one of those there are names for when it
 * is as good as that. The project's for sound, and for a file that says nothing of use.
 */
export function sourceRate(asset: Asset, settings: Fps): Fps {
  const { fps } = asset;
  if (asset.kind !== 'video' || !asset.hasVideo || !(fps >= 5 && fps <= 240)) {
    const { fpsNum, fpsDen } = settings;
    return { fpsNum, fpsDen };
  }
  const named = FRAME_RATE_PRESETS.find((p) => Math.abs(fpsOf(p) - fps) < 0.01);
  return named
    ? { fpsNum: named.fpsNum, fpsDen: named.fpsDen }
    : { fpsNum: Math.round(fps * 1000), fpsDen: 1000 };
}

const made = new WeakMap<Asset, { settings: ProjectSettings; project: Project }>();

/** `asset` alone, in a project with the colour and the sound settings of the one it belongs to. */
export function sourceProject(asset: Asset, settings: ProjectSettings): Project {
  const known = made.get(asset);
  if (known?.settings === settings) return known.project;
  const seen = asset.kind !== 'audio' && asset.width > 0 && asset.height > 0;
  const { width, height } = seen ? asset : NO_PICTURE;
  const empty = emptyProject({
    ...settings,
    ...sourceRate(asset, settings),
    width,
    height,
    background: isVector(asset) ? DRAWING_GROUND : '#000000',
    // The file is heard as it is, and not as the mix of a film.
    masterVolume: 0,
    limiter: false,
  });
  const edits = addAssetToTimeline(empty, asset, { frame: 0 }).edits.map((edit) => withNames(edit, asset));
  const project = applyEdits({ ...empty, assets: { [asset.id]: asset } }, edits);
  made.set(asset, { settings, project });
  return project;
}

/**
 * The tracks and the clips are called the same whenever the project of a file is made. What is said
 * of a file changes while it is looked at, that it is on the server now for example, and what plays
 * is to go on as if nothing had happened.
 */
function withNames(edit: Edit, asset: Asset): Edit {
  if (edit.op === 'addTrack') return { ...edit, track: { ...edit.track, id: edit.track.kind } };
  if (edit.op !== 'addClip') return edit;
  const { clip } = edit;
  const trackId = clip.type === 'audio' ? 'audio' : 'video';
  // A still is one picture, however long it would stand on the timeline.
  const duration = asset.kind === 'image' ? 1 : clip.duration;
  const linkId = clip.linkId && asset.id;
  return { ...edit, clip: { ...clip, id: `${asset.id}-${trackId}`, trackId, linkId, duration } };
}

/** The frame of the file that a moment of it, in seconds, is seen in. */
export const frameShownAt = (seconds: number, file: Project): number =>
  Math.floor(seconds * fpsOf(file.settings) + 1e-3);

/** Where a frame of the file begins, in seconds, and at most where the file ends. */
export const secondsOfFrame = (frame: number, file: Project, asset: Asset): number =>
  Math.min(frame / fpsOf(file.settings), asset.duration);

/**
 * The marks of a file in its own frames, `out` behind the last one that is in. Marks can be older than
 * the file is long (a file can be replaced by a shorter one): what they say of what is not there any
 * more marks nothing. Null when nothing is marked.
 */
export function rangeOfFile(marks: SourceMarks | undefined, file: Project): MarkedRange | null {
  const end = sequenceEnd(file);
  const at = (seconds: number | null | undefined): number | null =>
    seconds === null || seconds === undefined ? null : Math.round(seconds * fpsOf(file.settings));
  const from = at(marks?.in);
  const to = at(marks?.out);
  const start = from !== null && from < end ? from : null;
  const out = to !== null && Math.min(to, end) > (start ?? 0) ? Math.min(to, end) : null;
  return start === null && out === null ? null : { in: start, out };
}

/** The other way round: frames that were marked, in seconds of the file, which is how they are kept. */
export const marksOfRange = (
  range: MarkedRange | null,
  file: Project,
  asset: Asset,
): Pick<SourceMarks, 'in' | 'out'> => {
  const at = (frame: number | null | undefined): number | null =>
    frame === null || frame === undefined ? null : secondsOfFrame(frame, file, asset);
  return { in: at(range?.in), out: at(range?.out) };
};
