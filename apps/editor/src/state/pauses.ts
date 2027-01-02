/**
 * Removing the pauses from what somebody says: what a screen calls for it.
 *
 * `hearPauses` has the files listened to, which takes a while the first time and says how far it is.
 * `pausesIn` then gives the pauses as they are at that moment, as often as it is asked, so a screen can
 * show them, change what is asked for, and let single ones stay (`PauseRequest.keep`). `removePausesIn`
 * takes them out in one step, on the project as it is by then: what somebody else has changed since the
 * screen was opened counts, and is not overwritten.
 *
 * Which pauses there are is worked out in `pauses.ts` of packages/core, and so is what happens to the
 * clips. What stands on the timeline without being such a clip goes along here.
 */
import {
  clipsOnTrack,
  fpsOf,
  pauseFiles,
  planPauses,
  removePauses,
  trackLabel,
  type Edit,
  type ID,
  type PausePlace,
  type PausePlan,
  type PauseRequest,
  type PausesRemoved,
  type Project,
  type ReviewStore,
  type TalkHearing,
} from '@tandem/core';
import type { Unheard } from '@tandem/engine';
import { listed } from '../ui/listed';
import { mayEdit, refusalNotice } from './access';
import { CAPTION_SEEN, captionsGone, withCaptions } from './captionRipple';
import { isCaptionTrack, markerEdits, rippledFrame, rippleFollower } from './edits';
import { asRipple, commitEdits } from './follow';
import { trackKeyEdits } from './trackKeys';
import { useUI } from './ui';
import { unheardSaid, type FileHost } from './unheard';

/** What is needed of the open project. A `Session` is one. */
export interface PauseHost extends FileHost {
  review: ReviewStore;
  player?: Parameters<typeof commitEdits>[0]['player'];
  speech: TalkHearing & {
    whyUnheard?(id: ID): Unheard | null;
    ready(ids: readonly ID[], signal?: AbortSignal): Promise<void>;
    progress(): number;
    subscribe(fn: () => void): () => void;
  };
}

export interface HearOptions {
  /** Told from 0 to 1 how far the listening is. */
  onProgress?: (part: number) => void;
  /** Aborting it ends the wait with its reason. What has been listened to by then is kept. */
  signal?: AbortSignal;
}

/**
 * Listen to whoever talks in there, and beside it. Resolves at once where that is known already, as it
 * is of every track that others go down for. The page goes on with everything else meanwhile, and what
 * plays goes on playing. `files` says which files that takes.
 */
export async function hearPauses(
  s: Pick<PauseHost, 'store' | 'speech'>,
  place: PausePlace,
  opts: HearOptions = {},
  files: (p: Project, place: PausePlace) => ID[] = pauseFiles,
): Promise<void> {
  const { onProgress, signal } = opts;
  const missing = (): ID[] => files(s.store.get(), place).filter((id) => s.speech.talk(id) === null);
  const off = onProgress && s.speech.subscribe(() => onProgress(s.speech.progress()));
  try {
    // Somebody else can put another recording there in the meantime.
    for (let last = ''; ;) {
      signal?.throwIfAborted();
      const ids = missing();
      if (!ids.length || ids.join() === last) return;
      last = ids.join();
      await s.speech.ready(ids, signal);
    }
  } finally {
    off?.();
  }
}

/** The pauses as things stand; null while one of the files is still being listened to. */
export const pausesIn = (s: PauseHost, request: PauseRequest): PausePlan | null =>
  planPauses(s.store.get(), request, s.speech);

const UNHEARD = {
  lacks: 'its pauses are not known',
  comes: 'Its pauses are looked for as soon as the file is here.',
};

/** Why no pause can be taken out by this plan; null when one can. It changes as a file comes nearer. */
export function whyNoPlan(s: PauseHost, { refused, unheard }: PausePlan): string | null {
  const why = unheard && s.speech.whyUnheard?.(unheard);
  return why ? unheardSaid(s, unheard, why, UNHEARD) : refused;
}

/** What came of it, for whoever asked. */
export interface PausesTaken {
  /** They are gone, and the last step to be undone brings them back. */
  done: boolean;
  /** What to say, in full sentences: what was done and what was not, or why nothing was. */
  said: string;
  /** Where a frame of the timeline from before is now: for the playhead. */
  went(frame: number): number;
}

/** Take the pauses out, all but those that are to stay, as one step to undo. */
export function removePausesIn(s: PauseHost, request: PauseRequest): PausesTaken {
  const not = (said: string): PausesTaken => ({ done: false, said, went: (frame) => frame });
  const meta = s.getMeta();
  if (!mayEdit(meta)) return not(refusalNotice(meta));
  const p = s.store.get();
  const plan = pausesIn(s, request);
  if (!plan) return not('The sound is still being listened to.');
  const refused = whyNoPlan(s, plan);
  if (refused) return not(refused);
  if (plan.pauses.length && !plan.frames) return not('All of the pauses stay.');
  if (!plan.frames) return not(noPause(plan));
  const removed = removePauses(p, plan, captionLanes(p));
  commitEdits(s, withAllAlong(p, plan, removed));
  const after = s.store.get();
  if (after === p) return not('The pauses could not be removed.');
  return {
    done: true,
    said: removedNotice(p, after, plan, removed),
    went: (frame) => rippledFrame(frame, removed.spans),
  };
}

/** The tracks whose captions go by rules of their own (`withCaptions`). */
const captionLanes = (p: Project): Set<ID> =>
  new Set(
    Object.values(p.tracks)
      .filter((t) => isCaptionTrack(t) && !t.locked && !clipsOnTrack(p, t.id).some((c) => c.linkId))
      .map((t) => t.id),
  );

/**
 * The edits together with those for all that belongs to a moment without being cut: the captions, the
 * markers, the comments, the marked range and the volume points of the tracks, as `withMarkers` puts
 * them together for every other ripple. There such a thing stays with the picture it lies over. Here it
 * is the words that it belongs to, and the time between them has gone: under a picture that is whole
 * they have moved. So what was not cut is not shown to whoever asks what lies there.
 */
function withAllAlong(p: Project, { cut, room }: PausePlan, { edits, spans }: PausesRemoved): Edit[] {
  const lanes = captionLanes(p);
  const clips = Object.fromEntries(
    Object.entries(p.clips).filter(([id, c]) => cut.has(id) || lanes.has(c.trackId)),
  );
  const spoken: Project = { ...p, clips };
  // No word is cut out. A caption that is left with more than the room on both sides of a pause has one
  // over which it lies, however short, and only one that has none goes.
  const all = withCaptions(spoken, edits, spans, Math.min(CAPTION_SEEN, 2 * room + 1 / fpsOf(p.settings)));
  const points = trackKeyEdits(spoken, all, spans);
  if (!useUI.getState().markersFollow) return [...all, ...points];
  return asRipple(
    [...all, ...markerEdits(spoken, all, spans), ...points],
    rippleFollower(spoken, all, spans),
    undefined,
    { p: spoken, edits: all, spans },
  );
}

export const some = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** Why there is nothing to remove, where there is a plan without a pause in it. */
export const noPause = ({ shortest, tight }: PausePlan): string =>
  tight
    ? 'The pauses here are too short for so much room beside the words.'
    : `No pause here is longer than ${lasting(shortest)}.`;

/** Seconds as somebody says them: `8.4 seconds`, or `1:09`. */
export function lasting(seconds: number): string {
  const short = seconds.toFixed(1).replace('.0', '');
  if (seconds < 59.95) return `${short} ${short === '1' ? 'second' : 'seconds'}`;
  const whole = Math.round(seconds);
  const [h, m, s] = [Math.floor(whole / 3600), Math.floor(whole / 60) % 60, whole % 60];
  const two = (n: number): string => String(n).padStart(2, '0');
  return h ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}

/** What was done, and what was not. */
function removedNotice(before: Project, after: Project, plan: PausePlan, removed: PausesRemoved): string {
  const n = plan.pauses.filter((pause) => !pause.kept).length;
  const said = [
    `Removed ${some(n, 'pause', 'pauses')}, ${lasting(plan.frames / fpsOf(before.settings))} shorter.`,
  ];
  const captions = captionsGone(before, after).length;
  if (captions) said.push(`${some(captions, 'caption', 'captions')} went with what was cut out.`);
  const gone = removed.gone.length;
  if (gone) said.push(`${some(gone, 'clip that lay in a pause is', 'clips that lay in pauses are')} gone.`);
  if (plan.stay.length) {
    const names = listed(
      plan.stay.map((id) => before.tracks[id].name || trackLabel(before, before.tracks[id])),
    );
    said.push(
      plan.stay.length === 1
        ? `${names} is locked and has not moved.`
        : `${names} are locked and have not moved.`,
    );
  }
  return said.join(' ');
}
