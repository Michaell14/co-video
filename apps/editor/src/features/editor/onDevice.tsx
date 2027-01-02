/**
 * What the editor says of a project's copy on this device: in the top bar whether what was done is
 * stored, above the panels for as long as it is not, and in place of the panels when there is no
 * copy to show or none any more.
 */
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { TriangleAlert } from 'lucide-react';
import { navigate } from '../../App';
import { daysLeft } from '../../session/bin';
import { useSession, useSessionMeta } from '../../session/hooks';
import { registry } from '../../session/registry';
import { isShown, isUnkept } from '../../session/session';
import { cmd } from '../../state/commands';
import { Button, toast } from '../../ui/core';
import { timeAgo } from '../home/timeAgo';
import { kept as theirs } from './connection';

/** What the top bar says of a project that only this device has. */
export function useOnDevice(): { state: 'saved' | 'saving' | 'failed'; label: string; tip: string } {
  const { media } = useSession();
  const { kept, noRoom, leftDevice } = useSessionMeta();
  useSyncExternalStore(media.subscribe, media.getVersion);
  const saving = media.savingProgress();
  if (kept === 'failed' || leftDevice)
    return {
      state: 'failed',
      label: 'Not saved on this device',
      tip: leftDevice
        ? 'This project was deleted from this device.'
        : noRoom
          ? 'There is no room left on this device.'
          : 'The browser does not take your changes.',
    };
  if (saving) {
    const { files, share } = saving;
    return {
      state: 'saving',
      label: `Saving ${files} ${files === 1 ? 'file' : 'files'}…${share === null ? '' : ` ${Math.floor(share * 100)}%`}`,
      tip: 'Your media is being copied to this device. You can go on editing, but keep this page open.',
    };
  }
  if (media.unkept)
    return {
      state: 'failed',
      label: `${media.unkept} ${media.unkept === 1 ? 'file' : 'files'} not saved on this device`,
      tip: `Your edit is saved, but some media could not be. The library marks the files. Keep this page open${media.savesLater ? ': it is tried again now and then' : ', or import another copy of them'}.`,
    };
  if (kept === 'saving')
    return { state: 'saving', label: 'Saving…', tip: 'Your changes are being saved on this device.' };
  return { state: 'saved', label: 'Saved on this device', tip: 'Saved on this device' };
}

/** Changes that are stored nowhere: said for as long as that is so, and that it is over. */
export function UnkeptNotice() {
  const session = useSession();
  const meta = useSessionMeta();
  const server = session.serverName.short;
  const mine = theirs(meta.role);
  // A shared project has two places to be kept in, and either will do.
  const orThere = meta.shared ? ` or ${server} has them` : '';
  return (
    <p className="callout callout--warn work__notice" role="alert">
      <TriangleAlert />
      <span>
        {meta.leftDevice
          ? meta.notSaving === null
            ? `This project was deleted from this device, and its server is out of reach. Keep this page open until it is connected again, or your ${mine} are lost.`
            : `This project was deleted from this device, and your ${mine} are not being saved to ${server} either. Keep this page open, or they are lost.`
          : meta.noRoom
            ? `There is no room left on this device, so your ${mine} are not saved. Free some space and keep this page open: they are saved as soon as there is room${orThere}.`
            : `Your ${mine} cannot be saved on this device at the moment. Keep this page open: they are saved as soon as it works again${orThere}.`}
      </span>
      {session.canEdit && (
        <Button size="sm" onClick={() => cmd.saveProjectFile()}>
          Save project file
        </Button>
      )}
    </p>
  );
}

/** Whether `UnkeptNotice` is due. Tells the person when what it was about is over. */
export function useUnkept(): boolean {
  const meta = useSessionMeta();
  const unkept = isUnkept(meta);
  /** The notice was up, and nothing has been said yet of its end. */
  const owed = useRef(false);
  useEffect(() => {
    if (unkept) owed.current = true;
    // The device takes it again and has not got it yet: a slow one is a while at “Saving…”.
    if (!owed.current || unkept || meta.kept === 'saving') return;
    owed.current = false;
    if (meta.kept === 'saved' && !meta.leftDevice && isShown(meta))
      toast(`Your ${theirs(meta.role)} are saved on this device again.`, 'success');
  }, [unkept, meta.kept]); // eslint-disable-line react-hooks/exhaustive-deps
  return unkept;
}

/** What this device has of the project could not be had: see `SessionMeta.unread`. */
export function Unread() {
  const session = useSession();
  const { unread } = useSessionMeta();
  const empty = unread === 'empty';
  return (
    <div className="splash" role="alert">
      <div className="splash__title">
        {empty
          ? 'Nothing of this project is stored on this device'
          : 'This project could not be read from this device'}
      </div>
      <p className="splash__text">
        {empty
          ? 'It is on your list of projects, but the browser has nothing of it. This happens when the data of this site is cleared. If you saved a project file, you can open it from the projects page.'
          : 'The browser has it, but did not hand it over. Nothing of it was changed. Closing other tabs of Tandem can help.'}
      </p>
      {!empty && (
        <div className="splash__label">
          <span className="spinner" />
          Still trying
        </div>
      )}
      <div className="splash__actions">
        <Button variant="primary" onClick={() => session.onReload()}>
          Try again
        </Button>
        <Button onClick={() => navigate(null)}>Back to projects</Button>
      </div>
    </div>
  );
}

/**
 * The project was deleted, in another tab or before it was opened by its address. In the bin all of it
 * is still there. Else this tab has the last copy: see `SessionMeta.offDevice`.
 */
export function OffDevice() {
  const session = useSession();
  const { media, store } = session;
  const { kept } = useSessionMeta();
  useSyncExternalStore(media.subscribe, media.getVersion);
  const binned = useSyncExternalStore(registry.subscribe, () => registry.binned(session.id));
  if (binned) {
    const days = daysLeft(binned, Date.now());
    const only = kept === 'failed' || media.unkept > 0;
    return (
      <div className="splash" role="alert">
        <div className="splash__title">This project is in “Deleted projects”</div>
        <p className="splash__text">
          {`You deleted it ${timeAgo(binned.binnedAt!)}. It can be brought back for ${days === 1 ? 'another day' : `another ${days} days`}.`}
          {only &&
            ' What you did last could not be saved on this device: only this tab has it, until you leave.'}
        </p>
        <div className="splash__actions">
          <Button variant="primary" onClick={() => session.keepOnDevice()}>
            Bring back
          </Button>
          {only && <Button onClick={() => cmd.saveProjectFile()}>Save project file</Button>}
          <Button onClick={() => navigate(null)}>Back to projects</Button>
        </div>
      </div>
    );
  }
  // A project that was shared until just now had left its files to the server.
  const isWhole = Object.keys(store.root().assets).every((id) => media.get(id).local);
  return (
    <div className="splash" role="alert">
      <div className="splash__title">This project was deleted from this device</div>
      <p className="splash__text">
        {`You deleted it in another tab. This tab still has ${isWhole ? 'all of it' : 'it, but not all of its media'}, until you leave.`}
      </p>
      <div className="splash__actions">
        <Button variant="primary" onClick={() => session.keepOnDevice()}>
          Keep it
        </Button>
        <Button onClick={() => cmd.saveProjectFile()}>Save project file</Button>
        <Button onClick={() => navigate(null)}>Back to projects</Button>
      </div>
    </div>
  );
}
