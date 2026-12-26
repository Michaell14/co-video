import {
  AudioLines,
  CircleAlert,
  CloudUpload,
  Eraser,
  MonitorPlay,
  X,
  CornerDownRight,
  ArrowDownToLine,
} from 'lucide-react';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { isVector, type MediaLocation } from '@tandem/engine';
import {
  useArriving,
  useOfflineNotice,
  usePlayer,
  useProject,
  useSession,
  useSessionMeta,
} from '../../session/hooks';
import { cmd } from '../../state/commands';
import { eventKeys } from '../../state/keys';
import { arrivalNotice, mediaAvailable } from '../../state/media';
import { isTyping, spaceOperates } from '../../state/shortcuts';
import { useUI, type SourceMarks } from '../../state/ui';
import { IconButton, tip, Button, hideTip } from '../../ui/core';
import { beginDrag } from '../../ui/dnd';
import { handFocus, layerOpen } from '../../ui/layers';
import { useCanEdit } from '../timeline/access';
import { markedRange, rememberSource, resumeAt, UNMARKED, withIn, withOut } from './sourceMarks';
import { SourceTransport } from './sourceTransport';

const closeSourceMonitor = () => useUI.getState().set({ sourceAsset: null, sourceCue: null });

/** The keys that move a slider: one that has the keyboard keeps them while the monitor is open. */
const SLIDER_KEYS = new Set([
  'arrowleft',
  'arrowright',
  'shift+arrowleft',
  'shift+arrowright',
  'home',
  'end',
]);

/** A position in a file as minutes, seconds and hundredths. */
function sourceClock(seconds: number): string {
  const hundredths = Math.round(seconds * 100);
  return `${Math.floor(hundredths / 6000)}:${((hundredths % 6000) / 100).toFixed(2).padStart(5, '0')}`;
}

/** The whole of a file on the server, or null if it is not to be had. */
const fetched = (loc: MediaLocation): Promise<Blob | null> =>
  (loc.fetch ?? fetch)(loc.url!, { headers: loc.headers })
    .then((res) => (res.ok ? res.blob() : null))
    .catch(() => null);

/** The source monitor for one asset. A different asset gets a monitor of its own (it is keyed). */
export function SourceMonitor({ assetId }: { assetId: string }) {
  const session = useSession();
  const editable = useCanEdit();
  const player = usePlayer();
  const asset = useProject((p) => p.assets[assetId]);
  const fps = useProject((p) => p.settings.fpsNum / p.settings.fpsDen);
  const cue = useUI((s) => (s.sourceCue?.assetId === assetId ? s.sourceCue : null));
  const marks = useUI((s) => s.sourceMarks[assetId]) ?? UNMARKED;
  const [url, setUrl] = useState<string | null>(null);
  // A file that is not here has nothing to load: it is said why, and it is shown once it has come.
  const { shared } = useSessionMeta();
  const away = useSyncExternalStore(
    session.media.subscribe,
    () => !!asset && !mediaAvailable(asset, session.media.get(assetId), shared),
  );
  const arrival = useArriving().get(assetId);
  const offline = useOfflineNotice(asset);
  const [transport] = useState(() => new SourceTransport());
  const length = asset?.duration ?? 0;
  // Where the file goes on from, decided as the monitor opens. A match frame asks for a frame of
  // its own instead.
  const [resume] = useState(() => (cue ? null : resumeAt(marks, length)));
  // One function for the life of the monitor: React detaches and re-attaches a ref that changes.
  // The element is let go when the monitor closes or turns to another file, and where this file
  // had got to is kept for the next look at it. One that never loaded has no place to keep, and
  // one that has left the project is not coming back.
  const attach = useCallback(
    (el: HTMLMediaElement | null) => {
      const shown = transport.element;
      const loaded = !!shown && shown.readyState >= HTMLMediaElement.HAVE_METADATA;
      if (!el && loaded && session.store.get().assets[assetId]) {
        rememberSource(assetId, { at: transport.time });
      }
      transport.attach(el);
    },
    [transport, session, assetId],
  );

  // The asset can leave the project while it is on show, removed here or by someone else. There
  // is then nothing to show, and a monitor left open unseen would go on taking the transport keys.
  const gone = !asset;
  useEffect(() => {
    if (gone) closeSourceMonitor();
  }, [gone]);

  // A player element asks for its file by itself, link and all. So it has the address of one that
  // is on somebody's server only while contact with that server holds, and gets it back after.
  // One from this device stays as it is.
  const { contact, status } = useSessionMeta();
  const known = contact && (status === 'connected' || !session.server?.explicit);
  const reach = known || (url?.startsWith('blob:') ?? false);
  // A browser shows a drawing only by its type. The file on this device has none, and the server
  // hands out a drawing as a file to save and not as a picture, so it is given one here.
  const drawing = !!asset && isVector(asset);
  useEffect(() => {
    let revoke: string | null = null;
    let cancelled = false;
    if (!reach) setUrl(null);
    void session.media
      .resolver((id) => !!session.store.get().assets[id]?.uploaded)(assetId)
      .then(async (loc) => {
        const file = loc?.blob ?? (drawing && loc?.url && reach ? await fetched(loc) : null);
        if (cancelled || !loc) return;
        if (file) {
          revoke = URL.createObjectURL(drawing ? new Blob([file], { type: 'image/svg+xml' }) : file);
          setUrl(revoke);
        } else if (loc.url && reach) setUrl(loc.url);
      });
    return () => {
      cancelled = true;
      if (revoke) URL.revokeObjectURL(revoke);
    };
  }, [assetId, session, reach, away, drawing]);

  useEffect(() => () => transport.dispose(), [transport]);

  // The programme is hidden behind the monitor: it must not go on playing there, unseen.
  useEffect(() => player?.pause(), [player]);

  // A file that is opened again plays on from where it was left.
  useEffect(() => {
    const el = transport.element;
    if (resume === null || !url || !el) return;
    const go = () => {
      el.currentTime = resume;
    };
    if (el.readyState >= HTMLMediaElement.HAVE_METADATA) go();
    else el.addEventListener('loadedmetadata', go, { once: true });
    return () => el.removeEventListener('loadedmetadata', go);
  }, [resume, url, transport]);

  // Match frame: hold the source at the frame that was asked for instead of playing it. The
  // request is used up by that, so opening the same file from the pool later plays it as usual.
  useEffect(() => {
    if (!cue || !url) return;
    const el = transport.element;
    if (!el) return;
    const hold = () => {
      transport.seek(cue.time);
      useUI.getState().set({ sourceCue: null });
    };
    if (el.readyState >= HTMLMediaElement.HAVE_METADATA) hold();
    else el.addEventListener('loadedmetadata', hold, { once: true });
    return () => el.removeEventListener('loadedmetadata', hold);
  }, [cue, url, transport]);

  // A still has no stretch to mark.
  const timed = !!asset && asset.kind !== 'image';
  const range = markedRange(marks, length);
  const changeMarks = (change: (marks: SourceMarks) => Partial<SourceMarks>) => {
    if (timed) rememberSource(assetId, change(useUI.getState().sourceMarks[assetId] ?? UNMARKED));
  };
  const markIn = () => changeMarks((m) => withIn(m, transport.time, length));
  const markOut = () => changeMarks((m) => withOut(m, transport.time, length));
  const clearMarks = () => changeMarks(() => ({ in: null, out: null }));

  // While the monitor is open the transport and marking keys are its own, and comma and period
  // put what is marked on the timeline; the programme keeps every other shortcut. Listening on
  // the document puts this after menus and drags in progress, which take Escape on the window,
  // and before the programme's shortcuts. Under a dialog or any other layer the keys belong to
  // that layer: Space there presses its focused button.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target) || useUI.getState().dialog || layerOpen()) return;
      const keys = eventKeys(e);
      // A control the keyboard is working keeps what is its own, as it does over the programme:
      // Space presses a button that Tab has reached, and the arrow keys move a slider.
      if (keys === 'space' && spaceOperates(e.target)) return;
      if (SLIDER_KEYS.has(keys) && (e.target as Element | null)?.closest?.('[role=slider]')) return;
      const held = e.repeat && !keys.includes('arrow');
      switch (keys) {
        case 'space':
          if (!held) transport.toggle();
          break;
        case 'k':
          transport.pause();
          break;
        case 'l':
          if (!held) transport.shuttle(1);
          break;
        case 'j':
          if (!held) transport.shuttle(-1);
          break;
        case 'i':
          if (!held) markIn();
          break;
        case 'o':
          if (!held) markOut();
          break;
        case 'shift+i':
          transport.seek(range.sourceIn);
          break;
        case 'shift+o':
          transport.seek(range.sourceOut);
          break;
        case 'alt+x':
          clearMarks();
          break;
        case 'comma':
          if (!held) cmd.addFromSource(true);
          break;
        case 'period':
          if (!held) cmd.addFromSource(false);
          break;
        // With Shift the same two keys nudge the selected clips by ten frames. Those are behind the
        // monitor: they do not move unseen while the plain keys are the monitor's.
        case 'shift+comma':
        case 'shift+period':
          break;
        case 'arrowleft':
          transport.step(-1 / fps);
          break;
        case 'arrowright':
          transport.step(1 / fps);
          break;
        case 'shift+arrowleft':
          transport.step(-1);
          break;
        case 'shift+arrowright':
          transport.step(1);
          break;
        case 'home':
          transport.seek(0);
          break;
        case 'end':
          transport.seek(Infinity);
          break;
        case 'escape':
          closeSourceMonitor();
          break;
        default:
          return;
      }
      e.preventDefault();
      e.stopPropagation();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  });

  if (!asset) return null;
  // The file is taken to the timeline by its name: the picture has the player's own controls on
  // it. What goes is what the buttons below would put there, the marked stretch of a timed file.
  const grip = editable ? tip(timed ? 'Drag what is marked to the timeline' : 'Drag to the timeline') : null;

  return (
    <div className="source">
      <div className="source__head">
        <span
          className="source__grip"
          data-live={editable || undefined}
          {...grip}
          onPointerDown={(e) => {
            if (!editable) return;
            hideTip();
            beginDrag(e, { kind: 'asset', assetId, ...(timed ? range : null) }, asset.name);
          }}
        >
          <MonitorPlay size={14} />
          <span className="source__name">{asset.name}</span>
        </span>
        <span className="badge">Source</span>
        <span style={{ flex: 1 }} />
        <IconButton label="Close source monitor" keys="escape" small onClick={closeSourceMonitor}>
          <X />
        </IconButton>
      </div>
      <div className="source__body">
        {!url && away ? (
          <span className="source__away" role="status" aria-live={arrival ? 'off' : undefined}>
            {arrival ? <CloudUpload /> : <CircleAlert />}
            {arrival ? arrivalNotice(arrival, 'this file') : offline}
          </span>
        ) : !url ? (
          <span className="spinner" />
        ) : asset.kind === 'image' ? (
          <img src={url} alt={asset.name} draggable={false} data-drawing={drawing || undefined} />
        ) : asset.kind === 'audio' ? (
          <div className="source__sound">
            <AudioLines />
            <audio ref={attach} src={url} controls autoPlay={!cue} />
          </div>
        ) : (
          <video ref={attach} src={url} controls autoPlay={!cue} playsInline />
        )}
      </div>
      <div className="source__foot">
        {timed && (
          <div className="source__marks">
            <Button size="sm" onClick={markIn} {...tip('Mark in at the current frame', 'i')}>
              Mark in <span className="mono">{sourceClock(range.sourceIn)}</span>
            </Button>
            <Button size="sm" onClick={markOut} {...tip('Mark out at the current frame', 'o')}>
              Mark out <span className="mono">{sourceClock(range.sourceOut)}</span>
            </Button>
            {(range.sourceIn > 0 || range.sourceOut < length) && (
              <IconButton
                label="Clear in and out"
                keys="alt+x"
                small
                onClick={(e) => {
                  // The button goes with the marks it clears: the keyboard carries on at Mark in.
                  const group = e.currentTarget.parentElement;
                  handFocus(e.currentTarget, () => group?.querySelector<HTMLElement>('button'));
                  clearMarks();
                }}
              >
                <Eraser />
              </IconButton>
            )}
          </div>
        )}
        <div className="source__add">
          <Button
            size="sm"
            icon={<CornerDownRight />}
            disabled={!editable}
            onClick={() => cmd.addFromSource(true)}
            {...tip('Ripple-insert at the playhead', 'comma')}
          >
            Insert
          </Button>
          <Button
            size="sm"
            variant="primary"
            icon={<ArrowDownToLine />}
            disabled={!editable}
            onClick={() => cmd.addFromSource(false)}
            {...tip('Add at the playhead, on a free track', 'period')}
          >
            Add to timeline
          </Button>
        </div>
      </div>
    </div>
  );
}
