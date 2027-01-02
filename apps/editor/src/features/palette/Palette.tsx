import { Search } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { EFFECTS, formatTimecode, HIDE_AREA, LOOKS, rootOf, TRANSITIONS } from '@tandem/core';
import { useProject } from '../../session/hooks';
import { cmd } from '../../state/commands';
import { COMMANDS, type Command } from '../../state/shortcuts';
import { cx, Dialog, Kbd } from '../../ui/core';
import { useKeepClear, useLayer } from '../../ui/layers';
import { TEXT_PRESETS } from '../library/titles';
import { find, type Findable } from '../search/find';
import { asCommand, asEffect, asLook, asTitle, asTransition } from '../search/things';
import { NoMatch } from '../search/NoMatch';
import { shortcutsFor } from './shortcutList';
import './palette.css';

interface Item {
  id: string;
  title: string;
  /** The same as it is shown, where a text of somebody is part of it. */
  shown?: ReactNode;
  /** What it is looked for as: a look, an effect or a title by its own name, without the words before it. */
  as: Findable;
  group: string;
  keys?: string;
  run: () => void;
}

/** What is listed only once it is looked for: the things of the library. */
const LATER = /^(look|fx|tr|title):/;
/** How many are shown: whoever has not found it among these types another word. */
const MOST = 60;

/** The names are enough here: descriptions would fill the list with what is only mentioned. */
const byName = ({ key, name, under }: Findable): Findable => ({ key, name, under });

export function CommandPalette({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const backdropRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const listRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const optionId = (item: Item) => `${listId}${item.id}`;
  // Markers are the main timeline's, whichever timeline is open: choosing one goes back there.
  const markers = useProject((p) => rootOf(p).markers);
  const settings = useProject((p) => p.settings);

  const items = useMemo<Item[]>(() => {
    const base: Item[] = COMMANDS.filter((c) => c.id !== 'palette').map((c: Command) => ({
      id: c.id,
      title: c.title,
      as: asCommand(c),
      group: c.group,
      keys: c.keys?.[0],
      run: c.run,
    }));
    const mk: Item[] = Object.values(markers)
      .sort((a, b) => a.frame - b.frame)
      .map((m) => ({
        id: `mk:${m.id}`,
        title: `Go to marker: ${m.name}`,
        shown: (
          <>
            Go to marker: <bdi>{m.name}</bdi>
          </>
        ),
        as: { key: `mk:${m.id}`, name: m.name, under: ['marker:*'] },
        group: formatTimecode(m.frame, settings),
        run: () => cmd.seekMain(m.frame),
      }));
    /** Something the library has as well, by its own name and the words of its kind. */
    const thing = (as: Findable, what: string, group: string, run: () => void): Item => ({
      id: as.key,
      title: `Add ${what}: ${as.name}`,
      as: byName(as),
      group,
      run,
    });
    // Equal ones stay in this order, so a command comes before a thing that is called the same.
    return [
      ...base,
      ...mk,
      ...LOOKS.map((l) => thing(asLook(l), 'look', 'Looks', () => cmd.applyLook(l.id))),
      // To hide an area is a command of its own, under Commands.
      ...EFFECTS.filter((e) => e.id !== HIDE_AREA).map((e) =>
        thing(asEffect(e), 'effect', 'Effects', () => cmd.applyEffect(e.id)),
      ),
      ...TRANSITIONS.map((t) =>
        thing(asTransition(t), 'transition', 'Transitions', () => cmd.applyTransition(t.id)),
      ),
      ...TEXT_PRESETS.map((t) => thing(asTitle(t), 'title', 'Titles', () => cmd.addPreset(t))),
    ];
  }, [markers, settings]);

  const results = useMemo(
    () =>
      query.trim() ? find(items, query, (i) => i.as).slice(0, MOST) : items.filter((i) => !LATER.test(i.id)),
    [items, query],
  );

  // The list can get shorter under the highlight without a word being typed (someone else removes
  // a marker): the highlight is then drawn on the last entry, and that is the one Enter runs.
  const within = (i: number) => Math.max(0, Math.min(results.length - 1, i));
  const highlighted = within(active);

  // Typing leaves the highlight on the first entry, which may be one the list was scrolled away from.
  useEffect(() => {
    listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [highlighted, query]);

  const run = (item: Item | undefined) => {
    if (!item) return;
    // The palette is out of the page before the command starts, and the command starts within the
    // press that chose it. A dialog the command opens finds the keyboard back where the palette
    // was called from, and a file chooser is asked for by the person's own press, which is the
    // one kind of asking a browser is sure to grant.
    flushSync(onClose);
    item.run();
  };

  // The palette owns the keyboard from the moment it opens, wherever focus happens to be: every
  // key is either one of its own or text for the search field, and none reaches the editor's
  // shortcuts behind it.
  useKeepClear(panelRef);
  useLayer(backdropRef, true, (e) => {
    e.stopPropagation();
    // Enter and the arrows belong to the input method while it is composing.
    if (e.isComposing) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((a) => within(within(a) + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => within(within(a) - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (!e.repeat) run(results[highlighted]);
    } else if (e.key === 'Escape') onClose();
    else if (e.key === 'Tab') e.preventDefault();
    else inputRef.current?.focus();
  });
  useLayoutEffect(() => inputRef.current?.focus(), []);

  return createPortal(
    <div
      ref={backdropRef}
      className="palette-backdrop"
      onPointerDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div ref={panelRef} className="palette" role="dialog" aria-modal="true" aria-label="Command palette">
        <div className="palette__input">
          <Search />
          {/* Focus stays in the field while the arrow keys walk the list: the field says which
              entry is the highlighted one, so that it is read out as the highlight moves. */}
          <input
            ref={inputRef}
            role="combobox"
            aria-label="Search commands"
            aria-autocomplete="list"
            aria-expanded={results.length > 0}
            aria-controls={listId}
            aria-activedescendant={results[highlighted] && optionId(results[highlighted])}
            value={query}
            placeholder="Search commands, titles, effects, transitions, markers…"
            onChange={(e) => {
              // In one update with the text: the list a key meets next has its first entry
              // highlighted, however soon after the letter that key comes.
              setQuery(e.target.value);
              setActive(0);
            }}
          />
          <Kbd keys="escape" />
        </div>
        <div className="palette__list" ref={listRef}>
          {results.length === 0 && (
            <NoMatch things="commands" query={query} onClear={() => setQuery('')} className="palette__none" />
          )}
          <div id={listId} role="listbox" aria-label="Commands">
            {results.map((item, i) => (
              <button
                key={item.id}
                id={optionId(item)}
                type="button"
                role="option"
                tabIndex={-1}
                aria-selected={i === highlighted}
                className="palette__item"
                data-active={i === highlighted}
                onPointerMove={() => setActive(i)}
                onClick={() => run(item)}
              >
                <span className="palette__title">{item.shown ?? item.title}</span>
                <span className="palette__group">{item.group}</span>
                {item.keys && <Kbd keys={item.keys} />}
              </button>
            ))}
          </div>
        </div>
        {/* How much the search found, for someone who cannot see the list grow and shrink. */}
        <div className="sr-only" role="status">
          {results.length === 0
            ? 'No commands match'
            : `${results.length} ${results.length === 1 ? 'command' : 'commands'}`}
        </div>
      </div>
    </div>,
    document.body,
  );
}

export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState('');
  const sections = useMemo(() => shortcutsFor(query), [query]);
  const found = sections.reduce((n, s) => n + s.rows.length, 0);
  return (
    <Dialog title="Keyboard shortcuts" onClose={onClose} wide reads>
      <div className="shortcuts__search">
        <div className="field">
          <span className="field__prefix">
            <Search size={13} />
          </span>
          <input
            value={query}
            placeholder="Search shortcuts"
            aria-label="Search shortcuts"
            spellCheck={false}
            // Escape empties the field before it closes the dialog.
            data-dirty={query ? '' : undefined}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Escape') setQuery('');
              // The page keys go through the list from here by themselves. The arrows would only move
              // the caret to an end of the line.
              const by = { ArrowDown: 48, ArrowUp: -48 }[e.key];
              if (!by) return;
              e.preventDefault();
              e.currentTarget.closest('.dialog__body')?.scrollBy({ top: by });
            }}
          />
        </div>
      </div>
      {found === 0 && (
        <NoMatch things="shortcuts" query={query} onClear={() => setQuery('')} className="palette__none" />
      )}
      <div className="shortcuts">
        {sections.map((section) => (
          <section key={section.title}>
            <h3>{section.title}</h3>
            {section.note && <p className="shortcuts__note">{section.note}</p>}
            {section.rows.map((row) => (
              <div key={row.command ?? row.title} className="shortcut">
                <span>{row.title}</span>
                <span className={cx('shortcut__keys', row.how && 'muted')}>
                  {row.how}
                  {row.keys?.map((k) => (
                    <Kbd key={k} keys={k} />
                  ))}
                </span>
              </div>
            ))}
          </section>
        ))}
      </div>
      <div className="sr-only" role="status">
        {query.trim() &&
          (found ? `${found} ${found === 1 ? 'shortcut' : 'shortcuts'}` : 'No shortcuts match')}
      </div>
    </Dialog>
  );
}
