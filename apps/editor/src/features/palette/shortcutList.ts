/** What the shortcuts dialog lists: the commands that have a key, and what is done with keys and the pointer besides. */
import { COMMANDS, MONITOR_KEYS } from '../../state/shortcuts';
import { find } from '../search/find';
import { asCommand } from '../search/things';

export interface ShortcutRow {
  title: string;
  /** Key combinations that do it, each by itself. */
  keys?: string[];
  /** How it is done with the pointer, or with keys that have no combination. */
  how?: string;
  /** The command it is, whose words it is found by. */
  command?: string;
  /** A command that does it under another name, whose words it is found by as well. */
  like?: string;
}

export interface ShortcutSection {
  title: string;
  /** What is to be known of all of its rows. */
  note?: string;
  rows: ShortcutRow[];
}

const byKeys = (rows: [title: string, ...keys: string[]][]): ShortcutRow[] =>
  rows.map(([title, ...keys]) => ({ title, keys }));
const byHand = (rows: [title: string, how: string][]): ShortcutRow[] =>
  rows.map(([title, how]) => ({ title, how }));

const REST: ShortcutSection[] = [
  {
    // While the source monitor is open these keys are its own. The commands cannot say so: a key
    // stands there once, with what it does over the timeline.
    title: 'Source monitor',
    note: 'Playing, stepping and marking work on the file while it is open.',
    rows: Object.entries(MONITOR_KEYS).flatMap(([keys, does]) =>
      does ? [{ title: does.title, keys: [keys], like: does.id }] : [],
    ),
  },
  {
    // Typing into a title and opening a compound clip are the viewer's: it takes these keys itself,
    // Enter only where no control has the keyboard. The commands are those of the keys that work
    // wherever the keyboard is.
    title: 'Titles',
    rows: byKeys([
      ['Type into the selected title', 'enter'],
      ['The same, wherever the keyboard is', 'f2'],
      ['End the typing', 'escape', 'mod+enter'],
    ]),
  },
  {
    title: 'List of captions',
    rows: byKeys([
      ['Go to the next line', 'enter'],
      ['Split the caption at the cursor', 'mod+enter'],
      ['Join it to the one before, at its start', 'backspace'],
      ['Break the line in it', 'shift+enter'],
      ['Leave the list', 'escape'],
    ]),
  },
  { title: 'Compound clips', rows: byKeys([['Open the selected compound clip', 'enter']]) },
  {
    title: 'Mouse',
    rows: byHand([
      ['Zoom timeline', 'Ctrl / ⌘ + scroll'],
      ['Scroll timeline', 'Shift + scroll'],
      ['Take a clip without what is linked to it', 'Alt + click'],
      ['Ripple trim', 'Alt + drag edge'],
      ['Roll edit', 'Ctrl / ⌘ + drag cut'],
      ['Split edit', 'Linked selection off, Ctrl / ⌘ + drag cut'],
      ['Slip a clip', 'Slip tool, drag'],
      ['Slide a clip between its neighbours', 'Slip tool, Ctrl / ⌘ + drag'],
      ['Duplicate clip', 'Alt + drop'],
      ['Insert between clips', 'Drop on the cut'],
      ['Insert elsewhere, overwrite on a cut', 'Ctrl / ⌘ + drop'],
      ['Put sounds in another order', 'Drop on a cut of their own track'],
      ['Overwrite with a sound alone', 'Ctrl / ⌘ + drop'],
      ['Close a gap', 'Click it, then Delete'],
      ['Replace a clip’s media', 'Alt + drop a file on it'],
      ['Move a keyframe', 'Drag its mark on the selected clip'],
      ['Clip volume', 'Drag the level line of a selected clip'],
      ['Volume keyframe', 'Ctrl / ⌘ + click the level line'],
      ['Crossfade two sounds', 'Drag a fade handle over the cut'],
      ['Track volume', 'Drag the volume line of the track'],
      ['Volume point of a track', 'Ctrl / ⌘ + click the volume line'],
      ['Remove a volume point', 'Double-click it'],
      ['Move a ramp point', 'Drag it in the inspector’s graph'],
      ['Add or remove a ramp point', 'Double-click the graph'],
      ['Source monitor to timeline', 'Drag the file’s name'],
      ['Type into a title', 'Double-click it in the viewer'],
      ['Open a compound clip', 'Double-click it'],
      ['Disable snapping', 'Hold Shift while dragging'],
      ['Fine control', 'Shift / Alt on number fields'],
      ['Reset a control', 'Double-click it'],
    ]),
  },
  {
    title: 'Sliders',
    rows: byHand([
      ['Move a step', 'Arrow keys'],
      ['Move ten steps', 'Shift + arrow keys'],
      ['Move a tenth of the range', 'Page Up / Page Down'],
      ['Go to either end', 'Home / End'],
      ['Reset to the default', 'Delete'],
    ]),
  },
];

/** What is no command and stands among those of a group: it lasts as long as the keys are held. */
const HELD: Record<string, ShortcutRow> = {
  Playback: { title: 'Creep at a quarter of the speed', how: 'Hold K, then J or L' },
};

function sections(): ShortcutSection[] {
  const groups = new Map<string, ShortcutRow[]>();
  for (const c of COMMANDS) {
    if (!c.keys?.length) continue;
    const rows = groups.get(c.group) ?? [];
    rows.push({ title: c.title, keys: c.keys.slice(0, 2), command: c.id });
    groups.set(c.group, rows);
  }
  const own = Array.from(groups, ([title, rows]) => ({
    title,
    rows: HELD[title] ? [...rows, HELD[title]] : rows,
  }));
  return [...own, ...REST];
}

/** The sections with what of them is meant by `query`, in their own order. Those with nothing go. */
export function shortcutsFor(query: string): ShortcutSection[] {
  const all = sections();
  const meant = new Set(
    find(
      all.flatMap((s) => s.rows.map((row) => ({ row, section: s.title }))),
      query,
      ({ row, section }) =>
        row.command
          ? asCommand({ id: row.command, title: row.title })
          : // Under "Titles" it says "the same": what a row is about can stand over it.
            {
              key: `row:${section}`,
              name: row.title,
              description: `${section} ${row.how ?? ''}`,
              under: row.like ? [`cmd:${row.like}`] : [],
            },
    ).map((f) => f.row),
  );
  return all.flatMap((s) => {
    const rows = s.rows.filter((row) => meant.has(row));
    return rows.length ? [{ ...s, rows }] : [];
  });
}
