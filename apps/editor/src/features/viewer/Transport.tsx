import {
  ArrowLeftToLine,
  ArrowRightToLine,
  ChevronFirst,
  ChevronLast,
  Ellipsis,
  Gauge,
  Maximize,
  Minimize,
  Pause,
  Play,
  Repeat,
  ScanEye,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from 'react';
import { formatTimecode, parseTimecode, sequenceEnd, type ProjectSettings } from '@tandem/core';
import type { Player, PlayerState } from '@tandem/engine';
import {
  useFrame,
  usePlayer,
  usePlayerState,
  useProject,
  useSession,
  useSessionMeta,
} from '../../session/hooks';
import { cmd } from '../../state/commands';
import { ariaKeys } from '../../state/keys';
import { useOpenFile, useSeenPlayer } from '../../state/seen';
import { shortcutOf } from '../../state/shortcuts';
import { useUI } from '../../state/ui';
import { leftOut, useBar } from '../../ui/bar';
import { IconButton, isMac, MenuButton, offProps, offTip, Slider, tip, type MenuEntry } from '../../ui/core';
import { useKeepClear } from '../../ui/layers';
import { useToolbar } from '../../ui/toolbar';
import { canBeWhole, windowSize } from '../editor/arrange';
import { formHere, isSmall } from '../editor/dockTabs';
import { isPhone } from '../share/device';
import { ZoomButton, zoomEntry } from './ZoomButton';

/**
 * The widest viewer, in CSS pixels, whose transport bar has no room beside the mute button for the
 * volume slider: opened there it would reach the buttons in the middle of the bar, or push its own button
 * away from under the pointer. With the button Zoom beside it, it takes a wider one.
 */
const VOLUME_ABOVE_W = 760;
const VOLUME_ABOVE_ZOOM_W = 960;

/**
 * What the row gives up in a narrow viewer, first things first. All of it is in the menu before `Full
 * screen` then, except the word on Zoom, which is still what the button is called, and the length, which
 * the timecode says when it is pointed at. Never gone: the timecode, play and Full screen. The buttons
 * stand in the middle of the row until the choices for the picture and the length have gone, and between
 * the two sides after that.
 */
const GOES = { view: 1, length: 2, words: 3, ends: 4, loop: 5, zoom: 6, volume: 7, edits: 8 } as const;
const STAGES = 8;

/** What the timecode says of itself, and how long the film is where that is not beside it. */
function TimecodeTip({ bar, whole }: { bar: RefObject<HTMLElement | null>; whole: string | null }) {
  const [short] = useState(() => leftOut(bar.current, GOES.length));
  return (
    <>
      Click to type a timecode: 3000 is 30 seconds, +30 / −30 moves on or back.{short && whole && ` ${whole}`}
    </>
  );
}

function Timecode({
  player,
  settings,
  bar,
  whole,
}: {
  player: Player | null;
  settings: ProjectSettings;
  bar: RefObject<HTMLElement | null>;
  /** A sentence that says how long what is seen is. */
  whole: string | null;
}) {
  const frame = useFrame(player);
  const [edit, setEdit] = useState<string | null>(null);
  return (
    <input
      className="tc mono"
      aria-label="Current timecode"
      value={edit ?? formatTimecode(frame, settings)}
      spellCheck={false}
      // A phone would put its keyboard over the film for it. There the ruler is what one taps.
      readOnly={isPhone()}
      onFocus={(e) => {
        if (e.target.readOnly) return;
        setEdit(formatTimecode(frame, settings));
        // Not when Tab has gone on by then: selecting its text would take the focus back.
        requestAnimationFrame(() => {
          if (document.activeElement === e.target) e.target.select();
        });
      }}
      onChange={(e) => setEdit(e.target.value)}
      onBlur={() => setEdit(null)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
          const parsed = parseTimecode(edit ?? '', settings);
          if (parsed) cmd.seekSeen(parsed.relative ? frame + parsed.frame : parsed.frame);
          (e.target as HTMLElement).blur();
        } else if (e.key === 'Escape') (e.target as HTMLElement).blur();
      }}
      {...tip(<TimecodeTip bar={bar} whole={whole} />)}
    />
  );
}

/** How fast it plays, as a sign beside the timecode. */
const speedOf = (rate: number): string => `${rate < 0 ? '−' : ''}${Math.abs(rate)}×`;

/** One of the buttons in the middle of the row. */
interface TransportButton {
  id: 'start' | 'back' | 'play' | 'on' | 'end' | 'loop';
  label: string;
  /** What it does, where the name alone does not say it. */
  hint?: string;
  keys?: string;
  icon: ReactNode;
  active?: boolean;
  run: () => void;
}

/** Why the buttons are off while a still is open. */
const NOTHING_TO_PLAY = 'A picture that does not move has nothing to play.';

/** When each of them gives way. Play never does. */
const STAGE_OF: Partial<Record<TransportButton['id'], number>> = {
  start: GOES.ends,
  back: GOES.edits,
  on: GOES.edits,
  end: GOES.ends,
  loop: GOES.loop,
};

/** The buttons that play and go places in what is seen: the timeline, or the file over it. */
function buttonsFor({ playing, loop, range }: PlayerState, overFile: boolean): TransportButton[] {
  const loopHint = range ? 'Loop playback: goes round between in and out.' : undefined;
  return [
    { id: 'start', label: 'Go to start', keys: 'home', icon: <ChevronFirst />, run: () => cmd.goStart() },
    // A file has no edits to go to. What it has are the marks.
    overFile
      ? {
          id: 'back',
          label: 'Go to in',
          keys: shortcutOf('go-in'),
          icon: <ArrowLeftToLine />,
          run: () => cmd.goToRange('in'),
        }
      : {
          id: 'back',
          label: 'Previous edit',
          keys: 'arrowup',
          icon: <SkipBack />,
          run: () => cmd.prevEdit(),
        },
    {
      id: 'play',
      label: playing ? 'Pause' : 'Play',
      keys: 'space',
      icon: playing ? <Pause /> : <Play />,
      run: () => cmd.togglePlay(),
    },
    overFile
      ? {
          id: 'on',
          label: 'Go to out',
          keys: shortcutOf('go-out'),
          icon: <ArrowRightToLine />,
          run: () => cmd.goToRange('out'),
        }
      : { id: 'on', label: 'Next edit', keys: 'arrowdown', icon: <SkipForward />, run: () => cmd.nextEdit() },
    { id: 'end', label: 'Go to end', keys: 'end', icon: <ChevronLast />, run: () => cmd.goEnd() },
    {
      id: 'loop',
      label: 'Loop playback',
      hint: loopHint,
      keys: 'mod+l',
      icon: <Repeat />,
      active: loop,
      run: () => cmd.toggleLoop(),
    },
  ];
}

/** How finely the picture is worked out while it is edited, in the menu and on its button. */
const QUALITIES = [
  { value: 'auto', label: 'Auto (match viewer)', short: 'Auto' },
  { value: 1, label: 'Full', short: 'Full' },
  { value: 0.5, label: 'Half', short: '1/2' },
  { value: 0.25, label: 'Quarter', short: '1/4' },
] as const;

const onResize = (fn: () => void): (() => void) => {
  window.addEventListener('resize', fn);
  return () => window.removeEventListener('resize', fn);
};

/** The row under the picture. There is one, and it is for the picture that is seen. */
export function Transport() {
  const session = useSession();
  const meta = useSessionMeta();
  // What one listens and looks with is the same for the timeline and for a file.
  const player = usePlayer();
  const { volume, muted, quality, falseColor } = usePlayerState();
  const each = (set: (player: Player) => void) => session.players().forEach(set);
  const seen = useSeenPlayer();
  const state = usePlayerState(seen);
  const open = useOpenFile();
  const line = useProject((p) => p.settings);
  const lineEnd = useProject((p) => sequenceEnd(p));
  const settings = open?.file.settings ?? line;
  const end = open ? sequenceEnd(open.file) : lineEnd;
  const still = open?.asset.kind === 'image';
  const zoom = useUI((s) => s.viewerZoom);
  const showSafe = useUI((s) => s.showSafeAreas);
  const showGrid = useUI((s) => s.showGrid);
  const showStats = useUI((s) => s.showStats);
  const fullHeight = useUI((s) => s.fullHeight);
  const offersWhole = useSyncExternalStore(onResize, () => canBeWhole(windowSize(), line, isPhone()));
  const set = useUI((s) => s.set);
  const stepSound = useUI((s) => s.stepSound);
  const alone = useUI((s) => s.alone);
  const rate = state.playing && state.rate !== 1 ? speedOf(state.rate) : null;
  const overlays: MenuEntry[] = [
    {
      label: 'Safe areas',
      checked: showSafe,
      onSelect: () => set({ showSafeAreas: !showSafe }),
    },
    {
      label: 'Rule of thirds',
      checked: showGrid,
      onSelect: () => set({ showGrid: !showGrid }),
    },
    {
      label: 'Clipping warnings',
      wide: true,
      checked: falseColor,
      onSelect: () => player?.setFalseColor(!falseColor),
    },
    {
      label: 'Performance stats',
      wide: true,
      checked: showStats,
      onSelect: () => set({ showStats: !showStats }),
    },
    // Where an upright film would stand elsewhere with it. Anywhere else there is nothing to choose.
    offersWhole && {
      label: 'Whole height for the picture',
      checked: fullHeight,
      onSelect: () => set({ fullHeight: !fullHeight }),
    },
    'separator',
  ];
  const qualityItems = (): MenuEntry[] => [
    { heading: 'Preview resolution' },
    ...QUALITIES.map(({ value, label }) => ({
      label,
      radio: true,
      checked: quality === value,
      onSelect: () => each((p) => p.setQuality(value)),
    })),
    'separator',
    { heading: 'Proxy media' },
    {
      label: 'Preview from proxies',
      checked: meta.proxies,
      onSelect: () => session.setProxies(!meta.proxies),
    },
    { label: 'Create proxies for large media', wide: true, onSelect: () => cmd.createProxies() },
  ];
  const zoomItems = (): MenuEntry[] =>
    (['fit', 0.25, 0.5, 1, 2, 4] as const).map((z) => ({
      label: z === 'fit' ? 'Fit' : `${z * 100}%`,
      radio: true,
      checked: zoom === z,
      onSelect: () => set({ viewerZoom: z }),
    }));
  const viewItems = (): MenuEntry[] => [
    // What is drawn over the picture belongs to the one that is made, and not to a file.
    ...(open ? [] : overlays),
    {
      label: 'Sound while stepping and dragging',
      checked: stepSound,
      onSelect: () => set({ stepSound: !stepSound }),
    },
  ];
  const buttons = buttonsFor(state, !!open);
  // It is about the film that is laid out, and needs the room for a frame over the picture.
  const zooms = useUI((s) => s.workspace === 'edit') && !open && !isPhone();
  const bar = useRef<HTMLDivElement>(null);
  /** All that the row has given up, in the words and with the keys of the buttons that are gone. */
  const leftOutItems = (): MenuEntry[] => {
    const out = (stage: number) => leftOut(bar.current, stage);
    return [
      ...buttons.map(
        ({ id, label, keys, active, run }): MenuEntry =>
          out(STAGE_OF[id] ?? Infinity) && {
            label,
            keys,
            checked: active,
            off: still && NOTHING_TO_PLAY,
            onSelect: run,
          },
      ),
      out(GOES.volume) && {
        label: 'Mute',
        checked: muted,
        onSelect: () => each((p) => p.setMuted(!muted)),
      },
      zooms && out(GOES.zoom) && zoomEntry(session),
      'separator',
      { label: 'Preview quality', items: qualityItems },
      // A file is always shown whole.
      !open && { label: 'Viewer zoom', items: zoomItems },
      { label: 'Show over the picture', items: viewItems },
    ];
  };
  const whole = `${open ? 'The file' : 'The film'} is ${formatTimecode(end, settings)} long.`;
  const buttonsBar = useToolbar(bar, open ? `Playback of “${open.asset.name}”` : 'Playback of the timeline');
  const [tight, setTight] = useState(false);
  const [small, setSmall] = useState(false);
  // In a small window it can stand at the lower edge, where the notices come up.
  useKeepClear(bar, small);
  // The speed is not among it: it comes and goes with a key that is held, and no button moves for it.
  const content = [still, !!open, formatTimecode(end, settings).length, quality, zoom, tight, zooms];
  useBar(bar, STAGES, content.join());

  useLayoutEffect(() => {
    const el = bar.current!;
    const measure = () => {
      setTight(el.offsetWidth <= (zooms ? VOLUME_ABOVE_ZOOM_W : VOLUME_ABOVE_W));
      setSmall(isSmall(formHere()));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [zooms]);

  return (
    <div className="transport" ref={bar} {...buttonsBar}>
      <div className="transport__left">
        <Timecode player={seen} settings={settings} bar={bar} whole={still ? null : whole} />
        {!still && (
          <span className="transport__dur mono" data-goes={GOES.length}>
            / {formatTimecode(end, settings)}
          </span>
        )}
        {rate && <span className="badge badge--accent mono">{rate}</span>}
      </div>
      <div className="transport__center">
        {buttons.map(({ id, label, hint, keys, icon, active, run }) => {
          return id === 'play' ? (
            <button
              key={id}
              className="play"
              data-playing={state.playing}
              onClick={run}
              aria-label={label}
              aria-keyshortcuts={keys && ariaKeys(keys, isMac)}
              {...(still
                ? {
                    ...tip(offTip(label, NOTHING_TO_PLAY), undefined, 'top', { why: true }),
                    ...offProps(NOTHING_TO_PLAY),
                  }
                : tip(label, keys, 'top'))}
            >
              {icon}
            </button>
          ) : (
            <IconButton
              key={id}
              data-goes={STAGE_OF[id]}
              label={label}
              hint={hint}
              keys={keys}
              tipPlace="top"
              active={active}
              off={still && NOTHING_TO_PLAY}
              onClick={run}
            >
              {icon}
            </IconButton>
          );
        })}
      </div>
      <div className="transport__right">
        {zooms && <ZoomButton goes={GOES.zoom} words={GOES.words} />}
        <div className="vol" data-goes={GOES.volume} data-place={tight ? 'above' : 'beside'}>
          {/* Above the button is where the slider opens in a narrow viewer: the tip goes below. */}
          <IconButton
            label={muted ? 'Unmute' : 'Mute'}
            tipPlace={tight ? 'bottom' : 'top'}
            onClick={() => each((p) => p.setMuted(!muted))}
          >
            {muted || volume === 0 ? <VolumeX /> : <Volume2 />}
          </IconButton>
          <div className="vol__slider">
            <Slider
              value={muted ? 0 : volume}
              min={0}
              max={1}
              onChange={(v) =>
                each((p) => {
                  p.setVolume(v);
                  if (muted && v > 0) p.setMuted(false);
                })
              }
              defaultValue={1}
              ariaLabel="Volume"
              valueText={(v) => `${Math.round(v * 100)}%`}
            />
          </div>
        </div>
        <MenuButton
          className="btn btn--ghost btn--sm"
          label="Preview quality"
          align="end"
          data-goes={GOES.view}
          items={qualityItems}
        >
          <Gauge />
          {QUALITIES.find((q) => q.value === quality)?.short}
        </MenuButton>
        {!open && (
          <MenuButton
            className="btn btn--ghost btn--sm"
            label="Viewer zoom"
            align="end"
            data-goes={GOES.view}
            items={zoomItems}
          >
            {zoom === 'fit' ? 'Fit' : `${zoom * 100}%`}
          </MenuButton>
        )}
        <MenuButton
          className="icon-btn"
          label="View options"
          align="end"
          data-goes={GOES.view}
          items={viewItems}
        >
          <ScanEye />
        </MenuButton>
        <MenuButton
          className="icon-btn"
          label="More viewer controls"
          align="end"
          data-comes={GOES.view}
          items={leftOutItems}
        >
          <Ellipsis />
        </MenuButton>
        <IconButton
          label={alone ? 'Leave full screen' : 'Full screen'}
          keys={shortcutOf('full-screen')}
          tipPlace="top"
          onClick={() => cmd.toggleFullScreen()}
        >
          {alone ? <Minimize /> : <Maximize />}
        </IconButton>
      </div>
    </div>
  );
}
