/**
 * Having a title or a picture go along with something in a video: a box over the picture that is put round
 * that thing, and a line under the picture with how it goes along. The box is of any shape: it can be drawn
 * anew from any place, moved, and pulled by its corners.
 */
import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent } from 'react';
import type { Clip, FilmBox } from '@tandem/core';
import { usePlayerState, useProject, useThrottledFrame } from '../../session/hooks';
import { followHere, leaveFollow } from '../../state/followCommands';
import {
  boxAt,
  boxBetween,
  boxTimes,
  calledAs,
  inWords,
  useFollowFrame,
  videoFor,
  type How,
} from '../../state/followFrame';
import { isTyping } from '../../state/shortcuts';
import { useUI } from '../../state/ui';
import { useWork, whyNoWork } from '../../state/working';
import { Button, Kbd, Switch } from '../../ui/core';
import { bringFocus } from '../../ui/focus';
import { layerOpen, spendKeys } from '../../ui/layers';
import { isShortcut, keepKey } from '../inspector/sliderKeys';
import { useCanEdit } from '../timeline/access';
import './zoom.css';
import './follow.css';

/** How far an arrow key takes the box, as a share of the film, and how far with Shift. */
const STEP = 0.01;
const FAR = 0.1;
/** How much larger or smaller a press of + or − makes it. */
const LARGER = 1.1;
/** From how far on a press beside the box draws another one, as a share of the film: a press alone brings it there. */
const DRAWS = 0.02;

type Point = [number, number];

const put = (box: FilmBox): void => {
  const { open } = useFollowFrame.getState();
  if (open) useFollowFrame.setState({ open: { ...open, box } });
};

/** What is to go along, the box, and why nothing can be followed at the playhead. Null while there is no box. */
function useOpen(): { clip: Clip | undefined; box: FilmBox; why: string | null } | null {
  const open = useFollowFrame((f) => f.open);
  const p = useProject((now) => now);
  const at = useThrottledFrame(12);
  if (!open) return null;
  const clip = p.clips[open.id];
  return { clip, box: open.box, why: videoFor(p, { kind: 'clip', id: open.id }, at, open.box).why };
}

/** The box. It lies in the picture's own box, and is away while the film plays. */
export function FollowFrame() {
  const open = useOpen();
  const { playing } = usePlayerState();
  const id = open?.clip?.id;
  const selected = useUI((s) => !!id && s.selection.includes(id));
  const laysOut = useUI((s) => s.workspace === 'edit' && s.sourceAsset === null);
  const editable = useCanEdit();
  const over = !!open && !(selected && laysOut && editable);
  useEffect(() => {
    if (over) leaveFollow();
  }, [over]);
  useEffect(() => leaveFollow, []);
  useFollowKeys(!!open && !over);
  if (!open?.clip || over || playing || open.why) return null;
  return <Frame box={open.box} />;
}

/** Enter follows and Escape gives up, wherever the keyboard is, but for a field, a button, a menu or a window. */
function useFollowKeys(on: boolean): void {
  useEffect(() => {
    if (!on) return;
    const down = (e: globalThis.KeyboardEvent): void => {
      if (isShortcut(e as unknown as KeyboardEvent) || e.shiftKey || e.isComposing) return;
      if (isTyping(e.target) || useUI.getState().dialog || layerOpen()) return;
      if (e.key !== 'Escape' && e.key !== 'Enter') return;
      const control = (e.target as Element | null)?.closest?.('button, a, [role]');
      if (e.key === 'Enter' && control && !control.matches('.followframe__box')) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      spendKeys();
      if (e.key === 'Enter') followHere();
      else leaveFollow();
    };
    window.addEventListener('keydown', down, true);
    return () => window.removeEventListener('keydown', down, true);
  }, [on]);
}

const CORNERS: readonly Point[] = [
  [-1, -1],
  [1, -1],
  [1, 1],
  [-1, 1],
];

const share = (v: number): string => `${v * 100}%`;

function Frame({ box }: { box: FilmBox }) {
  const veil = useRef<HTMLDivElement>(null);
  const el = useRef<HTMLDivElement>(null);
  /**
   * What is held: the box, with how far from its middle it was taken; or a corner of it, with the one
   * across, which stays. A new one is drawn from where the press was, once that has gone far enough.
   */
  const drag = useRef<{ move: Point } | { stays: Point; off: Point; fresh?: boolean; box: FilmBox } | null>(
    null,
  );

  // It came because somebody asked for it: the arrow keys are for it from then on.
  useLayoutEffect(() => {
    const { open } = useFollowFrame.getState();
    if (!open?.fresh && document.activeElement !== document.body) return;
    bringFocus(el.current!, { preventScroll: true });
    if (open?.fresh) useFollowFrame.setState({ open: { ...open, fresh: false } });
  }, []);

  const pointAt = (e: PointerEvent): Point => {
    const r = veil.current!.getBoundingClientRect();
    return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
  };
  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0 || drag.current) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const at = pointAt(e);
    const pressed = e.target as Element;
    const corner = CORNERS[Number(pressed.closest<HTMLElement>('[data-corner]')?.dataset.corner ?? -1)];
    if (corner) {
      const [cx, cy] = corner;
      const held: Point = [box.x + (cx * box.w) / 2, box.y + (cy * box.h) / 2];
      drag.current = {
        stays: [box.x - (cx * box.w) / 2, box.y - (cy * box.h) / 2],
        off: [held[0] - at[0], held[1] - at[1]],
        box,
      };
    } else if (pressed.closest('.followframe__box')) drag.current = { move: [box.x - at[0], box.y - at[1]] };
    else drag.current = { stays: at, off: [0, 0], fresh: true, box };
  };
  const onPointerMove = (e: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const [x, y] = pointAt(e);
    if ('move' in d) return put(boxAt(box, x + d.move[0], y + d.move[1]));
    if (d.fresh && Math.max(Math.abs(x - d.stays[0]), Math.abs(y - d.stays[1])) < DRAWS) return;
    d.fresh = false;
    put(boxBetween(d.stays, [x + d.off[0], y + d.off[1]]));
  };
  const onPointerUp = () => {
    const d = drag.current;
    drag.current = null;
    // A press beside it that went nowhere brings it there.
    if (d && 'fresh' in d && d.fresh) put(boxAt(d.box, d.stays[0], d.stays[1]));
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (isShortcut(e)) return;
    const by = e.shiftKey ? FAR : STEP;
    const { x, y } = box;
    const next =
      e.key === 'ArrowLeft'
        ? boxAt(box, x - by, y)
        : e.key === 'ArrowRight'
          ? boxAt(box, x + by, y)
          : e.key === 'ArrowUp'
            ? boxAt(box, x, y - by)
            : e.key === 'ArrowDown'
              ? boxAt(box, x, y + by)
              : e.key === '+' || e.key === '='
                ? boxTimes(box, LARGER)
                : e.key === '-' || e.key === '_'
                  ? boxTimes(box, 1 / LARGER)
                  : null;
    if (!next) return;
    keepKey(e);
    put(next);
  };

  const hole = {
    left: share(box.x - box.w / 2),
    top: share(box.y - box.h / 2),
    width: share(box.w),
    height: share(box.h),
  };
  return (
    <div
      ref={veil}
      className="zoomframe followframe"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => (drag.current = null)}
      // A press beside the box is about it, and leaves the keyboard with it.
      onMouseDown={(e) => {
        e.preventDefault();
        el.current?.focus({ preventScroll: true });
      }}
    >
      <div className="zoomframe__veil" aria-hidden>
        <div style={hole} />
      </div>
      <div
        ref={el}
        className="zoomframe__box followframe__box"
        style={hole}
        role="slider"
        tabIndex={0}
        aria-label="Box round what is followed"
        aria-description="The arrow keys move it, plus and minus change its size, Enter follows, Escape gives up."
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(box.x * 100)}
        aria-valuetext={inWords(box)}
        onKeyDown={onKeyDown}
      >
        {CORNERS.map(([x, y], i) => (
          <span
            key={i}
            className="zoomframe__corner"
            data-corner={i}
            style={{
              left: x > 0 ? '100%' : 0,
              top: y > 0 ? '100%' : 0,
              cursor: x === y ? 'nwse-resize' : 'nesw-resize',
            }}
          />
        ))}
      </div>
    </div>
  );
}

/** The line under the picture while the box is there. */
export function FollowBar() {
  const open = useOpen();
  const how = useFollowFrame((f) => f.over);
  // The button is off for as long as something else is under way.
  useWork();
  if (!open?.clip) return null;
  const { clip, why } = open;
  const name = calledAs(clip);
  return (
    <div className="zoombar followbar" role="group" aria-label="Follow something">
      <p className="zoombar__lead" role="status">
        {why ?? `Put the box round what the ${name} is to stay with, just as it lies now.`}
      </p>
      <HowSwitches how={how} onChange={(over) => useFollowFrame.setState({ over })} />
      <div className="zoombar__does">
        <Button size="sm" variant="ghost" onClick={leaveFollow}>
          Cancel <Kbd keys="escape" />
        </Button>
        <Button size="sm" variant="primary" off={why ?? whyNoWork()} onClick={followHere}>
          Follow <Kbd keys="enter" />
        </Button>
      </div>
    </div>
  );
}

/** Whether it grows and turns with the thing. */
export function HowSwitches({ how, onChange }: { how: How; onChange: (how: How) => void }) {
  return (
    <span className="follow__how">
      <span>
        <Switch checked={how.size} onChange={(size) => onChange({ ...how, size })} label="Also its size" />
        <span aria-hidden>Also its size</span>
      </span>
      <span>
        <Switch checked={how.turn} onChange={(turn) => onChange({ ...how, turn })} label="Also its turn" />
        <span aria-hidden>Also its turn</span>
      </span>
    </span>
  );
}
