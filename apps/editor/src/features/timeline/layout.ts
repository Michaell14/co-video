import {
  clipsOnTrack,
  displayTracks,
  trackLabel,
  type Clip,
  type ID,
  type Project,
  type Track,
} from '@tandem/core';

export const HEADER_W = 156;
export const RULER_H = 30;
export const LANE_GAP = 2;
/** Extra space between the video and audio groups. */
export const GROUP_GAP = 8;
/** Empty room under the last lane, for dropping below it and for dragging a clip out past it. */
export const LANES_TAIL = 24;
export const LABEL_H = 17;
/** How much of a clip's colour its label strip keeps; the rest is black, so the name reads on it. */
export const LABEL_TINT = 0.62;
/** A clip no wider than this, in CSS pixels, has no room for its name. */
export const LABEL_MIN_W = 44;
/** From this width on a clip has room to say who is uploading its file, beside a name. */
export const ARRIVAL_MIN_W = 260;
/** Below this width a clip is a sliver: it gets tighter corners and no grips. */
export const NARROW_W = 16;

/** The least a clip is drawn at, in CSS pixels, however short it is at this zoom. */
const MIN_CLIP_W = 2;
/** The width a clip is drawn at: a pixel short of its length, so that neighbours do not touch. */
export const clipWidth = (duration: number, ppf: number): number => Math.max(MIN_CLIP_W, duration * ppf - 1);

/**
 * Under this width, in CSS pixels, a clip is a bar: it is drawn on the canvas of its lane and gets no
 * element. A name and a chip have no room there, and trim handles would lie under the pointer
 * wherever it is, so that a press that was to move the clip trimmed it.
 */
export const BAR_W = 8;
export const isBar = (c: Pick<Clip, 'duration'>, ppf: number): boolean => clipWidth(c.duration, ppf) < BAR_W;

type Settings = Project['settings'];

/**
 * Whether a timeline is drawn alike with both. All it takes from the settings of a project is how
 * long a frame is and the shape of the picture. The volume of the whole project is among them as
 * well, and a step of its fader is no reason to draw every clip again.
 */
export const sameTimeline = (a: Settings, b: Settings): boolean =>
  a === b || (a.fpsNum === b.fpsNum && a.fpsDen === b.fpsDen && a.width === b.width && a.height === b.height);

export interface Lane {
  track: Track;
  /** What the track is called by its place: V2, A1. */
  label: string;
  top: number;
  height: number;
}

/**
 * Vertical layout of track lanes, top to bottom as displayed. A track named in `heights` is drawn
 * at that height instead of its own: the view of someone who cannot change the track itself.
 */
export function layoutLanes(
  project: Project,
  heights?: Readonly<Record<ID, number>> | null,
): { lanes: Lane[]; height: number } {
  const lanes: Lane[] = [];
  let y = 4;
  let prevKind: string | null = null;
  for (const track of displayTracks(project)) {
    if (prevKind && prevKind !== track.kind) y += GROUP_GAP;
    const height = heights?.[track.id] ?? track.height;
    lanes.push({ track, label: trackLabel(project, track), top: y, height });
    y += height + LANE_GAP;
    prevKind = track.kind;
  }
  return { lanes, height: y + LANES_TAIL };
}

export function laneAt(lanes: Lane[], y: number): Lane | null {
  for (const l of lanes) if (y >= l.top - LANE_GAP / 2 && y < l.top + l.height + LANE_GAP / 2) return l;
  return null;
}

/**
 * The clip of `project` that something dropped at a point of its lanes is dropped on: `x` in pixels
 * from frame 0 and `y` from the top of the lanes. A clip counts up to where it ends and not only as
 * far as it is drawn. The pixel it stops short of its neighbour is there for the eye, and it is the
 * very cut that someone aims at with a transition. The gap between two lanes belongs to neither.
 */
export function clipAt(project: Project, lanes: Lane[], x: number, y: number, ppf: number): Clip | null {
  const lane = lanes.find((l) => y >= l.top && y < l.top + l.height);
  let found: Clip | null = null;
  // Where clips lie over each other the later one is drawn on top.
  for (const c of lane ? clipsOnTrack(project, lane.track.id) : []) {
    const from = c.start * ppf;
    if (x >= from && x < from + Math.max(MIN_CLIP_W, c.duration * ppf)) found = c;
  }
  return found;
}

/**
 * The clip of `project` that is under a pointer or a finger: the one whose element `hit` is or is in,
 * or else a bar, which has none. `x` and `y` are as in `clipAt`. Whoever asks which clip was pressed
 * asks here: a project that is seen as a whole is nearly all bars.
 */
export function clipUnder(
  project: Project,
  lanes: Lane[],
  hit: EventTarget | null,
  x: number,
  y: number,
  ppf: number,
): Clip | null {
  const id = (hit as Element | null)?.closest<HTMLElement>('[data-clip]')?.dataset.clip;
  if (id) return project.clips[id] ?? null;
  const at = clipAt(project, lanes, x, y, ppf);
  return at && isBar(at, ppf) ? at : null;
}

/** Ruler tick spacing: returns major interval in frames and number of minor subdivisions. */
export function tickInterval(ppf: number, fps: number): { major: number; minor: number } {
  const f = Math.max(1, Math.round(fps));
  const candidates = [
    1,
    2,
    5,
    10,
    f / 2,
    f,
    2 * f,
    5 * f,
    10 * f,
    15 * f,
    30 * f,
    60 * f,
    120 * f,
    300 * f,
    600 * f,
    1800 * f,
    3600 * f,
  ]
    .map((v) => Math.round(v))
    .filter((v, i, a) => v >= 1 && a.indexOf(v) === i)
    .sort((a, b) => a - b);
  const want = 96;
  for (const c of candidates) {
    if (c * ppf >= want) {
      // Below a second the small ticks have to fall on whole frames: the most of them that do.
      const minor =
        c >= f
          ? c % (5 * f) === 0
            ? 5
            : c === f
              ? Math.min(f, 5)
              : 4
          : ([5, 4, 3, 2].find((n) => c % n === 0) ?? 1);
      return { major: c, minor };
    }
  }
  return { major: candidates[candidates.length - 1] * 2, minor: 4 };
}
