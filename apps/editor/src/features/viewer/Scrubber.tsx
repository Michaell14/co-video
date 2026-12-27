/** The file from end to end, under the picture of the source monitor: to go anywhere in it, and to mark. */
import { useEffect, useRef } from 'react';
import {
  clamp,
  formatTimecode,
  fpsOf,
  sequenceEnd,
  type Asset,
  type MarkedRange,
  type Project,
} from '@tandem/core';
import type { Player } from '@tandem/engine';
import { cmd } from '../../state/commands';
import { shortcutOf } from '../../state/shortcuts';
import { NO_RANGE } from '../../state/why';
import { openContextMenu, tip } from '../../ui/core';
import { markFile } from './sourceMarks';

/** How far Page Up and Page Down go, in seconds. */
const LEAP = 10;
/** How often a screen reader could hear of a playhead that is moving, in milliseconds. */
const SPOKEN_EVERY_MS = 1000;

type Grip = 'head' | 'in' | 'out';

interface Drag {
  grip: Grip;
  /** From what was taken hold of to the pointer, in pixels: a mark does not jump under the pointer. */
  off: number;
  /** What Escape goes back to. */
  frame: number;
  range: MarkedRange | null;
  /** The frame that was pressed on, and whether the pointer has left it since. */
  pressed: number;
  moved: boolean;
}

export function Scrubber({
  player,
  asset,
  file,
  range,
}: {
  player: Player;
  asset: Asset;
  file: Project;
  range: MarkedRange | null;
}) {
  const root = useRef<HTMLDivElement>(null);
  const line = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const frames = Math.max(1, sequenceEnd(file));

  // The playhead is moved here, sixty times a second, and React draws only the marks.
  useEffect(() => {
    const el = root.current!;
    let spoken = 0;
    const speak = (frame: number) => {
      const { settings } = player.getProject();
      const at = formatTimecode(frame, settings);
      const marked = player.getState().range;
      const within =
        !!marked && frame >= (marked.in ?? 0) && frame < (marked.out ?? sequenceEnd(player.getProject()));
      el.setAttribute('aria-valuenow', String(frame));
      el.setAttribute('aria-valuetext', within ? `${at}, between in and out` : at);
      spoken = performance.now();
    };
    const place = () => {
      // The monitor lets go of the file as it closes, and the line is on its way out by then.
      if (!head.current) return;
      const frame = Math.floor(player.getFrame() + 1e-6);
      head.current.style.transform = `translateX(${(frame / frames) * 100}%)`;
      if (!player.getState().playing || performance.now() - spoken >= SPOKEN_EVERY_MS) speak(frame);
    };
    place();
    const offs = [player.onFrame(place), player.subscribe(place)];
    return () => offs.forEach((off) => off());
  }, [player, frames, range]);

  /** Where the pointer is in the file, in frames and parts of one. */
  const placeAt = (x: number): number => {
    const { left, width } = line.current!.getBoundingClientRect();
    return (clamp(x - left, 0, width) / Math.max(1, width)) * frames;
  };

  const frameAt = (x: number): number => Math.min(frames - 1, Math.floor(placeAt(x)));

  const dragTo = (x: number, held: Drag) => {
    const { grip, off } = held;
    if (grip === 'head') {
      const frame = frameAt(x);
      held.moved ||= frame !== held.pressed;
      player.scrub(frame, { pressed: !held.moved });
      return;
    }
    const now = player.getState().range;
    if (!now) return;
    // The frame that is being marked is the one that is seen: the first that is in, or the last.
    const edge = Math.round(placeAt(x - off));
    if (grip === 'in') {
      const at = clamp(edge, 0, (now.out ?? frames) - 1);
      if (at !== now.in) markFile({ asset, file }, { ...now, in: at });
      player.seek(at);
    } else {
      const at = clamp(edge, (now.in ?? 0) + 1, frames);
      if (at !== now.out) markFile({ asset, file }, { ...now, out: at });
      player.seek(at - 1);
    }
  };

  const letGo = () => {
    if (drag.current?.grip === 'head') player.scrub(null);
    drag.current = null;
  };

  useEffect(() => {
    // Before the shortcuts and the menus: Escape gives up the drag, and the monitor stays open.
    const onKey = (e: KeyboardEvent) => {
      const { current } = drag;
      if (e.key !== 'Escape' || !current) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      letGo();
      if (current.grip !== 'head') markFile({ asset, file }, current.range);
      player.seek(current.frame);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });
  // The monitor can be closed under the pointer: what sounds of the drag ends with it.
  useEffect(
    () => () => {
      if (drag.current?.grip === 'head') player.scrub(null);
    },
    [player],
  );

  const at = (frame: number): string => `${(frame / frames) * 100}%`;
  const second = fpsOf(file.settings);

  return (
    <div
      ref={root}
      className="scrub"
      role="slider"
      tabIndex={0}
      aria-label="Position in the file"
      aria-valuemin={0}
      aria-valuemax={frames - 1}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        const grip = ((e.target as HTMLElement).dataset.end as 'in' | 'out' | undefined) ?? 'head';
        const now = player.getState().range;
        const { left, width } = line.current!.getBoundingClientRect();
        const held = grip === 'head' ? null : (now?.[grip] ?? 0);
        const off = held === null ? 0 : e.clientX - left - (held / frames) * width;
        const [frame, pressed] = [Math.floor(player.getFrame()), frameAt(e.clientX)];
        drag.current = { grip, off, frame, range: now, pressed, moved: false };
        if (grip !== 'head') player.pause();
        dragTo(e.clientX, drag.current);
      }}
      onPointerMove={(e) => {
        if (drag.current) dragTo(e.clientX, drag.current);
      }}
      onLostPointerCapture={letGo}
      onKeyDown={(e) => {
        const way = e.key === 'PageUp' ? 1 : e.key === 'PageDown' ? -1 : 0;
        if (!way || e.ctrlKey || e.metaKey || e.altKey) return;
        e.preventDefault();
        player.step(Math.round(way * LEAP * second));
      }}
      onContextMenu={(e) =>
        openContextMenu(e, [
          { label: 'Mark in', keys: shortcutOf('mark-in'), onSelect: () => cmd.markIn() },
          { label: 'Mark out', keys: shortcutOf('mark-out'), onSelect: () => cmd.markOut() },
          {
            label: 'Clear in and out',
            keys: shortcutOf('clear-range'),
            off: !range && NO_RANGE,
            onSelect: () => cmd.clearRange(),
          },
          { label: 'Go to in', keys: shortcutOf('go-in'), onSelect: () => cmd.goToRange('in') },
          { label: 'Go to out', keys: shortcutOf('go-out'), onSelect: () => cmd.goToRange('out') },
          { label: 'Play in to out', keys: shortcutOf('play-range'), onSelect: () => cmd.playRange() },
          {
            label: 'Play around the playhead',
            keys: shortcutOf('play-around'),
            onSelect: () => cmd.playAround(),
          },
        ])
      }
    >
      <div ref={line} className="scrub__line" data-marked={range ? true : undefined}>
        {range && (
          <div
            className="scrub__marked"
            style={{ left: at(range.in ?? 0), right: at(frames - (range.out ?? frames)) }}
          />
        )}
        {typeof range?.in === 'number' && (
          <i className="scrub__end" data-end="in" style={{ left: at(range.in) }} {...tip('In point')} />
        )}
        {typeof range?.out === 'number' && (
          <i className="scrub__end" data-end="out" style={{ left: at(range.out) }} {...tip('Out point')} />
        )}
        <div ref={head} className="scrub__head" />
      </div>
    </div>
  );
}
