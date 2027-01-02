import {
  Download,
  Ellipsis,
  Menu,
  Palette,
  Redo2,
  Scissors,
  Share2,
  SlidersVertical,
  SquarePen,
  Undo2,
} from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  canEdit,
  closedOff,
  describeSettings,
  formatClock,
  framesToSeconds,
  initials,
  type PresenceUser,
  type Role,
} from '@tandem/core';
import { Logo, navigate } from '../../App';
import {
  useDeparted,
  usePeers,
  useProject,
  useServerName,
  useSession,
  useSessionMeta,
  useUndoState,
} from '../../session/hooks';
import { isHosted } from '../../session/api';
import { isOverInternet, ownServer } from '../../session/ownServer';
import type { RemotePeer } from '../../session/presence';
import { registry } from '../../session/registry';
import { atStart } from '../../session/serverName';
import { isUnkept, unwrittenNotice } from '../../session/session';
import { NEEDS_NEWER_VERSION } from '../../session/sync';
import { NEWER_NOTICE } from '../../state/access';
import { cmd } from '../../state/commands';
import { selectedThere } from '../../state/selected';
import { onlyCompound } from '../../state/sequences';
import { COMMANDS } from '../../state/shortcuts';
import { useUI } from '../../state/ui';
import {
  ATTRIBUTES_FIRST,
  clipFirst,
  COMPOUND_FIRST,
  NO_COMPOUND_OPEN,
  NOTHING_TO_REDO,
  NOTHING_TO_UNDO,
  TITLE_FIRST,
  whyNoEdit,
} from '../../state/why';
import { leftOut, useBar } from '../../ui/bar';
import {
  Button,
  ButtonRow,
  IconButton,
  MenuButton,
  Segmented,
  tip,
  tipWhen,
  type MenuEntry,
} from '../../ui/core';
import { usingKeyboard } from '../../ui/layers';
import { inside, openedBy } from '../collab/place';
import { openGuide } from '../guide/state';
import { askToDeleteForEveryone, ownsProject } from '../home/deletion';
import { isPhone } from '../share/device';
import {
  awayLabel,
  awayTip,
  lineLabel,
  lineTip,
  roleBehind,
  useConnection,
  useConnectionNews,
} from './connection';
import { useOnDevice } from './onDevice';

/**
 * What the bar gives up in a window that is too narrow for all of it, first things first. The name
 * gives way before any of them and by itself. Never gone: the menu, Undo, how the work is kept, one's own
 * face and Share. What stands for the others says so in `More` or in the menu.
 *
 * A phone is offered less from the start: no other workspace, no export and no commands of a keyboard.
 */
const GOES = {
  size: 1,
  /** The words of the status while all is well. The dot stays. */
  calm: 2,
  workspaceWords: 3,
  shareWord: 4,
  /** Redo and the edit commands. */
  edit: 5,
  exportWord: 6,
  /** The faces, for one button with their number. */
  faces: 7,
  workspaces: 8,
  /** The way out and Export, which the menu has as well. Undo of somebody who may not edit. */
  ends: 9,
  // After all of these the words that say what is wrong may end in an ellipsis (`editor.css`).
} as const;
const STAGES = 10;

/** What a person in the project may do, as the Share dialog words the access a link gives. */
const ACCESS: Record<Role, string> = {
  owner: 'owner',
  editor: 'can edit',
  commenter: 'can comment',
  viewer: 'can view',
};

/**
 * A menu entry for a command of the catalogue: it carries the name and the key the shortcut sheet
 * and the palette show for it. `off` is why it cannot be chosen now.
 */
function command(id: string, off?: string | false): MenuEntry {
  const c = COMMANDS.find((entry) => entry.id === id);
  return c && { label: c.title, keys: c.keys?.[0], off, onSelect: c.run };
}

const WORKSPACES = [
  { value: 'edit', label: 'Edit', icon: Scissors, keys: 'shift+1' },
  { value: 'color', label: 'Colour', icon: Palette, keys: 'shift+2' },
  { value: 'audio', label: 'Audio', icon: SlidersVertical, keys: 'shift+3' },
] as const;

export function TopBar() {
  const session = useSession();
  const meta = useSessionMeta();
  const refused = whyNoEdit(meta);
  const server = useServerName();
  const settings = useProject((p) => p.settings);
  const { canUndo, canRedo } = useUndoState();
  const workspace = useUI((s) => s.workspace);
  const attributes = useUI((s) => s.attributes);
  const markersFollow = useUI((s) => s.markersFollow);
  const selection = useUI((s) => s.selection);
  const selected = useProject((p) => selectedThere(p, selection).length > 0);
  const compound = useProject((p) => onlyCompound(p, selection) !== null);
  const isInside = useUI((s) => s.seqPath.length > 0);
  const set = useUI((s) => s.set);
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
  const connection = useConnection();
  const { line } = connection;
  // Work that is stored nowhere is not on its way to the others either: what this device says of it
  // comes before what the connection does, which would promise that it is kept here meanwhile.
  const unkept = isUnkept(meta);
  const shared = meta.shared && !unkept;
  const status = !shared
    ? meta.refusedLink !== null
      ? 'refused'
      : outdated
        ? 'readonly'
        : 'local'
    : away
      ? 'away'
      : meta.notSaving !== null || meta.unwritten
        ? 'unsaved'
        : outdated || (!session.canEdit && line === 'connected')
          ? 'readonly'
          : line;
  // Edits reach the others at once, media only when its upload is through: say which it is.
  const media = useUploads();
  const uploads = status === 'connected' ? media : 'done';
  const device = useOnDevice();
  // A build that does not read the project as it is written is not only kept from saving to it: it
  // is sent nothing of it either, and waiting changes nothing. The sentence itself is the tooltip.
  const unsavedLabel =
    meta.notSaving === NEEDS_NEWER_VERSION
      ? 'Needs a newer version of Tandem'
      : meta.notSaving === null
        ? `${atStart(server.short)} cannot save`
        : `Not saving to ${server.short}`;
  // Sharing is known not to run only on this very computer. One that is reached over the internet
  // can have another address since, and is out of reach from here alone.
  const stopped = session.whereabouts?.whose === 'mine' && !isOverInternet(ownServer.get());
  const gone = awayTip(stopped, canEdit(meta.role), unkept, server);
  const statusLabel =
    status === 'local'
      ? device.label + roleBehind(meta.role)
      : status === 'away'
        ? awayLabel(stopped, canEdit(meta.role)) + roleBehind(meta.role)
        : status === 'refused'
          ? 'Not syncing: link refused'
          : status === 'unsaved'
            ? unsavedLabel
            : status === 'readonly' && outdated
              ? 'Newer version: view only'
              : uploads === 'stopped'
                ? 'Media not uploaded'
                : uploads === 'running'
                  ? 'Uploading media…'
                  : lineLabel(connection, meta.role, server);
  const statusTip =
    status === 'refused'
      ? `${atStart(server.short)} did not accept this project’s link. Open Share to try it again.`
      : status === 'away'
        ? gone
        : status === 'readonly' && outdated
          ? NEWER_NOTICE
          : status === 'unsaved'
            ? (meta.notSaving ?? unwrittenNotice(server))
            : uploads === 'stopped'
              ? `Some media has not reached ${server.short}. The library marks the files; click a mark to try again.`
              : uploads === 'running'
                ? 'Collaborators see the media as soon as its upload is through. Your edits reach them at once.'
                : status === 'local'
                  ? device.tip
                  : (lineTip(connection, meta.role, server) ?? statusLabel);
  useConnectionNews(connection, away ? gone : null, sharing);

  // Nothing is wrong, and nothing is on its way but what an edit has just done. Access that is as it was
  // given is in order too. While it is so the words can go, and they keep the room they have at rest:
  // the bar does not move with every edit.
  const calm =
    status === 'local'
      ? device.state === 'saved' || (device.state === 'saving' && !session.media.savingProgress())
      : (status === 'connected' || (status === 'readonly' && !outdated)) && uploads === 'done';
  const atRest =
    status === 'local'
      ? `Saved on this device${roleBehind(meta.role)}`
      : lineLabel({ ...connection, settled: true }, meta.role, server);
  const phone = isPhone();
  const bar = useRef<HTMLElement>(null);
  const people = useProjectRow();
  const size = describeSettings(settings);
  useBar(
    bar,
    STAGES,
    [
      settings.name,
      size,
      settings.colorMode,
      calm,
      calm ? atRest : statusLabel,
      people.row.length,
      session.canEdit,
    ].join(),
  );
  const words = (
    <span className="conn__words" data-words={calm ? GOES.calm : undefined} data-rest={calm ? atRest : null}>
      <StatusText>{statusLabel}</StatusText>
    </span>
  );
  const sayStatus = tip(<StatusTip words={statusLabel} says={statusTip} />);

  const editEntries = (): MenuEntry[] => [
    {
      label: 'Select',
      items: [command('select-under'), command('select-next'), command('select-prev')],
    },
    {
      label: 'Paste part',
      off: refused,
      items: [
        command('choose-attrs', !attributes && ATTRIBUTES_FIRST),
        command('paste-text', !attributes?.look?.text && TITLE_FIRST),
        command('paste-grade', !attributes?.look && ATTRIBUTES_FIRST),
        command('paste-look', !attributes?.look && ATTRIBUTES_FIRST),
        command('paste-effects', !attributes?.look && ATTRIBUTES_FIRST),
        command('paste-transform', !attributes?.look && ATTRIBUTES_FIRST),
        command('paste-sound', !attributes?.sound && ATTRIBUTES_FIRST),
      ],
    },
    { label: 'Mark', items: [command('mark-clip'), command('go-in'), command('go-out')] },
    {
      label: 'Trim',
      off: refused,
      items: [
        command('trim-edge-left'),
        command('trim-edge-right'),
        command('extend-edit'),
        command('default-transition'),
      ],
    },
    {
      label: 'Compound clip',
      items: [
        command('make-compound', refused ?? (!selected && clipFirst())),
        command('open-compound', !compound && COMPOUND_FIRST),
        command('back-to-parent', !isInside && NO_COMPOUND_OPEN),
        command('make-independent', refused ?? (!compound && COMPOUND_FIRST)),
        command('take-apart', refused ?? (!compound && COMPOUND_FIRST)),
      ],
    },
    'separator',
    {
      label: 'Markers and comments follow ripple edits',
      checked: markersFollow,
      off: refused,
      onSelect: () => cmd.toggleMarkersFollow(),
    },
  ];
  const redoOff = refused ?? (!canRedo && NOTHING_TO_REDO);
  const undoRedo = (
    <>
      <IconButton
        label="Undo"
        data-goes={session.canEdit ? undefined : GOES.ends}
        keys="mod+z"
        off={refused ?? (!canUndo && NOTHING_TO_UNDO)}
        onClick={() => cmd.undo()}
      >
        <Undo2 />
      </IconButton>
      <IconButton
        label="Redo"
        keys="mod+shift+z"
        data-goes={GOES.edit}
        off={redoOff}
        onClick={() => cmd.redo()}
      >
        <Redo2 />
      </IconButton>
    </>
  );

  return (
    <header className="topbar" ref={bar} data-part="bar" data-panel="Bar">
      <div className="topbar__left">
        {!phone && (
          <button
            className="topbar__home"
            data-goes={GOES.ends}
            onClick={() => navigate(null)}
            {...tip('All projects')}
            aria-label="All projects"
          >
            <Logo size={22} />
          </button>
        )}
        <MenuButton
          className="icon-btn"
          label="Menu"
          items={() => [
            // A phone has no `More` that what had no room could go to.
            phone &&
              session.canEdit &&
              leftOut(bar.current, GOES.edit) && {
                label: 'Redo',
                off: redoOff,
                onSelect: () => cmd.redo(),
              },
            'separator',
            {
              label: 'Import media…',
              keys: 'mod+i',
              off: refused,
              onSelect: () => void cmd.importMedia(),
            },
            {
              label: 'Export…',
              keys: 'mod+e',
              wide: true,
              onSelect: () => set({ dialog: 'export' }),
            },
            {
              label: 'Export frame as PNG',
              keys: 'mod+shift+e',
              wide: true,
              onSelect: () => void cmd.captureStill(),
            },
            { label: 'Export captions (.srt)', wide: true, onSelect: () => cmd.exportSubtitles() },
            { label: 'Export edit list (.edl)', wide: true, onSelect: () => cmd.exportEdl() },
            'separator',
            {
              label: 'Save project file',
              keys: 'mod+s',
              onSelect: () => cmd.saveProjectFile(),
            },
            {
              label: 'Open project file…',
              keys: 'mod+o',
              wide: true,
              onSelect: () => void cmd.openProjectFile(),
            },
            {
              label: 'Replace with project file…',
              wide: true,
              off: refused,
              onSelect: () => void cmd.replaceWithProjectFile(),
            },
            { label: 'Version history…', onSelect: () => set({ dialog: 'versions' }) },
            'separator',
            { label: 'Project settings…', onSelect: () => set({ dialog: 'project' }) },
            { label: 'Guide', onSelect: () => openGuide() },
            {
              label: 'Keyboard shortcuts',
              keys: 'shift+slash',
              wide: true,
              onSelect: () => set({ dialog: 'shortcuts' }),
            },
            {
              label: 'Command palette',
              keys: 'mod+k',
              wide: true,
              onSelect: () => set({ dialog: 'palette' }),
            },
            'separator',
            { label: 'Back to projects', onSelect: () => navigate(null) },
            // The same question the project's card asks, and asked by that card: the project is
            // left first (see `askToDeleteForEveryone`).
            owned && {
              label: 'Delete for everyone…',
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
        <span className="topbar__called" data-typed={name} data-name={settings.name}>
          <input
            className="topbar__name"
            dir="auto"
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
        </span>
        {!phone && (
          <>
            <button
              className="topbar__meta mono hit"
              data-goes={GOES.size}
              onClick={() => set({ dialog: 'project' })}
              {...tip('Project settings')}
            >
              {size}
              {settings.colorMode !== 'sdr' && (
                <span className="badge" style={{ marginLeft: 6 }}>
                  HDR
                </span>
              )}
            </button>
            <div className="topbar__sep" data-goes={GOES.edit} />
          </>
        )}
        {phone ? (
          session.canEdit && <ButtonRow label="Edit">{undoRedo}</ButtonRow>
        ) : (
          <ButtonRow label="Edit">
            {undoRedo}
            {/* The commands of the keyboard that have no button anywhere: selecting, marking and
            trimming from the playhead, and pasting a part of what was copied. */}
            <MenuButton className="icon-btn" label="Edit commands" data-goes={GOES.edit} items={editEntries}>
              <SquarePen />
            </MenuButton>
            <MenuButton
              className="icon-btn"
              label="More"
              data-comes={GOES.edit}
              items={() => [
                { label: 'Redo', keys: 'mod+shift+z', off: redoOff, onSelect: () => cmd.redo() },
                ...editEntries(),
                'separator',
                leftOut(bar.current, GOES.workspaces) && {
                  label: 'Workspace',
                  items: WORKSPACES.map(({ value, label, keys }) => ({
                    label,
                    keys,
                    radio: true,
                    checked: value === workspace,
                    onSelect: () => cmd.openWorkspace(value),
                  })),
                },
                leftOut(bar.current, GOES.ends) && {
                  label: 'Export…',
                  keys: 'mod+e',
                  onSelect: () => set({ dialog: 'export' }),
                },
              ]}
            >
              <Ellipsis />
            </MenuButton>
          </ButtonRow>
        )}
      </div>

      {!phone && (
        <div className="topbar__center" data-goes={GOES.workspaces}>
          <Segmented
            ariaLabel="Workspace"
            value={workspace}
            onChange={(v) => cmd.openWorkspace(v)}
            options={WORKSPACES.map(({ label, icon: Icon, ...option }) => ({
              ...option,
              label: <span data-words={GOES.workspaceWords}>{label}</span>,
              icon: <Icon />,
              tip: `${label} workspace`,
            }))}
          />
        </div>
      )}

      <div className="topbar__right">
        {status === 'refused' || status === 'away' ? (
          <button
            className="conn"
            data-status={status}
            onClick={() => set({ dialog: 'share' })}
            {...sayStatus}
          >
            <i />
            {words}
          </button>
        ) : (
          <div
            className="conn"
            data-status={status}
            data-uploads={uploads}
            data-newer={status === 'readonly' && outdated}
            data-syncing={status === 'connected' && !connection.settled}
            data-device={status === 'local' ? device.state : undefined}
            {...sayStatus}
          >
            <i />
            {words}
          </div>
        )}
        <Presence {...people} />
        <Button
          ref={share}
          icon={<Share2 />}
          onClick={() => set({ dialog: 'share' })}
          {...tipWhen(() => leftOut(bar.current, GOES.shareWord), 'Share')}
        >
          <span data-words={GOES.shareWord}>Share</span>
        </Button>
        {!phone && (
          <Button
            variant="primary"
            icon={<Download />}
            data-goes={GOES.ends}
            onClick={() => set({ dialog: 'export' })}
            {...tipWhen(() => leftOut(bar.current, GOES.exportWord), 'Export', 'mod+e')}
          >
            <span data-words={GOES.exportWord}>Export</span>
          </Button>
        )}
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
 * The words of the status, which are there to be found and are not read out as they change: they do
 * so with every edit. What is worth a word of its own, a notice says, and that is read out.
 */
const StatusText = ({ children }: { children: string }) => (
  <span role="status" aria-live="off">
    {children}
  </span>
);

/**
 * What the status means. Where its words are not all to be seen, they come first.
 */
function StatusTip({ words, says }: { words: string; says: string }) {
  const [cut] = useState(() => {
    const el = document.querySelector('.topbar .conn [role="status"]');
    return !!el && el.scrollWidth > el.clientWidth;
  });
  if (!cut || words === says) return says;
  return (
    <span className="tip-off">
      <b>{words}</b>
      {says}
    </span>
  );
}

/** How many faces stand in the bar at most. The rest are behind a number. */
const FACES = 6;
const FACES_ON_A_PHONE = 3;

/** The others in the project, one of each however many tabs they have open, in the order they came. */
function useProjectRow(): { row: RemotePeer[]; left: readonly RemotePeer[] } {
  const peers = usePeers();
  const seen = new Set<string>();
  const unique = peers.filter((p) => (seen.has(p.user.id) ? false : (seen.add(p.user.id), true)));
  // Somebody who stumbles over their network keeps their place in the row until they are back.
  const left = useDeparted();
  return { row: [...unique, ...left].sort((a, b) => a.clientId - b.clientId), left };
}

function Presence({ row, left }: ReturnType<typeof useProjectRow>) {
  const session = useSession();
  const meta = useSessionMeta();
  const following = useUI((s) => s.following);
  const set = useUI((s) => s.set);
  // Drawn again as compound clips are renamed, and as they come and go.
  useProject((p) => p.sequences);
  const project = session.store.get();
  /** The list behind the number: where everybody is, to go there once or to stay with them. */
  const everybody = (): MenuEntry[] => [
    { heading: 'Here now' },
    ...row.map((p): MenuEntry => {
      const place = inside(openedBy(project, p));
      const at = formatClock(framesToSeconds(p.playhead, project.settings));
      const away = left.includes(p);
      return {
        label: away ? closedOff(p.user.name) : `${closedOff(p.user.name)}${place}, at ${at}`,
        dot: p.user.color,
        off: away && 'Not connected right now.',
        onSelect: () => cmd.visit(p.clientId),
      };
    }),
    'separator',
    ...row
      .filter((p) => !left.includes(p))
      .map((p): MenuEntry => ({
        label: `Follow ${closedOff(p.user.name)}`,
        checked: following === p.clientId,
        onSelect: () => cmd.follow(following === p.clientId ? null : p.clientId),
      })),
    'separator',
    { label: `Your name: ${closedOff(meta.user.name)}…`, onSelect: () => set({ dialog: 'profile' }) },
  ];
  const others = `Here now: ${row.length} ${row.length === 1 ? 'person' : 'people'}`;
  // On a phone all of them are one place to tap. By oneself there is only one's own profile behind it.
  if (isPhone() && row.length > 0) {
    const more = row.length - FACES_ON_A_PHONE;
    return (
      <MenuButton className="avatars" label={others} align="end" items={everybody}>
        {row.slice(0, FACES_ON_A_PHONE).map((p) => (
          <span
            key={p.clientId}
            className="avatar"
            data-goes={GOES.faces}
            style={{ background: p.user.color }}
            data-following={following === p.clientId}
            data-playing={p.playing}
            data-left={left.includes(p) || undefined}
          >
            {initials(p.user.name)}
          </span>
        ))}
        {more > 0 && (
          <span className="avatar-count" data-goes={GOES.faces}>
            +{more}
          </span>
        )}
        <span className="avatar-count" data-comes={GOES.faces}>
          {row.length}
        </span>
        <span className="avatar avatar--me" style={{ background: meta.user.color }}>
          {initials(meta.user.name)}
        </span>
      </MenuButton>
    );
  }
  return (
    <div className="avatars" aria-label="People in this project">
      {row.slice(0, FACES).map((p) => {
        if (left.includes(p)) return <Left key={p.clientId} user={p.user} />;
        const place = inside(openedBy(project, p));
        return (
          <button
            key={p.clientId}
            className="avatar"
            data-goes={GOES.faces}
            aria-label={`Follow ${p.user.name}${place}`}
            aria-pressed={following === p.clientId}
            style={{ background: p.user.color }}
            data-following={following === p.clientId}
            data-playing={p.playing}
            // Following begins where they are: on the timeline they have open, at their playhead.
            onClick={() => cmd.follow(following === p.clientId ? null : p.clientId)}
            {...tip(
              following === p.clientId
                ? `Following ${closedOff(p.user.name)}${place} — click to stop`
                : `${closedOff(p.user.name)}${place} · ${ACCESS[p.role]} · click to follow`,
            )}
          >
            {initials(p.user.name)}
          </button>
        );
      })}
      {row.length > 0 && (
        <MenuButton
          className="avatar-count"
          label={others}
          align="end"
          data-comes={row.length > FACES ? undefined : GOES.faces}
          items={everybody}
        >
          {row.length > FACES && <span data-goes={GOES.faces}>+{row.length - FACES}</span>}
          <span data-comes={GOES.faces}>{row.length}</span>
        </MenuButton>
      )}
      <button
        className="avatar avatar--me"
        style={{ background: meta.user.color }}
        aria-label={`Your profile, ${meta.user.name}`}
        onClick={() => set({ dialog: 'profile' })}
        {...tip(`${closedOff(meta.user.name)} (you)`)}
      >
        {initials(meta.user.name)}
      </button>
    </div>
  );
}

/** The face of somebody who left a moment ago: there is nobody to follow, and they may be back. */
const Left = ({ user }: { user: PresenceUser }) => (
  <span
    className="avatar"
    data-goes={GOES.faces}
    role="img"
    aria-label={`${user.name} is not connected right now`}
    data-left
    style={{ background: user.color }}
    {...tip(`${closedOff(user.name)} is not connected right now`)}
  >
    {initials(user.name)}
  </span>
);
