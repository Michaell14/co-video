/**
 * Going into compound clips and coming back out.
 *
 * The timeline, the viewer and every command work on the project as the store shows it
 * (`ProjectStore.get`), and the store shows it from one sequence: the main timeline, or the inside
 * of a compound clip once `look` has said so. Which compound clips are open, one inside the other,
 * is this person's own and is kept in `useUI.seqPath`, each step with what the timeline it left
 * looked like. The two are changed together, here and nowhere else: `enterSequence` goes one step
 * in, `leaveSequence` comes back out, and `followSequences` comes back out by itself when a
 * compound clip that is open stops existing.
 *
 * What means the whole project, whichever timeline is open, is also said here: the marked range of
 * the main timeline (`rangeOfMain`), and whether two projects are the same to look at and to
 * listen to from the timeline that is open (`showsTheSame`).
 */
import {
  clipEnd,
  everySequence,
  findClip,
  innerFrameAt,
  instancesOf,
  isCompound,
  MAIN,
  memoByRef,
  reaches,
  secondsToFrame,
  sequenceOf,
  sequenceSpan,
  viewOf,
  type Clip,
  type ID,
  type Project,
  type ProjectStore,
} from '@tandem/core';
import { shownOn } from '../features/timeline/compoundChips';
import { toast } from '../ui/core';
import { clampPpf, useUI, type SeqLevel } from './ui';
import { getTimelineWidth, revealedScroll, revealMargin } from './view';

/** A marked range of a timeline, in its frames; `out` is the frame after the last. */
export interface MarkedRange {
  in: number;
  out: number;
}

/** What following someone goes by: the timeline they have open, and where their playhead is on it. */
export interface Followed {
  /** The compound clip they have open, by its sequence; absent on the main timeline. */
  seq?: ID;
  playhead: number;
}

/**
 * What going in and out needs of the open project: its store, and its player while it has one. The
 * watch over the open compound clips (`followSequences`) also asks who else is there, for someone
 * who follows one of them, and whether this person can change what they look at.
 */
export interface SequenceHost {
  readonly store: Pick<ProjectStore, 'get' | 'look' | 'subscribe'>;
  readonly player: {
    getFrame(): number;
    getState(): { range: MarkedRange | null; playing?: boolean };
    seek(frame: number): void;
    setRange(range: MarkedRange | null): void;
    pause?(): void;
  } | null;
  readonly peers?: { get(): readonly (Followed & { clientId: number })[] };
  readonly canEdit?: boolean;
}

/** Whether a compound clip plays its sequence frame for frame: then a frame inside is one frame of it. */
const onIdentityClock = (c: Clip): boolean => c.speed === 1 && !c.ramp && !c.reverse && !c.freeze;

/** The sequence a step of the path was gone into from. */
const outerOf = (path: readonly SeqLevel[], i: number): ID => (i > 0 ? path[i - 1].seq : MAIN);

/**
 * Open a compound clip: the timeline, the viewer and every edit are its inside from here on.
 * `via` is the clip it is opened through, on the timeline that is open now; without one (the
 * library, following someone) it is opened by its sequence alone.
 *
 * The playhead goes to the frame of the inside that the clip was showing under it, or to where
 * the contents begin when it was not on the clip, and it keeps its place on screen. Nothing stays
 * selected, the marked range is cleared, and a drag that was being previewed is let go. What the
 * timeline looked like is remembered for the way back.
 *
 * No compound clip is open twice. One that is open already, here or further out, is gone back to.
 * False when there is no such compound clip, or when it is the one that is open.
 */
export function enterSequence(host: SequenceHost, seq: ID, via: ID | null = null): boolean {
  const p = host.store.get();
  if (seq === MAIN || !Object.hasOwn(p.sequences, seq)) return false;
  const ui = useUI.getState();
  const path = ui.seqPath;
  const open = path.findIndex((level) => level.seq === seq);
  if (open >= 0) return leaveSequence(host, path.length - 1 - open);

  const { player } = host;
  const frame = Math.floor(player?.getFrame() ?? 0);
  const clip = via === null ? undefined : p.clips[via];
  const through = clip && clip.seqId === seq ? clip : null;
  const on = through !== null && frame >= through.start && frame < clipEnd(through);
  const inner = on ? innerFrameAt(through, frame - through.start, p) : (sequenceSpan(p, seq)?.start ?? 0);
  // Where the playhead is drawn stays where it is; one that was out of view comes into it.
  const width = getTimelineWidth();
  const x = frame * ui.ppf - ui.scrollX;
  const at = x >= 0 && x <= width ? x : revealMargin(width);
  const level: SeqLevel = {
    seq,
    via: through?.id ?? null,
    frame,
    range: player?.getState().range ?? null,
    scrollX: ui.scrollX,
    ppf: ui.ppf,
    entered: on ? undefined : inner,
  };
  // The path first: whoever hears of the store's new view finds the path that goes with it.
  ui.set({
    seqPath: [...path, level],
    selection: [],
    selectedTransition: null,
    preview: null,
    scrollX: Math.max(0, inner * ui.ppf - at),
  });
  // The session hands the player the view as the store tells of it, so the seek below is one
  // within the timeline that was opened.
  host.store.look(seq);
  player?.setRange(null);
  player?.seek(inner);
  return true;
}

/**
 * Note that the person has put the playhead of the open timeline somewhere: with a press on the
 * ruler, a step, a jump to an edit. Playback, and following someone, move it without that. It is
 * what `leaveSequence` goes by, so nothing is kept on the main timeline.
 */
export function notePlaced(): void {
  const { seqPath, set } = useUI.getState();
  const last = seqPath.at(-1);
  if (last && !last.moved) set({ seqPath: [...seqPath.slice(0, -1), { ...last, moved: true }] });
}

/**
 * Come back out of the open compound clip, `levels` steps of the path, to the timeline it was
 * opened from.
 *
 * The playhead stays on the frame it shows where that can be said: on the clip the compound clip
 * was opened through, when that clip is still there, plays its sequence frame for frame, and has
 * the frame within its length. Otherwise it goes back to where it stood before going in. So it
 * does for someone who had it somewhere else when they went in and has not put it anywhere inside
 * themselves: looking around in a compound clip, or playing it, does not cost them their place.
 *
 * The marked range, the scroll and the zoom of that timeline come back as they were (the scroll
 * gives way where a playhead that stays on its frame would be out of view), and the clip that was
 * opened is selected.
 *
 * False when no compound clip is open.
 */
export function leaveSequence(host: SequenceHost, levels = 1): boolean {
  const ui = useUI.getState();
  const path = ui.seqPath;
  const keep = Math.max(0, path.length - Math.max(0, Math.floor(levels)));
  if (keep === path.length) return false;
  const p = host.store.get();
  const { player } = host;
  // Out through one step after the other, each from the frame the step before came out at.
  let frame = Math.floor(player?.getFrame() ?? 0);
  let moved = path[path.length - 1].moved ?? false;
  let asItWas = false;
  for (let i = path.length - 1; i >= keep; i--) {
    const level = path[i];
    const outside = i > 0 && !!path[i - 1].moved;
    const untouched = level.entered !== undefined && (!moved || frame === level.entered);
    const clip = level.via === null ? undefined : viewOf(p, outerOf(path, i)).clips[level.via];
    const through = !untouched && clip && clip.seqId === level.seq && onIdentityClock(clip) ? clip : null;
    const out = through ? through.start + (frame - secondsToFrame(through.sourceIn, p.settings)) : null;
    if (through && out !== null && out >= through.start && out < clipEnd(through)) {
      frame = out;
      moved ||= outside;
      asItWas = false;
    } else {
      frame = level.frame;
      moved = outside;
      asItWas = true;
    }
  }
  const landed = path[keep];
  const to = outerOf(path, keep);
  const opened = landed.via !== null && viewOf(p, to).clips[landed.via] ? [landed.via] : [];
  const left = path.slice(0, keep);
  const width = getTimelineWidth();
  const x = frame * landed.ppf - landed.scrollX;
  // Where the person has put the playhead inside is where it stands out here: they have placed it
  // on this timeline too, for when they leave that one.
  if (moved && keep > 0 && !left[keep - 1].moved) left[keep - 1] = { ...left[keep - 1], moved };
  ui.set({
    seqPath: left,
    selection: [],
    selectedTransition: null,
    preview: null,
    ppf: landed.ppf,
    scrollX: asItWas || (x >= 0 && x <= width) ? landed.scrollX : revealedScroll(landed, frame, width),
  });
  host.store.look(to);
  // Selected once the store shows the timeline the clip is on: a selection is kept to the clips
  // of the open timeline.
  if (opened.length) useUI.getState().select(opened);
  player?.setRange(landed.range);
  player?.seek(frame);
  return true;
}

/**
 * The compound clip that the clips `ids` are, when they are one and nothing besides: its picture,
 * its sound, or the two of them, linked. The picture is given where there is one. Null for
 * anything else: no clip, a clip that is not a compound clip among them, or two compound clips.
 */
export function onlyCompound(p: Project, ids: readonly ID[]): Clip | null {
  const clips = ids.map((id) => p.clips[id]);
  const [first] = clips;
  if (!first || clips.some((c) => !c || !isCompound(c))) return null;
  const one = clips.every(
    (c) => c.seqId === first.seqId && (c.id === first.id || (c.linkId != null && c.linkId === first.linkId)),
  );
  return one ? (clips.find((c) => c.type !== 'audio') ?? first) : null;
}

/**
 * How many compound clips show the sequence `seq`, on every timeline together. The picture and the
 * sound of one compound clip are two clips, linked: they count once. A sequence that is gone can
 * still be asked about, by the clips it left behind. Clips that wait for a track (`lost`:
 * `ProjectStore.hiddenClips`) are on no timeline, and count like the others when they are given:
 * restoring one brings back a use of what it shows.
 */
export function usesOf(p: Project, seq: ID, lost: readonly Clip[] = []): number {
  const uses = new Set<string>();
  const links = new Set<ID>();
  for (const { clip, seq: holder } of instancesOf(p, seq)) {
    uses.add(clip.linkId == null ? `${holder}/clip/${clip.id}` : `${holder}/link/${clip.linkId}`);
    if (clip.linkId != null) links.add(clip.linkId);
  }
  for (const clip of lost) {
    // The other half of one that is still on a timeline is no use of its own.
    if (clip.seqId !== seq || (clip.linkId != null && links.has(clip.linkId))) continue;
    uses.add(clip.linkId == null ? `lost/clip/${clip.id}` : `lost/link/${clip.linkId}`);
  }
  return uses.size;
}

/** The sequences that some clips show themselves, not looking inside those. */
export const shownBy = (clips: Iterable<Clip>): ID[] => {
  const shown = new Set<ID>();
  for (const c of clips) if (c.seqId != null) shown.add(c.seqId);
  return [...shown];
};

type Sequences = ReturnType<typeof everySequence>;

/** The sequences that `from` leads to, through its own clips and those inside them, with itself. */
function reachedFrom(all: Sequences, from: readonly ID[]): ReadonlySet<ID> {
  const seen = new Set<ID>(from);
  for (const seq of seen)
    if (Object.hasOwn(all, seq)) for (const shown of shownOn(all[seq].clips).keys()) seen.add(shown);
  return seen;
}

const reachedFromMain = memoByRef((all: Sequences) => reachedFrom(all, [MAIN]));

/**
 * The compound clips that are in use, by their sequences: those the main timeline leads to, through
 * its own clips and the ones inside them, and those that `held` lead to. What else holds one is for
 * whoever asks to say: the ones that are open (`openSequences`), the ones that clips waiting for a
 * track show (`shownBy` of `ProjectStore.hiddenClips`). Without either it is what is shown.
 */
export function sequencesInUse(p: Project, held: readonly ID[] = []): ReadonlySet<ID> {
  const all = everySequence(p);
  return held.length ? reachedFrom(all, [MAIN, ...held]) : reachedFromMain(all);
}

/** What a timeline is called in a sentence: a compound clip by its name. */
export const timelineName = (p: Project, seq: ID): string =>
  seq === MAIN ? 'the main timeline' : (sequenceOf(p, seq)?.name ?? 'a compound clip');

/** Some timelines in a sentence, by their names: two are named, of more the first is and the rest counted. */
export const namesTold = (names: readonly string[]): string =>
  names.length < 3 ? names.join(' and ') : `${names[0]} and ${names.length - 1} other timelines`;

/**
 * The compound clips that someone is working in, by their sequences: those on `path`, which this
 * person has open, and the one each of the others in the project says they have open. Someone else
 * says only which one they are in, not how they came there. Where the main timeline does not lead
 * to it they can have come through any compound clip that does, so those count as open as well.
 */
export function openSequences(p: Project, path: readonly SeqLevel[], others: readonly { seq?: ID }[]): ID[] {
  const open = new Set(path.map((level) => level.seq));
  for (const { seq } of others) {
    if (seq === undefined || seq === MAIN || !sequenceOf(p, seq)) continue;
    open.add(seq);
    if (reaches(p, MAIN, seq)) continue;
    for (const id of Object.keys(everySequence(p))) if (reaches(p, id, seq)) open.add(id);
  }
  return [...open];
}

/** A host whose player can also be told to stop, which following does before it moves the playhead. */
export interface FollowHost extends SequenceHost {
  readonly player:
    | (Omit<NonNullable<SequenceHost['player']>, 'getState'> & {
        getState(): { range: MarkedRange | null; playing: boolean };
        pause(): void;
      })
    | null;
}

/**
 * How many steps of `path` someone keeps who is taken to the compound clip `to`: as many as lead
 * there. A path reads from the outside in, and going back leads one step out of it, so no compound
 * clip on it may lie inside one that comes after.
 */
function stepsKept(p: Project, path: readonly SeqLevel[], to: ID): number {
  for (let keep = path.length; keep > 0; keep--) {
    const steps = path.slice(0, keep).map((level) => level.seq);
    const last = steps[keep - 1];
    if (last !== to) {
      if (!reaches(p, last, to)) continue;
      steps.push(to);
    }
    if (steps.every((seq, i) => !steps.slice(i + 1).some((later) => reaches(p, later, seq)))) return keep;
  }
  return 0;
}

/**
 * Go where someone else is: onto the timeline they have open, and there to their playhead. Their
 * playhead counts in the frames of that timeline and says nothing about any other, so the timeline
 * comes first: the main one is gone back to, a compound clip is opened by its sequence. What is
 * open here and does not lead to theirs is left first (see `stepsKept`), so that going back from
 * there leads outwards.
 *
 * False, with nothing moved, when their timeline cannot be opened here: a compound clip this
 * project has not heard of yet. Following starts with this and goes by it for as long as it lasts.
 */
export function goToPeer(host: SequenceHost, peer: Followed): boolean {
  const theirs = peer.seq ?? MAIN;
  const p = host.store.get();
  if (p.seq !== theirs) {
    if (theirs !== MAIN && !Object.hasOwn(p.sequences, theirs)) return false;
    const path = useUI.getState().seqPath;
    leaveSequence(host, path.length - (theirs === MAIN ? 0 : stepsKept(p, path, theirs)));
    if (theirs !== host.store.get().seq) enterSequence(host, theirs);
  }
  const { player } = host;
  if (player && Math.abs(player.getFrame() - peer.playhead) > 0.5) {
    if (player.getState().playing) player.pause?.();
    player.seek(peer.playhead);
  }
  return true;
}

/**
 * What is said when a compound clip that was open is no more. Someone who follows another person
 * is where that person is, on the main timeline or not, and is told so by the viewer.
 */
export const removedNotice = (name: string | undefined, following = false): string => {
  const gone = `${name ?? 'The compound clip'} was removed.`;
  return following ? gone : `${gone} You are back on the main timeline.`;
};

/** What is said when nothing shows the open compound clip any more; `editable` to whoever can change it. */
export const unusedNotice = (name: string, editable = true): string =>
  `“${name}” is no longer used on any timeline.${editable ? ' What you change here is not shown.' : ''}`;

/**
 * Keep the path of open compound clips true to the project. One of them can stop existing while it
 * is open: someone deletes it from the library, its maker takes back having made it, a version is
 * restored. The person is then back on the main timeline, as they left it, or with whoever they
 * follow, and is told which compound clip went.
 *
 * It can also go on existing with nothing left that shows it: someone takes apart the one clip of
 * it, deletes that clip, or gives it a copy of its own. Nothing changes for the person inside, who
 * would go on working on what is not seen anywhere: that is said, once, when it happens or when
 * they come back out to it. One that nothing showed when it was opened is no news.
 *
 * Returns what ends the watch.
 */
export function followSequences(host: SequenceHost): () => void {
  // A compound clip that is gone cannot say what it was called: the names are kept while it is open.
  const names = new Map<ID, string>();
  /** The open ones, by whether something showed them when that was last of interest to the person. */
  const shown = new Map<ID, boolean>();
  return host.store.subscribe(() => {
    const path = useUI.getState().seqPath;
    for (const seq of shown.keys()) if (!path.some((level) => level.seq === seq)) shown.delete(seq);
    if (!path.length) {
      names.clear();
      return;
    }
    const p = host.store.get();
    const all = p.sequences;
    const gone = path.find((level) => !Object.hasOwn(all, level.seq));
    if (!gone) {
      const used = sequencesInUse(p);
      const open = path[path.length - 1].seq;
      for (const { seq } of path) {
        names.set(seq, all[seq].name);
        if (used.has(seq) || !shown.has(seq)) shown.set(seq, used.has(seq));
      }
      if (shown.get(open) && !used.has(open)) {
        shown.set(open, false);
        toast(unusedNotice(all[open].name, host.canEdit));
      }
      return;
    }
    const [first] = path;
    // Read before the store is told to look elsewhere: it tells this watch of that as well.
    const name = names.get(gone.seq);
    useUI.getState().set({
      seqPath: [],
      selection: [],
      selectedTransition: null,
      preview: null,
      ppf: first.ppf,
      scrollX: first.scrollX,
    });
    // A no-op when it was the open one that went: the store is back on the main timeline by itself.
    host.store.look(MAIN);
    host.player?.setRange(first.range);
    host.player?.seek(first.frame);
    const { following } = useUI.getState();
    const peer = host.peers?.get().find(({ clientId }) => clientId === following);
    if (peer) goToPeer(host, peer);
    toast(removedNotice(name, !!peer));
  });
}

/**
 * The marked range of the main timeline, whichever timeline is open. The player holds the range of
 * the open one; the main timeline's is the one remembered when it was first left.
 */
export function rangeOfMain(path: readonly SeqLevel[], marked: MarkedRange | null): MarkedRange | null {
  return path.length ? path[0].range : marked;
}

/**
 * The path with everything it counts in frames re-timed for a frame rate that changed by the
 * factor `k`: the timelines that were left are remembered in frames of the rate they were left at.
 * It goes by the rule the open timeline's own playhead, range and zoom go by.
 */
export function retimedPath(path: readonly SeqLevel[], k: number): SeqLevel[] {
  return path.map((level) => {
    const start = level.range && Math.round(level.range.in * k);
    return {
      ...level,
      frame: Math.round(level.frame * k),
      range:
        level.range && start !== null
          ? { in: start, out: Math.max(start + 1, Math.round(level.range.out * k)) }
          : null,
      ppf: clampPpf(level.ppf / k),
      entered: level.entered === undefined ? undefined : Math.round(level.entered * k),
    };
  });
}

/**
 * The playhead to go on from after a change that may have removed the compound clip that was
 * open. `frame` is where it stood on the timeline that was open before the change, and `path` the
 * compound clips that were open then. Someone the change has put back on the main timeline stands
 * where they left it, and that is the frame; anyone else is still where `frame` says.
 */
export function playheadAfter(frame: number | null, path: readonly SeqLevel[]): number | null {
  return path.length && !useUI.getState().seqPath.length ? path[0].frame : frame;
}

/**
 * The clips of the selection that the open timeline does not have because they are on another one
 * now: someone made a compound clip of them, or took the one they were in apart. A clip that is
 * nowhere (deleted, or without a track for the moment) is not among them: its undo brings it back
 * to where it was selected.
 */
export function selectedElsewhere(p: Project, selection: readonly ID[]): ID[] {
  return selection.filter((id) => !p.clips[id] && findClip(p, id) !== null);
}

/**
 * Whether `a` and `b` are the same to draw and to play from the timeline they show: the same
 * settings and media, the same tracks, clips and markers on that timeline, and the same contents
 * in every compound clip that can be reached from it. A project is a new object after every
 * change anywhere in it, also in a compound clip that this timeline never shows; the player is
 * handed a project only when this says it is another one to it.
 */
export function showsTheSame(a: Project, b: Project): boolean {
  if (a === b) return true;
  if (a.seq !== b.seq || a.settings !== b.settings || a.assets !== b.assets || a.folders !== b.folders)
    return false;
  if (a.tracks !== b.tracks || a.clips !== b.clips || a.markers !== b.markers) return false;
  // The clips at the top are the same objects, so both lead to the same sequences from there on.
  const ours = everySequence(a);
  const theirs = everySequence(b);
  const seen = new Set<ID>([a.seq]);
  const open = [a.clips];
  for (let clips = open.pop(); clips; clips = open.pop()) {
    for (const c of Object.values(clips)) {
      if (!isCompound(c) || seen.has(c.seqId as ID)) continue;
      const seq = c.seqId as ID;
      seen.add(seq);
      const here = Object.hasOwn(ours, seq) ? ours[seq] : undefined;
      const there = Object.hasOwn(theirs, seq) ? theirs[seq] : undefined;
      if (here !== there) return false;
      if (here) open.push(here.clips);
    }
  }
  return true;
}
