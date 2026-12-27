/**
 * Compound clips: making one out of the clips of a timeline, taking one apart again, placing one
 * from the library, and what the library does with the sequences they show.
 *
 * Like every operation these are pure: each reads a project and returns the one list of edits
 * that carries it out, in an order `applyEdits` takes (a sequence before its tracks, a track
 * before the clips on it). `p` is always the timeline being edited, which can be the inside of a
 * compound clip: the clips it names are clips of `p`, and what it adds goes into `p`.
 *
 * An operation that cannot be carried out returns no edits and the sentence that says why
 * (`Refused`). The sentences are for the person editing and are shown as they are.
 */
import { type Crossfade, crossfadeAt, evenAcross, heardFades, playsOn } from './crossfade';
import { DEFAULT_GRADE, MAIN, MAX_NEST, isVisual, makeClip } from './defaults';
import { derivedId, newId } from './ids';
import { effectsOf, lookOf } from './looks';
import { cutTransitionWindow } from './frame';
import { canSound, heardTracks, soundWithin, within } from './mixdown';
import {
  type OpResult,
  cutEdges,
  freeForFilmSound,
  insertClips,
  landingTrack,
  nextOrder,
  retime,
} from './ops';
import {
  audibleTracks,
  clipEnd,
  clipsOnTrack,
  isRegionFree,
  linkedIds,
  trackLabel,
  tracksOf,
  withLinked,
} from './query';
import {
  NEST_DEEP,
  above,
  below,
  everySequence,
  findClip,
  innerFrameAt,
  instanceState,
  instancesIn,
  instancesOfEach,
  nestRefusal,
  onIdentityClock,
  reachedFrom,
  sequenceOf,
  sequenceSpan,
  trackFor,
  viewOf,
} from './sequences';
import { framesToSeconds, secondsToFrame } from './time';
import { movedTrackKeys } from './trackLine';
import type { Clip, Edit, ID, Project, Sequence, Track, TrackDuck, Transition } from './types';
import { deepEqual, memoByRef } from './util';

/** An operation that was not carried out: no edits, and why, for the person who asked for it. */
export interface Refused {
  edits: Edit[];
  refused: string;
}

/** Whether the result of an operation is a refusal. */
export const isRefused = (r: object): r is Refused =>
  'refused' in r && typeof (r as Refused).refused === 'string';

const refuse = (refused: string): Refused => ({ edits: [], refused });

// ─────────────────────────────────────────────────────────────── sentences ──

export const MAKE_NOTHING_SELECTED = 'Select the clips to make a compound clip from.';
export const NOTE_OWN_CONTENTS =
  'Adjustment layers and blend modes inside a compound clip act only on its own contents.';
export const NOTE_EDGE_TRANSITION = 'The transition at the edge of the compound clip holds its edge frame.';
/** What to say of a crossfade between the compound clip and a clip beside it that had more to fade over before. */
export const NOTE_EDGE_CROSSFADE =
  'A crossfade at the edge of the compound clip is shorter now: there is no sound beyond the edge.';
/** What to say of a crossfade between a clip inside and one outside that no longer touch. */
export const NOTE_EDGE_CUT = 'A crossfade at the edge of the compound clip is a hard cut now.';
/** What to say when music goes inside that went down for a voice, and the voice stays outside. */
export const NOTE_DUCK_LEFT =
  'The music in the compound clip no longer goes down while somebody speaks outside it.';
/**
 * Solo is a way of listening and is not carried into a compound clip. While a track is soloed, what
 * is heard of the clips that went inside can differ from what was heard of them before.
 */
export const NOTE_SOLO = 'A track is soloed, so this may sound different until solo is off.';
export const COMPOUND_MISSING = 'The compound clip this shows no longer exists.';
export const COMPOUND_TOO_LARGE = 'This compound clip is too large to duplicate.';
/** What an operation on one compound clip says when the clip it was given is not one. */
export const NOT_A_COMPOUND = 'Select a compound clip first.';

/** The most clips a sequence can hold and still be copied whole. */
export const DUPLICATE_LIMIT = 5000;

const trackName = (p: Project, t: Track): string => t.name || trackLabel(p, t);

/**
 * What a clip is called wherever it is named. A compound clip has one name, that of the sequence it
 * shows: every clip that shows it is called the same, and so is its entry in the library. A name of
 * its own, which a file or an earlier version can have given it, counts only when that sequence no
 * longer exists. Any other clip is called by its own name, else by the kind of clip it is.
 */
export function clipLabel(p: Project, c: Clip): string {
  if (c.seqId != null) return sequenceOf(p, c.seqId)?.name || c.name || 'Compound clip';
  return c.name || c.type;
}

/** The most of what a title says that is quoted in a sentence, in characters. */
const TITLE_SAID = 32;

/**
 * What a clip is called in a sentence about it. A title is known by the words it shows, which is
 * what the timeline has on it: all titles that nobody named are called “Text”. Long ones are cut.
 */
export function calledIn(p: Project, c: Clip): string {
  const words = c.type === 'text' ? [...(c.text?.content ?? '').replace(/\s+/g, ' ').trim()] : [];
  if (!words.length) return clipLabel(p, c);
  return words.length > TITLE_SAID ? `${words.slice(0, TITLE_SAID).join('').trimEnd()}…` : words.join('');
}

/** The order of a new track directly above `under` in `lanes` (bottom to top): midway to the next one up. */
function orderAbove(lanes: readonly Track[], under: Track): number {
  const next = lanes[lanes.indexOf(under) + 1];
  return next ? (under.order + next.order) / 2 : under.order + 1;
}

/** The order of a new track directly below `over` in `lanes`: midway to the next one down. */
function orderBelow(lanes: readonly Track[], over: Track): number {
  const next = lanes[lanes.indexOf(over) - 1];
  return next ? (over.order + next.order) / 2 : over.order - 1;
}

/** `lanes` with `track` put in where its order places it. */
function seat(lanes: Track[], track: Track): void {
  let i = lanes.length;
  while (i > 0 && lanes[i - 1].order > track.order) i--;
  lanes.splice(i, 0, track);
}

/**
 * The cuts of a track that a transition runs across from both sides: the clip it comes out of and
 * the clip it goes into, whose `transIn` it is. These are the pairs that drawing a frame makes: of
 * the enabled clips of the track, each with the one before it, where the two touch.
 */
function transitionPairs(p: Project, trackId: ID): [Clip, Clip][] {
  const pairs: [Clip, Clip][] = [];
  let prev: Clip | null = null;
  for (const c of clipsOnTrack(p, trackId)) {
    if (!c.enabled) continue;
    if (prev && c.transIn && clipEnd(prev) === c.start) pairs.push([prev, c]);
    prev = c;
  }
  return pairs;
}

// ──────────────────────────────────────────────────────────────────── make ──

export interface MakeCompoundOptions {
  /** The time the compound clip is made at, in milliseconds, for its entry in the library. */
  now: number;
  /** What to call it. Left out, it is the next "Compound N". */
  name?: string;
}

export interface MadeCompound {
  edits: Edit[];
  /** The new sequence: what the compound clip shows. */
  seq: ID;
  /** The picture and the sound of the compound clip, as far as it has them, for selecting them. */
  created: ID[];
  /** What the person should know about the result, in sentences, for one notice. */
  notes: string[];
}

/** The next free name of the kind "Compound 3": one more than the highest in use. */
function nextName(p: Project): string {
  let highest = 0;
  for (const s of Object.values(everySequence(p))) {
    const m = /^Compound (\d+)$/.exec(s.name);
    if (m) highest = Math.max(highest, Number(m[1]));
  }
  return `Compound ${highest + 1}`;
}

/**
 * Make one compound clip of the clips `ids` and everything linked to them.
 *
 * The clips move into a new sequence by a change of track alone: each stays at the frame it is at,
 * so a frame inside the compound clip is the frame of `p` it was made at, and nothing else about
 * a clip is written. The sequence gets one track for each track the clips were on, in the same
 * order. In their place comes the compound clip over the frames they spanned: its picture, when
 * one of them draws, and its sound, when one of them sounds, linked to each other.
 *
 * The picture goes on the lowest track the clips were on that is showing and holds nothing else
 * over those frames, else on a new track directly above the highest one they were on. The sound
 * goes back on the track the clips' sound was on, when that was one track with nothing else there
 * over those frames; the sequence's sound track is then a plain one, and the outer track goes on
 * shaping the sound. Otherwise the sequence's sound tracks take the level, the volume points, pan,
 * EQ, compressor, ducking, mark for speech and mute of the tracks the sound was on, and the compound
 * clip's sound goes where nothing is done to it a second time. That is the first track that is
 * plain, not locked and holds nothing else over those frames, looked for among those tracks and then
 * among the others that are not soloed (one that is would let sound be heard that the solo keeps
 * silent); else it is a new track below all of them, which is often out of sight. Clips that were
 * not chosen stay where they are.
 *
 * Music that goes down while somebody speaks outside has to go on doing so. Inside there is nobody
 * to hear, so where all of the sound that goes in went down in one way and none of it is speech, the
 * track that takes the sound of the compound clip goes down in that way. Where the tracks went down
 * in different ways, `notes` says that the music no longer does.
 *
 * A transition across a cut between a chosen clip and one that was not is kept when the picture of
 * the compound clip comes to stand on that track with its edge on that cut. It is then the
 * compound clip's transition. Where that is not so the whole operation is refused: a transition is
 * never left with one of its two clips.
 *
 * A crossfade between two sounds goes by the same rule, but nothing is refused for one: where the
 * sound of the compound clip does not come to stand at that cut, it is a hard cut from then on, and
 * `notes` says so. Between two pieces of one take it is taken off. A hard cut there is what was heard.
 */
export function makeCompound(p: Project, ids: ID[], o: MakeCompoundOptions): MadeCompound | Refused {
  const chosen = withLinked(p, ids)
    .map((id) => p.clips[id])
    .filter((c) => !!p.tracks[c.trackId]);
  if (!chosen.length) return refuse(MAKE_NOTHING_SELECTED);
  const selected = new Set(chosen.map((c) => c.id));
  const { video, audio } = tracksOf(p);
  const used = new Set(chosen.map((c) => c.trackId));
  const locked = [...video.slice().reverse(), ...audio].find((t) => used.has(t.id) && t.locked);
  if (locked)
    return refuse(
      `Unlock ${trackName(p, locked)} first: a clip that has to go into the compound clip is on it.`,
    );

  // How deep the new sequence goes: one below the deepest compound clip that moves into it.
  let inside = 0;
  for (const c of chosen) if (c.seqId != null) inside = Math.max(inside, below(p, c.seqId) + 1);
  if (above(p, p.seq) + 1 + inside > MAX_NEST) return refuse(NEST_DEEP);

  let S = Infinity;
  let E = -Infinity;
  for (const c of chosen) {
    S = Math.min(S, c.start);
    E = Math.max(E, clipEnd(c));
  }
  const usedVideo = video.filter((t) => used.has(t.id));
  const usedAudio = audio.filter((t) => used.has(t.id));
  const wantPicture = chosen.some((c) => isVisual(c.type));
  const wantSound = chosen.some((c) => c.type === 'audio');
  const pairs = new Map([...video, ...audio].map((t) => [t.id, transitionPairs(p, t.id)]));

  // The picture's track. A track is no place for it either when a clip that follows on it fades in
  // from nothing: with the compound clip before it, that would turn into a transition out of the
  // compound clip, and the picture would change. For the sound it is the same with a crossfade that
  // no clip touches, which is not heard.
  const turnsFade = (t: Track): boolean =>
    clipsOnTrack(p, t.id).some(
      (c) =>
        c.enabled &&
        !selected.has(c.id) &&
        c.start === E &&
        c.transIn !== null &&
        !pairs.get(t.id)?.some(([, into]) => into === c),
    );
  const outer: Track[] = [];
  let pictureTrack: Track | null = null;
  if (wantPicture) {
    pictureTrack =
      usedVideo.find((t) => !t.hidden && isRegionFree(p, t.id, S, E, selected) && !turnsFade(t)) ?? null;
    if (!pictureTrack) {
      const top = usedVideo[usedVideo.length - 1];
      pictureTrack = trackFor(p, 'video', top ? orderAbove(video, top) : nextOrder(p, 'video'));
      outer.push(pictureTrack);
    }
  }

  // Transitions that the edge of the compound clip would part from one of their two clips.
  let transIn: Transition | null = null;
  let kept = false;
  const handedOver = new Set<ID>();
  for (const t of video) {
    for (const [from, into] of pairs.get(t.id) ?? []) {
      if (selected.has(from.id) === selected.has(into.id)) continue;
      const here = pictureTrack?.id === t.id;
      if (here && selected.has(into.id) && into.start === S) {
        // The compound clip comes in through it, in place of the clip that did.
        transIn = into.transIn;
        handedOver.add(into.id);
        kept = true;
      } else if (here && selected.has(from.id) && clipEnd(from) === E) {
        // The clip after the compound clip keeps it, and now comes in from the compound clip.
        kept = true;
      } else {
        return refuse(
          `Cannot make a compound clip: the transition between “${calledIn(p, from)}” and “${calledIn(p, into)}” would be cut in two. Select both clips or remove the transition.`,
        );
      }
    }
  }

  const seq = newId();
  const within = viewOf(p, seq);
  // One track of sound with nothing else on it over these frames can go on carrying the sound.
  const soundStays =
    usedAudio.length === 1 && isRegionFree(p, usedAudio[0].id, S, E, selected) && !turnsFade(usedAudio[0]);
  const inner = new Map<ID, Track>();
  for (const t of [...usedVideo, ...usedAudio]) {
    const made: Track = { ...trackFor(within, t.kind, t.order, t.name), height: t.height };
    if (t.kind === 'video') made.hidden = t.hidden;
    else if (!soundStays) {
      made.volume = t.volume;
      made.pan = t.pan;
      made.eq = t.eq;
      made.compressor = t.compressor;
      made.muted = t.muted;
      made.speech = t.speech;
      made.duck = t.duck;
      // A frame inside is the frame of this timeline that it was, so the points are where they were.
      made.volumeKeys = t.volumeKeys;
    }
    inner.set(t.id, made);
  }
  const speaking = usedAudio.some((t) => t.speech);
  // How all of the sound that goes inside goes down while somebody speaks out here.
  const ducked = usedAudio.length && !speaking ? duckOf(usedAudio[0]) : null;
  const duck = usedAudio.every((t) => deepEqual(duckOf(t), ducked)) ? ducked : null;
  /** Whether the sound of the compound clip is on this track what it was on the tracks it was on. */
  const carries = (t: Track): boolean =>
    plainSound({ ...t, duck: null }) && deepEqual(duckOf(t), duck) && (!t.speech || speaking);
  let soundTrack: Track | null = null;
  if (wantSound) {
    soundTrack =
      [...usedAudio, ...audio.filter((t) => !t.solo)].find(
        (t) =>
          !t.locked && (soundStays || carries(t)) && isRegionFree(p, t.id, S, E, selected) && !turnsFade(t),
      ) ?? null;
    if (!soundTrack) {
      soundTrack = { ...trackFor(p, 'audio', nextOrder(p, 'audio')), duck };
      outer.push(soundTrack);
    }
  }

  // Crossfades between a sound that goes inside and one that stays out here.
  let fadesIn: Transition | null = null;
  const crossfadeNotes = new Set<string>();
  /** What else is written to clips at such a cut, inside and out here. */
  const atCut = new Map<ID, Partial<Clip>>();
  const alsoWrite = (c: Clip, patch: Partial<Clip>): void =>
    void atCut.set(c.id, { ...atCut.get(c.id), ...patch });
  for (const t of usedAudio) {
    for (const [from, into] of pairs.get(t.id) ?? []) {
      const comesIn = selected.has(into.id);
      if (selected.has(from.id) === comesIn) continue;
      const fade = crossfadeAt(from, into, p) as Crossfade;
      if (fade.through) {
        // One take, which simply went on, and goes on where nothing fades. The fades that the two
        // pieces have at the cut were not heard, and would be without the crossfade that covered them.
        if (from.fadeOut) alsoWrite(from, { fadeOut: 0 });
        alsoWrite(into, { transIn: null, fadeIn: 0 });
        if (!evenAcross(from, into)) crossfadeNotes.add(NOTE_EDGE_CUT);
      } else if (soundTrack?.id === t.id && (comesIn ? into.start === S : clipEnd(from) === E)) {
        // The compound clip crossfades in place of the clip that did, and that clip does nothing by
        // itself there. It has nothing beyond its edge, on whichever side of the cut it is.
        if (comesIn) {
          fadesIn = into.transIn;
          alsoWrite(into, { transIn: null, fadeIn: 0 });
        } else if (from.fadeOut) alsoWrite(from, { fadeOut: 0 });
        if (comesIn ? fade.before : fade.after) crossfadeNotes.add(NOTE_EDGE_CROSSFADE);
      } else crossfadeNotes.add(NOTE_EDGE_CUT);
    }
  }

  const linkId = pictureTrack && soundTrack ? newId() : null;
  const half: Partial<Clip> = {
    seqId: seq,
    assetId: null,
    start: S,
    duration: E - S,
    sourceIn: framesToSeconds(S, p.settings),
    name: '',
    linkId,
  };
  const halves: Clip[] = [];
  if (pictureTrack) halves.push(makeClip('video', pictureTrack.id, { ...half, transIn }));
  if (soundTrack) halves.push(makeClip('audio', soundTrack.id, { ...half, transIn: fadesIn }));

  const edits: Edit[] = [
    { op: 'addSequence', sequence: { id: seq, name: o.name ?? nextName(p), createdAt: o.now } },
  ];
  for (const track of inner.values()) edits.push({ op: 'addTrack', track });
  for (const track of outer) edits.push({ op: 'addTrack', track });
  for (const c of chosen) {
    const patch: Partial<Clip> = { trackId: (inner.get(c.trackId) as Track).id };
    if (handedOver.has(c.id)) patch.transIn = null;
    edits.push({ op: 'updateClip', id: c.id, patch: { ...patch, ...atCut.get(c.id) } });
  }
  for (const [id, patch] of atCut) if (!selected.has(id)) edits.push({ op: 'updateClip', id, patch });
  for (const clip of halves) edits.push({ op: 'addClip', clip });

  const notes: string[] = [];
  if (chosen.some((c) => c.type === 'adjustment' || c.blend !== 'normal')) notes.push(NOTE_OWN_CONTENTS);
  if (pictureTrack) {
    const between = cameBetween(p, video, usedVideo, pictureTrack, selected, S, E);
    if (between)
      notes.push(`“${calledIn(p, between)}” was between the selected clips; check the stacking order.`);
  }
  if (kept) notes.push(NOTE_EDGE_TRANSITION);
  notes.push(...crossfadeNotes);
  if (!soundStays && !duck && usedAudio.some(duckOf) && speaksBeside(p, selected, S, E))
    notes.push(NOTE_DUCK_LEFT);
  if (wantSound && audio.some((t) => t.solo)) notes.push(NOTE_SOLO);
  return { edits, seq, created: halves.map((c) => c.id), notes };
}

/** Whether a clip that was not chosen is on a track somebody speaks on, over the frames [S, E). */
const speaksBeside = (p: Project, selected: ReadonlySet<ID>, S: number, E: number): boolean =>
  heardTracks(p).some(
    (t) =>
      t.speech &&
      clipsOnTrack(p, t.id).some((c) => !selected.has(c.id) && canSound(c) && c.start < E && clipEnd(c) > S),
  );

/**
 * The first clip that was not chosen, drawn over the frames [S, E), which the compound clip changes
 * places with: it lay under some of the chosen clips and now lies over all of them, or the other
 * way round. That is a clip on a track between the tracks the chosen clips were on. Null when the
 * stacking is as it was.
 */
function cameBetween(
  p: Project,
  video: readonly Track[],
  usedVideo: readonly Track[],
  pictureTrack: Track,
  selected: ReadonlySet<ID>,
  S: number,
  E: number,
): Clip | null {
  // Places in the stack, bottom to top. A new track for the picture stands directly above the
  // highest track the clips were on.
  const place = (t: Track): number => video.indexOf(t);
  const top = usedVideo[usedVideo.length - 1];
  const picture = video.includes(pictureTrack) ? place(pictureTrack) : top ? place(top) + 0.5 : Infinity;
  const places = usedVideo.map(place);
  for (const t of video) {
    if (t.hidden) continue;
    const at = place(t);
    const swapped = at > picture ? places.some((u) => u > at) : places.some((u) => u < at);
    if (!swapped) continue;
    for (const c of clipsOnTrack(p, t.id)) {
      if (c.start >= E) break;
      if (!selected.has(c.id) && c.enabled && isVisual(c.type) && clipEnd(c) > S) return c;
    }
  }
  return null;
}

// ────────────────────────────────────────────────────────────── take apart ──

export interface TakenApart {
  edits: Edit[];
  /** The clips that came out of the compound clip, for selecting them. */
  created: ID[];
  /**
   * What the compound clip had of its own that the clips inside come out without, in words for a
   * question to the person: "effects", "grade". Empty when it had nothing of its own.
   */
  dropped: string[];
  /**
   * What is seen or heard otherwise after taking it apart, as sentences to show afterwards: the
   * track its sound was on shaped all of that sound, and no longer shapes what went onto tracks of
   * its own; a fade that its edge ran through is gone; a fade from nothing now has a neighbour, or
   * one from a neighbour none; a blend mode now acts on what lay under the compound clip; a solo no
   * longer has the same clips under it.
   */
  notes: string[];
}

/** What a compound clip can have of its own, by the word for it, each with the test for having it. */
const OWN: [string, (c: Clip) => boolean][] = [
  [
    'transform',
    (c) =>
      c.x !== 0 ||
      c.y !== 0 ||
      c.scaleX !== 1 ||
      c.scaleY !== 1 ||
      c.rotation !== 0 ||
      c.anchorX !== 0.5 ||
      c.anchorY !== 0.5 ||
      c.flipH ||
      c.flipV,
  ],
  ['opacity', (c) => c.opacity !== 1],
  ['blend mode', (c) => c.blend !== 'normal'],
  ['crop', (c) => c.cropL !== 0 || c.cropT !== 0 || c.cropR !== 0 || c.cropB !== 0],
  ['mask', (c) => c.mask !== null],
  ['look', (c) => !!lookOf(c)],
  ['effects', (c) => effectsOf(c).length > 0],
  ['grade', (c) => c.grade !== null && !deepEqual(c.grade, DEFAULT_GRADE)],
  ['keyframes', (c) => Object.values(c.keyframes).some((list) => list.length > 0)],
  ['transitions', (c) => c.type !== 'audio' && (c.transIn !== null || c.transOut !== null)],
  ['crossfades', (c) => c.type === 'audio' && c.transIn !== null],
  ['volume', (c) => c.volume !== 0],
  ['mute', (c) => c.audioMuted],
  ['pan', (c) => c.pan !== 0],
  ['fades', (c) => c.fadeIn !== 0 || c.fadeOut !== 0],
];

/** What to say when `cutEdges` took something from a clip that was seen or heard up to the cut. */
export const NOTE_EDGES = 'Fades and transitions cut by the edge of the compound clip were removed.';

/** What to say when a layer that acts on what is under it comes out, and there is something under it. */
export const NOTE_ACTS_BELOW =
  'Adjustment layers and blend modes that were inside now act on everything below them.';

/** What to say when sounds come out that a soloed track of the sequence had left out: solo does not come out with them. */
export const NOTE_SOLO_INSIDE = 'A track inside was soloed, so sounds that were silent before are heard now.';

/** What to say when a picture is taken apart alone and there is sound in its sequence. */
export const NOTE_SOUND_LEFT = 'The sound inside was not heard and stays behind.';

/** A clip that comes out of a compound clip, and what there is beside it on its track inside. */
interface Beside {
  /** The enabled clip it comes out of through its own `transIn`. */
  prev?: Clip;
  /** The enabled clip after it that comes in through a transition from it. */
  next?: Clip;
}

/**
 * Whether a fade, a transition or a title's animation of the clip `c` comes out of a compound clip
 * that shows the frames `[from, until)` otherwise than it was seen or heard in it. `c` lies in those
 * frames, and an edge of the compound clip can run through it: what was still to be seen of a fade
 * there is gone (`cutEdges`), and a fade that is left is never longer than what is left of the clip.
 * One that lay all outside had no part in what the compound clip showed. A transition also ends at an
 * edge that lies right on it: the other clip of the two does not come out.
 */
function edgeThrough(c: Clip, { prev, next }: Beside, from: number, until: number): boolean {
  if (!c.enabled) return false;
  const left = (x: Clip): number => Math.min(clipEnd(x), until) - Math.max(x.start, from);
  /** How much of the clip is cut off at either end. */
  const head = Math.max(0, from - c.start);
  const tail = Math.max(0, clipEnd(c) - until);
  /** Whether a fade of `length` frames at an end that loses `off` of them comes out otherwise. */
  const changes = (length: number, off: number): boolean => length > (off || left(c));
  if (c.type === 'audio') {
    // A fade under a crossfade was not heard. The crossfade itself is gone through below.
    const heard = heardFades(c, prev ?? null, next ?? null);
    if (changes(heard.fadeIn, head) || changes(heard.fadeOut, tail)) return true;
  }
  if (c.text) {
    const { animIn, animOut } = c.text;
    if (head > 0 && animIn.type !== 'none' && animIn.duration > head) return true;
    if (tail > 0 && animOut.type !== 'none' && animOut.duration > tail + 1) return true;
  }
  const into = prev ? cutTransitionWindow(prev, c) : null;
  if (prev && into) {
    if (from >= c.start ? into.duration - into.before > head : into.duration > Math.min(left(prev), left(c)))
      return true;
  } else if (c.transIn && c.type !== 'audio' && changes(Math.min(c.transIn.duration, c.duration), head))
    return true;
  // The clip after it, when that does not come out: the transition into it begins before the cut.
  const out = next ? cutTransitionWindow(c, next) : null;
  if (out) return until <= clipEnd(c) && out.before > tail;
  // Without a clip beside it, a picture fades here. A sound has a crossfade there and nothing to hear of it.
  return !!c.transOut && c.type !== 'audio' && changes(Math.min(c.transOut.duration, c.duration), tail);
}

/**
 * What a sound comes out of a compound clip without where the crossfade at its edge stays behind: the
 * fade that it has there itself was not heard under the crossfade, and would be now.
 */
function withoutCovered(c: Clip, { prev, next }: Beside, from: number, until: number): Partial<Clip> {
  const { fadeIn, fadeOut } = heardFades(c, prev ?? null, next ?? null);
  const patch: Partial<Clip> = {};
  if (c.start === from && fadeIn !== c.fadeIn) patch.fadeIn = 0;
  if (clipEnd(c) === until && fadeOut !== c.fadeOut) patch.fadeOut = 0;
  return patch;
}

/** How a track goes down while somebody speaks, or null when it does not. */
const duckOf = (t: Track): TrackDuck | null => (t.duck?.enabled ? t.duck : null);

/**
 * Whether a track of sound changes what goes through it: by its level or its volume points, its pan,
 * its EQ, its compressor, or by going down while somebody speaks.
 */
const shapesSound = (t: Track): boolean =>
  (t.volumeKeys?.length ? true : t.volume !== 0) ||
  t.pan !== 0 ||
  !!t.eq?.enabled ||
  !!t.compressor?.enabled ||
  !!duckOf(t);

/** Whether a track of sound leaves the sound as it is: the settings a new track has. */
const plainSound = (t: Track): boolean => !shapesSound(t) && !t.muted;

/**
 * Put the contents of a compound clip in its place. `clipId` is its picture or its sound; the
 * other one is taken apart with it when the two are linked.
 *
 * Each clip of the sequence that lies in the frames the compound clip shows comes out as a copy,
 * at the frame it was showing at and cut to those frames as an overwrite would cut it. The picture
 * brings out the clips that draw, the sound those that sound. A compound clip inside comes out as
 * a compound clip. A compound clip that is switched off showed and sounded nothing, and its clips
 * come out switched off. Then the compound clip itself is removed; its sequence, and every other
 * clip that shows it, stay as they are.
 *
 * The lowest track of the sequence that is showing goes onto the track of the picture. Each track
 * above it goes onto the next track above the last one used that is not locked or hidden and has
 * room over those frames (and no clip that would start to dissolve into or out of what lands
 * there), else onto a new track directly above the last one used. What lay over the compound clip
 * goes on lying over all of it: a track with a clip that is seen over the frames of what is still to
 * come out is neither used nor passed, and the new tracks go under it. A hidden track of the
 * sequence always gets a new hidden track of its own, and so does every track above the lowest when
 * the compound clip is itself on a hidden track. The first track of sound with plain settings goes
 * onto the track of the sound; every other gets a new track with its level, pan, EQ, compressor and
 * mute, its volume points, its ducking and its mark for speech, muted as well when the track of the
 * sound is. The track of the sound shaped all of it while it was one clip, and does not shape what is
 * now on tracks of their own: where it has anything to shape sound with, `notes` says so. Solo is a way of listening, and no
 * track gets it: `notes` says so where other sounds are heard for it.
 *
 * The copies, their links and the tracks made for them have ids worked out from the ids of the
 * compound clip and of what is copied. Two people who take the same compound clip apart at the
 * same moment so make the same clips, once.
 *
 * What the compound clip had of its own (`dropped`) is not handed on to the copies. `notes` also says
 * what comes out otherwise than it was seen or heard: a fade that the edge of the compound clip ran
 * through, a fade beside it that has another neighbour now or none, a layer that now acts on what
 * lay under the compound clip, and sound that a picture alone leaves.
 */
export function takeApart(p: Project, clipId: ID): TakenApart | Refused {
  const named = p.clips[clipId];
  if (!named || named.seqId == null) return refuse(NOT_A_COMPOUND);
  const seqId = named.seqId;
  if (!sequenceOf(p, seqId)) return refuse(COMPOUND_MISSING);
  const halves = linkedIds(p, clipId)
    .map((id) => p.clips[id])
    .filter((c) => c.seqId === seqId)
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  for (const h of halves) {
    const t = p.tracks[h.trackId];
    if (t?.locked) return refuse(`Unlock ${trackName(p, t)} first.`);
  }
  const off = halves.find((h) => !onIdentityClock(h));
  if (off) return refuse(`Set “${clipLabel(p, off)}” to normal speed before taking it apart.`);

  const contents = viewOf(p, seqId);
  // The links of the copies are worked out from one of the halves, the same whoever asks.
  const root = halves[0].id;
  const tracks: Track[] = [];
  const copies: Clip[] = [];
  const notes: string[] = [];
  /** The copies placed so far, by track. */
  const placed = new Map<ID, Clip[]>();
  // A transition runs across a cut from both sides when its clip touches the enabled clip before it.
  const joins = (a: Clip, b: Clip): boolean =>
    a.enabled && b.enabled && b.transIn !== null && clipEnd(a) === b.start;
  /** The halves that have been gone through. One that has not still lies where it is, over what comes out. */
  const done = new Set<ID>();
  const lying = (t: Track): Clip[] => [
    ...clipsOnTrack(p, t.id).filter((c) => !done.has(c.id)),
    ...(placed.get(t.id) ?? []),
  ];
  // Room for clips on a track: nothing lies where they go, and nothing touches them in a way that
  // would turn a fade from nothing, theirs or a neighbour's, into a transition between the two.
  const free = (t: Track, clips: Clip[]): boolean => {
    const there = lying(t);
    return clips.every((c) =>
      there.every((x) => (x.start >= clipEnd(c) || clipEnd(x) <= c.start) && !joins(c, x) && !joins(x, c)),
    );
  };
  const meet = (a: Clip, b: Clip): boolean => a.start < clipEnd(b) && clipEnd(a) > b.start;
  /** Whether a clip that is seen on this track lies over any of the frames of `clips`, which come out of `h`. */
  const covers = (t: Track, clips: Clip[], h: Clip): boolean =>
    !t.hidden &&
    lying(t).some((x) => x.enabled && isVisual(x.type) && meet(x, h) && clips.some((c) => meet(x, c)));
  const note = (sentence: string): void => {
    if (!notes.includes(sentence)) notes.push(sentence);
  };
  const land = (t: Track, clips: Clip[]): void => {
    const there = placed.get(t.id) ?? [];
    for (const c of clips) {
      const copy = { ...c, trackId: t.id };
      copies.push(copy);
      there.push(copy);
    }
    placed.set(t.id, there);
  };
  const lanes = { video: tracksOf(p).video.slice(), audio: tracksOf(p).audio.slice() };

  for (const h of halves) {
    done.add(h.id);
    const n0 = secondsToFrame(h.sourceIn, p.settings);
    const until = n0 + h.duration;
    const picture = h.type !== 'audio';
    const own = p.tracks[h.trackId] as Track | undefined;
    /** Whether nothing on this track of the sequence was seen or heard through the compound clip. */
    const unseen = (t: Track): boolean => !h.enabled || t.hidden || t.muted || !!own?.hidden || !!own?.muted;
    /** The clips of a track of the sequence that the compound clip shows, as they come out. */
    const cut = (t: Track): Clip[] => {
      const out: Clip[] = [];
      const beside = new Map<ID, Beside>();
      for (const [prev, next] of transitionPairs(contents, t.id)) {
        beside.set(prev.id, { ...beside.get(prev.id), next });
        beside.set(next.id, { ...beside.get(next.id), prev });
      }
      for (const c of clipsOnTrack(contents, t.id)) {
        if (c.start >= until) break;
        if (clipEnd(c) <= n0 || isVisual(c.type) !== picture) continue;
        const s = Math.max(c.start, n0);
        const e = Math.min(clipEnd(c), until);
        if (!unseen(t) && edgeThrough(c, beside.get(c.id) ?? {}, n0, until)) note(NOTE_EDGES);
        out.push({
          ...c,
          ...retime(c, s, e, p),
          ...cutEdges(c, s !== c.start, e !== clipEnd(c)),
          // What it came in from, or went out into, does not come out with it.
          ...(c.start === n0 && beside.get(c.id)?.prev ? { transIn: null } : {}),
          ...(clipEnd(c) === until && beside.get(c.id)?.next ? { transOut: null } : {}),
          ...(picture ? {} : withoutCovered(c, beside.get(c.id) ?? {}, n0, until)),
          id: derivedId(h.id, c.id),
          start: h.start + (s - n0),
          enabled: c.enabled && h.enabled,
          linkId: c.linkId ? derivedId(root, c.linkId) : null,
        });
      }
      return out;
    };
    const from = (picture ? tracksOf(contents).video : tracksOf(contents).audio)
      .map((t) => ({ t, clips: cut(t) }))
      .filter(({ clips }) => clips.length > 0);
    /** A new track for what comes off the track `t` of the sequence. */
    const make = (t: Track, order: number): Track => {
      const made: Track = {
        ...trackFor(p, t.kind, order, t.name),
        id: derivedId(h.id, t.id),
        height: t.height,
      };
      tracks.push(made);
      seat(picture ? lanes.video : lanes.audio, made);
      return made;
    };

    if (!picture) {
      // On a track somebody speaks on, all of a compound clip counted as speech, unless somebody had
      // marked tracks inside it.
      const marked = tracksOf(contents).audio.some((t) => t.speech);
      const speaks = (t: Track): boolean => (marked ? t.speech : !!own?.speech);
      /** What of the track of the sound a track of the sequence does not have as well. */
      const besides = (t: Track): Track | undefined =>
        own && { ...own, duck: deepEqual(duckOf(own), duckOf(t)) ? null : own.duck };
      const goesHome = (t: Track): boolean =>
        plainSound({ ...t, duck: null }) &&
        speaks(t) === own?.speech &&
        (!duckOf(t) || deepEqual(duckOf(t), duckOf(own)));
      const home = own?.kind === 'audio' ? from.find(({ t }) => goesHome(t)) : undefined;
      const heardOutside = audibleTracks(p);
      const heardInside = heardTracks(contents);
      const soloed = tracksOf(p).audio.some((t) => t.solo);
      // A solo goes neither onto a new track nor out of the sequence, and what is heard can change by it.
      const sayHeard = ({ t, clips }: (typeof from)[number], onto: Track): void => {
        if (h.audioMuted || !clips.some(canSound)) return;
        const was = heardOutside.has(h.trackId) && heardInside.includes(t);
        const is = onto === own ? heardOutside.has(h.trackId) : !onto.muted && !soloed;
        if (was !== is) note(is ? NOTE_SOLO_INSIDE : NOTE_SOLO);
      };
      for (const entry of from) {
        if (entry === home) {
          land(own as Track, entry.clips);
          sayHeard(entry, own as Track);
          continue;
        }
        const last = lanes.audio[lanes.audio.length - 1];
        const made = make(entry.t, last ? last.order + 1 : 0);
        made.volume = entry.t.volume;
        made.pan = entry.t.pan;
        made.eq = entry.t.eq;
        made.compressor = entry.t.compressor;
        made.speech = speaks(entry.t);
        made.duck = entry.t.duck;
        // The points are where they were in the sequence, which now lies elsewhere.
        made.volumeKeys =
          entry.t.volumeKeys && movedTrackKeys(entry.t.volumeKeys, framesToSeconds(h.start - n0, p.settings));
        // What was silent stays silent: on a muted track the compound clip made no sound at all.
        made.muted = entry.t.muted || (own?.kind === 'audio' && own.muted);
        land(made, entry.clips);
        sayHeard(entry, made);
        if (own?.kind === 'audio' && shapesSound(besides(entry.t)!))
          note(
            `The settings of track ${trackName(p, own)} no longer shape the sound that moved to new tracks.`,
          );
      }
      continue;
    }

    const home = own?.kind === 'video' ? from.find(({ t }) => !t.hidden) : undefined;
    // A compound clip on a hidden track was showing nothing, and nothing of it shows afterwards.
    const dark = own?.kind === 'video' && own.hidden;
    // The last track used. Until the picture's own track has been, hidden tracks go under it.
    let last: Track | null = !home && own?.kind === 'video' ? own : null;
    const top = (): number => {
      const highest = lanes.video[lanes.video.length - 1];
      return highest ? highest.order + 1 : 0;
    };
    for (const [i, entry] of from.entries()) {
      if (entry === home) {
        land(own as Track, entry.clips);
        last = own as Track;
      } else if (entry.t.hidden || dark) {
        const under = home && last === null ? (own as Track) : null;
        const order = under ? orderBelow(lanes.video, under) : last ? orderAbove(lanes.video, last) : top();
        const made = make(entry.t, order);
        made.hidden = true;
        land(made, entry.clips);
        if (!under) last = made;
      } else {
        const above = last ? lanes.video.slice(lanes.video.indexOf(last) + 1) : [];
        // What comes after this goes above it, so the first track that is over any of that is the
        // end for this as well: on it, or past it, this would leave the rest no place under it.
        const rest = from.slice(i).flatMap(({ t, clips }) => (t.hidden ? [] : clips));
        const lid = above.findIndex((t) => covers(t, rest, h));
        const target =
          above
            .slice(0, lid < 0 ? above.length : lid)
            .find((t) => !t.locked && !t.hidden && free(t, entry.clips)) ??
          make(entry.t, last ? orderAbove(lanes.video, last) : top());
        land(target, entry.clips);
        last = target;
      }
    }
  }

  // On the track of a picture its copies have the neighbours that it had. It hid a fade from nothing
  // at its first frame from the clip before it, and was itself what a clip after it came in from. With
  // a sound it is the same for a crossfade that no clip touched.
  for (const h of halves) {
    const own = p.tracks[h.trackId] as Track | undefined;
    const sound = h.type === 'audio';
    if (own?.kind !== (sound ? 'audio' : 'video') || (sound ? own.muted : own.hidden)) continue;
    const mine = new Set(
      (placed.get(own.id) ?? []).filter((c) => c.start >= h.start && clipEnd(c) <= clipEnd(h)),
    );
    const others = lying(own).filter((x) => !mine.has(x));
    for (const c of mine) {
      for (const x of others) {
        const [from, into] = joins(x, c) ? [x, c] : joins(c, x) ? [c, x] : [];
        if (!from || !into) continue;
        if (!sound)
          note(`The fade at the start of “${calledIn(p, into)}” now dissolves from “${calledIn(p, from)}”.`);
        // The clip after the compound clip goes on crossfading, and two pieces of one take go on.
        else if (!joins(h, x) && !(playsOn(from, into, p) && evenAcross(from, into)))
          note(`“${calledIn(p, into)}” now crossfades from “${calledIn(p, from)}”.`);
      }
    }
    const next = others.find((x) => joins(h, x));
    if (next && ![...mine].some((c) => joins(c, next)))
      note(
        sound
          ? `Nothing touches “${calledIn(p, next)}” now, so its crossfade is not heard.`
          : `“${calledIn(p, next)}” now fades in from nothing.`,
      );
  }

  // Inside, an adjustment layer or a blend mode had nothing under it but the clips it was there with.
  const own = new Set(copies);
  // The clips of the tracks gone through so far, which is what lies under the next.
  const under: Clip[][] = [];
  const acts = lanes.video.some((t) => {
    if (t.hidden) return false;
    const there = lying(t).sort((a, b) => a.start - b.start);
    const layers = (placed.get(t.id) ?? []).filter(
      (c) => c.enabled && (c.type === 'adjustment' || c.blend !== 'normal'),
    );
    const found = layers.some((c) => {
      let from = c.start;
      let to = clipEnd(c);
      // A transition at either end draws it for some frames more than its own.
      for (const x of within(there, c.start - 1, to + 1)) {
        const into = joins(x, c) ? cutTransitionWindow(x, c) : null;
        const out = joins(c, x) ? cutTransitionWindow(c, x) : null;
        if (into) from = c.start - into.before;
        if (out) to = clipEnd(c) + out.duration - out.before;
      }
      return under.some((list) => within(list, from, to).length > 0);
    });
    under.push(there.filter((x) => x.enabled && !own.has(x) && isVisual(x.type)));
    return found;
  });
  if (acts) note(NOTE_ACTS_BELOW);

  // The clips that are heard inside come out only where the sound of the compound clip does.
  if (halves.some((h) => missesSound(p, h))) note(NOTE_SOUND_LEFT);

  // A link group of one is not a link: the other clip lay outside the frames that were shown.
  const counts = new Map<ID, number>();
  for (const c of copies) if (c.linkId) counts.set(c.linkId, (counts.get(c.linkId) ?? 0) + 1);
  for (const c of copies) if (c.linkId && counts.get(c.linkId) === 1) c.linkId = null;

  const edits: Edit[] = halves.map((h) => ({ op: 'removeClip', id: h.id }));
  for (const track of tracks) edits.push({ op: 'addTrack', track });
  for (const clip of copies) edits.push({ op: 'addClip', clip });
  const dropped = OWN.filter(([, has]) => halves.some(has)).map(([word]) => word);
  return { edits, created: copies.map((c) => c.id), dropped, notes };
}

// ───────────────────────────────────────────────────────────── the library ──

export interface AddCompoundOptions {
  frame: number;
  /** Explicit targets overwrite; omitted targets pick a free track (creating one if needed). */
  videoTrackId?: ID | null;
  audioTrackId?: ID | null;
}

/**
 * Place a compound clip that shows the sequence `seq` on the timeline `p`, starting at `frame`:
 * another instance of what the library lists. It shows the whole sequence as it is now, with a
 * picture when the sequence holds a clip that draws and a sound when it holds one that sounds,
 * and goes on the tracks a media file would go on (see `addAssetToTimeline`).
 */
export function addCompoundToTimeline(p: Project, seq: ID, o: AddCompoundOptions): OpResult | Refused {
  const nested = nestRefusal(p, seq);
  if (nested) return refuse(nested);
  const s = sequenceOf(p, seq);
  if (!s) return refuse(COMPOUND_MISSING);
  const span = sequenceSpan(p, seq);
  if (!span) return refuse(`“${s.name}” is empty. Open it and add clips first.`);

  const clips = Object.values(s.clips);
  const wantPicture = clips.some((c) => isVisual(c.type));
  const wantSound = clips.some((c) => c.type === 'audio');
  const start = Math.max(0, Math.round(o.frame));
  const duration = span.end - span.start;
  const half: Partial<Clip> = {
    seqId: seq,
    assetId: null,
    start,
    duration,
    sourceIn: framesToSeconds(span.start, p.settings),
    name: '',
    linkId: wantPicture && wantSound ? newId() : null,
  };
  const edits: Edit[] = [];
  let working = p;
  const trackOf = (kind: 'video' | 'audio', explicit: ID | null | undefined): ID => {
    const { id, made } = landingTrack(working, kind, explicit, start, start + duration);
    if (made) {
      edits.push({ op: 'addTrack', track: made });
      working = { ...working, tracks: { ...working.tracks, [made.id]: made } };
    }
    return id;
  };
  const halves: Clip[] = [];
  if (wantPicture) halves.push(makeClip('video', trackOf('video', o.videoTrackId), half));
  const film = wantPicture ? freeForFilmSound(p, start, start + duration)?.id : null;
  if (wantSound) halves.push(makeClip('audio', trackOf('audio', o.audioTrackId ?? film), half));
  const placed = insertClips(working, halves);
  return { edits: [...edits, ...placed.edits], created: placed.created };
}

// ─────────────────────────────────────────────────── the sound of a picture ──

/** The frames `[from, to)` of its sequence that a compound clip shows. */
export function framesShown(p: Project, c: Clip): [number, number] {
  const a = innerFrameAt(c, 0, p);
  const b = innerFrameAt(c, c.duration - 1, p);
  return [Math.min(a, b), Math.max(a, b) + 1];
}

/**
 * Whether there is a sound to hear in the frames of its sequence that the compound clip `c` shows,
 * however deep inside (see `soundWithin`). It is asked of the picture of a compound clip that has
 * no sound with it: this is what one would play.
 */
export function soundInside(p: Project, c: Clip, path: readonly ID[] = [p.seq]): boolean {
  if (c.seqId == null || instanceState(p, c, path) !== 'ok') return false;
  const [from, to] = framesShown(p, c);
  return soundWithin(p, c.seqId, from, to, path);
}

/** A compound clip by the frames of its sequence it shows, and how much later than those it lies. */
interface Shown {
  clip: Clip;
  from: number;
  to: number;
  by: number;
}

const shownBy = (p: Project, clip: Clip): Shown => {
  const [from, to] = framesShown(p, clip);
  return { clip, from, to, by: clip.start - secondsToFrame(clip.sourceIn, p.settings) };
};

/** A sound of a compound clip that plays on a timeline. */
interface Playing extends Shown {
  /** Whether it has no picture of its own, so that it can be that of one it is out of step with. */
  alone: boolean;
  /** The sequences gone into on the way to it: that of the timeline, then one for each compound clip it plays through. */
  path: readonly ID[];
}

/** The sequence a sound is in that another compound clip plays; null for one on the timeline itself. */
const playedIn = ({ path }: Playing): ID | null => (path.length > 1 ? path[path.length - 1] : null);

/**
 * The sounds of compound clips among some clips, in order of start, and those of them with no picture
 * of the same one beside them.
 */
const soundsAmong = memoByRef((clips: Sequence['clips']): { all: Clip[]; alone: ReadonlySet<Clip> } => {
  const compounds = instancesIn(clips);
  const all = compounds
    .filter((c) => c.type === 'audio')
    .sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : 1));
  const seen = new Set(compounds.filter((c) => c.type !== 'audio').map((c) => c.seqId));
  return { all, alone: new Set(all.filter((c) => !seen.has(c.seqId))) };
});

/** The most sounds inside other compound clips that are looked at for the pictures of one timeline. */
const TAKEN_LIMIT = 20_000;

const idsOf = memoByRef((tracks: Track[]): ReadonlySet<ID> => new Set(tracks.map((t) => t.id)));

/** Whether the sound `c` of a compound clip is heard, as far as it goes itself. */
const isOn = (c: Clip): boolean => c.enabled && !c.audioMuted && onIdentityClock(c);

/**
 * The sounds of the compound clips in `wanted` that the compound clips `through` play on the
 * timeline of `p`, however far down, at the frames and the place they play them at; those that are
 * muted there as well. Without `wanted`, those of any compound clip that are heard. One that has a
 * picture of the same compound clip beside it in there is not alone.
 */
function soundsTakenIn(p: Project, through: readonly Clip[], wanted?: ReadonlyMap<ID, unknown>): Playing[] {
  const taken: Playing[] = [];
  let left = TAKEN_LIMIT;
  // Frame f of the sequence that `c` shows lies at f + by on the timeline.
  const into = (seq: ID, from: number, to: number, by: number, outer: readonly ID[]): void => {
    const path = [...outer, seq];
    const view = viewOf(p, seq);
    const { all, alone } = soundsAmong(view.clips);
    if (!all.length) return;
    const on = idsOf(heardTracks(view));
    for (const x of within(all, from, to)) {
      if (--left < 0) return;
      if (wanted ? !onIdentityClock(x) : !isOn(x) || !on.has(x.trackId)) continue;
      const own = x.start - secondsToFrame(x.sourceIn, p.settings);
      const first = Math.max(from, x.start) - own;
      const end = Math.min(to, clipEnd(x)) - own;
      if (first >= end || instanceState(p, x, path) !== 'ok') continue;
      if (!wanted || wanted.has(x.seqId as ID))
        taken.push({ clip: x, from: first, to: end, by: by + own, alone: alone.has(x), path });
      into(x.seqId as ID, first, end, by + own, path);
    }
  };
  for (const c of through) {
    if (!onIdentityClock(c) || instanceState(p, c) !== 'ok') continue;
    const [from, to] = framesShown(p, c);
    into(c.seqId as ID, from, to, c.start - secondsToFrame(c.sourceIn, p.settings), [p.seq]);
  }
  return taken;
}

/**
 * The sounds of compound clips that play on the timeline of `p` for a picture they are not linked
 * to, by the id of that picture: unlinked, and perhaps moved since, or made part of another
 * compound clip.
 *
 * A sound on its own does not say which picture it came from, and there can be several of the same
 * compound clip. It is taken to belong to the one it is the least out of step with, of those that
 * have no sound linked to them and show frames it plays: to each of them where several are as near,
 * as the pieces of a picture that was cut are. A sound that has a picture of its own is heard with
 * another one only where it is in step with it, as with a piece that was cut from its picture.
 */
const looseSounds = memoByRef((p: Project): ReadonlyMap<ID, Playing> => {
  // The links that join a picture to a sound of the same sequence: 1 for a picture, 2 for a sound.
  const joined = new Map<string, number>();
  const link = (c: Clip): string => `${c.linkId}|${c.seqId}`;
  const all = instancesIn(p.clips);
  for (const c of all)
    if (c.linkId) joined.set(link(c), (joined.get(link(c)) ?? 0) | (c.type === 'audio' ? 2 : 1));
  const alone = (c: Clip): boolean => !c.linkId || joined.get(link(c)) !== 3;
  const shown = (clip: Clip): Shown => shownBy(p, clip);
  const loose = new Map<ID, { pictures: Shown[]; sounds: Playing[] }>();
  for (const c of all) {
    if (c.type === 'audio' || !alone(c)) continue;
    const of = loose.get(c.seqId as ID);
    if (of) of.pictures.push(shown(c));
    else loose.set(c.seqId as ID, { pictures: [shown(c)], sounds: [] });
  }
  const owners = new Map<ID, Playing>();
  if (!loose.size) return owners;
  const sounds = all.filter((c) => c.type === 'audio');
  for (const s of soundsTakenIn(p, sounds, loose)) loose.get(s.clip.seqId as ID)?.sounds.push(s);
  for (const c of sounds)
    loose.get(c.seqId as ID)?.sounds.push({ ...shown(c), alone: alone(c), path: [p.seq] });
  for (const { pictures, sounds } of loose.values()) {
    if (!sounds.length) continue;
    pictures.sort((a, b) => a.by - b.by);
    for (const s of sounds) {
      // From the place of the sound outwards, as far as the nearest picture it shares frames with.
      let lo = -1;
      let hi = pictures.length;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (pictures[mid].by >= s.by) hi = mid;
        else lo = mid;
      }
      let nearest = s.alone ? Infinity : 0;
      while (lo >= 0 || hi < pictures.length) {
        const below = lo >= 0 ? s.by - pictures[lo].by : Infinity;
        const over = hi < pictures.length ? pictures[hi].by - s.by : Infinity;
        const off = Math.min(below, over);
        if (off > nearest) break;
        const x = below <= over ? pictures[lo--] : pictures[hi++];
        if (x.from >= s.to || s.from >= x.to) continue;
        // A picture at another speed is in step with a sound at one frame at the most.
        if (!s.alone && !onIdentityClock(x.clip)) continue;
        nearest = off;
        owners.set(x.clip.id, s);
      }
    }
  }
  return owners;
});

/** The sound of the compound clip whose picture is `c`, where one plays on the timeline without its link (see `looseSounds`). */
export const looseSoundOf = (p: Project, c: Clip): Clip | null => looseSounds(p).get(c.id)?.clip ?? null;

/** Sounds of compound clips, by the one that each plays and by how much later than its contents it lies. */
type Placed = ReadonlyMap<ID, ReadonlyMap<number, readonly Playing[]>>;

/** `sounds` by their places, each `by` frames earlier. */
function byPlace(sounds: readonly Playing[], by = 0): Placed {
  const placed = new Map<ID, Map<number, Playing[]>>();
  for (const s of sounds) {
    const seq = s.clip.seqId as ID;
    let places = placed.get(seq);
    if (!places) placed.set(seq, (places = new Map()));
    const there = places.get(s.by - by);
    if (there) there.push(s);
    else places.set(s.by - by, [s]);
  }
  return placed;
}

/**
 * Every sound of a compound clip that is heard on the timeline of `p`, by itself or inside another.
 * Solo on this timeline is a way of listening: what it leaves out for now still counts.
 */
const playingAt = memoByRef((p: Project): Placed => {
  const sounds = soundsAmong(p.clips).all.filter((c) => isOn(c) && p.tracks[c.trackId]?.muted === false);
  const own = sounds.map((c): Playing => ({ ...shownBy(p, c), alone: false, path: [p.seq] }));
  return byPlace([...own, ...soundsTakenIn(p, sounds)]);
});

/** For a project, the sounds inside each stretch of a compound clip that was asked about, once for all that show it. */
const partsIn = memoByRef((_: Project) => new Map<string, Placed>());

/**
 * A sound that is heard on the timeline of `p` and would be heard a second time, on the same frames,
 * with the sound of the compound clip whose picture is `c`: that of a compound clip inside it, which
 * lies on the timeline by itself too, or in another compound clip, is in step with the picture, and
 * has something to hear in the frames the two have in common.
 */
function partHeard(p: Project, c: Clip): Playing | null {
  const playing = playingAt(p);
  if (!playing.size || !onIdentityClock(c)) return null;
  const { from, to, by } = shownBy(p, c);
  const known = partsIn(p);
  const stretch = `${from}|${to}|${c.seqId}`;
  let parts = known.get(stretch);
  if (!parts) known.set(stretch, (parts = byPlace(soundsTakenIn(p, [c]), by)));
  for (const [seq, inside] of parts) {
    const outside = playing.get(seq);
    if (!outside) continue;
    // Gone through on the side that has fewer places.
    const places = inside.size <= outside.size ? inside.keys() : Array.from(outside.keys(), (at) => at - by);
    for (const at of places)
      for (const x of inside.get(at) ?? [])
        for (const s of outside.get(at + by) ?? []) {
          const from = Math.max(s.from, x.from);
          const to = Math.min(s.to, x.to);
          // How deep each lies, and in what, is not the same for the two: what one plays can be silent in the other.
          if (from < to && [s, x].every(({ path }) => soundWithin(p, seq, from, to, path))) return s;
        }
  }
  return null;
}

/** Whether the picture `c` of a compound clip has the sound of it linked to it. */
const hasSound = (p: Project, c: Clip): boolean =>
  linkedIds(p, c.id).some((id) => p.clips[id].type === 'audio' && p.clips[id].seqId === c.seqId);

/**
 * Whether `c` is the picture of a compound clip with a sound inside that nobody hears here, because
 * the sound of the compound clip is not on this timeline: it was made or placed when there was
 * nothing to hear in it, or its sound was deleted. A sound that was only unlinked still lies
 * somewhere, by itself or as a part of another compound clip, and plays there, and one that another
 * picture has can play in step with this one, as can that of a compound clip further inside. A
 * picture that is switched off or holds one frame has no sound to miss.
 *
 * `heard` is asked last, and is for a caller that keeps the answers.
 */
export function missesSound(
  p: Project,
  c: Clip,
  heard: (p: Project, c: Clip) => boolean = soundInside,
): boolean {
  if (c.seqId == null || c.type === 'audio' || !c.enabled || c.freeze) return false;
  return !hasSound(p, c) && !looseSoundOf(p, c) && heard(p, c) && !partHeard(p, c);
}

export interface AddedSound {
  edits: Edit[];
  /** The picture and its new sound, for selecting them. */
  created: ID[];
  /** What the person should know about the result, in sentences, for one notice. */
  notes: string[];
}

/**
 * Give the picture `clipId` of a compound clip the sound of it: a clip that plays the sequence over
 * the same frames, linked to the picture. It goes on the first track of sound that is neither
 * locked nor muted and has room there, else on a new one below the others.
 *
 * The ids of what it makes are worked out from the id of the picture, so that two people who ask
 * for it at the same moment make one sound and not two on top of each other. Where such an id is
 * taken, by a sound that was made before and is something else by now, the id is a new one.
 */
export function addCompoundSound(p: Project, clipId: ID): AddedSound | Refused {
  const c = p.clips[clipId];
  if (!c || c.seqId == null) return refuse(NOT_A_COMPOUND);
  const s = sequenceOf(p, c.seqId);
  if (!s) return refuse(COMPOUND_MISSING);
  const name = clipLabel(p, c);
  if (c.type === 'audio' || hasSound(p, c)) return refuse(`“${name}” already has its sound.`);
  const loose = looseSounds(p).get(c.id);
  // Where a sound of a compound clip inside another one plays, in words.
  const where = (s: Playing): string => {
    const seq = playedIn(s);
    return `already on this timeline${seq === null ? '' : `, inside “${sequenceOf(p, seq)?.name}”`}.`;
  };
  if (loose)
    return refuse(
      `The sound of “${name}” is ${where(loose)} ${playedIn(loose) === null ? 'Select both and link them.' : 'Delete it there first.'}`,
    );
  const under = p.tracks[c.trackId];
  if (under?.locked) return refuse(`Unlock ${trackName(p, under)} first.`);
  if (!onIdentityClock(c))
    return refuse(`Set “${name}” to normal speed first. The sound of a compound clip plays at no other.`);
  if (!soundInside(p, c)) return refuse(`There is nothing to hear in this part of “${name}”.`);
  const part = partHeard(p, c);
  if (part)
    return refuse(
      `The sound of “${clipLabel(p, part.clip)}”, which is a part of “${name}”, is ${where(part)} Delete it there first.`,
    );

  const { audio } = tracksOf(p);
  const edits: Edit[] = [];
  let track = audio.find((t) => !t.locked && !t.muted && isRegionFree(p, t.id, c.start, clipEnd(c)));
  if (!track) {
    track = trackFor(p, 'audio', nextOrder(p, 'audio'));
    const id = derivedId(c.id, 'sound track');
    if (!Object.values(everySequence(p)).some((x) => x.tracks[id])) track.id = id;
    edits.push({ op: 'addTrack', track });
  }
  let { linkId } = c;
  if (!linkId) {
    const id = derivedId(c.id, 'sound link');
    linkId = Object.values(p.clips).some((x) => x.linkId === id) ? newId() : id;
    edits.push({ op: 'updateClip', id: c.id, patch: { linkId } });
  }
  const id = derivedId(c.id, 'sound');
  const sound = makeClip('audio', track.id, {
    id: findClip(p, id) ? newId() : id,
    seqId: c.seqId,
    assetId: null,
    start: c.start,
    duration: c.duration,
    sourceIn: c.sourceIn,
    name: '',
    label: c.label,
    enabled: c.enabled,
    linkId,
  });
  edits.push({ op: 'addClip', clip: sound });
  const notes = audio.some((t) => t.solo) && !track.solo ? [NOTE_SOLO] : [];
  return { edits, created: [c.id, sound.id], notes };
}

export interface MadeSequence {
  edits: Edit[];
  /** The new sequence. */
  seq: ID;
}

/**
 * A copy of the sequence `seq` in the library, called "‹name› copy": its tracks and its clips
 * under new ids, linked as they were. A compound clip inside the copy shows the same sequence as
 * the one it was copied from. No clip shows the copy yet.
 */
export function duplicateSequence(p: Project, seq: ID, now: number): MadeSequence | Refused {
  const s = seq === MAIN ? null : sequenceOf(p, seq);
  if (!s) return refuse(COMPOUND_MISSING);
  const clips = Object.values(s.clips);
  if (clips.length > DUPLICATE_LIMIT) return refuse(COMPOUND_TOO_LARGE);
  const copy = newId();
  // Names are kept to 200 characters where they are read.
  const name = `${s.name.slice(0, 195)} copy`;
  const edits: Edit[] = [{ op: 'addSequence', sequence: { id: copy, name, createdAt: now } }];
  const trackIds = new Map<ID, ID>();
  for (const t of Object.values(s.tracks)) {
    const id = newId();
    trackIds.set(t.id, id);
    edits.push({ op: 'addTrack', track: { ...t, id, seq: copy } });
  }
  const linkIds = new Map<ID, ID>();
  for (const c of clips) {
    const trackId = trackIds.get(c.trackId);
    if (!trackId) continue;
    let linkId: ID | null = null;
    if (c.linkId) {
      linkId = linkIds.get(c.linkId) ?? newId();
      linkIds.set(c.linkId, linkId);
    }
    edits.push({ op: 'addClip', clip: { ...c, id: newId(), trackId, linkId } });
  }
  return { edits, seq: copy };
}

/**
 * Give one compound clip contents of its own: a copy of the sequence it shows (`duplicateSequence`),
 * shown from now on by this clip and by the clips linked to it that showed the same sequence. Every
 * other clip that shows the sequence goes on showing it.
 */
export function makeIndependent(p: Project, clipId: ID, now: number): MadeSequence | Refused {
  const named = p.clips[clipId];
  if (!named || named.seqId == null) return refuse(NOT_A_COMPOUND);
  const halves = linkedIds(p, clipId)
    .map((id) => p.clips[id])
    .filter((c) => c.seqId === named.seqId);
  for (const h of halves) {
    const t = p.tracks[h.trackId];
    if (t?.locked) return refuse(`Unlock ${trackName(p, t)} first.`);
  }
  const copy = duplicateSequence(p, named.seqId, now);
  if (isRefused(copy)) return copy;
  const edits = [...copy.edits];
  for (const h of halves) edits.push({ op: 'updateClip', id: h.id, patch: { seqId: copy.seq } });
  return { edits, seq: copy.seq };
}

/**
 * Call the sequence `seq` something else. The name is trimmed and kept to 200 characters; nothing
 * is changed when nothing is left of it, when it is the name the sequence has, or when there is no
 * such sequence. The main timeline has no name to change.
 */
export function renameSequence(p: Project, seq: ID, name: string): Edit[] {
  const s = seq === MAIN ? null : sequenceOf(p, seq);
  const to = name.trim().slice(0, 200).trim();
  if (!s || !to || to === s.name) return [];
  return [{ op: 'updateSequence', id: seq, patch: { name: to } }];
}

/** The edits that remove the sequences `gone` with all they hold and every clip that shows one of them. */
function removeSequences(p: Project, gone: readonly Sequence[]): Edit[] {
  const clips = new Set<ID>();
  const edits: Edit[] = [];
  const instances = instancesOfEach(p, new Set(gone.map((s) => s.id)));
  for (const s of gone) {
    for (const clip of instances.get(s.id) ?? []) clips.add(clip.id);
    for (const id of Object.keys(s.clips)) clips.add(id);
  }
  for (const id of clips) edits.push({ op: 'removeClip', id });
  for (const s of gone) for (const id of Object.keys(s.tracks)) edits.push({ op: 'removeTrack', id });
  for (const s of gone) edits.push({ op: 'removeSequence', id: s.id });
  return edits;
}

/**
 * Delete the sequence `seq` from the library: every clip that shows it, in every sequence, the
 * clips and the tracks it holds, and its entry. No edits for the main timeline or for a sequence
 * that does not exist.
 */
export function deleteSequence(p: Project, seq: ID): Edit[] {
  const s = seq === MAIN ? null : sequenceOf(p, seq);
  return s ? removeSequences(p, [s]) : [];
}

/** By every sequence of a project, those that are in use, for each list of ones to keep that was asked about. */
const inUse = memoByRef((_: ReturnType<typeof everySequence>) => new Map<string, ReadonlySet<ID>>());

/**
 * The sequences that are in use: the main timeline and those it leads to, through its own clips and
 * the ones inside them, and `keep` with what they lead to. What else keeps one is for whoever asks to
 * say: the ones that are open, the ones that clips waiting for a track show. The answer is kept: every
 * compound clip in the library asks, after every edit.
 */
export function sequencesInUse(p: Project, keep: readonly ID[] = []): ReadonlySet<ID> {
  const answers = inUse(everySequence(p));
  const key = JSON.stringify(keep);
  const known = answers.get(key);
  if (known) return known;
  const roots = [MAIN, ...keep];
  const used = reachedFrom(p, roots);
  for (const root of roots) used.add(root);
  answers.set(key, used);
  return used;
}

/**
 * Delete every sequence that nothing shows: one that the main timeline does not lead to, through
 * its own clips or through the compound clips inside them. Sequences that only show each other
 * are unused too. The sequences `keep` names (the ones that are open) stay, and so does whatever
 * they lead to. `count` is how many are deleted.
 */
export function deleteUnusedSequences(p: Project, keep: readonly ID[]): { edits: Edit[]; count: number } {
  const used = sequencesInUse(p, keep);
  const unused = Object.values(everySequence(p)).filter((s) => !used.has(s.id));
  return { edits: removeSequences(p, unused), count: unused.length };
}
