import {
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
import { useLayoutEffect, useRef, useState } from 'react';
import { formatTimecode, parseTimecode, sequenceEnd } from '@tandem/core';
import {
  useFrame,
  usePlayer,
  usePlayerState,
  useProject,
  useSession,
  useSessionMeta,
} from '../../session/hooks';
import { cmd } from '../../state/commands';
import { useUI } from '../../state/ui';
import { IconButton, MenuButton, Slider, tip } from '../../ui/core';

/**
 * The widest viewer, in CSS pixels, whose transport bar has no room beside the mute button for the
 * volume slider: opened there it would reach the buttons in the middle of the bar.
 */
const VOLUME_ABOVE_W = 760;

function Timecode() {
  const player = usePlayer();
  const settings = useProject((p) => p.settings);
  const frame = useFrame();
  const [edit, setEdit] = useState<string | null>(null);
  return (
    <input
      className="tc mono"
      aria-label="Current timecode"
      value={edit ?? formatTimecode(frame, settings)}
      spellCheck={false}
      onFocus={(e) => {
        setEdit(formatTimecode(frame, settings));
        requestAnimationFrame(() => e.target.select());
      }}
      onChange={(e) => setEdit(e.target.value)}
      onBlur={() => setEdit(null)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
          const parsed = parseTimecode(edit ?? '', settings);
          if (parsed && player) cmd.seek(parsed.relative ? frame + parsed.frame : parsed.frame);
          (e.target as HTMLElement).blur();
        } else if (e.key === 'Escape') (e.target as HTMLElement).blur();
      }}
      {...tip('Click to type a timecode. +30 / −30 moves relative.')}
    />
  );
}

/** How fast it plays, as a sign beside the timecode. */
const speedOf = (rate: number): string => `${rate < 0 ? '−' : ''}${Math.abs(rate)}×`;

export function Transport() {
  const session = useSession();
  const meta = useSessionMeta();
  const player = usePlayer();
  const state = usePlayerState();
  const settings = useProject((p) => p.settings);
  const end = useProject((p) => sequenceEnd(p));
  const zoom = useUI((s) => s.viewerZoom);
  const showSafe = useUI((s) => s.showSafeAreas);
  const showGrid = useUI((s) => s.showGrid);
  const showStats = useUI((s) => s.showStats);
  const set = useUI((s) => s.set);
  const stepSound = useUI((s) => s.stepSound);
  const rate = state.playing && state.rate !== 1 ? speedOf(state.rate) : null;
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
    <div className="transport" ref={bar}>
      <div className="transport__left">
        <Timecode />
        <span className="transport__dur mono">/ {formatTimecode(end, settings)}</span>
        {rate && <span className="badge badge--accent mono">{rate}</span>}
      </div>
      <div className="transport__center">
        <IconButton label="Go to start" keys="home" tipPlace="top" onClick={() => cmd.goStart()}>
          <ChevronFirst />
        </IconButton>
        <IconButton label="Previous edit" keys="arrowup" tipPlace="top" onClick={() => cmd.prevEdit()}>
          <SkipBack />
        </IconButton>
        <button
          className="play"
          data-playing={state.playing}
          onClick={() => cmd.togglePlay()}
          aria-label={state.playing ? 'Pause' : 'Play'}
          {...tip(state.playing ? 'Pause' : 'Play', 'space', 'top')}
        >
          {state.playing ? <Pause /> : <Play />}
        </button>
        <IconButton label="Next edit" keys="arrowdown" tipPlace="top" onClick={() => cmd.nextEdit()}>
          <SkipForward />
        </IconButton>
        <IconButton label="Go to end" keys="end" tipPlace="top" onClick={() => cmd.goEnd()}>
          <ChevronLast />
        </IconButton>
        <IconButton
          label="Loop playback"
          keys="mod+l"
          tipPlace="top"
          active={state.loop}
          onClick={() => cmd.toggleLoop()}
        >
          <Repeat />
        </IconButton>
      </div>
      <div className="transport__right">
        <div className="vol" data-place={tight ? 'above' : 'beside'}>
          {/* Above the button is where the slider opens in a narrow viewer: the tip goes below. */}
          <IconButton
            label={state.muted ? 'Unmute' : 'Mute'}
            tipPlace={tight ? 'bottom' : 'top'}
            onClick={() => player?.setMuted(!state.muted)}
          >
            {state.muted || state.volume === 0 ? <VolumeX /> : <Volume2 />}
          </IconButton>
          <div className="vol__slider">
            <Slider
              value={state.muted ? 0 : state.volume}
              min={0}
              max={1}
              onChange={(v) => {
                player?.setVolume(v);
                if (state.muted && v > 0) player?.setMuted(false);
              }}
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
              checked: state.quality === 'auto',
              onSelect: () => player?.setQuality('auto'),
            },
            { label: 'Full', checked: state.quality === 1, onSelect: () => player?.setQuality(1) },
            { label: 'Half', checked: state.quality === 0.5, onSelect: () => player?.setQuality(0.5) },
            { label: 'Quarter', checked: state.quality === 0.25, onSelect: () => player?.setQuality(0.25) },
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
          {state.quality === 'auto'
            ? 'Auto'
            : state.quality === 1
              ? 'Full'
              : state.quality === 0.5
                ? '1/2'
                : '1/4'}
        </MenuButton>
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
        <MenuButton
          className="icon-btn"
          label="View options"
          align="end"
          items={[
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
              checked: state.falseColor,
              onSelect: () => player?.setFalseColor(!state.falseColor),
            },
            {
              label: 'Performance stats',
              icon: <Gauge />,
              checked: showStats,
              onSelect: () => set({ showStats: !showStats }),
            },
            'separator',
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
            const el = document.querySelector('.viewer__stage');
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
