import { CircleAlert, CloudUpload, FileWarning } from 'lucide-react';
import { useEffect, useState } from 'react';
import { type Asset } from '@tandem/core';
import { usePlayer, useSession, useSessionMeta } from '../../session/hooks';
import { mediaAvailable } from '../../state/media';
import { cx } from '../../ui/core';
import {
  PARTIAL_NOTICE,
  pictureGapsAt,
  pictureNotice,
  pictureWithin,
  type PictureGaps,
  type PictureFault,
} from './mediaNotice';

/** What is wrong with a file itself, and not with where it is. */
const FILE_FAULTS: readonly PictureFault[] = ['undecodable', 'damaged', 'cut'];
/** What is said in a sentence whose end is not to be cut off. */
const SENTENCES: readonly PictureFault[] = ['unreadable', 'damaged', 'cut'];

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
 * not rendered with.
 */
export function MediaNotice() {
  const session = useSession();
  const player = usePlayer();
  const { shared } = useSessionMeta();
  const [{ missing, partial }, setGaps] = useState<PictureGaps>({ missing: null, partial: false });

  useEffect(() => {
    if (!player) return;
    const faultOf = (asset: Asset, at: number): PictureFault | null => {
      const held = session.media.get(asset.id);
      if (!mediaAvailable(asset, held, shared))
        return session.arriving.get().get(asset.id) ?? (held.unreadable ? 'unreadable' : 'offline');
      if (session.thumbs.fault(asset.id)?.picture) return 'undecodable';
      const loss = asset.kind === 'video' ? session.thumbs.pictures.at(asset, at) : null;
      return loss && (loss.cut ? 'cut' : 'damaged');
    };
    const look = () => {
      const now = pictureGapsAt(session.store.get(), Math.floor(player.getFrame()), faultOf);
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
  }, [session, player, shared]);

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
