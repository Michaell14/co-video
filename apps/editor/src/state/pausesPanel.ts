/**
 * What the panel "Remove pauses" stands for and what is set in it, for the panel itself and for the
 * lanes, which mark the pauses while it is open. Nothing of it is in the project: how long a pause has to
 * be is kept for as long as the page is open, and which ones stay for as long as the panel is.
 */
import { create } from 'zustand';
import {
  clipEnd,
  DEFAULT_PAUSES,
  pauseFiles,
  type ID,
  type PausePlace,
  type PausePlan,
  type PauseRequest,
  type Project,
} from '@tandem/core';
import { useProject, useSession } from '../session/hooks';
import type { Session } from '../session/session';
import { useSpeech } from '../session/useSpeech';
import { hearPauses, pausesIn } from './pauses';
import { useUI } from './ui';
import { work, workNow } from './working';

interface PausesPanel {
  /** Where pauses are looked for; null while the panel is closed. */
  place: PausePlace | null;
  shortest: number;
  room: number;
  /** The pauses that stay, by their ids. */
  keep: ReadonlySet<string>;
  /** Pictures that are cut with the voice though nothing says that they belong to it. */
  along: readonly ID[];
  /** The pause that was heard last, or that the keyboard is on. */
  at: string | null;
  /** Somebody has given the listening up. It begins again when they ask. */
  stopped: boolean;
  /** It is being listened to for the panel. */
  listening: boolean;
}

export const usePauses = create<PausesPanel>(() => ({
  place: null,
  ...DEFAULT_PAUSES,
  keep: new Set(),
  along: [],
  at: null,
  stopped: false,
  listening: false,
}));

const FRESH = { keep: new Set<string>(), along: [], at: null, stopped: false };

/** Which project the panel is open in, and what ends when it closes. */
let of: Session | null = null;
let leave = (): void => {};

export function openPauses(s: Session, place: PausePlace): void {
  closePauses();
  of = s;
  // It is about the timeline that is looked at: it closes when another one is opened, and with the project.
  const looking = s.store.looking();
  const off = s.store.subscribe(() => {
    if (s.store.looking() !== looking) closePauses();
  });
  s.closing.signal.addEventListener('abort', closePauses);
  leave = () => {
    off();
    s.closing.signal.removeEventListener('abort', closePauses);
  };
  usePauses.setState({ ...FRESH, place });
}

/** Whether there was a panel to close. */
export function closePauses(): boolean {
  if (!usePauses.getState().place) return false;
  usePauses.setState({ ...FRESH, place: null });
  of = null;
  leave();
  listening?.();
  return true;
}

/** What the panel asks for, as it is set. */
export function pausesAsked(): PauseRequest | null {
  const { place, shortest, room, keep, along } = usePauses.getState();
  return place && { ...place, shortest, room, keep, along };
}

/** The last plan that was made, and what it was made from: the panel and every lane ask for the same one. */
let last: { p: Project; version: number; asked: PausesPanel; plan: PausePlan | null } | null = null;

const sameAsked = (a: PausesPanel, b: PausesPanel): boolean =>
  a.place === b.place &&
  a.shortest === b.shortest &&
  a.room === b.room &&
  a.keep === b.keep &&
  a.along === b.along;

/**
 * Whether all that has to be listened to has been. To ask for the plan would begin the listening, also
 * when somebody has just stopped it.
 */
const isHeard = (s: Session, p: Project, place: PausePlace): boolean =>
  pauseFiles(p, place).every((id) => s.speech.known(id) !== null || s.speech.unheard(id));

/** The pauses as things stand; null while a file is being listened to, or with the panel closed. */
export function pausePlan(s: Session): PausePlan | null {
  const asked = usePauses.getState();
  const request = pausesAsked();
  if (!request || of !== s) return (last = null);
  const p = s.store.get();
  const { version } = s.speech;
  if (!last || last.p !== p || last.version !== version || !sameAsked(last.asked, asked))
    last = { p, version, asked, plan: isHeard(s, p, request) ? pausesIn(s, request) : null };
  return last.plan;
}

/** The same for something on the screen, drawn anew whenever another plan comes of a change. */
export function usePausePlan(): PausePlan | null {
  const s = useSession();
  useProject((p) => p);
  useSpeech();
  usePauses((now) => now.place);
  usePauses((now) => now.shortest);
  usePauses((now) => now.room);
  usePauses((now) => now.keep);
  usePauses((now) => now.along);
  return pausePlan(s);
}

/** Stops the listening that is for this panel. */
let listening: (() => void) | null = null;

/**
 * Listen to the files that are not known yet, if nothing else is being done meanwhile. It goes on when
 * the panel is behind another tab, and ends with the panel. True when the pauses are known by it.
 */
export async function listenForPauses(s: Session): Promise<boolean> {
  const { place } = usePauses.getState();
  if (!place || listening || workNow() || pausePlan(s)) return false;
  usePauses.setState({ stopped: false, listening: true });
  // Another timeline can be open by the end, which does not know these clips.
  const files = pauseFiles(s.store.get(), place);
  const closed = new AbortController();
  listening = () => closed.abort();
  let heard: boolean | null = null;
  try {
    heard = await work(s, 'Listening…', async (signal, tell) => {
      await hearPauses(s, place, { signal: AbortSignal.any([signal, closed.signal]), onProgress: tell });
      return true;
    });
  } catch (err) {
    if (!closed.signal.aborted) console.error(err);
  } finally {
    listening = null;
    usePauses.setState({ listening: false });
  }
  if (!heard) s.speech.leave([...files, ...pauseFiles(s.store.get(), place)]);
  if (usePauses.getState().place !== place) return false;
  if (heard && pausePlan(s)) return true;
  // Given up, or a file could not be read: it is not begun again by itself.
  usePauses.setState({ stopped: true });
  return false;
}

// ─────────────────────────────────────────────────────── on the lanes ──

/** A pause as it lies on a clip: frames from the start of that clip. */
export interface PauseMark {
  id: string;
  from: number;
  to: number;
  kept: boolean;
}
export type PauseMarks = ReadonlyMap<ID, readonly PauseMark[]>;

const marked = new WeakMap<PausePlan, Map<ID, Map<ID, PauseMark[]>>>();

/** The pauses on the clips that are cut, by track and clip: the same objects for the same plan. */
function marksOf(p: Project, plan: PausePlan): Map<ID, Map<ID, PauseMark[]>> {
  const known = marked.get(plan);
  if (known) return known;
  const all = new Map<ID, Map<ID, PauseMark[]>>();
  const { pauses } = plan;
  for (const id of plan.cut) {
    const c = p.clips[id];
    if (!c) continue;
    const end = clipEnd(c);
    // The first pause that ends behind the start of the clip.
    let lo = 0;
    let hi = pauses.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pauses[mid].to > c.start) hi = mid;
      else lo = mid + 1;
    }
    const marks: PauseMark[] = [];
    for (; lo < pauses.length && pauses[lo].from < end; lo++) {
      const { from, to } = pauses[lo];
      marks.push({
        ...pauses[lo],
        from: Math.max(from, c.start) - c.start,
        to: Math.min(to, end) - c.start,
      });
    }
    if (!marks.length) continue;
    const track = all.get(c.trackId) ?? new Map<ID, PauseMark[]>();
    all.set(c.trackId, track.set(id, marks));
  }
  marked.set(plan, all);
  return all;
}

/**
 * What a lane shows of the pauses: null while the panel is closed, and in the workspaces for colour and
 * sound, where it has no place.
 */
export function usePauseMarks(): ((trackId: ID) => PauseMarks | null) | null {
  const s = useSession();
  const plan = usePausePlan();
  const edits = useUI((ui) => ui.workspace === 'edit');
  if (!plan || !edits) return null;
  const all = marksOf(s.store.get(), plan);
  return (trackId) => all.get(trackId) ?? null;
}

/** The pause under frame `at` of a clip that is cut, as the lanes show it now. */
export function pauseAt(s: Session, clip: ID, at: number): PauseMark | null {
  const plan = useUI.getState().workspace === 'edit' ? pausePlan(s) : null;
  const p = s.store.get();
  const c = p.clips[clip];
  if (!plan || !c) return null;
  const marks = marksOf(p, plan).get(c.trackId)?.get(clip) ?? [];
  return marks.find(({ from, to }) => at - c.start >= from && at - c.start < to) ?? null;
}
