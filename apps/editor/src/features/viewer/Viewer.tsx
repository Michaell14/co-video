import { X, CornerLeftUp, SquareStack } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  MAIN,
  closedOff,
  hasKeyframes,
  isCompound,
  pictureFrame,
  resolveFrame,
  sequenceOf,
} from '@tandem/core';
import {
  captionEdge,
  fontEpoch,
  growthOf,
  layerAtRest,
  layerCorners,
  onFontsLoaded,
  type Player,
} from '@tandem/engine';
import {
  useLiveProject,
  usePeers,
  usePlayer,
  usePlayerState,
  useProject,
  useSession,
  useSessionMeta,
  useThrottledFrame,
} from '../../session/hooks';
import { pictureDrag, type PictureDrag } from '../../state/allCaptions';
import { cmd } from '../../state/commands';
import { keepMarks } from '../../state/keepMarks';
import { beginGesture } from '../../state/props';
import { saidIn } from '../../state/said';
import { goToPeer } from '../../state/sequences';
import { shortcutOf } from '../../state/shortcuts';
import { useSeenPlayer } from '../../state/seen';
import { useUI } from '../../state/ui';
import { useFollowFrame } from '../../state/followFrame';
import { useZoomFrame } from '../../state/zoomFrame';
import { Kbd, cx, Button, tip } from '../../ui/core';
import { handFocus } from '../../ui/layers';
import { inside, openedBy, timelineOf } from '../collab/place';
import { FIT_PAD } from '../editor/arrange';
import { isPhone } from '../share/device';
import { useCanEdit } from '../timeline/access';
import { usesIn, usesSentence } from '../timeline/compoundChips';
import { TO_OUTSIDE } from '../timeline/crumbTrail';
import { useAwake } from './awake';
import { angleStep, wrapDegrees } from './geometry';
import { FollowBar, FollowFrame } from './FollowFrame';
import { HiddenHandles, useHiddenTaken } from './HiddenHandles';
import { MaskHandles, useMasked } from './MaskHandles';
import { boxOf, hides, shownAt, type Shown } from './picking';
import { selectedLayers } from './selectedLayers';
import { TitleEditor } from './TitleEditor';
import { Trying } from './Trying';
import { useFollowed } from './useFollowed';
import { PairTitles, usePaired } from './Pair';
import { ContextLost, MediaNotice } from './PictureNotice';
import { CaptionBar } from '../captions/CaptionBar';
import { SourceMonitor } from './SourceMonitor';
import { Transport } from './Transport';
import { ZoomBar, ZoomFrame } from './ZoomFrame';
import './viewer.css';

/** How far the rotation handle stands off the edge of the box, in CSS pixels. */
const ROTATE_STEM = 22;
/** What it keeps from the edge of the viewer, so that it is whole and can be taken hold of. */
const HANDLE_CLEAR = 7;
/** The same around two pictures. */
const PAIR_PAD = 8;
/** From here on the label of an open compound clip has room over or under the frame, clear of its handles. */
const LABEL_ROOM = 34;
/** How far a press may travel, in CSS pixels, and still be a click where a click means something else. */
const CLICK_SLOP = 3;

/** How long the row of buttons stays over a picture that plays and has the page to itself. */
const CONTROLS_MS = 2000;

/** Whether that row is to be seen: always, but for a picture that fills the page and has been playing. */
function useControls(alone: boolean, playing: boolean): boolean {
  const [away, setAway] = useState(false);
  const goes = alone && playing;
  useEffect(() => {
    if (!goes) return;
    const timer = setTimeout(() => setAway(true), CONTROLS_MS);
    return () => {
      clearTimeout(timer);
      setAway(false);
    };
  }, [goes]);
  return alone && !(goes && away);
}

export function Viewer() {
  const session = useSession();
  const { player, monitor } = useSessionMeta();
  const settings = useProject((p) => p.settings);
  const zoom = useUI((s) => s.viewerZoom);
  const showSafe = useUI((s) => s.showSafeAreas);
  const showGrid = useUI((s) => s.showGrid);
  const showStats = useUI((s) => s.showStats);
  const sourceAsset = useUI((s) => s.sourceAsset);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({
    w: 640,
    h: 360,
    scale: 1,
    half: { w: 320, h: 180 },
    /** What is free beside the frame and over it. */
    room: { x: 0, y: 0 },
  });
  const paired = usePaired(player, stageRef);
  // While a place to zoom in on is chosen, or something to follow, a press on the picture is for that and for
  // nothing in it.
  const zooms = useZoomFrame((z) => z.open !== null);
  const follows = useFollowFrame((f) => f.open !== null);
  const zooming = zooms || follows;
  const phone = isPhone();
  const { playing } = usePlayerState(useSeenPlayer());
  useAwake(playing);
  const alone = useUI((s) => s.alone);
  const controls = useControls(alone, playing);

  // The canvas belongs to the session's Player for as long as this panel is mounted.
  useEffect(() => {
    const canvas = canvasRef.current!;
    session.attachCanvas(canvas);
    return () => session.detachCanvas();
  }, [session]);
  useEffect(() => keepMarks(session), [session]);
  const stepSound = useUI((s) => s.stepSound);
  useEffect(() => {
    for (const each of session.players()) each.setStepSound(stepSound);
  }, [session, player, monitor, stepSound]);

  useLayoutEffect(() => {
    const stage = stageRef.current!;
    const fit = () => {
      // On a phone the picture goes from edge to edge.
      const pad = isPhone() ? 0 : FIT_PAD * 2;
      const aw = Math.max(40, stage.clientWidth - pad);
      const ah = Math.max(40, stage.clientHeight - pad);
      const { width, height } = settings;
      const scale = zoom === 'fit' ? Math.min(aw / width, ah / height) : zoom;
      // Two pictures side by side have no handles, and are always seen whole, however far the one is zoomed.
      const each = Math.min(
        Math.max(40, stage.clientWidth - PAIR_PAD * 2) / (2 * width),
        Math.max(40, stage.clientHeight - PAIR_PAD * 2) / height,
      );
      const half = { w: width * each, h: height * each };
      const room = {
        x: Math.max(0, (stage.clientWidth - width * scale) / 2),
        y: Math.max(0, (stage.clientHeight - height * scale) / 2),
      };
      setSize({ w: width * scale, h: height * scale, scale, half, room });
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(stage);
    return () => ro.disconnect();
  }, [settings.width, settings.height, zoom]);

  useEffect(() => {
    player?.setViewport(size.w, size.h, window.devicePixelRatio || 1, size.half);
  }, [player, size]);

  const onMove = (e: React.PointerEvent) => {
    const r = canvasRef.current!.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    const y = (e.clientY - r.top) / r.height;
    session.setPresence({ cursor: x >= 0 && x <= 1 && y >= 0 && y <= 1 ? { area: 'viewer', x, y } : null });
  };

  return (
    <div
      className="viewer"
      data-full={size.room.y < LABEL_ROOM || undefined}
      data-controls={controls || undefined}
      style={{
        ['--room-y' as string]: `${size.room.y}px`,
        // Where a label over the picture begins: within the frame, or at the viewer's edge if that is far.
        ['--label-x' as string]: `${size.room.x > 40 ? 8 : size.room.x + 12}px`,
      }}
    >
      <div
        className={cx('viewer__stage', zoom !== 'fit' && 'viewer__stage--scroll')}
        ref={stageRef}
        onPointerMove={onMove}
        onPointerLeave={() => session.setPresence({ cursor: null })}
        // A film on a phone is started and stopped by a tap on it, and not laid out with a finger.
        onClick={(e) => {
          if (phone && !(e.target as Element).closest('button')) cmd.togglePlay();
        }}
      >
        {/* What lies over the picture is about one picture: while there are two, it is left out (viewer.css). */}
        <div
          className="viewer__frame"
          data-pair={paired || undefined}
          style={paired ? { width: size.half.w * 2, height: size.half.h } : { width: size.w, height: size.h }}
        >
          <canvas ref={canvasRef} className="viewer__canvas" />
          {paired && <PairTitles />}
          {(showSafe || showGrid) && (
            <svg className="viewer__guides" viewBox="0 0 100 100" preserveAspectRatio="none">
              {showGrid && (
                <g>
                  <path
                    d="M33.333 0V100M66.667 0V100M0 33.333H100M0 66.667H100"
                    vectorEffect="non-scaling-stroke"
                  />
                </g>
              )}
              {showSafe && (
                <g>
                  <rect x="5" y="5" width="90" height="90" vectorEffect="non-scaling-stroke" />
                  <rect
                    x="10"
                    y="10"
                    width="80"
                    height="80"
                    vectorEffect="non-scaling-stroke"
                    strokeDasharray="4 3"
                  />
                  <path d="M48 50H52M50 47V53" vectorEffect="non-scaling-stroke" />
                  {/* Where captions stand: their last line ends here, above what phone apps lay over the picture. */}
                  <path
                    d={`M10 ${(0.5 + captionEdge(settings)) * 100}H90`}
                    vectorEffect="non-scaling-stroke"
                    strokeDasharray="1 3"
                  />
                </g>
              )}
            </svg>
          )}
          <MediaNotice player={player} />
          {!phone && (
            <>
              {!zooming && <Gizmo scale={size.scale} room={size.room} />}
              {!zooming && <MaskHandles scale={size.scale} room={size.room} />}
              {!zooming && <HiddenHandles scale={size.scale} room={size.room} />}
              <TitleEditor scale={size.scale} />
              <ZoomFrame />
              <FollowFrame />
            </>
          )}
          <PeerCursors />
        </div>
        {showStats && <Stats />}
        {player && <ContextLost player={player} />}
        <FollowSync />
      </div>
      {/* Beside the stage, not in it: the stage scrolls when the picture is larger than it. */}
      {!sourceAsset && <InsideChip />}
      <Trying />
      <SourceMonitor />
      <CaptionBar />
      <ZoomBar />
      <FollowBar />
      <Transport />
      {/* What is otherwise only to be seen, such as a mark that was set (see `say`). */}
      <div className="sr-only" role="status" ref={saidIn} />
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── gizmo ──

type DragMode = 'move' | 'rotate' | 'scale' | 'scale-x' | 'scale-y';

function Gizmo({ scale, room }: { scale: number; room: { x: number; y: number } }) {
  const session = useSession();
  const editable = useCanEdit();
  const player = usePlayer();
  const playing = usePlayerState().playing;
  const project = useLiveProject((p) => p);
  const selection = useUI((s) => s.selection);
  const tool = useUI((s) => s.tool);
  const workspace = useUI((s) => s.workspace);
  // The title that is being typed into (see `TitleEditor`) is drawn at rest, and outlined so.
  const typing = useUI((s) => s.typing?.clip ?? null);
  const masked = useMasked();
  const hidden = useHiddenTaken();
  const frame = useThrottledFrame(12);
  // A title is measured with the fonts that have arrived so far: measure again when one lands.
  const fonts = useSyncExternalStore(onFontsLoaded, fontEpoch);
  const svgRef = useRef<SVGSVGElement>(null);
  /** Whether the rotation handle is drawn inside the box. */
  const inward = useRef(false);
  const [guides, setGuides] = useState<{ v: boolean; h: boolean }>({ v: false, h: false });
  const drag = useRef<{
    mode: DragMode;
    id: string;
    /** What writes it: a caption can take the others of its track along. */
    to: PictureDrag;
    startX: number;
    startY: number;
    x: number;
    y: number;
    /** How far the middle of the box is above `y`, as a share of the frame's height. */
    up: number;
    sx: number;
    sy: number;
    /** The rotation handle was inside the box as it was taken, and stays there until it is let go of. */
    inward: boolean;
    /** Rotation so far in degrees. Never wrapped: a drag past half a turn goes on counting. */
    rot: number;
    px: number;
    py: number;
    dist: number;
    /** Angle of the pointer around the pivot when it was last read, in radians. */
    angle: number;
    /** What to select instead, nothing for null, if the press turns out to be a click: it never moves. */
    click: { select: string | null } | null;
  } | null>(null);
  const { width: W, height: H } = project.settings;

  const target = useMemo<Shown | null>(() => {
    for (const shown of selectedLayers(project, frame, selection)) {
      const layer = shown.clip.id === typing ? layerAtRest(shown) : shown;
      const box = boxOf(project, layer);
      if (box) return { layer, box };
    }
    return null;
  }, [project, selection, frame, fonts, typing]);

  const toFrame = useCallback(
    (e: { clientX: number; clientY: number }): [number, number] => {
      const r = svgRef.current!.getBoundingClientRect();
      return [((e.clientX - r.left) / r.width) * W, ((e.clientY - r.top) / r.height) * H];
    },
    [W, H],
  );

  /** The top-most visible layer under the pointer. */
  const layerAt = (e: { clientX: number; clientY: number }): Shown | null => {
    const at = resolveFrame(project, pictureFrame(project, Math.floor(player?.getFrame() ?? frame)));
    return shownAt(project, at, ...toFrame(e));
  };

  const start = (
    e: React.PointerEvent,
    mode: DragMode,
    on: Shown | null = target,
    click: { select: string | null } | null = null,
  ) => {
    if (!on || !session.canEdit || e.button !== 0) return;
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    const [x, y] = toFrame(e);
    const { layer, box } = on;
    beginGesture();
    drag.current = {
      mode,
      id: layer.clip.id,
      to: pictureDrag(session, layer.clip.id, useUI.getState().selection),
      startX: x,
      startY: y,
      x: layer.v.x,
      y: layer.v.y,
      up: growthOf(layer.clip, box.boxH, layer.v.scaleY, H) / H,
      sx: layer.v.scaleX,
      sy: layer.v.scaleY,
      inward: inward.current,
      rot: layer.v.rotation,
      px: box.px,
      py: box.py,
      dist: Math.hypot(x - box.px, y - box.py) || 1,
      angle: Math.atan2(y - box.py, x - box.px),
      click,
    };
  };

  /**
   * A press inside the selected layer's box. The box takes the press wherever it reaches, also
   * where another layer lies on top of it, so what is actually under the pointer is looked up
   * first. A layer on top that leaves some of the selected one free is the one being pressed: it
   * is selected and dragged in its place. One that covers all of the selected layer would leave
   * no spot to move that layer by, so there the drag stays with the selection and only a click
   * goes to the layer on top. A selected compound clip is dragged by all of its frame, also where
   * nothing in it can be seen: with nothing under it there either, a click is one on the empty
   * picture and leaves nothing selected.
   */
  const pressBody = (e: React.PointerEvent) => {
    const picks = tool === 'select' && e.button === 0;
    const hit = picks ? layerAt(e) : null;
    if (picks && !hit) return start(e, 'move', target, { select: null });
    if (!target || !hit || hit.layer.clip.id === target.layer.clip.id) return start(e, 'move');
    // With Shift the press only changes the selection, which `pick` does as it travels on.
    if (e.shiftKey) return;
    if (hides(project, hit, target)) return start(e, 'move', target, { select: hit.layer.clip.id });
    useUI.getState().select([hit.layer.clip.id]);
    start(e, 'move', hit);
  };

  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const [x, y] = toFrame(e);
    if (d.click) {
      if (Math.hypot(x - d.startX, y - d.startY) * scale < CLICK_SLOP) return;
      d.click = null;
    }
    if (d.mode === 'move') {
      let nx = d.x + (x - d.startX) / W;
      let ny = d.y + (y - d.startY) / H;
      // Magnetic centre lines, for the middle of what is seen: a title that grows upwards stands
      // above the point that is its place.
      const tol = 6 / scale;
      const snapV = !e.altKey && Math.abs(nx * W) < tol;
      const snapH = !e.altKey && Math.abs((ny - d.up) * H) < tol;
      if (snapV) nx = 0;
      if (snapH) ny = d.up;
      if (e.shiftKey) {
        // Constrain to the dominant axis.
        if (Math.abs(x - d.startX) > Math.abs(y - d.startY)) ny = d.y;
        else nx = d.x;
      }
      setGuides({ v: snapV, h: snapH });
      d.to.set({ x: nx, y: ny });
    } else if (d.mode === 'rotate') {
      const angle = Math.atan2(y - d.py, x - d.px);
      d.rot += (angleStep(d.angle, angle) * 180) / Math.PI;
      d.angle = angle;
      const turned = e.shiftKey ? Math.round(d.rot / 15) * 15 : d.rot;
      // Between keyframes the number of turns is part of the animation. A rotation that stands
      // still looks the same however it is counted, so it keeps to the range the inspector offers.
      const clip = project.clips[d.id];
      const deg = clip && hasKeyframes(clip, 'rotation') ? turned : wrapDegrees(turned);
      d.to.set({ rotation: Math.round(deg * 10) / 10 });
    } else {
      const k = Math.max(0.01, Math.hypot(x - d.px, y - d.py) / d.dist);
      const r = (v: number) => Math.round(v * 1000) / 1000;
      if (d.mode === 'scale')
        d.to.set(e.shiftKey ? { scaleX: r(d.sx * k) } : { scaleX: r(d.sx * k), scaleY: r(d.sy * k) });
      else if (d.mode === 'scale-x') d.to.set({ scaleX: r(d.sx * k) });
      else d.to.set({ scaleY: r(d.sy * k) });
    }
  };

  const end = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    (e.currentTarget as Element).releasePointerCapture(e.pointerId);
    drag.current = null;
    setGuides({ v: false, h: false });
    d.to.end();
    if (d.click) useUI.getState().select(d.click.select === null ? [] : [d.click.select]);
  };

  /** Click-to-select: the top-most visible layer under the pointer. */
  const pick = (e: React.PointerEvent) => {
    if (e.button !== 0 || tool !== 'select') return;
    const hit = layerAt(e);
    if (!hit) useUI.getState().clearSelection();
    else if (e.shiftKey) useUI.getState().toggleSelect(hit.layer.clip.id);
    else useUI.getState().select([hit.layer.clip.id]);
  };

  /**
   * Double-clicking goes into what is under the pointer. A compound clip opens on its own
   * timeline, for whoever may look at the project and wherever it is worked on. A title takes the
   * caret into its text, where the pointer is: like the handles, that belongs to laying the picture
   * out, so where it is graded or mixed nothing is offered.
   */
  const goInto = (e: React.MouseEvent) => {
    const clip = tool === 'select' ? layerAt(e)?.layer.clip : undefined;
    if (!clip) return;
    if (isCompound(clip)) cmd.openCompound(clip.id);
    else if (clip.type === 'text' && editable && workspace === 'edit')
      cmd.editText(clip.id, { x: e.clientX, y: e.clientY });
  };

  // The handles belong to laying a picture out. Where it is graded or mixed they would sit on
  // the very image being judged, so only the Edit workspace draws them.
  const outlined = !!target && !playing && workspace === 'edit';
  // A title that is being typed into keeps its outline and gives up its handles: a press on it is
  // for the caret, and the text field that lies over it takes it.
  // The same goes for one whose mask or hidden area has the handles: beside that a press only selects.
  const id = target?.layer.clip.id;
  const handled = editable && id !== typing && (!id || (id !== masked && id !== hidden));
  // A drag is held by what is drawn for it. When that goes while the pointer is still down (the
  // access to edit is taken away, playback starts), the release never arrives here: the drag is
  // over then, and is not picked up again by a pointer that merely passes once the handles are back.
  // A key can go into a compound clip or out of it in the middle of a drag: what is drawn then is
  // for a clip of the other timeline, and the drag was not of that.
  const held = outlined && handled;
  useEffect(() => {
    return () => {
      if (!drag.current) return;
      drag.current = null;
      setGuides({ v: false, h: false });
    };
  }, [held, project.seq]);

  const hs = 5 / scale;
  const sw = 1.25 / scale;
  let shape: React.ReactNode = null;
  if (target && outlined) {
    const q = layerCorners(target.box);
    const mid = (a: [number, number], b: [number, number]): [number, number] => [
      (a[0] + b[0]) / 2,
      (a[1] + b[1]) / 2,
    ];
    const top = mid(q[0], q[1]);
    const right = mid(q[1], q[2]);
    const bottom = mid(q[2], q[3]);
    const left = mid(q[3], q[0]);
    // Rotation handle floats above the top edge, along the box's own "up" direction.
    const up = [Math.sin(target.box.rotation), -Math.cos(target.box.rotation)];
    const flip = target.box.sy < 0 ? -1 : 1;
    // Where there is no room for it over the box, as over a picture that fills the frame, the handle
    // stands inside. The picture does not get smaller for it.
    const reach = (ROTATE_STEM / scale) * flip;
    const seen = (at: number, size: number, free: number): boolean =>
      at * scale >= HANDLE_CLEAR - free && (size - at) * scale >= HANDLE_CLEAR - free;
    const out = seen(top[0] + up[0] * reach, W, room.x) && seen(top[1] + up[1] * reach, H, room.y);
    inward.current = drag.current?.mode === 'rotate' ? drag.current.inward : !out;
    const stem = inward.current ? -reach : reach;
    const rh: [number, number] = [top[0] + up[0] * stem, top[1] + up[1] * stem];
    const handle = (p: [number, number], mode: DragMode, cursor: string, key: string) => (
      <rect
        key={key}
        className="gizmo__handle"
        x={p[0] - hs}
        y={p[1] - hs}
        width={hs * 2}
        height={hs * 2}
        rx={hs * 0.3}
        strokeWidth={sw}
        style={{ cursor }}
        onPointerDown={(e) => start(e, mode)}
        onPointerMove={move}
        onPointerUp={end}
      />
    );
    const outline = q.map((p) => p.join(',')).join(' ');
    // Someone who may not edit is shown which layer is selected and is offered nothing to take it
    // by: the outline stays, and a press on it selects what is under the pointer like any other.
    shape = (
      <g>
        <polygon className="gizmo__halo" points={outline} strokeWidth={sw * 3} />
        {handled && (
          <line className="gizmo__halo" x1={top[0]} y1={top[1]} x2={rh[0]} y2={rh[1]} strokeWidth={sw * 3} />
        )}
        <polygon
          className="gizmo__body"
          points={outline}
          strokeWidth={sw}
          onPointerDown={handled ? pressBody : undefined}
          onPointerMove={handled ? move : undefined}
          onPointerUp={handled ? end : undefined}
        />
        {handled && (
          <>
            <line className="gizmo__stem" x1={top[0]} y1={top[1]} x2={rh[0]} y2={rh[1]} strokeWidth={sw} />
            <circle
              className="gizmo__rotate"
              cx={rh[0]}
              cy={rh[1]}
              r={hs * 1.1}
              strokeWidth={sw}
              onPointerDown={(e) => start(e, 'rotate')}
              onPointerMove={move}
              onPointerUp={end}
            />
            {handle(q[0], 'scale', 'nwse-resize', 'tl')}
            {handle(q[1], 'scale', 'nesw-resize', 'tr')}
            {handle(q[2], 'scale', 'nwse-resize', 'br')}
            {handle(q[3], 'scale', 'nesw-resize', 'bl')}
            {handle(left, 'scale-x', 'ew-resize', 'l')}
            {handle(right, 'scale-x', 'ew-resize', 'r')}
            {handle(top, 'scale-y', 'ns-resize', 't')}
            {handle(bottom, 'scale-y', 'ns-resize', 'b')}
          </>
        )}
      </g>
    );
  }

  return (
    <svg
      ref={svgRef}
      className="gizmo"
      // For the pointer alone: what can be done here is done in the Inspector from the keyboard.
      aria-hidden="true"
      viewBox={`0 0 ${W} ${H}`}
      data-readonly={!editable || undefined}
      onPointerDown={pick}
      onDoubleClick={goInto}
    >
      {guides.v && <line className="gizmo__guide" x1={W / 2} y1={0} x2={W / 2} y2={H} strokeWidth={sw} />}
      {guides.h && <line className="gizmo__guide" x1={0} y1={H / 2} x2={W} y2={H / 2} strokeWidth={sw} />}
      {shape}
    </svg>
  );
}

// ───────────────────────────────────────────────────────────── presence ──

/**
 * Where the others point in the picture. A place in a picture says something only to who sees the
 * same one: the pointers of people on another timeline of the project are left out.
 */
function PeerCursors() {
  const peers = usePeers();
  const { store } = useSession();
  const open = useProject((p) => p.seq);
  // Drawn again as compound clips come and go: whoever has one open that is gone is on the main one.
  useProject((p) => p.sequences);
  return (
    <>
      {peers.map((p) =>
        p.cursor &&
        p.cursor.area === 'viewer' &&
        typeof p.cursor.y === 'number' &&
        timelineOf(store.get(), p) === open ? (
          <div
            key={p.clientId}
            className="peer-cursor"
            style={{
              left: `${p.cursor.x * 100}%`,
              top: `${p.cursor.y * 100}%`,
              ['--c' as string]: p.user.color,
            }}
          >
            <svg viewBox="0 0 16 16" width="16" height="16">
              <path
                d="M2 1.5l11 5.2-4.700 1.400-1.700 4.700L2 1.500z"
                fill="var(--c)"
                stroke="#0b0b0d"
                strokeWidth="1"
                strokeLinejoin="round"
              />
            </svg>
            <span dir="auto">{p.user.name}</span>
          </div>
        ) : null,
      )}
    </>
  );
}

/**
 * While following someone, keep to them: on the timeline they have open, with our playhead where
 * theirs is. They can go into a compound clip or come out of one while they are followed.
 */
function FollowSync() {
  const session = useSession();
  const player = usePlayer();
  const followed = useFollowed();
  const peer = followed?.here ? followed.peer : null;
  // Word of where someone is can be here before the compound clip they have made and opened is:
  // they are gone to once it has arrived, also if they stay where they are.
  const known = useProject((p) => peer?.seq === undefined || sequenceOf(p, peer.seq) !== null);
  useEffect(() => {
    if (peer && player) goToPeer(session, peer);
  }, [session, peer, peer?.playhead, peer?.seq, known, player]);
  const place = useProject((p) => (peer ? openedBy(p, peer) : null));
  if (!followed) return null;
  const { user } = followed.peer;
  return (
    <div className="following" data-waiting={!peer} style={{ ['--c' as string]: user.color }}>
      <span className="following__who" role={peer ? undefined : 'status'}>
        {peer
          ? `Following ${closedOff(user.name)}`
          : followed.offline
            ? `Following ${closedOff(user.name)} once you are connected`
            : `${closedOff(user.name)} is reconnecting…`}
      </span>
      {place && <span className="following__place">{inside(place)}</span>}
      <button onClick={() => useUI.getState().set({ following: null })} aria-label="Stop following">
        <X size={12} />
      </button>
    </div>
  );
}

/**
 * What the viewer shows while a compound clip is open, and the way back out: the picture is that
 * of the compound clip alone, which nothing in the picture itself would say. It stands in the
 * margin the fitted frame leaves above itself, and where there is none in the frame's corner, clear
 * of the handles around it. It is no part of the picture: a still or an export knows nothing of it.
 */
function InsideChip() {
  const following = useUI((s) => s.following !== null);
  const name = useProject((p) => (p.seq === MAIN ? null : (sequenceOf(p, p.seq)?.name ?? null)));
  const uses = useProject((p) => (p.seq === MAIN ? 0 : usesIn(p, p.seq)));
  if (name === null) return null;
  return (
    <div
      className="inside"
      role="group"
      aria-label={`Inside “${name}”`}
      data-following={following || undefined}
    >
      <SquareStack />
      <span className="inside__name" title={name}>
        Inside “<bdi>{name}</bdi>”
      </span>
      {uses > 1 && (
        <span className="inside__uses" {...tip(usesSentence(uses))}>
          <span>used {uses} times</span>
          <i aria-hidden>×{uses}</i>
        </span>
      )}
      <button
        className="inside__back"
        aria-label={TO_OUTSIDE}
        onClick={(e) => {
          handFocus(e.currentTarget, () => document.querySelector<HTMLElement>('.transport .play'));
          cmd.backToParent();
        }}
        {...tip(TO_OUTSIDE, shortcutOf('back-to-parent'))}
      >
        <CornerLeftUp />
        Back
        <Kbd keys={shortcutOf('back-to-parent') ?? ''} />
      </button>
    </div>
  );
}

function Stats() {
  const player = usePlayer();
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 400);
    return () => clearInterval(t);
  }, []);
  if (!player) return null;
  const s = player.stats;
  return (
    <div className="viewer__stats mono">
      <div>
        {s.renderWidth}×{s.renderHeight}
      </div>
      <div>{player.getState().playing ? `${s.fps} fps` : 'paused'}</div>
      <div>
        {s.renderMs.toFixed(1)} ms · {s.passes} passes
      </div>
      <div>dropped {s.dropped}</div>
    </div>
  );
}
