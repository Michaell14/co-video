import {
  Aperture,
  AudioLines,
  Blend,
  CircleAlert,
  CloudUpload,
  Copy,
  FileWarning,
  Film,
  Gauge,
  Image as ImageIcon,
  Layers,
  Layers2,
  Link2,
  Shapes,
  Snowflake,
  Sparkles,
  Square,
  SquareDashed,
  SquareStack,
  TriangleAlert,
  Type,
  Unlink2,
  VolumeOff,
  VolumeX,
} from 'lucide-react';
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  addCompoundToTimeline,
  addGenerator,
  addTrack,
  adjacentNext,
  adjacentPrev,
  applyEdits,
  clamp,
  clipColor,
  clipEnd,
  clipsOnTrack,
  cutTransitionWindow,
  duckingOnTrack,
  effectsOf,
  fpsOf,
  isRefused,
  LABEL_COLORS,
  lookOf,
  MAIN,
  maxTransitionDuration,
  missesSound,
  neighbors,
  overlappingClips,
  RAMP_SHAPE_NAMES,
  rippleCloseGap,
  rippleTrim,
  rollEdit,
  separateClips,
  sequenceEnd,
  sequenceOf,
  shapeOf,
  slideClips,
  slideRange,
  slipClips,
  slipRange,
  snapPoints,
  snapTo,
  splitClips,
  timelineStart,
  trackKindFor,
  trimClips,
  trimRange,
  transitionRepeats,
  withLinked,
  type Clip,
  type Ducking,
  type ClipType,
  type Edge,
  type Edit,
  type ID,
  type OpResult,
  type Placement,
  type Project,
  type RampShape,
  type Track,
} from '@tandem/core';
import { decoderGap } from '@tandem/engine';
import {
  useArriving,
  usePeers,
  useProject,
  useSession,
  useSessionMeta,
  useTimelineSettings,
} from '../../session/hooks';
import { partsInWords } from '../../state/attributes';
import { cmd, effectiveSelection, revealFrame, withMarkers } from '../../state/commands';
import { refusalNotice } from '../../state/access';
import { withCaptions } from '../../state/captionRipple';
import {
  edgeCuts,
  edgeRange,
  replaceEdits,
  transitionTarget,
  trimSpans,
  type Cut,
  type RippleSpan,
} from '../../state/edits';
import {
  asHeard,
  CROSSFADE,
  crossedAt,
  crossfadeDrop,
  crossfadeSpoken,
  crossfadeState,
  fadeHeld,
  fadeTakenTo,
  FOR_PICTURES,
  FOR_SOUNDS,
  NO_CUT_TO_FADE,
  secondsShown,
  transitionLength,
  type CrossfadeState,
  type FadeHeld,
} from '../../state/crossfades';
import { duckEntry, ducks, soundTracksOf } from '../../state/ducking';
import { CrossfadeBar } from './CrossfadeBar';
import type { Arrival } from '../../session/arriving';
import { useSpeech } from '../../session/useSpeech';
import { gapAt, gapBefore } from '../../state/gaps';
import { driftOf, driftSpoken, driftText } from '../../state/inSync';
import type { Lost } from '../../state/makeWay';
import { arrivalNotice, mediaAvailable } from '../../state/media';
import { hasPicture } from '../../state/looks';
import { cutPair, endsPair, neighboursPair, showPair, type Pair } from '../../state/pair';
import { commit } from '../../state/props';
import { onlyCompound } from '../../state/sequences';
import { shortcutOf, spaceOperates } from '../../state/shortcuts';
import { areSoundAlone } from '../../state/soundAlone';
import { lettingGo } from '../../state/takenAway';
import { ATTRIBUTE_PARTS, useUI } from '../../state/ui';
import { cx, isMac, openContextMenu, tip, toast, type MenuEntry } from '../../ui/core';
import { CARRIED_BELOW, insideRect, onDrop, refuseDrop, useDrag, type DragPayload } from '../../ui/dnd';
import { isTextEntry, usingKeyboard } from '../../ui/layers';
import {
  faultChip,
  pictureLossChip,
  pictureLossNotice,
  soundLossChip,
  soundLossNotice,
} from '../library/fault';
import { filesLoad, lengthOf } from '../library/pool';
import { editEntry, useCanEdit } from './access';
import {
  chipsOf,
  chipsThatFit,
  compoundFacts,
  nameFits,
  type ChipId,
  type CompoundFacts,
} from './compoundChips';
import { compoundFit, compoundRefusal } from './compoundDrop';
import { arrivalFor } from './compoundLook';
import {
  describeClip,
  describeGap,
  describePlace,
  describeSelection,
  describeTransition,
  rampSpeeds,
} from './describe';
import { EdgeScroller, laneAxis, timeAxis } from './edgeScroll';
import { slipFrom, stands, whyLost } from './holding';
import { keyframeRange, keyframeTimes, moveKeyframes, removeKeyframes } from './keyframes';
import {
  cutToSnapTo,
  filesGoBetween,
  filesRefused,
  landMove,
  landNew,
  NO_ROOM,
  roomFor,
  underIds,
  type DropRules,
  type Landing,
  type Lands,
  type Load,
  type Spot,
} from './landing';
import { barFaults, isMedia, lacksMedia, undecodable, type BarMarks } from './laneBars';
import { LanePainter, samePicture, type LanePicture } from './lanePainter';
import {
  ARRIVAL_MIN_W,
  BAR_W,
  clipAt,
  clipUnder,
  clipWidth,
  isBar,
  LABEL_MIN_W,
  LANE_GAP,
  laneAt,
  LANES_TAIL,
  layoutLanes,
  NARROW_W,
  type Lane,
} from './layout';
import {
  clipBody,
  levelAt,
  levelDragged,
  levelHit,
  levelPatch,
  levelText,
  type ClipBody,
  type LevelHit,
} from './levelLine';
import {
  lineHeld,
  lineHit,
  lineLevel,
  lineLost,
  linePatch,
  lineTaken,
  type LineHit,
  type LineHold,
} from './trackLine';
import { VolumeLine } from './VolumeLine';
import { laneShift } from './moves';
import { renameCompound } from './renameCompound';
import { gravestGap, type LossKind } from './pictureLoss';
import { gravest } from './soundLoss';
import { slipOf, slippedClip, trimText, whyNoSlip, type Trimming } from './trimLabel';

const ICONS: Record<ClipType, typeof Film> = {
  video: Film,
  image: ImageIcon,
  audio: AudioLines,
  text: Type,
  shape: Shapes,
  solid: Square,
  adjustment: Layers,
};

/** The icon of each chip of a compound clip. */
const CHIP_ICONS: Record<ChipId, typeof Film> = {
  missing: CircleAlert,
  loop: TriangleAlert,
  deep: TriangleAlert,
  part: TriangleAlert,
  offline: CircleAlert,
  arriving: CloudUpload,
  undecodable: FileWarning,
  overlap: Layers2,
  sync: Unlink2,
  silent: VolumeX,
  unheard: VolumeOff,
  lost: TriangleAlert,
  empty: SquareDashed,
  freeze: Snowflake,
  speed: Gauge,
  uses: Copy,
  linked: Link2,
  effects: Sparkles,
  look: Aperture,
  graded: Blend,
};

/**
 * The nearest a fade handle at rest comes to its end of the clip, in CSS pixels. A clip without a
 * fade would have the handle on its very edge, half cut off and under the trim handle that is
 * there. While it is being dragged the handle is where the fade ends, wherever that is.
 */
const FADE_INSET = 12;
/** How high the words beside the pointer are, one line of them (`.drop-mode`), in CSS pixels. */
const TIP_HEIGHT = 18;
/** How far from its end of the clip the handle of a fade `length` pixels long is drawn. */
const fadeHandleAt = (length: number, dragged: boolean): number =>
  dragged ? length : Math.max(FADE_INSET, length);

type Drag =
  | {
      kind: 'move';
      ids: ID[];
      /** The clip that was taken hold of, which stays under the pointer whatever others do. */
      anchor: ID;
      /** How far behind its beginning the pointer took hold of it, in frames. */
      grip: number;
      x0: number;
      y0: number;
      moved: boolean;
      /**
       * What the press does to the selection when it turns out to be a click: select this clip
       * alone, or take it out of the selection. Until then the selection is what is being moved.
       */
      click: 'only' | 'remove' | null;
      /**
       * The track that dragging past the outermost lane opens. It is made once so its lane keeps
       * its identity, and is part of the plan only while the pointer is out there.
       */
      newTrack?: { edits: Edit[]; trackId: ID };
      /** The ids that copies of the clips have in the preview and are made under, with Alt. */
      copies?: ID[];
      /** The same for the tracks that are made for sounds whose place is taken. */
      made?: ID[];
    }
  | {
      kind: 'trim';
      /** The clip whose edge was taken hold of, and all that are trimmed with it. */
      id: ID;
      ids: ID[];
      edge: Edge;
      /** How far behind the edge the pointer took hold of it, in frames. */
      grip: number;
      restore: number;
      /**
       * The cuts a roll moves: the one that was taken hold of and, with linked selection on, the
       * cuts of its linked clips that lie at the same frame.
       */
      roll: Cut[] | null;
      ripple: boolean;
      /**
       * Frames the edge is moved by, from where it is in the project now, as of the last pointer
       * position and after limits and snapping.
       */
      delta: number;
      /** What the pointer alone asked for. */
      wanted: number;
      /** It has gone somewhere, and since then it says beside the pointer by how much it trims. */
      told?: boolean;
    }
  | {
      kind: 'slip';
      ids: ID[];
      /** The clips as they were when they were taken hold of: see `slipFrom`. */
      from: Clip[];
      x0: number;
      /** Frames the clips go on by in their files, as far as they can, and what the pointer asked for. */
      delta: number;
      wanted: number;
      told?: boolean;
    }
  | {
      kind: 'slide';
      /** The clip that was taken hold of, which stays under the pointer, and all that are slid with it. */
      id: ID;
      ids: ID[];
      /** How far behind its beginning the pointer took hold of it, in frames. */
      grip: number;
      delta: number;
      wanted: number;
      told?: boolean;
    }
  | {
      kind: 'fade';
      id: ID;
      side: 'in' | 'out';
      /** The frame the pointer took hold at, counted from the end of the clip the fade is at. */
      f0: number;
      x0: number;
      /**
       * The length of fade, in frames, that the handle stood for where it was taken hold of. For
       * a fade shorter than `FADE_INSET` that is more than the fade itself.
       */
      from: number;
      moved: boolean;
      /** The cut at that end as it was, for a fade that is taken over it and becomes a crossfade. */
      cut: FadeHeld;
      /** The clip that has the crossfade this drag has made, while it has made one. */
      crossed: ID | null;
    }
  /**
   * `f0` counts from the end of the clip the transition is at, as it does for a fade. `base` is how
   * long it was, and `to` how long the drag has made it.
   */
  | { kind: 'trans'; id: ID; side: 'in' | 'out'; f0: number; base: number; to: number }
  | {
      kind: 'keyframe';
      id: ID;
      /** Where the keyframes that are held stand now, in frames from the clip's start. */
      t: number;
      /** Where they stood when they were taken hold of, and the clip's frame the pointer was at. */
      t0: number;
      f0: number;
      x0: number;
      moved: boolean;
    }
  | {
      kind: 'level';
      id: ID;
      /** The volume keyframe that is held, by its time. Null when it is the level of the whole clip. */
      t: number | null;
      /** That keyframe was made by this press. */
      added: boolean;
      /** The level when it was taken hold of and the level it has been taken to, in decibels. */
      from: number;
      db: number;
      x0: number;
      y0: number;
      body: ClipBody;
      moved: boolean;
      /**
       * What the press turns into when it goes sideways, or nowhere: the move, or the click, that
       * it would have been anywhere else on the clip. The line of a clip runs right where the
       * clip is taken hold of, and must not be in the way of that.
       */
      otherwise: Extract<Drag, { kind: 'move' }> | null;
    }
  | {
      /** The volume line of a track, or a point on it. */
      kind: 'line';
      hold: LineHold;
      f0: number;
      x0: number;
      y0: number;
      body: ClipBody;
      moved: boolean;
      /**
       * The press, for when it is a click or goes sideways and so was not for the line, which runs
       * right across the clips and the space between them. Null when it is on a point.
       */
      beside: Pressed | null;
    }
  | { kind: 'marquee'; x0: number; y0: number; keep: ID[]; moved: boolean; frame: number; gap: ID | null }
  | { kind: 'pan'; x0: number; scroll0: number };

interface Props {
  lanes: Lane[];
  height: number;
  width: number;
  live: Project;
}

/** What a drag reads from a pointer event, kept so the drag can be run again without one. */
interface Pointer {
  clientX: number;
  clientY: number;
  altKey: boolean;
  shiftKey: boolean;
  /** Ctrl or ⌘ is down: what is dropped goes in between the clips there instead of over them. */
  insert: boolean;
}

/** What of a press the lanes go by. */
type Pressed = Pick<
  React.PointerEvent,
  | 'button'
  | 'target'
  | 'clientX'
  | 'clientY'
  | 'altKey'
  | 'shiftKey'
  | 'ctrlKey'
  | 'metaKey'
  | 'pointerId'
  | 'pointerType'
> & { currentTarget: Pick<Element, 'setPointerCapture'> };

const pointerOf = (e: React.PointerEvent): Pointer => ({
  clientX: e.clientX,
  clientY: e.clientY,
  altKey: e.altKey,
  shiftKey: e.shiftKey,
  insert: e.ctrlKey || e.metaKey,
});

/**
 * The modifier keys that are down, as the last key or pointer event anywhere in the window had
 * them. A drag from the library is run by the library and says only where the pointer is, and a
 * key pressed or let go while the pointer holds still changes what a drop will do all the same.
 */
const held = { alt: false, insert: false };
/** How many times a key or a pointer button has gone down: tells one press from the next. */
let presses = 0;
/** Set while a clip is being given focus by script, on behalf of a key. */
let focusing = false;

/** Give a clip the keyboard as Tab would: from here on the arrow keys go from clip to clip. */
export function focusClip(el: HTMLElement, options?: FocusOptions): void {
  focusing = true;
  el.focus(options);
  focusing = false;
}
if (typeof window !== 'undefined') {
  const note = (e: KeyboardEvent | PointerEvent | DragEvent) => {
    held.alt = e.altKey;
    held.insert = e.ctrlKey || e.metaKey;
    if (e.type === 'keydown' || e.type === 'pointerdown') presses++;
  };
  // While the browser runs a drag, of files from the computer, there are neither keys nor pointer
  // events, and it is the events of that drag that say which keys are down.
  const all = ['keydown', 'keyup', 'pointerdown', 'pointermove', 'pointerup', 'dragover', 'drop'] as const;
  for (const type of all) {
    window.addEventListener(type, note, true);
  }
}

/**
 * How the view follows a drag that is held at its edge: not at all, along the time axis, or
 * through the lanes as well when there are more of them than fit.
 */
type Follow = 'none' | 'time' | 'both';

type DropHint = { clipId: ID; side: 'in' | 'out' | 'all' };

type AddTrack = Extract<Edit, { op: 'addTrack' }>;

/** Where the clips that are being moved would land. */
interface MovePlan {
  landing: Landing;
  /** What to show, and what to commit. */
  preview: Edit[];
  commit: Edit[];
  /** The frame the snap line is at. */
  line: number | null;
  /** Where each clip comes to lie, for the others in the project to see. */
  placements: Placement[];
  /** A track that should be in view: one the drag has opened, or another than the pointer is on. */
  opened: ID | null;
}

/** Where something dragged in from the library would land. */
interface DropPlan {
  /** Every track this drag has opened so far, whether or not the plan still uses it. */
  tracks: AddTrack[];
  /** What to show and to commit: the clips and only the tracks they sit on. */
  edits: Edit[];
  select?: ID[];
  hint?: DropHint;
  line?: number | null;
  /**
   * A track opened by this drag that holds all it would add, and so is worth scrolling to, or the one
   * a sound goes to for which there is no room under the pointer.
   */
  opened?: ID;
  /** The clip whose media the dropped file takes the place of, when the drop is that. */
  replace?: ID;
  /** What the drop does to time when it pushes clips along, for the markers that follow them. */
  spans?: RippleSpan[];
  /** The clips it takes the place of, whole or for the most part. */
  lost?: Lost[];
  /** What kind of drop this is, when something happens to what is there. */
  mode?: string;
  /** It makes room, and with Ctrl or ⌘ it would replace what is there. */
  orReplaces?: boolean;
  /** The other way round. */
  orInserts?: boolean;
  /** Why nothing can be dropped here: said when it is dropped all the same. */
  refused?: string;
  /** Where files from the computer are to be laid down, and the lane that is to show it. */
  spot?: Spot;
  lane?: ID;
}

/** Whether files of these types belong on a lane. One of a type that nobody knows can be anything. */
const takes = ({ track }: Lane, types: readonly string[]): boolean => {
  const known = types.filter((type) => /^(video|audio|image)\//.test(type));
  const fit = track.kind === 'video' ? /^(video|image)/ : /^(video|audio)/;
  return !known.length || known.some((type) => fit.test(type));
};

const isAddTrack = (e: Edit): e is AddTrack => e.op === 'addTrack';

/** Those of `cuts` that are still cuts in `p`. */
const standingCuts = (p: Project, cuts: Cut[]): Cut[] => cuts.filter((cut) => stands(p, cut));

/** The clips a drag changes, by id: they have to be there, on unlocked tracks, for as long as it lasts. */
const heldBy = (d: Drag | null): ID[] => {
  switch (d?.kind) {
    case 'move':
    case 'trim':
    case 'slip':
    case 'slide':
      return d.ids;
    case 'fade':
    case 'trans':
    case 'keyframe':
    case 'level':
      return [d.id];
    default:
      return [];
  }
};

/** Whether a drag has gone anywhere yet, or is still only a press. */
const begun = (d: Drag): boolean => {
  if (d.kind === 'trim' || d.kind === 'slip' || d.kind === 'slide') return d.wanted !== 0;
  return 'moved' in d ? d.moved : d.kind === 'trans';
};

/** Whether a drag changes the project as it goes. The others do when they are let go of. */
const writes = (d: Drag): boolean => d.kind === 'fade' || d.kind === 'trans' || d.kind === 'keyframe';

/** The compound clips that are open, one inside the other, by their sequences. */
const wayIn = (): ID[] => useUI.getState().seqPath.map((level) => level.seq);

export function Lanes({ lanes, height, width, live }: Props) {
  const session = useSession();
  const editable = useCanEdit();
  const ppf = useUI((s) => s.ppf);
  const scrollX = useUI((s) => s.scrollX);
  const selection = useUI((s) => s.selection);
  const selectedTransition = useUI((s) => s.selectedTransition);
  const tool = useUI((s) => s.tool);
  const snapLine = useUI((s) => s.snapLine);
  const selectedGap = useUI((s) => s.selectedGap);
  const selectedPoint = useUI((s) => s.selectedPoint);
  const trackLines = useUI((s) => s.trackLines);
  const everyone = usePeers();
  // Of the others the ones on this timeline: what someone does on another has no place here.
  const peers = useMemo(
    () => everyone.filter((peer) => (peer.seq ?? MAIN) === live.seq),
    [everyone, live.seq],
  );
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  /** Where the pointer last was during the drag in progress. */
  const pointer = useRef<Pointer | null>(null);
  /** The clips the drag in progress holds, as they were when it was last looked at. */
  const holding = useRef<Clip[]>([]);
  /** Set while the drag in progress is being carried on: what it writes itself is no news to it. */
  const judging = useRef(false);
  /** Set while something from the library is dragged over the lanes: the tracks it has opened. */
  const drop = useRef<{ tracks: AddTrack[] } | null>(null);
  /** A track the drag in progress has opened and that should be in view. */
  const [opened, setOpened] = useState<ID | null>(null);
  /**
   * How far the body has been scrolled to show that track, and where it stood when last looked
   * at. The distance is kept rather than the place to go back to, so that scrolling the lanes by
   * wheel meanwhile counts: for what the pointer is over, and when the lanes go back.
   */
  const reveal = useRef<{ by: number; seen: number } | null>(null);
  /** Runs the drag in progress again where the pointer last was. */
  const rerun = useRef<() => void>(() => {});
  /** The line that shows where the blade would cut. It is placed by hand, on every pointer move. */
  const blade = useRef<HTMLDivElement>(null);
  /** Says beside the pointer what a drop will do when a modifier key makes it something else. */
  const modeTip = useRef<HTMLDivElement>(null);
  const [marquee, setMarquee] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [dropHint, setDropHint] = useState<DropHint | null>(null);
  /** The lane that files from the computer, held over it, would be laid down on. */
  const [dropLane, setDropLane] = useState<ID | null>(null);
  /** The fade handle that is held, and whether it has been taken anywhere yet. */
  const [fading, setFading] = useState<{ id: ID; side: 'in' | 'out'; moved: boolean } | null>(null);
  const selectedSet = useMemo(() => new Set(selection), [selection]);
  /** The gap that is selected, as it is by now: somebody else can have closed it. */
  const gap = gapBefore(live, selectedGap);
  const settings = useTimelineSettings(live.settings);
  const { offline, awaited } = useAwayAssets(live.assets);
  const faultsVersion = useSyncExternalStore(session.thumbs.subscribeFaults, session.thumbs.getFaultsVersion);
  // Empty unless two people placed clips on the same frames at the same moment.
  const overlapping = useMemo(() => overlappingClips(live), [live.clips, live.tracks]); // eslint-disable-line react-hooks/exhaustive-deps
  /** The clip that has the keyboard, and whether the keyboard brought it there or a press of the pointer. */
  const [focus, setFocus] = useState<{ id: ID; keyboard: boolean } | null>(null);
  /** The clip that had the keyboard last: where Tab comes back to. */
  const [lastFocus, setLastFocus] = useState<ID | null>(null);
  /** A clip that is to be given the keyboard as soon as it is drawn. */
  const wantFocus = useRef<ID | null>(null);
  /**
   * The key press (as counted by `presses`) that was made on a clip the keyboard had come to, if
   * the last press was one, with the clip and the selection as they were then: where that key
   * takes the selection, focus follows, and it is not lost if the key takes the clip away.
   */
  const carry = useRef<{ press: number; clip: Clip; seq: ID; selection: ID[] } | null>(null);
  /**
   * The clip the keyboard was last brought to. Focus that comes back to it by itself (its menu
   * closes, the window returns) finds it as it was; a press of the pointer forgets it.
   */
  const walked = useRef<ID | null>(null);
  /** A clip too narrow for an element of its own that is given one, because the keyboard goes there. */
  const [summoned, setSummoned] = useState<ID | null>(null);
  /** The clip of that kind the press in progress is on. */
  const pressedBar = useRef<ID | null>(null);
  /** What the selection is, in words, after the keyboard changed it. */
  const [said, setSaid] = useState('');

  const ui = () => useUI.getState();
  const store = () => session.store.get();
  const playhead = () => Math.floor(session.player?.getFrame() ?? 0);

  const toFrame = (clientX: number): number => {
    const r = ref.current!.getBoundingClientRect();
    return (clientX - r.left + ui().scrollX) / ui().ppf;
  };
  const toY = (clientY: number): number => clientY - ref.current!.getBoundingClientRect().top;
  /**
   * The clip under the pointer, whether or not it has an element that could be hit. The browser gives
   * the press of a finger to something near it that can be pressed, and to a bar without an element it
   * cannot give it: a bar that is right under the finger comes before what the event is aimed at.
   */
  const under = (e: {
    target: EventTarget | null;
    clientX: number;
    clientY: number;
    pointerType?: string;
  }): Clip | null => {
    const { ppf } = ui();
    const at = (hit: EventTarget | null): Clip | null =>
      clipUnder(store(), lanes, hit, toFrame(e.clientX) * ppf, toY(e.clientY), ppf);
    const bar = e.pointerType === 'touch' ? at(document.elementFromPoint(e.clientX, e.clientY)) : null;
    return bar && isBar(bar, ppf) ? bar : at(e.target);
  };
  /** The element the lanes scroll in when there are more of them than fit. */
  const body = (): HTMLElement | null => ref.current?.closest<HTMLElement>('.tl__body') ?? null;
  /**
   * Where the lanes are in the window, and how far down they are in view. While a step of a drag is
   * carried out it is what it was at its beginning (`standing`): once the step has changed anything,
   * the browser lays the whole page out anew for whoever asks.
   */
  const place = (): { at: DOMRect; cut: number } => ({
    at: ref.current!.getBoundingClientRect(),
    cut: body()?.getBoundingClientRect().bottom ?? Infinity,
  });
  const standing = useRef<ReturnType<typeof place> | null>(null);
  /** Take note of where the lanes stand, for when a track that was scrolled to is given up. */
  const noteScroll = () => {
    const el = body();
    if (reveal.current && el) reveal.current.seen = el.scrollTop;
  };
  /**
   * The pointer's height in the lanes as they lie without the scrolling done to show a track the
   * drag opened. Bringing that track into view moves every lane, and what the pointer is over
   * must not change because of that. Any other scrolling counts: the lanes really are elsewhere.
   */
  const laneY = (clientY: number): number => {
    noteScroll();
    return toY(clientY) - (reveal.current?.by ?? 0);
  };

  /** The part of the lanes that is on screen: the body they scroll in cuts them off above and below. */
  const viewRect = (): DOMRect | null => {
    const el = ref.current;
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const around = body()?.getBoundingClientRect();
    if (!around) return r;
    const top = Math.max(r.top, around.top);
    return new DOMRect(r.left, top, r.width, Math.max(0, Math.min(r.bottom, around.bottom) - top));
  };

  const scroller = useMemo(
    () =>
      new EdgeScroller(
        [
          timeAxis(
            () => ref.current,
            () => useUI.getState().preview ?? session.store.get(),
          ),
          // Under the last lane lie the gap that follows every lane and the room after that.
          laneAxis(() => ref.current?.closest<HTMLElement>('.tl__body') ?? null, LANE_GAP + LANES_TAIL),
        ],
        () => rerun.current(),
      ),
    [session],
  );
  useEffect(() => () => scroller.stop(), [scroller]);
  useEffect(() => () => showPair(null), []);

  // A track opened by the drag in progress can lie outside the scrolled view (a new audio lane is
  // added below the last one): bring it into view once it has been laid out. When the drag gives
  // the track up again, the lanes go back to where they were.
  useLayoutEffect(() => {
    const el = body();
    if (!el) return;
    if (!opened) {
      if (reveal.current) el.scrollTop = reveal.current.seen - reveal.current.by;
      reveal.current = null;
      return;
    }
    const lane = lanes.find((l) => l.track.id === opened);
    if (!lane) return;
    const from = el.scrollTop;
    let to = from;
    if (lane.top - LANE_GAP < to) to = Math.max(0, lane.top - LANE_GAP);
    else if (lane.top + lane.height + LANE_GAP > to + el.clientHeight)
      to = lane.top + lane.height + LANE_GAP - el.clientHeight;
    if (to === from) return;
    el.scrollTop = to;
    // What the body did is read back: it may not have gone all the way.
    const r = (reveal.current ??= { by: 0, seen: from });
    r.by += el.scrollTop - from;
    r.seen = el.scrollTop;
  }, [lanes, opened]);

  /** The frame the blade cuts at for a pointer at frame `f`: the playhead, when that is close by. */
  const cutFrame = (f: number): number => {
    const at = Math.round(f);
    const ph = playhead();
    return ui().snapping && Math.abs(at - ph) * ui().ppf < 8 ? ph : at;
  };

  /**
   * The frame a click on empty space at frame `f` goes to: the end of the timeline, when that is
   * close by. The playhead can stand past it, and a click just beside the last clip asks for its end.
   */
  const atTheEnd = (f: number): number => {
    const at = Math.round(f);
    const end = sequenceEnd(store());
    return ui().snapping && Math.abs(at - end) * ui().ppf < 8 ? end : at;
  };

  /** Show where a press of the blade would cut the clip under the pointer, if it would cut one. */
  const showCut = (e: React.PointerEvent) => {
    const line = blade.current;
    if (!line) return;
    const clip = under(e);
    const lane = clip && lanes.find((l) => l.track.id === clip.trackId);
    if (!lane || lane.track.locked || !session.canEdit) {
      line.style.visibility = 'hidden';
      return;
    }
    const x = cutFrame(toFrame(e.clientX)) * ui().ppf - ui().scrollX;
    line.style.transform = `translate3d(${x}px, ${lane.top}px, 0)`;
    line.style.height = `${lane.height}px`;
    line.style.visibility = 'visible';
  };
  // The line stands where the pointer last was: once the lanes move under it, it says nothing true.
  useEffect(() => {
    if (blade.current) blade.current.style.visibility = 'hidden';
  }, [scrollX, ppf, lanes]);

  /**
   * Snap `edges` (already offset by the raw delta) to nearby cut points and to the playhead at
   * `head`. Returns the correction. `lands` is where something that is dropped begins: a cut between
   * two clips there, or the beginning of a shot, comes before everything else that is near, because
   * that is where it goes in between them.
   */
  const snap = (
    p: Project,
    moving: ReadonlySet<ID>,
    edges: number[],
    disabled: boolean,
    { head = playhead(), lands }: { head?: number; lands?: Lands } = {},
  ): { adjust: number; line: number | null } => {
    if (!ui().snapping || disabled) return { adjust: 0, line: null };
    const threshold = 8 / ui().ppf;
    const cut = lands ? cutToSnapTo(p, lands, threshold) : null;
    if (lands && cut !== null) return { adjust: cut - lands.frame, line: cut };
    const pts = snapPoints(p, moving, [head]);
    let best: { adjust: number; line: number } | null = null;
    for (const e of edges) {
      const s = snapTo(e, pts, threshold);
      if (s !== null && (!best || Math.abs(s - e) < Math.abs(best.adjust))) best = { adjust: s - e, line: s };
    }
    return best ?? { adjust: 0, line: null };
  };

  /**
   * Show beside the pointer what the drop in progress would do, or with `null` take that away. One
   * that makes room says too, more quietly, which key replaces instead: nobody would look for it.
   */
  const showMode = (
    text: string | null,
    at?: { clientX: number; clientY: number },
    { orReplaces, orInserts }: Partial<Pick<Landing, 'orReplaces' | 'orInserts'>> = {},
  ) => {
    const el = modeTip.current;
    if (!el || !ref.current) return;
    if (text === null || !at) {
      el.style.visibility = 'hidden';
      return;
    }
    const { at: r, cut } = standing.current ?? place();
    // Only what is another one: whatever is written here is laid out again.
    if (el.textContent !== text) el.textContent = text;
    if (el.dataset.limit !== undefined) delete el.dataset.limit;
    const or = orReplaces ? 'overwrites' : orInserts ? 'inserts' : null;
    const key = or && `${isMac ? '⌘' : 'Ctrl'} ${or}`;
    if (key === null) delete el.dataset.or;
    else if (el.dataset.or !== key) el.dataset.or = key;
    // To the right of the pointer, for as long as there is room for all of it. How wide it is (100%)
    // is the browser's to say when it draws it, and nothing that is asked for here.
    const x = `min(${at.clientX - r.left + 14}px, ${r.width - 4}px - 100%)`;
    // Under it, or over it where the lanes are cut off just below: on the last one in view. What comes
    // from the library has its name under the pointer, which would lie over the words.
    const { payload } = useDrag.getState();
    const under = payload && payload.kind !== 'files' ? CARRIED_BELOW : 18;
    const y = at.clientY + under + TIP_HEIGHT > cut ? -8 - TIP_HEIGHT : under;
    el.style.transform = `translate3d(${x}, ${at.clientY - r.top + y}px, 0)`;
    el.style.visibility = 'visible';
  };

  /**
   * Say beside the pointer by how much the drag in progress trims, and show in the viewer what is on
   * both sides of a cut, from the first change on: a press alone changes nothing on the screen.
   */
  const tellTrim = (
    d: Extract<Drag, { told?: boolean }>,
    at: Pointer,
    what: Trimming,
    limits: { min: number; max: number },
    pair?: (p: Project) => Pair | null,
  ): void => {
    d.told ||= d.wanted !== 0;
    if (!d.told) return;
    // Where a drag stops because it has snapped to something, there is room for more.
    const limited = d.wanted < limits.min || d.wanted > limits.max;
    showMode(trimText(what, d.delta, store().settings, limited), at);
    if (limited && modeTip.current) modeTip.current.dataset.limit = '';
    if (pair) showPair(pair(ui().preview ?? store()));
  };

  const setPreview = (edits: Edit[] | null, line: number | null = null) => {
    if (!edits) ui().set({ preview: null, snapLine: null });
    else ui().set({ preview: edits.length ? applyEdits(store(), edits) : null, snapLine: line });
  };

  /**
   * What of a level line is under the pointer, where the line can be taken hold of: on a selected
   * sound clip of an unlocked track, with the selection tool, by someone who may edit. The line
   * of a clip that is not selected is left alone, so that a clip is taken from anywhere on it as
   * it always was, and selected first to work on its level.
   */
  const levelUnder = (e: Pressed | React.PointerEvent): { id: ID; hit: LevelHit; body: ClipBody } | null => {
    if (tool !== 'select' || !session.canEdit) return null;
    const id = (e.target as HTMLElement).closest<HTMLElement>('[data-clip]')?.dataset.clip;
    const clip = id ? store().clips[id] : undefined;
    const lane = clip && lanes.find((l) => l.track.id === clip.trackId);
    if (!clip || !lane || lane.track.locked || !selectedSet.has(clip.id)) return null;
    if (ui().trackLines[clip.trackId]) return null;
    const body = clipBody(lane.height);
    const row = clipsOnTrack(store(), clip.trackId);
    const heard = asHeard(row, row.indexOf(clip));
    const hit = levelHit(heard, toFrame(e.clientX) - clip.start, toY(e.clientY) - lane.top, body, ui().ppf);
    return hit && { id: clip.id, hit, body };
  };

  /**
   * Let the pointer show that it is on a level line, which a press there moves or, with `adding`,
   * adds a keyframe to.
   */
  const showLevel = (on: boolean, adding = false) => {
    const el = ref.current;
    if (!el) return;
    if (on) el.dataset.level = adding ? 'add' : 'move';
    else delete el.dataset.level;
  };

  /**
   * What of the volume line of a track is under the pointer, where the line is shown and can be taken
   * hold of. A handle of a clip comes before the line, which can be had anywhere else, but not before
   * a point, which cannot.
   */
  const lineUnder = (
    e: Pick<React.MouseEvent, 'target' | 'clientX' | 'clientY' | 'shiftKey'>,
    touch = false,
  ): { track: Track; hit: LineHit; body: ClipBody } | null => {
    if (tool !== 'select' || !session.canEdit) return null;
    const y = toY(e.clientY);
    const lane = lanes.find((l) => y >= l.top && y <= l.top + l.height);
    if (!lane || lane.track.locked || !ui().trackLines[lane.track.id]) return null;
    const p = store();
    const track = p.tracks[lane.track.id];
    if (!track) return null;
    const body = clipBody(lane.height);
    const view = { ppf: ui().ppf, fps: fpsOf(p.settings) };
    const hit = lineHit(track, toFrame(e.clientX), y - lane.top, body, view, touch);
    if (!hit || (!hit.key && (e.shiftKey || (e.target as HTMLElement).closest('[data-handle]')))) return null;
    return { track, hit, body };
  };

  /** Let the pointer show what a press on the volume line of a track does there. */
  const showLine = (what: 'point' | 'move' | 'add' | 'held' | null) => {
    const el = ref.current;
    if (!el) return;
    if (what) el.dataset.line = what;
    else delete el.dataset.line;
  };

  /** Take hold of the volume line of a track, or of a point on it, which is then the one selected. */
  const holdLine = (e: Pressed, { track, hit, body }: NonNullable<ReturnType<typeof lineUnder>>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const fps = fpsOf(store().settings);
    const hold = lineHeld(track, hit, fps, e.ctrlKey || e.metaKey);
    const { button, target, clientX, clientY, altKey, shiftKey, ctrlKey, metaKey } = e;
    const { pointerId, pointerType } = e;
    const keys = { altKey, shiftKey, ctrlKey, metaKey };
    const pressed = { button, target, clientX, clientY, ...keys, pointerId, pointerType };
    drag.current = {
      kind: 'line',
      hold,
      f0: toFrame(clientX),
      x0: clientX,
      y0: clientY,
      body,
      moved: false,
      // The lanes hold the pointer already when it is taken for a press beside the line.
      beside: hold.point ? null : { ...pressed, currentTarget: { setPointerCapture: () => {} } },
    };
    showLine(hold.point ? 'held' : 'move');
    if (!hold.point) return;
    ui().set({
      selection: [],
      selectedTransition: null,
      selectedPoint: { trackId: track.id, t: hold.keys[0].t },
    });
    const made = hold.added && linePatch(track, hold, fps);
    if (made) setPreview([{ op: 'updateTrack', id: track.id, patch: made.patch }]);
  };

  /** What decides whether a drop makes room or replaces, with `other` for whether Ctrl or ⌘ is down. */
  const rules = (other: boolean): DropRules => ({
    ripple: ui().rippleMode,
    other,
    linked: ui().linkedSelection,
  });

  // ─────────────────────────────────────────────────────── move planning ──
  const planMove = (d: Extract<Drag, { kind: 'move' }>, e: Pointer): MovePlan | null => {
    const base = store();
    const moving = new Set(d.ids);
    const clips = d.ids.map((id) => base.clips[id]).filter(Boolean);
    const anchor = base.clips[d.anchor];
    if (!clips.length || !anchor) return null;

    // Vertical: move clips of the grabbed clip's kind by the same number of lanes. The pointer is
    // read against the lanes of the project as committed, not as previewed: a track this drag
    // opens pushes the lanes of the preview along, and they must not slide under the pointer.
    const kind = trackKindFor(anchor.type);
    const baseLanes = layoutLanes(base).lanes;
    const kindLanes = baseLanes.filter((l) => l.track.kind === kind);
    const y = laneY(e.clientY);
    const first = kindLanes[0];
    const last = kindLanes[kindLanes.length - 1];
    // Picture stacks upwards and sound downwards, so "past the edge" is above the top video lane
    // or below the bottom audio lane. Dragging there makes a new track, for as long as the
    // pointer stays out there.
    const beyond =
      kind === 'video'
        ? !!first && y < first.top - LANE_GAP
        : !!last && y > last.top + last.height + LANE_GAP;
    if (beyond && !d.newTrack) d.newTrack = addTrack(base, kind);
    const extra = beyond ? d.newTrack : undefined;
    const p = extra ? applyEdits(base, extra.edits) : base;
    let tracks = kindLanes.map((l) => l.track);
    if (extra) {
      const t = p.tracks[extra.trackId];
      tracks = kind === 'video' ? [t, ...tracks] : [...tracks, t];
    }
    const fromIdx = tracks.findIndex((t) => t.id === anchor.trackId);
    const over = laneAt(baseLanes, y);
    let toIdx = fromIdx;
    if (beyond) toIdx = kind === 'video' ? 0 : tracks.length - 1;
    else if (over && over.track.kind === kind) toIdx = tracks.findIndex((t) => t.id === over.track.id);
    else if (!over && y < (first?.top ?? 0)) toIdx = 0;
    // Sound just under its last lane, not yet far enough out to open a track, still means that
    // lane. Otherwise the clip would go back to its own track for the pixel or two in between.
    else if (!over && kind === 'audio' && last && y >= last.top + last.height) toIdx = tracks.length - 1;
    // Every moving clip of that kind goes by the same number of lanes, or stays on its own.
    const shift = laneShift(tracks, clips, toIdx - fromIdx);
    const trackOf = (c: Clip): ID => {
      const i = tracks.findIndex((t) => t.id === c.trackId);
      return i < 0 ? c.trackId : tracks[i + shift].id;
    };

    // Along time the clip that is held stays under the pointer, where it was taken hold of, and
    // the others keep their distance to it: wherever somebody else may have moved it meanwhile.
    const onto = trackOf(anchor);
    const minStart = Math.min(...clips.map((c) => c.start));
    let delta = Math.max(Math.round(toFrame(e.clientX) - d.grip) - anchor.start, -minStart);
    const there = clips.filter((c) => trackOf(c) === onto);
    const leads = Math.min(...there.map((c) => c.start));
    const until = Math.max(...there.map(clipEnd)) + delta;
    const lands = { frame: leads + delta, until, onto, leaving: e.altKey ? undefined : moving };
    const s = snap(
      p,
      moving,
      clips.flatMap((c) => [c.start + delta, clipEnd(c) + delta]),
      e.shiftKey,
      // Sound alone goes in between nothing, but it changes places with others on its own track.
      { lands: onto === anchor.trackId || ui().rippleMode || !areSoundAlone(p, clips) ? lands : undefined },
    );
    delta = Math.max(Math.round(delta + s.adjust), -minStart);

    const placements = clips.map((c) => ({ id: c.id, start: c.start + delta, trackId: trackOf(c) }));
    // The copies are the same clips from one step of the pointer to the next, or every one of them
    // would be drawn anew, and so are the tracks that are made.
    const land = (on: Project): Landing => {
      const landing = landMove(on, placements, {
        ...rules(e.insert),
        onto,
        begins: leads + delta,
        copy: e.altKey,
        byPicture: kind === 'video',
      });
      return underIds(landing, (d.copies ??= []), (d.made ??= []));
    };
    const used = extra && placements.some((m) => m.trackId === extra.trackId) ? extra : null;
    const landing = land(p);
    const earliest = Math.min(...placements.map((m) => m.start));
    const by = landing.at === null ? 0 : landing.at - earliest;
    const goes = landing.placed?.find((m) => m.id === anchor.id)?.trackId ?? onto;
    const shown = withCaptions(p, landing.edits, landing.spans);
    return {
      landing,
      // The lane of a new track shows for as long as the pointer is out there.
      preview: extra ? [...extra.edits, ...shown] : shown,
      // The track is only created if something actually landed on it, and a drop that finds no room
      // leaves nothing behind.
      commit: landing.refused
        ? []
        : used
          ? [...used.edits, ...landing.edits]
          : extra
            ? land(base).edits
            : landing.edits,
      line: landing.refused ? null : landing.at !== null ? landing.at : s.line,
      placements: landing.placed ?? placements.map((m) => ({ ...m, start: m.start + by })),
      opened: used ? used.trackId : goes === onto ? null : goes,
    };
  };

  // ─────────────────────────────────────────────────────────── pointer ──
  /** The frame of the end of a clip that a fade or a transition is at. */
  const endOf = (c: Clip, side: 'in' | 'out'): number => (side === 'in' ? c.start : clipEnd(c));
  const takeOut = (ids: ID[]): void => ui().select(ui().selection.filter((id) => !ids.includes(id)));

  /** The clip that was pressed in the Colour workspace, and the frame under the pointer. */
  const toGrade = useRef<{ id: ID; at: number } | null>(null);
  /**
   * A click on a shot in the Colour workspace takes the playhead along: a grade is judged by eye, so
   * the shot that is changed is to be the one that is seen. Where it is in the picture already, the
   * playhead stays. In the other workspaces a click only selects.
   */
  const lookAtPressed = (): void => {
    const pressed = toGrade.current;
    toGrade.current = null;
    const d = drag.current;
    const clip = pressed && store().clips[pressed.id];
    if (!pressed || !clip || !hasPicture(clip) || (d && begun(d))) return;
    const now = playhead();
    if (now < clip.start || now >= clipEnd(clip))
      cmd.seek(clamp(Math.floor(pressed.at), clip.start, clipEnd(clip) - 1), false);
  };

  /** `beside`: it lies on the volume line of a track, and turned out not to be for it. */
  const press = (e: Pressed, beside = false) => {
    pressedBar.current = null;
    toGrade.current = null;
    if (e.button === 1 || (e.button === 0 && tool === 'hand')) {
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { kind: 'pan', x0: e.clientX, scroll0: ui().scrollX };
      return;
    }
    const line = beside ? null : lineUnder(e, e.pointerType === 'touch');
    const clip = line && (e.button === 0 || line.hit.key) ? null : under(e);
    // It gets an element now, so that the press leaves the keyboard on it as on any other clip. One
    // with the right button does too, whose menu gives the keyboard back when it closes.
    if (clip && isBar(clip, ui().ppf)) {
      pressedBar.current = clip.id;
      setSummoned(clip.id);
    }
    if (e.button !== 0) return;
    if (line) {
      holdLine(e, line);
      return;
    }
    const target = e.target as HTMLElement;
    const p = store();
    const f = toFrame(e.clientX);
    const editable = session.canEdit;
    const locked = clip ? !!p.tracks[clip.trackId]?.locked : false;
    e.currentTarget.setPointerCapture(e.pointerId);

    if (clip && !locked) {
      // What a gesture on this clip acts on: the clip and, with linked selection on, its partners.
      // A partner on a locked track is left out, whatever the tool.
      const group = effectiveSelection(p, [clip.id]);
      if (tool === 'blade') {
        if (!editable) return;
        commit(splitClips(p, group, cutFrame(f)).edits);
        return;
      }
      if (tool === 'slip') {
        if (!editable) return;
        ui().select(group);
        session.store.beginGesture();
        // On a Mac a press with Ctrl is the one that opens the menu.
        if (e.metaKey || (e.ctrlKey && !isMac))
          drag.current = {
            kind: 'slide',
            id: clip.id,
            ids: group,
            grip: f - clip.start,
            delta: 0,
            wanted: 0,
          };
        else
          drag.current = {
            kind: 'slip',
            ids: group,
            from: group.map((id) => p.clips[id]),
            x0: e.clientX,
            delta: 0,
            wanted: 0,
          };
        return;
      }
      // A bar has none. The press of a finger on it can be aimed at the handle of a clip beside it.
      const handle = isBar(clip, ui().ppf)
        ? undefined
        : target.closest<HTMLElement>('[data-handle]')?.dataset.handle;
      if (handle === 'trans-in' || handle === 'trans-out') {
        const side = handle === 'trans-in' ? 'in' : 'out';
        ui().set({ selectedTransition: { clipId: clip.id, side }, selection: [] });
        const t = side === 'in' ? clip.transIn : clip.transOut;
        if (editable && t && target.closest('[data-trans-edge]')) {
          session.store.beginGesture();
          drag.current = {
            kind: 'trans',
            id: clip.id,
            side,
            f0: f - endOf(clip, side),
            base: t.duration,
            to: t.duration,
          };
        }
        return;
      }
      if (handle === 'keyframe') {
        // The keyframes at one time, on whichever properties, are one mark and move as one.
        const t = Number(target.closest<HTMLElement>('[data-handle]')!.dataset.t);
        if (editable) session.store.beginGesture();
        drag.current = {
          kind: 'keyframe',
          id: clip.id,
          t,
          t0: t,
          f0: f - clip.start,
          x0: e.clientX,
          moved: false,
        };
        return;
      }
      if ((handle === 'fade-in' || handle === 'fade-out') && editable) {
        const side = handle === 'fade-in' ? 'in' : 'out';
        session.store.beginGesture();
        drag.current = {
          kind: 'fade',
          id: clip.id,
          side,
          f0: f - endOf(clip, side),
          x0: e.clientX,
          from: Math.max(side === 'in' ? clip.fadeIn : clip.fadeOut, FADE_INSET / ui().ppf),
          moved: false,
          cut: fadeHeld(p, clip, side),
          crossed: null,
        };
        setFading({ id: clip.id, side, moved: false });
        return;
      }
      if ((handle === 'start' || handle === 'end') && editable) {
        if (!selectedSet.has(clip.id)) ui().select(group);
        // Ctrl/⌘ on a cut between two touching clips rolls the edit instead of trimming one side.
        // The linked clips that are cut at the same frame roll with it, so that picture and sound
        // stay cut together; one whose cut is elsewhere (a split edit) is left as it is.
        let roll: Cut[] | null = null;
        if (e.metaKey || e.ctrlKey) {
          const at = handle === 'start' ? clip.start : clipEnd(clip);
          const { cuts } = edgeCuts(p, group, handle);
          const here = cuts.filter(([, right]) => p.clips[right].start === at);
          if (here.some((cut) => cut.includes(clip.id))) roll = here;
        }
        drag.current = {
          kind: 'trim',
          id: clip.id,
          ids: group,
          edge: handle,
          grip: f - (handle === 'start' ? clip.start : clipEnd(clip)),
          restore: playhead(),
          roll,
          ripple: ui().rippleMode !== e.altKey,
          delta: 0,
          wanted: 0,
        };
        return;
      }
      // The level line of a sound clip. On a keyframe of it, or with Ctrl/⌘, which makes one, the
      // press is for that keyframe and nothing else.
      const level = handle || e.shiftKey ? null : levelUnder(e);
      const adding = e.ctrlKey || e.metaKey;
      if (level && (level.hit.key !== null || adding)) {
        const t = level.hit.t;
        const added = !clip.keyframes.volume?.some((k) => k.t === t);
        const from = levelAt(clip, t);
        const { clientX: x0, clientY: y0 } = e;
        drag.current = {
          kind: 'level',
          id: clip.id,
          t,
          added,
          from,
          db: from,
          x0,
          y0,
          moved: false,
          body: level.body,
          otherwise: null,
        };
        showLevel(true);
        if (added) setPreview([{ op: 'updateClip', id: clip.id, patch: levelPatch(clip, t, from) }]);
        return;
      }
      // Body: select and maybe move. A clip that is selected already is one of those that a drag
      // takes along, with Ctrl down too, which is how a drag asks for the other kind of drop. So
      // what a click does to the selection waits until the press has turned out to be one.
      let click: 'only' | 'remove' | null = null;
      const several = e.shiftKey || e.metaKey || e.ctrlKey;
      if (ui().workspace === 'color' && !several && !e.altKey) toGrade.current = { id: clip.id, at: f };
      if (!selectedSet.has(clip.id)) ui().select(group, several);
      else if (!several) click = 'only';
      else if (editable) click = 'remove';
      else takeOut(group);
      const ids = effectiveSelection(p, ui().selection).filter(
        (id) => !p.tracks[p.clips[id].trackId]?.locked,
      );
      if (ids.includes(clip.id) && editable) {
        drag.current = {
          kind: 'move',
          ids,
          anchor: clip.id,
          grip: f - clip.start,
          x0: e.clientX,
          y0: e.clientY,
          moved: false,
          click,
        };
      }
      // On the line of a clip without volume keyframes the press sets the clip's level, if it
      // goes up or down: which it is shows once it has gone somewhere.
      if (level && !clip.keyframes.volume?.length) {
        drag.current = {
          kind: 'level',
          id: clip.id,
          t: null,
          added: false,
          from: clip.volume,
          db: clip.volume,
          x0: e.clientX,
          y0: e.clientY,
          moved: false,
          body: level.body,
          otherwise: drag.current?.kind === 'move' ? drag.current : null,
        };
      }
      return;
    }

    // Empty space: marquee, or a click that moves the playhead and selects the gap it is on.
    const lane = laneAt(lanes, toY(e.clientY));
    const gap = lane && !lane.track.locked ? gapAt(p, lane.track.id, Math.floor(f)) : null;
    drag.current = {
      kind: 'marquee',
      x0: f * ui().ppf,
      y0: toY(e.clientY),
      keep: e.shiftKey ? ui().selection : [],
      moved: false,
      frame: atTheEnd(f),
      gap: editable && !e.shiftKey ? (gap?.after ?? null) : null,
    };
  };

  /**
   * Carry the drag in progress to where the pointer is. Returns how the view follows it at its
   * edges. Drags that follow the pointer in time scroll time; of those, the ones that also go
   * from lane to lane scroll the lanes.
   */
  const dragTo = (e: Pointer): Follow => {
    const d = drag.current;
    if (!d) return 'none';
    const p = store();
    switch (d.kind) {
      case 'pan':
        ui().set({ scrollX: Math.max(0, d.scroll0 - (e.clientX - d.x0)) });
        return 'none';
      case 'move': {
        if (!d.moved) {
          if (Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < 4) return 'none';
          d.moved = true;
        }
        const plan = planMove(d, e);
        if (!plan) return 'none';
        setOpened(plan.opened);
        setPreview(plan.preview, plan.line);
        showMode(plan.landing.mode, e, plan.landing);
        session.setPresence({
          dragging: plan.placements.map((m) => ({
            id: m.id,
            start: m.start,
            duration: p.clips[m.id].duration,
            trackId: m.trackId,
          })),
        });
        // A track the drag has opened is scrolled to as it is: there the edge leaves the lanes be.
        return plan.opened && !p.tracks[plan.opened] ? 'time' : 'both';
      }
      case 'trim': {
        const edge = Math.round(toFrame(e.clientX) - d.grip);
        if (d.roll) {
          const cuts = standingCuts(p, d.roll);
          if (!cuts.length) return 'time';
          const lead = cuts[0][1];
          d.wanted = edge - p.clips[lead].start;
          // Every cut moves by the same amount, so the tightest of their limits holds for all.
          const range = edgeRange(p, d.edge, cuts, []);
          const wanted = clamp(d.wanted, range.min, range.max);
          const at = p.clips[lead].start + wanted;
          const s = snap(p, new Set(cuts.flat()), [at], e.shiftKey);
          d.delta = clamp(Math.round(wanted + s.adjust), range.min, range.max);
          setPreview(
            cuts.flatMap(([left, right]) => rollEdit(p, left, right, d.delta)),
            s.line,
          );
          tellTrim(d, e, { how: 'roll' }, range, (pv) => cutPair(pv, cuts));
          return 'time';
        }
        const own = p.clips[d.id];
        if (!own) return 'time';
        const edgeFrame = d.edge === 'start' ? own.start : clipEnd(own);
        d.wanted = edge - edgeFrame;
        const range = trimRange(p, d.ids, d.edge, d.ripple);
        const delta = clamp(d.wanted, range.min, range.max);
        // A trim shows the frame it cuts to, so the playhead follows the edge: what the edge snaps to
        // is where the playhead stood before the drag, not where the last move put it.
        const s = snap(p, new Set(d.ids), [edgeFrame + delta], e.shiftKey || d.ripple, {
          head: d.restore,
        });
        d.delta = clamp(Math.round(delta + s.adjust), range.min, range.max);
        const trimmed = trimClips(p, d.ids, d.edge, d.delta, d.ripple);
        const edits = d.ripple ? withCaptions(p, trimmed, trimSpans(p, d.ids, d.edge, d.delta)) : trimmed;
        setPreview(edits, s.line);
        // Show the frame being cut to, like a trim monitor.
        const pv = ui().preview ?? p;
        const c = pv.clips[d.id];
        if (c) session.player?.seek(d.edge === 'start' ? c.start : clipEnd(c) - 1);
        tellTrim(d, e, { how: d.ripple ? 'ripple' : 'trim', length: c?.duration ?? own.duration }, range);
        return 'time';
      }
      case 'slip': {
        const was = slipFrom(p, d.from);
        const range = slipRange(was, d.ids);
        d.wanted = Math.round((d.x0 - e.clientX) / ui().ppf);
        d.delta = clamp(d.wanted, range.min, range.max);
        setPreview(slipClips(was, d.ids, d.delta));
        const told = slippedClip(p, d.ids);
        if (told) tellTrim(d, e, slipOf(told), range, (pv) => endsPair(pv, d.ids));
        else if (d.wanted) showMode(whyNoSlip(p, d.ids), e);
        return 'none';
      }
      case 'slide': {
        const own = p.clips[d.id];
        if (!own) return 'time';
        const range = slideRange(p, d.ids);
        d.wanted = Math.round(toFrame(e.clientX) - d.grip) - own.start;
        const by = clamp(d.wanted, range.min, range.max);
        // The cuts to its neighbours go along with it, so they are nothing to snap to.
        const moving = new Set(d.ids);
        for (const id of d.ids)
          for (const other of [adjacentPrev(p, p.clips[id]), adjacentNext(p, p.clips[id])])
            if (other) moving.add(other.id);
        const s = snap(p, moving, [own.start + by, clipEnd(own) + by], e.shiftKey);
        d.delta = clamp(Math.round(by + s.adjust), range.min, range.max);
        setPreview(slideClips(p, d.ids, d.delta), s.line);
        tellTrim(d, e, { how: 'slide' }, range, (pv) => neighboursPair(pv, d.ids));
        return 'time';
      }
      case 'fade': {
        const c = p.clips[d.id];
        if (!c) return 'time';
        if (!d.moved) {
          // The fade ends where the handle is taken to. The handle of a short fade stands further
          // in than that fade ends, so a press that goes nowhere must not count as taking it there.
          if (Math.abs(e.clientX - d.x0) < 4) return 'none';
          d.moved = true;
          setFading({ id: d.id, side: d.side, moved: true });
        }
        const df = toFrame(e.clientX) - endOf(c, d.side) - d.f0;
        const length = d.side === 'in' ? d.from + df : d.from - df;
        const { edits, crossfade } = fadeTakenTo(p, c, d.side, length, d.cut, !!d.crossed);
        commit(edits, true);
        d.crossed = crossfade === null ? null : d.cut.later;
        const v = clamp(Math.round(length), 0, c.duration);
        showMode(
          crossfade === null
            ? `Fade ${secondsShown(v, p.settings)}`
            : `Crossfade ${secondsShown(crossfade, p.settings)}`,
          e,
        );
        return 'time';
      }
      case 'keyframe': {
        const c = p.clips[d.id];
        if (!c || !session.canEdit) return 'none';
        // A press that goes nowhere is a click on the mark, which takes the playhead to it.
        if (!d.moved && Math.abs(e.clientX - d.x0) < 3) return 'none';
        d.moved = true;
        const range = keyframeRange(c, d.t);
        const t = clamp(d.t0 + Math.round(toFrame(e.clientX) - c.start - d.f0), range.min, range.max);
        if (t === d.t) return 'time';
        commit([{ op: 'updateClip', id: d.id, patch: moveKeyframes(c, d.t, t) }], true);
        d.t = t;
        return 'time';
      }
      case 'level': {
        const c = p.clips[d.id];
        if (!c) return 'none';
        if (!d.moved) {
          const dx = e.clientX - d.x0;
          const dy = e.clientY - d.y0;
          if (Math.hypot(dx, dy) < 4) return 'none';
          if (d.otherwise && Math.abs(dx) > Math.abs(dy)) {
            drag.current = d.otherwise;
            showLevel(false);
            return dragTo(e);
          }
          d.moved = true;
          showLevel(true);
        }
        d.db = levelDragged(d.from, e.clientY - d.y0, d.body);
        setPreview([{ op: 'updateClip', id: d.id, patch: levelPatch(c, d.t, d.db) }]);
        showMode(levelText(d.db), e);
        return 'none';
      }
      case 'line': {
        const dy = e.clientY - d.y0;
        const { trackId, point } = d.hold;
        if (!d.moved) {
          const dx = e.clientX - d.x0;
          if (Math.hypot(dx, dy) < 4) return 'none';
          if (d.beside && Math.abs(dx) > Math.abs(dy)) {
            drag.current = null;
            showLine(null);
            press(d.beside, true);
            holding.current = heldBy(drag.current).map((id) => p.clips[id]);
            return drag.current ? dragTo(e) : 'none';
          }
          d.moved = true;
        }
        const dx = (toFrame(e.clientX) - d.f0) * ui().ppf;
        d.hold = lineTaken(d.hold, dx, dy, d.body, ui().ppf, e.shiftKey);
        const made = linePatch(p.tracks[trackId], d.hold, fpsOf(p.settings));
        if (!made) return 'none';
        if (made.t !== null) ui().set({ selectedPoint: { trackId, t: made.t } });
        setPreview([{ op: 'updateTrack', id: trackId, patch: made.patch }]);
        showMode(levelText(lineLevel(d.hold)), e);
        return point ? 'time' : 'none';
      }
      case 'trans': {
        const c = p.clips[d.id];
        const t = c && (d.side === 'in' ? c.transIn : c.transOut);
        if (!c || !t) return 'time';
        const df = Math.round(toFrame(e.clientX) - endOf(c, d.side) - d.f0);
        const twoSided = d.side === 'in' && !!adjacentPrev(p, c);
        const raw = d.side === 'in' ? d.base + df * (twoSided ? 2 : 1) : d.base - df;
        d.to = clamp(raw, 1, maxTransitionDuration(p, c, d.side));
        // With linked selection on, what goes over together stays together, as with every edge.
        commit(transitionLength(p, d.id, d.side, d.to, ui().linkedSelection), true);
        showMode(secondsShown(d.to, p.settings), e);
        return 'time';
      }
      case 'marquee': {
        const x = toFrame(e.clientX) * ui().ppf;
        const y = toY(e.clientY);
        if (!d.moved && Math.hypot(x - d.x0, y - d.y0) < 4) return 'none';
        d.moved = true;
        const box = {
          x: Math.min(x, d.x0),
          y: Math.min(y, d.y0),
          w: Math.abs(x - d.x0),
          h: Math.abs(y - d.y0),
        };
        setMarquee(box);
        const hit: ID[] = [];
        for (const lane of lanes) {
          if (lane.top + lane.height < box.y || lane.top > box.y + box.h || lane.track.locked) continue;
          for (const c of clipsOnTrack(p, lane.track.id)) {
            if (c.start * ui().ppf < box.x + box.w && clipEnd(c) * ui().ppf > box.x) hit.push(c.id);
          }
        }
        ui().select(Array.from(new Set([...d.keep, ...(ui().linkedSelection ? withLinked(p, hit) : hit)])));
        return 'both';
      }
    }
  };

  /** Carry the drag to where the pointer is and let the view follow it there. */
  const follow = (at: Pointer) => {
    if (lostHold()) return;
    // Some drags write as they go, and what they write is no news to them.
    judging.current = true;
    standing.current = place();
    try {
      const how = dragTo(at);
      if (how !== 'none') scroller.track(at.clientX, how === 'both' ? at.clientY : null);
    } finally {
      judging.current = false;
      standing.current = null;
    }
  };

  /**
   * End the drag in progress when what it holds is no longer there to be changed: a clip is gone,
   * its track was locked, or this person may not edit any more. It ends as Escape ends it, and
   * with a word, because it was somebody else who did that. Of a clip that is gone another notice
   * tells, by the name of who took it (`watchTaken`). True when there is no drag to go on with.
   */
  const lostHold = (): boolean => {
    const d = drag.current;
    const p = store();
    if (d?.kind === 'line') {
      const say = session.canEdit ? lineLost(p, d.hold) : refusalNotice(session.getMeta());
      if (!say) return false;
      const elsewhere = p.seq !== shown.current;
      finish(null, true, elsewhere);
      if (d.moved && !elsewhere) toast(`${say} Nothing was changed.`);
      return true;
    }
    if (!d || !holding.current.length) return false;
    const cuts = d.kind === 'trim' ? d.roll : null;
    const why = session.canEdit
      ? whyLost(p, holding.current, cuts)
      : { say: refusalNotice(session.getMeta()) };
    if (!why) {
      holding.current = holding.current.map((c) => p.clips[c.id]);
      return false;
    }
    // With the timeline itself gone it is `letGo` that ends the drag, and there is no word to add.
    const elsewhere = p.seq !== shown.current;
    finish(null, true, elsewhere);
    if (why.say && begun(d) && !elsewhere) toast(writes(d) ? why.say : `${why.say} Nothing was changed.`);
    return true;
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    if (e.clientY >= r.top && e.clientY <= r.bottom) {
      const lane = laneAt(lanes, toY(e.clientY));
      session.setPresence({ cursor: { area: 'timeline', x: toFrame(e.clientX), y: lane?.track.id ?? '' } });
    }
    if (tool === 'blade') showCut(e);
    if (!drag.current) {
      // The pointer says what a press here would take hold of.
      const line = lineUnder(e);
      const makes = e.ctrlKey || e.metaKey;
      showLine(line && (line.hit.key ? 'point' : makes ? 'add' : 'move'));
      if (line) {
        showLevel(false);
        return;
      }
      const level = (e.target as HTMLElement).closest('[data-handle]') || e.shiftKey ? null : levelUnder(e);
      const adding = e.ctrlKey || e.metaKey;
      const keyed = !!level && !!store().clips[level.id]?.keyframes.volume?.length;
      showLevel(!!level && (level.hit.key !== null || !keyed || adding), adding && level?.hit.key === null);
      return;
    }
    pointer.current = pointerOf(e);
    follow(pointer.current);
  };

  /** End the drag in progress. `elsewhere` when another timeline is open by now: see `letGo`. */
  const finish = (e: React.PointerEvent | null, cancelled: boolean, elsewhere = false) => {
    if (!cancelled && lostHold()) return;
    showLine(null);
    const line = drag.current;
    if (line?.kind === 'line' && line.beside && !line.moved && !cancelled) {
      // A press on the volume line that went nowhere was a click on what lies under it.
      drag.current = null;
      press(line.beside, true);
    }
    let d = drag.current;
    drag.current = null;
    holding.current = [];
    if (!d) return;
    // A press on the level line that went nowhere was a click on the clip.
    if (d.kind === 'level' && !d.moved && d.otherwise) d = d.otherwise;
    showLevel(false);
    pointer.current = null;
    scroller.stop();
    noteScroll();
    setOpened(null);
    setFading(null);
    showMode(null);
    showPair(null);
    if (e) (e.currentTarget as Element).releasePointerCapture?.(e.pointerId);
    const p = store();
    switch (d.kind) {
      case 'move':
        if (!d.moved) {
          // A click on an already-selected clip narrows the selection to it, or takes it out.
          if (d.click === 'only' && !cancelled)
            ui().select(ui().linkedSelection ? withLinked(p, [d.anchor]) : [d.anchor]);
          else if (d.click === 'remove' && !cancelled) takeOut(effectiveSelection(p, [d.anchor]));
        } else if (!cancelled && e) {
          const plan = planMove(d, pointerOf(e));
          if (!plan) break;
          const { landing } = plan;
          // A track that was scrolled to and is now kept stays in view.
          if (plan.opened) reveal.current = null;
          if (landing.refused) toast(landing.refused);
          // The copy of a compound clip shows the same compound clip. One that cannot be made,
          // because nothing is left of what it would show, is said and not passed over.
          if (landing.notes.length) toast(landing.notes.join(' '));
          if (plan.commit.length && !(e.altKey && !landing.created.length)) {
            commit(withMarkers(p, { edits: plan.commit, spans: landing.spans }));
            if (landing.created.length) ui().select(landing.created);
            cmd.sayReplaced(p, landing.lost);
            if (!landing.created.length && !landing.lost.length) cmd.offerToClose(p, new Set(d.ids));
          }
        }
        session.setPresence({ dragging: null });
        break;
      case 'trim':
        // The preview dates from the last pointer move and knows nothing of what has been
        // committed since, by a collaborator for one. So the edit is planned again, from the
        // distance the edge was dragged, on the project as it is now.
        if (!cancelled && d.roll) {
          const cuts = standingCuts(p, d.roll);
          const range = edgeRange(p, d.edge, cuts, []);
          const delta = clamp(d.delta, range.min, range.max);
          commit(cuts.flatMap(([left, right]) => rollEdit(p, left, right, delta)));
        } else if (!cancelled) {
          const range = trimRange(p, d.ids, d.edge, d.ripple);
          const delta = clamp(d.delta, range.min, range.max);
          const edits = trimClips(p, d.ids, d.edge, delta, d.ripple);
          // What a ripple does to time, the markers on the shots that move go through as well.
          commit(d.ripple ? withMarkers(p, { edits, spans: trimSpans(p, d.ids, d.edge, delta) }) : edits);
          // A ripple that could not move at all looks like a stuck handle: say what holds it.
          const held = d.ripple && delta === 0 && d.wanted !== 0;
          const refused = held ? rippleTrim(p, d.ids, d.edge, d.wanted).refused : null;
          if (refused) toast(refused);
          if (d.ripple) cmd.sayCaptionsGone(p);
          cmd.offerToClose(p);
        }
        if (!elsewhere && !d.roll) session.player?.seek(d.restore);
        break;
      case 'slip':
        if (!cancelled) commit(slipClips(slipFrom(p, d.from), d.ids, d.delta));
        break;
      case 'slide':
        if (!cancelled) commit(slideClips(p, d.ids, d.delta));
        break;
      case 'fade':
        // The fade has become a crossfade: that is what there is to adjust now.
        if (d.crossed && p.clips[d.crossed]?.transIn) {
          cmd.rememberCrossfade(d.crossed);
          ui().set({ selectedTransition: { clipId: d.crossed, side: 'in' }, selection: [] });
        }
        break;
      case 'trans':
        if (d.to !== d.base) cmd.rememberCrossfade(d.id);
        break;
      case 'keyframe':
        if (!d.moved && !cancelled && p.clips[d.id]) cmd.seek(p.clips[d.id].start + d.t, false);
        break;
      case 'level': {
        const c = p.clips[d.id];
        if (cancelled || !c) break;
        // Planned again on the clip as it is now, like a trim. A keyframe that was only pressed
        // is where the playhead goes; one the press made is kept as it was made.
        if (d.moved || d.added) commit([{ op: 'updateClip', id: d.id, patch: levelPatch(c, d.t, d.db) }]);
        else if (d.t !== null) cmd.seek(c.start + d.t, false);
        break;
      }
      case 'line': {
        // Planned again on the track as it is now, as a level is. A point that was only pressed is
        // where the playhead goes; one the press made is kept as it was made.
        const { hold } = d;
        const { trackId } = hold;
        const fps = fpsOf(p.settings);
        const track = p.tracks[trackId];
        const made = cancelled || !track ? null : linePatch(track, hold, fps);
        if (!made) {
          const back = hold.point && !hold.added ? { trackId, t: hold.keys[0].t } : null;
          ui().set({ selectedPoint: back });
        } else if (d.moved || hold.added) commit([{ op: 'updateTrack', id: trackId, patch: made.patch }]);
        else if (made.t !== null) cmd.seek(Math.round(made.t * fps), false);
        break;
      }
      case 'marquee':
        setMarquee(null);
        if (!d.moved && !cancelled) {
          if (!d.keep.length) ui().clearSelection();
          if (tool === 'select') {
            cmd.seek(Math.max(0, d.frame), false);
            if (d.gap) ui().set({ selectedGap: d.gap });
          }
        }
        break;
      default:
        break;
    }
    setPreview(null);
  };

  /**
   * Let go of a drag, because the timeline it began on is no longer the one that is open: a key was
   * pressed, someone is being followed, or the compound clip that was open is gone. The clips it
   * held are not here, and neither is the frame the playhead would go back to. Something dragged in
   * from the library belongs to no timeline and goes on, without the tracks it had opened there.
   */
  const letGo = () => {
    finish(null, true, true);
    if (!drop.current) return;
    endDrop();
    hover();
  };
  // What is dragged can be taken away by somebody else meanwhile. Who did is said by the watch.
  useEffect(() =>
    lettingGo({
      ids: () => heldBy(drag.current),
      letGo: () => finish(null, true),
    }),
  );
  const shown = useRef(live.seq);
  useLayoutEffect(() => {
    if (shown.current === live.seq) return;
    shown.current = live.seq;
    letGo();
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.type === 'keydown' && e.key === 'Escape' && drag.current) {
        e.stopPropagation();
        toGrade.current = null;
        finish(null, true);
        return;
      }
      // A modifier pressed or let go while the pointer holds still: what the drop would do is
      // worked out again, as if the pointer had moved.
      if (e.key !== 'Alt' && e.key !== 'Control' && e.key !== 'Meta') return;
      if (drag.current?.kind === 'move' && pointer.current) {
        pointer.current = { ...pointer.current, altKey: e.altKey, insert: e.ctrlKey || e.metaKey };
        follow(pointer.current);
      } else if (drop.current) hover();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('keyup', onKey, true);
    };
  });

  // ────────────────────────────────────────────────────────── the keyboard ──
  const clipElement = (id: ID): HTMLElement | null =>
    Array.from(ref.current?.querySelectorAll<HTMLElement>('[data-clip]') ?? []).find(
      (el) => el.dataset.clip === id,
    ) ?? null;

  /** Select `to` (with what selecting it selects), bring it into view and give it the keyboard. */
  const goTo = (p: Project, to: Clip | null | undefined, extend: boolean) => {
    const ids = to ? effectiveSelection(p, [to.id]) : [];
    if (!to || !ids.length) return;
    ui().select(ids, extend);
    revealFrame(to.start);
    wantFocus.current = to.id;
  };

  /** The clip nearest `from` in time on the next lane that has clips, upwards (-1) or downwards. */
  const clipOnLane = (p: Project, from: Clip, dir: 1 | -1): Clip | null => {
    const at = lanes.findIndex((l) => l.track.id === from.trackId);
    for (let i = at + dir; at >= 0 && i >= 0 && i < lanes.length; i += dir) {
      if (lanes[i].track.locked) continue;
      const clips = clipsOnTrack(p, lanes[i].track.id);
      if (!clips.length) continue;
      const distance = (c: Clip) =>
        c.start <= from.start && from.start < clipEnd(c) ? -1 : Math.abs(c.start - from.start);
      return clips.reduce((best, c) => (distance(c) < distance(best) ? c : best));
    }
    return null;
  };

  /** The clip under the playhead, or else the one nearest to it, on the uppermost lane that has it. */
  const clipAtPlayhead = (p: Project): Clip | null => {
    const at = playhead();
    let best: Clip | null = null;
    let nearest = Infinity;
    for (const { track } of lanes) {
      if (track.locked) continue;
      for (const c of clipsOnTrack(p, track.id)) {
        const away = at < c.start ? c.start - at : Math.max(0, at - clipEnd(c) + 1);
        if (away < nearest) [best, nearest] = [c, away];
      }
    }
    return best;
  };

  /** The menu of the clip that has the keyboard, opened where the clip is. */
  const openClipMenu = (el: HTMLElement, id: ID) => {
    if (!selectedSet.has(id)) ui().select(ui().linkedSelection ? withLinked(store(), [id]) : [id]);
    const r = el.getBoundingClientRect();
    const view = viewRect() ?? r;
    const at = {
      clientX: clamp(r.left, view.left, view.right) + 8,
      clientY: clamp(r.top + r.height / 2, view.top, view.bottom),
    };
    // An entry chosen with a key counts as a key pressed on the clip: the keyboard goes where the
    // clip goes, or on from it, when the entry takes it away or opens another timeline.
    const chosen = (run: () => void) => () => {
      const p = store();
      if (usingKeyboard() && p.clips[id])
        carry.current = { press: presses, clip: p.clips[id], seq: p.seq, selection: ui().selection };
      run();
    };
    const entries = clipMenu(store(), id, at, session.canEdit).map((entry) =>
      entry && typeof entry === 'object' && 'label' in entry && entry.onSelect
        ? { ...entry, onSelect: chosen(entry.onSelect) }
        : entry,
    );
    openContextMenu({ ...at, preventDefault: () => {} }, entries);
  };

  /**
   * Keys on a clip that has the keyboard. Each lane is a list of its clips: the arrow keys go from
   * clip to clip and the selection goes with them, as in any list, and Enter or Space selects.
   * That holds for a clip the keyboard came to. One that only kept the focus of the press that
   * selected it leaves every key to the editor: the arrows go on stepping through frames and
   * cuts, Space plays, and no key pressed there brings the keyboard to another clip.
   */
  const onKeyDown = (e: React.KeyboardEvent) => {
    const el = e.target as HTMLElement;
    const id = el.dataset.clip;
    const p = store();
    const clip = id ? p.clips[id] : undefined;
    if (!id || !clip) return;
    if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
      e.preventDefault();
      e.stopPropagation();
      openClipMenu(el, id);
      return;
    }
    if (!focus?.keyboard) return;
    // Whatever this key makes of the selection (it may be a command of the editor's), the clip
    // that is selected afterwards is the one that has the keyboard.
    carry.current = { press: presses, clip, seq: p.seq, selection: ui().selection };
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const { prev, next } = neighbors(p, clip);
    const row = clipsOnTrack(p, clip.trackId);
    const go: Record<string, () => void> = {
      ArrowLeft: () => goTo(p, prev, e.shiftKey),
      ArrowRight: () => goTo(p, next, e.shiftKey),
      ArrowUp: () => goTo(p, clipOnLane(p, clip, -1), e.shiftKey),
      ArrowDown: () => goTo(p, clipOnLane(p, clip, 1), e.shiftKey),
      Home: () => goTo(p, row[0], e.shiftKey),
      End: () => goTo(p, row[row.length - 1], e.shiftKey),
      // On a compound clip that is all that is selected already, Enter goes in.
      Enter: () => {
        const only = e.shiftKey ? null : onlyCompound(p, ui().selection);
        if (only && selectedSet.has(id)) cmd.openCompound(id);
        else goTo(p, clip, e.shiftKey);
      },
      ' ': () => {
        // Space takes a selected clip out of a selection of several, as a press with Shift does.
        // The keyboard stays on the clip it was pressed on: here focus does not follow the selection.
        const group = effectiveSelection(p, [id]);
        if (e.shiftKey && selectedSet.has(id)) {
          carry.current = null;
          ui().select(ui().selection.filter((s) => !group.includes(s)));
        } else goTo(p, clip, e.shiftKey);
      },
    };
    if (!Object.hasOwn(go, e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    go[e.key]();
  };

  // Which clip has the keyboard. The page is listened to directly: focus that a closing menu hands
  // back arrives while React is busy taking the menu out, and its own focus events are not sent then.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onFocusIn = (e: FocusEvent) => {
      const id = (e.target as HTMLElement).dataset.clip;
      if (!id) return;
      // A clip the keyboard came to: by Tab or an arrow key, or here, following the selection. And
      // one it had come to before, when focus returns there without anything having brought it.
      const keyboard = focusing || spaceOperates(e.target) || walked.current === id;
      walked.current = keyboard ? id : null;
      setFocus({ id, keyboard });
      setLastFocus(id);
    };
    const onFocusOut = (e: FocusEvent) => {
      if ((e.target as HTMLElement).dataset.clip) setFocus(null);
    };
    // A press of the pointer gives the keys back to the editor wherever it lands: on the clip
    // that has the keyboard it moves no focus, and so would not be heard of otherwise.
    const onPress = () => {
      if (!walked.current) return;
      walked.current = null;
      setFocus((f) => (f?.keyboard ? { ...f, keyboard: false } : f));
    };
    el.addEventListener('focusin', onFocusIn);
    el.addEventListener('focusout', onFocusOut);
    window.addEventListener('pointerdown', onPress, true);
    return () => {
      el.removeEventListener('focusin', onFocusIn);
      el.removeEventListener('focusout', onFocusOut);
      window.removeEventListener('pointerdown', onPress, true);
    };
  }, []);

  // Focus follows the selection for as long as the keyboard is in the lanes: to the clip a key
  // has just gone to, and to the one a command of the editor's selected from here. Nor does a key
  // that takes the clip out from under the keyboard leave it nowhere: it stays with a clip that
  // went to another lane, and from one that is gone it goes on to the clip that follows.
  useLayoutEffect(() => {
    let id = wantFocus.current;
    const held = carry.current;
    if (!id && held?.press === presses) {
      const p = store();
      const now = p.clips[held.clip.id];
      const elsewhere =
        selection !== held.selection && selection.length > 0 && !(now && selectedSet.has(now.id));
      if (elsewhere) {
        const lane = (now ?? held.clip).trackId;
        id = selection.find((s) => p.clips[s]?.trackId === lane) ?? selection[0];
      } else if (now && now.trackId !== held.clip.trackId) {
        id = now.id;
      } else if (p.seq !== held.seq) {
        // The key went into a compound clip or came out of one: on to what is being looked at there.
        id = clipAtPlayhead(p)?.id ?? null;
      } else if (!now) {
        const row = clipsOnTrack(p, held.clip.trackId);
        const next =
          row.find((c) => c.start >= held.clip.start) ??
          row[row.length - 1] ??
          clipOnLane(p, held.clip, 1) ??
          clipOnLane(p, held.clip, -1);
        if (next) revealFrame(next.start);
        id = next?.id ?? null;
      }
    }
    const el = id ? clipElement(id) : null;
    if (!el) {
      // Too narrow to have one: it gets one now, and this runs again when it is there.
      if (id && store().clips[id]) setSummoned(id);
      return;
    }
    wantFocus.current = null;
    carry.current = null;
    // A title that was asked for from here is typed into at once: its field has the keyboard by now.
    if (document.activeElement === el || isTextEntry(document.activeElement)) return;
    focusClip(el);
  });

  // Say what is selected when the keyboard changed it and nothing else says so: focus on the
  // selected clip is read out by itself, and a press of the pointer is seen where it lands. Another
  // timeline comes with another selection, and there it is the timeline that is said, whoever or
  // whatever opened it.
  const announced = useRef({ selection, seq: live.seq, way: wayIn() });
  useEffect(() => {
    const before = announced.current;
    if (before.selection === selection && before.seq === live.seq) return;
    announced.current = { selection, seq: live.seq, way: wayIn() };
    if (before.seq !== live.seq) {
      setSaid(describePlace(store(), before.way));
      return;
    }
    const active = document.activeElement as HTMLElement | null;
    const onClip = !!active?.dataset.clip && selectedSet.has(active.dataset.clip);
    setSaid(usingKeyboard() && !onClip ? describeSelection(store(), selection) : '');
  }, [selection, live.seq]); // eslint-disable-line react-hooks/exhaustive-deps

  // A transition or a crossfade that a key has made is selected in place of its clips.
  const heldTransition = useRef(selectedTransition);
  useEffect(() => {
    const before = heldTransition.current;
    heldTransition.current = selectedTransition;
    if (before === selectedTransition || !usingKeyboard()) return;
    const p = store();
    const said = describeTransition(p, selectedTransition ?? before!);
    if (selectedTransition) setSaid(said ?? '');
    else if (!said && !selection.length)
      setSaid(p.clips[before!.clipId]?.type === 'audio' ? 'Crossfade removed' : 'Transition removed');
  }, [selectedTransition]); // eslint-disable-line react-hooks/exhaustive-deps

  // A gap is selected by the pointer, and what can be done with it is not to be seen on it when it
  // is narrow.
  useEffect(() => {
    const selected = selectedGap && gapBefore(store(), selectedGap);
    if (selected) setSaid(describeGap(store(), selected));
  }, [selectedGap]); // eslint-disable-line react-hooks/exhaustive-deps

  // ─────────────────────────────────────────────── drops from the library ──
  const dropPlan = (payload: DragPayload, x: number, y: number, pinned: AddTrack[]): DropPlan | null => {
    const view = viewRect();
    if (!view || !insideRect(view, x, y)) return null;
    const none: DropPlan = { tracks: pinned, edits: [] };
    const p = store();
    // As in a move, the pointer is read against the lanes of the project as committed. A track
    // the plan opens moves the lanes of the preview, and a plan that followed them would change
    // under a pointer that has not moved: an overwrite of whichever lane slid there.
    const committed = layoutLanes(p).lanes;
    const lane = laneAt(committed, laneY(y));
    // So is the clip under it. The clips on the page are those of the preview: where the plan
    // before this one cuts into a clip, what it would drop lies over that part of the clip, and
    // a modifier pressed there to do something to the clip instead would find no clip.
    const over = clipAt(p, committed, toFrame(x) * ui().ppf, laneY(y), ui().ppf);
    if (payload.kind === 'effect' || payload.kind === 'look') {
      if (!over || over.type === 'audio') return none;
      return { ...none, hint: { clipId: over.id, side: 'all' } };
    }
    if (payload.kind === 'transition') {
      // A crossfade goes between two sounds, and every other transition between two pictures.
      if (!over) return none;
      if ((over.type === 'audio') !== (payload.type === CROSSFADE))
        return { ...none, refused: over.type === 'audio' ? FOR_PICTURES : FOR_SOUNDS };
      const mid = (over.start + over.duration / 2) * ui().ppf - ui().scrollX + view.left;
      const side = x < mid ? 'in' : 'out';
      if (payload.type !== CROSSFADE) return { ...none, hint: transitionTarget(p, over.id, side) };
      const onto = crossfadeDrop(p, over.id, side);
      return onto ? { ...none, hint: { clipId: onto, side: 'in' } } : { ...none, refused: NO_CUT_TO_FADE };
    }
    const placed = (place: (on: Project) => OpResult, line: number | null): DropPlan => {
      // Where the plan needs a new track it takes the one this drag opened before. Making a fresh
      // one at every pointer position would show a lane that is replaced with each move.
      let r = place(p);
      if (pinned.length && r.edits.some(isAddTrack)) r = place(applyEdits(p, pinned));
      const tracks = [...pinned, ...r.edits.filter(isAddTrack)];
      const rest = r.edits.filter((e) => !isAddTrack(e));
      const landed = rest.flatMap((e) =>
        e.op === 'addClip' && r.created.includes(e.clip.id) ? [e.clip.trackId] : [],
      );
      const used = tracks.filter((e) => landed.includes(e.track.id));
      // Scrolling to a new track takes the lane under the pointer out from under it, which is
      // only right when nothing lands there: when all that is added sits on new tracks.
      const apart = landed.every((id) => used.some((e) => e.track.id === id));
      return {
        tracks,
        edits: [...used, ...rest],
        select: r.created,
        line,
        opened: apart ? (used.find((e) => e.track.kind === 'video') ?? used[0])?.track.id : undefined,
      };
    };
    // What comes first begins the film: laid down where the pointer happens to be on an empty timeline,
    // it would have black before it. Somebody who has set markers has planned where things go.
    const first = !Object.keys(p.clips).length && !Object.keys(p.markers).length;
    let frame = first ? timelineStart(p) : Math.max(0, Math.round(toFrame(x)));
    const snapped = (edges: number[], lands?: Lands) =>
      first ? { adjust: 0, line: frame } : snap(p, new Set(), edges, false, { lands });
    /** The lane under the pointer, when it is one of `kind` that something can be dropped on. */
    const target = (kind: Lane['track']['kind']): ID | undefined =>
      lane?.track.kind === kind && !lane.track.locked ? lane.track.id : undefined;
    /** Lay down what is dragged: where it is held, or where that snaps to. */
    const land = (load: Load): DropPlan => {
      const onto = (load.picture && target('video')) || (load.sound && target('audio')) || undefined;
      const edges = [frame, frame + load.length];
      const lands = load.alone && !ui().rippleMode ? undefined : { frame, until: edges[1], onto };
      const s = snapped(edges, lands);
      frame = Math.max(0, Math.round(frame + s.adjust));
      const o = {
        ...rules(held.insert),
        frame,
        videoTrackId: target('video'),
        audioTrackId: target('audio'),
      };
      const landing = landNew(p, load, o);
      const { mode, refused, spans, lost, orReplaces, orInserts } = landing;
      if (refused) return { ...none, mode: mode ?? undefined, refused };
      const plan = placed((on) => landNew(on, load, o), s.line);
      // Where a sound has no room it goes to another track, which need not be in view.
      const goes = plan.edits.flatMap((e) => (e.op === 'addClip' ? [e.clip.trackId] : []))[0];
      const beside = load.alone && lane?.track.kind === 'audio' && goes !== lane.track.id;
      const opened = plan.opened ?? (beside ? goes : undefined);
      return { ...plan, opened, mode: mode ?? undefined, spans, lost, orReplaces, orInserts };
    };
    if (payload.kind === 'compound') {
      const refused = compoundRefusal(p, payload.seq, lane);
      if (refused) return { ...none, refused };
      const { frames, picture, sound } = compoundFit(p, payload.seq);
      return land({
        length: frames,
        first: frames,
        picture,
        sound,
        alone: !picture,
        place: (on, at) => {
          const r = addCompoundToTimeline(on, payload.seq, at);
          return isRefused(r) ? { edits: [], created: [] } : r;
        },
      });
    }
    if (payload.kind === 'asset') {
      const asset = p.assets[payload.assetId];
      if (!asset || asset.kind === 'lut') {
        return over && over.type !== 'audio' ? { ...none, hint: { clipId: over.id, side: 'all' } } : none;
      }
      // A compound clip has no file whose place this one could take.
      if (held.alt && over && over.seqId != null) {
        return { ...none, refused: replaceEdits(p, over.id, asset).refused ?? undefined };
      }
      // With Alt over a clip of its kind the file takes that clip's place, and the clip keeps
      // everything that was done to it.
      const fits =
        !!over &&
        !p.tracks[over.trackId]?.locked &&
        (over.type === 'video'
          ? asset.kind === 'video'
          : over.type === 'image'
            ? asset.kind === 'image'
            : over.type === 'audio' && asset.kind !== 'image');
      if (held.alt && over && fits) {
        return { ...none, hint: { clipId: over.id, side: 'all' }, replace: over.id, mode: 'Replace' };
      }
      const rest = (payload.rest ?? []).flatMap((id) => (p.assets[id] ? [p.assets[id]] : []));
      return land(filesLoad(p, asset, rest, payload));
    }
    if (payload.kind === 'files') {
      // They have no length yet, so what is shown is the lane and the frame they begin at.
      const onto = lane && takes(lane, payload.types) ? target(lane.track.kind) : undefined;
      const sounds = payload.types.length > 0 && payload.types.every((type) => type.startsWith('audio/'));
      const lands = sounds && !ui().rippleMode ? undefined : { frame, onto };
      const s = snapped([frame], lands);
      frame = Math.max(0, Math.round(frame + s.adjust));
      const spot: Spot = { ...rules(held.insert), seq: p.seq, frame, trackId: onto };
      const between = filesGoBetween(p, spot, sounds);
      const refused = between ? filesRefused(p, spot, sounds) : null;
      if (refused) return { ...none, mode: NO_ROOM, refused };
      const here = !!onto && roomFor(p, spot);
      const mode = between ? 'Insert' : here ? 'Add here' : 'Add on a free track';
      return { ...none, line: frame, mode, spot, lane: between || here ? onto : undefined };
    }
    const make = (on: Project, at: { frame: number; videoTrackId?: ID }): OpResult => {
      const o = { frame: at.frame, trackId: at.videoTrackId };
      if (payload.kind === 'text')
        return addGenerator(on, 'text', { ...o, text: payload.text, init: payload.init });
      if (payload.kind === 'shape') return addGenerator(on, 'shape', { ...o, shape: payload.shape });
      return addGenerator(on, payload.type, o);
    };
    const length = lengthOf(make(p, { frame: 0 }));
    return land({ length, first: length, picture: true, sound: false, alone: false, place: make });
  };

  /** The library drag has left the lanes or is over: take its preview and its tracks away. */
  const endDrop = () => {
    drop.current = null;
    scroller.stop();
    noteScroll();
    setOpened(null);
    setDropHint(null);
    setDropLane(null);
    setPreview(null);
    showMode(null);
    refuseDrop(false);
  };

  /**
   * Show where the thing being dragged in from the library would land right now, and let the
   * view follow the pointer at its edges. As in a move, a track the drag has opened is scrolled
   * to as it is, and the edge leaves the lanes be meanwhile.
   */
  const hover = () => {
    const s = useDrag.getState();
    const plan =
      s.payload && session.canEdit ? dropPlan(s.payload, s.x, s.y, drop.current?.tracks ?? []) : null;
    if (!plan) {
      if (drop.current) endDrop();
      return;
    }
    drop.current = { tracks: plan.tracks };
    setOpened(plan.opened ?? null);
    setDropHint(plan.hint ?? null);
    setDropLane(plan.lane ?? null);
    setPreview(plan.edits, plan.line ?? null);
    showMode(plan.mode ?? null, { clientX: s.x, clientY: s.y }, plan);
    refuseDrop(plan.refused !== undefined);
    scroller.track(s.x, plan.opened && !store().tracks[plan.opened] ? null : s.y);
  };

  const dropped = (payload: DragPayload, x: number, y: number): boolean => {
    if (!session.canEdit) return false;
    const plan = dropPlan(payload, x, y, drop.current?.tracks ?? []);
    if (!plan) return false;
    // A track that was scrolled to and is now kept stays in view.
    if (plan.opened) reveal.current = null;
    endDrop();
    if (payload.kind === 'files') {
      // They are taken into the project in any case, and stay in the pool where they cannot land.
      if (plan.refused !== undefined) toast(plan.refused, 'info');
      void cmd.importFiles(payload.files, plan.spot);
      return true;
    }
    if (plan.refused !== undefined) {
      toast(plan.refused, 'info');
      return true;
    }
    if (plan.replace && payload.kind === 'asset') {
      cmd.replaceClip(plan.replace, payload.assetId, payload.sourceIn);
      return true;
    }
    if (plan.hint) {
      if (payload.kind === 'effect') cmd.applyEffect(payload.type, [plan.hint.clipId]);
      else if (payload.kind === 'look') cmd.applyLook(payload.look, [plan.hint.clipId]);
      else if (payload.kind === 'transition')
        cmd.applyTransition(payload.type, plan.hint.clipId, plan.hint.side === 'out' ? 'out' : 'in');
      else if (payload.kind === 'asset') {
        ui().select([plan.hint.clipId]);
        cmd.applyLut(payload.assetId);
      }
      return true;
    }
    if (plan.edits.length) {
      const before = store();
      commit(withMarkers(before, { edits: plan.edits, spans: plan.spans ?? [] }));
      cmd.sayReplaced(before, plan.lost ?? []);
      if (payload.kind === 'text' && plan.select?.length) cmd.editText(plan.select[0]);
      else if (plan.select) cmd.selectAdded(before, plan.select);
      cmd.offerShapeOf(before, plan.select ?? []);
    }
    return true;
  };

  // The subscriptions outlive a render, so they reach the handlers of the latest one through a
  // ref: subscribing afresh whenever the lanes change would drop the state of a drag in progress.
  const library = useRef({ hover, dropped, endDrop });
  library.current = { hover, dropped, endDrop };
  rerun.current = () => {
    if (drag.current) {
      if (!lostHold() && pointer.current) follow(pointer.current);
    } else if (drop.current) hover();
  };

  useEffect(() => {
    const unsub = useDrag.subscribe(() => library.current.hover());
    const undrop = onDrop((payload, x, y) => library.current.dropped(payload, x, y));
    return () => {
      unsub();
      undrop();
      if (drop.current) library.current.endDrop();
    };
  }, [scroller]);

  // Whatever changes the project while a drag is on, somebody else's edit most of all, changes
  // where it would land: that is worked out again at once, so that what is shown is always what
  // letting go would do, with the clip under a pointer that may not have moved at all.
  useEffect(
    () =>
      session.store.subscribe(() => {
        if (!judging.current) rerun.current();
      }),
    [session],
  );
  useEffect(() => {
    if (!editable) rerun.current();
  }, [editable]);

  // ───────────────────────────────────────────────────────────── render ──
  const peerSel = useMemo(() => {
    const m = new Map<ID, { color: string; name: string }>();
    for (const peer of peers)
      for (const id of peer.selection ?? [])
        if (!m.has(id)) m.set(id, { color: peer.user.color, name: peer.user.name });
    return m;
  }, [peers]);

  const viewL = scrollX - 300;
  const viewR = scrollX + width + 300;
  const inView = (c: Clip): boolean => !(c.start * ppf + c.duration * ppf < viewL || c.start * ppf > viewR);
  /**
   * Whether the clip is put in the page. The one that has the keyboard stays there while it is
   * scrolled out of view: taken out, it would let the keyboard fall back to the page as a whole.
   */
  const drawn = (c: Clip): boolean => inView(c) || c.id === focus?.id || c.id === summoned;
  /**
   * The one clip Tab stops at, so that the lanes are a single stop however many clips they hold:
   * the clip that has the keyboard; without one, the clip that had it last while it is selected
   * or nothing else is, else a selected clip, else the first one in view.
   */
  const tabStop = ((): ID | null => {
    const shown = (id: ID | null): id is ID => {
      const c = id ? live.clips[id] : undefined;
      return !!c && drawn(c) && lanes.some((l) => l.track.id === c.trackId);
    };
    if (focus && shown(focus.id)) return focus.id;
    const selected = selection.find(shown);
    if (shown(lastFocus) && (selectedSet.has(lastFocus) || !selected)) return lastFocus;
    if (selected) return selected;
    for (const lane of lanes) {
      const first = clipsOnTrack(live, lane.track.id).find(drawn);
      if (first) return first.id;
    }
    return null;
  })();
  /** Bars that lie on a wide clip: under its element nobody would see them or get hold of them. */
  const onTop = useMemo(
    () =>
      Array.from(overlapping).filter((id) => {
        const c = live.clips[id] as Clip | undefined;
        if (!c || !isBar(c, ppf)) return false;
        return clipsOnTrack(live, c.trackId).some(
          (other) => !isBar(other, ppf) && other.start < clipEnd(c) && clipEnd(other) > c.start,
        );
      }),
    [overlapping, live, ppf],
  );
  /** The bars that have an element all the same, a handful whatever the project holds. */
  const built = useMemo(() => {
    const ids = [tabStop, focus?.id, lastFocus, summoned, selectedTransition?.clipId, dropHint?.clipId];
    return new Set([...ids, ...onTop].filter((id) => id != null));
  }, [tabStop, focus?.id, lastFocus, summoned, selectedTransition?.clipId, dropHint?.clipId, onTop]);
  const faults = useMemo(
    () => barFaults(live, offline, session.thumbs, overlapping, ppf),
    [live, offline, session, overlapping, ppf, faultsVersion], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const marks = useMemo<BarMarks>(
    () => ({ selected: selectedSet, peers: peerSel, faults, built }),
    [selectedSet, peerSel, faults, built],
  );
  const cannotDecode = undecodable(session.thumbs);
  const speech = useSpeech();
  const cursor =
    tool === 'blade' ? 'crosshair' : tool === 'hand' ? 'grab' : tool === 'slip' ? 'ew-resize' : undefined;

  return (
    <div
      ref={ref}
      className="lanes"
      role="group"
      aria-label="Tracks"
      data-tool={tool}
      data-readonly={!editable || undefined}
      style={{ height, cursor }}
      onKeyDown={onKeyDown}
      onPointerDown={(e) => {
        press(e);
        // Someone who may only look can press things too, to go there. That holds nothing.
        const p = store();
        holding.current = session.canEdit ? heldBy(drag.current).map((id) => p.clips[id]) : [];
      }}
      onMouseDown={(e) => {
        // What the browser does by itself for an element that was hit. This one has come since.
        const el = pressedBar.current && clipElement(pressedBar.current);
        pressedBar.current = null;
        if (!el) return;
        e.preventDefault();
        el.focus({ preventScroll: true });
      }}
      onPointerMove={onPointerMove}
      onPointerUp={(e) => {
        lookAtPressed();
        finish(e, false);
      }}
      onPointerCancel={(e) => {
        toGrade.current = null;
        finish(e, true);
      }}
      onPointerLeave={() => {
        session.setPresence({ cursor: null });
        if (blade.current) blade.current.style.visibility = 'hidden';
        if (drag.current) return;
        showLevel(false);
        showLine(null);
      }}
      onDoubleClick={(e) => {
        // The lanes hold the pointer from the press on, so the event is aimed at them, not at the
        // clip: look up what lies under it.
        const line = lineUnder(e);
        if (line?.hit.key && !e.ctrlKey && !e.metaKey) {
          cmd.removeVolumePoint(line.track.id, line.hit.key.t);
          return;
        }
        const hit = document.elementFromPoint(e.clientX, e.clientY);
        const clip = under({ target: hit, clientX: e.clientX, clientY: e.clientY });
        if (tool !== 'select' || !clip || hit?.closest('[data-handle]')) return;
        if (clip.type === 'text') cmd.editText(clip.id);
        else if (clip.seqId != null) cmd.openCompound(clip.id);
      }}
      onContextMenu={(e) => {
        const clipEl = (e.target as HTMLElement).closest<HTMLElement>('[data-clip]');
        const { pointerType } = e.nativeEvent as PointerEvent;
        const id = under({ target: e.target, clientX: e.clientX, clientY: e.clientY, pointerType })?.id;
        // Asked for from the keyboard, the menu opens at the clip and not where the pointer was left.
        if (clipEl && id && e.button !== 2 && !e.ctrlKey && document.activeElement === clipEl) {
          e.preventDefault();
          openClipMenu(clipEl, id);
          return;
        }
        const line = lineUnder(e);
        if (line?.hit.key) {
          const { track, hit } = line;
          const { t } = line.hit.key;
          ui().set({
            selection: [],
            selectedTransition: null,
            selectedPoint: { trackId: track.id, t },
          });
          openContextMenu(e, [
            { label: 'Go to this volume point', onSelect: () => cmd.seek(hit.frame, false) },
            'separator',
            {
              label: 'Remove volume point',
              keys: shortcutOf('delete'),
              danger: true,
              onSelect: () => cmd.removeVolumePoint(track.id, t),
            },
            {
              label: 'Remove all volume points',
              danger: true,
              onSelect: () => cmd.clearVolumePoints(track.id),
            },
          ]);
          return;
        }
        const mark = (e.target as HTMLElement).closest<HTMLElement>('[data-handle="keyframe"]');
        if (id && mark) {
          const t = Number(mark.dataset.t);
          openContextMenu(e, [
            { label: 'Go to keyframe', onSelect: () => cmd.seek((store().clips[id]?.start ?? 0) + t, false) },
            editEntry(session.canEdit)({
              label: 'Delete keyframe',
              danger: true,
              onSelect: () => {
                const c = store().clips[id];
                if (c) commit([{ op: 'updateClip', id, patch: removeKeyframes(c, t) }]);
              },
            }),
          ]);
          return;
        }
        if (id && !selectedSet.has(id)) ui().select(ui().linkedSelection ? withLinked(store(), [id]) : [id]);
        const lane = laneAt(lanes, toY(e.clientY));
        const at = Math.max(0, Math.floor(toFrame(e.clientX)));
        const where = { clientX: e.clientX, clientY: e.clientY };
        openContextMenu(
          e,
          id ? clipMenu(store(), id, where, session.canEdit) : laneMenu(store(), lane, at, session.canEdit),
        );
      }}
    >
      {lanes.map((lane) => {
        const clips = clipsOnTrack(live, lane.track.id);
        const hole = gap?.trackId === lane.track.id ? gap : null;
        return (
          <div
            key={lane.track.id}
            className="lane"
            data-track={lane.track.id}
            data-kind={lane.track.kind}
            data-locked={lane.track.locked}
            data-hidden={lane.track.hidden || lane.track.muted}
            data-target={lane.track.id === dropLane || undefined}
            style={{ top: lane.top, height: lane.height }}
          >
            <LaneCanvas
              project={live}
              clips={clips}
              width={width}
              height={lane.height}
              scrollX={scrollX}
              ppf={ppf}
              offline={offline}
              ducking={ducks(lane.track) ? duckingOnTrack(live, lane.track.id, speech) : null}
              levels={!trackLines[lane.track.id]}
              marks={marks}
            />
            {hole && (
              <div
                className="lane__gap"
                aria-hidden="true"
                style={{ left: hole.start * ppf - scrollX, width: (hole.end - hole.start) * ppf }}
              >
                <span>Delete closes this gap</span>
              </div>
            )}
            <div
              className="lane__clips"
              // A list of the lane's clips to assistive technology; a lane without any is no list.
              role={clips.length ? 'listbox' : undefined}
              aria-multiselectable={clips.length ? true : undefined}
              aria-label={
                clips.length
                  ? `Clips on ${lane.track.name ? `${lane.label}, ${lane.track.name}` : lane.label}`
                  : undefined
              }
              style={{ transform: `translate3d(${-scrollX}px, 0, 0)` }}
            >
              {clips.map((c, i) => {
                if (!drawn(c) || (isBar(c, ppf) && !built.has(c.id))) return null;
                const prev = i > 0 && clipEnd(clips[i - 1]) === c.start ? clips[i - 1] : null;
                const win = prev && c.transIn ? cutTransitionWindow(prev, c) : null;
                const still = win && transitionRepeats(live, c);
                const cross = c.type === 'audio' ? crossfadeState(live, clips, i) : null;
                const peer = peerSel.get(c.id);
                const compound = compoundFacts(live, c);
                const missing = lacksMedia(live, c, offline);
                const arrival = missing ? null : arrivalFor(live, c, awaited);
                const damaged = cannotDecode(live, c);
                // A clip that has no sound at all here is not also said to lack a part of it.
                const lost = missing || damaged ? null : gravest(session.thumbs.soundLost(c, live));
                const hole = missing || damaged ? null : gravestGap(session.thumbs.pictureLost(c, live));
                return (
                  <ClipView
                    key={c.id}
                    clip={c}
                    ppf={ppf}
                    height={lane.height}
                    track={lane.label}
                    place={i + 1}
                    outOf={clips.length}
                    settings={settings}
                    locked={lane.track.locked}
                    tabStop={c.id === tabStop}
                    focused={focus?.id === c.id && focus.keyboard}
                    selected={selectedSet.has(c.id)}
                    transSel={selectedTransition?.clipId === c.id ? selectedTransition.side : null}
                    transBefore={cross ? cross.wanted.before : win ? win.before : 0}
                    transLen={
                      cross
                        ? cross.wanted.before + cross.wanted.after
                        : win
                          ? win.duration
                          : c.transIn
                            ? Math.min(c.transIn.duration, c.duration)
                            : 0
                    }
                    cross={cross?.state ?? null}
                    crossBefore={cross?.before ?? 0}
                    crossAfter={cross?.after ?? 0}
                    crossedIn={crossedAt(clips, i, 'in')}
                    crossedOut={crossedAt(clips, i, 'out')}
                    peerColor={peer?.color ?? null}
                    peerName={peer?.name ?? null}
                    hint={dropHint?.clipId === c.id ? dropHint.side : null}
                    fading={fading?.id === c.id ? fading.side : null}
                    fadeMoved={fading?.id === c.id && fading.moved}
                    missing={missing}
                    arrival={arrival}
                    undecodable={damaged}
                    soundLost={lost?.lost ?? null}
                    soundLostAt={lost?.frame ?? null}
                    pictureLost={hole?.lost ?? null}
                    pictureLostAt={hole?.from ?? null}
                    lossCut={!!(hole ?? lost)?.cut}
                    overlapping={overlapping.has(c.id)}
                    drift={driftOf(live, c)?.frames ?? 0}
                    repeatsHead={still?.head ?? 0}
                    repeatsTail={still?.tail ?? 0}
                    compoundName={compound?.name ?? null}
                    compoundState={compound?.state ?? 'ok'}
                    uses={compound?.uses ?? 0}
                    silent={compound?.silent ?? false}
                    unheard={compound?.unheard ?? false}
                    part={compound?.part ?? null}
                    ducked={c.type === 'audio' && ducks(lane.track)}
                  />
                );
              })}
            </div>
            {lane.track.kind === 'audio' && trackLines[lane.track.id] && (
              <VolumeLine
                volumeKeys={lane.track.volumeKeys}
                volume={lane.track.volume}
                width={width}
                height={lane.height}
                scrollX={scrollX}
                ppf={ppf}
                fps={fpsOf(live.settings)}
                selected={selectedPoint?.trackId === lane.track.id ? selectedPoint.t : null}
              />
            )}
          </div>
        );
      })}

      {/* Clips other people are dragging right now. */}
      {peers.flatMap((peer) =>
        (peer.dragging ?? []).map((g, i) => {
          const lane = lanes.find((l) => l.track.id === g.trackId);
          if (!lane) return null;
          return (
            <div
              // By place in the list: what a peer announces may name one clip twice.
              key={`${peer.clientId}:${i}`}
              className="peer-ghost"
              style={{
                left: g.start * ppf - scrollX,
                width: Math.max(2, g.duration * ppf),
                top: lane.top,
                height: lane.height,
                ['--c' as string]: peer.user.color,
              }}
            >
              <span>{peer.user.name}</span>
            </div>
          );
        }),
      )}
      {peers.map((peer) => {
        if (!peer.cursor || peer.cursor.area !== 'timeline') return null;
        const lane = lanes.find((l) => l.track.id === peer.cursor!.y);
        if (!lane) return null;
        return (
          <div
            key={peer.clientId}
            className="peer-cursor peer-cursor--tl"
            style={{
              left: peer.cursor.x * ppf - scrollX,
              top: lane.top + lane.height / 2,
              ['--c' as string]: peer.user.color,
            }}
          >
            <svg viewBox="0 0 16 16" width="14" height="14">
              <path
                d="M2 1.5l11 5.2-4.700 1.400-1.700 4.700L2 1.500z"
                fill="var(--c)"
                stroke="#0b0b0d"
                strokeWidth="1"
                strokeLinejoin="round"
              />
            </svg>
            <span>{peer.user.name}</span>
          </div>
        );
      })}

      {tool === 'blade' && <div ref={blade} className="blade" />}
      <div ref={modeTip} className="drop-mode" />
      {snapLine !== null && <div className="snapline" style={{ left: snapLine * ppf - scrollX }} />}
      {marquee && (
        <div
          className="marquee"
          style={{ left: marquee.x - scrollX, top: marquee.y, width: marquee.w, height: marquee.h }}
        />
      )}
      <div className="sr-only" role="status">
        {said}
      </div>
    </div>
  );
}

/**
 * The assets whose file cannot be had right now (see `mediaAvailable`): those that are offline, and
 * those that somebody is sending, with who does and how far they are. With the latter nothing is
 * wrong. Each is the same object for as long as it holds the same: the status of the media changes
 * with every step of an upload, and the lanes are painted again only when what they show does.
 */
function useAwayAssets(assets: Project['assets']): {
  offline: ReadonlySet<ID>;
  awaited: ReadonlyMap<ID, Arrival>;
} {
  const session = useSession();
  const { shared } = useSessionMeta();
  const arriving = useArriving();
  const version = useSyncExternalStore(session.media.subscribe, session.media.getVersion);
  const last = useRef({ offline: new Set<ID>(), awaited: new Map<ID, Arrival>() });
  return useMemo(() => {
    const offline = new Set<ID>();
    const awaited = new Map<ID, Arrival>();
    for (const a of Object.values(assets)) {
      if (a.kind === 'lut' || mediaAvailable(a, session.media.get(a.id), shared)) continue;
      const arrival = arriving.get(a.id);
      if (arrival) awaited.set(a.id, arrival);
      else offline.add(a.id);
    }
    const was = last.current;
    last.current = {
      offline:
        offline.size === was.offline.size && [...offline].every((id) => was.offline.has(id))
          ? was.offline
          : offline,
      awaited:
        awaited.size === was.awaited.size && [...awaited].every(([id, a]) => was.awaited.get(id) === a)
          ? was.awaited
          : awaited,
    };
    return last.current;
  }, [assets, arriving, shared, version, session]); // eslint-disable-line react-hooks/exhaustive-deps
}

// ───────────────────────────────────────────────────────────────── menus ──

const LABEL_NAMES = [
  'Blue',
  'Violet',
  'Pink',
  'Red',
  'Orange',
  'Amber',
  'Lime',
  'Emerald',
  'Teal',
  'Cyan',
  'Slate',
];

/** Where on screen a menu was asked for. */
interface MenuAt {
  clientX: number;
  clientY: number;
}

/**
 * A menu entry that leads to a further menu, which opens where this one was. It opens once this
 * one has closed and handed the keyboard back, and so like any menu: with its first entry focused
 * for someone working from the keyboard.
 */
const further = (label: string, at: MenuAt, items: () => MenuEntry[]): MenuEntry => ({
  label,
  onSelect: () => setTimeout(() => openContextMenu({ ...at, preventDefault: () => {} }, items())),
});

/**
 * The menu of a clip. What changes the project cannot be chosen by someone who may not edit;
 * copying, and finding the clip's file or its place, is for anyone.
 */
function clipMenu(p: Project, id: ID, at: MenuAt, editable: boolean): MenuEntry[] {
  const c = p.clips[id];
  if (!c) return [];
  const ui = useUI.getState();
  const edit = editEntry(editable);
  const timed = (c.type === 'video' || c.type === 'audio') && !c.freeze;
  const picture = c.type !== 'audio';
  // What is done to a compound clip as such is done to one: the clip and its other half, when
  // they are all that is selected.
  const compound = onlyCompound(p, ui.selection.includes(id) ? ui.selection : [id]);
  // The sound of a compound clip has no speed but the normal one. All there is to offer on it is
  // the way back there.
  const sound = c.seqId != null && c.type === 'audio';
  // The music goes down by the track: on those of all the selected sounds.
  const music =
    c.type === 'audio' ? soundTracksOf(p, [id, ...(ui.selection.includes(id) ? ui.selection : [])]) : [];
  const duck = music.map((track) => duckEntry(p, track));
  // The copied attributes as the menu has them when it is opened, not as they were under this one.
  const attributes = (): MenuEntry[] => {
    const { attributes: copied, pasteParts: chosen } = useUI.getState();
    const all = ATTRIBUTE_PARTS.every((part) => chosen.includes(part));
    return [
      { label: 'Copy attributes', keys: shortcutOf('copy-attrs'), onSelect: () => cmd.copyAttributes() },
      'separator',
      { heading: 'Paste attributes' },
      edit({
        label: all ? 'Everything' : partsInWords(chosen),
        keys: shortcutOf('paste-attrs'),
        onSelect: () => cmd.pasteAttributes(),
        disabled: !copied,
      }),
      !all &&
        edit({
          label: 'Everything',
          onSelect: () => cmd.pasteAttributes(ATTRIBUTE_PARTS),
          disabled: !copied,
        }),
      edit({
        label: 'Choose which…',
        keys: shortcutOf('choose-attrs'),
        onSelect: cmd.chooseAttributes,
        disabled: !copied,
      }),
      'separator',
      edit({ label: 'Grade only', onSelect: () => cmd.pasteAttributes(['grade']), disabled: !copied?.look }),
      edit({
        label: 'Look only',
        onSelect: () => cmd.pasteAttributes(['look', 'keyframes']),
        disabled: !copied?.look,
      }),
      edit({
        label: 'Effects only',
        onSelect: () => cmd.pasteAttributes(['effects', 'keyframes']),
        disabled: !copied?.look,
      }),
      edit({
        label: 'Transform only',
        onSelect: () => cmd.pasteAttributes(['transform', 'keyframes']),
        disabled: !copied?.look,
      }),
      c.type === 'audio' &&
        edit({
          label: 'Volume, pan and fades only',
          onSelect: () => cmd.pasteAttributes(['sound', 'keyframes']),
          disabled: !copied?.sound,
        }),
    ];
  };
  const range = (): MenuEntry[] => [
    { label: 'Mark clip', keys: shortcutOf('mark-clip'), onSelect: cmd.markClip },
    { label: 'Go to in', keys: shortcutOf('go-in'), onSelect: () => cmd.goToRange('in') },
    { label: 'Go to out', keys: shortcutOf('go-out'), onSelect: () => cmd.goToRange('out') },
  ];
  // The ramp the clip is on is the checked one: a ready-made shape, or none. A ramp that was
  // shaped by hand is none of them.
  const ramps = (): MenuEntry[] => {
    const shape = c.ramp ? shapeOf(c.ramp, c.reverse) : null;
    return [
      { label: 'None', checked: !c.ramp, onSelect: () => cmd.setRamp('none') },
      ...(Object.keys(RAMP_SHAPE_NAMES) as RampShape[]).map((name) => ({
        label: RAMP_SHAPE_NAMES[name],
        checked: shape === name,
        onSelect: () => cmd.setRamp(name),
      })),
      'separator',
      // The point is this clip's, whatever else is selected with it.
      { label: 'Add point at playhead', onSelect: () => void cmd.addRampPoint(c.id) },
    ];
  };
  const hasFile = !!c.assetId && !!p.assets[c.assetId];
  const drift = driftOf(p, c);
  const shots = new Set(ui.selection.map((other) => p.clips[other]?.linkId));
  const half = ui.selection.includes(id) && shots.size > 1 ? undefined : id;
  // The colour the clip has without a label.
  const plain = clipColor({ ...c, label: null });
  const labels: MenuEntry[] = [
    'separator',
    { heading: 'Label' },
    {
      swatches: LABEL_COLORS.map((color, i) => ({
        color,
        label: color === plain ? `${LABEL_NAMES[i]} (default)` : LABEL_NAMES[i],
        checked: clipColor(c) === color,
        onSelect: () => cmd.updateSelected({ label: color === plain ? null : color }),
      })),
    },
  ];
  return [
    edit({ label: 'Cut', keys: 'mod+x', onSelect: cmd.cut }),
    { label: 'Copy', keys: 'mod+c', onSelect: cmd.copy },
    edit({ label: 'Paste', keys: 'mod+v', onSelect: cmd.paste, disabled: !ui.clipboard.length }),
    edit({ label: 'Duplicate', keys: 'mod+d', onSelect: cmd.duplicate }),
    'separator',
    edit({ label: 'Split at playhead', keys: 'mod+b', onSelect: cmd.split }),
    c.type === 'video' &&
      !c.freeze &&
      edit({ label: 'Freeze frame at playhead', keys: 'shift+f', onSelect: cmd.freezeFrame }),
    edit({ label: 'Delete', keys: 'delete', onSelect: () => cmd.delete(false) }),
    edit({ label: 'Ripple delete', keys: 'shift+delete', onSelect: () => cmd.delete(true) }),
    'separator',
    // Going in changes nothing, so anyone can.
    compound && {
      label: 'Open',
      icon: <SquareStack />,
      keys: 'enter',
      onSelect: () => cmd.openCompound(compound.id),
    },
    compound &&
      missesSound(p, compound) &&
      edit({ label: 'Add its sound', onSelect: () => cmd.addCompoundSound(compound.id) }),
    compound &&
      edit({
        label: 'Take apart',
        keys: shortcutOf('take-apart'),
        onSelect: () => void cmd.takeApart(compound.id),
      }),
    compound && edit({ label: 'Make independent copy', onSelect: () => cmd.makeIndependent(compound.id) }),
    compound?.seqId != null &&
      !!sequenceOf(p, compound.seqId) &&
      edit({ label: 'Rename…', onSelect: () => renameCompound(compound.seqId!) }),
    edit({
      label: 'Make compound clip',
      icon: compound ? undefined : <SquareStack />,
      keys: shortcutOf('make-compound'),
      onSelect: cmd.makeCompound,
    }),
    'separator',
    c.type === 'text' && edit({ label: 'Edit text', onSelect: () => cmd.editText(c.id) }),
    hasFile && { label: 'Match frame', keys: 'f', onSelect: () => cmd.matchFrame(c.id) },
    hasFile && { label: 'Reveal in media pool', onSelect: () => cmd.revealInPool(c.id) },
    edit({ label: c.enabled ? 'Disable' : 'Enable', keys: 'd', onSelect: cmd.toggleEnabled }),
    edit(
      c.linkId
        ? { label: 'Unlink', icon: <Link2 />, keys: 'mod+shift+g', onSelect: cmd.unlink }
        : {
            label: 'Link selected',
            icon: <Link2 />,
            keys: 'mod+g',
            onSelect: cmd.link,
            disabled: ui.selection.length < 2,
          },
    ),
    // Only there for picture and sound that have come apart. The clip that was asked goes to the
    // other one; with several shots selected it is all of their sounds.
    drift &&
      edit({ label: 'Move into sync', icon: <Unlink2 />, onSelect: () => cmd.putInSync('move', half) }),
    drift && edit({ label: 'Slip into sync', onSelect: () => cmd.putInSync('slip', half) }),
    // Turning a clip round is not a change of speed: it leaves a ramp, and every length, alone.
    timed &&
      (!sound || c.reverse) &&
      edit({
        label: c.reverse ? 'Play forwards' : 'Reverse',
        onSelect: () => cmd.setReverse(!c.reverse),
      }),
    timed && !sound && edit({ label: 'Speed: 50%', onSelect: () => cmd.setSpeed(0.5) }),
    timed &&
      (!sound || c.speed !== 1 || !!c.ramp) &&
      edit({ label: 'Speed: 100%', onSelect: () => cmd.setSpeed(1) }),
    timed && !sound && edit({ label: 'Speed: 200%', onSelect: () => cmd.setSpeed(2) }),
    // A step away, like the two further down, and as a whole out of reach of someone who may not edit.
    timed &&
      !sound &&
      (editable ? further('Speed ramp…', at, ramps) : { label: 'Speed ramp…', disabled: true }),
    timed &&
      c.type === 'audio' &&
      !sound &&
      edit({
        label: 'Keep pitch',
        checked: c.keepPitch === true,
        onSelect: () => cmd.setKeepPitch(c.keepPitch !== true),
      }),
    c.type === 'audio' &&
      !sound &&
      edit({ label: 'Normalise loudness (−14 LUFS)', onSelect: () => void cmd.normalizeLoudness(-14) }),
    duck.length > 0 &&
      edit({
        label: duck[0].label,
        checked: duck.every(({ on }) => on),
        onSelect: () => cmd.toggleDucking(music),
      }),
    // Only there for a clip that shares frames with another: two people placed them at one moment.
    overlappingClips(p).has(id) &&
      edit({ label: 'Move to a free track', onSelect: () => commit(separateClips(p, [id])) }),
    'separator',
    picture &&
      edit({
        label: 'Add default transition',
        keys: shortcutOf('default-transition'),
        onSelect: cmd.addDefaultTransition,
      }),
    // For the selected sounds alone, whatever is linked to them: the key goes by the pictures when
    // there are any among what is selected.
    !picture &&
      !c.transIn &&
      edit({
        label: 'Add crossfade',
        keys: ui.selection.some((other) => p.clips[other] && p.clips[other].type !== 'audio')
          ? undefined
          : shortcutOf('default-transition'),
        onSelect: () => cmd.addCrossfade(),
      }),
    !picture &&
      !!c.transIn &&
      edit({ label: 'Remove crossfade', onSelect: () => cmd.removeCrossfades([...ui.selection, c.id]) }),
    edit({ label: 'Extend edit to playhead', keys: shortcutOf('extend-edit'), onSelect: cmd.extendEdit }),
    // Kept a step away, so that the menu stays short enough to take in at a glance.
    further('In and out…', at, range),
    further('Attributes…', at, attributes),
    // A row of colours has no way of showing that none of them can be chosen: it is left out.
    ...(editable ? labels : []),
  ];
}

/**
 * Menu for empty lane space: `lane` and `at` are the track and the frame under the pointer. All
 * of it changes the project.
 */
function laneMenu(p: Project, lane: Lane | null, at: number, editable: boolean): MenuEntry[] {
  const ui = useUI.getState();
  const edit = editEntry(editable);
  const gap = lane && !lane.track.locked ? rippleCloseGap(p, lane.track.id, at) : null;
  return [
    edit({ label: 'Paste', keys: 'mod+v', onSelect: cmd.paste, disabled: !ui.clipboard.length }),
    edit({
      label: 'Paste insert',
      keys: shortcutOf('paste-insert'),
      onSelect: cmd.pasteInsert,
      disabled: !ui.clipboard.length,
    }),
    edit({
      label: 'Close gap here',
      // A gap that cannot be closed stays on offer: choosing it says why.
      disabled: !lane || !gap || (!gap.edits.length && !gap.refused),
      onSelect: () => lane && cmd.closeGap(lane.track.id, at),
    }),
    'separator',
    edit({ label: 'Add text', keys: 't', onSelect: () => cmd.addTitle() }),
    edit({ label: 'Add adjustment layer', onSelect: cmd.addAdjustment }),
    'separator',
    edit({ label: 'Add video track', onSelect: () => cmd.addTrack('video') }),
    edit({ label: 'Add audio track', onSelect: () => cmd.addTrack('audio') }),
  ];
}

// ─────────────────────────────────────────────────────────────── canvas ──

/**
 * The canvas of a lane. It is rendered when something of its picture is another than the one that is
 * on it, and paints that (see `lanePainter.ts`).
 */
const LaneCanvas = memo(function LaneCanvas(picture: LanePicture) {
  const { thumbs } = useSession();
  const ref = useRef<HTMLCanvasElement>(null);
  const painter = useMemo(() => new LanePainter(thumbs), [thumbs]);
  const needed = picture.clips.some((c) => isMedia(c) || isBar(c, picture.ppf));

  useEffect(() => {
    const canvas = ref.current;
    const arrived = (files: ReadonlySet<ID> | null) => painter.arrived(files);
    const film = thumbs.film.subscribe(arrived);
    const wave = thumbs.wave.subscribe(arrived);
    // A canvas that the graphics device has lost is empty when it comes back.
    const restored = () => painter.arrived(null);
    canvas?.addEventListener('contextrestored', restored);
    return () => {
      film();
      wave();
      canvas?.removeEventListener('contextrestored', restored);
    };
  }, [thumbs, painter, needed]);

  useEffect(() => {
    if (ref.current) painter.paint(ref.current, picture);
  });

  if (!needed) return null;
  return (
    <canvas ref={ref} className="lane__canvas" style={{ width: picture.width, height: picture.height }} />
  );
}, samePicture);

// ───────────────────────────────────────────────────────────────── clip ──

interface ClipViewProps {
  clip: Clip;
  ppf: number;
  height: number;
  /** What the clip's track is called by its place: V1, A2. */
  track: string;
  /** Which clip of its track it is, and of how many: not all of them are elements. */
  place: number;
  outOf: number;
  settings: Project['settings'];
  /** The track is locked: the clip is there to be read, not to be selected. */
  locked: boolean;
  /** This is the clip Tab stops at. */
  tabStop: boolean;
  /** The keyboard is on this clip, and was brought there by the keyboard. */
  focused: boolean;
  selected: boolean;
  transSel: 'in' | 'out' | null;
  /** Frames of the incoming transition that sit before this clip's start (two-sided cuts). */
  transBefore: number;
  transLen: number;
  /**
   * What is heard of the crossfade at the head of a sound (see `CrossfadeState`), and in how many
   * frames either side of the cut. Null without one.
   */
  cross: CrossfadeState['state'] | null;
  crossBefore: number;
  crossAfter: number;
  /** A crossfade is at that edge of a sound: the fade there is not heard, and has no handle. */
  crossedIn: boolean;
  crossedOut: boolean;
  peerColor: string | null;
  peerName: string | null;
  hint: 'in' | 'out' | 'all' | null;
  /** The side whose fade handle is held, if one is. */
  fading: 'in' | 'out' | null;
  /** Whether that handle has been taken anywhere yet. From then on it marks the end of the fade. */
  fadeMoved: boolean;
  /** The media is not in the project any more, or its file is on neither this device nor the server. */
  missing: boolean;
  /** Somebody else is sending that file, or one inside this compound clip, at this moment. */
  arrival: Arrival | null;
  /** What the clip shows of its media cannot be decoded on this page. */
  undecodable: boolean;
  /** The preview played the clip without a part of its sound, which would not decode. */
  soundLost: LossKind | null;
  /** The frame of the timeline at which that silence begins, where the preview could say. */
  soundLostAt: number | null;
  /** The clip is without a part of its picture, which is damaged or not in its file, and from where on. */
  pictureLost: LossKind | null;
  pictureLostAt: number | null;
  /** What it is without, of its sound or its picture, is not in the file, which was cut off. */
  lossCut: boolean;
  /** The clip shares frames with another clip of its track. */
  overlapping: boolean;
  /** By how many frames it is out of sync with the other half of its recording: 0 when it is not. */
  drift: number;
  /** Frames at either end of the incoming transition that stand still (see `transitionRepeats`). */
  repeatsHead: number;
  repeatsTail: number;
  /**
   * What a compound clip has besides (see `CompoundFacts`). The name is null for any other clip,
   * and the rest says nothing then.
   */
  compoundName: string | null;
  compoundState: CompoundFacts['state'];
  uses: number;
  silent: boolean;
  unheard: boolean;
  part: string | null;
  /** It is a sound on a track that goes down while somebody speaks. */
  ducked: boolean;
}

const ClipView = memo(function ClipView({
  clip,
  ppf,
  height,
  track,
  place,
  outOf,
  settings,
  locked,
  tabStop,
  focused,
  selected,
  transSel,
  transBefore,
  transLen,
  cross,
  crossBefore,
  crossAfter,
  crossedIn,
  crossedOut,
  peerColor,
  peerName,
  hint,
  fading,
  fadeMoved,
  missing,
  arrival,
  undecodable,
  soundLost,
  soundLostAt,
  pictureLost,
  pictureLostAt,
  lossCut,
  overlapping,
  drift,
  repeatsHead,
  repeatsTail,
  compoundName,
  compoundState,
  uses,
  silent,
  unheard,
  part,
  ducked,
}: ClipViewProps) {
  const w = clipWidth(clip.duration, ppf);
  const heard: CrossfadeState | null = cross && {
    state: cross,
    before: crossBefore,
    after: crossAfter,
    wanted: { before: transBefore, after: transLen - transBefore },
  };
  const compound: CompoundFacts | null =
    compoundName === null ? null : { name: compoundName, state: compoundState, uses, silent, unheard, part };
  const Icon = compound ? SquareStack : ICONS[clip.type];
  const color = clipColor(clip);
  const roomy = w > LABEL_MIN_W;
  // The least a transition is drawn at, so it can be grabbed. On a short clip that would leave
  // nothing of the clip itself to take hold of, so there it gives way.
  const grip = Math.min(6, w * 0.3);
  const effects = effectsOf(clip).length;
  const look = lookOf(clip);
  const graded = !!clip.grade && clip.grade.enabled;
  // A page with no decoder at all is not said to lack the one this file needs.
  const gap = undecodable ? decoderGap(clip.type === 'audio' ? 'audio' : 'video') : null;
  const keyTimes = useMemo(
    () => (selected ? keyframeTimes(clip) : []),
    [clip.keyframes, clip.duration, selected], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const label =
    compoundName ??
    (clip.type === 'text' && clip.text ? clip.text.content.replace(/\s+/g, ' ') : clip.name || clip.type);

  return (
    <div
      className="clip"
      role="option"
      aria-label={describeClip(
        clip,
        track,
        settings,
        {
          offline: missing,
          arrival,
          undecodable,
          gap,
          soundLost: soundLost && { lost: soundLost, frame: soundLostAt, ...(lossCut && { cut: lossCut }) },
          pictureLost: pictureLost && { lost: pictureLost, from: pictureLostAt ?? clip.start, cut: lossCut },
          overlapping,
          drift,
          repeats: repeatsHead + repeatsTail > 0,
        },
        compound,
        { crossfade: heard && crossfadeSpoken(heard, settings), ducked },
      )}
      aria-selected={selected}
      aria-posinset={place}
      aria-setsize={outOf}
      aria-disabled={locked || undefined}
      tabIndex={tabStop ? 0 : -1}
      data-clip={clip.id}
      data-type={clip.type}
      data-compound={compound ? '' : undefined}
      data-selected={selected}
      data-focus={focused || undefined}
      data-disabled={!clip.enabled}
      data-hint={hint ?? undefined}
      data-missing={missing}
      data-overlap={overlapping || undefined}
      data-peer={peerColor !== null || undefined}
      data-compact={height < 40}
      data-narrow={w < NARROW_W}
      data-bar={w < BAR_W || undefined}
      style={{
        left: clip.start * ppf,
        width: w,
        height,
        ['--c' as string]: color,
        ['--peer' as string]: peerColor ?? 'transparent',
      }}
    >
      {roomy && compound && (
        <CompoundLabel
          clip={clip}
          facts={compound}
          width={w}
          settings={settings}
          missing={missing}
          arrival={arrival}
          undecodable={undecodable}
          soundLost={soundLost}
          pictureLost={pictureLost}
          lossCut={lossCut}
          overlapping={overlapping}
          drift={drift}
        />
      )}
      {roomy && !compound && (
        <div className="clip__label">
          <Icon />
          <span className="clip__name">{label}</span>
          {missing && (
            <span className="clip__chip">
              <CircleAlert />
              Offline
            </span>
          )}
          {arrival && (
            // A share by itself could be taken for a speed: it can be asked what it is of.
            <span
              className="clip__chip clip__chip--tip"
              data-chip="arriving"
              {...tip(arrivalNotice(arrival))}
            >
              <CloudUpload />
              {w > ARRIVAL_MIN_W ? arrivalNotice(arrival) : `${arrival.percent}%`}
            </span>
          )}
          {undecodable && !missing && (
            <span className="clip__chip">
              <FileWarning />
              {faultChip(gap)}
            </span>
          )}
          {(pictureLost || soundLost) && (
            // A warning, as an overlap is: the clip plays, and is without a part of what it has.
            <span
              className="clip__chip clip__chip--warn clip__chip--tip"
              data-chip="lost"
              {...tip(
                pictureLost
                  ? pictureLossNotice(pictureLost, null, lossCut)
                  : soundLossNotice(soundLost!, null, lossCut),
              )}
            >
              <TriangleAlert />
              {pictureLost ? pictureLossChip(pictureLost) : soundLossChip(soundLost!)}
            </span>
          )}
          {overlapping && (
            <span className="clip__chip clip__chip--warn">
              <Layers2 />
              Overlap
            </span>
          )}
          {drift !== 0 && (
            <span className="clip__chip clip__chip--warn clip__chip--tip" {...tip(driftTip(clip, drift))}>
              {w >= DRIFT_W && <Unlink2 />}
              {driftText(drift, settings)}
            </span>
          )}
          {clip.linkId && (drift === 0 || w >= DRIFT_W) && <Link2 className="clip__flag" />}
          {clip.freeze && (
            <span className="clip__chip">
              <Snowflake />
              Freeze
            </span>
          )}
          {!clip.freeze && clip.ramp && (
            <span className="clip__chip" title={`Speed ramp, ${rampSpeeds(clip, settings)}`}>
              <Gauge />
              {clip.reverse ? '−' : ''}
              Ramp
            </span>
          )}
          {!clip.freeze && !clip.ramp && (clip.speed !== 1 || clip.reverse) && (
            <span className="clip__chip">
              <Gauge />
              {clip.reverse ? '−' : ''}
              {Math.round(clip.speed * 100)}%
            </span>
          )}
          {graded && <Blend className="clip__flag" />}
          {look?.enabled && <Aperture className="clip__flag" />}
          {effects > 0 && (
            <span className="clip__chip">
              <Sparkles />
              {effects}
            </span>
          )}
        </div>
      )}
      {heard && (
        <CrossfadeBar heard={heard} ppf={ppf} grip={grip} selected={transSel === 'in'} settings={settings} />
      )}
      {!heard && clip.transIn && transLen > 0 && (
        <div
          className="clip__trans clip__trans--in"
          data-handle="trans-in"
          data-selected={transSel === 'in'}
          style={{ left: -transBefore * ppf, width: Math.max(grip, transLen * ppf) }}
        >
          {/* Where it stands still, for want of more of the file. */}
          {repeatsHead > 0 && <b style={{ left: 0, width: repeatsHead * ppf }} />}
          {repeatsTail > 0 && <b style={{ right: 0, width: repeatsTail * ppf }} />}
          <i data-trans-edge />
        </div>
      )}
      {clip.transOut && (
        <div
          className="clip__trans clip__trans--out"
          data-handle="trans-out"
          data-selected={transSel === 'out'}
          style={{ width: Math.max(grip, Math.min(clip.transOut.duration, clip.duration) * ppf) }}
        >
          <i data-trans-edge />
        </div>
      )}
      {clip.type === 'audio' && roomy && !crossedIn && (
        <div
          className="clip__fade clip__fade--in"
          data-handle="fade-in"
          data-held={fading === 'in'}
          style={{ left: fadeHandleAt(clip.fadeIn * ppf, fading === 'in' && fadeMoved) }}
        />
      )}
      {clip.type === 'audio' && roomy && !crossedOut && (
        <div
          className="clip__fade clip__fade--out"
          data-handle="fade-out"
          data-held={fading === 'out'}
          style={{ right: fadeHandleAt(clip.fadeOut * ppf, fading === 'out' && fadeMoved) }}
        />
      )}
      {/* On a wide clip a bar can lie over the handle of that one's edge, which would take its presses. */}
      {w < BAR_W && overlapping && <div className="clip__hold" />}
      {w >= BAR_W && <div className="clip__trim clip__trim--l" data-handle="start" />}
      {w >= BAR_W && <div className="clip__trim clip__trim--r" data-handle="end" />}
      {/* After the trim handles, so that a keyframe at the very edge of the clip can be taken hold of. */}
      {keyTimes.map((t) => (
        <i key={t} className="clip__kf" data-handle="keyframe" data-t={t} style={{ left: t * ppf }} />
      ))}
      {overlapping && <i className="clip__overlap" />}
      {peerColor && <span className="clip__peer">{peerName}</span>}
    </div>
  );
});

/** Under this width a clip that is out of sync keeps the number and leaves the signs beside it out. */
const DRIFT_W = 90;

/** What the chip of a clip that is out of sync means, and where it is put right. */
const driftTip = (clip: Clip, drift: number): string =>
  `Out of sync: ${driftSpoken(clip, drift)}. Its menu puts it right.`;

/**
 * The label of a compound clip: its name and the chips it has room for, the ones that matter most
 * first (see `chipsOf`). Each says what it means to a pointer that rests on it; the clip's own
 * name for screen readers has it all in words.
 */
function CompoundLabel({
  clip,
  facts,
  width,
  settings,
  missing,
  arrival,
  undecodable,
  soundLost,
  pictureLost,
  lossCut,
  overlapping,
  drift,
}: Pick<
  ClipViewProps,
  | 'clip'
  | 'settings'
  | 'missing'
  | 'arrival'
  | 'undecodable'
  | 'soundLost'
  | 'pictureLost'
  | 'lossCut'
  | 'overlapping'
  | 'drift'
> & {
  facts: CompoundFacts;
  width: number;
}) {
  const back = clip.reverse ? '−' : '';
  const chips = chipsOf(clip, facts, {
    missing,
    arrival,
    undecodable,
    gap: undecodable ? decoderGap(clip.type === 'audio' ? 'audio' : 'video') : null,
    soundLost,
    pictureLost,
    lossCut,
    overlapping,
    drift: drift ? { text: driftText(drift, settings), tip: driftTip(clip, drift) } : null,
    speed: clip.ramp
      ? `${back}Ramp`
      : clip.speed !== 1 || clip.reverse
        ? `${back}${Math.round(clip.speed * 100)}%`
        : null,
    speeds: clip.ramp && !clip.freeze ? rampSpeeds(clip, settings) : null,
  });
  const shown = chipsThatFit(chips, width);
  return (
    <div className="clip__label">
      <SquareStack />
      {nameFits(shown, width) && (
        <span className="clip__name" dir="auto">
          {facts.name}
        </span>
      )}
      {shown.map((chip) => {
        const Icon = CHIP_ICONS[chip.id];
        return (
          <span
            key={chip.id}
            className={cx(
              'clip__chip clip__chip--tip',
              chip.warn && 'clip__chip--warn',
              !chip.text && !chip.warn && 'clip__chip--sign',
            )}
            data-chip={chip.id}
            {...tip(chip.tip)}
          >
            <Icon />
            {chip.text}
          </span>
        );
      })}
    </div>
  );
}

export { useProject };
