import { History, RotateCcw, Trash2, UserRound } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { canEdit, initials, USER_COLORS, type VersionInfo } from '@tandem/core';

import { isHosted } from '../../session/api';
import { useServerName, useSession, useSessionMeta } from '../../session/hooks';
import { typedName } from '../../session/registry';
import { cannotReach, whyFailed } from '../../session/serverName';
import { projectOfVersion } from '../../session/whole';
import { refuseEdit } from '../../state/access';
import { confirm } from '../../ui/confirm';
import { Button, Dialog, TextField, toast } from '../../ui/core';
import { handFocus } from '../../ui/layers';
import './collab.css';

/** When a version was saved: the day, and the time to the minute. */
const savedAt = (time: number): string =>
  new Date(time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function VersionsDialog({ onClose }: { onClose: () => void }) {
  const session = useSession();
  const meta = useSessionMeta();
  const [versions, setVersions] = useState<VersionInfo[] | null>(null);
  // Why there is no list. An empty one says that nothing was ever saved, which is another matter.
  const [trouble, setTrouble] = useState<string | null>(null);
  const [name, setName] = useState('');
  // One thing at a time: a version is being saved, or the one with this id is being restored
  // or deleted.
  const [saving, setSaving] = useState(false);
  const [restoring, setRestoring] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const nameRow = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const { token, server } = session;
  const where = useServerName();

  const load = () => {
    if (!token || !server || !meta.shared) return;
    server.versions(session.id, token).then(
      (all) => {
        setVersions(all);
        setTrouble(null);
      },
      (err) => setTrouble(whyFailed(err, where, 'Could not load the versions')),
    );
  };
  // Asked for again as soon as the server is back.
  const connected = meta.status === 'connected';
  useEffect(load, [token, server, meta.shared, session.id, connected]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    // Enter in the name field asks as the button does, and has no button to be refused by.
    if (!token || !server || saving || restoring !== null || deleting !== null) return;
    setSaving(true);
    try {
      await server.saveVersion(
        session.id,
        token,
        name.trim() || `Version ${savedAt(Date.now())}`,
        meta.user.name,
      );
      setName('');
      load();
      toast('Version saved', 'success');
    } catch (err) {
      toast(whyFailed(err, where, 'Could not save version'), 'error');
    } finally {
      setSaving(false);
    }
  };

  const restore = async (v: VersionInfo) => {
    if (!token || !server) return;
    const go = await confirm({
      title: `Restore “${v.name}”?`,
      message: 'The current state of the project is replaced for everyone in it. You can undo it.',
      confirmLabel: 'Restore version',
    });
    if (!go) return;
    setRestoring(v.id);
    try {
      const data = await server.versionData(session.id, token, v.id);
      // The question stood and the version was fetched: the project may no longer take edits
      // from this person, and then nothing was restored.
      if (!session.canEdit) {
        refuseEdit(session.getMeta(), 'error');
        return;
      }
      // All of the version takes the place of all of the project, whichever timeline is open.
      session.replaceProject(projectOfVersion(data));
      toast(`Restored “${v.name}”`, 'success');
      onClose();
    } catch (err) {
      toast(whyFailed(err, where, 'Could not restore version'), 'error');
    } finally {
      setRestoring(null);
    }
  };

  const remove = async (v: VersionInfo, pressed: HTMLElement) => {
    if (!token || !server) return;
    const go = await confirm({
      title: `Delete “${v.name}”?`,
      message:
        'The version is deleted for everyone in the project and cannot be brought back. The project as it is now does not change. Media that only this version still referred to leaves ' +
        `${where.short} some time later.`,
      confirmLabel: 'Delete version',
      danger: true,
    });
    if (!go) return;
    // The row goes with its version. The keyboard moves on to the row that takes its place, or to
    // the last one, or to the name field of a list that has none left.
    const buttons = (): HTMLElement[] =>
      Array.from(list.current?.querySelectorAll<HTMLElement>('.version__delete') ?? []);
    const at = buttons().indexOf(pressed);
    handFocus(pressed, () => {
      const left = buttons();
      return left[Math.min(at, left.length - 1)] ?? nameRow.current?.querySelector('input');
    });
    setDeleting(v.id);
    try {
      await server.deleteVersion(session.id, token, v.id);
      setVersions((all) => all?.filter((other) => other.id !== v.id) ?? null);
      toast(`Deleted “${v.name}”`, 'success');
    } catch (err) {
      toast(whyFailed(err, where, 'Could not delete version'), 'error');
    } finally {
      setDeleting(null);
    }
  };

  return (
    <Dialog title="Version history" onClose={onClose} icon={<History size={16} />}>
      {!meta.shared ? (
        <div className="share__state">
          <History />
          <b>Versions live on {where.full}</b>
          <p>
            {isHosted() ? 'Share' : 'Publish'} this project to get named versions and automatic snapshots.
            Meanwhile, “Save project file” in the menu makes a portable backup.
          </p>
        </div>
      ) : (
        <div className="vstack" style={{ gap: 12 }}>
          {session.canEdit && (
            <div className="hstack" ref={nameRow}>
              <TextField
                value={name}
                onChange={setName}
                placeholder="Name this version (e.g. Rough cut v2)"
                style={{ flex: 1, height: 28 }}
                ariaLabel="Version name"
                onEnter={() => void save()}
              />
              <Button
                variant="primary"
                busy={saving}
                disabled={restoring !== null || deleting !== null}
                onClick={() => void save()}
              >
                Save version
              </Button>
            </div>
          )}
          <div className="versions" ref={list}>
            {versions === null && trouble ? (
              <div className="versions__note" role="status">
                {trouble}
                {trouble === cannotReach(where) && ' The versions are kept there.'}
              </div>
            ) : versions === null ? (
              <div className="versions__note">
                <span className="spinner" /> Loading
              </div>
            ) : versions.length === 0 ? (
              <div className="versions__note">
                No versions yet. Snapshots are also taken automatically while people are editing.
              </div>
            ) : (
              versions.map((v) => (
                <div key={v.id} className="version">
                  <div className="grow">
                    <b>{v.name}</b>
                    <span>
                      {savedAt(v.createdAt)} {v.author && `· ${v.author}`}
                    </span>
                  </div>
                  {v.auto && <span className="badge">Auto</span>}
                  {session.canEdit && (
                    <Button
                      size="sm"
                      icon={<RotateCcw />}
                      busy={restoring === v.id}
                      disabled={saving || deleting !== null || (restoring !== null && restoring !== v.id)}
                      onClick={() => void restore(v)}
                    >
                      Restore
                    </Button>
                  )}
                  {session.canEdit && (
                    <Button
                      className="version__delete"
                      size="sm"
                      variant="ghost"
                      icon={<Trash2 />}
                      aria-label={`Delete “${v.name}”`}
                      busy={deleting === v.id}
                      disabled={saving || restoring !== null || (deleting !== null && deleting !== v.id)}
                      onClick={(e) => void remove(v, e.currentTarget)}
                    >
                      Delete
                    </Button>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </Dialog>
  );
}

export function ProfileDialog({ onClose }: { onClose: () => void }) {
  const session = useSession();
  const meta = useSessionMeta();
  // A name that was made up for them stands in the field as an example, and goes as they type.
  const [name, setName] = useState(() => typedName() ?? '');
  const [color, setColor] = useState(meta.user.color);
  const save = (): void => {
    session.renameUser(name, color);
    onClose();
  };
  return (
    <Dialog
      title="Your profile"
      onClose={onClose}
      icon={<UserRound size={16} />}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={save}>
            Save
          </Button>
        </>
      }
    >
      <div className="vstack" style={{ gap: 14 }}>
        <div className="hstack" style={{ gap: 12 }}>
          <span className="avatar avatar--lg" style={{ background: color }}>
            {initials(name.trim() || meta.user.name)}
          </span>
          <TextField
            value={name}
            onChange={setName}
            placeholder={meta.user.name}
            onEnter={save}
            autoFocus
            ariaLabel="Display name"
            style={{ flex: 1, height: 32 }}
          />
        </div>
        <div className="swatches">
          {USER_COLORS.map((c) => (
            <button
              key={c}
              aria-label={`Colour ${c}`}
              aria-pressed={c === color}
              onClick={() => setColor(c)}
              className="swatch-btn"
              style={{ background: c }}
            />
          ))}
        </div>
        <p className="form__hint" style={{ margin: 0 }}>
          This is how collaborators see your cursor, playhead and comments. It is stored in this browser only
          — there are no accounts.
        </p>
      </div>
    </Dialog>
  );
}
