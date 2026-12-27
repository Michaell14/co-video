/** A compound clip in the media pool: a card like that of a file, opened instead of played. */
import { Check, CopyPlus, FolderOpen, Pencil, Plus, SquareStack, Trash2 } from 'lucide-react';
import { memo } from 'react';
import { formatClock, framesToSeconds, sequenceSpan, type Clip, type ID } from '@tandem/core';
import { useProject, useSession, useSessionMeta } from '../../session/hooks';
import { cmd } from '../../state/commands';
import { usesOf } from '../../state/sequences';
import { whyNoEdit } from '../../state/why';
import { cx, openContextMenu, tip } from '../../ui/core';
import { beginDrag } from '../../ui/dnd';
import { usingKeyboard } from '../../ui/layers';
import { editEntry } from '../timeline/access';
import { renameCompound } from '../timeline/renameCompound';
import { posterOf, timesUsed, usesText } from './compounds';

/** The cards of the pool around `card`, in the order they are shown. */
const cardsBeside = (card: HTMLElement): HTMLElement[] =>
  Array.from(card.closest('.pool')?.querySelectorAll<HTMLElement>('[data-tile]') ?? []);

/**
 * Delete the compound clip of `card`, which may ask first. The card goes with it: someone at the
 * keyboard carries on at the card that takes its place, or at the search when none is left.
 */
async function removeCompound(seq: ID, card: HTMLElement): Promise<void> {
  const pool = card.closest<HTMLElement>('.pool');
  const at = cardsBeside(card).indexOf(card);
  await cmd.deleteSequence(seq);
  requestAnimationFrame(() => {
    if (card.isConnected || !usingKeyboard() || !pool?.isConnected) return;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const left = Array.from(pool.querySelectorAll<HTMLElement>('[data-tile]'));
    (left[Math.min(at, left.length - 1)] ?? pool.querySelector<HTMLElement>('input'))?.focus();
  });
}

export const CompoundCard = memo(function CompoundCard({
  seq,
  name,
  selected,
  revealed,
  known,
  lost,
  onPick,
  onCopied,
}: {
  seq: ID;
  name: string;
  selected: boolean;
  revealed: boolean;
  /** It was there when the pool was opened, or has been shown since: it does not arrive again. */
  known: boolean;
  /** The clips of the project that wait for a track: they use what they show. */
  lost: readonly Clip[];
  onPick: (seq: ID) => void;
  /** A copy of it was made, which the pool is to point at. */
  onCopied: (seq: ID) => void;
}) {
  const session = useSession();
  useSessionMeta();
  const mayEdit = session.canEdit;
  // Each asked for by itself, so that a card is drawn again when its own answer changes.
  const uses = useProject((p) => timesUsed(p, seq, lost));
  const poster = useProject((p) => posterOf(p, seq));
  const open = useProject((p) => p.seq === seq);
  // As long as the clip that a drag or the add button makes of it.
  const seconds = useProject((p) => {
    const span = sequenceSpan(p, seq);
    return span ? framesToSeconds(span.end - span.start, p.settings) : 0;
  });
  const length = seconds > 0 ? formatClock(seconds) : null;

  return (
    <div
      className="compound"
      role="row"
      aria-label={`${name}, compound clip`}
      aria-selected={selected}
      data-tile
      data-seq={seq}
      data-open={open || undefined}
      data-revealed={revealed || undefined}
      data-added={!known || undefined}
      onPointerDown={(e) => {
        if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
        onPick(seq);
        beginDrag(e, { kind: 'compound', seq }, name);
      }}
      onDoubleClick={(e) => {
        if (!(e.target as HTMLElement).closest('button')) cmd.openSequence(seq);
      }}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
        if (e.key === 'Enter') {
          cmd.openSequence(seq);
          return;
        }
        if (e.key !== 'Delete' && e.key !== 'Backspace') return;
        // A card that is worked from the keyboard, or that is the selected one, has the key: the
        // clips selected in the timeline keep theirs meanwhile.
        if (!selected && !e.currentTarget.matches(':focus-visible')) return;
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) void removeCompound(seq, e.currentTarget);
      }}
      onContextMenu={(e) => {
        onPick(seq);
        const card = e.currentTarget;
        const edit = editEntry(whyNoEdit(session.getMeta()));
        openContextMenu(e, [
          !open && { label: 'Open', onSelect: () => cmd.openSequence(seq) },
          edit({
            label: 'Add at the playhead',
            onSelect: () => cmd.addCompound(seq),
          }),
          'separator',
          edit({ label: 'Rename…', onSelect: () => renameCompound(seq) }),
          edit({
            label: 'Duplicate',
            onSelect: () => {
              const copy = cmd.duplicateSequence(seq);
              if (copy) onCopied(copy);
            },
          }),
          'separator',
          edit({
            // It asks first when a clip shows it, be that one inside another that is not used itself.
            label: usesOf(session.store.get(), seq, session.store.hiddenClips()) ? 'Delete…' : 'Delete',
            danger: true,
            onSelect: () => void removeCompound(seq, card),
          }),
        ]);
      }}
    >
      <div className="asset__cell" role="gridcell">
        <div className="asset__thumb">
          {poster ? <img src={poster} alt="" draggable={false} /> : <SquareStack />}
          {length && <span className="asset__dur mono">{length}</span>}
          {mayEdit && (
            <button
              className="asset__add hit"
              onClick={() => cmd.addCompound(seq)}
              aria-label={`Add ${name} to timeline`}
              {...tip('Add at playhead')}
            >
              <Plus />
            </button>
          )}
          {/* How often it is used is read out with what stands under the picture. */}
          {uses > 0 && (
            <span className="asset__used" aria-hidden>
              <Check />
            </span>
          )}
        </div>
        <div className="asset__name" title={name}>
          <SquareStack aria-hidden />
          <span dir="auto">{name}</span>
        </div>
        <div className={cx('asset__meta', !uses && 'compound__unused')}>
          {usesText(uses)}
          {open && <span className="compound__open">Open</span>}
        </div>
      </div>
    </div>
  );
});
