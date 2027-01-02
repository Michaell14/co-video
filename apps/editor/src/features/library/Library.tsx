import {
  Aperture,
  ArrowDownNarrowWide,
  AudioLines,
  Blend,
  BrushCleaning,
  Check,
  ChevronDown,
  CircleAlert,
  CloudDownload,
  CloudOff,
  CloudUpload,
  FileWarning,
  Film,
  FolderInput,
  Gauge,
  HardDriveDownload,
  Image as ImageIcon,
  MonitorPlay,
  Plus,
  RefreshCw,
  Replace,
  RotateCw,
  Search,
  Sparkles,
  Trash2,
  Type,
  Wand2,
} from 'lucide-react';
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { formatBytes, formatClock, type Asset, type ID } from '@tandem/core';
import { NO_CLEAR_PROXY } from '@tandem/engine';
import {
  currentSession,
  useArrival,
  useLostClips,
  useMediaStatus,
  useOfflineNotice,
  useProject,
  useSession,
  useSessionMeta,
} from '../../session/hooks';
import { cmd } from '../../state/commands';
import { arrivalNotice, mediaAvailable } from '../../state/media';
import { commit } from '../../state/props';
import { shownBy } from '../../state/sequences';
import { POOL_SORTS, useUI, type LibraryTab, type PoolKind, type PoolSort } from '../../state/ui';
import { whyNoEdit } from '../../state/why';
import { confirm } from '../../ui/confirm';
import {
  Button,
  ButtonRow,
  Chips,
  cx,
  IconButton,
  MenuButton,
  openContextMenu,
  offProps,
  tip,
  toast,
  type MenuEntry,
} from '../../ui/core';
import { beginDrag, useDrag } from '../../ui/dnd';
import { handFocus } from '../../ui/layers';
import { usePlace } from '../editor/places';
import { onTabListKey } from '../editor/tabs';
import { editEntry } from '../timeline/access';
import type { TimelineMedia } from '../timeline/mediaCache';
import { RecordButton } from '../record/RecordButton';
import { holds } from '../search/find';
import { NoMatch } from '../search/NoMatch';
import { isPhone } from '../share/device';
import { decodeNotice, fileNotice } from './fault';
import {
  assetsInUse,
  assetUsed,
  picked,
  removalEdits,
  removalNotice,
  replaceTarget,
  sorted,
  unusedAssets,
  type PickMode,
} from './pool';
import { CompoundCard } from './CompoundCard';
import { compoundsOf, hasUnused, type PoolCompound } from './compounds';
import { EffectsBrowser, Titles, TransitionsBrowser } from './Browsers';
import { LooksBrowser } from './Looks';
import { TileGrid, tilesIn } from './TileGrid';
import './library.css';

const TABS: { id: LibraryTab; label: string; icon: typeof Film }[] = [
  { id: 'media', label: 'Media', icon: Film },
  { id: 'text', label: 'Titles', icon: Type },
  { id: 'looks', label: 'Looks', icon: Aperture },
  { id: 'effects', label: 'Effects', icon: Sparkles },
  { id: 'transitions', label: 'Transitions', icon: Blend },
];

/** How the row of tabs is drawn, by the class it wears: from the widest to the narrowest. */
const STAGES = ['', 'tabs--words', 'tabs--compact'] as const;
type Stage = (typeof STAGES)[number];

/** Go to a tab to see all it has. The way on from a search keeps what was typed: see `LeadsOn`. */
const openTab = (libraryTab: LibraryTab): void => {
  const { libraryTab: open, set } = useUI.getState();
  if (libraryTab !== open) set({ libraryTab, librarySearch: '' });
};

export function Library() {
  const tab = useUI((s) => s.libraryTab);
  const headRef = useRef<HTMLDivElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const [ink, setInk] = useState({ x: 0, w: 0 });
  // What the panel has room for: the labels with their icons, the labels, or the icons and the
  // label of the open tab.
  const [stage, setStage] = useState<Stage>('');
  const id = useId();
  // A tile on its way to the timeline passes over the others: they stay as they are meanwhile.
  const dragging = useDrag((d) => d.payload !== null);
  useLayoutEffect(() => {
    const head = headRef.current;
    const tabs = tabsRef.current;
    if (!head || !tabs) return;
    const fit = () => {
      const style = getComputedStyle(head);
      const room = head.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      // The first stage that fits, each tried on the row itself within this one layout pass: what a
      // row needed earlier may no longer hold, since the labels are set in a font that can arrive
      // after them. The last one has to do, whatever the room.
      const was = STAGES.filter((s) => s && tabs.classList.contains(s));
      const wear = (s: Stage): void => {
        for (const other of STAGES) if (other) tabs.classList.toggle(other, other === s);
      };
      const fits =
        STAGES.find((s) => {
          wear(s);
          return tabs.scrollWidth <= room;
        }) ?? 'tabs--compact';
      const el = tabs.querySelector<HTMLElement>('[aria-selected="true"]');
      if (el) {
        const next = { x: el.offsetLeft, w: el.offsetWidth };
        setInk((prev) => (prev.x === next.x && prev.w === next.w ? prev : next));
      }
      wear(was[0] ?? '');
      setStage(fits);
    };
    fit();
    // The panel is resized by its splitter and by the window, and labels change width with the font.
    const observer = new ResizeObserver(fit);
    observer.observe(head);
    observer.observe(tabs);
    return () => observer.disconnect();
  }, [tab]);
  return (
    <>
      <div className="panel__head" ref={headRef}>
        <div
          className={cx('tabs lib__tabs', stage)}
          role="tablist"
          aria-label="Library"
          ref={tabsRef}
          onKeyDown={(e) => onTabListKey(e, (i) => openTab(TABS[i].id))}
        >
          {TABS.map((t) => {
            // A tab folded down to its icon names itself on hover and under the keyboard. The
            // handlers that take the name away stay on, so it cannot outlive the fold.
            const name = tip(t.label);
            const folded = stage === 'tabs--compact' && tab !== t.id;
            return (
              <button
                key={t.id}
                role="tab"
                id={`${id}-${t.id}`}
                aria-selected={tab === t.id}
                aria-controls={`${id}-panel`}
                aria-label={t.label}
                tabIndex={tab === t.id ? 0 : -1}
                className="tab"
                onClick={() => openTab(t.id)}
                onPointerEnter={folded ? name.onPointerEnter : undefined}
                onPointerLeave={name.onPointerLeave}
                onPointerDown={name.onPointerDown}
                onFocusCapture={folded ? name.onFocusCapture : undefined}
                onBlurCapture={name.onBlurCapture}
              >
                <t.icon />
                <span className="tab__label">{t.label}</span>
              </button>
            );
          })}
          <div className="tabs__ink" style={{ width: ink.w, transform: `translateX(${ink.x}px)` }} />
        </div>
      </div>
      <div
        className="panel__body lib"
        key={tab}
        role="tabpanel"
        id={`${id}-panel`}
        aria-labelledby={`${id}-${tab}`}
        data-dragging={dragging || undefined}
      >
        {tab === 'media' && <MediaPool />}
        {tab === 'text' && <Titles />}
        {tab === 'looks' && <LooksBrowser />}
        {tab === 'effects' && <EffectsBrowser />}
        {tab === 'transitions' && <TransitionsBrowser />}
      </div>
    </>
  );
}

// ───────────────────────────────────────────────────────────────── media ──

/**
 * Take files out of the project, with the clips that show them and the grades that use them as a
 * LUT, on every timeline of it (`removalEdits`). What goes from a timeline that is not open is
 * said, because it cannot be seen.
 */
function removeAssets(ids: ID[]): void {
  const session = currentSession();
  if (!session) return;
  const p = session.store.get();
  commit(removalEdits(p, ids));
  const told = session.canEdit ? removalNotice(p, ids) : null;
  if (told) toast(told);
}

/**
 * Whether files the person asked to remove may go. They are asked first when more goes with the
 * press than one file that nothing uses: several files, or the clips and grades that use them.
 */
async function mayRemove(ids: ID[]): Promise<boolean> {
  const session = currentSession();
  if (!session) return false;
  // Someone who may not edit is told so by the attempt, as for any other edit, and is not asked
  // about what it would take along.
  if (!session.canEdit) return true;
  // A file counts as used wherever its clips are: inside a compound clip too.
  const p = session.store.get();
  const files = ids.flatMap((id) => (p.assets[id] ? [p.assets[id]] : []));
  const used = files.filter((a) => assetUsed(p, a.id));
  if (files.length < 2 && !used.length) return true;
  const several = files.length > 1;
  return confirm({
    title: several
      ? `Remove ${files.length} files from the project?`
      : `Remove “${files[0].name}” from the project?`,
    message: !used.length
      ? 'Nothing on the timeline uses them. Undo brings them back.'
      : used.every((a) => a.kind === 'lut')
        ? `The clips graded with ${several ? 'a LUT among them' : 'it'} go back to having no LUT. Undo brings all of it back.`
        : `Clips that use ${several ? 'them' : 'it'} are taken off the timeline as well. Undo brings all of it back.`,
    confirmLabel: 'Remove',
    danger: true,
  });
}

/**
 * Clear the pool of every file that no clip uses, after saying how many files that is and how
 * much they hold. It is the removal a card's menu does, for all of them in one step, and one undo
 * brings them all back. `pressed` is the control that asked: where it goes with the last file, the
 * keyboard is handed on.
 */
async function removeUnusedMedia(pressed: HTMLElement): Promise<void> {
  const session = currentSession();
  if (!session) return;
  const unused = (): Asset[] => unusedAssets(session.store.get(), session.store.hiddenClips());
  const found = unused();
  if (!found.length) {
    toast('Every file in the library is used in the timeline. There is nothing to remove.');
    return;
  }
  const one = found.length === 1;
  const size = formatBytes(found.reduce((sum, asset) => sum + asset.size, 0));
  const sure = await confirm({
    title: one ? `Remove “${found[0].name}” from the project?` : `Remove ${found.length} unused files?`,
    message: one
      ? `Nothing on the timeline uses it: 1 file, ${size}. Undo brings it back.`
      : `Nothing on the timeline uses them: ${found.length} files, ${size} in all. Undo brings them back.`,
    confirmLabel: one ? 'Remove file' : `Remove ${found.length} files`,
    danger: true,
  });
  if (!sure) return;
  // A file that someone has put to use while the question stood stays, with its new clip.
  const still = new Set(unused().map((asset) => asset.id));
  const ids = found.flatMap((asset) => (still.has(asset.id) ? [asset.id] : []));
  const panel = pressed.closest<HTMLElement>('.lib');
  handFocus(pressed, () => panel?.querySelector<HTMLElement>('input, button:not(:disabled)'));
  removeAssets(ids);
}

/** What a card needs to know about the pool it stands in. */
interface Pool {
  /** Files that were in the pool when it was opened, or have been shown since: they do not arrive again. */
  known: Set<ID>;
  /** Change the selection for a press on a card. */
  pick: (id: ID, how: PickMode) => void;
  /**
   * The files an action on this card acts on: all the selected ones that are shown when the card
   * is one of them, in the order they are shown, and otherwise the card's own.
   */
  carried: (id: ID) => ID[];
  /**
   * Those of them that go to the timeline as clips. A LUT does not: it is applied to a clip that
   * is there, so it is not counted among the files a card adds or a drag takes along.
   */
  placed: (id: ID) => ID[];
}

function MediaPool() {
  const session = useSession();
  // Asked of the session as it stands: the role of someone who has just joined arrives a moment
  // after the pool is first drawn, and a project can turn out to be one this version only reads.
  const refused = whyNoEdit(useSessionMeta());
  const mayEdit = session.canEdit;
  const assets = useProject((p) => p.assets);
  const query = useUI((s) => s.poolSearch);
  const chosenKind = useUI((s) => s.poolKind);
  const reveal = useUI((s) => s.revealAsset);
  const selection = useUI((s) => s.poolSelection);
  const [revealed, setRevealed] = useState<{ id: ID; mark: boolean } | null>(null);
  const pool = useRef<HTMLDivElement>(null);
  const [known] = useState(() => new Set(Object.keys(assets)));
  // The file a Shift press measures its run from: the one pressed last without Shift.
  const anchor = useRef<ID | null>(null);
  // Read as text, so that an edit inside a compound clip does not draw the whole pool again.
  const sort = useUI((s) => s.poolSort);
  const written = useProject((p) => JSON.stringify(compoundsOf(p, sort)));
  const compounds = useMemo(() => JSON.parse(written) as PoolCompound[], [written]);
  const path = useUI((s) => s.seqPath);
  const open = useMemo(() => path.map((level) => level.seq), [path]);
  // What a clip without a track shows is in use as well: the clip can be put on a track again.
  const lost = useLostClips();
  const held = useMemo(() => [...open, ...shownBy(lost)], [open, lost]);
  const unusedCompounds = useProject((p) => hasUnused(p, held));
  const foldedAway = useUI((s) => s.compoundsFolded);
  // The compound clip that is selected in the pool: one at a time, and none beside selected files.
  const [chosen, setChosen] = useState<ID | null>(null);
  const place = usePlace<HTMLDivElement>('pool', `${session.id} ${query}`);
  const [knownCompounds] = useState(() => new Set(compounds.map((c) => c.seq)));
  useEffect(() => {
    for (const c of compounds) knownCompounds.add(c.seq);
  }, [compounds, knownCompounds]);
  // The last compound clip can go while the pool shows nothing else: it shows everything again.
  const filter = chosenKind === 'compound' && !compounds.length ? 'all' : chosenKind;
  // Folded away, they make room for the files. Asked for by a search or by their own chip, they show.
  const foldable = filter === 'all' && !query.trim();
  const folded = foldable && foldedAway;

  // Asked to show an asset: drop whatever narrows the list and hides it, then point at its card.
  useEffect(() => {
    if (!reveal) return;
    useUI.getState().set({ revealAsset: null });
    const asset = assets[reveal.id];
    if (!asset) return;
    if (filter !== 'all' && filter !== asset.kind) setFilter('all');
    if (!holds(asset.name, query)) setQuery('');
    setRevealed(reveal);
  }, [reveal, assets, filter, query]);
  useEffect(() => {
    if (!revealed) return;
    const id = CSS.escape(revealed.id);
    pool.current
      ?.querySelector(`[data-asset="${id}"], [data-seq="${id}"]`)
      ?.scrollIntoView({ block: 'center' });
    const done = setTimeout(() => setRevealed(null), REVEAL_MS);
    return () => clearTimeout(done);
  }, [revealed]);
  // A file that has left the project has left the selection.
  useEffect(() => {
    if (selection.some((id) => !assets[id]))
      useUI.getState().set({ poolSelection: selection.filter((id) => assets[id]) });
  }, [assets, selection]);

  const list = useMemo(() => {
    // The files stay in the order the pool has: this narrows the list and does not rank it.
    return sorted(
      Object.values(assets).filter((a) => (filter === 'all' || a.kind === filter) && holds(a.name, query)),
      sort,
    );
  }, [assets, query, filter, sort]);
  const shownCompounds = useMemo(() => {
    return filter === 'all' || filter === 'compound' ? compounds.filter((c) => holds(c.name, query)) : [];
  }, [compounds, query, filter]);
  const pickCompound = useCallback((seq: ID) => {
    useUI.getState().set({ poolSelection: [] });
    setChosen(seq);
  }, []);
  // A copy is pointed at, wherever in the list its name and its age have put it.
  const showCopy = useCallback(
    (seq: ID) => {
      setQuery('');
      useUI.getState().set({ compoundsFolded: false });
      pickCompound(seq);
      setRevealed({ id: seq, mark: true });
    },
    [pickCompound],
  );
  /** What the pool can be sorted by. By date only where a file has one. */
  const sorts = (): MenuEntry[] => [
    { heading: 'Sort by' },
    ...POOL_SORTS.filter(
      (by) => by !== 'date' || by === sort || Object.values(assets).some((a) => a.recordedAt),
    ).map((by) => ({
      label: SORT_NAMES[by],
      checked: by === sort,
      radio: true,
      onSelect: () => useUI.getState().set({ poolSort: by }),
    })),
  ];
  const total = Object.keys(assets).length + compounds.length;
  const shown = list.map((a) => a.id);
  const inUse = useProject(assetsInUse);
  const chosenCards = new Set(selection);
  /** What the add button of each selected card takes along: see `Pool.placed`. */
  const together = list.filter((a) => a.kind !== 'lut' && chosenCards.has(a.id)).length;
  // The handlers of a card outlive the render they were made in (a press ends in a later one),
  // so they read the list and the selection as they are when they are called.
  const live = useRef(list);
  live.current = list;
  const [cards] = useState<Pool>(() => {
    const carried = (id: ID): ID[] => {
      const picked = new Set(useUI.getState().poolSelection);
      const selected = live.current.flatMap((a) => (picked.has(a.id) ? [a.id] : []));
      return selected.length > 1 && selected.includes(id) ? selected : [id];
    };
    return {
      known,
      pick: (id, how) => {
        const ui = useUI.getState();
        const ids = live.current.map((a) => a.id);
        setChosen(null);
        ui.set({ poolSelection: picked(ids, ui.poolSelection, anchor.current, id, how) });
        if (how !== 'range') anchor.current = id;
      },
      carried,
      placed: (id) => {
        const luts = new Set(live.current.flatMap((a) => (a.kind === 'lut' ? [a.id] : [])));
        return carried(id).filter((s) => !luts.has(s));
      },
    };
  });

  if (total === 0) {
    return (
      <div
        className="empty"
        // The first file takes the place of these buttons. Whoever is on one of them goes on at that file.
        // Asked for on focus and not on the press: that comes again when the browser's file dialog closes.
        onFocus={(e) => handFocus(e.target, () => pool.current && tilesIn(pool.current)[0])}
      >
        <FolderInput />
        <b>No media yet</b>
        {isPhone()
          ? 'Add the videos, pictures and sound of your film.'
          : 'Drop files anywhere in the window, or'}
        <div className="empty__ways">
          <Button variant="primary" icon={<Plus />} onClick={() => void cmd.importMedia()} off={refused}>
            Import media
          </Button>
          <RecordButton word />
        </div>
        <span style={{ fontSize: 11, color: 'var(--fg-3)', marginTop: 4 }}>
          Video · audio · images · .cube LUTs · .srt captions
        </span>
        <button
          className="lib__sample"
          onClick={() => void cmd.loadSample()}
          {...(refused && { ...tip(refused), ...offProps(refused) })}
        >
          <Sparkles /> No footage handy? Load a sample project
        </button>
      </div>
    );
  }
  return (
    <div
      className="pool"
      ref={pool}
      onPointerDown={(e) => {
        // A press beside the cards lets go of them.
        if (!(e.target as HTMLElement).matches('.pool__grid, .pool__head, .pool__head *')) return;
        setChosen(null);
        if (selection.length) useUI.getState().set({ poolSelection: [] });
      }}
    >
      <div className="lib__bar">
        <div className="field lib__search">
          <span className="field__prefix">
            <Search size={13} />
          </span>
          <input
            placeholder="Search media"
            dir="auto"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.stopPropagation()}
            aria-label="Search media"
          />
        </div>
        <ButtonRow label="Media tools">
          <MenuButton
            className="icon-btn"
            label={`Sort media: ${SORT_NAMES[sort]}`}
            align="end"
            items={sorts}
          >
            <ArrowDownNarrowWide />
          </MenuButton>
          <IconButton label="Import media" keys="mod+i" onClick={() => void cmd.importMedia()} off={refused}>
            <Plus />
          </IconButton>
          <RecordButton />
          {mayEdit && (
            <IconButton label="Remove unused media…" onClick={(e) => void removeUnusedMedia(e.currentTarget)}>
              <BrushCleaning />
            </IconButton>
          )}
        </ButtonRow>
      </div>
      <Chips label="Show">
        {(['all', 'video', 'audio', 'image', 'lut', 'compound'] as const).map((k) => {
          const n =
            k === 'all'
              ? total
              : k === 'compound'
                ? compounds.length
                : Object.values(assets).filter((a) => a.kind === k).length;
          if (k !== 'all' && n === 0) return null;
          return (
            <button key={k} className="chip" aria-pressed={filter === k} onClick={() => setFilter(k)}>
              {k === 'all' ? 'All' : k === 'lut' ? 'LUTs' : k[0].toUpperCase() + k.slice(1)}
              <span>{n}</span>
            </button>
          );
        })}
      </Chips>
      {list.length + shownCompounds.length === 0 ? (
        <NoMatch things="files" query={query} onClear={() => setQuery('')} />
      ) : (
        <TileGrid
          className="pool__grid"
          box={place.ref}
          onScroll={place.onScroll}
          role="grid"
          aria-label="Media"
          aria-multiselectable
          onSpace={(tile) => {
            if (tile.dataset.asset) cards.pick(tile.dataset.asset, 'toggle');
            else if (tile.dataset.seq) pickCompound(tile.dataset.seq);
          }}
          onKeyDown={(e, worked) => {
            // With a card in hand, the keys that act on a selection are about the files, and the
            // clips in the timeline keep theirs meanwhile. Ctrl+A is every file the pool shows.
            if (e.altKey) return;
            const from = e.target as HTMLElement;
            const card = from.closest<HTMLElement>('[data-asset]');
            if (e.ctrlKey || e.metaKey) {
              if (e.shiftKey || e.key.toLowerCase() !== 'a') return;
              e.preventDefault();
              e.stopPropagation();
              setChosen(null);
              useUI.getState().set({ poolSelection: shown });
              return;
            }
            if (!card || (e.key !== 'Delete' && e.key !== 'Backspace')) return;
            // Delete removes the selected files. With none selected it removes the card the
            // keyboard is on. A card that only kept the focus of a click which took it out of the
            // selection shows neither, and leaves the key to the clips selected in the timeline.
            const selected = selection.filter((id) => shown.includes(id));
            const chosen = selected.length ? selected : worked ? [card.dataset.asset!] : [];
            if (!chosen.length) return;
            e.preventDefault();
            e.stopPropagation();
            // The file that is open in the source monitor stays. Its card is selected by opening
            // it, and the keys pressed while it shows are about what is marked of it: Delete with
            // that file in mind is not a wish to lose the file.
            const ids = chosen.filter((id) => id !== useUI.getState().sourceAsset);
            // Held down, the key removes what it was pressed for and not what comes after it.
            if (e.repeat || !ids.length) return;
            const panel = card.closest<HTMLElement>('.lib');
            const ahead = tilesIn(e.currentTarget).filter(
              (t) =>
                !ids.includes(t.dataset.asset!) &&
                t.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING,
            ).length;
            void mayRemove(ids).then((ok) => {
              if (!ok) return;
              // The card goes with its file. The keyboard moves on to the card that takes its
              // place, or to the last one, or to the top of a pool that has none left to show.
              handFocus(card, () => {
                const left = panel ? tilesIn(panel) : [];
                return (
                  left[Math.min(ahead, left.length - 1)] ??
                  panel?.querySelector<HTMLElement>('input, button:not(:disabled)')
                );
              });
              removeAssets(ids);
            });
          }}
        >
          {shownCompounds.length > 0 && (
            <div className="pool__head" role="row">
              <div role="gridcell">
                <h3 className="lib__heading">
                  {foldable ? (
                    <button
                      className="pool__fold"
                      aria-expanded={!folded}
                      onClick={() => useUI.getState().set({ compoundsFolded: !folded })}
                    >
                      <ChevronDown aria-hidden />
                      Compound clips
                      {folded && <span>{shownCompounds.length}</span>}
                    </button>
                  ) : (
                    'Compound clips'
                  )}
                </h3>
                {unusedCompounds && mayEdit && (
                  <IconButton
                    label="Delete unused compound clips"
                    onClick={(e) => {
                      const panel = e.currentTarget.closest<HTMLElement>('.lib');
                      handFocus(e.currentTarget, () =>
                        panel?.querySelector<HTMLElement>('[data-tile][tabindex="0"], input'),
                      );
                      cmd.deleteUnusedSequences();
                    }}
                  >
                    <BrushCleaning />
                  </IconButton>
                )}
              </div>
            </div>
          )}
          {!folded &&
            shownCompounds.map((c) => (
              <CompoundCard
                key={c.seq}
                seq={c.seq}
                name={c.name}
                selected={chosen === c.seq && !selection.length}
                revealed={!!revealed?.mark && revealed.id === c.seq}
                known={knownCompounds.has(c.seq)}
                lost={lost}
                onPick={pickCompound}
                onCopied={showCopy}
              />
            ))}
          {shownCompounds.length > 0 && list.length > 0 && (
            <div className="pool__head" role="row">
              <div role="gridcell">
                <h3 className="lib__heading">Files</h3>
              </div>
            </div>
          )}
          {list.map((a) => (
            <AssetCard
              key={a.id}
              asset={a}
              revealed={!!revealed?.mark && revealed.id === a.id}
              selected={chosenCards.has(a.id)}
              many={chosenCards.has(a.id) ? together : 1}
              used={inUse.has(a.id)}
              pool={cards}
            />
          ))}
        </TileGrid>
      )}
    </div>
  );
}

/** What the pool can be sorted by, in the words of its menu. */
const SORT_NAMES: Record<PoolSort, string> = {
  added: 'Newest import first',
  name: 'Name',
  length: 'Longest first',
  date: 'Date of the file, oldest first',
};

/** How long a revealed card stays marked; the same as its animation in library.css. */
const REVEAL_MS = 1600;

// Kept outside the pool, which is not drawn while another tab is open.
const setQuery = (poolSearch: string): void => useUI.getState().set({ poolSearch });
const setFilter = (poolKind: PoolKind): void => useUI.getState().set({ poolKind });

/** What is not as it should be with the file of a card itself, in one line: see `fileNotice`. */
const flawOf = (media: TimelineMedia, asset: Asset): string | null =>
  asset.kind === 'video' || asset.kind === 'audio'
    ? fileNotice(asset, media.endOf(asset), media.pictures.ofFile(asset).length > 0)
    : null;

/**
 * One file of the pool. A card is drawn when something about its own file changes, so whatever it
 * says of other files, and of the project, comes to it as a yes or no or as a number.
 */
const AssetCard = memo(function AssetCard({
  asset,
  revealed,
  selected,
  many,
  used,
  pool,
}: {
  asset: Asset;
  revealed: boolean;
  selected: boolean;
  /** How many files its add button takes to the timeline. */
  many: number;
  /** Some clip of the project uses the file. */
  used: boolean;
  pool: Pool;
}) {
  const session = useSession();
  const meta = useSessionMeta();
  const refused = whyNoEdit(meta);
  const status = useMediaStatus(asset.id);
  // What this browser cannot decode of the file is asked of this file alone: the verdict on another
  // one is not this card's. It is known once the timeline has opened the file, so for files that
  // have a clip there.
  const fault = useSyncExternalStore(session.thumbs.subscribeFaults, () => session.thumbs.fault(asset.id));
  // A file that was cut off or is damaged has a picture and a sound, but not all of them.
  const flaw = useSyncExternalStore(session.thumbs.subscribeFaults, () => flawOf(session.thumbs, asset));
  // Only a file that has just come into the pool arrives; one the pool shows again is simply there.
  const [added] = useState(() => !pool.known.has(asset.id));
  useEffect(() => void pool.known.add(asset.id), [pool, asset.id]);
  const available = mediaAvailable(asset, status, meta.shared);
  // Somebody else is sending it: it is on its way, and not offline.
  const arriving = useArrival(asset.id);
  const arrival = available ? undefined : arriving;
  const offline = useOfflineNotice(asset);
  // A file this device could not keep goes with the page, unless the server has it by then: it is
  // asked whether the file could be had without the copy here.
  const unkept = status.unsaved === 'failed' && !mediaAvailable(asset, { local: false }, meta.shared);
  const Icon =
    asset.kind === 'audio'
      ? AudioLines
      : asset.kind === 'image'
        ? ImageIcon
        : asset.kind === 'lut'
          ? Wand2
          : Film;

  /** What a double-click on the card does, and Enter while it has the keyboard. */
  const open = () => {
    if (asset.kind === 'lut') cmd.applyLut(asset.id);
    // The marks of a file and the bar under it are nothing for a finger.
    else if (!isPhone()) cmd.openSource(asset.id);
  };
  /** The files a drag or the add button of this card takes to the timeline: see `Pool.placed`. */
  const placed = (): Asset[] => {
    const assets = session.store.get().assets;
    return pool.placed(asset.id).flatMap((id) => (assets[id] ? [assets[id]] : []));
  };
  /** Add the card's file at the playhead, or every selected file when it is one of them. */
  const add = () => {
    const files = placed();
    if (files.length > 1) cmd.addAssets(files);
    else if (files.length) cmd.addAsset(files[0]);
  };

  return (
    <div
      className="asset"
      role="row"
      aria-label={asset.name}
      aria-selected={selected}
      data-tile
      data-asset={asset.id}
      data-kind={asset.kind}
      data-offline={!available && !arrival}
      data-revealed={revealed || undefined}
      data-added={added || undefined}
      onPointerDown={(e) => {
        if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
        const how = e.shiftKey ? 'range' : e.ctrlKey || e.metaKey ? 'toggle' : 'only';
        // A press on a card that is not selected selects it at once, so that the drag it may
        // become carries it. One on a selected card leaves the selection to be dragged, and
        // selects the card alone only if it stays a click.
        if (how !== 'only' || !selected) pool.pick(asset.id, how);
        // A LUT is dragged onto a clip, by itself. Any other card takes the selected files that
        // become clips, and the timeline lays them down one after another.
        const [first, ...rest] = asset.kind === 'lut' ? [asset.id] : pool.placed(asset.id);
        beginDrag(
          e,
          { kind: 'asset', assetId: first, rest },
          rest.length ? `${rest.length + 1} files` : asset.name,
          () => {
            if (how === 'only' && selected) pool.pick(asset.id, 'only');
          },
        );
      }}
      onDoubleClick={(e) => {
        if (!(e.target as HTMLElement).closest('button')) open();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.target === e.currentTarget) open();
      }}
      onContextMenu={(e) => {
        // The menu is about what is selected. Asked for on a card outside the selection, it is
        // about that card, which becomes the selection.
        if (!selected) pool.pick(asset.id, 'only');
        const edit = editEntry(whyNoEdit(session.getMeta()));
        const ids = pool.carried(asset.id);
        if (ids.length > 1) {
          const files = placed();
          openContextMenu(e, [
            files.length > 0 &&
              edit({
                label:
                  files.length > 1
                    ? `Add ${files.length} files to timeline`
                    : `Add “${files[0].name}” to timeline`,
                onSelect: add,
              }),
            files.length > 0 && 'separator',
            edit({
              label: `Remove ${ids.length} files…`,
              danger: true,
              onSelect: () => void mayRemove(ids).then((ok) => ok && removeAssets(ids)),
            }),
          ]);
          return;
        }
        // The one clip that is selected in the timeline can be given this file in place of its
        // own. Whether the two fit is for the command to say, with the reason, when it is asked.
        const project = session.store.get();
        const target =
          asset.kind !== 'lut' && session.canEdit ? replaceTarget(project, useUI.getState().selection) : null;
        openContextMenu(e, [
          edit(
            asset.kind === 'lut'
              ? { label: 'Apply to selected clips', onSelect: () => cmd.applyLut(asset.id) }
              : { label: 'Add to timeline', onSelect: () => cmd.addAsset(asset) },
          ),
          target !== null && project.clips[target].assetId !== asset.id
            ? {
                label: 'Replace selected clip with this',
                onSelect: () => cmd.replaceClip(target, asset.id),
              }
            : null,
          asset.kind !== 'lut'
            ? {
                label: 'Open in source monitor',
                wide: true,
                onSelect: () => cmd.openSource(asset.id),
              }
            : null,
          asset.kind === 'video' && asset.hasVideo && asset.hasAudio
            ? edit({
                label: 'Add video only',
                onSelect: () => cmd.addAsset(asset, { only: 'video' }),
              })
            : null,
          asset.kind === 'video' && asset.hasVideo && asset.hasAudio
            ? edit({
                label: 'Add audio only',
                onSelect: () => cmd.addAsset(asset, { only: 'audio' }),
              })
            : null,
          edit({
            label: available ? 'Replace media…' : 'Relink media…',
            onSelect: () => void cmd.replaceMedia(asset.id),
          }),
          status.transferError
            ? {
                label: status.partUnread ? 'Try again' : asset.uploaded ? 'Retry download' : 'Retry upload',
                onSelect: () => session.retryTransfer(asset.id),
              }
            : null,
          status.proxying !== null
            ? { label: 'Cancel proxy', onSelect: () => session.media.cancelProxy(asset.id) }
            : status.proxy
              ? {
                  label: 'Delete proxy',
                  onSelect: () => void session.media.removeProxy(asset.id),
                }
              : status.proxyError === NO_CLEAR_PROXY
                ? { label: 'Create proxy', off: 'A proxy would lose the transparency.' }
                : session.canProxy(asset)
                  ? {
                      label: 'Create proxy',
                      onSelect: () => void session.createProxy(asset.id),
                    }
                  : null,
          'separator',
          edit({
            label: used ? 'Remove (and its clips)' : 'Remove from project',
            danger: true,
            onSelect: () => removeAssets([asset.id]),
          }),
        ]);
      }}
    >
      <div className="asset__cell" role="gridcell">
        <div className={cx('asset__thumb', asset.height > asset.width && 'asset__thumb--tall')}>
          {asset.thumb ? <img src={asset.thumb} alt="" draggable={false} /> : <Icon />}
          {asset.duration > 0 && <span className="asset__dur mono">{formatClock(asset.duration)}</span>}
          <span className="asset__status">
            {status.transferError ? (
              <button
                className="asset__retry hit"
                aria-label={`${status.transferError}: ${asset.name}. Retry now`}
                onClick={() => session.retryTransfer(asset.id)}
                {...tip(`${status.transferError}. Click to retry now.`)}
              >
                <CircleAlert style={{ color: 'var(--red)' }} />
              </button>
            ) : status.uploading !== null ? (
              <span {...tip(`Uploading ${Math.round(status.uploading * 100)}%`)}>
                <CloudUpload />
              </span>
            ) : status.downloading !== null ? (
              <span {...tip(`Downloading ${Math.round(status.downloading * 100)}%`)}>
                <CloudDownload />
              </span>
            ) : status.proxying !== null ? (
              <span {...tip(`Making proxy ${Math.round(status.proxying * 100)}%`)}>
                <Gauge />
              </span>
            ) : status.proxyError ? (
              <span {...tip(status.proxyError)}>
                <CircleAlert style={{ color: 'var(--red)' }} />
              </span>
            ) : unkept ? (
              <span {...tip('Not saved on this device: it is gone after a reload')}>
                <CircleAlert style={{ color: 'var(--amber)' }} />
              </span>
            ) : status.unsaved === 'saving' ? (
              <span {...tip('Saving to this device…')}>
                <HardDriveDownload />
              </span>
            ) : arrival ? (
              <span role="img" aria-label={arrivalNotice(arrival)} {...tip(arrivalNotice(arrival))}>
                <CloudUpload />
              </span>
            ) : !available ? (
              <span role="img" aria-label={offline} {...tip(offline)}>
                <CloudOff style={{ color: 'var(--amber)' }} />
              </span>
            ) : null}
            {(fault || flaw) && available && (
              <span
                className="asset__fault"
                role="img"
                aria-label={fault ? decodeNotice(asset, fault) : flaw!}
                {...tip(fault ? decodeNotice(asset, fault) : flaw!)}
              >
                <FileWarning style={{ color: 'var(--amber)' }} />
              </span>
            )}
          </span>
          {(asset.hdr || status.proxy || used) && (
            <span className="asset__badges">
              {used && (
                <span
                  className="asset__used"
                  role="img"
                  aria-label="Used in the timeline"
                  {...tip('Used in the timeline')}
                >
                  <Check />
                </span>
              )}
              {asset.hdr && <span className="asset__hdr badge">HDR</span>}
              {status.proxy && (
                <span
                  className="asset__proxy badge"
                  {...tip(
                    meta.proxies
                      ? 'A lighter copy that plays more smoothly. The export uses the original.'
                      : 'A lighter copy that plays more smoothly. It is not used now: previewing from proxies is switched off.',
                  )}
                  data-off={!meta.proxies}
                >
                  Proxy
                </span>
              )}
            </span>
          )}
          {(status.uploading !== null || status.downloading !== null || status.proxying !== null) && (
            <div className="asset__progress">
              <i
                style={{
                  width: `${Math.round((status.uploading ?? status.downloading ?? status.proxying ?? 0) * 100)}%`,
                }}
              />
            </div>
          )}
          {arrival && (
            <div className="asset__progress" data-theirs>
              <i style={{ width: `${arrival.percent}%` }} />
            </div>
          )}
          {asset.kind !== 'lut' && (
            <button
              className="asset__add hit"
              onClick={add}
              aria-label={
                many > 1 ? `Add ${many} selected files to timeline` : `Add ${asset.name} to timeline`
              }
              {...tip(
                refused ?? (many > 1 ? `Add the ${many} selected files at playhead` : 'Add at playhead'),
              )}
              {...(refused && offProps(refused))}
            >
              <Plus />
            </button>
          )}
        </div>
        <div className="asset__name" dir="auto" title={asset.name}>
          {asset.name}
        </div>
        <div className="asset__meta mono">
          {asset.kind === 'video' || asset.kind === 'image'
            ? `${asset.width}×${asset.height}`
            : asset.kind === 'audio'
              ? `${(asset.audioSampleRate / 1000).toFixed(1)} kHz`
              : '3D LUT'}
          {asset.fps > 0 && ` · ${Number.isInteger(asset.fps) ? asset.fps : asset.fps.toFixed(2)}`}
          <span>{formatBytes(asset.size)}</span>
        </div>
      </div>
    </div>
  );
});
