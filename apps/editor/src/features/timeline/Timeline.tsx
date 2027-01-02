import {
  ArrowDownUp,
  AudioLines,
  Ellipsis,
  Eye,
  EyeOff,
  Film,
  Flag,
  Hand,
  Link2,
  Lock,
  LockOpen,
  Magnet,
  Maximize2,
  Mic,
  MousePointer2,
  MoveHorizontal,
  Plus,
  Scissors,
  SquareSplitHorizontal,
  SquareStack,
  Trash2,
  Type,
  VolumeX,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import {
  clamp,
  DEFAULT_TRACK_HEIGHT,
  editPoints,
  firstMarked,
  formatTimecode,
  framesToSeconds,
  MAIN,
  MARKER_COLORS,
  moveTrack,
  sequenceEnd,
  snapTo,
  tracksOf,
  type ID,
  type MarkedRange,
  type Marker,
  type Project,
  type Track,
} from '@tandem/core';
import {
  useComments,
  useLiveProject,
  usePeers,
  usePlayer,
  usePlayerState,
  useProject,
  useSession,
  useTimelineSettings,
} from '../../session/hooks';
import { captionTracks } from '../../state/captionList';
import { cmd, getTimelineWidth, setTimelineWidth } from '../../state/commands';
import { gapBefore } from '../../state/gaps';
import { whyNoPausesOn } from '../../state/hearCommands';
import { mark } from '../../state/keepMarks';
import { copyAllChapters } from '../../state/makeCommands';
import { beginGesture, commit } from '../../state/props';
import { useIsSelecting } from '../../state/selecting';
import { shortcutOf } from '../../state/shortcuts';
import { heldPoint } from '../../state/trackPoints';
import {
  clampPpf,
  LANE_HEIGHT,
  MAX_PPF,
  MIN_PPF,
  useUI,
  withLaneHeight,
  type SeqLevel,
} from '../../state/ui';
import {
  BOTTOM_ALREADY,
  clipFirst,
  lastTrack,
  noMarkers,
  NO_RANGE,
  TOP_ALREADY,
  whyNoEdit,
} from '../../state/why';
import { anySelected } from '../../state/selected';
import { useIsWorkOutside } from '../../state/working';
import { leftOut, useBar } from '../../ui/bar';
import {
  IconButton,
  MenuButton,
  openContextMenu,
  Popover,
  Slider,
  TextField,
  offProps,
  offTip,
  tip,
  whenCut,
  Button,
  ButtonRow,
  cx,
  hideTip,
  isMac,
  type MenuEntry,
  type MenuItemEntry,
} from '../../ui/core';
import { useDrag } from '../../ui/dnd';
import { CloseGap } from '../../ui/icons';
import { handFocus, usingKeyboard } from '../../ui/layers';
import { Resizer } from '../../ui/Resizer';
import { useOneStop, useToolbar } from '../../ui/toolbar';
import { headerLimits, headerWidth } from '../editor/arrange';
import { usePlace } from '../editor/places';
import { asTheyCame } from '../library/pool';
import { isPhone } from '../share/device';
import { editEntry, useCanEdit, useWhyNoEdit } from './access';
import { beatNear } from './beatMarks';
import { canvasTheme } from './canvasTheme';
import { clipMenu } from './clipMenu';
import { shownThrough } from './compoundLook';
import { Crumbs } from './Crumbs';
import { trackSays } from './describe';
import { EdgeScroller, timeAxis } from './edgeScroll';
import { keptTops, topAfter } from './keptScroll';
import { Lanes } from './Lanes';
import {
  LABEL_H,
  LABEL_TINT,
  laneHeights,
  layoutLanes,
  RULER_H,
  suitsWindow,
  tickInterval,
  TWO_LINES_FROM,
  type Lane,
} from './layout';
import { meterFall, watchLevels } from './levels';
import { LostClips } from './LostClips';
import { Selecting, touchedMenu } from './Selecting';
import { WorkInBar } from './WorkInBar';
import type { Session } from '../../session/session';
import './timeline.css';

/** The layout constants the stylesheet needs as well, handed to it as custom properties. */
const layoutVars = (headerW: number) =>
  ({
    '--tl-header-w': `${headerW}px`,
    '--tl-label-h': `${LABEL_H}px`,
    '--tl-label-tint': `${LABEL_TINT * 100}%`,
  }) as React.CSSProperties;

const onWindowResize = (fn: () => void): (() => void) => {
  window.addEventListener('resize', fn);
  return () => window.removeEventListener('resize', fn);
};
const windowWidth = (): number => window.innerWidth;

/** How far an arrow key moves the edge of the track names, alone and with Shift. */
const HEADER_STEPS = [8, 32] as const;

/** The height of `el`, which is 0 before it is in the page. */
function useHeight(el: React.RefObject<HTMLElement | null>): number {
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const measure = () => setHeight(el.current!.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el.current!);
    return () => observer.disconnect();
  }, [el]);
  return height;
}

/**
 * The projects whose timeline has been shown from end to end once, as each is when it is opened. In a
 * small window the timeline is a tab, and is made anew when that is opened again: the zoom and the
 * place somebody left it at are then still theirs.
 */
const begun = new WeakSet<Session>();

/** Tracks that share out more than this are too high for a phone: the eye has too far to go. */
const BODY_ON_A_PHONE = 340;

/**
 * The timeline. A drag in the lanes shows a new project with every move of the pointer, and each
 * of those renders this component. What it draws besides the lanes is therefore memoised and given
 * only the parts of the project it shows, which a drag leaves as they are; and nothing here reads
 * the zoom or the scroll position, which the parts that need them follow by themselves.
 */
export function Timeline() {
  const session = useSession();
  const player = usePlayer();
  const live = useLiveProject((p) => p);
  const set = useUI((s) => s.set);
  const place = usePlace<HTMLDivElement>('timeline', `${session.id} ${live.seq}`);
  const bodyRef = place.ref;
  const areaRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(800);
  const editable = useCanEdit();
  /**
   * How high a track is drawn is part of the project. Someone who may not change the project still
   * sets the lanes to the height they want to look at: for themselves, on this device, where it is
   * kept with the other settings of the interface so that the project opens that way again.
   */
  const ownHeights = useUI((s) => s.laneHeights[session.id]);
  const setOwnHeight = useCallback(
    (id: ID, h: number) => {
      const { laneHeights } = useUI.getState();
      const next = withLaneHeight(laneHeights, session.id, session.store.get().tracks, id, h);
      if (next !== laneHeights) set({ laneHeights: next });
    },
    [session, set],
  );
  const own = editable ? null : ownHeights;
  const phone = isPhone();
  const body = useHeight(bodyRef);
  /** The heights that were drawn when somebody took hold of the edge of a track: the others keep them. */
  const [held, setHeld] = useState<Readonly<Record<ID, number>> | null>(null);
  // By what is stored, and not by what a drag shows: no lane moves under a clip that is being carried.
  // Compared as text, so that an edit which leaves all of them as they are draws nothing again.
  const room = phone ? Math.min(body, BODY_ON_A_PHONE) : body;
  const drawn = useProject((p) => JSON.stringify(laneHeights(p, room, own, held)));
  const heights = useMemo(() => (body ? (JSON.parse(drawn) as Record<ID, number>) : null), [body, drawn]);
  const heads = useRef<HTMLDivElement>(null);
  const headsBar = useToolbar(heads, 'Tracks', '.th');
  const { lanes, height } = useMemo(() => layoutLanes(live, heights, body), [live.tracks, heights, body]); // eslint-disable-line react-hooks/exhaustive-deps
  const latest = useRef(heights);
  useLayoutEffect(() => {
    latest.current = heights;
  }, [heights]);
  const holdHeights = useCallback((on: boolean) => setHeld(on ? latest.current : null), []);
  const windowW = useSyncExternalStore(onWindowResize, windowWidth);
  const headerSet = useUI((s) => s.headerWidth);
  const headerW = headerWidth(windowW, headerSet, phone);
  const vars = useMemo(() => layoutVars(headerW), [headerW]);
  /** Moves the edge of the names by up to `delta` pixels and says how far it went. */
  const widenHeaders = (delta: number): number => {
    const now = headerWidth(windowW, useUI.getState().headerWidth);
    const next = headerWidth(windowW, now + delta);
    if (next !== now) set({ headerWidth: next });
    return next - now;
  };
  const settings = useTimelineSettings(live.settings);
  const end = sequenceEnd(live);
  const dragging = useUI((s) => s.preview !== null);

  useLayoutEffect(() => {
    const el = areaRef.current!;
    const measure = () => {
      const w = Math.max(100, el.clientWidth);
      setWidth(w);
      setTimelineWidth(w);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useKeptScroll(bodyRef, live.seq);

  // Opened with the whole sequence in view, it stays so until the person zooms. A drag is let end
  // first: what is under the pointer does not change its size there.
  useLayoutEffect(() => {
    if (width <= 100 || dragging) return;
    if (begun.has(session)) cmd.keepFitted();
    else cmd.zoomFit();
    begun.add(session);
  }, [width, end, dragging]); // eslint-disable-line react-hooks/exhaustive-deps

  // Wheel: ctrl/⌘ zooms around the pointer, shift (or a sideways swipe) scrolls time.
  useEffect(() => {
    const el = mainRef.current!;
    const onWheel = (e: WheelEvent) => {
      const { scrollX: sx } = useUI.getState();
      if (e.ctrlKey || e.metaKey || e.altKey) {
        e.preventDefault();
        const r = areaRef.current!.getBoundingClientRect();
        // Pinch gestures arrive as small ctrl+wheel deltas; mouse wheels as large ones.
        const factor = Math.exp(
          -e.deltaY * (e.ctrlKey && !e.metaKey && Math.abs(e.deltaY) < 40 ? 0.02 : 0.004),
        );
        cmd.zoom(factor, Math.max(0, e.clientX - r.left));
        return;
      }
      const horizontal = Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.shiftKey;
      const body = bodyRef.current!;
      const canScrollY = body.scrollHeight > body.clientHeight + 1;
      if (horizontal || !canScrollY) {
        e.preventDefault();
        const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        set({ scrollX: Math.max(0, sx + d) });
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [set]);

  // Keep the playhead on screen during playback by paging the view.
  useEffect(() => {
    if (!player) return;
    return player.onFrame((f) => {
      if (!player.getState().playing) return;
      const { ppf: z, scrollX: sx } = useUI.getState();
      const x = f * z - sx;
      if (x > width - 24 || x < 0) set({ scrollX: Math.max(0, f * z - 48) });
    });
  }, [player, width, set]);

  return (
    <div className="tl" style={vars}>
      {phone ? <TouchBar /> : <Toolbar />}
      <Crumbs />
      <div className="tl__main" ref={mainRef}>
        <div className="tl__corner" style={{ width: headerW, height: RULER_H }}>
          {!phone && <TrackAdder />}
        </div>
        <div className="tl__area" ref={areaRef}>
          <Ruler width={width} settings={settings} markers={live.markers} inside={live.seq !== MAIN} />
        </div>
        {/* Before the names and not at the end: from the clips, Tab leads to what a notice offers. */}
        {!phone && (
          <Resizer
            axis="x"
            after={false}
            style={{ left: headerW }}
            label="Width of the track names"
            size={headerW}
            limits={headerLimits(windowW)}
            steps={HEADER_STEPS}
            grows={1}
            onDrag={widenHeaders}
            onReset={() => set({ headerWidth: null })}
          />
        )}
        <div className="tl__body" ref={bodyRef} onScroll={place.onScroll}>
          <div className="tl__headers" ref={heads} style={{ width: headerW, height }} {...headsBar}>
            {lanes.map((lane) => (
              <TrackHeader key={lane.track.id} lane={lane} onOwnHeight={setOwnHeight} onHold={holdHeights} />
            ))}
          </div>
          <div className="tl__lanes">
            <Lanes lanes={lanes} heights={heights} height={height} width={width} live={live} />
          </div>
        </div>
        <Shade left={headerW} width={width} />
        <Playhead left={headerW} width={width} />
        <RemotePlayheads left={headerW} width={width} seq={live.seq} />
        {end === 0 && live.seq === MAIN && <EmptyHint assets={live.assets} editable={editable} />}
        {end === 0 && live.seq !== MAIN && (
          <div className="tl__hint">
            <SquareStack />
            <b>This compound clip is empty</b>
            <span>
              {editable ? 'Drag media here to fill it — or press' : 'Press'} <kbd className="kbd">U</kbd> to
              go back.
            </span>
          </div>
        )}
        <LostClips />
      </div>
      <Scrollbar left={headerW} width={width} end={end} />
    </div>
  );
}

/**
 * What the timeline says for as long as there is nothing on it: how something gets there. Once
 * there is media it can be dragged there, and a press puts all of it on, in the order it came.
 */
function EmptyHint({ assets, editable }: { assets: Project['assets']; editable: boolean }) {
  const phone = isPhone();
  // Over what is about to be dropped it would only be in the way.
  const carrying = useDrag((d) => d.payload !== null);
  const media = asTheyCame(Object.values(assets).filter((a) => a.kind !== 'lut'));
  const root = useRef<HTMLDivElement>(null);
  // The button goes with the empty timeline, whoever fills it and whether by adding, undo or redo: the
  // keyboard carries on at the clips there are then.
  useLayoutEffect(() => {
    const el = root.current!;
    return () => {
      if (el.contains(document.activeElement))
        handFocus(el, () => document.querySelector<HTMLElement>('.clip[tabindex="0"]'));
    };
  }, []);
  const addAll = () => {
    cmd.seek(0);
    cmd.addAssets(media);
    cmd.seek(0);
  };
  return (
    <div className="tl__hint" ref={root} data-carrying={carrying || undefined}>
      <Film />
      <b>{editable ? 'Your timeline is empty' : 'The timeline is empty'}</b>
      {!editable ? (
        <span>Nothing has been put on it yet.</span>
      ) : !media.length && phone ? (
        <>
          <span>Add videos, pictures, sound or a title from the library.</span>
          <Button size="sm" onClick={() => cmd.showPanel('library')}>
            Open the library
          </Button>
        </>
      ) : !media.length ? (
        <span>
          Import media, then drag it here — or press <kbd className="kbd">T</kbd> to start with a title.
        </span>
      ) : (
        <>
          <span>
            {phone
              ? 'What you have imported is in the library.'
              : media.length > 1
                ? 'Drag your files here, or put them on one after another.'
                : 'Drag your file here.'}
          </span>
          <Button size="sm" onClick={addAll}>
            {media.length > 1 ? 'Add all to the timeline' : 'Add it to the timeline'}
          </Button>
        </>
      )}
    </div>
  );
}

/**
 * How far down its tracks each timeline on the way into the open compound clip is scrolled. A
 * compound clip opens at its top track; going back, however many steps and whoever or whatever
 * the reason, the tracks outside are where they were left, with the clip that was open among them.
 */
function useKeptScroll(bodyRef: React.RefObject<HTMLDivElement | null>, seq: ID): void {
  const path = useUI((s) => s.seqPath);
  /** The timeline whose tracks are on screen, and how far down those further out are, main first. */
  const drawn = useRef(seq);
  const tops = useRef<number[]>([]);
  // Read as the way changes: by the time the other timeline is drawn, the list of its tracks may
  // be too short to be scrolled as far.
  useEffect(
    () =>
      useUI.subscribe((s, before) => {
        if (s.seqPath === before.seqPath) return;
        const known = openIn(before.seqPath) === drawn.current;
        const top = known ? (bodyRef.current?.scrollTop ?? 0) : null;
        tops.current = keptTops(tops.current, before.seqPath, s.seqPath, top);
      }),
    [bodyRef],
  );
  useLayoutEffect(() => {
    if (drawn.current === seq || openIn(path) !== seq) return;
    drawn.current = seq;
    const body = bodyRef.current;
    if (!body) return;
    body.scrollTop = tops.current[path.length] ?? 0;
    // What the keyboard is on, or the clip that was open, is on screen in any case.
    const active = document.activeElement;
    const el = body.contains(active) ? active : body.querySelector('.clip[data-selected="true"]');
    if (!el || el === body) return;
    const box = body.getBoundingClientRect();
    const { top, bottom } = el.getBoundingClientRect();
    body.scrollTop = topAfter(body.scrollTop, box, { top, bottom });
  }, [bodyRef, seq, path]);
}

/** The timeline that is open at the end of a way in. */
const openIn = (path: readonly SeqLevel[]): ID => path[path.length - 1]?.seq ?? MAIN;

// ───────────────────────────────────────────────────────────── toolbar ──

/** How much of the sequence a zoom shows, in words: what the zoom slider's value amounts to. */
function inView(frames: number, settings: Project['settings']): string {
  const seconds = framesToSeconds(frames, settings);
  const count = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'} in view`;
  if (seconds < 1) return count(Math.max(1, Math.round(frames)), 'frame');
  return seconds < 90 ? count(Math.round(seconds), 'second') : count(Math.round(seconds / 60), 'minute');
}

/** What the row of the tools gives up in a narrow window, first things first. */
const GOES = {
  /** The slider. Its two buttons and Fit stay. */
  slider: 1,
  /** What is being done that takes a while. It is a notice then, as in a window that has no bar. */
  work: 2,
  /** What puts something on the timeline: that is in `More tools` then, like all that goes after it. */
  add: 3,
  /** How the tools work. */
  ways: 4,
  /** What the zoom has besides the wheel and the keys. */
  zoom: 5,
  /**
   * How loud a recording is, and the lines between the groups. That it is made and for how long stays, with
   * the way to stop it.
   */
  meter: 6,
} as const;

const Toolbar = memo(function Toolbar() {
  const refused = useWhyNoEdit();
  const editable = refused === null;
  const tool = useUI((s) => s.tool);
  const snapping = useUI((s) => s.snapping);
  const ripple = useUI((s) => s.rippleMode);
  const linked = useUI((s) => s.linkedSelection);
  const held = useUI((s) => s.selectedGap);
  const gap = useProject((p) => gapBefore(p, held) !== null);
  const point = useUI((s) => s.selectedPoint);
  const pointed = useProject((p) => heldPoint(p, point) !== null);
  const hasSel = useAnySelected() || gap || pointed;
  const set = useUI((s) => s.set);
  // A tool that edits is put down when the access to edit goes: it would do nothing in the lanes.
  useEffect(() => {
    if (!editable && (tool === 'blade' || tool === 'slip')) set({ tool: 'select' });
  }, [editable, tool, set]);
  // Whoever is being recorded sees that they are, and the way to stop it, at every width.
  const recording = useUI((s) => !!s.recording);
  const working = useIsWorkOutside();
  // A finger on a tablet has that in the place of the zoom.
  const selecting = useIsSelecting();
  const bar = useRef<HTMLDivElement>(null);
  useBar(bar, 6, `${recording} ${working} ${selecting}`);
  const more = (): MenuEntry[] => [
    { label: 'Add marker', keys: 'm', off: refused, onSelect: () => cmd.addMarker() },
    { label: 'Add title', keys: 't', off: refused, onSelect: () => cmd.addTitle() },
    !recording && {
      label: 'Record voiceover',
      keys: 'shift+r',
      off: refused,
      onSelect: () => void cmd.toggleVoiceover(),
    },
    ...(leftOut(bar.current, GOES.ways)
      ? ([
          'separator',
          { label: 'Snapping', keys: 'n', checked: snapping, onSelect: () => set({ snapping: !snapping }) },
          {
            label: 'Ripple editing',
            keys: 'r',
            checked: ripple,
            off: refused,
            onSelect: () => set({ rippleMode: !ripple }),
          },
          {
            label: 'Linked selection',
            keys: 'mod+shift+l',
            checked: linked,
            onSelect: () => set({ linkedSelection: !linked }),
          },
        ] satisfies MenuEntry[])
      : []),
    ...(leftOut(bar.current, GOES.zoom)
      ? ([
          'separator',
          { label: 'Zoom out', keys: 'minus', onSelect: () => cmd.zoom(1 / 1.4) },
          { label: 'Zoom in', keys: 'equal', onSelect: () => cmd.zoom(1.4) },
          { label: 'Fit timeline', keys: 'shift+z', onSelect: () => cmd.zoomFit() },
        ] satisfies MenuEntry[])
      : []),
  ];
  return (
    <div className="tl__toolbar" ref={bar}>
      <ButtonRow label="Tools">
        <div className="tl__tools">
          <IconButton
            label="Selection tool"
            keys="v"
            tipPlace="top"
            active={tool === 'select'}
            onClick={() => set({ tool: 'select' })}
          >
            <MousePointer2 />
          </IconButton>
          <IconButton
            label="Blade tool"
            keys="b"
            tipPlace="top"
            active={tool === 'blade'}
            off={refused}
            onClick={() => set({ tool: 'blade' })}
          >
            <Scissors />
          </IconButton>
          <IconButton
            label="Slip tool"
            hint={`Slip tool: drag to show another part of the file. With ${isMac ? '⌘' : 'Ctrl'}: slide the clip between its neighbours.`}
            keys="y"
            tipPlace="top"
            active={tool === 'slip'}
            off={refused}
            onClick={() => set({ tool: 'slip' })}
          >
            <MoveHorizontal />
          </IconButton>
          <IconButton
            label="Hand tool"
            keys="h"
            tipPlace="top"
            active={tool === 'hand'}
            onClick={() => set({ tool: 'hand' })}
          >
            <Hand />
          </IconButton>
        </div>
        <div className="topbar__sep" data-goes={GOES.meter} />
        <IconButton
          label="Split at playhead"
          keys="mod+b"
          tipPlace="top"
          off={refused}
          onClick={() => cmd.split()}
        >
          <SquareSplitHorizontal />
        </IconButton>
        <IconButton
          label="Delete"
          keys="delete"
          tipPlace="top"
          off={refused ?? (!hasSel && clipFirst())}
          onClick={() => cmd.delete(false)}
        >
          <Trash2 />
        </IconButton>
        <IconButton
          label="Ripple delete"
          hint="Delete and close the gap"
          keys="shift+delete"
          tipPlace="top"
          off={refused ?? (!hasSel && clipFirst())}
          onClick={() => cmd.delete(true)}
        >
          <CloseGap />
        </IconButton>
        <div className="topbar__sep" data-goes={GOES.ways} />
        <IconButton
          label="Snapping"
          data-goes={GOES.ways}
          keys="n"
          tipPlace="top"
          active={snapping}
          onClick={() => set({ snapping: !snapping })}
        >
          <Magnet />
        </IconButton>
        <IconButton
          label="Ripple editing"
          data-goes={GOES.ways}
          hint="Close gaps: what follows moves along when you trim or delete"
          keys="r"
          tipPlace="top"
          active={ripple}
          off={refused}
          onClick={() => set({ rippleMode: !ripple })}
        >
          <ArrowDownUp style={{ transform: 'rotate(90deg)' }} />
        </IconButton>
        <IconButton
          label="Linked selection"
          data-goes={GOES.ways}
          keys="mod+shift+l"
          tipPlace="top"
          active={linked}
          onClick={() => set({ linkedSelection: !linked })}
        >
          <Link2 />
        </IconButton>
        <div className="topbar__sep" data-goes={GOES.meter} />
        <IconButton
          label="Add marker"
          keys="m"
          tipPlace="top"
          data-goes={GOES.add}
          off={refused}
          onClick={() => cmd.addMarker()}
        >
          <Flag />
        </IconButton>
        <IconButton
          label="Add title"
          keys="t"
          tipPlace="top"
          data-goes={GOES.add}
          off={refused}
          onClick={() => cmd.addTitle()}
        >
          <Type />
        </IconButton>
        <VoiceoverButton refused={refused} />
        <MenuButton className="icon-btn" label="More tools" data-comes={GOES.add} items={more}>
          <Ellipsis />
        </MenuButton>
      </ButtonRow>
      <div className="tl__room" />
      <WorkInBar goes={GOES.work} />
      <div className="tl__room" />
      {selecting ? <Selecting /> : <Zoom />}
    </div>
  );
});

/** Closer, further away, and all of it. */
function Zoom() {
  const ppf = useUI((s) => s.ppf);
  const settings = useProject((p) => p.settings);
  const lo = Math.log(MIN_PPF);
  const hi = Math.log(MAX_PPF);
  return (
    <ButtonRow label="Zoom">
      <IconButton
        label="Zoom out"
        keys="minus"
        tipPlace="top"
        data-goes={GOES.zoom}
        onClick={() => cmd.zoom(1 / 1.4)}
      >
        <ZoomOut />
      </IconButton>
      <div className="tl__zoom" data-goes={GOES.slider}>
        <Slider
          value={Math.log(ppf)}
          min={lo}
          max={hi}
          ariaLabel="Timeline zoom"
          valueText={(v) => inView(getTimelineWidth() / Math.exp(v), settings)}
          onChange={(v) => {
            const cur = useUI.getState().ppf;
            cmd.zoom(clampPpf(Math.exp(v)) / cur);
          }}
        />
      </div>
      <IconButton
        label="Zoom in"
        keys="equal"
        tipPlace="top"
        data-goes={GOES.zoom}
        onClick={() => cmd.zoom(1.4)}
      >
        <ZoomIn />
      </IconButton>
      <IconButton
        label="Fit timeline"
        keys="shift+z"
        tipPlace="top"
        data-goes={GOES.zoom}
        onClick={() => cmd.zoomFit()}
      >
        <Maximize2 />
      </IconButton>
    </ButtonRow>
  );
}

/**
 * The row of a phone: the cuts, and the zoom for who does not know of the two fingers. What else is done
 * to a clip is behind `More`, and with no clip selected what is done to the timeline.
 */
const TouchBar = memo(function TouchBar() {
  const session = useSession();
  const refused = useWhyNoEdit();
  const set = useUI((s) => s.set);
  const held = useUI((s) => s.selectedGap);
  const gap = useProject((p) => gapBefore(p, held) !== null);
  const hasSel = useAnySelected() || gap;
  const bar = useRef<HTMLDivElement>(null);
  const selecting = useIsSelecting();
  const none = refused ?? (!hasSel && clipFirst());
  const more = (): MenuEntry[] => {
    const { selection, snapping, rippleMode, linkedSelection } = useUI.getState();
    const project = session.store.get();
    const clip = selection.find((id) => project.clips[id]);
    if (clip) return touchedMenu(clipMenu(project, clip, refused));
    return [
      { label: 'Add title', onSelect: () => cmd.addTitle() },
      { label: 'Add marker', onSelect: () => cmd.addMarker() },
      'separator',
      { label: 'Snapping', checked: snapping, onSelect: () => set({ snapping: !snapping }) },
      { label: 'Ripple editing', checked: rippleMode, onSelect: () => set({ rippleMode: !rippleMode }) },
      {
        label: 'Linked selection',
        checked: linkedSelection,
        onSelect: () => set({ linkedSelection: !linkedSelection }),
      },
    ];
  };
  return (
    <div className="tl__toolbar touchbar" ref={bar}>
      {/* Somebody who may not edit has nothing to do with these. */}
      {!refused && (
        <ButtonRow label="Tools">
          <IconButton label="Split at playhead" tipPlace="top" onClick={() => cmd.split()}>
            <SquareSplitHorizontal />
          </IconButton>
          <IconButton label="Delete" tipPlace="top" off={none} onClick={() => cmd.delete(false)}>
            <Trash2 />
          </IconButton>
          <IconButton
            label="Ripple delete"
            hint="Delete and close the gap"
            tipPlace="top"
            off={none}
            onClick={() => cmd.delete(true)}
          >
            <CloseGap />
          </IconButton>
          <MenuButton className="icon-btn" label="More" items={more}>
            <Ellipsis />
          </MenuButton>
        </ButtonRow>
      )}
      <div className="tl__room" />
      {selecting ? (
        <Selecting />
      ) : (
        <ButtonRow label="Zoom">
          <IconButton label="Zoom out" tipPlace="top" onClick={() => cmd.zoom(1 / 1.4)}>
            <ZoomOut />
          </IconButton>
          <IconButton label="Zoom in" tipPlace="top" onClick={() => cmd.zoom(1.4)}>
            <ZoomIn />
          </IconButton>
          <IconButton label="Fit timeline" tipPlace="top" onClick={() => cmd.zoomFit()}>
            <Maximize2 />
          </IconButton>
        </ButtonRow>
      )}
    </div>
  );
});

const TrackAdder = memo(function TrackAdder() {
  const refused = useWhyNoEdit();
  return (
    <ButtonRow className="tl__adder" label="New tracks">
      <Button
        size="sm"
        variant="ghost"
        aria-label="Add video track"
        off={refused}
        onClick={() => cmd.addTrack('video')}
        {...tip('Add video track')}
      >
        <Plus />
        <Film />
      </Button>
      <Button
        size="sm"
        variant="ghost"
        aria-label="Add audio track"
        off={refused}
        onClick={() => cmd.addTrack('audio')}
        {...tip('Add audio track')}
      >
        <Plus />
        <AudioLines />
      </Button>
    </ButtonRow>
  );
});

// ─────────────────────────────────────────────────────────────── ruler ──

interface RulerProps {
  width: number;
  settings: Project['settings'];
  markers: Project['markers'];
  /** The inside of a compound clip is open: markers and comments are of the main timeline. */
  inside: boolean;
}

/**
 * The marked range on the ruler. An end that is not marked is that of the timeline: the bar runs out
 * there, without a line and without a handle. While playing goes round in it, the bar has an edge.
 */
function RangeBar({
  range,
  loop,
  ppf,
  scrollX,
}: {
  range: MarkedRange;
  loop: boolean;
  ppf: number;
  scrollX: number;
}) {
  // Only what of the project moves the bar: this is not drawn again for every edit.
  const start = useProject((p) => range.in ?? firstMarked(p, range.out ?? Infinity));
  const end = useProject((p) => range.out ?? Math.max(sequenceEnd(p), start + 1));
  const open = range.in === null ? 'in' : range.out === null ? 'out' : undefined;
  return (
    <div
      className="ruler__range"
      data-open={open}
      data-loop={loop || undefined}
      style={{ left: start * ppf - scrollX, width: Math.max(2, (end - start) * ppf) }}
    >
      {range.in !== null && <i data-range="in" />}
      {range.out !== null && <i data-range="out" />}
    </div>
  );
}

/** Whether there is a clip or a transition that a button would act on. */
function useAnySelected(): boolean {
  const selection = useUI((s) => s.selection);
  const selectedTransition = useUI((s) => s.selectedTransition);
  return useProject((p) => anySelected(p, { selection, selectedTransition }));
}

/** What a marker says when somebody rests on it: a name and a note, each read from its own side. */
const markerSaid = ({ name, note }: Marker): ReactNode => (
  <>
    <bdi>{name}</bdi>
    {note && ' — '}
    {note && <bdi>{note}</bdi>}
  </>
);

const Ruler = memo(function Ruler({ width, settings, markers: markerMap, inside }: RulerProps) {
  const session = useSession();
  const editable = useCanEdit();
  const player = usePlayer();
  const { range, loop } = usePlayerState();
  const ppf = useUI((s) => s.ppf);
  const scrollX = useUI((s) => s.scrollX);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rulerRef = useRef<HTMLDivElement>(null);
  // A film can have a hundred markers: they are one stop on the way to the clips, too.
  useOneStop(rulerRef);
  const comments = useComments();
  const [shownFrom, shownTo] = useShownThrough(width) ?? [0, width];
  const [editing, setEditing] = useState<{ marker: Marker; rect: DOMRect } | null>(null);
  const scrub = useRef<
    // `at` is where it was pressed. Until it has left that frame it is a click, and is not heard.
    | { kind: 'seek'; at: number; moved: boolean }
    | { kind: 'marker'; id: string; x0: number; moved: boolean }
    | { kind: 'range'; edge: 'in' | 'out' }
    | null
  >(null);
  /** Where the pointer last was during the scrub in progress. */
  const pointer = useRef<{ clientX: number; shiftKey: boolean } | null>(null);
  /**
   * The marker under the last press. The ruler holds the pointer from the press on, so the click
   * and double-click that follow are aimed at the ruler itself and no longer say which marker.
   */
  const pressed = useRef<string | null>(null);
  /** Runs the scrub in progress again where the pointer last was. */
  const rerun = useRef<() => void>(() => {});
  const fps = settings.fpsNum / settings.fpsDen;

  const scroller = useMemo(
    () =>
      new EdgeScroller(
        [
          timeAxis(
            () => rulerRef.current,
            () => session.store.get(),
          ),
        ],
        () => rerun.current(),
      ),
    [session],
  );
  useEffect(
    () => () => {
      scroller.stop();
      if (scrub.current?.kind === 'seek') cmd.scrub(null);
    },
    [scroller],
  );
  // A marker is of the main timeline: its editor does not stay open over the inside of a compound clip.
  useEffect(() => {
    if (inside) setEditing(null);
  }, [inside]);

  useEffect(() => {
    const canvas = canvasRef.current!;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(RULER_H * dpr);
    const ctx = canvas.getContext('2d')!;
    const theme = canvasTheme(canvas);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, RULER_H);
    const { major, minor } = tickInterval(ppf, fps);
    const step = major / minor;
    const first = Math.floor(scrollX / ppf / major) * major;
    const last = (scrollX + width) / ppf;
    ctx.font = '500 10px "JetBrains Mono Variable", ui-monospace, monospace';
    ctx.textBaseline = 'top';
    // Where the words "Not shown" lie. A time they would cover in part is left out: what is left
    // of it to the side of the words reads as another time.
    const words = [
      ...(hasRoomForWords(shownFrom) ? [[shownFrom - NOT_SHOWN_W, shownFrom - NOT_SHOWN_GAP]] : []),
      ...(hasRoomForWords(width - shownTo) ? [[shownTo + NOT_SHOWN_GAP, shownTo + NOT_SHOWN_W]] : []),
    ];
    for (let f = first; f <= last; f += major) {
      for (let k = 0; k < minor; k++) {
        const x = Math.round((f + k * step) * ppf - scrollX) + 0.5;
        if (x < -1 || x > width + 1) continue;
        ctx.strokeStyle = k === 0 ? theme.tick : theme.tickMinor;
        ctx.beginPath();
        ctx.moveTo(x, k === 0 ? RULER_H - 11 : RULER_H - 5);
        ctx.lineTo(x, RULER_H);
        ctx.stroke();
      }
      const x = f * ppf - scrollX;
      if (x > -80 && x < width) {
        const time = formatTimecode(f, settings);
        const [left, right] = [x + 4, x + 4 + ctx.measureText(time).width];
        if (words.some(([from, to]) => left < to && right > from)) continue;
        ctx.fillStyle = theme.rulerLabel;
        ctx.fillText(time, left, 5);
      }
    }
  }, [width, ppf, scrollX, fps, settings, shownFrom, shownTo]);

  const frameAt = (clientX: number, snapEdits: boolean): number => {
    const r = canvasRef.current!.getBoundingClientRect();
    let f = Math.max(0, Math.round((clientX - r.left + useUI.getState().scrollX) / useUI.getState().ppf));
    if (snapEdits && useUI.getState().snapping) {
      // The project as it is when the pointer asks: this component is not drawn again for clips.
      const project = session.store.get();
      const pts = [...editPoints(project), ...Object.values(project.markers).map((m) => m.frame)].sort(
        (a, b) => a - b,
      );
      const { ppf } = useUI.getState();
      // Somebody who scrubs along a song looks for more than its beats: those reach less far.
      f = snapTo(f, pts, 6 / ppf) ?? beatNear(project, [f], ppf, undefined, 4)?.line ?? f;
    }
    return f;
  };

  /** Carry the scrub in progress to where the pointer is. */
  const scrubTo = (at: { clientX: number; shiftKey: boolean }) => {
    const s = scrub.current;
    if (!s) return;
    if (s.kind === 'seek') {
      const f = frameAt(at.clientX, !at.shiftKey);
      s.moved ||= f !== s.at;
      if (s.moved) cmd.scrub(f);
    } else if (s.kind === 'marker' && session.canEdit) {
      // A press that barely moves is a click (or half a double-click), not a drag.
      if (!s.moved && Math.abs(at.clientX - s.x0) < 3) return;
      const m = session.store.get().markers[s.id];
      const f = frameAt(at.clientX, false);
      if (m && m.frame !== f) {
        if (!s.moved) session.store.beginGesture();
        s.moved = true;
        commit([{ op: 'setMarker', marker: { ...m, frame: f } }], true);
      }
    } else if (s.kind === 'range' && player) {
      const now = player.getState().range;
      if (!now) return;
      const f = frameAt(at.clientX, true);
      const to =
        s.edge === 'in'
          ? { in: now.out === null ? f : Math.min(f, now.out - 1), out: now.out }
          : { in: now.in, out: Math.max(f, (now.in ?? 0) + 1) };
      if (to.in !== now.in || to.out !== now.out) mark(session, to, s.edge);
    }
  };
  rerun.current = () => {
    if (pointer.current) scrubTo(pointer.current);
  };
  const endScrub = (e: React.PointerEvent) => {
    e.currentTarget.releasePointerCapture(e.pointerId);
    if (scrub.current?.kind === 'seek') cmd.scrub(null);
    scrub.current = null;
    pointer.current = null;
    scroller.stop();
  };

  const editMarker = (id: string) => {
    const marker = session.store.get().markers[id];
    const el = Array.from(rulerRef.current?.querySelectorAll<HTMLElement>('[data-marker]') ?? []).find(
      (m) => m.dataset.marker === id,
    );
    if (!marker || !el || !session.canEdit) return;
    // The marker's tooltip would name it as it was before the edit, right over the editor.
    hideTip();
    setEditing({ marker, rect: el.getBoundingClientRect() });
  };
  // By key, for the one at the playhead: it has been brought into view, and drawn there by now.
  const asked = useUI((s) => s.revealMarker);
  useEffect(() => {
    if (!asked) return;
    useUI.getState().set({ revealMarker: null });
    editMarker(asked);
  }, [asked]);

  const markers = Object.values(markerMap);
  return (
    <div
      ref={rulerRef}
      className="ruler"
      data-readonly={!editable || undefined}
      style={{ height: RULER_H }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        const el = e.target as HTMLElement;
        e.currentTarget.setPointerCapture(e.pointerId);
        // Beside the flag, in the room it keeps around itself, a press goes to the marker as snapping
        // does and is a scrub from there: only the flag itself is dragged.
        const beside = !el.closest('svg');
        const near = el.closest<HTMLElement>('[data-marker]')?.dataset.marker;
        const mk = beside && (e.shiftKey || !useUI.getState().snapping) ? undefined : near;
        const edge = el.closest<HTMLElement>('[data-range]')?.dataset.range as 'in' | 'out' | undefined;
        pressed.current = mk ?? null;
        if (mk && !beside) {
          scrub.current = { kind: 'marker', id: mk, x0: e.clientX, moved: false };
          cmd.seek(markerMap[mk].frame, false);
        } else if (edge) scrub.current = { kind: 'range', edge };
        else {
          const at = mk ? markerMap[mk].frame : frameAt(e.clientX, !e.shiftKey);
          scrub.current = { kind: 'seek', at, moved: false };
          if (player?.getState().playing) player.pause();
          cmd.seek(at, false);
        }
      }}
      onPointerMove={(e) => {
        if (!scrub.current) return;
        pointer.current = { clientX: e.clientX, shiftKey: e.shiftKey };
        scrubTo(pointer.current);
        scroller.track(e.clientX);
      }}
      onPointerUp={endScrub}
      onPointerCancel={endScrub}
      onDoubleClick={() => {
        if (pressed.current) editMarker(pressed.current);
      }}
      onContextMenu={(e) => {
        // The menu of a marker belongs to its flag, also when a key asks for it. Beside the flag it is the
        // ruler's, which can put another marker there.
        const el = e.target as HTMLElement;
        const flag = el.closest('svg') || e.button !== 2 ? el.closest<HTMLElement>('[data-marker]') : null;
        const id = flag?.dataset.marker;
        const marker = id ? markerMap[id] : undefined;
        // Snapped like a click on the ruler, unless that lands on a marker that is already there.
        const snapped = frameAt(e.clientX, true);
        const at = markers.some((m) => m.frame === snapped) ? frameAt(e.clientX, false) : snapped;
        // A range is marked to play it or to go to its ends, which anyone may. The rest changes
        // the project.
        const edit = editEntry(whyNoEdit(session.getMeta()));
        // What is marked and played here is the timeline, also behind an open source monitor.
        openContextMenu(e, [
          marker ? edit({ label: 'Edit marker…', onSelect: () => editMarker(marker.id) }) : null,
          !inside &&
            edit(
              marker
                ? {
                    label: 'Delete marker',
                    danger: true,
                    onSelect: () => commit([{ op: 'removeMarker', id: marker.id }]),
                  }
                : { label: 'Add marker here', onSelect: () => cmd.addMarker(at) },
            ),
          // What is copied is looked at when it is asked for: by then somebody may have moved a marker.
          !inside && {
            label: 'Copy as chapters',
            off: !markers.length && noMarkers(),
            onSelect: copyAllChapters,
          },
          !inside && 'separator',
          { label: 'Mark in', keys: shortcutOf('mark-in'), onSelect: () => cmd.markIn('line') },
          { label: 'Mark out', keys: shortcutOf('mark-out'), onSelect: () => cmd.markOut('line') },
          { label: 'Mark clip', keys: shortcutOf('mark-clip'), onSelect: () => cmd.markClip('line') },
          {
            label: 'Clear in and out',
            keys: shortcutOf('clear-range'),
            off: !range && NO_RANGE,
            onSelect: () => cmd.clearRange('line'),
          },
          { label: 'Go to in', keys: shortcutOf('go-in'), onSelect: () => cmd.goToRange('in', 'line') },
          { label: 'Go to out', keys: shortcutOf('go-out'), onSelect: () => cmd.goToRange('out', 'line') },
          { label: 'Play in to out', keys: shortcutOf('play-range'), onSelect: () => cmd.playRange('line') },
          {
            label: 'Play around the playhead',
            keys: shortcutOf('play-around'),
            onSelect: () => cmd.playAround('line'),
          },
          'separator',
          edit({
            label: 'Add default transition',
            keys: shortcutOf('default-transition'),
            onSelect: () => cmd.addDefaultTransition(),
          }),
          edit({
            label: 'Extend edit to playhead',
            keys: shortcutOf('extend-edit'),
            onSelect: () => cmd.extendEdit(),
          }),
        ]);
      }}
    >
      <canvas ref={canvasRef} style={{ width, height: RULER_H }} />
      {inside && <NotShown width={width} />}
      {range && <RangeBar range={range} loop={loop} ppf={ppf} scrollX={scrollX} />}
      {markers.map((m) => (
        <button
          key={m.id}
          type="button"
          className="marker"
          data-marker={m.id}
          aria-label={`Marker ${m.name}, ${formatTimecode(m.frame, settings)}${m.note ? `: ${m.note}` : ''}`}
          style={{ left: m.frame * ppf - scrollX, ['--c' as string]: m.color }}
          {...(editing?.marker.id === m.id ? {} : tip(markerSaid(m), undefined, 'top'))}
          onClick={(e) => {
            // A press of the pointer is the ruler's (it seeks, drags, and edits on the second
            // press), so only a click that no pointer made is acted on here: Enter or Space.
            if (e.detail !== 0) return;
            cmd.seek(m.frame);
            editMarker(m.id);
          }}
        >
          <svg viewBox="0 0 10 12" width="10" height="12" aria-hidden>
            <path d="M1 1h8v7L5 11 1 8z" fill="var(--c)" stroke="rgba(0,0,0,0.5)" strokeWidth="1" />
          </svg>
        </button>
      ))}
      {(inside ? [] : comments)
        .filter((c) => !c.resolved)
        .map((c) => (
          <button
            key={c.id}
            type="button"
            className="ruler__comment"
            aria-label={`Comment by ${c.authorName} at ${formatTimecode(c.frame, settings)}: ${c.text.slice(0, 80)}`}
            style={{ left: c.frame * ppf - scrollX, background: c.authorColor }}
            {...tip(
              <>
                <bdi>{c.authorName}</bdi>: <bdi>{c.text.slice(0, 80)}</bdi>
              </>,
              undefined,
              'top',
            )}
            onPointerDown={(e) => {
              hideTip();
              e.stopPropagation();
            }}
            onClick={() => {
              cmd.seek(c.frame, false);
              useUI.getState().set({ revealComment: c.id });
              cmd.showPanel('comments');
            }}
          />
        ))}
      {editing && (
        <MarkerEditor marker={editing.marker} rect={editing.rect} onClose={() => setEditing(null)} />
      )}
    </div>
  );
});

/** What the marker colours are called, in the order of `MARKER_COLORS`. */
const MARKER_COLOR_NAMES = ['Amber', 'Red', 'Green', 'Blue', 'Purple', 'Pink', 'White'];

function MarkerEditor({ marker, rect, onClose }: { marker: Marker; rect: DOMRect; onClose: () => void }) {
  const session = useSession();
  const now = useProject((p) => p.markers[marker.id]);
  const m = now ?? marker;
  // An undo, or somebody else, can take the marker away while this is open. What is typed then has nowhere
  // to go, and the field says so.
  useEffect(() => {
    if (!now) onClose();
  }, [now, onClose]);
  /**
   * Typing is one undo step for each visit to a field, as in the inspector's text fields: `typed`
   * joins a change to the step that the visit began. A colour is a step of its own.
   */
  const update = (patch: Partial<Marker>, typed = false) => {
    const current = session.store.get().markers[marker.id];
    if (current) commit([{ op: 'setMarker', marker: { ...current, ...patch } }], typed);
  };
  // The name field has the keyboard as the editor opens, but through the popover, which takes the
  // focus itself first: a step that began only on focus could be missed, and the first letter
  // typed would then join the step before it, which is usually the one that made the marker.
  useEffect(() => beginGesture(), []);
  // What it is called to begin with is in nobody's way: the first letter typed takes its place.
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => card.current?.querySelector('input')?.select(), []);
  const lost = (): string => 'This marker was removed.';
  return (
    <Popover anchor={rect} onClose={onClose} style={{ width: 240, padding: 8 }}>
      <div
        ref={card}
        className="marker-ed"
        onKeyDownCapture={(e) => {
          // Enter in the name closes the editor, and focus is back on the marker before the key
          // has had its own effect, which on a button is to press it: the editor would open again.
          if (e.key === 'Enter' && e.target instanceof HTMLInputElement) e.preventDefault();
        }}
      >
        <TextField
          value={m.name}
          onChange={(name) => update({ name }, true)}
          onFocus={beginGesture}
          onLost={lost}
          autoFocus
          ariaLabel="Marker name"
          onEnter={onClose}
        />
        <TextField
          value={m.note}
          onChange={(note) => update({ note }, true)}
          onFocus={beginGesture}
          onLost={lost}
          multiline
          rows={2}
          placeholder="Note"
          ariaLabel="Marker note"
        />
        <div className="marker-ed__foot">
          <div className="marker-ed__colors" role="radiogroup" aria-label="Marker colour">
            {MARKER_COLORS.map((c, i) => (
              <button
                key={c}
                type="button"
                className="menu-swatch"
                role="radio"
                aria-checked={m.color === c}
                aria-label={MARKER_COLOR_NAMES[i] ?? c}
                onClick={() => update({ color: c })}
                style={{ background: c }}
                {...tip(MARKER_COLOR_NAMES[i] ?? c)}
              />
            ))}
          </div>
          <Button
            size="sm"
            variant="danger"
            onClick={() => {
              commit([{ op: 'removeMarker', id: marker.id }]);
              onClose();
            }}
          >
            Delete
          </Button>
        </div>
      </div>
    </Popover>
  );
}

// ──────────────────────────────────────────────────────────── playhead ──

const Playhead = memo(function Playhead({ left, width }: { left: number; width: number }) {
  const player = usePlayer();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!player) return;
    const place = () => {
      const el = ref.current;
      if (!el) return;
      const { ppf, scrollX } = useUI.getState();
      const x = Math.floor(player.getFrame()) * ppf - scrollX;
      el.style.transform = `translate3d(${left + x}px, 0, 0)`;
      el.style.visibility = x < -1 || x > width + 1 ? 'hidden' : 'visible';
    };
    place();
    const offFrame = player.onFrame(place);
    const offUi = useUI.subscribe((s, p) => {
      if (s.ppf !== p.ppf || s.scrollX !== p.scrollX) place();
    });
    return () => {
      offFrame();
      offUi();
    };
  }, [player, left, width]);
  return (
    <div ref={ref} className="playhead">
      <svg viewBox="0 0 13 14" width="13" height="14" aria-hidden>
        <path d="M1 1h11v7.500L6.500 13 1 8.500z" />
      </svg>
    </div>
  );
});

/**
 * The stretch of the open compound clip that is seen through the clip it was opened through, from
 * and to where in a view `width` wide; null when it was opened through none (see `shownThrough`).
 */
function useShownThrough(width: number): [number, number] | null {
  const path = useUI((s) => s.seqPath);
  const ppf = useUI((s) => s.ppf);
  const scrollX = useUI((s) => s.scrollX);
  // Written as text, so that an edit which leaves the stretch as it is draws nothing again.
  const shown = useProject((p) => {
    const stretch = path.length ? shownThrough(p, path) : null;
    return stretch ? `${stretch.from} ${stretch.to}` : null;
  });
  if (shown === null) return null;
  const [from, to] = shown.split(' ').map((frame) => clamp(Number(frame) * ppf - scrollX, 0, width));
  return [from, to];
}

/**
 * While a compound clip is open that was opened through a clip which shows a part of it: a shade
 * over the rest, on the ruler and on the lanes. What lies there can be edited like anything else
 * and is only not seen through that clip, which the ruler says in words (`NotShown`).
 */
const Shade = memo(function Shade({ left, width }: { left: number; width: number }) {
  const shown = useShownThrough(width);
  if (!shown) return null;
  const [from, to] = shown;
  return (
    <div className="tl__shade" style={{ left, width }} aria-hidden>
      {from > 0 && <i data-side="before" style={{ left: 0, width: from }} />}
      {to < width && <i data-side="after" style={{ left: to, right: 0 }} />}
    </div>
  );
});

/**
 * What the words "Not shown" take from the edge on, the space before them and that of their box
 * included, and so the least room they are written in.
 */
const NOT_SHOWN_W = 72;
/** How far they stand from the edge of the stretch they are said of. */
const NOT_SHOWN_GAP = 4;
const hasRoomForWords = (room: number): boolean => room >= NOT_SHOWN_W;

/**
 * The shaded stretches of the ruler in words, with what to do about them. They are part of the
 * ruler: a press on one goes to the frame under it like any other.
 */
const NotShown = memo(function NotShown({ width }: { width: number }) {
  const shown = useShownThrough(width);
  if (!shown) return null;
  const [from, to] = shown;
  const stretch = (side: 'before' | 'after', style: React.CSSProperties, room: number) =>
    room > 0 && (
      <span
        className="ruler__unshown"
        data-side={side}
        style={style}
        {...tip(
          `The clip you opened does not show what lies here. To show it, go back and drag its ${
            side === 'before' ? 'start to the left' : 'end to the right'
          }.`,
          undefined,
          'top',
        )}
      >
        {hasRoomForWords(room) && <b>Not shown</b>}
      </span>
    );
  return (
    <>
      {stretch('before', { left: 0, width: from }, from)}
      {stretch('after', { left: to, width: width - to }, width - to)}
    </>
  );
});

/** Where the other people on the timeline `seq` have their playheads. */
const RemotePlayheads = memo(function RemotePlayheads({
  left,
  width,
  seq,
}: {
  left: number;
  width: number;
  seq: ID;
}) {
  const peers = usePeers();
  const ppf = useUI((s) => s.ppf);
  const scrollX = useUI((s) => s.scrollX);
  const following = useUI((s) => s.following);
  return (
    <>
      {peers.map((p) => {
        // A frame means something on the timeline it was counted on, and nowhere else.
        if ((p.seq ?? MAIN) !== seq) return null;
        const x = p.playhead * ppf - scrollX;
        if (x < 0 || x > width) return null;
        return (
          <div
            key={p.clientId}
            className="playhead playhead--peer"
            data-following={following === p.clientId}
            style={{ transform: `translate3d(${left + x}px, 0, 0)`, ['--c' as string]: p.user.color }}
          >
            <span dir="auto">{p.user.name}</span>
          </div>
        );
      })}
    </>
  );
});

// ────────────────────────────────────────────────────────────── headers ──

interface TrackHeaderProps {
  lane: Lane;
  /** Sets the height the track is drawn at for someone who cannot change the track itself. */
  onOwnHeight: (id: ID, height: number) => void;
  /** Somebody takes hold of the lower edge of a track, or lets go of it. */
  onHold: (on: boolean) => void;
}

/** The heights a track can be given by name. */
const HEIGHTS = [
  { label: 'Low', height: 36 },
  { label: 'Medium', height: 72 },
  { label: 'High', height: 120 },
];

const TrackHeader = memo(function TrackHeader({ lane, onOwnHeight, onHold }: TrackHeaderProps) {
  const session = useSession();
  const refused = useWhyNoEdit();
  const editable = refused === null;
  const player = usePlayer();
  const t = lane.track;
  const phone = isPhone();
  const [renaming, setRenaming] = useState<string | null>(null);
  /** Escape was pressed in the rename field: the blur that follows must not store what was typed. */
  const discard = useRef(false);
  const meter = useRef<HTMLDivElement>(null);
  const update = (patch: Partial<Track>) => commit([{ op: 'updateTrack', id: t.id, patch }]);
  const label = lane.label;
  /** What the track is called in the names of its buttons, which are read out one by one. */
  const says = trackSays(label, t.name);
  const resize = useRef<{ y: number; h: number } | null>(null);
  const setHeight = (height: number, dragged = false) => {
    if (editable) commit([{ op: 'updateTrack', id: t.id, patch: { height } }], dragged);
    else onOwnHeight(t.id, height);
  };
  const ownHeights = () => (session.canEdit ? null : useUI.getState().laneHeights[session.id]);
  const isAutomatic = () => suitsWindow(session.store.get().tracks[t.id] ?? t, ownHeights());
  /** The usual height is the one that stands for none: the track has the one that suits the window. */
  const letHeight = () => {
    if (!isAutomatic()) setHeight(DEFAULT_TRACK_HEIGHT[t.kind]);
  };
  const root = useRef<HTMLDivElement>(null);
  /** Where the keyboard goes when the name has been typed. A pointer leaves it nowhere, as elsewhere. */
  const after = useRef<HTMLElement | null>(null);
  const rename = () => {
    if (!session.canEdit) return;
    const active = document.activeElement;
    after.current = usingKeyboard() && root.current!.contains(active) ? (active as HTMLElement) : null;
    setRenaming(t.name);
  };
  useLayoutEffect(() => {
    if (renaming !== null || !after.current) return;
    after.current.focus();
    after.current = null;
  }, [renaming]);
  const twoLines = lane.height >= TWO_LINES_FROM && (!!t.name || renaming !== null);
  const name = useRef<HTMLSpanElement>(null);
  /**
   * The name is a stop for Tab: the header is too narrow to show all of it. A name the keyboard is
   * on stays one until the keyboard leaves, whatever the name becomes meanwhile: a stop taken away
   * from under the keyboard drops it to the page.
   */
  const [stop, setStop] = useState(false);
  const named = renaming === null;
  const measure = useCallback(() => {
    const el = name.current;
    setStop(!!el && (el.scrollWidth > el.clientWidth || el === document.activeElement));
  }, []);
  useLayoutEffect(() => {
    measure();
    // The name is as wide as its typeface makes it, and that can arrive after the header.
    document.fonts.addEventListener('loadingdone', measure);
    return () => document.fonts.removeEventListener('loadingdone', measure);
  }, [measure, t.name, label, named]);
  // The tip quotes the name: left up while the name changes under it, it would show the old one.
  useLayoutEffect(() => {
    const el = name.current;
    if (el && (el === document.activeElement || el.matches(':hover'))) hideTip();
  }, [t.name]);
  // Live level meter for audio tracks.
  useEffect(() => {
    if (t.kind !== 'audio' || !player) return;
    let shown = 0;
    return watchLevels(player, (levels, elapsed) => {
      shown = meterFall(shown, levels.tracks[t.id] ?? 0, elapsed);
      const db = shown > 0.0005 ? 20 * Math.log10(shown) : -60;
      if (meter.current) meter.current.style.transform = `scaleX(${clamp((db + 48) / 48, 0, 1)})`;
    });
  }, [player, t.id, t.kind]);

  /**
   * The header is drawn again only when its own track changes, so what the menu offers is worked out
   * from the project as it is when the menu is asked for.
   */
  const trackMenu = (): MenuEntry[] => {
    const project = session.store.get();
    const list = tracksOf(project)[t.kind];
    const idx = list.findIndex((x) => x.id === t.id);
    // Picture tracks stack upwards and sound tracks are listed downwards.
    const [up, down] = t.kind === 'video' ? ([1, -1] as const) : ([-1, 1] as const);
    const move = (dir: 1 | -1) => commit(moveTrack(session.store.get(), t.id, dir));
    const edit = editEntry(whyNoEdit(session.getMeta()));
    const height = isAutomatic() ? null : (ownHeights()?.[t.id] ?? project.tracks[t.id]?.height);
    const seen: MenuEntry[] =
      t.kind === 'video'
        ? [{ label: 'Hide', checked: t.hidden, onSelect: () => update({ hidden: !t.hidden }) }]
        : [
            { label: 'Mute', checked: t.muted, onSelect: () => update({ muted: !t.muted }) },
            { label: 'Solo', checked: t.solo, onSelect: () => update({ solo: !t.solo }) },
          ];
    return [
      // What its buttons do, where there is no room for them.
      ...(phone
        ? [
            ...[
              ...seen,
              { label: 'Lock', checked: t.locked, onSelect: () => update({ locked: !t.locked }) },
            ].map((entry) => edit(entry as MenuItemEntry)),
            'separator' as const,
          ]
        : []),
      edit({ label: 'Rename', wide: true, onSelect: rename }),
      edit({
        label: 'Move up',
        off: !list[idx + up] && TOP_ALREADY,
        onSelect: () => move(up),
      }),
      edit({
        label: 'Move down',
        off: !list[idx + down] && BOTTOM_ALREADY,
        onSelect: () => move(down),
      }),
      // Also for somebody who may not edit: they set it for themselves.
      {
        label: 'Height',
        wide: true,
        items: [
          {
            label: 'Suits the window',
            radio: true,
            checked: height === null,
            onSelect: letHeight,
          },
          ...HEIGHTS.map((h) => ({
            label: h.label,
            radio: true,
            checked: height === h.height,
            onSelect: () => setHeight(h.height),
          })),
        ],
      },
      'separator',
      edit({ label: 'Add video track', onSelect: () => cmd.addTrack('video') }),
      edit({ label: 'Add audio track', onSelect: () => cmd.addTrack('audio') }),
      t.kind === 'audio' && 'separator',
      t.kind === 'audio' && {
        label: 'Show the volume line of this track',
        wide: true,
        checked: !!useUI.getState().trackLines[t.id],
        onSelect: () => cmd.showTrackLine(t.id, !useUI.getState().trackLines[t.id]),
      },
      t.kind === 'audio' &&
        edit({
          label: 'Remove pauses…',
          off: whyNoPausesOn(project, t.id),
          onSelect: () => cmd.removePauses({ tracks: [t.id] }),
        }),
      // Captions are those of the main timeline: a track inside a compound clip has none to give.
      t.kind === 'video' && session.store.looking() === MAIN && 'separator',
      t.kind === 'video' &&
        session.store.looking() === MAIN && {
          label: 'Export captions from this track',
          wide: true,
          onSelect: () => cmd.exportSubtitles(t.id),
        },
      captionTracks(project).some((x) => x.id === t.id) && {
        label: 'Captions as a list',
        wide: true,
        onSelect: () => cmd.showCaptions(t.id),
      },
      'separator',
      edit({
        label: 'Delete track',
        danger: true,
        off: list.length <= 1 && lastTrack(t.kind),
        onSelect: () => cmd.removeTrack(t.id),
      }),
    ];
  };
  if (phone) {
    const set = [t.hidden && 'hidden', t.muted && 'muted', t.solo && 'solo', t.locked && 'locked'].filter(
      Boolean,
    );
    return (
      <div
        className="th th--one"
        data-kind={t.kind}
        data-locked={t.locked}
        style={{ top: lane.top, height: lane.height }}
      >
        <MenuButton label={[`Track ${says}`, ...set].join(', ')} className="th__all" items={trackMenu}>
          <span className="th__tag mono">{label}</span>
          {set.length > 0 && (
            <span className="th__set">
              {t.hidden && <EyeOff />}
              {t.muted && <VolumeX />}
              {t.solo && <b>S</b>}
              {t.locked && <Lock />}
            </span>
          )}
        </MenuButton>
      </div>
    );
  }

  return (
    <div
      ref={root}
      className="th"
      role="group"
      aria-label={`Track ${says}`}
      data-kind={t.kind}
      data-locked={t.locked}
      data-two={twoLines || undefined}
      data-renaming={renaming !== null || undefined}
      style={{ top: lane.top, height: lane.height }}
      onKeyDown={(e) => {
        if (e.key !== 'F2' || !session.canEdit) return;
        e.preventDefault();
        e.stopPropagation();
        rename();
      }}
      onContextMenu={(e) => openContextMenu(e, trackMenu())}
    >
      <div className="th__row">
        <div className="th__title" onDoubleClick={() => renaming === null && rename()}>
          <span
            className="th__tag mono"
            {...(!t.name && editable && tip('Double-click to name this track.'))}
          >
            {label}
          </span>
          {renaming !== null ? (
            <input
              className="th__rename"
              autoFocus
              aria-label="Track name"
              dir="auto"
              placeholder={label}
              value={renaming}
              onFocus={(e) => e.target.select()}
              onChange={(e) => setRenaming(e.target.value)}
              onBlur={() => {
                const typed = renaming.trim();
                // Called by its place it has no name of its own.
                const next = typed === label ? '' : typed;
                if (!discard.current && next !== t.name) update({ name: next });
                discard.current = false;
                setRenaming(null);
              }}
              onKeyDown={(e) => {
                e.stopPropagation();
                const on = e.key === 'Tab' && !e.shiftKey;
                if (e.key === 'Escape') discard.current = true;
                if (!on && e.key !== 'Enter' && e.key !== 'Escape') return;
                // In a low lane the buttons make room for the field, and are there again after it.
                if (on) {
                  e.preventDefault();
                  after.current = root.current!.querySelector('.th__buttons button');
                }
                e.currentTarget.blur();
              }}
            />
          ) : (
            <span
              ref={name}
              className="th__name"
              dir="auto"
              // A name that is cut off is a stop for Tab: the keyboard asks for the rest by resting
              // there, as the pointer does.
              tabIndex={stop ? 0 : undefined}
              onBlur={measure}
              {...whenCut(t.name)}
            >
              {t.name}
            </span>
          )}
        </div>
        <div className="th__buttons">
          {t.kind === 'video' ? (
            <IconButton
              label={t.hidden ? 'Show track' : 'Hide track'}
              says={`Hide, ${says}`}
              active={t.hidden}
              off={refused}
              onClick={() => update({ hidden: !t.hidden })}
            >
              {t.hidden ? <EyeOff /> : <Eye />}
            </IconButton>
          ) : (
            <>
              {/* The letters of the mixer: one sign for one thing. */}
              <button
                type="button"
                className={cx('th__letter', t.muted && 'th__mute--on')}
                onClick={() => update({ muted: !t.muted })}
                aria-label={`Mute, ${says}`}
                aria-pressed={t.muted}
                {...tip(refused ? offTip('Mute track', refused) : 'Mute track')}
                {...(refused && offProps(refused))}
              >
                M
              </button>
              <button
                type="button"
                className={cx('th__letter', t.solo && 'th__solo--on')}
                onClick={() => update({ solo: !t.solo })}
                aria-label={`Solo, ${says}`}
                aria-pressed={t.solo}
                {...tip(refused ? offTip('Solo track', refused) : 'Solo track')}
                {...(refused && offProps(refused))}
              >
                S
              </button>
            </>
          )}
          <IconButton
            label={t.locked ? 'Unlock track' : 'Lock track'}
            says={`Lock, ${says}`}
            active={t.locked}
            off={refused}
            onClick={() => update({ locked: !t.locked })}
          >
            {t.locked ? <Lock /> : <LockOpen />}
          </IconButton>
        </div>
      </div>
      {t.kind === 'audio' && (
        <div className="th__meter">
          <div ref={meter} />
        </div>
      )}
      {/* The keyboard sets the height in the menu of the track. */}
      <div
        className="th__resize"
        aria-hidden
        onDoubleClick={letHeight}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          resize.current = { y: e.clientY, h: lane.height };
          onHold(true);
          if (editable) session.store.beginGesture();
        }}
        onPointerMove={(e) => {
          if (!resize.current) return;
          const h = clamp(
            Math.round(resize.current.h + (e.clientY - resize.current.y)),
            LANE_HEIGHT.min,
            LANE_HEIGHT.max,
          );
          // A height somebody has chosen by hand is never the one that stands for none.
          if (h !== lane.height || !isAutomatic())
            setHeight(h === DEFAULT_TRACK_HEIGHT[t.kind] ? h + 1 : h, true);
        }}
        onLostPointerCapture={() => {
          resize.current = null;
          onHold(false);
        }}
      />
    </div>
  );
});

// ──────────────────────────────────────────────────────────── scrollbar ──

const Scrollbar = memo(function Scrollbar({
  left,
  width,
  end,
}: {
  left: number;
  width: number;
  end: number;
}) {
  const ppf = useUI((s) => s.ppf);
  const scrollX = useUI((s) => s.scrollX);
  const set = useUI((s) => s.set);
  const drag = useRef<{ x: number; scroll: number } | null>(null);
  // Leave half a screen of empty time past the last clip to drop things into.
  const total = Math.max(end * ppf + width * 0.5, scrollX + width);
  const thumbW = Math.max(28, (width / total) * width);
  const thumbX = (scrollX / Math.max(1, total - width)) * (width - thumbW);
  if (total <= width + 1) return <div className="tl__scroll" />;
  return (
    <div className="tl__scroll">
      <div style={{ width: left, flex: 'none' }} />
      <div
        className="tl__scrolltrack"
        onPointerDown={(e) => {
          if (e.target !== e.currentTarget) return;
          const r = e.currentTarget.getBoundingClientRect();
          const ratio = clamp((e.clientX - r.left - thumbW / 2) / (width - thumbW), 0, 1);
          set({ scrollX: ratio * (total - width) });
        }}
      >
        <div
          className="tl__scrollthumb"
          style={{ width: thumbW, transform: `translateX(${Number.isFinite(thumbX) ? thumbX : 0}px)` }}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            drag.current = { x: e.clientX, scroll: scrollX };
          }}
          onPointerMove={(e) => {
            if (!drag.current) return;
            const dx = e.clientX - drag.current.x;
            set({
              scrollX: clamp(
                drag.current.scroll + (dx / (width - thumbW)) * (total - width),
                0,
                total - width,
              ),
            });
          }}
          onPointerUp={(e) => {
            e.currentTarget.releasePointerCapture(e.pointerId);
            drag.current = null;
          }}
        />
      </div>
    </div>
  );
});

/** Starts and stops a voiceover take; while recording it shows the running time and input level. */
function VoiceoverButton({ refused }: { refused: string | null }) {
  const recording = useUI((s) => s.recording);
  const [, tick] = useState(0);
  const level = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!recording) return;
    const timer = setInterval(() => tick((n) => n + 1), 250);
    let raf = 0;
    const meter = () => {
      if (level.current)
        level.current.style.transform = `scaleX(${Math.min(1, cmd.voiceoverLevel() * 1.4).toFixed(3)})`;
      raf = requestAnimationFrame(meter);
    };
    raf = requestAnimationFrame(meter);
    return () => {
      clearInterval(timer);
      cancelAnimationFrame(raf);
    };
  }, [recording]);
  if (!recording) {
    return (
      <IconButton
        label="Record voiceover"
        keys="shift+r"
        tipPlace="top"
        data-goes={GOES.add}
        off={refused}
        onClick={() => void cmd.toggleVoiceover()}
      >
        <Mic />
      </IconButton>
    );
  }
  const secs = Math.floor((performance.now() - recording.startedAt) / 1000);
  return (
    <button
      className="rec"
      onClick={() => void cmd.toggleVoiceover()}
      aria-label="Stop voiceover"
      {...tip('Stop voiceover', 'shift+r', 'top')}
    >
      <span className="rec__dot" />
      <span className="mono">
        {Math.floor(secs / 60)}:{String(secs % 60).padStart(2, '0')}
      </span>
      <span className="rec__meter" data-goes={GOES.meter}>
        <i ref={level} />
      </span>
    </button>
  );
}
