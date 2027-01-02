/**
 * The source monitor: one file over the picture of the timeline, to look through, to mark the wanted
 * piece of, and to put that piece on the timeline. It is a second `Player` that plays a project of
 * nothing but this file (see `sourceProject`), so it shows, sounds and steps as the timeline will.
 * The row of buttons under the picture and the keys mean the file while it is open.
 */
import {
  ArrowDownToLine,
  ArrowUpToLine,
  CircleAlert,
  CloudUpload,
  CornerDownRight,
  Eraser,
  FileWarning,
  MonitorPlay,
  X,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from 'react';
import {
  formatTimecode,
  fpsOf,
  resolveFrame,
  sequenceEnd,
  type Asset,
  type MarkedRange,
  type Project,
} from '@tandem/core';
import { useArriving, useOfflineNotice, useProject, useSession, useSessionMeta } from '../../session/hooks';
import { cmd } from '../../state/commands';
import { arrivalNotice, mediaAvailable } from '../../state/media';
import { hiddenInFile } from '../../state/hiding';
import { useOpenFile } from '../../state/seen';
import { monitorKeyOf, shortcutOf } from '../../state/shortcuts';
import { ADD_HINT, beginsPicture, insertHint, overwriteHint, type PlacingHow } from '../../state/threePoints';
import { useUI } from '../../state/ui';
import { Button, hideTip, IconButton, tip, toast } from '../../ui/core';
import { beginDrag } from '../../ui/dnd';
import { handFocus } from '../../ui/layers';
import { describeLength } from '../export/black';
import { decodeNotice } from '../library/fault';
import { soundAlone } from '../library/pool';
import { useCanEdit, useWhyNoEdit } from '../timeline/access';
import { ContextLost, MediaNotice } from './PictureNotice';
import { Scrubber } from './Scrubber';
import { markedRange, rememberSource, resumeAt } from './sourceMarks';
import { frameShownAt, NO_FILE, rangeOfFile, secondsOfFrame } from './sourceProject';
import { SourceWave } from './SourceWave';

const BARE =
  'This is the file itself. What is hidden in its clips is seen here, and not in the exported film.';

/** How long until a file that did not come is asked for again. */
const ASK_AGAIN_MS = 1000;

export function SourceMonitor() {
  const session = useSession();
  const id = useUI((s) => s.sourceAsset);
  const open = useOpenFile();
  // The file can leave the project while it is on show, removed here or by somebody else. There is
  // nothing to show then, and a monitor left open unseen would go on taking the keys.
  const gone = useProject((p) => id !== null && !p.assets[id]);
  useEffect(() => {
    if (gone) cmd.closeSource();
  }, [gone]);
  // The first file that is opened makes the player, and every one after it is shown by the same. A
  // new one each time would be a new canvas, and a browser that has given out all the graphics it
  // has takes them back from the oldest: the timeline.
  useEffect(() => () => session.detachMonitor(), [session]);
  return open && <OpenMonitor key={open.asset.id} {...open} />;
}

/** The monitor for one file. Another one gets a monitor of its own around the same player. */
function OpenMonitor({ asset, file }: { asset: Asset; file: Project }) {
  const session = useSession();
  const { shared, monitor: player } = useSessionMeta();
  const marks = useUI((s) => s.sourceMarks[asset.id]);
  const cue = useUI((s) => (s.sourceCue?.assetId === asset.id ? s.sourceCue : null));
  const timed = asset.kind !== 'image';
  const heard = asset.kind === 'audio';
  const range = timed ? rangeOfFile(marks, file) : null;
  const root = useRef<HTMLDivElement>(null);
  const screen = useRef<HTMLDivElement>(null);
  // It plays on from where it was left. A match frame asks for a frame instead, to stand on.
  const [opened] = useState(() => ({ at: cue?.time ?? resumeAt(marks, asset.duration) ?? 0 }));
  const plays = useRef(timed && !cue);
  const [ready, setReady] = useState(false);
  const been = useRef(false);

  // A file that is not here has nothing to show: it is said why, and it is shown once it has come.
  const away = useSyncExternalStore(
    session.media.subscribe,
    () => !mediaAvailable(asset, session.media.get(asset.id), shared),
  );

  useLayoutEffect(() => {
    let monitor = session.getMeta().monitor;
    try {
      monitor ??= session.attachMonitor(document.createElement('canvas'));
    } catch (err) {
      console.warn('[source monitor]', err);
      toast('This browser has no graphics left for a second picture. Close other tabs with video.', 'error');
      cmd.closeSource();
      return;
    }
    const { canvas } = monitor.compositor;
    if (canvas instanceof HTMLCanvasElement) screen.current!.append(canvas);
    if (document.fullscreenElement) void document.exitFullscreen();
    // The file that was open before is kept until now, for the case that it is this one.
    monitor.releaseFiles(asset.id);
    const el = root.current!;
    return () => {
      // Whoever works it with the keyboard carries on below the picture that is seen again.
      if (el.contains(document.activeElement)) {
        handFocus(el, () => document.querySelector<HTMLElement>('.transport .play'));
      }
      const shown = monitor.getProject();
      const of = session.store.get().assets[asset.id];
      // A file that never came has no place to keep, and one that was removed does not come back.
      if (been.current && of) {
        rememberSource(asset.id, { at: secondsOfFrame(Math.floor(monitor.getFrame()), shown, of) });
      }
      monitor.pause();
      monitor.setRange(null);
      monitor.setProject(NO_FILE);
    };
  }, [session, asset.id]);

  // What is known of the file can change while it is open, its frame rate too: the place in it stays.
  useLayoutEffect(() => {
    const monitor = session.getMeta().monitor;
    if (!monitor) return;
    const before = monitor.getProject();
    const first = !before.assets[asset.id];
    const seconds = first ? opened.at : monitor.getFrame() / fpsOf(before.settings);
    monitor.setProject(file);
    if (first || fpsOf(before.settings) !== fpsOf(file.settings)) monitor.seek(frameShownAt(seconds, file));
  }, [session, asset.id, file, opened]);

  useLayoutEffect(() => {
    session.getMeta().monitor?.setRange(timed ? rangeOfFile(marks, file) : null);
  }, [session, marks, file, timed]);

  // The request is used up here, so that opening the same file from the pool later plays it as usual.
  useLayoutEffect(() => {
    const monitor = session.getMeta().monitor;
    if (!cue || !monitor) return;
    plays.current = false;
    monitor.pause();
    monitor.seek(frameShownAt(cue.time, file));
    useUI.getState().set({ sourceCue: null });
  }, [session, cue, file]);

  // It is shown, and begins to play, once its first picture is there.
  useEffect(() => {
    if (!player || away) return;
    let live = true;
    let again: ReturnType<typeof setTimeout> | undefined;
    const from = player.getFrame();
    const look = async (): Promise<void> => {
      const desc = resolveFrame(file, Math.floor(player.getFrame()));
      const problems = await player.sources.prepare(file, desc, true).catch(() => []);
      if (!live) return;
      // It is on a server that is out of reach for the moment: it is asked for again until it comes.
      if (problems.some(({ reason }) => reason === 'missing' || reason === 'unreachable')) {
        again = setTimeout(() => void look(), ASK_AGAIN_MS);
        return;
      }
      been.current = true;
      setReady(true);
      if (!plays.current) return;
      plays.current = false;
      // Whoever has gone somewhere else in it meanwhile, or plays it already, has decided.
      if (!player.getState().playing && player.getFrame() === from) player.play();
    };
    void look();
    return () => {
      live = false;
      clearTimeout(again);
    };
  }, [player, file, away]);

  return (
    <div className="source" ref={root} role="region" aria-label="Source monitor">
      <Head asset={asset} drag={timed ? markedRange(marks, asset.duration) : null} />
      <Stage file={file} still={!timed} heard={heard} ready={ready && !away} screen={screen}>
        {away ? (
          <Away asset={asset} />
        ) : (
          <>
            {player && heard && <SourceWave session={session} player={player} asset={asset} />}
            {player && !heard && ready && <MediaNotice player={player} file />}
            {!ready && <span className="spinner source__wait" />}
            <SoundFault asset={asset} />
          </>
        )}
        {player && <ContextLost player={player} />}
      </Stage>
      {timed && player && <Scrubber player={player} asset={asset} file={file} range={range} />}
      <div className="source__foot">
        {timed && <Marks file={file} range={range} />}
        <Placing asset={asset} />
      </div>
    </div>
  );
}

/**
 * The three ways to the timeline. What each of them would do now follows from the selection and from
 * the marks of the timeline, and is said before it is pressed. The accent is on the one that nothing
 * is lost by.
 */
function Placing({ asset }: { asset: Asset }) {
  const refused = useWhyNoEdit();
  const { player } = useSessionMeta();
  const selection = useUI((s) => s.selection);
  const range = useSyncExternalStore(
    useCallback((changed) => player?.subscribe(changed) ?? (() => {}), [player]),
    () => player?.getState().range ?? null,
  );
  const { store } = useSession();
  const subscribe = useCallback(
    (changed: () => void) => {
      const stop = [store.subscribe(changed), player?.onFrame(changed)];
      return () => stop.forEach((end) => end?.());
    },
    [store, player],
  );
  /** It is the first picture, over sound that is there. */
  const first = useSyncExternalStore(
    subscribe,
    () => !soundAlone(asset) && beginsPicture(store.get(), Math.floor(player?.getFrame() ?? 0), range),
  );
  const over = useProject((p) => overwriteHint(p, asset, selection, range, first));
  const button = (how: PlacingHow, hint: string) => ({
    size: 'sm' as const,
    'aria-description': hint,
    onClick: () => cmd.addFromSource(how),
    ...tip(hint, monitorKeyOf(`source-${how}`), 'top'),
    off: refused,
  });
  return (
    <div className="source__add">
      <Button
        {...button('free', ADD_HINT)}
        className="source__top"
        aria-label="Add on top"
        icon={<ArrowUpToLine />}
      >
        <span>Add on top</span>
      </Button>
      <Button {...button('insert', insertHint(range, first))} variant="primary" icon={<CornerDownRight />}>
        Insert
      </Button>
      <Button {...button('over', over)} icon={<ArrowDownToLine />}>
        Overwrite
      </Button>
    </div>
  );
}

/** What the file is called, which is also what it is taken to the timeline by, and the way out. */
function Head({ asset, drag }: { asset: Asset; drag: { sourceIn: number; sourceOut: number } | null }) {
  const editable = useCanEdit();
  // What goes is what the buttons below would put there, the marked stretch of a file that has one.
  const grip = editable ? tip(drag ? 'Drag what is marked to the timeline' : 'Drag to the timeline') : null;
  return (
    <div className="source__head">
      <span
        className="source__grip"
        data-live={editable || undefined}
        {...grip}
        onPointerDown={(e) => {
          if (!editable) return;
          hideTip();
          beginDrag(e, { kind: 'asset', assetId: asset.id, ...drag }, asset.name);
        }}
      >
        <MonitorPlay size={14} />
        <span className="source__name" dir="auto">
          {asset.name}
        </span>
      </span>
      <span className="badge">Source</span>
      <Uncovered asset={asset} />
      <span style={{ flex: 1 }} />
      <IconButton label="Close source monitor" keys="escape" small onClick={() => cmd.closeSource()}>
        <X />
      </IconButton>
    </div>
  );
}

/** The file is shown as it is. Where something is hidden in it on a timeline that is said, as it is seen here. */
function Uncovered({ asset }: { asset: Asset }) {
  const hidden = useProject((p) => hiddenInFile(p, asset.id));
  if (!hidden) return null;
  return (
    <span className="badge badge--amber source__bare" {...tip(BARE)} aria-description={BARE}>
      Not hidden here
    </span>
  );
}

/** The picture, as large as it fits. A click on it plays and stops. `screen` is where the canvas goes. */
function Stage({
  file,
  still,
  heard,
  ready,
  screen,
  children,
}: {
  file: Project;
  still: boolean;
  heard: boolean;
  ready: boolean;
  screen: RefObject<HTMLDivElement | null>;
  children: ReactNode;
}) {
  const { monitor } = useSessionMeta();
  const stage = useRef<HTMLDivElement>(null);
  const { width, height } = file.settings;

  useLayoutEffect(() => {
    const { current: el } = stage;
    const { current: picture } = screen;
    if (!el || !picture) return;
    const fit = () => {
      const scale = Math.min(el.clientWidth / width, el.clientHeight / height);
      picture.style.width = `${width * scale}px`;
      picture.style.height = `${height * scale}px`;
      if (!heard) monitor?.setViewport(width * scale, height * scale, window.devicePixelRatio || 1);
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [monitor, screen, width, height, heard]);

  return (
    <div
      className="source__stage"
      ref={stage}
      data-heard={heard || undefined}
      onClick={(e) => {
        if (!still && !(e.target as Element).closest('button')) cmd.togglePlay();
      }}
    >
      <div className="source__screen" ref={screen} data-ready={ready || undefined} hidden={heard} />
      {children}
    </div>
  );
}

/** Why there is nothing to look at yet, or any more. */
function Away({ asset }: { asset: Asset }) {
  const arrival = useArriving().get(asset.id);
  const offline = useOfflineNotice(asset);
  return (
    <span className="source__away" role="status" aria-live={arrival ? 'off' : undefined}>
      {arrival ? <CloudUpload /> : <CircleAlert />}
      {arrival ? arrivalNotice(arrival, 'this file') : offline}
    </span>
  );
}

/** That a file is silent because this browser cannot decode its sound. Of a picture `MediaNotice` says it. */
function SoundFault({ asset }: { asset: Asset }) {
  const { thumbs } = useSession();
  const fault = useSyncExternalStore(thumbs.subscribeFaults, () => thumbs.fault(asset.id));
  if (!fault?.sound) return null;
  return (
    <div className="viewer__media viewer__media--long source__fault" role="status">
      <FileWarning />
      <span>{decodeNotice(asset, { ...fault, picture: false })}</span>
    </div>
  );
}

function Marks({ file, range }: { file: Project; range: MarkedRange | null }) {
  const { settings } = file;
  const from = range?.in ?? null;
  // The last frame that is in it, which is the one that was seen when it was marked.
  const last = typeof range?.out === 'number' ? range.out - 1 : null;
  const frames = range && (range.out ?? sequenceEnd(file)) - (range.in ?? 0);
  return (
    <div className="source__marks">
      <MarkButton
        end="in"
        at={from === null ? null : formatTimecode(from, settings)}
        hint="Mark in at the frame you see"
        keys={shortcutOf('mark-in')}
        onClick={() => cmd.markIn()}
      />
      <MarkButton
        end="out"
        at={last === null ? null : formatTimecode(last, settings)}
        hint="Mark out at the frame you see. That frame is included."
        keys={shortcutOf('mark-out')}
        onClick={() => cmd.markOut()}
      />
      {frames !== null && (
        <>
          <IconButton
            label="Clear in and out"
            keys={shortcutOf('clear-range')}
            small
            tipPlace="top"
            onClick={(e) => {
              // The button goes with the marks it clears: the keyboard carries on at Mark in.
              const group = e.currentTarget.parentElement;
              handFocus(e.currentTarget, () => group?.querySelector<HTMLElement>('button'));
              cmd.clearRange();
            }}
          >
            <Eraser />
          </IconButton>
          <span className="source__length">{describeLength(frames, settings)} marked</span>
        </>
      )}
    </div>
  );
}

/** A mark with the time it is at, once it is set. Where there is little room it says `In` or `Out`. */
function MarkButton({
  end,
  at,
  hint,
  keys,
  onClick,
}: {
  end: 'in' | 'out';
  at: string | null;
  hint: string;
  keys?: string;
  onClick: () => void;
}) {
  const name = `Mark ${end}`;
  return (
    <Button size="sm" aria-label={at ? `${name} ${at}` : name} onClick={onClick} {...tip(hint, keys, 'top')}>
      <span className="source__mark">
        <span>Mark </span>
        {end}
      </span>
      {at && (
        <span className="mono">
          {/* No hour that has not begun, where there is little room. */}
          {at.startsWith('00:') && <span className="source__hours">00:</span>}
          {at.replace(/^00:/, '')}
        </span>
      )}
    </Button>
  );
}
