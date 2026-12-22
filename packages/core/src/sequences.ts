/**
 * Sequences: the timelines of a project, and the clips that show one of them (compound clips).
 *
 * A `Project` is always the project seen from one sequence, `p.seq`: its `tracks`, `clips` and
 * `markers` are that sequence's, and `p.sequences` has every sequence. Much code makes a changed
 * copy of a project by hand, `{ ...p, clips }`, for a preview or a step of an operation, and such a
 * copy still carries the old `p.sequences[p.seq]`. So everything here reads a project by one rule:
 * for the sequence a project shows, the records at its top are the ones that count, and what
 * `sequences` says of that sequence is passed over.
 *
 * Clips can show sequences that show sequences, and two people can each make one half of a loop at
 * the same moment. Nothing here assumes there is none: every walk through the sequences ends.
 */
import { DEFAULT_SETTINGS, MAIN, MAX_NEST, mainSequence, makeTrack } from './defaults';
import { type MediaExtent, mediaAt, streamIn } from './query';
import { mediaToStream, rampTable } from './ramp';
import { type Fps, clipAtRate, fpsOf, framesToSeconds, secondsToFrame, secondsToFrames } from './time';
import type { Clip, ID, Marker, Project, Sequence, Track, TrackKind } from './types';
import { clamp, memoByRef } from './util';

const NO_TRACKS: Readonly<Record<ID, Track>> = Object.freeze({});
const NO_CLIPS: Readonly<Record<ID, Clip>> = Object.freeze({});
const NO_MARKERS: Readonly<Record<ID, Marker>> = Object.freeze({});
/** The main timeline of a project that was handed over without one. */
const EMPTY_MAIN: Sequence = Object.freeze(mainSequence(NO_TRACKS, NO_CLIPS, NO_MARKERS));
const NONE: readonly ID[] = Object.freeze([]);

/** `record[id]`, when the record has such an entry of its own: an id can be any string, `constructor` too. */
const entry = <T>(record: Readonly<Record<ID, T>>, id: ID): T | undefined =>
  Object.hasOwn(record, id) ? record[id] : undefined;

const sequencesOf = new WeakMap<Project, Readonly<Record<ID, Sequence>>>();

/**
 * Every sequence of the project as it is, by id: `p.sequences`, with the sequence that `p` shows
 * made of the records at the top of `p` wherever the two differ. It is `p.sequences` itself when
 * they do not, and the same object every time for the same `p`.
 *
 * The main timeline is always among them. A view of a sequence that does not exist shows nothing,
 * and its records count for nothing.
 */
export function everySequence(p: Project): Readonly<Record<ID, Sequence>> {
  let all = sequencesOf.get(p);
  if (all) return all;
  all = p.sequences;
  const shown = entry(all, p.seq);
  if (shown) {
    if (shown.tracks !== p.tracks || shown.clips !== p.clips || shown.markers !== p.markers)
      all = { ...all, [p.seq]: { ...shown, tracks: p.tracks, clips: p.clips, markers: p.markers } };
  } else if (p.seq === MAIN) {
    all = { ...all, [MAIN]: mainSequence(p.tracks, p.clips, p.markers) };
  }
  if (!Object.hasOwn(all, MAIN)) all = { ...all, [MAIN]: EMPTY_MAIN };
  sequencesOf.set(p, all);
  return all;
}

/** The sequence `seq` as it is (see `everySequence`), or null when the project has none by that id. */
export function sequenceOf(p: Project, seq: ID): Sequence | null {
  return entry(everySequence(p), seq) ?? null;
}

const views = new WeakMap<Project, Map<ID, Project>>();

/**
 * The project seen from the sequence `seq`: `p` itself when that is the one it shows, and
 * otherwise the same view object every time for the same `p`. Its records are the sequence's own
 * objects, so whatever is kept by their identity carries over from one project to the next for as
 * long as that sequence does not change. A sequence that does not exist gives a view with nothing
 * in it.
 */
export function viewOf(p: Project, seq: ID): Project {
  if (seq === p.seq) return p;
  let made = views.get(p);
  if (!made) views.set(p, (made = new Map()));
  let view = made.get(seq);
  if (!view) {
    const all = everySequence(p);
    const s = entry(all, seq);
    view = {
      settings: p.settings,
      assets: p.assets,
      folders: p.folders,
      tracks: s?.tracks ?? NO_TRACKS,
      clips: s?.clips ?? NO_CLIPS,
      markers: s?.markers ?? NO_MARKERS,
      sequences: all,
      seq,
    };
    made.set(seq, view);
    // The way back leads to `p` itself, when `p` is what a view of it would be.
    if (all === p.sequences && entry(all, p.seq)) views.set(view, new Map([[p.seq, p]]));
  }
  return view;
}

/** The project seen from its main timeline. */
export const rootOf = (p: Project): Project => viewOf(p, MAIN);

/** Every clip of every sequence. The same clips whichever sequence `p` shows. */
export function everyClip(p: Project): Clip[] {
  const out: Clip[] = [];
  for (const s of Object.values(everySequence(p))) for (const c of Object.values(s.clips)) out.push(c);
  return out;
}

/** The clip `id` and the sequence it is in, looking first in the one that `p` shows. */
export function findClip(p: Project, id: ID): { clip: Clip; seq: ID } | null {
  const all = everySequence(p);
  const shown = entry(all, p.seq);
  if (shown && Object.hasOwn(shown.clips, id)) return { clip: shown.clips[id], seq: p.seq };
  for (const seq of Object.keys(all)) {
    if (seq !== p.seq && Object.hasOwn(all[seq].clips, id)) return { clip: all[seq].clips[id], seq };
  }
  return null;
}

/**
 * Whether a clip shows a sequence: the picture or the sound of a compound clip. A clip that was put
 * together without the field, as every clip was before there were compound clips, shows none.
 */
export const isCompound = (c: Clip): boolean => c.seqId != null;

const spanOf = memoByRef((clips: Sequence['clips']): { start: number; end: number } | null => {
  let start = Infinity;
  let end = -Infinity;
  for (const c of Object.values(clips)) {
    start = Math.min(start, c.start);
    end = Math.max(end, c.start + c.duration);
  }
  return end > start ? { start, end } : null;
});

/**
 * The frames a sequence covers, from where its first clip starts to where its last one ends. Null
 * when it has no clips or does not exist.
 */
export function sequenceSpan(p: Project, seq: ID): { start: number; end: number } | null {
  const s = sequenceOf(p, seq);
  return s ? spanOf(s.clips) : null;
}

/**
 * The frame the timeline that `p` shows begins on. The main timeline is a programme and begins on
 * frame 0, whatever is there. What is inside a compound clip has kept the frames it had outside,
 * which can be minutes in, and nothing was ever before it: that timeline begins with its contents.
 */
export function timelineStart(p: Project): number {
  return p.seq === MAIN ? 0 : (sequenceSpan(p, p.seq)?.start ?? 0);
}

/** The compound clips among `clips`. Kept for each record of clips: a sequence changes by getting a new one. */
export const instancesIn = memoByRef((clips: Sequence['clips']): readonly Clip[] =>
  Object.values(clips).filter(isCompound),
);

/** The sequences that the clips of a record show, each once. */
const shownIn = memoByRef((clips: Sequence['clips']): readonly ID[] => [
  ...new Set(instancesIn(clips).map((c) => c.seqId as ID)),
]);

/** The clips that show the sequence `seq`, in every sequence, each with the sequence it is in. */
export function instancesOf(p: Project, seq: ID): { clip: Clip; seq: ID }[] {
  const all = everySequence(p);
  const out: { clip: Clip; seq: ID }[] = [];
  for (const holder of Object.keys(all)) {
    for (const clip of instancesIn(all[holder].clips))
      if (clip.seqId === seq) out.push({ clip, seq: holder });
  }
  return out;
}

/** The clips that show each of the sequences `seqs`, in the order `instancesOf` gives them, all found in one pass. */
export function instancesOfEach(p: Project, seqs: ReadonlySet<ID>): Map<ID, Clip[]> {
  const out = new Map<ID, Clip[]>();
  for (const s of Object.values(everySequence(p))) {
    for (const clip of instancesIn(s.clips)) {
      const seq = clip.seqId as ID;
      if (!seqs.has(seq)) continue;
      const list = out.get(seq);
      if (list) list.push(clip);
      else out.set(seq, [clip]);
    }
  }
  return out;
}

/** Sequence → the sequences it leads to, one step along: the ones it shows, or the ones that show it. */
type Step = (seq: ID) => readonly ID[];

/** One step down: the sequences that the clips of `seq` show. */
const inside =
  (all: Readonly<Record<ID, Sequence>>): Step =>
  (seq) => {
    const s = entry(all, seq);
    return s ? shownIn(s.clips) : NONE;
  };

const holdersOf = memoByRef((all: Readonly<Record<ID, Sequence>>): Map<ID, ID[]> => {
  const holders = new Map<ID, ID[]>();
  for (const holder of Object.keys(all)) {
    for (const shown of shownIn(all[holder].clips)) {
      const list = holders.get(shown);
      if (list) list.push(holder);
      else holders.set(shown, [holder]);
    }
  }
  return holders;
});

/** One step up: the sequences that have a clip showing `seq`. */
const around = (all: Readonly<Record<ID, Sequence>>): Step => {
  const holders = holdersOf(all);
  return (seq) => holders.get(seq) ?? NONE;
};

/**
 * Whether the sequence `from` shows the sequence `to` somewhere inside it: through one of its own
 * clips, or through a clip of a sequence it shows, however far down. A sequence reaches itself only
 * round a loop.
 */
export function reaches(p: Project, from: ID, to: ID): boolean {
  const step = inside(everySequence(p));
  const seen = new Set<ID>();
  const open = [from];
  for (let seq = open.pop(); seq !== undefined; seq = open.pop()) {
    for (const next of step(seq)) {
      if (next === to) return true;
      if (seen.has(next)) continue;
      seen.add(next);
      open.push(next);
    }
  }
  return false;
}

/** Every sequence that one of `roots` shows somewhere inside it (see `reaches`). Each is gone into once. */
export function reachedFrom(p: Project, roots: readonly ID[]): Set<ID> {
  const step = inside(everySequence(p));
  const reached = new Set<ID>();
  const open = [...roots];
  for (let seq = open.pop(); seq !== undefined; seq = open.pop()) {
    for (const next of step(seq)) {
      if (reached.has(next)) continue;
      reached.add(next);
      open.push(next);
    }
  }
  return reached;
}

/** Past this many a count of nested sequences says no more than "too many". */
const DEEPEST = MAX_NEST + 1;

/** How many sequences a count of nested sequences goes through at most where some of them form a loop. */
const CHAIN_STEPS = 20000;

/** Whether some way from `seq` along `step` comes back to a sequence it has been through. */
function loops(step: Step, seq: ID): boolean {
  // Sequences that are being gone through (false) and ones that are done with (true).
  const done = new Map<ID, boolean>([[seq, false]]);
  const open = [{ seq, next: step(seq), i: 0 }];
  while (open.length) {
    const at = open[open.length - 1];
    if (at.i === at.next.length) {
      done.set(at.seq, true);
      open.pop();
      continue;
    }
    const next = at.next[at.i++];
    const state = done.get(next);
    if (state === false) return true;
    if (state === true) continue;
    done.set(next, false);
    open.push({ seq: next, next: step(next), i: 0 });
  }
  return false;
}

/**
 * The longest chain of sequences that leads on from `seq` along `step`, in steps, counted up to
 * `DEEPEST`. A chain never goes through a sequence twice: where it would close a loop it ends, as
 * drawing does.
 */
function chain(step: Step, seq: ID): number {
  // Without a loop, how far it goes on from a sequence does not depend on the way that led there,
  // and is worked out once for each. With one it does, and every chain is walked; a count that is
  // already full ends the walk.
  const known = loops(step, seq) ? null : new Map<string, number>();
  // Walking every chain takes a handful of steps in any project that came about by editing. One
  // that takes more than this was put together for the purpose, and counts as too deep.
  let steps = known ? Infinity : CHAIN_STEPS;
  const path = new Set<ID>([seq]);
  const walk = (at: ID, room: number): number => {
    if (room === 0) return 0;
    if (--steps < 0) return room;
    const key = `${room} ${at}`;
    const found = known?.get(key);
    if (found !== undefined) return found;
    let best = 0;
    for (const next of step(at)) {
      if (path.has(next)) continue;
      path.add(next);
      best = Math.max(best, 1 + walk(next, room - 1));
      path.delete(next);
      if (best === room) break;
    }
    known?.set(key, best);
    return best;
  };
  return walk(seq, DEEPEST);
}

/**
 * How many compound clips deep the sequence `seq` goes below itself: 0 when none of its clips shows
 * a sequence, 1 when one does and that sequence shows none, and so on down the longest such chain.
 * A clip that shows a sequence which does not exist counts as one step. Counted up to
 * `MAX_NEST + 1`, which is already more than can be nested; a chain ends where it would close a loop.
 * Where sequences form loops in such numbers that the chains cannot all be walked, the answer is
 * that most.
 */
export function below(p: Project, seq: ID): number {
  return chain(inside(everySequence(p)), seq);
}

/**
 * How many compound clips deep the sequence `seq` is itself: the longest chain of sequences each of
 * which has a clip showing the one before, starting from `seq`. 0 for the main timeline and for a
 * sequence that no clip shows. Counted like `below`.
 */
export function above(p: Project, seq: ID): number {
  return seq === MAIN ? 0 : chain(around(everySequence(p)), seq);
}

/** Why a compound clip cannot go into the sequence it shows, or into one that sequence shows. */
export const NEST_LOOP = 'A compound clip cannot be placed inside itself.';
/** Why a compound clip cannot go where it would be nested deeper than `MAX_NEST`. */
export const NEST_DEEP = `Compound clips can be nested ${MAX_NEST} deep at most.`;

/**
 * Whether a clip that shows the sequence `seq` may be placed in the sequence that `p` shows: null
 * when it may, and otherwise the sentence that says why not.
 */
export function nestRefusal(p: Project, seq: ID): string | null {
  // The main timeline has every other one inside it, or can get it, and goes into none.
  if (seq === MAIN || seq === p.seq || reaches(p, seq, p.seq)) return NEST_LOOP;
  if (above(p, p.seq) + 1 + below(p, seq) > MAX_NEST) return NEST_DEEP;
  return null;
}

/**
 * What stands between a clip and the sequence it shows, on the way to it that `path` names: the
 * sequences gone into so far, the one being drawn first and the clip's own last. Without `path`
 * the clip is taken to be in the sequence that `p` shows.
 *
 * - `missing`: the project has no such sequence.
 * - `loop`: the sequence is one of those on the way already.
 * - `deep`: it would be the sequence after the `MAX_NEST`th below the first.
 * - `empty`: the sequence has no clips.
 * - `ok`: none of these, and for any clip that is not a compound clip.
 *
 * In the first three the clip draws nothing and is silent. The answer depends on the document and
 * the way alone, so it is the same for everyone.
 */
export function instanceState(
  p: Project,
  c: Clip,
  path: readonly ID[] = [p.seq],
): 'ok' | 'missing' | 'loop' | 'deep' | 'empty' {
  if (c.seqId == null) return 'ok';
  const s = sequenceOf(p, c.seqId);
  if (!s) return 'missing';
  if (path.includes(c.seqId)) return 'loop';
  if (path.length > MAX_NEST) return 'deep';
  return spanOf(s.clips) ? 'ok' : 'empty';
}

/**
 * The stretch of media a clip can show, in seconds on the axis of its `sourceIn`: the whole file
 * for a clip with an asset, and for a compound clip the stretch its sequence covers as it is now.
 * Undefined when there is no such limit: a title, a still, a file of unknown length, a sequence
 * that is empty or missing.
 */
export function mediaExtent(p: Project, c: Clip): MediaExtent | undefined {
  if (c.seqId != null) {
    const span = sequenceSpan(p, c.seqId);
    if (!span) return undefined;
    return { start: framesToSeconds(span.start, p.settings), end: framesToSeconds(span.end, p.settings) };
  }
  const asset = c.assetId ? p.assets[c.assetId] : undefined;
  return asset && asset.duration > 0 ? { start: 0, end: asset.duration } : undefined;
}

/** Whether a clip plays what it shows as it is: at normal speed, forwards, on no ramp, not held. */
export const onIdentityClock = (c: Clip): boolean => c.speed === 1 && !c.ramp && !c.reverse && !c.freeze;

/**
 * Whether a compound clip goes through its sequence frame for frame, or stands still in it: at
 * normal speed, forwards or backwards, or held on one frame. One whole number then says where in
 * the sequence it is. Its sound always does: at another speed a compound clip has none.
 */
export const frameForFrame = (c: Clip): boolean =>
  c.type === 'audio' || !!c.freeze || (c.speed === 1 && !c.ramp);

/**
 * Where in its sequence a compound clip begins, in frames at the rate `at`: the nearest frame when
 * it goes frame for frame, and any real number at another speed (see `innerFrameAt`).
 */
export const beginsAt = (c: Clip, at: Fps): number =>
  frameForFrame(c) ? secondsToFrame(c.sourceIn, at) : secondsToFrames(c.sourceIn, at);

/** The frame that is reached `at` frames into a sequence, `at` being any real number. */
const frameReached = (at: number): number => Math.floor(at + 1e-6);

/**
 * The frame of its sequence that a compound clip shows at its local frame `localFrame`. Picture and
 * sound both go by this, so they agree on every frame.
 *
 * It is the frame the sequence has reached at the second the clip is at there. So it hangs on that
 * second alone, and not on where the clip begins or ends: a piece of the clip, however it was cut
 * or trimmed, shows on every frame what the whole clip showed there.
 *
 * For a clip that goes frame for frame the same is said in whole numbers, which stays right when a
 * change of frame rate has left `sourceIn` a little beside the frame it means: the frame nearest to
 * `sourceIn`, and one more for every frame of the clip.
 *
 * A change of frame rate rounds the frames of a clip and those of its sequence each on their own,
 * and the end of the clip, or backwards its beginning, can come to lie past the end of what it
 * shows. When it is on the very next frame of the sequence, or is the first frame of the clip that
 * is past the end, it shows the last frame there is. And where one person changes the speed of a
 * clip while another changes the frame rate, the clip can come to begin a part of a frame before
 * the first there is: it shows that one there.
 */
export function innerFrameAt(clip: Clip, localFrame: number, p: Project): number {
  // Outside its own frames (a transition's handle) the clip holds its first or its last one.
  const f = clamp(localFrame, 0, clip.duration - 1);
  const byFrames = frameForFrame(clip);
  // The frame it shows `u` of its frames after its in point, counted forwards through the sequence
  // whichever way the clip plays.
  const shownAt = (u: number): number =>
    byFrames
      ? secondsToFrame(clip.sourceIn, p.settings) +
        frameReached(secondsToFrames(mediaAt(clip, u, p) - clip.sourceIn, p.settings))
      : frameReached(secondsToFrames(mediaAt(clip, u, p), p.settings));
  const u = clip.reverse ? clip.duration - 1 - f : f;
  const n = shownAt(u);
  const span = clip.seqId ? sequenceSpan(p, clip.seqId) : null;
  if (!span) return n;
  if (!byFrames && n === span.start - 1 && secondsToFrames(mediaAt(clip, u, p), p.settings) > n + 1e-6)
    return span.start;
  if (n < span.end) return n;
  const last = clip.duration - 1;
  return shownAt(last) === span.end || (u === last && shownAt(last - 1) < span.end) ? span.end - 1 : n;
}

/**
 * Where in its sequence a compound clip begins at the frame rate `to`, when it begins at
 * `c.sourceIn` at the rate `from`. In seconds, and the very number it has where that will do.
 *
 * That place is kept in seconds. The clips of the sequence are kept in frames, and each change of
 * rate rounds them anew from where the last one left them. After two changes the two no longer
 * agree: a clip that began on frame 2 at 30 frames a second begins on frame 2 at 24 and on frame 3
 * back at 30, while the second it began at still reads as frame 2. So the frame a compound clip
 * begins on is rounded the way the starts of the clips inside are, and where that is no longer the
 * frame its seconds read as, the seconds are set to it.
 *
 * At another speed a clip can begin between two frames of its sequence, as a piece of a cut one
 * does. It is then as far between the two frames that these come to as it was between them.
 */
export function sourceInAtFps(c: Clip, from: Fps, to: Fps): number {
  const k = fpsOf(to) / fpsOf(from);
  if (frameForFrame(c)) {
    const begins = Math.round(secondsToFrame(c.sourceIn, from) * k);
    return secondsToFrame(c.sourceIn, to) !== begins ? framesToSeconds(begins, to) : c.sourceIn;
  }
  const at = secondsToFrames(c.sourceIn, from);
  const whole = frameReached(at);
  const before = Math.round(whole * k);
  const begins = before + Math.max(0, at - whole) * (Math.round((whole + 1) * k) - before);
  return Math.abs(secondsToFrames(c.sourceIn, to) - begins) > 1e-6 ? framesToSeconds(begins, to) : c.sourceIn;
}

/**
 * Where in its sequence, in seconds, the compound clip `c` begins once its speed or its ramp is that
 * of `as`: where it does now, unless it goes through its sequence frame for frame on only one of
 * the two. Then the frame it begins on is read off its seconds in two ways (see `innerFrameAt`),
 * and the seconds are set to the frame it begins on now, which both ways read alike. A clip at
 * another speed that begins past the end of its contents, and shows their last frame there, begins
 * on that frame: how far past the end it may be hangs on its speed.
 */
export function sourceInFor(c: Clip, as: Clip, p: Project): number {
  if (c.seqId == null || (frameForFrame(c) && frameForFrame(as))) return c.sourceIn;
  const at = beginsAt(c, p.settings);
  const shown = sequenceSpan(p, c.seqId);
  const held = !!shown && frameReached(at) >= shown.end && keepsTo(c, p.settings, shown);
  if (!held && frameForFrame(c) === frameForFrame(as)) return c.sourceIn;
  const sourceIn = framesToSeconds(held ? shown.end - 1 : frameReached(at), p.settings);
  return Math.abs(sourceIn - c.sourceIn) <= 1e-9 ? c.sourceIn : sourceIn;
}

/**
 * Everything a clip counts in frames, at the frame rate `to` when it is now at `from` (see
 * `clipAtRate`), and for a compound clip also where in its sequence it begins (`sourceInAtFps`).
 *
 * This is all that can be said of one clip by itself, and what the shared document goes by where
 * it has to re-time a clip on its own. `changeFrameRate`, which has the sequence the clip shows as
 * well, goes on from here to keep the clip on its contents.
 */
export function clipAtFps(c: Clip, from: Fps, to: Fps): Partial<Clip> {
  const patch = clipAtRate(c, fpsOf(to) / fpsOf(from));
  if (c.seqId != null) {
    const sourceIn = sourceInAtFps(c, from, to);
    if (sourceIn !== c.sourceIn) patch.sourceIn = sourceIn;
  }
  return patch;
}

/** The frames that the clips of a sequence cover (see `sequenceSpan`). */
export type Covered = { start: number; end: number };

/**
 * How long a compound clip can be, when it begins `begins` frames into its sequence, and still show
 * something on every frame: as many frames as begin inside the contents, and those that show the
 * last frame although they lie past it (see `innerFrameAt`). None when it begins too far past it.
 */
function longestFrom(c: Clip, at: Fps, begins: number, { end }: Covered): number {
  // How many of its frames it takes to come to frame `n` of the sequence. On a ramp that hangs on
  // the second it begins at, and not on a frame.
  const upTo = (n: number): number =>
    c.ramp
      ? secondsToFrames(mediaToStream(rampTable(c.ramp), framesToSeconds(n, at)) - streamIn(c), at)
      : (n - begins) / c.speed;
  const before = (n: number): number => Math.max(0, Math.ceil(upTo(n - 1e-6)));
  // The first frame that is past the end is one of the clip's own when the one before it is not.
  return Math.max(upTo(end - 1e-6) > -1 ? before(end) + 1 : 0, before(end + 1));
}

/**
 * Whether a compound clip, with its frames counted at the rate `at`, shows something on every one of
 * them, when its sequence covers the frames `shown`. Never said of a held one, which has one frame
 * and keeps it.
 */
export function keepsTo(c: Clip, at: Fps, shown: Covered): boolean {
  if (c.freeze || (c.type === 'audio' && !onIdentityClock(c))) return false;
  const begins = beginsAt(c, at);
  // Less than a frame before the first one, it shows that one (see `innerFrameAt`).
  return Math.ceil(begins - 1e-6) >= shown.start && c.duration <= longestFrom(c, at, begins, shown);
}

/**
 * Where in its sequence a compound clip has to begin, in frames, and how long it can be for it to
 * keep to the frames `shown`, when each of them has been re-timed by itself. Rounded each on their
 * own, the clip can come to begin before its contents or to run past them, and would show nothing
 * there. So it begins on their first frame, or as many frames earlier in its sequence as it runs too
 * far, and where there is no room for that it ends sooner. On a ramp it always does the last: to
 * begin elsewhere would take it to another stretch of the ramp. What `stay` names is left alone.
 */
export function heldTo(
  c: Clip,
  at: Fps,
  shown: Covered,
  stay?: ReadonlySet<string>,
): { begins: number; duration: number } {
  let begins = beginsAt(c, at);
  if (!c.ramp && !stay?.has('sourceIn')) {
    if (c.duration > longestFrom(c, at, begins, shown))
      begins -= frameReached(begins + (c.duration - 1) * c.speed) - shown.end;
    if (begins + 1e-6 < shown.start) begins = shown.start;
  }
  const longest = Math.max(1, longestFrom(c, at, begins, shown));
  return { begins, duration: stay?.has('duration') ? c.duration : Math.min(c.duration, longest) };
}

/** Where it begins is let be, and only its length given way (see `heldTo`). */
const STAYS: ReadonlySet<string> = new Set(['sourceIn']);

/**
 * How many frames `now` keeps, a clip that has been given another speed as `was` had it. The length
 * a new speed gives is rounded, and a clip that was made fast is only a few frames long: made slow
 * again it comes out longer than what it shows. A compound clip that showed something on every frame
 * is as long as it goes on doing so. Any other clip has the length it was given.
 */
export function lengthShown(was: Clip, now: Clip, p: Project): number {
  const shown = now.seqId ? sequenceSpan(p, now.seqId) : null;
  if (!shown || !keepsTo(was, p.settings, shown)) return now.duration;
  return heldTo(now, p.settings, shown, STAYS).duration;
}

/**
 * A project showing its main timeline, made of flat records: what a test or a file has. Records
 * that are left out are empty, and the settings are the defaults.
 */
export function projectOf(parts: Partial<Omit<Project, 'sequences' | 'seq'>> = {}): Project {
  const main = mainSequence(parts.tracks ?? {}, parts.clips ?? {}, parts.markers ?? {});
  // In the order a project read from a document or a file has always had its records, which is
  // the order they are written to a file in.
  return {
    settings: parts.settings ?? { ...DEFAULT_SETTINGS },
    assets: parts.assets ?? {},
    tracks: main.tracks,
    clips: main.clips,
    folders: parts.folders ?? {},
    markers: main.markers,
    sequences: { [MAIN]: main },
    seq: MAIN,
  };
}

/**
 * A new track for the sequence that `p` shows. Every edit that adds a track makes it with this:
 * made any other way it would be a track of the main timeline, whichever timeline is being edited.
 */
export function trackFor(p: Project, kind: TrackKind, order: number, name?: string): Track {
  return makeTrack(kind, order, name, p.seq);
}
