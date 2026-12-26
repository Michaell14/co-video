import {
  BookOpen,
  Camera,
  Download,
  FileDown,
  FileUp,
  FolderInput,
  History,
  Keyboard,
  ListOrdered,
  LogOut,
  Menu,
  MessageSquare,
  Palette,
  Redo2,
  Replace,
  Scissors,
  Search,
  Settings2,
  Share2,
  SlidersHorizontal,
  SquarePen,
  Subtitles,
  Trash2,
  Undo2,
} from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { canEdit, describeSettings, initials, type Role } from '@tandem/core';
import { Logo, navigate } from '../../App';
import {
  useComments,
  usePeers,
  useProject,
  useServerName,
  useSession,
  useSessionMeta,
  useUndoState,
} from '../../session/hooks';
import { isHosted } from '../../session/api';
import { isOverInternet, ownServer } from '../../session/ownServer';
import { registry } from '../../session/registry';
import { atStart, type ServerName } from '../../session/serverName';
import { isUnkept } from '../../session/session';
import { NEEDS_NEWER_VERSION } from '../../session/sync';
import { NEWER_NOTICE } from '../../state/access';
import { cmd } from '../../state/commands';
import { onlyCompound } from '../../state/sequences';
import { COMMANDS } from '../../state/shortcuts';
import { useUI } from '../../state/ui';
import { Button, IconButton, MenuButton, Segmented, tip, type MenuEntry } from '../../ui/core';
import { usingKeyboard } from '../../ui/layers';
import { inside, openedBy } from '../collab/place';
import { openGuide } from '../guide/state';
import { askToDeleteForEveryone, ownsProject } from '../home/deletion';
import { useLasting } from '../share/useLasting';
import { useOnDevice } from './onDevice';

/** What a person in the project may do, as the Share dialog words the access a link gives. */
const ACCESS: Record<Role, string> = {
  owner: 'owner',
  editor: 'can edit',
  commenter: 'can comment',
  viewer: 'can view',
};

/**
 * A menu entry for a command of the catalogue: it carries the name and the key the shortcut sheet
 * and the palette show for it.
 */
function command(id: string, more: { disabled?: boolean } = {}): MenuEntry {
  const c = COMMANDS.find((entry) => entry.id === id);
  return c && { label: c.title, keys: c.keys?.[0], onSelect: c.run, ...more };
}

/** What the top bar says while the computer that a project is on is out of reach. `stopped`: it is this one. */
const awayLabel = (stopped: boolean, edits: boolean): string =>
  stopped ? 'Not shared right now' : edits ? 'Not connected: changes kept here' : 'Not connected';

const awayTip = (stopped: boolean, edits: boolean, { full }: ServerName): string =>
  stopped
    ? 'Sharing is not running, and your friends cannot reach this project. Open Share to start it again.'
    : `${atStart(full)} is not reachable. ${
        edits
          ? 'Your changes are kept in this browser and sent when you are connected again.'
          : 'You see the project as it was when you were last connected.'
      }`;

export function TopBar() {
  const session = useSession();
  const meta = useSessionMeta();
  const server = useServerName();
  const settings = useProject((p) => p.settings);
  const { canUndo, canRedo } = useUndoState();
  const workspace = useUI((s) => s.workspace);
  const commentsOpen = useUI((s) => s.commentsOpen);
  const attributes = useUI((s) => s.attributes);
  const markersFollow = useUI((s) => s.markersFollow);
  const selection = useUI((s) => s.selection);
  const selected = selection.length > 0;
  const compound = useProject((p) => onlyCompound(p, selection) !== null);
  const isInside = useUI((s) => s.seqPath.length > 0);
  const set = useUI((s) => s.set);
  const comments = useComments();
  const open = comments.filter((c) => !c.resolved).length;
  const [name, setName] = useState(settings.name);
  // Escape leaves the name field by blurring it, and that blur must not store what was typed.
  const abandonName = useRef(false);
  const share = useRef<HTMLButtonElement>(null);
  // Whoever holds the owner's link to a project that is on a server: what the project's card on
  // the home screen goes by, which is where the deleting is asked about and done.
  const ownersLink = useSyncExternalStore(registry.subscribe, () => {
    const entry = registry.get(session.id);
    return !!entry && ownsProject(entry);
  });
  const owned = meta.shared && ownersLink;

  // Sharing a project opens it afresh, with the Share dialog up: the button that a dialog hands the
  // keyboard back to went with the old top bar, so the new one takes it to its own.
  const sharing = useUI((s) => s.dialog === 'share');
  const wasSharing = useRef(false);
  useEffect(() => {
    if (wasSharing.current && !sharing && usingKeyboard()) {
      // Only from where the dialog left it: the keyboard may have gone elsewhere by now.
      const active = document.activeElement;
      if (!active || active === document.body) share.current?.focus();
    }
    wasSharing.current = sharing;
  }, [sharing]);

  useEffect(() => {
    setName(settings.name);
    document.title = `${settings.name} — Tandem`;
  }, [settings.name]);

  // A project whose link the server refused runs as a local one, and one the server has stopped
  // taking changes for still looks connected: both are said first, because in both the work that
  // seems to be shared is not. A server that answers and has no place for the project is not the
  // device being offline: that is said in the words of the notice the session gave when it began.
  // Someone whose own access would let them edit can be kept from it by the project alone, on this
  // device as on the server.
  const outdated = meta.newer && canEdit(meta.role);
  // The project is on somebody's computer, and that is out of reach: a matter of its own, which the
  // Share dialog has the way out of.
  const away = isHosted() && meta.shared && meta.away !== null && meta.notSaving === null;
  // Work that is stored nowhere is not on its way to the others either: what this device says of it
  // comes before what the connection does, which would promise that it is kept here meanwhile.
  const shared = meta.shared && !isUnkept(meta);
  const status = !shared
    ? meta.refusedLink !== null
      ? 'refused'
      : outdated
        ? 'readonly'
        : 'local'
    : away
      ? 'away'
      : meta.notSaving !== null
        ? 'unsaved'
        : !session.canEdit
          ? 'readonly'
          : meta.busy && meta.status !== 'connected'
            ? 'waiting'
            : meta.status;
  // Edits reach the others at once, media only when its upload is through: say which it is.
  const media = useUploads();
  const uploads = status === 'connected' ? media : 'done';
  const device = useOnDevice();
  // A build that does not read the project as it is written is not only kept from saving to it: it
  // is sent nothing of it either, and waiting changes nothing. The sentence itself is the tooltip.
  const unsavedLabel =
    meta.notSaving === NEEDS_NEWER_VERSION
      ? 'Needs a newer version of Tandem'
      : `Not saving to ${server.short}`;
  // Sharing is known not to run only on this very computer. One that is reached over the internet
  // can have another address since, and is out of reach from here alone.
  const stopped = session.whereabouts?.whose === 'mine' && !isOverInternet(ownServer.get());
  const statusLabel =
    status === 'local'
      ? device.label
      : status === 'away'
        ? awayLabel(stopped, canEdit(meta.role))
        : status === 'refused'
          ? 'Not syncing: link refused'
          : status === 'unsaved'
            ? unsavedLabel
            : status === 'readonly'
              ? outdated
                ? 'Newer version: view only'
                : meta.role === 'commenter'
                  ? 'Comment-only access'
                  : 'View-only access'
              : status === 'connected'
                ? uploads === 'stopped'
                  ? 'Media not uploaded'
                  : uploads === 'running'
                    ? 'Uploading media…'
                    : 'All changes synced'
                : status === 'waiting'
                  ? `Waiting for ${server.short} — changes will sync`
                  : status === 'connecting'
                    ? 'Reconnecting…'
                    : isHosted()
                      ? 'Connecting…'
                      : 'Offline — changes will sync';
  const statusTip =
    status === 'refused'
      ? `${atStart(server.short)} did not accept this project’s link. Open Share to try it again.`
      : status === 'away'
        ? awayTip(stopped, canEdit(meta.role), server)
        : status === 'readonly' && outdated
          ? NEWER_NOTICE
          : status === 'unsaved'
            ? (meta.notSaving ?? statusLabel)
            : status === 'waiting'
              ? `${atStart(server.full)} is busy: it answers, but has not let this project in yet. Your edits are kept on this device and sync as soon as it does.`
              : uploads === 'stopped'
                ? `Your edits are synced, but some media has not reached ${server.short}. The media pool marks the files; click a mark to try again.`
                : uploads === 'running'
                  ? 'Your edits are synced. Collaborators see the media as soon as its upload is through.'
                  : status === 'local'
                    ? device.tip
                    : statusLabel;

  return (
    <header className="topbar">
      <div className="topbar__left">
        <button
          className="topbar__home"
          onClick={() => navigate(null)}
          {...tip('All projects')}
          aria-label="All projects"
        >
          <Logo size={22} />
        </button>
        <MenuButton
          className="icon-btn"
          label="Menu"
          items={[
            { heading: 'File' },
            {
              label: 'Import media…',
              icon: <FolderInput />,
              keys: 'mod+i',
              onSelect: () => void cmd.importMedia(),
            },
            {
              label: 'Export…',
              icon: <Download />,
              keys: 'mod+e',
              onSelect: () => set({ dialog: 'export' }),
            },
            {
              label: 'Export frame as PNG',
              icon: <Camera />,
              keys: 'mod+shift+e',
              onSelect: () => void cmd.captureStill(),
            },
            { label: 'Export captions (.srt)', icon: <Subtitles />, onSelect: () => cmd.exportSubtitles() },
            { label: 'Export edit list (.edl)', icon: <ListOrdered />, onSelect: () => cmd.exportEdl() },
            'separator',
            {
              label: 'Save project file',
              icon: <FileDown />,
              keys: 'mod+s',
              onSelect: () => cmd.saveProjectFile(),
            },
            {
              label: 'Open project file…',
              icon: <FileUp />,
              keys: 'mod+o',
              onSelect: () => void cmd.openProjectFile(),
            },
            {
              label: 'Replace with project file…',
              icon: <Replace />,
              disabled: !session.canEdit,
              onSelect: () => void cmd.replaceWithProjectFile(),
            },
            { label: 'Version history…', icon: <History />, onSelect: () => set({ dialog: 'versions' }) },
            'separator',
            { label: 'Project settings…', icon: <Settings2 />, onSelect: () => set({ dialog: 'project' }) },
            { label: 'Guide', icon: <BookOpen />, onSelect: () => openGuide() },
            {
              label: 'Keyboard shortcuts',
              icon: <Keyboard />,
              keys: 'shift+slash',
              onSelect: () => set({ dialog: 'shortcuts' }),
            },
            {
              label: 'Command palette',
              icon: <Search />,
              keys: 'mod+k',
              onSelect: () => set({ dialog: 'palette' }),
            },
            'separator',
            { label: 'Back to projects', icon: <LogOut />, onSelect: () => navigate(null) },
            // The same question the project's card asks, and asked by that card: the project is
            // left first (see `askToDeleteForEveryone`).
            owned && {
              label: 'Delete for everyone…',
              icon: <Trash2 />,
              danger: true,
              onSelect: () => {
                askToDeleteForEveryone(session.id);
                navigate(null);
              },
            },
          ]}
        >
          <Menu />
        </MenuButton>
        <input
          className="topbar__name"
          value={name}
          aria-label="Project name"
          spellCheck={false}
          readOnly={!session.canEdit}
          onMouseDown={(e) => {
            // The press that enters the field selects the whole name, as Tab does; presses after it
            // place the caret.
            if (document.activeElement === e.currentTarget) return;
            e.preventDefault();
            e.currentTarget.focus();
            e.currentTarget.select();
          }}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => {
            const next = name.trim();
            if (!abandonName.current && next && next !== settings.name) cmd.renameProject(next);
            else setName(settings.name);
            abandonName.current = false;
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') abandonName.current = true;
            if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur();
            e.stopPropagation();
          }}
        />
        <button
          className="topbar__meta mono"
          onClick={() => set({ dialog: 'project' })}
          {...tip('Project settings')}
        >
          {describeSettings(settings)}
          {settings.colorMode !== 'sdr' && (
            <span className="badge badge--amber" style={{ marginLeft: 6 }}>
              HDR
            </span>
          )}
        </button>
        <div className="topbar__sep" />
        <IconButton
          label="Undo"
          keys="mod+z"
          disabled={!canUndo || !session.canEdit}
          onClick={() => cmd.undo()}
        >
          <Undo2 />
        </IconButton>
        <IconButton
          label="Redo"
          keys="mod+shift+z"
          disabled={!canRedo || !session.canEdit}
          onClick={() => cmd.redo()}
        >
          <Redo2 />
        </IconButton>
        {/* The commands of the keyboard that have no button anywhere: selecting, marking and
            trimming from the playhead, and pasting a part of what was copied. */}
        <MenuButton
          className="icon-btn"
          label="Edit commands"
          items={[
            { heading: 'Select' },
            command('select-under'),
            command('select-next'),
            command('select-prev'),
            { heading: 'Paste' },
            command('paste-grade', { disabled: !attributes?.look }),
            command('paste-effects', { disabled: !attributes?.look }),
            command('paste-transform', { disabled: !attributes?.look }),
            command('paste-sound', { disabled: !attributes?.sound }),
            { heading: 'Mark' },
            command('mark-clip'),
            command('go-in'),
            command('go-out'),
            {
              label: 'Comments and markers follow ripple edits',
              checked: markersFollow,
              onSelect: () => cmd.toggleMarkersFollow(),
            },
            { heading: 'Trim' },
            command('trim-edge-left'),
            command('trim-edge-right'),
            command('extend-edit'),
            command('default-transition'),
            { heading: 'Compound clip' },
            command('make-compound', { disabled: !selected }),
            command('open-compound', { disabled: !compound }),
            command('back-to-parent', { disabled: !isInside }),
            command('make-independent', { disabled: !compound }),
            command('take-apart', { disabled: !compound }),
          ]}
        >
          <SquarePen />
        </MenuButton>
      </div>

      <div className="topbar__center">
        <Segmented
          ariaLabel="Workspace"
          value={workspace}
          onChange={(v) => set({ workspace: v })}
          options={[
            { value: 'edit', label: 'Edit', icon: <Scissors />, tip: 'Edit workspace', keys: 'shift+1' },
            { value: 'color', label: 'Colour', icon: <Palette />, tip: 'Colour workspace', keys: 'shift+2' },
            {
              value: 'audio',
              label: 'Audio',
              icon: <SlidersHorizontal />,
              tip: 'Audio workspace',
              keys: 'shift+3',
            },
          ]}
        />
      </div>

      <div className="topbar__right">
        {status === 'refused' || status === 'away' ? (
          <button
            className="conn"
            data-status={status}
            onClick={() => set({ dialog: 'share' })}
            {...tip(statusTip)}
          >
            <i />
            <span>{statusLabel}</span>
          </button>
        ) : (
          <div
            className="conn"
            data-status={status}
            data-uploads={uploads}
            data-device={status === 'local' ? device.state : undefined}
            {...tip(statusTip)}
          >
            <i />
            <span>{statusLabel}</span>
          </div>
        )}
        <AwayNews away={away} said={statusTip} quiet={sharing} />
        <Presence />
        <IconButton
          label="Comments"
          keys="shift+c"
          active={commentsOpen}
          onClick={() => set({ commentsOpen: !commentsOpen })}
        >
          <MessageSquare />
          {open > 0 && <span className="dot-count">{open > 9 ? '9+' : open}</span>}
        </IconButton>
        <Button ref={share} icon={<Share2 />} onClick={() => set({ dialog: 'share' })}>
          Share
        </Button>
        <Button variant="primary" icon={<Download />} onClick={() => set({ dialog: 'export' })}>
          Export
        </Button>
      </div>
    </header>
  );
}

/**
 * Whether media of this project is still on its way to the server: `stopped` when an upload has
 * failed and is waiting to be tried again.
 */
function useUploads(): 'done' | 'running' | 'stopped' {
  const session = useSession();
  const assets = useProject((p) => p.assets);
  return useSyncExternalStore(session.media.subscribe, () => {
    let state: 'done' | 'running' = 'done';
    for (const asset of Object.values(assets)) {
      const held = session.media.get(asset.id);
      if (asset.uploaded || !held.local) continue;
      if (held.transferError) return 'stopped';
      state = 'running';
    }
    return state;
  });
}

/**
 * Tells whoever listens that the computer the project is on has gone, and that it is back. Both
 * happen by themselves. A break that is over in a moment is not told of, and what happens under the
 * Share dialog (`quiet`) is said there.
 */
function AwayNews({ away, said, quiet }: { away: boolean; said: string; quiet: boolean }) {
  const gone = useLasting(away, 3000);
  const was = useRef(false);
  const [news, setNews] = useState('');
  useEffect(() => {
    if (was.current === gone) return;
    was.current = gone;
    setNews(quiet ? '' : gone ? said : 'Connected again.');
  }, [gone]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <span className="sr-only" role="status">
      {news}
    </span>
  );
}

function Presence() {
  const session = useSession();
  const meta = useSessionMeta();
  const peers = usePeers();
  const following = useUI((s) => s.following);
  const set = useUI((s) => s.set);
  // Drawn again as compound clips are renamed, and as they come and go.
  useProject((p) => p.sequences);
  const project = session.store.get();
  // One avatar per person even if they have several tabs open.
  const seen = new Set<string>();
  const unique = peers.filter((p) => (seen.has(p.user.id) ? false : (seen.add(p.user.id), true)));
  return (
    <div className="avatars" aria-label="People in this project">
      {unique.slice(0, 6).map((p) => {
        const place = inside(openedBy(project, p));
        return (
          <button
            key={p.clientId}
            className="avatar"
            aria-label={`Follow ${p.user.name}${place}`}
            aria-pressed={following === p.clientId}
            style={{ background: p.user.color }}
            data-following={following === p.clientId}
            data-playing={p.playing}
            // Following begins where they are: on the timeline they have open, at their playhead.
            onClick={() => cmd.follow(following === p.clientId ? null : p.clientId)}
            {...tip(
              following === p.clientId
                ? `Following ${p.user.name}${place} — click to stop`
                : `${p.user.name}${place} · ${ACCESS[p.role]} · click to follow`,
            )}
          >
            {initials(p.user.name)}
          </button>
        );
      })}
      {unique.length > 6 && (
        <span className="avatar" style={{ background: 'var(--bg-6)', color: 'var(--fg-1)' }}>
          +{unique.length - 6}
        </span>
      )}
      <button
        className="avatar avatar--me"
        style={{ background: meta.user.color }}
        onClick={() => set({ dialog: 'profile' })}
        {...tip(`${meta.user.name} (you)`)}
      >
        {initials(meta.user.name)}
      </button>
    </div>
  );
}
