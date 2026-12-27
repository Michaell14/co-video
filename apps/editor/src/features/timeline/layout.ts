import {
  clamp,
  clipsOnTrack,
  DEFAULT_TRACK_HEIGHT,
  displayTracks,
  trackLabel,
  type Clip,
  type ID,
  type Project,
  type Track,
} from '@tandem/core';

export const RULER_H = 30;
export const LANE_GAP = 2;
/** Extra space between the video and audio groups. */
export const GROUP_GAP = 8;
const LANES_TOP = 4;
/**
 * Empty room under the last lane, for dropping below it and for dragging a clip out past it. Where all the
 * lanes are in view it is what is left there, and nothing scrolls for the sake of it.
 */
export const LANES_TAIL = 24;
/** What lanes that suit the window leave under them. */
const LANES_FOOT = 8;
/** The height of a track without a clip, where there is little room. */
const EMPTY_LANE = 28;
/** How far a track goes with the room there is, as a part of its usual height. */
const [LEAST, MOST] = [0.66, 1.6];
/** A track that is this high has its name on a line of its own, over its buttons. */
export const TWO_LINES_FROM = 42;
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

type Heights = Readonly<Record<ID, number>>;

/** The height that was asked for: the project's, or that of somebody who may not change it. */
const asked = (track: Track, own: Heights | null | undefined): number => own?.[track.id] ?? track.height;

/** Whether nobody has given the track a height: then it has the one that suits the window. */
export const suitsWindow = (track: Track, own?: Heights | null): boolean =>
  asked(track, own) === DEFAULT_TRACK_HEIGHT[track.kind];

/**
 * How high the tracks are drawn in a timeline that has `body` pixels for them. Those that nobody has
 * given a height share what the others leave: up to 1.6 times the usual where there is room, and down
 * to two thirds of it, or to a stripe for a track without a clip, where there is not. It goes in steps
 * of 2 pixels, so that not every pixel of a splitter draws all clips again. Nothing of it is written
 * to the project.
 *
 * `own` are the heights somebody who may not change the project has set for themselves. `held` are
 * those that were drawn when somebody took hold of an edge: until they let go no other lane moves.
 */
export function laneHeights(
  project: Project,
  body: number,
  own?: Heights | null,
  held?: Heights | null,
): Record<ID, number> {
  const tracks = displayTracks(project);
  const usual = (t: Track): number => DEFAULT_TRACK_HEIGHT[t.kind];
  const sum = (list: readonly Track[], high: (t: Track) => number): number =>
    list.reduce((all, t) => all + high(t), 0);
  const even = (n: number): number => 2 * Math.floor(n / 2);
  const free = tracks.filter((t) => suitsWindow(t, own));
  const set = tracks.filter((t) => !free.includes(t));
  const groups = new Set(tracks.map((t) => t.kind)).size;
  const room =
    body -
    LANES_TOP -
    LANES_FOOT -
    (groups - 1) * GROUP_GAP -
    tracks.length * LANE_GAP -
    sum(set, (t) => asked(t, own));

  const part = room / Math.max(1, sum(free, usual));
  let high = (t: Track): number => even(usual(t) * Math.min(part, MOST));
  if (part < 1) {
    const empty = free.filter((t) => !clipsOnTrack(project, t.id).length);
    const full = free.filter((t) => !empty.includes(t));
    const all = Math.max(1, sum(full, usual));
    const least = clamp((room - EMPTY_LANE * empty.length) / all, LEAST, 1);
    // What the tracks with clips do not need goes to the empty ones: a new project has nothing but those.
    const left = (low: readonly Track[]): number =>
      (room - sum(full, usual) - EMPTY_LANE * low.length) /
      Math.max(
        1,
        sum(
          empty.filter((t) => !low.includes(t)),
          usual,
        ),
      );
    const share = least < 1 ? 0 : left(empty.filter((t) => usual(t) * left([]) < EMPTY_LANE));
    high = (t) =>
      empty.includes(t) ? Math.max(EMPTY_LANE, even(usual(t) * Math.min(1, share))) : even(usual(t) * least);
  }
  return Object.fromEntries(
    tracks.map((t) => [t.id, free.includes(t) ? (held?.[t.id] ?? high(t)) : asked(t, own)]),
  );
}

/**
 * Vertical layout of track lanes, top to bottom as displayed, each at its height in `heights` or at
 * the one the project gives it. `body` is what there is to see them in.
 */
export function layoutLanes(
  project: Project,
  heights?: Heights | null,
  body = 0,
): { lanes: Lane[]; height: number } {
  const lanes: Lane[] = [];
  let y = LANES_TOP;
  let prevKind: string | null = null;
  for (const track of displayTracks(project)) {
    if (prevKind && prevKind !== track.kind) y += GROUP_GAP;
    const height = heights?.[track.id] ?? track.height;
    lanes.push({ track, label: trackLabel(project, track), top: y, height });
    y += height + LANE_GAP;
    prevKind = track.kind;
  }
  const all = y + LANES_TAIL;
  return { lanes, height: y <= body ? Math.min(all, body) : all };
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
