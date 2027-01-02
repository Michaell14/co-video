/**
 * How a value goes from one keyframe to the next, as a small graph with two handles: time from left to
 * right, the way from the one value to the other from bottom to top. It lies at the foot of the
 * inspector while the clip has something that moves, so that it is there whichever row is worked on, and
 * nothing in the panel jumps when it comes.
 */
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import {
  formatTimecode,
  setKeyframeEasing,
  type Clip,
  type Easing,
  type ProjectSettings,
} from '@tandem/core';
import { useSession } from '../../session/hooks';
import { beginGesture, localFrameOf, patchClips } from '../../state/props';
import { lettingGo } from '../../state/takenAway';
import { useUI } from '../../state/ui';
import { Button, Chips, Select, tip, toast } from '../../ui/core';
import { isDrag, type Press } from '../../ui/press';
import { NumberField, Section } from './controls';
import {
  curveLine,
  CURVES,
  describeHandle,
  dotOf,
  dragHandle,
  groupOf,
  groupsOf,
  handlesOf,
  HIGH,
  keyHandle,
  LOW,
  nameOfCurve,
  nearerHandle,
  sameCurve,
  stretchesAt,
  stretchesOf,
  upTo,
  withHandle,
  type Bezier,
  type Stretch,
} from './curve';
import { isShortcut, keepKey, useKeyRun } from './sliderKeys';
import './curveSection.css';

/** The drawing's own measure; it is stretched to the box it is given. */
const SIZE = { width: 100, height: 100 };
const ICON = { width: 18, height: 14 };

/** Write a curve into keyframes, all of them in one step. Those that are gone meanwhile are passed over. */
function write(at: readonly Stretch[], e: Easing, merge = false): void {
  patchClips(
    [...new Set(at.map((s) => s.id))],
    (clip) => {
      let patch: Partial<Clip> = {};
      for (const { id, path, t } of at)
        if (id === clip.id) patch = { ...patch, ...setKeyframeEasing({ ...clip, ...patch }, path, t, e) };
      return patch;
    },
    merge,
  );
}

/**
 * Bring it into view where it is a row like the others. At the foot of the panel it is in view already,
 * and a browser asked for it would take the panel to its end, where the section would be if it did not stick.
 */
export function showCurve(part: Element): void {
  const section = part.closest('.kfcurve');
  if (section && getComputedStyle(section).position !== 'sticky') part.scrollIntoView({ block: 'nearest' });
}

/** A handle that is held by the pointer, and the keyframes it was taken hold of for. */
interface Held {
  handle: 0 | 1;
  press: Press;
  from: Bezier;
  at: Stretch[];
  dragged: boolean;
  /** The last step there was to undo before: a drag that is given up takes back its own, and not that one. */
  before: unknown;
}

export function CurveSection({ clips, settings }: { clips: Clip[]; settings: ProjectSettings }) {
  const session = useSession();
  const [held, setHeld] = useState<Held | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const asked = useUI((s) => s.curveOf);
  const groups = groupsOf(clips);
  const group = groups.some((g) => g.group === asked) ? asked : null;

  // While a handle is held the panel stays with the keyframes it was taken hold of for, wherever the
  // playhead goes. What they are now is read from the clips: somebody else may be at them as well.
  const now = (at: readonly Stretch[]): Stretch[] =>
    at.flatMap((s) => {
      const key = clips.find((c) => c.id === s.id)?.keyframes[s.path]?.find((k) => k.t === s.t);
      return key ? [{ ...s, e: key.e }] : [];
    });
  const here = clips.flatMap((c) => stretchesAt(c, localFrameOf(c), group));
  const at = held ? now(held.at) : here;
  const first = at[0] as Stretch | undefined;
  const all = clips.flatMap(stretchesOf);

  const run = useKeyRun();
  const live = useRef({ held, at });
  useLayoutEffect(() => {
    live.current = { held, at };
  });

  /** Let go of the handle. Given up, it goes back to where it was, with nothing left of it to undo. */
  const release = (back = false) => {
    const was = live.current.held;
    live.current.held = null;
    setHeld(null);
    if (back && was && session.store.undoManager.undoStack.at(-1) !== was.before)
      session.store.undo({ only: true });
  };
  useEffect(() => {
    if (!held) return;
    const off = lettingGo({ ids: () => held.at.map((s) => s.id), letGo: () => release() });
    // Ahead of the shortcuts: Escape gives up the drag, and the clip stays selected.
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      release(true);
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      off();
      window.removeEventListener('keydown', onKey, true);
    };
  }, [held]);
  // The keyframe itself can be taken away from under the hand, with its clip still there. Where the
  // clip is no longer selected the drag only ends.
  const lost = held !== null && !at.length;
  useEffect(() => {
    if (!lost) return;
    if (held.at.some(({ id }) => clips.some((c) => c.id === id)))
      toast('Somebody has removed this keyframe.');
    release();
  }, [lost]);

  if (!first) return null;
  const mixed = at.some((s) => !sameCurve(s.e, first.e));
  const handles = handlesOf(first.e);
  const clip = clips.find((c) => c.id === first.id)!;
  const dot = dotOf(first, localFrameOf(clip));
  const time = (t: number) => formatTimecode(clip.start + t, settings);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    // One finger holds a handle at a time.
    if (e.button !== 0 || !handles || held) return;
    const r = box.current!.getBoundingClientRect();
    e.currentTarget.setPointerCapture(e.pointerId);
    beginGesture();
    // It need not be hit: a press anywhere takes the nearer one, and moves it from where it is. The
    // arrow keys then go on with the same one.
    const handle = nearerHandle(handles, e.clientX - r.left, e.clientY - r.top, r);
    box.current!.querySelectorAll<SVGElement>('[role="slider"]')[handle].focus();
    setHeld({
      handle,
      press: { time: e.timeStamp, x: e.clientX, y: e.clientY },
      from: handles,
      at,
      dragged: false,
      before: session.store.undoManager.undoStack.at(-1),
    });
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const h = live.current.held;
    if (!h) return;
    h.dragged ||= isDrag(h.press, e.clientX, e.clientY);
    if (!h.dragged) return;
    const r = box.current!.getBoundingClientRect();
    write(
      h.at,
      dragHandle(h.from, h.handle, e.clientX - h.press.x, e.clientY - h.press.y, r, e.shiftKey),
      true,
    );
  };
  const onHandleKey = (e: KeyboardEvent, i: 0 | 1) => {
    if (isShortcut(e) || !handles) return;
    const next = keyHandle(handles, i, e.key, e.shiftKey);
    if (!next) return;
    keepKey(e);
    run.press();
    write(at, next, true);
  };

  const others = all.some((s) => !sameCurve(s.e, first.e));
  const begin = groups.filter((g) => at.some((s) => groupOf(s.path) === g.group));
  const names = begin.map((g) => g.name).join(', ');
  // What begins here alone is in the list by its name already.
  const alone = group === null && begin.length === 1 ? begin[0].group : null;

  return (
    <div
      ref={panel}
      className="kfcurve"
      // Unfolded in a low window it is the last of the rows, out of sight of where its name was pressed.
      onClick={(e) => {
        if ((e.target as Element).closest('.section__head'))
          requestAnimationFrame(() => panel.current && showCurve(panel.current));
      }}
    >
      <Section
        id="curve"
        title="Curve"
        defaultCollapsed
        actions={
          all.length > at.length && (
            <Button
              size="sm"
              variant="ghost"
              off={!others && 'Every keyframe has this curve.'}
              onClick={() => write(all, first.e)}
              {...(others
                ? tip(`Give every keyframe of the ${clips.length > 1 ? 'clips' : 'clip'} this curve`)
                : {})}
            >
              Use for all
            </Button>
          )
        }
      >
        <div className="kfcurve__in" data-row="curve">
          <div
            className="kfcurve__plot"
            role="group"
            aria-label={`Curve from ${time(first.t)} to ${time(first.to)}: ${mixed ? 'different ones' : nameOfCurve(first.e)}`}
            data-held={held ? '' : undefined}
            data-still={handles ? undefined : ''}
            // The press would take the keyboard away from the handle again.
            onMouseDown={(e) => e.preventDefault()}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={() => release()}
            onPointerCancel={() => release()}
          >
            <div ref={box} className="kfcurve__box">
              <svg
                viewBox={`0 0 ${SIZE.width} ${SIZE.height}`}
                preserveAspectRatio="none"
                aria-hidden={!handles}
              >
                <rect
                  className="kfcurve__way"
                  x={0}
                  width={SIZE.width}
                  y={upTo(1, SIZE.height)}
                  height={upTo(0, SIZE.height) - upTo(1, SIZE.height)}
                />
                <path
                  className="kfcurve__line"
                  d={curveLine(first.e, SIZE)}
                  vectorEffect="non-scaling-stroke"
                />
                {handles &&
                  ([0, 1] as const).map((i) => {
                    const end = { x: i * SIZE.width, y: upTo(i, SIZE.height) };
                    const x = handles[i * 2] * SIZE.width;
                    const y = upTo(Math.min(HIGH, Math.max(LOW, handles[i * 2 + 1])), SIZE.height);
                    const spot = { x1: x, x2: x, y1: y, y2: y, vectorEffect: 'non-scaling-stroke' } as const;
                    return (
                      <g key={i} className="kfcurve__handle" data-held={held?.handle === i ? '' : undefined}>
                        <line
                          className="kfcurve__arm"
                          x1={end.x}
                          y1={end.y}
                          x2={x}
                          y2={y}
                          vectorEffect="non-scaling-stroke"
                        />
                        {/* What the keyboard and assistive technology hold. The pointer takes hold of the plot. */}
                        <line
                          {...spot}
                          className="kfcurve__key"
                          role="slider"
                          tabIndex={0}
                          data-first={i ? undefined : ''}
                          aria-label={i ? 'Second handle' : 'First handle'}
                          aria-valuemin={LOW * 100}
                          aria-valuemax={HIGH * 100}
                          aria-valuenow={Math.round(handles[i * 2 + 1] * 100)}
                          aria-valuetext={describeHandle(handles, i)}
                          onKeyDown={(e) => onHandleKey(e, i)}
                          onBlur={run.rest}
                        />
                        <line {...spot} className="kfcurve__knob" />
                      </g>
                    );
                  })}
                {dot && (
                  <line
                    className="kfcurve__dot"
                    x1={dot.x * SIZE.width}
                    x2={dot.x * SIZE.width}
                    y1={upTo(dot.y, SIZE.height)}
                    y2={upTo(dot.y, SIZE.height)}
                    vectorEffect="non-scaling-stroke"
                  />
                )}
              </svg>
            </div>
          </div>
          <div className="kfcurve__side">
            {groups.length > 1 ? (
              <Select
                ariaLabel="What the curve is for"
                value={group ?? alone ?? ''}
                options={[
                  ...(alone ? [] : [{ value: '', label: group ? 'All that starts together' : names }]),
                  ...groups.map((g) => ({ value: g.group, label: g.name })),
                ]}
                onChange={(value) => useUI.getState().set({ curveOf: value || null })}
              />
            ) : (
              <span className="insp__read kfcurve__name">{groups[0].name}</span>
            )}
            <Chips label="Ready-made curves" className="kfcurve__ready">
              {CURVES.map(({ value, label }) => (
                <button
                  key={label}
                  type="button"
                  className="kfcurve__pick"
                  aria-label={label}
                  aria-pressed={!mixed && sameCurve(value, first.e)}
                  onClick={() => write(at, value)}
                  {...tip(label)}
                >
                  <svg
                    viewBox={`0 0 ${ICON.width} ${ICON.height}`}
                    width={ICON.width}
                    height={ICON.height}
                    aria-hidden
                  >
                    <path d={curveLine(value, ICON, -0.12, 1.12)} />
                  </svg>
                </button>
              ))}
            </Chips>
            {handles ? (
              ([0, 1] as const).map((i) => (
                <div
                  key={i}
                  className="kfcurve__nums"
                  role="group"
                  aria-label={i ? 'Second handle' : 'First handle'}
                >
                  {([0, 1] as const).map((axis) => (
                    <NumberField
                      key={axis}
                      prefix={axis ? 'Y' : 'X'}
                      ariaLabel={`${i ? 'Second' : 'First'} handle, ${axis ? 'way' : 'time'}`}
                      value={handles[i * 2 + axis]}
                      mixed={mixed}
                      min={axis ? LOW : 0}
                      max={axis ? HIGH : 1}
                      step={0.01}
                      precision={2}
                      onStart={beginGesture}
                      onChange={(v) =>
                        write(
                          at,
                          axis
                            ? withHandle(handles, i, handles[i * 2], v)
                            : withHandle(handles, i, v, handles[i * 2 + 1]),
                          true,
                        )
                      }
                    />
                  ))}
                </div>
              ))
            ) : (
              <p className="form__hint kfcurve__wait">It waits, and jumps at the next keyframe.</p>
            )}
          </div>
        </div>
      </Section>
    </div>
  );
}
