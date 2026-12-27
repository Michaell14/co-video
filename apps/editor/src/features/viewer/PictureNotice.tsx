import { CircleAlert, CloudUpload, FileWarning } from 'lucide-react';
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { Asset } from '@tandem/core';
import type { Player } from '@tandem/engine';
import { useSession, useSessionMeta } from '../../session/hooks';
import { mediaAvailable } from '../../state/media';
import { Button, cx } from '../../ui/core';
import {
  PARTIAL_NOTICE,
  pictureGapsAt,
  pictureNotice,
  pictureWithin,
  type PictureGaps,
  type PictureFault,
} from './mediaNotice';

/** How long the graphics context may stay lost before the banner offers a way out. */
const CONTEXT_PATIENCE_MS = 10_000;

/**
 * Says so while the browser has taken the graphics context away. The canvas keeps its last frame
 * meanwhile, so without this the viewer would simply look frozen.
 */
export function ContextLost({ player }: { player: Player }) {
  const lost = useSyncExternalStore(player.subscribe, () => player.contextLost);
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    if (!lost) return;
    const timer = setTimeout(() => setStuck(true), CONTEXT_PATIENCE_MS);
    return () => {
      clearTimeout(timer);
      setStuck(false);
    };
  }, [lost]);
  if (!lost) return null;
  return (
    <div className="viewer__lost" role="status">
      <span className="spinner" />
      {stuck
        ? 'The graphics context was lost and has not come back yet.'
        : 'The graphics context was lost. Waiting for the browser to restore it…'}
      {stuck && (
        <Button size="sm" onClick={() => location.reload()}>
          Reload
        </Button>
      )}
    </div>
  );
}

/** What is wrong with a file itself, and not with where it is. */
const FILE_FAULTS: readonly PictureFault[] = ['undecodable', 'damaged', 'cut'];
/** What is said in a sentence whose end is not to be cut off. */
const SENTENCES: readonly PictureFault[] = ['part', 'unreadable', 'damaged', 'cut'];

/** How often the picture under a running playhead is asked about, in times a second. */
const NOTICE_HZ = 8;

/**
 * One line over the picture that says why it is black, when it is black because the file of the
 * clip under the playhead is nowhere to be had or cannot be decoded here, or why it stands still,
 * when the file is damaged there or ends too early: the timeline marks such clips, and without this
 * the viewer would show nothing and say nothing. A file that is still on
 * its way counts as neither. When there are more compound clips on the frame than are drawn it says
 * that in its place, because nothing else does and no file mends it. The line is not in the way of
 * the pointer, and it is drawn again only when what it says changes: the playhead is listened to,
 * not rendered with. With `file` it is of the file the player shows, that of the source monitor.
 */
export function MediaNotice({ player, file = false }: { player: Player | null; file?: boolean }) {
  const session = useSession();
  const { shared } = useSessionMeta();
  const [{ missing, partial }, setGaps] = useState<PictureGaps>({ missing: null, partial: false });

  useEffect(() => {
    if (!player) return;
    const faultOf = (asset: Asset, at: number): PictureFault | null => {
      const held = session.media.get(asset.id);
      if (!mediaAvailable(asset, held, shared))
        return (
          session.arriving.get().get(asset.id) ??
          (held.unreadable ? 'unreadable' : asset.partUnread && !asset.uploaded ? 'part' : 'offline')
        );
      if (session.thumbs.fault(asset.id)?.picture) return 'undecodable';
      const loss = asset.kind === 'video' ? session.thumbs.pictures.at(asset, at) : null;
      return loss && (loss.cut ? 'cut' : 'damaged');
    };
    const look = () => {
      const project = file ? player.getProject() : session.store.get();
      const now = pictureGapsAt(project, Math.floor(player.getFrame()), faultOf);
      setGaps((before) =>
        before.partial === now.partial &&
        before.missing?.name === now.missing?.name &&
        before.missing?.why === now.missing?.why &&
        before.missing?.within === now.missing?.within
          ? before
          : now,
      );
    };
    let looked = 0;
    const onFrame = () => {
      const now = performance.now();
      if (player.getState().playing && now - looked < 1000 / NOTICE_HZ) return;
      looked = now;
      look();
    };
    look();
    // The frame a stop leaves the playhead on is looked at when the player says it has stopped.
    const offs = [
      player.onFrame(onFrame),
      player.subscribe(look),
      session.store.subscribe(look),
      session.media.subscribe(look),
      session.arriving.subscribe(look),
      session.thumbs.subscribeFaults(look),
    ];
    return () => offs.forEach((off) => off());
  }, [session, player, file, shared]);

  if (partial)
    return (
      <div className="viewer__media viewer__media--long" role="status">
        <CircleAlert />
        <span>{PARTIAL_NOTICE}</span>
      </div>
    );
  if (!missing) return null;
  if (typeof missing.why === 'object')
    return (
      // How far it has got is there to be seen, and is not read out with every percent.
      <div className="viewer__media viewer__media--long" role="status" aria-live="off">
        <CloudUpload />
        <span>{pictureNotice(missing)}</span>
      </div>
    );
  return (
    <div
      className={cx('viewer__media', SENTENCES.includes(missing.why) && 'viewer__media--long')}
      role="status"
    >
      {FILE_FAULTS.includes(missing.why) ? <FileWarning /> : <CircleAlert />}
      <span>{pictureNotice(missing)}</span>
      {missing.within && <span className="viewer__media-in">{pictureWithin(missing)}</span>}
    </div>
  );
}
