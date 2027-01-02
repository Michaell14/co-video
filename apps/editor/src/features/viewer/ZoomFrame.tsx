/**
 * Zooming in on a place: a frame over the picture that is put onto it, and a line under the picture
 * with how long the way takes. The frame is drawn where the zoom will really go. That can be beside
 * where it was dragged, because no edge of the picture is to come into the film.
 */
import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { enlargedIn, piecesAfter, placeWithin, SOFT, type Clip, type Place } from '@tandem/core';
import { usePlayerState, useProject, useThrottledFrame } from '../../session/hooks';
import { leaveZoom, zoomHere } from '../../state/seeCommands';
import { isTyping } from '../../state/shortcuts';
import { useUI } from '../../state/ui';
import {
  isAt,
  movedTo,
  NOT_ON_IT,
  placeInWords,
  pulled,
  sized,
  timesOf,
  useZoomFrame,
  ZOOM_LENGTHS,
  type CornerOf,
} from '../../state/zoomFrame';
import { Button, Kbd, Labelled, LabelText, NumberField, Switch, tip } from '../../ui/core';
import { bringFocus } from '../../ui/focus';
import { layerOpen, spendKeys, useKeepClear } from '../../ui/layers';
import { isShortcut, keepKey } from '../inspector/sliderKeys';
import { useCanEdit } from '../timeline/access';
import './zoom.css';

/** How far an arrow key takes the frame, as a share of the film, and how far with Shift. */
const STEP = 0.01;
const FAR = 0.1;
/** How much larger or smaller a press of + or − makes it. */
const LARGER = 1.1;

const put = (place: Place): void => {
  const { open } = useZoomFrame.getState();
  if (open) useZoomFrame.setState({ open: { ...open, place } });
};

/** The clip that is zoomed in on, and whether the playhead is on it. Null while there is no frame. */
function useOpen(): { clip: Clip | undefined; at: number; here: boolean; place: Place } | null {
  const open = useZoomFrame((z) => z.open);
  const clip = useProject((p) => (open ? p.clips[open.id] : undefined));
  const at = useThrottledFrame(12);
  return open && { clip, at, here: isAt(clip, at), place: open.place };
}

/** The frame. It lies in the picture's own box, and is away while the film plays. */
export function ZoomFrame() {
  const open = useOpen();
  const { playing } = usePlayerState();
  const id = open?.clip?.id;
  const selected = useUI((s) => !!id && s.selection.includes(id));
  // The handles belong to laying a picture out, and that is done in Edit, with the film on show.
  const laysOut = useUI((s) => s.workspace === 'edit' && s.sourceAsset === null);
  const editable = useCanEdit();
  const over = !!open && !(selected && laysOut && editable);
  useEffect(() => {
    if (over) leaveZoom();
  }, [over]);
  useEffect(() => leaveZoom, []);
  useZoomKeys(!!open && !over);
  if (!open?.clip || over || playing || !open.here) return null;
  return <Frame clip={open.clip} at={open.at} asked={open.place} />;
}

/** Enter zooms in and Escape gives up, wherever the keyboard is, but for a field, a button, a menu or a window. */
function useZoomKeys(on: boolean): void {
  useEffect(() => {
    if (!on) return;
    const down = (e: globalThis.KeyboardEvent): void => {
      if (isShortcut(e as unknown as KeyboardEvent) || e.shiftKey || e.isComposing) return;
      if (isTyping(e.target) || useUI.getState().dialog || layerOpen()) return;
      if (e.key !== 'Escape' && e.key !== 'Enter') return;
      const control = (e.target as Element | null)?.closest?.('button, a, [role]');
      if (e.key === 'Enter' && control && !control.matches('.zoomframe__box')) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      // Held down, the key does nothing more to what the keyboard is on after it.
      spendKeys();
      if (e.key === 'Enter') zoomHere();
      else leaveZoom();
    };
    window.addEventListener('keydown', down, true);
    return () => window.removeEventListener('keydown', down, true);
  }, [on]);
}

const CORNERS: readonly CornerOf[] = [
  { x: -1, y: -1 },
  { x: 1, y: -1 },
  { x: 1, y: 1 },
  { x: -1, y: 1 },
];

const share = (v: number): string => `${v * 100}%`;

function Frame({ clip, at, asked }: { clip: Clip; at: number; asked: Place }) {
  const p = useProject((now) => now);
  const veil = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const place = placeWithin(p, clip.id, at, asked);
  const soft = enlargedIn(p, clip.id, at, place) > SOFT;
  /** What is held: a corner, or the frame with how far from its middle it was taken. */
  const drag = useRef<{ from: Place; corner: CornerOf | null; dx: number; dy: number } | null>(null);

  // It came because somebody asked for it: the arrow keys are for it from then on. When it is back after
  // the film has played, or with the playhead, it takes the keyboard from nothing that has it.
  useLayoutEffect(() => {
    const { open } = useZoomFrame.getState();
    if (!open?.fresh && document.activeElement !== document.body) return;
    bringFocus(box.current!, { preventScroll: true });
    if (open?.fresh) useZoomFrame.setState({ open: { ...open, fresh: false } });
  }, []);

  const pointAt = (e: PointerEvent): [number, number] => {
    const r = veil.current!.getBoundingClientRect();
    return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
  };
  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0 || drag.current) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const [x, y] = pointAt(e);
    const pressed = e.target as Element;
    const corner = CORNERS[Number(pressed.closest<HTMLElement>('[data-corner]')?.dataset.corner ?? -1)];
    const on = pressed.closest('.zoomframe__box') !== null;
    // A press beside it brings it there.
    const from = corner || on ? place : movedTo(place, x, y);
    drag.current = { from, corner: corner ?? null, dx: from.x - x, dy: from.y - y };
    put(from);
  };
  const onPointerMove = (e: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const [x, y] = pointAt(e);
    if (!d.corner) return put(movedTo(d.from, x + d.dx, y + d.dy));
    // The corner is where it was taken, and not under the middle of the pointer.
    const { from, corner } = d;
    const held = { x: from.x + (corner.x * from.size) / 2, y: from.y + (corner.y * from.size) / 2 };
    put(pulled(from, corner, held.x + x + d.dx - from.x, held.y + y + d.dy - from.y));
  };
  const letGo = () => (drag.current = null);

  const onKeyDown = (e: KeyboardEvent) => {
    if (isShortcut(e)) return;
    const by = e.shiftKey ? FAR : STEP;
    const { x, y, size } = place;
    const next =
      e.key === 'ArrowLeft'
        ? movedTo(place, x - by, y)
        : e.key === 'ArrowRight'
          ? movedTo(place, x + by, y)
          : e.key === 'ArrowUp'
            ? movedTo(place, x, y - by)
            : e.key === 'ArrowDown'
              ? movedTo(place, x, y + by)
              : e.key === '+' || e.key === '='
                ? sized(place, size * LARGER)
                : e.key === '-' || e.key === '_'
                  ? sized(place, size / LARGER)
                  : null;
    if (!next) return;
    keepKey(e);
    put(next);
  };

  const { x, y, size } = place;
  const hole = {
    left: share(x - size / 2),
    top: share(y - size / 2),
    width: share(size),
    height: share(size),
  };
  return (
    <div
      ref={veil}
      className="zoomframe"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={letGo}
      onPointerCancel={letGo}
      // A press beside the frame moves it, and leaves the keyboard with it.
      onMouseDown={(e) => {
        e.preventDefault();
        box.current?.focus({ preventScroll: true });
      }}
    >
      <div className="zoomframe__veil" aria-hidden>
        <div style={hole} />
      </div>
      <div
        ref={box}
        className="zoomframe__box"
        style={hole}
        role="slider"
        tabIndex={0}
        aria-label="Place to zoom in on"
        aria-description="The arrow keys move it, plus and minus change its size, Enter zooms in, Escape gives up."
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(size * 100)}
        aria-valuetext={`${placeInWords(place)}${soft ? '. Can look soft' : ''}`}
        onKeyDown={onKeyDown}
      >
        <span className="zoomframe__label" data-under={y - size / 2 < 0.1 || undefined}>
          {timesOf(size)}
          {soft && <i> · Can look soft</i>}
        </span>
        {CORNERS.map((corner, i) => (
          <span
            key={i}
            className="zoomframe__corner"
            data-corner={i}
            style={{
              left: corner.x > 0 ? '100%' : 0,
              top: corner.y > 0 ? '100%' : 0,
              cursor: corner.x === corner.y ? 'nwse-resize' : 'nesw-resize',
            }}
          />
        ))}
      </div>
    </div>
  );
}

/** The line under the picture while the frame is there. */
export function ZoomBar() {
  const open = useOpen();
  const seconds = useZoomFrame((z) => z.seconds);
  const pieces = useZoomFrame((z) => z.pieces);
  const id = open?.clip?.id;
  const cuts = useProject((p) => (id ? piecesAfter(p, id).length : 0));
  const line = useRef<HTMLDivElement>(null);
  useKeepClear(line, !!open?.clip);
  if (!open?.clip) return null;
  const why = open.here ? null : NOT_ON_IT;
  return (
    <div className="zoombar" role="group" aria-label="Zoom in" ref={line}>
      <p className="zoombar__lead" role="status">
        {why ?? 'Drag the frame onto what you want to see larger.'}
      </p>
      <Labelled className="zoombar__long">
        <LabelText>How long</LabelText>
        <NumberField
          value={seconds}
          onChange={(v) => useZoomFrame.setState({ seconds: v })}
          {...ZOOM_LENGTHS}
          step={0.1}
          precision={1}
          suffix="s"
        />
      </Labelled>
      {cuts > 0 && (
        <span className="zoombar__cuts" {...tip(OVER_CUTS)}>
          <Switch
            checked={pieces}
            onChange={(v) => useZoomFrame.setState({ pieces: v })}
            label="Go on over the cuts"
          />
          <span aria-hidden>Go on over the cuts</span>
        </span>
      )}
      <div className="zoombar__does">
        <Button size="sm" variant="ghost" onClick={leaveZoom}>
          Cancel <Kbd keys="escape" />
        </Button>
        <Button size="sm" variant="primary" off={why} onClick={zoomHere}>
          Zoom here <Kbd keys="enter" />
        </Button>
      </div>
    </div>
  );
}

const OVER_CUTS = 'The picture stays large in the pieces that follow, as if the clip had never been cut.';
