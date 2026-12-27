/**
 * The marks while a project is open: what is remembered of them is put back, what somebody marks is
 * noted and kept (see `marks.ts` for how).
 */
import { fpsOf, retimedRange, type ID, type MarkedRange, type Project } from '@tandem/core';
import type { Session } from '../session/session';
import { storedMarks, storeMarks } from './marks';
import { markMain, rangeOfMain } from './sequences';
import { useUI, type SourceMarks } from './ui';

/** How long the marks have not changed before they are written, in milliseconds. */
const REST = 400;

/**
 * The entries of `marks` whose file has not left the project: `marks` itself when none has. A file
 * that was not there `before` either can still be on its way, as the project comes from the server.
 */
export function marksOfKnown(
  marks: Record<ID, SourceMarks>,
  before: Project['assets'],
  now: Project['assets'],
): Record<ID, SourceMarks> {
  const gone = Object.keys(marks).filter((id) => before[id] && !now[id]);
  if (!gone.length) return marks;
  return Object.fromEntries(Object.entries(marks).filter(([id]) => !gone.includes(id)));
}

/** The ends of the main timeline's range that were marked since the project was opened. */
let visit: { of: Session | null; in: boolean; out: boolean } = { of: null, in: false, out: false };

/**
 * Put a range on the timeline that is open, with the `ends` that somebody has just marked. That is
 * noted for `markedInThisVisit`; what is put back, or moves along with an edit, is not marked by it.
 */
export function mark(session: Session, range: MarkedRange | null, ...ends: ('in' | 'out')[]): void {
  session.player?.setRange(range);
  if (useUI.getState().seqPath.length) return;
  if (visit.of !== session) visit = { of: session, in: false, out: false };
  for (const end of ends) visit[end] = true;
}

/**
 * Whether the marked range of the main timeline is one that somebody marked since they opened the
 * project, both ends of it. Marks outlast a visit, and one from last week is not to decide by
 * itself how much of a film is exported.
 */
export function markedInThisVisit(session: Session): boolean {
  const { player } = session.getMeta();
  const range = rangeOfMain(useUI.getState().seqPath, player?.getState().range ?? null);
  return !!range && range.in !== null && range.out !== null && visit.of === session && visit.in && visit.out;
}

/**
 * Remember the marks of the project that is open for as long as it is, and put back what is
 * remembered of it. The timeline's go back once there is a timeline and a player to have them,
 * unless something has been marked by then. Returns what ends it.
 */
export function keepMarks(session: Session): () => void {
  const { store } = session;
  const stored = storedMarks(session.id);
  let line = stored.line ?? null;
  let back = false;
  let assets = store.get().assets;
  /** What was marked in files that have left the project since: an undo brings them back. */
  const taken: Record<ID, SourceMarks> = {};
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** The range as it was last seen: the player can be gone before this ends. */
  let range: MarkedRange | null = null;

  const player = () => session.getMeta().player ?? null;
  const marked = () => rangeOfMain(useUI.getState().seqPath, player()?.getState().range ?? null);

  /** Write what has changed, if anything has: another tab may have written since. */
  const save = () => {
    if (!timer) return;
    clearTimeout(timer);
    timer = null;
    // Until what is remembered has been put back there is nothing to say about it.
    if (!back) return;
    storeMarks(session.id, {
      ...(range && { line: { ...range, fps: fpsOf(store.get().settings) } }),
      files: useUI.getState().sourceMarks,
    });
  };
  const later = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(save, REST);
  };

  const putBack = () => {
    // What somebody marks while the project is still coming in is theirs, and newer.
    if (marked()) line = null;
    if (back || !player() || store.isEmpty()) return;
    back = true;
    if (line) {
      const { fps, ...range } = line;
      markMain(session, retimedRange(range, fpsOf(store.get().settings) / fps));
    }
    const { sourceMarks, set } = useUI.getState();
    if (stored.files) set({ sourceMarks: { ...stored.files, ...sourceMarks } });
  };

  const changed = () => {
    if (!player()) return;
    putBack();
    const now = marked();
    if (now === range) return;
    range = now;
    later();
  };
  let heard: ReturnType<typeof player> = null;
  let off: (() => void) | undefined;
  const listen = () => {
    if (heard === player()) return;
    off?.();
    heard = player();
    off = heard?.subscribe(changed);
    changed();
  };
  const offs = [
    session.subscribe(listen),
    store.subscribe(() => {
      const now = store.get().assets;
      if (now !== assets) {
        const { sourceMarks, set } = useUI.getState();
        const left = marksOfKnown(sourceMarks, assets, now);
        for (const [id, marks] of Object.entries(sourceMarks)) if (!left[id]) taken[id] = marks;
        const again = Object.entries(taken).filter(([id]) => now[id] && !assets[id]);
        assets = now;
        if (left !== sourceMarks || again.length)
          set({ sourceMarks: { ...left, ...Object.fromEntries(again) } });
      }
      putBack();
    }),
    useUI.subscribe((s, was) => {
      if (s.sourceMarks !== was.sourceMarks) later();
      if (s.seqPath !== was.seqPath) changed();
    }),
  ];
  listen();
  window.addEventListener('pagehide', save);
  return () => {
    save();
    window.removeEventListener('pagehide', save);
    off?.();
    for (const end of offs) end();
    // The next project starts with nothing kept of this one.
    useUI.getState().set({ sourceMarks: {} });
  };
}
