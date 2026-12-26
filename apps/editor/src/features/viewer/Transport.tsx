import {
  ArrowLeftToLine,
  ArrowRightToLine,
  ChevronFirst,
  ChevronLast,
  Gauge,
  Grid3x3,
  Maximize,
  Pause,
  Play,
  Repeat,
  ScanEye,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  Frame,
} from 'lucide-react';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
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
import { useOpenFile, useSeenPlayer } from '../../state/seen';
import { shortcutOf } from '../../state/shortcuts';
import { useUI } from '../../state/ui';
import { IconButton, MenuButton, Slider, tip, type MenuEntry } from '../../ui/core';

/**
 * The widest viewer, in CSS pixels, whose transport bar has no room beside the mute button for the
 * volume slider: opened there it would reach the buttons in the middle of the bar.
 */
const VOLUME_ABOVE_W = 760;

function Timecode({ player, settings }: { player: Player | null; settings: ProjectSettings }) {
  const frame = useFrame(player);
  const [edit, setEdit] = useState<string | null>(null);
  return (
    <input
      className="tc mono"
      aria-label="Current timecode"
      value={edit ?? formatTimecode(frame, settings)}
      spellCheck={false}
      onFocus={(e) => {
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
      {...tip('Click to type a timecode. +30 / −30 moves relative.')}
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
  const set = useUI((s) => s.set);
  const stepSound = useUI((s) => s.stepSound);
  const rate = state.playing && state.rate !== 1 ? speedOf(state.rate) : null;
  const overlays: MenuEntry[] = [
    {
      label: 'Safe areas',
      icon: <Frame />,
      checked: showSafe,
      onSelect: () => set({ showSafeAreas: !showSafe }),
    },
    {
      label: 'Rule of thirds',
      icon: <Grid3x3 />,
      checked: showGrid,
      onSelect: () => set({ showGrid: !showGrid }),
    },
    {
      label: 'Clipping warnings',
      icon: <ScanEye />,
      checked: falseColor,
      onSelect: () => player?.setFalseColor(!falseColor),
    },
    {
      label: 'Performance stats',
      icon: <Gauge />,
      checked: showStats,
      onSelect: () => set({ showStats: !showStats }),
    },
    'separator',
  ];
  const bar = useRef<HTMLDivElement>(null);
  const [tight, setTight] = useState(false);

  useLayoutEffect(() => {
    const el = bar.current!;
    const measure = () => setTight(el.offsetWidth <= VOLUME_ABOVE_W);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return (
    <div
      className="transport"
      ref={bar}
      role="group"
      aria-label={open ? `Playback of “${open.asset.name}”` : 'Playback of the timeline'}
    >
      <div className="transport__left">
        <Timecode player={seen} settings={settings} />
        {!still && <span className="transport__dur mono">/ {formatTimecode(end, settings)}</span>}
        {rate && <span className="badge badge--accent mono">{rate}</span>}
      </div>
      <div className="transport__center">
        {buttonsFor(state, !!open).map(({ id, label, hint, keys, icon, active, run }) => {
          const off = still && { 'aria-disabled': true, 'aria-description': NOTHING_TO_PLAY };
          const press = off ? undefined : run;
          return id === 'play' ? (
            <button
              key={id}
              className="play"
              data-playing={state.playing}
              onClick={press}
              aria-label={label}
              {...tip(off ? NOTHING_TO_PLAY : label, off ? undefined : keys, 'top')}
              {...off}
            >
              {icon}
            </button>
          ) : (
            <IconButton
              key={id}
              label={label}
              hint={off ? NOTHING_TO_PLAY : hint}
              keys={off ? undefined : keys}
              tipPlace="top"
              active={active}
              onClick={press}
              {...off}
            >
              {icon}
            </IconButton>
          );
        })}
      </div>
      <div className="transport__right">
        <div className="vol" data-place={tight ? 'above' : 'beside'}>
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
          items={[
            { heading: 'Preview resolution' },
            {
              label: 'Auto (match viewer)',
              checked: quality === 'auto',
              onSelect: () => each((p) => p.setQuality('auto')),
            },
            { label: 'Full', checked: quality === 1, onSelect: () => each((p) => p.setQuality(1)) },
            { label: 'Half', checked: quality === 0.5, onSelect: () => each((p) => p.setQuality(0.5)) },
            { label: 'Quarter', checked: quality === 0.25, onSelect: () => each((p) => p.setQuality(0.25)) },
            'separator',
            { heading: 'Proxy media' },
            {
              label: 'Preview from proxies',
              checked: meta.proxies,
              onSelect: () => session.setProxies(!meta.proxies),
            },
            { label: 'Create proxies for large media', onSelect: () => cmd.createProxies() },
          ]}
        >
          <Gauge />
          {quality === 'auto' ? 'Auto' : quality === 1 ? 'Full' : quality === 0.5 ? '1/2' : '1/4'}
        </MenuButton>
        {/* A file is always shown whole. */}
        {!open && (
          <MenuButton
            className="btn btn--ghost btn--sm"
            label="Viewer zoom"
            align="end"
            items={[
              { label: 'Fit', checked: zoom === 'fit', onSelect: () => set({ viewerZoom: 'fit' }) },
              ...[0.25, 0.5, 1, 2, 4].map((z) => ({
                label: `${z * 100}%`,
                checked: zoom === z,
                onSelect: () => set({ viewerZoom: z }),
              })),
            ]}
          >
            {zoom === 'fit' ? 'Fit' : `${zoom * 100}%`}
          </MenuButton>
        )}
        <MenuButton
          className="icon-btn"
          label="View options"
          align="end"
          items={[
            // What is drawn over the picture belongs to the one that is made, and not to a file.
            ...(open ? [] : overlays),
            {
              label: 'Sound while stepping and dragging',
              icon: <Volume2 />,
              checked: stepSound,
              onSelect: () => set({ stepSound: !stepSound }),
            },
          ]}
        >
          <ScanEye />
        </MenuButton>
        <IconButton
          label="Full screen"
          tipPlace="top"
          onClick={() => {
            const el = document.querySelector(open ? '.source__stage' : '.viewer__stage');
            if (document.fullscreenElement) void document.exitFullscreen();
            else void el?.requestFullscreen?.();
          }}
        >
          <Maximize />
        </IconButton>
      </div>
    </div>
  );
}
