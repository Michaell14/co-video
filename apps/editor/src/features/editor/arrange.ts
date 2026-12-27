/** How the window is divided among the panels. Sizes come from the window until a person moves a splitter. */
import type { Workspace } from '../../state/ui';

export interface Size {
  width: number;
  height: number;
}
type Range = readonly [min: number, max: number];

export type Form = 'three' | 'tall' | 'two' | 'one' | 'beside';
/**
 * Where the panels of a form stand. `two` has three ways: beside the picture; under it, where a wide
 * film would be small in a window that is higher than wide (`stack`); and beside an upright film that
 * has the whole height (`high`).
 */
export type Stands = Form | 'stack' | 'high';
export type Splitter = 'left' | 'right' | 'viewer' | 'timeline';
/** The sizes a person has set, by where: `edit-left`, `color-tall-left`, `timeline-two`. */
export type Panels = Readonly<Record<string, number>>;

export interface Arrangement {
  form: Form;
  stands: Stands;
  left: number;
  right: number;
  /**
   * How wide the viewer is, or how high where the panel stands under it (`stack`, `one`). None at all
   * where a phone's keyboard leaves no room for it.
   */
  viewer: number;
  timeline: number;
  /** How far each splitter can go in this window. */
  limits: Record<Splitter, Range>;
}

export const GAP = 6;
export const TOP_BAR = 46;
export const TRANSPORT = 44;
/**
 * The same where there is room for one panel at a time. A finger is broader than a mouse, and with so
 * little room nothing is spent on gaps between the panels. `small.css` has these numbers as well.
 */
export const SMALL = { bar: { one: 48, beside: 44 }, transport: 52, column: 320 } as const;
/** Space kept free around the picture. */
export const FIT_PAD = 10;
/** Narrower than this the picture and one panel stand side by side, and the timeline under them. */
export const THREE_FROM = 1000;
/** Smaller than this there is room for one panel at a time, as on a phone. */
export const ONE_BELOW: Size = { width: 640, height: 430 };
/** A film this much higher than wide gets the whole height of the window. */
export const TALL_TO = 0.9;
/** A window this much higher than wide has the panel under a wide picture, if that shows it larger. */
const STACK_TO = 0.85;
/** In `two` an upright film gets the whole height only where the timeline beside it stays wide enough. */
const HIGH_FROM = 1.3;
const VIEWER_MIN = 340;
/** From here on there is room for a name of some length beside the clips. */
const HEADER_WIDE_FROM = 1280;
/** And in a small window, or beside a high film whose picture is narrow. */
const VIEWER_LEAST = 300;
const PICTURE_MIN = 110;
/** What the viewer needs besides the picture, from top to bottom. */
const AROUND = TRANSPORT + 2 * FIT_PAD;
/** The panel under the picture: what it begins with, and what it always keeps. */
const UNDER = 240;
const UNDER_MIN = 160;
/**
 * What it takes to see the panel of a workspace whole there, down to the numbers under the wheels and the
 * lower row of the mixer. The picture gives up that much for it, but never more than leaves it this much of
 * the window's height.
 */
const UNDER_WHOLE: Record<Workspace, number> = { edit: UNDER, color: 336, audio: 336 };
const OVER_LEAST = 0.25;
/** How much of the window's height a picture over a panel gets at most. */
const OVER_PANEL = 0.42;
/** What a panel keeps while somebody writes in it with a keyboard on the screen: a comment with its button. */
const WRITING = 148;
/** Less high than this a picture says nothing any more. */
const WRITING_PICTURE = 60;

export const windowSize = (): Size => ({ width: window.innerWidth, height: window.innerHeight });

const clamp = (v: number, [min, max]: Range): number => Math.max(min, Math.min(max, v));
const px = (v: number, range: Range): number => Math.round(clamp(v, range));

/** What the side panels are given at least and at most, and which part of what is spare goes to the left. */
const sides = (ws: Workspace, width: number): { left: Range; right: Range; share: number; free: number } =>
  ws === 'edit'
    ? {
        left: [px(0.2 * width, [240, 300]), 480],
        right: [px(0.21 * width, [264, 310]), 440],
        share: 0.5,
        free: 0.5,
      }
    : ws === 'color'
      ? { left: [220, 480], right: [400, 760], share: 0.42, free: 0.59 }
      : { left: [240, 480], right: [360, 760], share: 0.42, free: 0.59 };

export const panelKey = (stands: Stands, ws: Workspace, splitter: Splitter): string => {
  if (splitter === 'viewer') return `viewer-${stands}`;
  const where = stands === 'three' ? '' : stands === 'tall' ? '-tall' : '-two';
  return splitter === 'timeline' ? `timeline${where}` : `${ws}${where}-${splitter}`;
};

export function formOf(win: Size, film: Size, phone: boolean, fullHeight: boolean): Form {
  if (phone || win.width < ONE_BELOW.width || win.height < ONE_BELOW.height)
    return win.width > win.height ? 'beside' : 'one';
  if (win.width < THREE_FROM) return 'two';
  return fullHeight && film.width / film.height <= TALL_TO ? 'tall' : 'three';
}

const usualTimeline = (form: Form, height: number): number =>
  px(0.2 * height + (form === 'two' ? 80 : 128), [160, 480]);

/** What a viewer over the panel gets in `two`: the height a wide film needs, as far as the panel can spare it. */
const stackedViewer = (win: Size, film: Size, ws: Workspace = 'edit'): number => {
  const rest = win.height - TOP_BAR - 3 * GAP - usualTimeline('two', win.height);
  return Math.min(
    ((win.width - 2 * GAP - 2 * FIT_PAD) * film.height) / film.width + AROUND,
    OVER_PANEL * win.height + AROUND,
    rest - UNDER,
    Math.max(rest - UNDER_WHOLE[ws], OVER_LEAST * win.height + AROUND),
  );
};

/** Where the panels stand. It goes by the window and the film alone: no splitter and no workspace moves them. */
export function standsOf(win: Size, film: Size, phone: boolean, fullHeight: boolean): Stands {
  const form = formOf(win, film, phone, fullHeight);
  if (form !== 'two') return form;
  const { width: W, height: H } = win;
  const aspect = film.width / film.height;
  if (fullHeight && aspect <= TALL_TO && W >= HIGH_FROM * H) return 'high';
  if (aspect <= 1 || W >= STACK_TO * H) return form;
  const over = (stackedViewer(win, film) - AROUND) * aspect;
  const beside = Math.min(
    W - 3 * GAP - 300 - 2 * FIT_PAD,
    (H - TOP_BAR - 2 * GAP - usualTimeline(form, H) - AROUND) * aspect,
  );
  return over > 1.1 * beside ? 'stack' : form;
}

/** How wide the column with the names of the tracks can be made. */
export const HEADER_LIMITS: Range = [132, 320];
/** The most of the window it takes. */
const HEADER_MOST = 0.4;
/** The width somebody has set, as far as what is stored can be trusted. */
export const readHeaderWidth = (raw: unknown): number | null =>
  typeof raw === 'number' && raw >= HEADER_LIMITS[0] && raw <= HEADER_LIMITS[1] ? raw : null;
/** The room there is for it in a window that is `width` wide. */
export const headerLimits = (width: number): Range => [
  HEADER_LIMITS[0],
  Math.max(HEADER_LIMITS[0], Math.min(HEADER_LIMITS[1], Math.round(HEADER_MOST * width))),
];
/** On a phone it has room for `V1` and what the track is set to. */
const HEADER_ON_A_PHONE = 48;
/** The width of that column: the one that was `set` for it, or the one that suits the window. */
export const headerWidth = (width: number, set: number | null, phone = false): number =>
  phone ? HEADER_ON_A_PHONE : px(set ?? (width >= HEADER_WIDE_FROM ? 184 : 148), headerLimits(width));

/** Whether an upright film stands elsewhere when it is given the whole height of this window. */
export const canBeWhole = (win: Size, film: Size, phone: boolean): boolean =>
  standsOf(win, film, phone, true) !== standsOf(win, film, phone, false);

export function arrange(
  ws: Workspace,
  /** What there is to share out: without what stands over the panels, and without a keyboard on the screen. */
  win: Size,
  film: Size,
  set: Panels = {},
  phone = false,
  fullHeight = true,
  /** The window itself. What stands where goes by it, how high things are by `win`. */
  whole: Size = win,
): Arrangement {
  const { width: W, height: H } = win;
  const form = formOf(whole, film, phone, fullHeight);
  const stands = standsOf(whole, film, phone, fullHeight);
  const aspect = film.width / film.height;
  const none: Range = [0, 0];
  if (form === 'one' || form === 'beside') {
    const right = form === 'one' ? 0 : Math.round(Math.min(SMALL.column, 0.55 * W));
    const pad = phone ? 0 : 2 * FIT_PAD;
    const picture = Math.min(OVER_PANEL * H, (W - pad) / aspect);
    // With a keyboard on the screen what is being written has to be in view. The picture gives way
    // to it, and goes altogether before it is too small to say anything.
    const left = H - SMALL.bar.one - pad - SMALL.transport - WRITING;
    const high = H < whole.height ? Math.min(picture, left) : picture;
    const viewer =
      form === 'beside'
        ? W - right
        : high < Math.min(picture, WRITING_PICTURE)
          ? 0
          : Math.round(high + pad + SMALL.transport);
    const limits = { left: none, right: none, viewer: none, timeline: none };
    return { form, stands, left: 0, right, viewer, timeline: 0, limits };
  }

  const own = (splitter: Splitter): number | undefined => set[panelKey(stands, ws, splitter)];
  const s = sides(ws, W);
  const timelineRange: Range = [160, Math.max(160, H - TOP_BAR - 2 * GAP - AROUND - PICTURE_MIN)];
  const usual = usualTimeline(form, H);
  const timeline = px(own('timeline') ?? usual, timelineRange);
  /** How high the picture can be over a timeline of the usual height: the sides do not move with the timeline. */
  const over = H - TOP_BAR - 2 * GAP - px(usual, timelineRange) - AROUND;
  /** And how high beside the timeline, where the viewer has the whole height. */
  const beside = H - TOP_BAR - GAP - AROUND;

  if (form === 'two') {
    // The viewer keeps its least first: at 640 px the wheels stand on what is left.
    const least = Math.min(ws === 'edit' ? 300 : ws === 'color' ? 380 : 340, W - 3 * GAP - VIEWER_LEAST);
    if (stands === 'stack') {
      const column = H - TOP_BAR - 3 * GAP;
      const viewerMin = AROUND + PICTURE_MIN;
      const high = px(timeline, [160, Math.max(160, column - viewerMin - UNDER_MIN)]);
      const viewerRange: Range = [viewerMin, Math.max(viewerMin, column - high - UNDER_MIN)];
      const viewer = px(own('viewer') ?? stackedViewer(win, film, ws), viewerRange);
      const limits = {
        left: none,
        right: none,
        viewer: viewerRange,
        timeline: [160, Math.max(160, column - viewer - UNDER_MIN)] as const,
      };
      return { form, stands, left: 0, right: W - 2 * GAP, viewer, timeline: high, limits };
    }
    if (stands === 'high') {
      const viewerRange: Range = [VIEWER_LEAST, W - 3 * GAP - least];
      const viewer = px(own('viewer') ?? beside * aspect + 2 * FIT_PAD, viewerRange);
      const limits = { left: none, right: none, viewer: viewerRange, timeline: timelineRange };
      return { form, stands, left: 0, right: W - 3 * GAP - viewer, viewer, timeline, limits };
    }
    const range: Range = [least, Math.max(least, Math.round(0.5 * W))];
    const right = px(own('right') ?? W - 3 * GAP - (over * aspect + 2 * FIT_PAD), range);
    const limits = { left: none, right: range, viewer: none, timeline: timelineRange };
    return { form, stands, left: 0, right, viewer: W - 3 * GAP - right, timeline, limits };
  }
  const across = W - 4 * GAP;
  if (form === 'tall') {
    const viewerMax = across - s.left[0] - s.right[0];
    const need = clamp(Math.max(beside * aspect + 2 * FIT_PAD, VIEWER_MIN), [VIEWER_LEAST, viewerMax]);
    const rest = across - need;
    const usualRight = clamp(rest * (1 - s.share), [s.right[0], Math.min(s.right[1], rest - s.left[0])]);
    // The library has a ceiling. What it leaves on a big screen is the viewer's.
    const usualLeft = Math.min(rest - usualRight, s.left[1]);
    const viewer = px(own('viewer') ?? across - usualLeft - usualRight, [VIEWER_LEAST, viewerMax]);
    const leftRange: Range = [s.left[0], Math.min(s.left[1], across - viewer - s.right[0])];
    const left = px(own('left') ?? usualLeft, leftRange);
    // The column between the two gives and takes: each splitter then moves its own border and no other.
    const limits = {
      left: leftRange,
      right: none,
      viewer: [VIEWER_LEAST, across - left - s.right[0]] as const,
      timeline: timelineRange,
    };
    return { form, stands, left, right: across - viewer - left, viewer, timeline, limits };
  }
  const need = Math.max(VIEWER_MIN, over * aspect + 2 * FIT_PAD);
  const least = s.left[0] + s.right[0];
  const spare = clamp(across - need, [least, s.free * W]) - least;
  const room = across - VIEWER_MIN;
  let left = px(own('left') ?? s.left[0] + spare * s.share, s.left);
  let right = px(own('right') ?? s.right[0] + spare * (1 - s.share), s.right);
  // Sizes set in a wider window: each gives up in proportion to what it has over its least.
  const over2 = left + right - room;
  if (over2 > 0) {
    const [a, b] = [left - s.left[0], right - s.right[0]];
    left -= Math.round((over2 * a) / Math.max(1, a + b));
    right = Math.min(right, Math.max(s.right[0], room - left));
  }
  const limits = {
    left: [s.left[0], Math.max(s.left[0], Math.min(s.left[1], room - right))] as const,
    right: [s.right[0], Math.max(s.right[0], Math.min(s.right[1], room - left))] as const,
    viewer: none,
    timeline: timelineRange,
  };
  return { form, stands, left, right, viewer: across - left - right, timeline, limits };
}

/** The splitters there are, in the order they stand in. */
export function splittersOf(stands: Stands): Splitter[] {
  switch (stands) {
    case 'three':
      return ['left', 'right', 'timeline'];
    case 'tall':
      return ['left', 'viewer', 'timeline'];
    case 'two':
      return ['right', 'timeline'];
    case 'stack':
    case 'high':
      return ['viewer', 'timeline'];
    default:
      return [];
  }
}

/**
 * The sizes to keep after a splitter was moved to `size`: that one and no other. Only where the
 * window has squeezed what was set for the two sides in a wider one, the other side keeps the size
 * it is drawn at. Left wanting more, it would take what the move has just given the viewer.
 */
export function withSize(
  set: Panels,
  ws: Workspace,
  a: Arrangement,
  splitter: Splitter,
  size: number,
): Panels {
  const next = { ...set, [panelKey(a.stands, ws, splitter)]: size };
  if (a.stands === 'three' && (splitter === 'left' || splitter === 'right')) {
    const other = splitter === 'left' ? 'right' : 'left';
    const key = panelKey(a.stands, ws, other);
    if (set[key] > a[other]) next[key] = a[other];
  }
  return next;
}

/** Without the size a splitter was given: the one that suits the window comes back. */
export function withoutSize(set: Panels, ws: Workspace, stands: Stands, splitter: Splitter): Panels {
  const gone = panelKey(stands, ws, splitter);
  return Object.fromEntries(Object.entries(set).filter(([key]) => key !== gone));
}

/** The grid the panels stand in: `l` the library, `v` the viewer, `r` the column with tabs, `t` the timeline. */
export function gridOf(a: Arrangement, folded = false): string {
  const free = 'minmax(0, 1fr)';
  const { left, right, viewer, timeline } = a;
  switch (a.stands) {
    case 'three':
      return `"l v r" ${free} "t t t" ${timeline}px / ${left}px ${free} ${right}px`;
    case 'tall':
      return `"l r v" ${free} "t t v" ${timeline}px / ${left}px ${free} ${viewer}px`;
    case 'two':
      return `"v r" ${free} "t t" ${timeline}px / ${free} ${right}px`;
    case 'stack':
      return `"v" ${viewer}px "r" ${free} "t" ${timeline}px / ${free}`;
    case 'high':
      return `"r v" ${free} "t v" ${timeline}px / ${free} ${viewer}px`;
    case 'one':
      if (!viewer) return `"r" ${free} / ${free}`;
      return folded ? `"v" ${free} "r" auto / ${free}` : `"v" ${viewer}px "r" ${free} / ${free}`;
    case 'beside':
      return `"v r" ${free} / ${free} ${right}px`;
  }
}

/** What a stored size can be called, and how large it can be. */
const STORED_KEY =
  /^((edit|color|audio)(-(tall|two))?-(left|right)|timeline(-(tall|two))?|viewer-(tall|stack|high))$/;
const STORED_SIZE: Range = [100, 4000];
const isSize = (v: unknown): v is number =>
  typeof v === 'number' && v >= STORED_SIZE[0] && v <= STORED_SIZE[1];

/** The sizes a person has set, as far as what is stored can be trusted. */
export const readPanels = (raw: Record<string, unknown>): Panels =>
  Object.fromEntries(
    Object.entries(raw).filter(
      (entry): entry is [string, number] => STORED_KEY.test(entry[0]) && isSize(entry[1]),
    ),
  );

/** The sizes of an older version. What nobody ever moved stands there with the size it began with. */
export function oldPanels(raw: Record<string, unknown>): Panels {
  const moved = (v: unknown, first: number): v is number => isSize(v) && Math.round(v) !== first;
  const { leftWidth: left, rightWidth: right, timelineHeight: height } = raw;
  return {
    ...(moved(left, 320) && { 'edit-left': left }),
    // One width held for all three workspaces. Where the colour panel and the mixer needed more they
    // had their least, and keep it.
    ...(moved(right, 316) && {
      'edit-right': right,
      ...(right > 400 && { 'color-right': right }),
      ...(right > 360 && { 'audio-right': right }),
    }),
    ...(moved(height, 320) && { timeline: height }),
  };
}
