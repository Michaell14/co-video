/**
 * What the line about captions under the picture stands for (`features/captions/CaptionBar.tsx`): going
 * from one caption to the next of those that may be in the wrong place, and tapping along with the film.
 * Nothing of it is in the project. It is about the timeline that is looked at, and is over when another
 * one is opened, and with the project.
 */
import { create } from 'zustand';
import { clipsOnTrack, type Clip, type ID, type OpenStep, type Project } from '@tandem/core';
import type { Session } from '../session/session';
import type { TapAlong } from './textCaptions';
import { useUI } from './ui';

/** Somebody who taps along, from the first press to Enter. */
export interface Tapping {
  along: TapAlong;
  /** The frames at which the key was pressed. */
  presses: readonly number[];
  /** At half speed. */
  slow: boolean;
}

interface CaptionBar {
  /** What the line is there for, or null while it is not there. */
  mode: 'check' | 'tap' | null;
  /** The track with the captions that were made or put right last, and those with the voice. */
  track: ID | null;
  voices: readonly ID[];
  /** Those that may be more than a second off, and those that somebody has put in their place. */
  unsure: ReadonlySet<ID>;
  certain: ReadonlySet<ID>;
  /** The caption that is looked at. */
  at: ID | null;
  tapping: Tapping | null;
}

const NOTHING: CaptionBar = {
  mode: null,
  track: null,
  voices: [],
  unsure: new Set(),
  certain: new Set(),
  at: null,
  tapping: null,
};

export const useCaptionBar = create<CaptionBar>(() => NOTHING);

/** Something that was done to the captions of the sitting. */
export interface CaptionStep {
  /** The step to undo it is. Null for what changed nothing, as saying that a caption is right. */
  step: OpenStep | null;
  /** The captions that somebody put in their place. */
  put: readonly ID[];
  /** All that got a time by it, and those of them that may be off. */
  clips: readonly ID[];
  unsure: readonly ID[];
}

/** What ends the sitting that goes on. */
let leave = (): void => {};
/** All that was done in it, also what has been undone: that may be made again. */
let steps: CaptionStep[] = [];

/** Which captions are in doubt goes by what was done and is not undone. */
function count({ store }: Session): void {
  const unsure = new Set<ID>();
  const certain = new Set<ID>();
  for (const one of steps) {
    if (one.step && store.takenBack(one.step)) continue;
    for (const id of [...one.clips, ...one.put]) unsure.delete(id);
    for (const id of one.unsure) if (!one.put.includes(id)) unsure.add(id);
    for (const id of one.put) certain.add(id);
  }
  useCaptionBar.setState({ unsure, certain });
}

/** Keep in mind what was done to the captions that are sat with. */
export function keepStep(s: Session, one: CaptionStep): void {
  steps.push(one);
  count(s);
}

/** Begin with the captions of a track, or go on with them if it is about them already. */
export function sitWith(s: Session, track: ID, voices: readonly ID[]): void {
  if (useCaptionBar.getState().track === track) return;
  endSitting();
  const looking = s.store.looking();
  // Undo takes the track away with the captions that were made on it, and Redo brings it back: what is
  // known of them is as true then as it was, and the line is there again if it was before. Somebody else may
  // take the captions away and leave the track: then, too, there is nothing that the line could be about.
  let away = false;
  const look = (): void => {
    const p = s.store.get();
    if (s.store.looking() !== looking) endSitting();
    else if (!Object.hasOwn(p.tracks, track) || !clipsOnTrack(p, track).some((c) => c.type === 'text')) {
      away ||= useCaptionBar.getState().mode !== null;
      closeCaptionBar();
    } else if (away && toCheck(p, useCaptionBar.getState()).length) {
      away = false;
      useCaptionBar.setState({ mode: 'check' });
    }
  };
  const off = s.store.subscribe(look);
  const offUndo = s.store.subscribeUndo(() => {
    count(s);
    look();
  });
  // Whoever selects another of these captions means that one: the line is about it from then on.
  const offSelection = useUI.subscribe(({ selection }, before) => {
    if (selection === before.selection || selection.length !== 1) return;
    const [at] = selection;
    if (captionsOn(s.store.get(), track).some((c) => c.id === at)) useCaptionBar.setState({ at });
  });
  s.closing.signal.addEventListener('abort', endSitting);
  leave = () => {
    off();
    offUndo();
    offSelection();
    s.closing.signal.removeEventListener('abort', endSitting);
  };
  useCaptionBar.setState({ ...NOTHING, track, voices });
}

function endSitting(): void {
  leave();
  leave = () => {};
  steps = [];
  useCaptionBar.setState(NOTHING);
}

/** Take the line away. What is certain and what is not is still known if it is asked for again. */
export const closeCaptionBar = (): void => useCaptionBar.setState({ mode: null, tapping: null });

/** The end of tapping along: back to those that are still to be checked, if there are any, and to the one that was looked at. */
export const endTapping = (p: Project): void =>
  useCaptionBar.setState((now) => {
    const left = toCheck(p, now);
    return {
      mode: left.length ? 'check' : null,
      tapping: null,
      at: left.some((c) => c.id === now.at) ? now.at : null,
    };
  });

/** The captions on a track, in order. */
export const captionsOn = (p: Project, track: ID): Clip[] =>
  Object.hasOwn(p.tracks, track)
    ? clipsOnTrack(p, track).filter((c) => c.type === 'text' && !!c.text?.content.trim())
    : [];

/** Those of them that are to be looked at. */
export const toCheck = (p: Project, { track, unsure }: Pick<CaptionBar, 'track' | 'unsure'>): Clip[] =>
  track ? captionsOn(p, track).filter((c) => unsure.has(c.id)) : [];

const TAPPING = 'Captions are being tapped. Press Done or Cancel under the picture first.';

/**
 * Why no frame can be laid over the picture now. It would bring a line of its own under the picture, and
 * Enter and Escape would be for both: what somebody has tapped for minutes would go with the frame.
 */
export const whyTapping = (): string | null => (useCaptionBar.getState().tapping ? TAPPING : null);
/** The same for what is drawn. */
export const useTapping = (): string | null => useCaptionBar((now) => (now.tapping ? TAPPING : null));

const NONE: ReadonlySet<ID> = new Set();

/** The captions that have a mark on their lane: only while somebody goes through them. */
export const useUnsureCaptions = (): ReadonlySet<ID> =>
  useCaptionBar((now) => (now.mode === 'check' ? now.unsure : NONE));

// ──────────────────────────────────────────────────── the text as it was left ──

/** What was put into the window: for as long as nothing has come of it, and again once that is undone. */
export interface CaptionDraft {
  text: string;
  /** The tracks somebody speaks on; null for those that Tandem takes for it. */
  voices: readonly ID[] | null;
  /** Only between the marks. */
  between: boolean;
}

const drafts = new WeakMap<Session, CaptionDraft>();
/** What the last captions were made of, and the step that made them. */
const used = new WeakMap<Session, { draft: CaptionDraft; step: OpenStep }>();
const EMPTY: CaptionDraft = { text: '', voices: null, between: true };

export const draftOf = (s: Session): CaptionDraft => {
  const last = used.get(s);
  return drafts.get(s) ?? (last && s.store.takenBack(last.step) ? last.draft : EMPTY);
};
export const keepDraft = (s: Session, draft: CaptionDraft | null): void => {
  if (draft) drafts.set(s, draft);
  else drafts.delete(s);
};
/** Captions were made of it in `step`. Whoever takes them back most likely tries again with the same text. */
export function draftUsed(s: Session, step: OpenStep): void {
  used.set(s, { draft: draftOf(s), step });
  drafts.delete(s);
}
