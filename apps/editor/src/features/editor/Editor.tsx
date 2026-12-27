import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { TriangleAlert } from 'lucide-react';
import { canEdit, type ProjectSettings } from '@tandem/core';
import { Splash, navigate } from '../../App';
import { isHosted } from '../../session/api';
import {
  SessionContext,
  setCurrentSession,
  useProject,
  useServerName,
  useSession,
  useSessionMeta,
} from '../../session/hooks';
import type { ProjectLink } from '../../session/links';
import { takeShareRequest } from '../../session/moves';
import { isShown, Session } from '../../session/session';
import { NEWER_NOTICE } from '../../state/access';
import { cmd } from '../../state/commands';
import { handleKeyUp, releaseKeys } from '../../state/held';
import { handleKey } from '../../state/shortcuts';
import { useUI, type Workspace as WorkspaceName } from '../../state/ui';
import { Button, tip } from '../../ui/core';
import { ColorPanel } from '../color/ColorPanel';
import { Scopes } from '../color/Scopes';
import { VersionsDialog, ProfileDialog } from '../collab/Dialogs';
import { ExportDialog } from '../export/ExportDialog';
import { GuideRow } from '../guide/GuideRow';
import { onboarding } from '../guide/onboarding';
import { Inspector } from '../inspector/Inspector';
import { ProjectSettingsDialog } from '../inspector/ProjectSettings';
import { ImportReports } from '../library/ImportReports';
import { Library } from '../library/Library';
import { Mixer } from '../audio/Mixer';
import { CommandPalette, ShortcutsDialog } from '../palette/Palette';
import { isPhone } from '../share/device';
import { NotAvailable } from '../share/NotAvailable';
import { ShareDialog } from '../share/ShareDialog';
import { PasteAttributesDialog } from '../timeline/PasteAttributes';
import { Timeline } from '../timeline/Timeline';
import { Viewer } from '../viewer/Viewer';
import {
  arrange,
  GAP,
  gridOf,
  splittersOf,
  TOP_BAR,
  windowSize,
  withoutSize,
  withSize,
  type Arrangement,
  type Size,
  type Splitter,
} from './arrange';
import { Dock } from './Dock';
import { isSmall, noteForm, tabName } from './dockTabs';
import { DropCover, useFileDrop } from './fileDrop';
import { OffDevice, UnkeptNotice, Unread, useUnkept } from './onDevice';
import { TopBar } from './TopBar';
import { DragLayer } from '../../ui/dnd';
import './editor.css';

export function Editor({ link }: { link: ProjectLink }) {
  const { projectId, token, server, serverId, by } = link;
  // In the hosted editor a link can lead to a question, and to a computer that is switched off. Whoever
  // follows it a second time means it to be tried again.
  const asked = isHosted() && token ? link : null;
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Bumped when the session asks to be opened afresh (it had to throw its local copy away).
  const [reloads, setReloads] = useState(0);

  useEffect(() => {
    let cancelled = false;
    let opened: Session | null = null;
    // Aborting closes the session, whether it is open by then or still opening.
    const closing = new AbortController();
    Session.open(projectId, { token, server, serverId, by }, closing.signal)
      .then((s) => {
        if (cancelled) return;
        opened = s;
        s.onReload = () => setReloads((n) => n + 1);
        s.finishTake = () => cmd.keepVoiceover();
        const { assets, clips } = s.store.root();
        if (!s.getMeta().unread)
          onboarding.opened(projectId, !Object.keys(assets).length && !Object.keys(clips).length);
        setCurrentSession(s);
        setSession(s);
        // A small console / automation hook: `tandem.session.store.get()`, `tandem.cmd.split()`, …
        (window as unknown as { tandem?: unknown }).tandem = { session: s, ui: useUI, cmd };
        // Keep capability tokens out of the address bar, and so out of screenshots and of what is
        // copied from there (the browser's history has the address as it was opened). But not before
        // the server has judged this one: until then the address is the only place it is kept, and a
        // reload or a restored tab has to find it there.
        const hideToken = (): void => history.replaceState(null, '', `#/p/${projectId}`);
        if (s.linkPending) s.onLinkJudged = hideToken;
        else if (token) hideToken();
        if (takeShareRequest(projectId)) useUI.getState().set({ dialog: 'share' });
        // Published in another tab: this one goes to where the project is now.
        s.onMoved = (to) => navigate(to);
        if (s.movedTo) navigate(s.movedTo);
      })
      .catch((err) => {
        console.error(err);
        if (!cancelled) setError(err instanceof Error ? err.message : 'Could not open the project');
      });
    return () => {
      cancelled = true;
      const take = cmd.keepVoiceover();
      useUI.getState().set({
        selection: [],
        selectedTransition: null,
        preview: null,
        dialog: null,
        following: null,
        sourceAsset: null,
        sourceCue: null,
        revealAsset: null,
        revealComment: null,
        revealEffects: [],
        revealRow: null,
        poolSearch: '',
        poolKind: 'all',
        poolSelection: [],
        mixerDrawer: null,
        librarySearch: '',
        // The next project opens on its main timeline.
        seqPath: [],
      });
      if (opened) {
        setCurrentSession(null);
        setSession(null);
      }
      // A voiceover that was being recorded is still brought into the project it was made for.
      if (take) void take.finally(() => closing.abort());
      else closing.abort();
    };
    // The same link with another server in it is another way to the project, and is opened again.
  }, [projectId, token, server, serverId, asked, reloads]); // eslint-disable-line react-hooks/exhaustive-deps

  if (error) {
    return (
      <div className="splash">
        <div className="splash__title">{error}</div>
        <Button onClick={() => navigate(null)}>Back to projects</Button>
      </div>
    );
  }
  if (!session) return <Splash label="Opening project" />;
  return (
    <SessionContext.Provider value={session}>
      <Workspace />
    </SessionContext.Provider>
  );
}

/** How long a project may be on its way before the way back is offered beside the wait. */
const ARRIVAL_PATIENCE_MS = 5000;

/**
 * The opening screen, kept up for a project that is still on its way from the server. A
 * connection that fails says so and gets a screen of its own; one that neither opens nor fails
 * says nothing, and would keep the person here with no way out but the address bar.
 */
function Arriving() {
  const [long, setLong] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLong(true), ARRIVAL_PATIENCE_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <Splash label="Opening project" steady>
      {long && <Button onClick={() => navigate(null)}>Back to projects</Button>}
    </Splash>
  );
}

function Workspace() {
  const session = useSession();
  const meta = useSessionMeta();
  const server = useServerName();

  useEffect(() => {
    // While another screen stands in the place of the project, no key changes what is not shown.
    const onKey = (e: KeyboardEvent) => {
      if (isShown(session.getMeta())) handleKey(e);
    };
    window.addEventListener('keydown', onKey);
    // Keys that are held together: let go of, or left behind with the window.
    window.addEventListener('keyup', handleKeyUp, true);
    window.addEventListener('blur', releaseKeys);
    document.addEventListener('visibilitychange', releaseKeys);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', handleKeyUp, true);
      window.removeEventListener('blur', releaseKeys);
      document.removeEventListener('visibilitychange', releaseKeys);
      releaseKeys();
    };
  }, [session]);

  // Published in another tab: this one is on its way there, and nothing more is to be done here.
  if (meta.movedTo) return <Splash label="Opening project" steady />;

  if (meta.offDevice) return <OffDevice />;

  if (meta.unread) return <Unread />;

  if (meta.denied) return <NotAvailable />;

  if (meta.busy && !meta.synced && session.store.isEmpty()) {
    return (
      <div className="splash">
        <div className="splash__title">Waiting for a place in this project</div>
        <p className="splash__text">
          Your link is fine, but {server.full} is at capacity right now. This page joins by itself as soon as
          there is room.
        </p>
        <div className="splash__label">
          <span className="spinner" />
          Still trying
        </div>
        <Button onClick={() => navigate(null)}>Back to projects</Button>
      </div>
    );
  }

  // A shared project of which nothing is on this device yet is on its way from the server: on
  // first opening its link, and after a copy the server would not take has been thrown away. The
  // document it will arrive in is not the project. Shown as an editor it says that the timeline is
  // empty, and whatever was put into it would be merged into the project as that arrives.
  if (meta.shared && !meta.synced && session.store.isEmpty()) return <Arriving />;

  return <Panels />;
}

/**
 * What stands in the panels. None of it is told how large it is, so each is made once: a splitter
 * that is moved, or a window, draws the grid again and not everything that is in it.
 */
const PANELS = {
  bar: <TopBar />,
  guide: <GuideRow />,
  library: <Library />,
  scopes: <Scopes />,
  viewer: <Viewer />,
  timeline: <Timeline />,
  main: { edit: <Inspector />, color: <ColorPanel />, audio: <Mixer /> },
};

/** The project on the screen: the bar at the top, the row for what has to be said, and the panels. */
function Panels() {
  const session = useSession();
  const meta = useSessionMeta();
  const workspace = useUI((s) => s.workspace);
  const dialog = useUI((s) => s.dialog);
  const set = useUI((s) => s.set);
  const unkept = useUnkept();
  const fromComputer = useFileDrop();
  const { grid, a, seen, resizing, drag, reset } = useArrangement();
  const { form, stands } = a;
  const folded = useUI((s) => s.dockFolded);
  const closeDialog = () => set({ dialog: null });

  const splitter = (which: Splitter) => {
    const upright = which === 'timeline' || (which === 'viewer' && stands === 'stack');
    // The library's grows as its splitter goes right. All the others have their splitter before them,
    // but for a picture that stands over its panel.
    const grows = which === 'left' || (which === 'viewer' && stands === 'stack') ? 1 : -1;
    return (
      <Resizer
        key={which}
        axis={upright ? 'y' : 'x'}
        at={which}
        after={grows === 1}
        label={splitterName(which, a, workspace)}
        size={a[which]}
        limits={a.limits[which]}
        grows={grows}
        onDrag={(d) => grows * drag(which, grows * d)}
        onReset={() => reset(which)}
      />
    );
  };
  const library = workspace === 'color' ? PANELS.scopes : PANELS.library;
  const between = splittersOf(stands).filter((which) => which !== 'timeline');

  return (
    <div
      className="app"
      data-workspace={workspace}
      data-form={form}
      data-writing={seen !== null || undefined}
      // A keyboard on the screen takes its place from the panels, and not from the page.
      style={seen === null ? undefined : { height: seen }}
      {...fromComputer.handlers}
    >
      {PANELS.bar}
      <div className="work">
        {/* Said for as long as it holds, and only to someone whose access would let them edit:
            every edit they try does nothing until then. There is one row above the panels at most:
            a warning takes the place of what helps with the first steps, and the one about work
            that is about to be lost comes first. */}
        {unkept ? (
          <UnkeptNotice />
        ) : meta.newer && canEdit(meta.role) ? (
          <p className="callout callout--warn work__notice" role="alert">
            <TriangleAlert />
            <span>{NEWER_NOTICE}</span>
            <Button size="sm" onClick={() => window.location.reload()}>
              Reload
            </Button>
          </p>
        ) : (
          PANELS.guide
        )}
        {/* One grid for every arrangement: a window that is made narrower moves the boxes, and the
            viewer with its player and the timeline go on in theirs. */}
        <div
          className="work__grid"
          ref={grid}
          data-resizing={resizing || undefined}
          data-stands={stands}
          style={{ gridTemplate: gridOf(a, folded) }}
        >
          {(form === 'three' || form === 'tall') && (
            <section className="panel" style={{ gridArea: 'l' }} aria-label={tabName('library', workspace)}>
              {library}
            </section>
          )}
          {/* In a corner of the window. The keyboard gets to it from where files are imported. */}
          <ImportReports project={session.id} />
          {between.includes('left') && splitter('left')}
          <section
            className="panel panel--viewer"
            style={{ gridArea: 'v' }}
            aria-label="Viewer"
            hidden={form === 'one' && !a.viewer}
          >
            {PANELS.viewer}
          </section>
          {between.filter((which) => which !== 'left').map(splitter)}
          <Dock
            form={form}
            workspace={workspace}
            library={library}
            main={PANELS.main[workspace]}
            timeline={PANELS.timeline}
          />
          {!isSmall(form) && (
            <>
              {splitter('timeline')}
              <section className="panel panel--timeline" style={{ gridArea: 't' }} aria-label="Timeline">
                {PANELS.timeline}
              </section>
            </>
          )}
        </div>
      </div>

      {fromComputer.held && <DropCover bottom={isSmall(form) ? 0 : a.timeline + 2 * GAP} />}
      <DragLayer />
      {dialog === 'export' && <ExportDialog onClose={closeDialog} />}
      {dialog === 'share' && <ShareDialog onClose={closeDialog} />}
      {dialog === 'versions' && <VersionsDialog onClose={closeDialog} />}
      {dialog === 'profile' && <ProfileDialog onClose={closeDialog} />}
      {dialog === 'project' && <ProjectSettingsDialog onClose={closeDialog} />}
      {dialog === 'shortcuts' && <ShortcutsDialog onClose={closeDialog} />}
      {dialog === 'attributes' && <PasteAttributesDialog onClose={closeDialog} />}
      {dialog === 'palette' && <CommandPalette onClose={closeDialog} />}
    </div>
  );
}

/** What each splitter sizes, by the name of the panel that stands there. */
function splitterName(which: Splitter, { stands }: Arrangement, workspace: WorkspaceName): string {
  switch (which) {
    case 'left':
      return `${tabName('library', workspace)} width`;
    case 'right':
      // In a small window it is the column that is sized, whichever of its panels is open.
      return stands === 'two' ? 'Panel width' : `${tabName('main', workspace)} width`;
    case 'viewer':
      return stands === 'stack' ? 'Viewer height' : 'Viewer width';
    case 'timeline':
      return 'Timeline height';
  }
}

/** Where the panels go in this window, for this film, and what the splitters do. */
function useArrangement() {
  const workspace = useUI((s) => s.workspace);
  const panels = useUI((s) => s.panels);
  const fullHeight = useUI((s) => s.fullHeight);
  const film: ProjectSettings = useProject((p) => p.settings);
  const { win, visible, resizing } = useViewport();
  const grid = useRef<HTMLDivElement>(null);
  const above = useAbove(grid);
  const layOut = (set = panels, ws = workspace): Arrangement =>
    arrange(ws, { width: win.width, height: visible - above }, film, set, isPhone(), fullHeight, win);
  const a = layOut();

  // Menus and notices hang on the body, and commands run outside the page: both go by the form too.
  useLayoutEffect(() => {
    noteForm(a.form);
    document.documentElement.dataset.form = a.form;
  }, [a.form]);
  useEffect(
    () => () => {
      noteForm('three');
      delete document.documentElement.dataset.form;
    },
    [],
  );

  const now = useRef(layOut);
  now.current = layOut;
  /** Several moves of the pointer can come before the page is drawn again: each goes by what is set. */
  const look = () => {
    const ui = useUI.getState();
    return { ui, a: now.current(ui.panels, ui.workspace) };
  };
  return {
    grid,
    a,
    seen: visible < win.height ? visible : null,
    resizing,
    /**
     * Make a panel larger by `grow` pixels, if it has anywhere to go. Returns how much it grew,
     * which is less than asked where it met its limit.
     */
    drag(which: Splitter, grow: number): number {
      const { ui, a: was } = look();
      const [least, most] = was.limits[which];
      const next = Math.max(least, Math.min(most, was[which] + grow));
      if (next === was[which]) return 0;
      ui.set({ panels: withSize(ui.panels, ui.workspace, was, which, next) });
      return look().a[which] - was[which];
    },
    reset(which: Splitter): void {
      const { ui, a: was } = look();
      ui.set({ panels: withoutSize(ui.panels, ui.workspace, was.stands, which) });
    },
  };
}

/** How much of the window's height what stands over the panels takes: a warning, or the first steps. */
function useAbove(grid: RefObject<HTMLDivElement | null>): number {
  const [above, setAbove] = useState(0);
  useLayoutEffect(() => {
    const el = grid.current!;
    const look = () => setAbove(Math.max(0, el.offsetTop - TOP_BAR));
    look();
    // Whatever comes there or goes makes the panels lower or higher.
    const observer = new ResizeObserver(look);
    observer.observe(el);
    return () => observer.disconnect();
  }, [grid]);
  return above;
}

/** How much of a window the keyboard of a phone takes at least, in pixels. */
const KEYBOARD_MIN = 80;

/** A field that brings up the keyboard of a phone or a tablet. */
const isWriting = (): boolean =>
  matchMedia('(pointer: coarse)').matches &&
  !!document.activeElement?.matches('textarea, input:not([type="range"], [type="checkbox"], [type="color"])');

/**
 * The size of the window, and how much of its height is to be seen: less while a phone has its
 * keyboard on the screen. Zooming the page with two fingers changes neither.
 */
function useViewport(): { win: Size; visible: number; resizing: boolean } {
  const read = (was: Size | null) => {
    const now = windowSize();
    const seen = window.visualViewport;
    // Less than a keyboard is high, it is the page being zoomed, whose numbers are not whole ones.
    const shown = seen ? Math.round(seen.height * seen.scale) : now.height;
    const visible = now.height - shown < KEYBOARD_MIN ? now.height : shown;
    // Some browsers make the window itself lower for the keyboard. It is the same window all the
    // same, and what somebody is writing in does not go to another place for it.
    const lower = was && now.width === was.width && now.height < was.height && isWriting();
    return { win: lower ? was : now, visible };
  };
  const [state, setState] = useState(() => ({ ...read(null), resizing: false }));
  useEffect(() => {
    let settle: ReturnType<typeof setTimeout> | undefined;
    const look = (resizing: boolean) =>
      setState((was) => {
        const next = read(was.win);
        const same =
          next.win.width === was.win.width &&
          next.win.height === was.win.height &&
          next.visible === was.visible &&
          resizing === was.resizing;
        return same ? was : { ...next, resizing };
      });
    const onResize = () => {
      look(true);
      clearTimeout(settle);
      settle = setTimeout(() => look(false), 200);
    };
    // With the field left, the window is as large as it says.
    const onLeave = () => look(false);
    window.addEventListener('resize', onResize);
    window.visualViewport?.addEventListener('resize', onResize);
    document.addEventListener('focusout', onLeave);
    return () => {
      window.removeEventListener('resize', onResize);
      window.visualViewport?.removeEventListener('resize', onResize);
      document.removeEventListener('focusout', onLeave);
      clearTimeout(settle);
    };
  }, []);
  return state;
}

/** How far one press of an arrow key moves a splitter, in pixels; ten times as far with Shift. */
const SPLITTER_STEP = 16;

function Resizer({
  axis,
  at,
  after,
  label,
  size,
  limits,
  grows,
  onDrag,
  onReset,
}: {
  axis: 'x' | 'y';
  /** The panel it sizes, and whether it stands after that panel or before it. */
  at: Splitter;
  after: boolean;
  label: string;
  /** The size of the panel the splitter sizes, and how small and large it can be in this window. */
  size: number;
  limits: readonly [min: number, max: number];
  /** Whether the panel grows (1) or shrinks (-1) as the splitter moves right or down. */
  grows: 1 | -1;
  /** Moves the panel edge by up to `delta` pixels and returns how far it went. */
  onDrag: (delta: number) => number;
  /** Takes back the size it was given: the panel gets the one that suits the window. */
  onReset: () => void;
}) {
  const [least, most] = limits;
  const last = useRef(0);
  const name = tip('Drag to resize. Double-click for the size that suits the window.');
  const [active, setActive] = useState(false);
  /**
   * The distance a key moves the splitter. The arrows along its axis move it a step, Page Up and
   * Page Down change the panel by a tenth of its range, Home and End make it as small and as
   * large as it goes: the keys of a slider, on the size of the panel.
   */
  const keyed = (key: string, shift: boolean): number | undefined => {
    const [back, on] = axis === 'x' ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
    const step = SPLITTER_STEP * (shift ? 10 : 1);
    const page = (most - least) / 10;
    const all = most - least;
    switch (key) {
      case back:
        return -step;
      case on:
        return step;
      case 'PageUp':
        return grows * page;
      case 'PageDown':
        return -grows * page;
      case 'Home':
        return -grows * all;
      case 'End':
        return grows * all;
      default:
        return undefined;
    }
  };
  return (
    <div
      className={`resizer resizer--${axis}`}
      data-active={active}
      data-after={after || undefined}
      style={{ gridArea: at[0] }}
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation={axis === 'x' ? 'vertical' : 'horizontal'}
      aria-valuemin={least}
      aria-valuemax={most}
      aria-valuenow={Math.round(size)}
      aria-valuetext={`${Math.round(size)} pixels`}
      onMouseDown={(e) => {
        // A drag does not leave the keyboard on the splitter, where the arrow keys would go on
        // sizing the panel for someone who means them for the playhead. Focus goes where a press
        // on any other gap between panels would send it: nowhere.
        e.preventDefault();
        (document.activeElement as HTMLElement | null)?.blur();
      }}
      onKeyDown={(e) => {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          onReset();
          return;
        }
        const delta = keyed(e.key, e.shiftKey);
        if (delta === undefined) return;
        e.preventDefault();
        e.stopPropagation();
        onDrag(delta);
      }}
      onDoubleClick={onReset}
      {...name}
      onPointerDown={(e) => {
        name.onPointerDown();
        e.currentTarget.setPointerCapture(e.pointerId);
        last.current = axis === 'x' ? e.clientX : e.clientY;
        setActive(true);
      }}
      onPointerMove={(e) => {
        if (!active) return;
        const cur = axis === 'x' ? e.clientX : e.clientY;
        // Only the distance the edge really went counts as covered. A pointer that has overshot a
        // limit then has to come all the way back to the splitter before it moves again.
        if (cur !== last.current) last.current += onDrag(cur - last.current);
      }}
      onPointerUp={(e) => {
        e.currentTarget.releasePointerCapture(e.pointerId);
        setActive(false);
      }}
    />
  );
}
