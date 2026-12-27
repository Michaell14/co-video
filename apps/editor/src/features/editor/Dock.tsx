/**
 * The column at the right: what the workspace is for, and the comments, as tabs. In a small window
 * the panels that find no place of their own are tabs of it too, and in the smallest its tabs stand
 * at the bottom, where a thumb is.
 */
import {
  ChartSpline,
  Clapperboard,
  FolderOpen,
  MessageSquare,
  Palette,
  SlidersHorizontal,
  SlidersVertical,
  type LucideIcon,
} from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useComments, useSession, useSessionMeta } from '../../session/hooks';
import { cmd } from '../../state/commands';
import { useUI, type Workspace } from '../../state/ui';
import { cx } from '../../ui/core';
import { useKeepClear } from '../../ui/layers';
import { CommentsPanel } from '../collab/Comments';
import { useNewComments } from '../collab/unread';
import type { Form } from './arrange';
import { dockTab, dockTabs, isSmall, tabName, type DockTab } from './dockTabs';
import { onTabListKey } from './tabs';

/** The same picture for the same panel everywhere. */
const iconOf = (tab: DockTab, workspace: Workspace): LucideIcon => {
  switch (tab) {
    case 'timeline':
      return Clapperboard;
    case 'library':
      return workspace === 'color' ? ChartSpline : FolderOpen;
    case 'comments':
      return MessageSquare;
    case 'main':
      return workspace === 'color' ? Palette : workspace === 'audio' ? SlidersVertical : SlidersHorizontal;
  }
};

export function Dock({
  form,
  workspace,
  library,
  main,
  timeline,
}: {
  form: Form;
  workspace: Workspace;
  library: ReactNode;
  main: ReactNode;
  timeline: ReactNode;
}) {
  const { canEdit } = useSession();
  // Access can change while the column is there.
  useSessionMeta();
  const tabs = dockTabs(form);
  const open = dockTab(
    form,
    useUI((s) => s.dock),
    canEdit,
  );
  const small = isSmall(form);
  // Folded away, the picture has the room. Beside the picture there would be none to win.
  const folded = useUI((s) => s.dockFolded) && form === 'one';
  const id = useId();
  const bar = useRef<HTMLDivElement>(null);
  useKeepClear(bar, small);
  const list = (
    <div className={small ? 'dock__bar' : 'panel__head dock__head'} ref={bar} key="bar">
      <TabList id={id} tabs={tabs} open={open} folded={folded} small={small} foldable={form === 'one'} />
    </div>
  );
  return (
    <section
      className="panel dock"
      style={{ gridArea: 'r' }}
      aria-label={tabName(open, workspace)}
      data-part="column"
      data-panel={tabName(open, workspace)}
      data-small={small || undefined}
    >
      <h2 className="sr-only">{tabName(open, workspace)}</h2>
      {!small && list}
      {!folded && (
        <div
          key={open}
          className="dock__body"
          role="tabpanel"
          id={`${id}-panel`}
          aria-labelledby={`${id}-${open}`}
        >
          {/* A panel that is not open is not drawn: it would work while nobody sees it. */}
          {open === 'comments' ? (
            <CommentsPanel />
          ) : open === 'library' ? (
            library
          ) : open === 'timeline' ? (
            timeline
          ) : (
            main
          )}
        </div>
      )}
      {small && list}
    </section>
  );
}

function TabList({
  id,
  tabs,
  open,
  folded,
  small,
  foldable,
}: {
  id: string;
  tabs: readonly DockTab[];
  open: DockTab;
  folded: boolean;
  small: boolean;
  foldable: boolean;
}) {
  const workspace = useUI((s) => s.workspace);
  const comments = useComments().filter((c) => !c.resolved).length;
  const fresh = useNewComments().size;
  const list = useRef<HTMLDivElement>(null);
  const [ink, setInk] = useState({ x: 0, w: 0 });
  useLayoutEffect(() => {
    const el = list.current!;
    const measure = () => {
      const tab = el.querySelector<HTMLElement>('[aria-selected="true"]');
      const next = { x: tab?.offsetLeft ?? 0, w: tab?.offsetWidth ?? 0 };
      setInk((was) => (was.x === next.x && was.w === next.w ? was : next));
    };
    measure();
    // The labels change their width with the number beside them, and with the font.
    const observer = new ResizeObserver(measure);
    for (const tab of el.querySelectorAll('.tab')) observer.observe(tab);
    return () => observer.disconnect();
  }, [open, folded, tabs, workspace]);
  return (
    <div
      className={cx('tabs dock__tabs', small && 'dock__tabs--below')}
      role="tablist"
      aria-label="Panels"
      ref={list}
      onKeyDown={(e) => onTabListKey(e, (i) => cmd.showPanel(tabs[i]))}
    >
      {tabs.map((tab) => {
        const Icon = iconOf(tab, workspace);
        const name = tabName(tab, workspace);
        const chosen = tab === open && !folded;
        const count = tab === 'comments' ? fresh || comments : 0;
        return (
          <button
            key={tab}
            role="tab"
            id={`${id}-${tab}`}
            className="tab"
            data-panel={name}
            aria-selected={chosen}
            aria-expanded={foldable ? chosen : undefined}
            aria-controls={chosen ? `${id}-panel` : undefined}
            aria-label={count ? `${name}, ${comments} open${fresh ? `, ${fresh} new` : ''}` : undefined}
            tabIndex={tab === open ? 0 : -1}
            onClick={() => (foldable && chosen ? cmd.foldPanel() : cmd.showPanel(tab))}
          >
            <Icon />
            <span className="tab__label">{name}</span>
            {count > 0 && (
              <span className="tab__count" data-new={fresh > 0 || undefined}>
                {count > 99 ? '99+' : count}
              </span>
            )}
          </button>
        );
      })}
      {!small && <div className="tabs__ink" style={{ width: ink.w, transform: `translateX(${ink.x}px)` }} />}
    </div>
  );
}
