/**
 * A box on the picture of a clip with handles to take it by: moved by its inside, pulled by its corners
 * and sides, turned by the stem over it, or all but the turning with the keyboard. It looks as the handles
 * of a clip do. What the box is for and where it is written is up to whoever puts it there.
 */
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import type { ID } from '@tandem/core';
import type { LayerBox } from '@tandem/engine';
import { lettingGo } from '../../state/takenAway';
import { isDrag, type Press } from '../../ui/press';
import { isShortcut, keepKey, useKeyRun } from '../inspector/sliderKeys';
import {
  angleOf,
  boxInWords,
  CORNER_GRIPS,
  gripAt,
  inFilm,
  lineAround,
  movedBy,
  onPicture,
  pulledBy,
  SIDE_GRIPS,
  sizedBy,
  type Grip,
  type PictureBox,
  type Sides,
} from './boxOnPicture';
import { angleStep } from './geometry';
import './boxHandles.css';

type Point = [number, number];

/** How far from its box the handle to turn it stands, and how much of it has to be seen, in pixels of the screen. */
const STEM = 22;
const CLEAR = 7;
/** Half of what a finger or a shaky hand hits a handle with. */
const REACH = 12;
/** How long a side has to be on the screen for a handle of its own between those of its corners. */
const ROOM = 4 * REACH;
/** How near the middle of the picture it goes there by itself, in pixels of the screen. */
const PULL = 6;
/** How far an arrow key takes it, as a share of the picture, and how far with Shift. */
const STEP = 0.01;
const FAR = 0.1;
/** How much larger or smaller a press of + or − makes it. */
const LARGER = 1.1;

export interface BoxHandlesProps {
  /** What it is, as it is read out. */
  label: string;
  /** The clip it lies on. A drag ends when somebody takes that away. */
  of: ID;
  /** Where the picture of that clip lies, and the size of the film it lies in. */
  picture: LayerBox;
  film: { width: number; height: number };
  /** Pixels of the screen to one of the film, and what is free around it. */
  scale: number;
  room: { x: number; y: number };
  box: PictureBox;
  shape: 'rect' | 'ellipse';
  radius?: number;
  /** How small and how large its sides can be, as shares of the picture. */
  sides?: Sides;
  /** Before anything is written: a step of the history begins. */
  onStart: () => void;
  /** What of it is another than before. Everything until the next start is one step. */
  onChange: (part: Partial<PictureBox>) => void;
  /** The drag was given up: what was written since the start is to be taken back. */
  onGiveUp: () => void;
}

interface Drag {
  grip: Grip | 'move' | 'turn';
  press: Press;
  from: PictureBox;
  /** Where on the picture it was taken. */
  at: Point;
  /** The angle at which the pointer was last, and how far it has gone round since the start, in degrees. */
  angle: number;
  round: number;
  /** What was written so far. A setting that comes back to where it was is written again. */
  wrote: Set<keyof PictureBox>;
}

const minus = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1]];

const KEYS = ['x', 'y', 'w', 'h', 'turn'] as const;
const DIGITS: Record<keyof PictureBox, number> = { x: 1e4, y: 1e4, w: 1e4, h: 1e4, turn: 10 };

export function BoxHandles({
  label,
  of,
  picture,
  film,
  scale,
  room,
  box,
  shape,
  radius,
  sides,
  onStart,
  onChange,
  onGiveUp,
}: BoxHandlesProps) {
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<Drag | null>(null);
  /** Which grip is held. Also what the marks of the middle hang on. */
  const [held, setHeld] = useState<Drag['grip'] | null>(null);
  const [middle, setMiddle] = useState({ x: false, y: false });
  /** Whether the handle to turn it is drawn inside. It stays where it was while it is held. */
  const inward = useRef(false);
  const run = useKeyRun();

  const giveUp = useRef(onGiveUp);
  useLayoutEffect(() => {
    giveUp.current = onGiveUp;
  });
  const release = (back = false): void => {
    const wrote = drag.current?.wrote.size;
    drag.current = null;
    setHeld(null);
    setMiddle({ x: false, y: false });
    if (back && wrote) giveUp.current();
  };
  useEffect(() => {
    if (!held) return;
    const off = lettingGo({ ids: () => [of], letGo: () => release() });
    // Ahead of the shortcuts: Escape gives up the drag, and the clip stays selected.
    const down = (e: globalThis.KeyboardEvent): void => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      release(true);
    };
    window.addEventListener('keydown', down, true);
    return () => {
      off();
      window.removeEventListener('keydown', down, true);
    };
  }, [held, of]);

  /** Where the pointer is, in pixels of the picture. */
  const pointAt = (e: PointerEvent): Point | null => {
    const r = svg.current!.getBoundingClientRect();
    return onPicture(picture, [
      ((e.clientX - r.left) / r.width) * film.width,
      ((e.clientY - r.top) / r.height) * film.height,
    ]);
  };

  /** Write what `next` has other than `from`, and what has been written of it before. */
  const write = (from: PictureBox, next: PictureBox, wrote: Set<keyof PictureBox>): void => {
    const part: Partial<PictureBox> = {};
    for (const key of KEYS) {
      if (next[key] !== from[key]) wrote.add(key);
      if (wrote.has(key)) part[key] = Math.round(next[key] * DIGITS[key]) / DIGITS[key];
    }
    if (Object.keys(part).length) onChange(part);
  };

  const start = (grip: Drag['grip']) => (e: PointerEvent) => {
    const at = pointAt(e);
    if (e.button !== 0 || drag.current || !at) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = {
      grip,
      press: { time: e.timeStamp, x: e.clientX, y: e.clientY },
      from: box,
      at,
      angle: angleOf(picture, box, at),
      round: 0,
      wrote: new Set(),
    };
  };

  const move = (e: PointerEvent): void => {
    const d = drag.current;
    const at = pointAt(e);
    if (!d || !at) return;
    if (!held) {
      // A press that does not go anywhere changes nothing, and is no step of the history.
      if (!isDrag(d.press, e.clientX, e.clientY)) return;
      run.rest();
      onStart();
      setHeld(d.grip);
    }
    let by: Point = [at[0] - d.at[0], at[1] - d.at[1]];
    if (d.grip === 'turn') {
      const angle = angleOf(picture, d.from, at);
      d.round += (angleStep(d.angle, angle) * 180) / Math.PI;
      d.angle = angle;
      const turn = d.from.turn + d.round;
      return write(d.from, { ...d.from, turn: e.shiftKey ? Math.round(turn / 15) * 15 : turn }, d.wrote);
    }
    if (d.grip !== 'move')
      return write(
        d.from,
        pulledBy(picture, d.from, d.grip, by, { keep: e.shiftKey, middle: e.altKey, sides }),
        d.wrote,
      );
    // With Shift it goes one way only: the one it has gone further.
    if (e.shiftKey) by = Math.abs(by[0]) > Math.abs(by[1]) ? [by[0], 0] : [0, by[1]];
    const next = movedBy(picture, d.from, by);
    const near = (v: number, size: number): boolean =>
      !e.altKey && Math.abs(v - 0.5) * Math.abs(size) * scale < PULL;
    const on = { x: near(next.x, picture.boxW * picture.sx), y: near(next.y, picture.boxH * picture.sy) };
    setMiddle((was) => (was.x === on.x && was.y === on.y ? was : on));
    write(d.from, { ...next, ...(on.x && { x: 0.5 }), ...(on.y && { y: 0.5 }) }, d.wrote);
  };
  const end = (): void => release();

  const onKeyDown = (e: KeyboardEvent): void => {
    if (isShortcut(e)) return;
    const by = e.shiftKey ? FAR : STEP;
    const [w, h] = [picture.boxW * by, picture.boxH * by];
    const next =
      e.key === 'ArrowLeft'
        ? movedBy(picture, box, [-w, 0])
        : e.key === 'ArrowRight'
          ? movedBy(picture, box, [w, 0])
          : e.key === 'ArrowUp'
            ? movedBy(picture, box, [0, -h])
            : e.key === 'ArrowDown'
              ? movedBy(picture, box, [0, h])
              : e.key === '+' || e.key === '='
                ? sizedBy(box, LARGER, sides)
                : e.key === '-' || e.key === '_'
                  ? sizedBy(box, 1 / LARGER, sides)
                  : null;
    if (!next) return;
    keepKey(e);
    run.press();
    write(box, next, new Set());
  };

  const px = 1 / scale;
  const line = lineAround(picture, box, shape, radius)
    .map((p) => p.join(','))
    .join(' ');
  const top = gripAt(picture, box, { x: 0, y: -1 });
  // Away from the box, by the side that is the upper one of the box itself.
  const across = gripAt(picture, box, { x: 0, y: 1 });
  const long = Math.hypot(top[0] - across[0], top[1] - across[1]);
  const middleOf = inFilm(picture, box, [0, 0]);
  const up: Point = long
    ? [(top[0] - across[0]) / long, (top[1] - across[1]) / long]
    : [0, middleOf[1] > 0 ? -1 : 1];
  const seen = (at: number, size: number, free: number): boolean =>
    at * scale >= CLEAR - free && (size - at) * scale >= CLEAR - free;
  if (held !== 'turn')
    inward.current = !(
      seen(top[0] + up[0] * STEM * px, film.width, room.x) &&
      seen(top[1] + up[1] * STEM * px, film.height, room.y)
    );
  const stem = STEM * px * (inward.current ? -1 : 1);
  const turner: Point = [top[0] + up[0] * stem, top[1] + up[1] * stem];

  // On a small box the handles would lie on one another and on all there is to move it by. The corners do.
  const wide = Math.hypot(
    ...minus(gripAt(picture, box, { x: 1, y: 0 }), gripAt(picture, box, { x: -1, y: 0 })),
  );
  const roomFor = (grip: Grip): boolean => (grip.y ? wide : long) * scale >= ROOM;

  const holding = { onPointerMove: move, onPointerUp: end, onPointerCancel: end, onLostPointerCapture: end };
  const handle = (grip: Grip) => {
    const at = gripAt(picture, box, grip);
    return (
      <g
        key={`${grip.x} ${grip.y}`}
        className="boxhandles__grip"
        data-grip={`${grip.x} ${grip.y}`}
        style={{ cursor: cursorOf(at, middleOf) }}
        onPointerDown={start(grip)}
        {...holding}
      >
        <circle cx={at[0]} cy={at[1]} r={REACH * px} />
        <rect
          className="gizmo__handle"
          x={at[0] - 5 * px}
          y={at[1] - 5 * px}
          width={10 * px}
          height={10 * px}
          rx={1.5 * px}
          strokeWidth={1.25 * px}
        />
      </g>
    );
  };

  return (
    <svg ref={svg} className="boxhandles" viewBox={`0 0 ${film.width} ${film.height}`}>
      <g
        role="slider"
        tabIndex={0}
        className="boxhandles__box"
        aria-label={label}
        aria-description="The arrow keys move it, plus and minus change its size."
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(box.x * 100)}
        aria-valuetext={boxInWords(box)}
        onKeyDown={onKeyDown}
        onBlur={run.rest}
      >
        {middle.x && <Middle picture={picture} from={[0.5, 0]} to={[0.5, 1]} width={1.25 * px} />}
        {middle.y && <Middle picture={picture} from={[0, 0.5]} to={[1, 0.5]} width={1.25 * px} />}
        {shape === 'ellipse' && (
          <polygon
            // The corners lie beside an ellipse. This says what they belong to.
            className="boxhandles__square"
            points={lineAround(picture, box, 'rect')
              .map((p) => p.join(','))
              .join(' ')}
          />
        )}
        <polygon className="gizmo__halo" points={line} strokeWidth={3.75 * px} />
        <line
          className="gizmo__halo"
          x1={top[0]}
          y1={top[1]}
          x2={turner[0]}
          y2={turner[1]}
          strokeWidth={3.75 * px}
        />
        <polygon
          className="gizmo__body"
          data-grip="move"
          points={line}
          strokeWidth={1.25 * px}
          onPointerDown={start('move')}
          {...holding}
        />
        <line
          className="gizmo__stem"
          x1={top[0]}
          y1={top[1]}
          x2={turner[0]}
          y2={turner[1]}
          strokeWidth={1.25 * px}
        />
        <g className="boxhandles__grip" data-grip="turn" onPointerDown={start('turn')} {...holding}>
          <circle cx={turner[0]} cy={turner[1]} r={REACH * px} />
          <circle
            className="gizmo__rotate"
            cx={turner[0]}
            cy={turner[1]}
            r={5.5 * px}
            strokeWidth={1.25 * px}
          />
        </g>
        {SIDE_GRIPS.filter(roomFor).map(handle)}
        {CORNER_GRIPS.map(handle)}
      </g>
    </svg>
  );
}

/** The line through the middle of the picture that the box has gone to. */
function Middle({ picture, from, to, width }: { picture: LayerBox; from: Point; to: Point; width: number }) {
  const whole: PictureBox = { x: 0.5, y: 0.5, w: 1, h: 1, turn: 0 };
  const at = ([u, v]: Point): Point =>
    inFilm(picture, whole, [(u - 0.5) * picture.boxW, (v - 0.5) * picture.boxH]);
  const [a, b] = [at(from), at(to)];
  return <line className="gizmo__guide" x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} strokeWidth={width} />;
}

/** The arrow of the pointer over a grip: it goes the way the grip lies from the middle, whatever has been turned. */
function cursorOf(at: Point, middle: Point): string {
  const degrees = (Math.atan2(at[1] - middle[1], at[0] - middle[0]) * 180) / Math.PI;
  const ways = ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'];
  return ways[((Math.round(degrees / 45) % 4) + 4) % 4];
}
