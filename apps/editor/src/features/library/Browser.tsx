/** What the tabs of the library with a search have in common: the field, the filters under it, and the way on to the other tabs. */
import { Search } from 'lucide-react';
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useUI } from '../../state/ui';
import { Chips } from '../../ui/core';
import { handFocus } from '../../ui/layers';
import { usePlace } from '../editor/places';
import { find, type Findable } from '../search/find';
import { countIn, SEARCHED, type SearchedTab } from '../search/things';

/** The tabs as the way on to them names them. */
const TAB_NAMES: Record<SearchedTab, string> = {
  text: 'Titles',
  looks: 'Looks',
  effects: 'Effects',
  transitions: 'Transitions',
};

/** Takes away what is typed into the search that these tabs share. */
export const clearSearch = (): void => useUI.getState().set({ librarySearch: '' });

/** The filter that lets everything through. */
export const ALL = 'all';

export interface Kind {
  id: string;
  label: string;
}

/** What a tab shows of its things: those that are meant by what was typed, of the kind that is chosen. */
export function useBrowser<T>(
  items: readonly T[],
  as: (item: T) => Findable,
  kindOf: (item: T) => string,
): {
  query: string;
  kind: string;
  setKind: (kind: string) => void;
  found: T[];
  list: T[];
  narrowed: boolean;
} {
  const query = useUI((s) => s.librarySearch);
  const [kind, setKind] = useState(ALL);
  const found = useMemo(() => find(items, query, as), [items, query, as]);
  const list = useMemo(
    () => (kind === ALL ? found : found.filter((item) => kindOf(item) === kind)),
    [found, kind, kindOf],
  );
  return { query, kind, setKind, found, list, narrowed: !!query.trim() || kind !== ALL };
}

/** The search field. What is typed holds for every tab that has one: see `LeadsOn`. */
export function SearchBar({ things, count }: { things: string; count?: number }) {
  const query = useUI((s) => s.librarySearch);
  const search = (librarySearch: string): void => useUI.getState().set({ librarySearch });
  return (
    <div className="lib__bar">
      <div className="field lib__search">
        <span className="field__prefix">
          <Search size={13} />
        </span>
        <input
          placeholder={count ? `Search ${count} ${things}` : `Search ${things}`}
          dir="auto"
          value={query}
          spellCheck={false}
          onChange={(e) => search(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            // On to the first of what was found, over the filters, which Tab goes through.
            if ((e.key === 'ArrowDown' || e.key === 'Enter') && !e.nativeEvent.isComposing) {
              const first = e.currentTarget.closest('.pool')?.querySelector<HTMLElement>('[data-tile]');
              // The same press would go on to the tile, and apply it.
              if (first) e.preventDefault();
              first?.focus();
              return;
            }
            // Escape empties the field first, and then leaves it.
            if (e.key !== 'Escape') return;
            if (query) search('');
            else e.currentTarget.blur();
          }}
          aria-label={`Search ${things}`}
        />
      </div>
    </div>
  );
}

export function KindChips({
  kinds,
  value,
  onChange,
}: {
  kinds: readonly Kind[];
  value: string;
  onChange: (kind: string) => void;
}) {
  return (
    <Chips label="Show">
      {[{ id: ALL, label: 'All' }, ...kinds].map((k) => (
        <button key={k.id} className="chip" aria-pressed={value === k.id} onClick={() => onChange(k.id)}>
          {k.label}
        </button>
      ))}
    </Chips>
  );
}

/** Holds the filters and what is found. What fits best comes first, so other words begin at the top again. */
export function Results({ children }: { children: ReactNode }) {
  const query = useUI((s) => s.librarySearch);
  const tab = useUI((s) => s.libraryTab);
  const place = usePlace<HTMLDivElement>(`library ${tab}`, query);
  const box = place.ref;
  const sought = useRef(query);
  useLayoutEffect(() => {
    if (sought.current !== query && box.current) box.current.scrollTop = 0;
    sought.current = query;
  }, [box, query]);
  return (
    <div
      className="lib__scroll"
      ref={box}
      onScroll={place.onScroll}
      data-searched={query.trim() ? '' : undefined}
    >
      {children}
    </div>
  );
}

/** How much a search has left, for someone who cannot see the grid get shorter. */
export function FoundStatus({ said }: { said: string | null }) {
  return (
    <div className="sr-only" role="status">
      {said}
    </div>
  );
}

/**
 * Where else in the library there is something for what was typed: "vintage" typed among the effects
 * leads on to the looks. A press goes there and takes the words along.
 */
export function LeadsOn({ tab }: { tab: SearchedTab }) {
  const query = useUI((s) => s.librarySearch);
  const others = useMemo(
    () =>
      query.trim()
        ? SEARCHED.flatMap((t) => {
            const n = t === tab ? 0 : countIn(t, query);
            return n ? [{ tab: t, n }] : [];
          })
        : [],
    [tab, query],
  );
  if (!others.length) return null;
  return (
    <div className="lib__also" role="group" aria-label="Also found in">
      <span aria-hidden>Also found in</span>
      {others.map((o) => (
        <button
          key={o.tab}
          className="chip"
          onClick={(e) => {
            // The keyboard goes on to the first of what was found there.
            const panel = e.currentTarget.closest('.panel');
            handFocus(e.currentTarget, () => panel?.querySelector<HTMLElement>('[data-tile]'));
            useUI.getState().set({ libraryTab: o.tab });
          }}
        >
          {TAB_NAMES[o.tab]} <span>{o.n}</span>
        </button>
      ))}
    </div>
  );
}
