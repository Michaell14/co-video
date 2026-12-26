/**
 * Crossfades between two sounds, as somebody makes them, changes them and reads of them. A crossfade
 * is the `transIn` of the later of two sound clips that touch, as the transition of a picture is, and
 * what is heard of it is worked out in core (`crossfade.ts`). Here is which cuts one goes on, what goes
 * together with it, and what is said of it.
 */
import {
  adjacentNext,
  adjacentPrev,
  clamp,
  clipEnd,
  clipsOnTrack,
  crossfadeAt,
  cutTransitionWindow,
  framesToSeconds,
  heardFades,
  linkedIds,
  maxTransitionDuration,
  secondsToFrame,
  setTransition,
  tracksOf,
  type Clip,
  type Edit,
  type ID,
  type Project,
  type ProjectSettings,
  type Transition,
} from '@tandem/core';

/** What the transition of a sound is called in the document. Which type it has means nothing for its sound. */
export const CROSSFADE = 'crossfade';

const isSound = (c: Clip): boolean => c.type === 'audio';

/** Whether a clip is there and on a track that can be changed. */
const isFree = (p: Project, id: ID): boolean => !!p.clips[id] && !p.tracks[p.clips[id].trackId]?.locked;

/** The frames a crossfade of `seconds` has in a project, never none. */
export const crossfadeFrames = (seconds: number, s: ProjectSettings): number =>
  Math.max(1, secondsToFrame(seconds, s));

export const makeCrossfade = (duration: number): Transition => ({ type: CROSSFADE, duration, params: {} });

// ──────────────────────────────────────────────────────────────── which cuts ──

/**
 * The later clips of the cuts between two sounds that a crossfade was asked for on. Of the selected
 * sounds, and of those that belong to the selected pictures and are cut with them, the ones that
 * begin where another ends; where none does, the clips that begin where one of them ends. With no
 * sound to go by it is the cut between two sounds nearest `frame`.
 */
export function crossfadeTargets(p: Project, selection: readonly ID[], frame: number): ID[] {
  const chosen = soundsOf(p, selection);
  // One that is switched off is not heard, and there is nothing to come out of.
  const touching = (id: ID): boolean => isFree(p, id) && adjacentPrev(p, p.clips[id])?.enabled === true;
  if (chosen.length) {
    const heads = chosen.filter(touching);
    if (heads.length) return heads;
    return chosen.flatMap((id) => adjacentNext(p, p.clips[id])?.id ?? []).filter(touching);
  }
  if (selection.some((id) => p.clips[id])) return [];
  const rank = new Map(tracksOf(p).audio.map((t, i) => [t.id, i]));
  const cuts = Object.values(p.clips).filter((c) => isSound(c) && touching(c.id));
  const [nearest] = cuts.sort(
    (a, b) =>
      Math.abs(a.start - frame) - Math.abs(b.start - frame) ||
      (rank.get(a.trackId) ?? 0) - (rank.get(b.trackId) ?? 0),
  );
  return nearest ? [nearest.id] : [];
}

/**
 * Whether what `Add default transition` is asked for is a crossfade: only sounds are selected, or
 * nothing is and the timeline has cuts between sounds and none between pictures.
 */
export function meansCrossfade(p: Project, selection: readonly ID[], frame: number): boolean {
  const picked = selection.flatMap((id) => p.clips[id] ?? []);
  if (picked.length) return picked.every(isSound);
  const cut = (c: Clip): boolean => !isSound(c) && isFree(p, c.id) && !!adjacentPrev(p, c);
  return !Object.values(p.clips).some(cut) && crossfadeTargets(p, [], frame).length > 0;
}

/** The sounds among `ids`, and those linked to the pictures among them that begin with their picture. */
function soundsOf(p: Project, ids: readonly ID[]): ID[] {
  const out = new Set<ID>();
  for (const id of ids) {
    const c = p.clips[id];
    if (!c) continue;
    if (isSound(c)) out.add(id);
    else
      for (const other of linkedIds(p, id))
        if (isSound(p.clips[other]) && p.clips[other].start === c.start) out.add(other);
  }
  return [...out];
}

/** Put a crossfade of `duration` frames at the head of each of `ids`, as long as the clips there allow. */
export const crossfadeEdits = (p: Project, ids: readonly ID[], duration: number): Edit[] =>
  [...new Set(ids)].flatMap((id) => setTransition(p, id, 'in', makeCrossfade(duration)));

/**
 * The crossfades that go with transitions of `duration` frames at the heads of the pictures `ids`: on
 * the linked sound of each, where that is cut at the same frame, so that picture and sound go over
 * together and take as long. A sound that is cut elsewhere is left alone, as is one on a locked track
 * and one that has a crossfade.
 */
export function crossfadesWith(p: Project, ids: readonly ID[], duration: number): Edit[] {
  const edits = new Map<ID, Edit[]>();
  for (const id of ids) {
    const picture = p.clips[id];
    if (!picture || isSound(picture) || !adjacentPrev(p, picture)) continue;
    const length = Math.min(duration, maxTransitionDuration(p, picture, 'in'));
    for (const sound of soundsOf(p, [id]))
      if (isFree(p, sound) && !p.clips[sound].transIn && adjacentPrev(p, p.clips[sound]))
        edits.set(sound, crossfadeEdits(p, [sound], length));
  }
  return [...edits.values()].flat();
}

/** The clip whose head a crossfade dropped on `clipId` goes on: the cut nearer to `side`, or else the other one. */
export function crossfadeDrop(p: Project, clipId: ID, side: 'in' | 'out'): ID | null {
  const clip = p.clips[clipId];
  if (!clip || !isSound(clip)) return null;
  const head = adjacentPrev(p, clip) ? clip.id : null;
  const next = adjacentNext(p, clip)?.id ?? null;
  return side === 'in' ? (head ?? next) : (next ?? head);
}

// ─────────────────────────────────────────────────────────────── two together ──

/**
 * What goes with the transition on one side of a clip: the clips linked to it that have a transition
 * on that side as well, at the same frame. A picture and its sound go over into the next ones
 * together, and a change of length or a removal is meant for both while linked selection is on.
 */
export function transitionPartners(p: Project, clipId: ID, side: 'in' | 'out'): ID[] {
  const clip = p.clips[clipId];
  if (!clip) return [];
  const at = (c: Clip): number => (side === 'in' ? c.start : clipEnd(c));
  return linkedIds(p, clipId).filter((id) => {
    const c = p.clips[id];
    return id !== clipId && isFree(p, id) && at(c) === at(clip) && !!(side === 'in' ? c.transIn : c.transOut);
  });
}

/** The clip with a transition on one side, and with `linked` those that go with it. */
const together = (p: Project, clipId: ID, side: 'in' | 'out', linked: boolean): ID[] => [
  clipId,
  ...(linked ? transitionPartners(p, clipId, side) : []),
];

/** Give the transition on one side of a clip a length, and with `linked` its partners, each as far as it goes. */
export function transitionLength(
  p: Project,
  clipId: ID,
  side: 'in' | 'out',
  duration: number,
  linked: boolean,
): Edit[] {
  return together(p, clipId, side, linked).flatMap((id) => {
    const c = p.clips[id];
    const t = c && (side === 'in' ? c.transIn : c.transOut);
    return t ? setTransition(p, id, side, { ...t, duration }) : [];
  });
}

/** Take the transition off one side of a clip, and with `linked` off its partners. */
export const withoutTransition = (p: Project, clipId: ID, side: 'in' | 'out', linked: boolean): Edit[] =>
  together(p, clipId, side, linked).flatMap((id) => setTransition(p, id, side, null));

// ─────────────────────────────────────────────────────── the handle of a fade ──

/** What the edge of a sound clip was like when the handle of its fade was taken hold of. */
export interface FadeHeld {
  /** The clip that comes after the cut: the clip itself at its head, the next one at its end. */
  later: ID | null;
  /** The crossfade that was there, which is none or one that is not heard. */
  transIn: Transition | null;
}

export function fadeHeld(p: Project, clip: Clip, side: 'in' | 'out'): FadeHeld {
  const later = side === 'in' ? (adjacentPrev(p, clip) ? clip : null) : adjacentNext(p, clip);
  return { later: later?.id ?? null, transIn: later?.transIn ?? null };
}

/**
 * The handle of the fade on one side of `clip` taken to `length` frames into it. Less than none is
 * past the edge, and where another clip touches that edge the fade then becomes a crossfade with
 * it, which reaches as far to the other side of the cut. Brought back, it is a fade again and the cut is as
 * it was found: `over` says that this drag has been past the edge, and only then is there anything of its
 * own to take back. What somebody else puts on the cut meanwhile is theirs. `crossfade` is the length of
 * the one it is at, in frames, while it is at one.
 */
export function fadeTakenTo(
  p: Project,
  clip: Clip,
  side: 'in' | 'out',
  length: number,
  held: FadeHeld,
  over = false,
): { edits: Edit[]; crossfade: number | null } {
  const later = held.later ? p.clips[held.later] : undefined;
  const key = side === 'in' ? 'fadeIn' : 'fadeOut';
  const fade = clamp(Math.round(length), 0, clip.duration);
  const past = -Math.round(length);
  // The two can have come apart since, by somebody else's hand: then there is nothing to go over into.
  const still =
    side === 'in' ? later && adjacentPrev(p, later) : later && adjacentPrev(p, later)?.id === clip.id;
  if (past > 0 && later && still) {
    const duration = clamp(past * 2, 1, maxTransitionDuration(p, later, 'in'));
    return {
      edits: [
        { op: 'updateClip', id: clip.id, patch: { [key]: 0 } },
        { op: 'updateClip', id: later.id, patch: { transIn: makeCrossfade(duration) } },
      ],
      crossfade: duration,
    };
  }
  const edits: Edit[] = [{ op: 'updateClip', id: clip.id, patch: { [key]: fade } }];
  if (over && later) edits.push({ op: 'updateClip', id: later.id, patch: { transIn: held.transIn } });
  return { edits, crossfade: null };
}

// ──────────────────────────────────────────────────────────── what is heard ──

/** What there is to see and to say of the crossfade at the head of a sound clip. */
export interface CrossfadeState {
  /**
   * `heard` as long as it was asked for, `short` where a file has less beyond the cut, `bare` where
   * neither has anything, `through` where both sides are one take, and `alone` where no clip that is
   * switched on touches this one and there is no crossfade at all.
   */
  state: 'heard' | 'short' | 'bare' | 'through' | 'alone';
  /** Frames before and after the cut in which both are heard, and those it was asked to have. */
  before: number;
  after: number;
  wanted: { before: number; after: number };
}

/** The clip that is switched on next to the clip number `index` of `list`: before it (-1) or after it (1). */
function beside(list: readonly Clip[], index: number, step: -1 | 1): Clip | null {
  let i = index + step;
  while (list[i] && !list[i].enabled) i += step;
  return list[i] ?? null;
}

/**
 * The crossfade at the head of the clip number `index` of `list` (`clipsOnTrack`), or null
 * when it has none. A clip that is switched off is taken as if it were on: what it has shows all the same.
 */
export function crossfadeState(p: Project, list: readonly Clip[], index: number): CrossfadeState | null {
  const clip = list[index];
  if (!clip || !isSound(clip) || !clip.transIn) return null;
  const from = beside(list, index, -1);
  const fade = from && crossfadeAt(from, clip, p);
  if (!fade) {
    const after = Math.min(clip.transIn.duration, clip.duration);
    return { state: 'alone', before: 0, after, wanted: { before: 0, after } };
  }
  const { before, after, wanted, through } = fade;
  const short = before < wanted.before || after < wanted.after;
  const state = through ? 'through' : before + after === 0 ? 'bare' : short ? 'short' : 'heard';
  return { state, before, after, wanted };
}

/**
 * The clip number `index` of `list` (`clipsOnTrack`) with the fades it is heard with: without the one
 * at an edge where a crossfade is. It is the clip itself where there is none.
 */
export function asHeard(list: readonly Clip[], index: number): Clip {
  const clip = list[index];
  return isSound(clip) ? heardFades(clip, beside(list, index, -1), beside(list, index, 1)) : clip;
}

/** Whether a crossfade is at the head (`in`) or at the end (`out`) of a sound clip: a fade there is not heard. */
export function crossedAt(list: readonly Clip[], index: number, side: 'in' | 'out'): boolean {
  const clip = list[index];
  if (!isSound(clip)) return false;
  const other = beside(list, index, side === 'in' ? -1 : 1);
  return !!other && !!(side === 'in' ? cutTransitionWindow(other, clip) : cutTransitionWindow(clip, other));
}

/** `crossfadeState` of a clip by its id. */
export function crossfadeOf(p: Project, id: ID): CrossfadeState | null {
  const clip = p.clips[id];
  if (!clip) return null;
  const list = clipsOnTrack(p, clip.trackId);
  return crossfadeState(p, list, list.indexOf(clip));
}

// ──────────────────────────────────────────────────────────────── in words ──

/** A length of time as a sentence says it: `0.4 s`, and one of less than a tenth of a second `0.04 s`. */
export function secondsSaid(frames: number, s: ProjectSettings): string {
  const seconds = framesToSeconds(frames, s);
  return `${Number(seconds.toFixed(seconds < 0.095 ? 2 : 1))} s`;
}

/** The same as it is read out: `0.4 seconds`. */
export function secondsSpoken(frames: number, s: ProjectSettings): string {
  const seconds = secondsSaid(frames, s).replace(/ s$/, '');
  return `${seconds} ${seconds === '1' ? 'second' : 'seconds'}`;
}

/** A length of time as it stands beside the pointer that changes it: always as wide, so that it does not jump. */
export const secondsShown = (frames: number, s: ProjectSettings): string =>
  `${framesToSeconds(frames, s).toFixed(2)} s`;

export const NO_CUT_TO_FADE = 'A crossfade goes where two sound clips touch. Move them together first.';
/** What is said where a crossfade is dropped on a picture, and any other transition on a sound. */
export const FOR_SOUNDS = 'A crossfade goes between two sounds. For two pictures take Cross Dissolve.';
export const FOR_PICTURES = 'This one goes between two pictures. For two sounds take Crossfade.';
export const NOTHING_BEYOND =
  'There is no sound beyond this cut, so it only softens the cut. Trim one of the clips to make room.';
export const NO_CLIP_BEFORE =
  'No clip touches this one here, so there is no crossfade. Move them together or remove it.';

/** What the inspector says of a crossfade. */
export function crossfadeSaid(c: CrossfadeState, s: ProjectSettings): string {
  switch (c.state) {
    case 'alone':
      return NO_CLIP_BEFORE;
    case 'through':
      return 'Both sides are the same take, so the sound simply goes on.';
    case 'bare':
      return NOTHING_BEYOND;
    case 'short':
      return `Only ${secondsSaid(c.before + c.after, s)} can be heard: one of the clips has no more sound beyond the cut.`;
    case 'heard':
      return 'One sound fades into the next at an even level. Drag its edge in the timeline to change its length.';
  }
}

/** A crossfade as it is read out with its clip. */
export function crossfadeSpoken(
  c: Pick<CrossfadeState, 'state' | 'before' | 'after'>,
  s: ProjectSettings,
): string {
  if (c.state === 'alone') return 'its crossfade is not heard, because no clip touches it';
  if (c.state === 'bare') return 'soft cut from the clip before';
  return `crossfade of ${secondsSpoken(c.before + c.after, s)} from the clip before`;
}

/** What a pointer that rests on the bar of a crossfade is told, where not all of it is heard. */
export function crossfadeTip(c: CrossfadeState, s: ProjectSettings): string | null {
  if (c.state === 'heard') return null;
  if (c.state !== 'short') return crossfadeSaid(c, s);
  const [heard, wanted] = [c.before + c.after, c.wanted.before + c.wanted.after];
  return `Only ${secondsSaid(heard, s)} of ${secondsSaid(wanted, s)} can be heard: the sound ends there.`;
}
