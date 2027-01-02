/** Local, per-user interface state. Nothing in here is synced to collaborators. */
import { create } from 'zustand';
import type {
  Asset,
  Clip,
  FitMode,
  Grade,
  EffectInstance,
  ID,
  MarkedRange,
  Mask,
  Project,
  TextProps,
} from '@tandem/core';
import { isPhone } from '../features/share/device';
import { oldPanels, readHeaderWidth, readPanels, type Panels } from '../features/editor/arrange';
import type { DockTab } from '../features/editor/dockTabs';
import type { RowName } from './rows';
import type { HeldPoint } from './trackPoints';

export type Tool = 'select' | 'blade' | 'slip' | 'hand';
export type Workspace = 'edit' | 'color' | 'audio';
export type LibraryTab = 'media' | 'text' | 'looks' | 'effects' | 'transitions';
export type DialogId =
  | 'export'
  | 'share'
  | 'shortcuts'
  | 'versions'
  | 'palette'
  | 'project'
  | 'profile'
  | 'attributes'
  | 'captions'
  | 'record'
  | null;

/** What `Paste attributes…` can be told to paste, each part by itself, in the order it lists them. */
export const ATTRIBUTE_PARTS = [
  'grade',
  'look',
  'effects',
  'text',
  'transform',
  'mask',
  'sound',
  'keyframes',
] as const;

/** One of them. The keyframes are those of the other parts that are pasted with them. */
export type AttributePart = (typeof ATTRIBUTE_PARTS)[number];

/** Parts that were not there from the beginning, and what else held the same until then. */
const CAME_LATER: Partial<Record<AttributePart, AttributePart>> = { look: 'effects', text: 'transform' };

/** What the media pool can be sorted by. */
export const POOL_SORTS = ['added', 'name', 'length', 'date'] as const;
export type PoolSort = (typeof POOL_SORTS)[number];
/** What the media pool shows: everything, or one kind of thing. */
export type PoolKind = 'all' | Asset['kind'] | 'compound';

/** What a title looks like: all of it but its words, when they are said, and what it was in another frame. */
export type TextStyle = Omit<TextProps, 'content' | 'words' | 'fitted'>;

/** Copied attributes. A copy can hold the look of a picture clip, the sound of an audio clip, or both. */
export interface AttributeClipboard {
  /** Frame rate of the project they were copied in: fades and keyframes are counted in its frames. */
  fps: number;
  look: {
    effects: EffectInstance[];
    grade: Grade | null;
    transform: Pick<
      Clip,
      | 'x'
      | 'y'
      | 'scaleX'
      | 'scaleY'
      | 'rotation'
      | 'opacity'
      | 'blend'
      | 'cropL'
      | 'cropT'
      | 'cropR'
      | 'cropB'
      | 'flipH'
      | 'flipV'
      | 'anchorX'
      | 'anchorY'
    >;
    /** How the file is fitted into the frame. Null from a title, a shape or a compound clip, which are not. */
    fit: FitMode | null;
    mask: Mask | null;
    /** Null from a clip that is no title. */
    text: TextStyle | null;
    /** Those of the transform and of the effects, at frames from where the clip begins. */
    keyframes: Clip['keyframes'];
  } | null;
  sound:
    | (Pick<Clip, 'volume' | 'pan' | 'fadeIn' | 'fadeOut'> & {
        /** Null from a compound clip, whose sound goes by the clips inside it. */
        clearVoice: number | null;
        /** Those of the volume and the pan. */
        keyframes: Clip['keyframes'];
      })
    | null;
}

/** What the source monitor keeps of a file between two looks at it, in seconds into the file. */
export interface SourceMarks {
  /** Null while no in point is marked: the file then runs from its beginning. */
  in: number | null;
  /** Null while no out point is marked: the file then runs to its end. */
  out: number | null;
  /** Where the file was being watched when the monitor last left it; null until it has. */
  at: number | null;
}

/**
 * One step into a compound clip: the sequence that was gone into, and what the timeline it was
 * gone into from looked like at that moment, to come back to.
 */
export interface SeqLevel {
  /** The sequence that was opened. */
  seq: ID;
  /** The clip it was opened through, on the timeline it was opened from; null when it was opened by name. */
  via: ID | null;
  /** The playhead of the timeline it was opened from, as it stood then. */
  frame: number;
  /** That timeline's marked range. */
  range: MarkedRange | null;
  /** Its scroll and its zoom. */
  scrollX: number;
  ppf: number;
  /** Whether that zoom was the one that fits it, and no one the person had chosen (see `UIState.fitted`). */
  fitted?: boolean;
  /**
   * The frame of the inside that the playhead was put on, when it did not stand on that clip and so
   * nothing said which frame to go to. Absent when it did: the inside then opened on the frame the
   * clip was showing.
   */
  entered?: number;
  /** The person has put the playhead of the inside somewhere themselves (see `notePlaced`). */
  moved?: boolean;
}

export interface UIState {
  selection: ID[];
  /**
   * The selection that was taken without the clips linked to it, with `Alt`, or null. It counts for as long as
   * it is the same array as `selection`, so whatever selects something else need not let go of it.
   */
  takenAlone: ID[] | null;
  selectedTransition: { clipId: ID; side: 'in' | 'out' } | null;
  /**
   * The gap that is selected on the open timeline, by the clip that comes after it on its track:
   * whatever moves the two, it is the same gap, and when that clip has gone, or lies against the
   * one before it, there is none (see `gapBefore`). Selecting a clip or a transition lets go of it.
   */
  selectedGap: ID | null;
  /** The volume point of a track that is selected on its line, or null (see `trackPoints.ts`). */
  selectedPoint: HeldPoint | null;
  /**
   * The compound clips that are open, each inside the one before it: empty on the main timeline.
   * The last one is the timeline being edited, which is the sequence the project store looks at.
   * It changes through `enterSequence` and `leaveSequence` (state/sequences.ts) and never by hand,
   * and it is not kept from one visit to the next.
   */
  seqPath: SeqLevel[];
  tool: Tool;
  snapping: boolean;
  rippleMode: boolean;
  linkedSelection: boolean;
  /**
   * Markers and review comments move with the clips when a ripple edit takes time out of the
   * sequence or puts it in. One switch for both: it is named after the markers it began with.
   */
  markersFollow: boolean;
  /** The compound clips of the media pool are folded away under their heading. */
  compoundsFolded: boolean;
  /** The transition the `Add default transition` command applies: the last one the user chose. */
  defaultTransition: string;
  /** Seconds a crossfade between two sounds is made with: what the last one was given by hand. */
  crossfadeSeconds: number;
  /** Timeline zoom: pixels per frame. */
  ppf: number;
  /**
   * The zoom is the one that fits the timeline, and it goes on fitting as the timeline gets longer
   * or shorter. It is until the person zooms: whoever sets `ppf` and does not say otherwise has.
   */
  fitted: boolean;
  scrollX: number;
  workspace: Workspace;
  libraryTab: LibraryTab;
  /** What is searched for in the library. The tabs with a search share it: see `LeadsOn`. */
  librarySearch: string;
  /** The sizes this person has given the panels, by `panelKey`. What is not in it comes from the window. */
  panels: Panels;
  /** The width of the column with the names of the tracks, where somebody has set one. */
  headerWidth: number | null;
  /** An upright film gets the whole height of the window. */
  fullHeight: boolean;
  /** The picture has the page to itself, where the browser does not give it the screen: see `fullScreen.ts`. */
  alone: boolean;
  /** The tab of the right-hand column that was opened last; null until one was. */
  dock: DockTab | null;
  /** In a window with room for one panel: it is folded away under its tabs, and the picture has the room. */
  dockFolded: boolean;
  /**
   * The heights someone who may not edit a project has given its tracks, for themselves: by
   * project, then by track. Whoever may edit sets the height of the track itself.
   */
  laneHeights: Record<string, Record<ID, number>>;
  /** What is open under the strips of the mixer: what is done to one track's sound, or to all of it. */
  mixerDrawer: MixerDrawer | null;
  /** The projects, by id, in which this person has seen that the limiter now holds loud moments back. */
  limiterTold: Record<string, true>;
  /** The tracks whose volume line this person has on the timeline, over the sounds on it. */
  trackLines: Record<ID, true>;
  /** Uncommitted result of a drag in progress; shown instead of the real project. */
  preview: Project | null;
  /** What the two pictures in the viewer are called, while a cut is being trimmed (see `state/pair.ts`). */
  pair: readonly [string, string] | null;
  /** Frame position of the active snap, for the indicator line. */
  snapLine: number | null;
  dialog: DialogId;
  /** The card of the export dialog that was asked for by name: it is the one chosen as the dialog opens. */
  exportCard: 'audio' | 'gif' | null;
  showSafeAreas: boolean;
  showGrid: boolean;
  showStats: boolean;
  /** Steps of the playhead and dragging it are heard. */
  stepSound: boolean;
  viewerZoom: 'fit' | number;
  /** Awareness client id of the collaborator whose playhead we mirror. */
  following: number | null;
  clipboard: Clip[];
  /** Frame rate of the project the clipboard was copied in: its clips count in those frames. */
  clipboardFps: number;
  /** The project the clipboard was copied in, by its id; null while nothing has been copied. */
  clipboardFrom: string | null;
  attributes: AttributeClipboard | null;
  /** The parts of copied attributes that are pasted: those that were ticked in `Paste attributes…` last. */
  pasteParts: AttributePart[];
  /** Asset shown in the source monitor, or null for the programme. */
  sourceAsset: ID | null;
  /** Match frame: the source monitor holds this asset at `time` seconds instead of playing it. */
  sourceCue: { assetId: ID; time: number } | null;
  /**
   * The marks and the position of each file the source monitor has shown, so that closing the
   * monitor or looking at another file loses neither. The user's own, like the playhead.
   */
  sourceMarks: Record<ID, SourceMarks>;
  /**
   * Asset the media pool is asked to bring into view; the pool clears it once it has. `mark` holds
   * its card up for a moment, for a file that was asked after among the others.
   */
  revealAsset: { id: ID; mark: boolean } | null;
  /** The comment that was asked for on the ruler, for the panel to bring into view; it clears it then. */
  revealComment: ID | null;
  /** The marker whose card was asked for by key, for the ruler to open; it clears it then. */
  revealMarker: ID | null;
  /** Effects just added by hand, for the inspector to bring into view; it clears them once it has looked. */
  revealEffects: ID[];
  /** The row of the inspector that was asked for by name (see `rows.ts`); it clears it once it has looked. */
  revealRow: RowName | null;
  /** The property whose curve the inspector shows, by its group (`groupOf`). Null for all that start together. */
  curveOf: string | null;
  /** What is searched for in the media pool, and the kind it is narrowed to. Another tab does not undo it. */
  poolSearch: string;
  poolKind: PoolKind;
  /** The files selected in the media pool. They are taken to the timeline in the order the pool shows them. */
  poolSelection: ID[];
  /** What the media pool is sorted by. */
  poolSort: PoolSort;
  scopes: { waveform: boolean; parade: boolean; vectorscope: boolean; histogram: boolean };
  /** A voiceover is being recorded: where on the timeline it began, and when. */
  recording: { startFrame: number; startedAt: number } | null;
  /**
   * The title that is being typed into on the picture. `at` is where in the window the caret was
   * asked for; without it all of the text starts out selected, to be typed over.
   */
  typing: { clip: ID; at: { x: number; y: number } | null } | null;

  select: (ids: ID[], additive?: boolean) => void;
  /** Select these and nothing that is linked to them, for whatever is done to them until something else is selected. */
  selectAlone: (ids: ID[]) => void;
  toggleSelect: (id: ID) => void;
  clearSelection: () => void;
  set: (patch: Partial<UIState>) => void;
}

/** What is kept from one visit to the next. */
export type Prefs = Pick<
  UIState,
  | 'snapping'
  | 'rippleMode'
  | 'linkedSelection'
  | 'markersFollow'
  | 'compoundsFolded'
  | 'defaultTransition'
  | 'crossfadeSeconds'
  | 'limiterTold'
  | 'trackLines'
  | 'pasteParts'
  | 'poolSort'
  | 'panels'
  | 'headerWidth'
  | 'fullHeight'
  | 'laneHeights'
  | 'scopes'
  | 'stepSound'
>;

/**
 * What the mixer has open under its strips: see `UIState.mixerDrawer`. `at`: it was opened for the
 * part in which a track goes down while somebody speaks, which is then in view. `asks`: because there
 * was no telling on which tracks somebody speaks. Ticking one is the answer, and from then on this
 * track goes down for it.
 */
export type MixerDrawer = { kind: 'track'; id: ID; at?: 'ducking'; asks?: true } | { kind: 'master' };

/** The transition `Add default transition` starts out with. */
export const FIRST_TRANSITION = 'crossDissolve';

/**
 * Seconds a crossfade has when none has been given a length by hand yet: enough for a cut between two
 * sounds not to be heard, and too short to bring back a word that was cut out.
 */
export const FIRST_CROSSFADE = 0.2;

/** The heights a track can be dragged to, in pixels. */
export const LANE_HEIGHT = { min: 26, max: 220 };
/** How many projects keep lane heights of their own. The ones set longest ago make room. */
const LANE_HEIGHT_PROJECTS = 50;
/** What a project, a track or a file can be called by. */
export const STORED_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

/** The heights kept by project, as far as what is stored can be trusted: see `readPrefs`. */
function readLaneHeights(stored: unknown): Prefs['laneHeights'] {
  const projects: [string, Record<ID, number>][] = [];
  for (const [project, tracks] of Object.entries(isRecord(stored) ? stored : {})) {
    const heights = Object.entries(isRecord(tracks) ? tracks : {}).filter(
      (entry): entry is [ID, number] =>
        STORED_ID.test(entry[0]) &&
        typeof entry[1] === 'number' &&
        entry[1] >= LANE_HEIGHT.min &&
        entry[1] <= LANE_HEIGHT.max,
    );
    if (STORED_ID.test(project) && heights.length) projects.push([project, Object.fromEntries(heights)]);
  }
  return Object.fromEntries(projects.slice(-LANE_HEIGHT_PROJECTS));
}

/**
 * `all` with the height one track of a project is to be drawn at for this person. What was kept
 * for tracks the project no longer has goes with the change, and the project counts as the one
 * set last.
 */
export function withLaneHeight(
  all: Prefs['laneHeights'],
  project: string,
  tracks: Readonly<Record<ID, unknown>>,
  track: ID,
  height: number,
): Prefs['laneHeights'] {
  const { [project]: before = {}, ...others } = all;
  if (before[track] === height) return all;
  const kept = Object.entries(before).filter(([id]) => Object.hasOwn(tracks, id));
  return {
    ...Object.fromEntries(Object.entries(others).slice(1 - LANE_HEIGHT_PROJECTS)),
    [project]: { ...Object.fromEntries(kept), [track]: height },
  };
}

/**
 * The lane heights to store from a tab that holds `mine` and last read or wrote `known`, when
 * storage holds `stored` by now. Another tab can have kept heights for the project it shows since
 * then. Those stay: only the projects whose heights were set in this tab are written over them.
 */
export function laneHeightsToStore(
  known: Prefs['laneHeights'],
  mine: Prefs['laneHeights'],
  stored: Prefs['laneHeights'],
): Prefs['laneHeights'] {
  const here = Object.entries(mine).filter(([project, heights]) => heights !== known[project]);
  const own = new Set(here.map(([project]) => project));
  const there = Object.entries(stored).filter(([project]) => !own.has(project));
  return Object.fromEntries([...there, ...here].slice(-LANE_HEIGHT_PROJECTS));
}

/**
 * The stored preferences as they are written, without the lane heights kept for `project`: null
 * when they hold none for it, and there is nothing to write.
 */
export function withoutLaneHeights(stored: string | null, project: string): string | null {
  let raw: unknown;
  try {
    raw = JSON.parse(stored ?? 'null');
  } catch {
    return null;
  }
  if (!isRecord(raw) || !isRecord(raw.laneHeights) || !Object.hasOwn(raw.laneHeights, project)) return null;
  const others = Object.entries(raw.laneHeights).filter(([id]) => id !== project);
  return JSON.stringify({ ...raw, laneHeights: Object.fromEntries(others) });
}

/** How many projects or tracks a list of marks remembers. The ones marked longest ago are forgotten. */
const MARKS = 200;

/** Ids that were marked, as far as what is stored can be trusted. */
function readMarks(stored: unknown): Record<ID, true> {
  const ids = Object.keys(isRecord(stored) ? stored : {}).filter((id) => STORED_ID.test(id));
  return Object.fromEntries(ids.slice(-MARKS).map((id) => [id, true]));
}

/**
 * The stored preferences, as far as they can be trusted. The entry outlives the version that
 * wrote it and can be edited or damaged, so each field is taken only with the right type and a
 * finite, plausible value, and is otherwise the one a first visit starts from. One bad field
 * does not cost the others.
 */
export function readPrefs(stored: string | null): Prefs {
  let raw: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(stored ?? '{}');
    if (parsed && typeof parsed === 'object') raw = parsed as Record<string, unknown>;
  } catch {
    /* not JSON: a first visit */
  }
  const flag = (value: unknown, initial: boolean): boolean => (typeof value === 'boolean' ? value : initial);
  const seconds = (value: unknown, initial: number): number =>
    typeof value === 'number' && value > 0 && value <= 60 ? value : initial;
  // The name of a transition; whether there still is one by that name is checked where it is used.
  const name = (value: unknown, initial: string): string =>
    typeof value === 'string' && /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(value) ? value : initial;
  // The parts there are, in their order. A list that names none of them is no choice.
  const parts = (value: unknown, offered: unknown): AttributePart[] => {
    const chosen = Array.isArray(value) ? value : [];
    // Whoever has never been asked about a part that came later has it with the one it goes with: a look
    // is among the effects of a clip, and what a title looks like goes with where it stands and how large.
    const asked = (part: AttributePart): boolean => Array.isArray(offered) && offered.includes(part);
    const known = ATTRIBUTE_PARTS.filter((part) =>
      chosen.includes(asked(part) ? part : (CAME_LATER[part] ?? part)),
    );
    return known.length ? known : [...ATTRIBUTE_PARTS];
  };
  const scopes = (raw.scopes && typeof raw.scopes === 'object' ? raw.scopes : {}) as Record<string, unknown>;
  return {
    snapping: flag(raw.snapping, true),
    rippleMode: flag(raw.rippleMode, false),
    linkedSelection: flag(raw.linkedSelection, true),
    markersFollow: flag(raw.markersFollow, true),
    compoundsFolded: flag(raw.compoundsFolded, false),
    defaultTransition: name(raw.defaultTransition, FIRST_TRANSITION),
    crossfadeSeconds: seconds(raw.crossfadeSeconds, FIRST_CROSSFADE),
    limiterTold: readMarks(raw.limiterTold),
    trackLines: readMarks(raw.trackLines),
    pasteParts: parts(raw.pasteParts, raw.partsOffered),
    poolSort: POOL_SORTS.find((by) => by === raw.poolSort) ?? 'added',
    // An older version kept three sizes, one of them for all workspaces.
    panels: isRecord(raw.panels) ? readPanels(raw.panels) : oldPanels(raw),
    headerWidth: readHeaderWidth(raw.headerWidth),
    fullHeight: flag(raw.fullHeight, true),
    laneHeights: readLaneHeights(raw.laneHeights),
    stepSound: flag(raw.stepSound, true),
    scopes: {
      waveform: flag(scopes.waveform, true),
      parade: flag(scopes.parade, true),
      vectorscope: flag(scopes.vectorscope, true),
      histogram: flag(scopes.histogram, false),
    },
  };
}

const PREFS_KEY = 'tandem.ui.v1';

const persisted = readPrefs(
  (() => {
    try {
      return localStorage.getItem(PREFS_KEY);
    } catch {
      return null;
    }
  })(),
);

/**
 * A change with what follows from it: a zoom that is not said to be the one that fits is one
 * somebody chose, and selecting something else, or nothing, lets go of a gap and of a volume point.
 * A phone has the panels for editing and no others: wheels and faders are not for a finger.
 */
function whole(patch: Partial<UIState>): Partial<UIState> {
  const follows: Partial<UIState> = {};
  if (patch.ppf !== undefined) follows.fitted = false;
  if (patch.selection || patch.selectedTransition) follows.selectedGap = null;
  if (patch.selection || patch.selectedTransition || patch.selectedGap) follows.selectedPoint = null;
  if (patch.workspace && patch.workspace !== 'edit' && isPhone()) patch = { ...patch, workspace: 'edit' };
  return { ...follows, ...patch };
}

export const useUI = create<UIState>((set, get) => ({
  selection: [],
  takenAlone: null,
  selectedTransition: null,
  selectedGap: null,
  selectedPoint: null,
  seqPath: [],
  tool: 'select',
  snapping: persisted.snapping,
  rippleMode: persisted.rippleMode,
  linkedSelection: persisted.linkedSelection,
  markersFollow: persisted.markersFollow,
  compoundsFolded: persisted.compoundsFolded,
  defaultTransition: persisted.defaultTransition,
  crossfadeSeconds: persisted.crossfadeSeconds,
  limiterTold: persisted.limiterTold,
  trackLines: persisted.trackLines,
  mixerDrawer: null,
  ppf: 4,
  fitted: true,
  scrollX: 0,
  workspace: 'edit',
  libraryTab: 'media',
  librarySearch: '',
  panels: persisted.panels,
  headerWidth: persisted.headerWidth,
  fullHeight: persisted.fullHeight,
  alone: false,
  dock: null,
  dockFolded: false,
  laneHeights: persisted.laneHeights,
  preview: null,
  pair: null,
  snapLine: null,
  dialog: null,
  exportCard: null,
  showSafeAreas: false,
  showGrid: false,
  showStats: false,
  stepSound: persisted.stepSound,
  viewerZoom: 'fit',
  following: null,
  clipboard: [],
  clipboardFps: 0,
  clipboardFrom: null,
  attributes: null,
  pasteParts: persisted.pasteParts,
  sourceAsset: null,
  sourceCue: null,
  sourceMarks: {},
  revealAsset: null,
  revealComment: null,
  revealMarker: null,
  revealEffects: [],
  revealRow: null,
  curveOf: null,
  poolSearch: '',
  poolKind: 'all',
  poolSelection: [],
  poolSort: persisted.poolSort,
  recording: null,
  typing: null,
  scopes: persisted.scopes,

  select: (ids, additive) =>
    set((s) => ({
      selection: additive ? Array.from(new Set([...s.selection, ...ids])) : ids,
      selectedTransition: null,
      selectedGap: null,
      selectedPoint: null,
    })),
  selectAlone: (ids) => {
    get().select(ids);
    set({ takenAlone: get().selection });
  },
  toggleSelect: (id) => {
    const cur = get().selection;
    set({
      selection: cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id],
      selectedTransition: null,
      selectedGap: null,
      selectedPoint: null,
    });
  },
  clearSelection: () => {
    const { selection, selectedTransition, selectedGap, selectedPoint } = get();
    if (selection.length || selectedTransition || selectedGap || selectedPoint)
      set({ selection: [], selectedTransition: null, selectedGap: null, selectedPoint: null });
  },
  set: (patch) => set(whole(patch)),
}));

/**
 * Whether what is done to `ids` is done to the clips linked to them as well: with linked selection on, and not
 * to clips that were taken alone.
 */
export const takesPartners = (
  {
    linkedSelection,
    selection,
    takenAlone,
  }: Pick<UIState, 'linkedSelection' | 'selection' | 'takenAlone'> = useUI.getState(),
  ids: readonly ID[] = selection,
): boolean => linkedSelection && !(takenAlone === selection && ids.every((id) => selection.includes(id)));

// Persist a few layout preferences.
let saveTimer: ReturnType<typeof setTimeout> | undefined;
/** The lane heights as this tab last read or wrote them: see `laneHeightsToStore`. */
let knownHeights = persisted.laneHeights;
useUI.subscribe((s) => {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      const stored = readPrefs(localStorage.getItem(PREFS_KEY)).laneHeights;
      localStorage.setItem(
        PREFS_KEY,
        JSON.stringify({
          snapping: s.snapping,
          rippleMode: s.rippleMode,
          linkedSelection: s.linkedSelection,
          markersFollow: s.markersFollow,
          compoundsFolded: s.compoundsFolded,
          defaultTransition: s.defaultTransition,
          crossfadeSeconds: s.crossfadeSeconds,
          limiterTold: s.limiterTold,
          trackLines: s.trackLines,
          pasteParts: s.pasteParts,
          partsOffered: ATTRIBUTE_PARTS,
          poolSort: s.poolSort,
          panels: s.panels,
          headerWidth: s.headerWidth,
          fullHeight: s.fullHeight,
          laneHeights: laneHeightsToStore(knownHeights, s.laneHeights, stored),
          scopes: s.scopes,
          stepSound: s.stepSound,
        }),
      );
      knownHeights = s.laneHeights;
    } catch {
      /* ignore */
    }
  }, 400);
});

/**
 * Let go of the lane heights kept for a project that has been deleted from this device. They leave
 * what is stored here and now, not with the next save: that one keeps what it finds stored for
 * every project this tab did not size, and the heights may well be from another tab.
 */
export function forgetLaneHeights(project: string): void {
  try {
    const without = withoutLaneHeights(localStorage.getItem(PREFS_KEY), project);
    if (without !== null) localStorage.setItem(PREFS_KEY, without);
  } catch {
    /* storage that cannot be read or written is not kept up to date either */
  }
  const { laneHeights, set } = useUI.getState();
  if (!Object.hasOwn(laneHeights, project)) return;
  set({ laneHeights: Object.fromEntries(Object.entries(laneHeights).filter(([id]) => id !== project)) });
}

export const MIN_PPF = 0.004;
export const MAX_PPF = 60;
export const clampPpf = (v: number): number => Math.min(MAX_PPF, Math.max(MIN_PPF, v));
