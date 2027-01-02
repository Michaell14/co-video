/**
 * Editing commands. Everything a user can do to the project goes through here, so the keyboard,
 * the menus, the command palette and the buttons all share one implementation and one undo step.
 */
import {
  applyEdits as applyPreview,
  DEFAULT_GRADE,
  addAssetToTimeline,
  addCompoundSound,
  addCompoundToTimeline,
  addGenerator,
  addTrack,
  calledTrack,
  clipAt,
  clipEnd,
  clipLabel,
  clipsOnTrack,
  clipsUnderFrame,
  closedRange,
  COMPOUND_MISSING,
  deleteClips,
  deleteRange,
  deleteSequence,
  deleteUnusedSequences,
  displayTracks,
  duplicateSequence,
  editPoints,
  edlNotice,
  everySequence,
  findClip,
  fpsOf,
  getEffectDef,
  HIDE_AREA,
  getTransitionDef,
  hasSourceTime,
  isCompound,
  isRefused,
  linkClips,
  MAIN,
  makeClip,
  makeCompound,
  makeEffect,
  makeIndependent,
  makeTransition,
  MARKER_COLORS,
  markedIn,
  markedOut,
  newId,
  NOT_A_COMPOUND,
  parseProjectFile,
  parseSubtitles,
  pasteClips,
  pictureEnd,
  pictureFrame,
  removeTrack,
  renameSequence,
  secondsToFrame,
  sequenceEnd,
  sequenceOf,
  sequenceSpan,
  serializeProject,
  setTransition,
  transitionRepeats,
  slideClips,
  slideRange,
  slipClips,
  slipRange,
  splitClips,
  srtNotice,
  freezeFrame,
  takeApart,
  timelineStart,
  toSrt,
  toEdl,
  tracksOf,
  unlinkClips,
  whyNotRead,
  withLinked,
  formatTimecode,
  framesToSeconds,
  decodeSubtitles,
  DEFAULT_TEXT,
  LoudnessMeter,
  normalizationGain,
  sourcePerFrame,
  sourceSpan,
  clamp,
  deepEqual,
  RAMP_MAX,
  RAMP_MIN,
  RAMP_POINTS,
  type AddAssetOptions,
  type Asset,
  type Clip,
  type Edit,
  type ID,
  type MarkedRange,
  type OpenStep,
  type OpResult,
  type PausePlace,
  type Project,
  type RampPoint,
  type RampShape,
  type Sequence,
  type ShapeProps,
  type StepOutcome,
  type Stretches,
  type TextProps,
  type LoudnessResult,
} from '@tandem/core';
import {
  captionEdge,
  Cleaned,
  letterShare,
  presetText,
  renderStill,
  Sound,
  soundEnd,
  streamBuffer,
  unlessAborted,
  VoiceRecorder,
  type Player,
} from '@tandem/engine';
import { navigate } from '../App';
import { importReports, type Refused } from '../features/library/importReport';
import { filesLoad, lengthOf, placeAssets, sorted, soundAlone } from '../features/library/pool';
import { shapeFor } from '../features/library/titles';
import { isPhone } from '../features/share/device';
import { keyframeTimes } from '../features/timeline/keyframes';
import { compoundFit } from '../features/timeline/compoundDrop';
import { landFiles, type Spot } from '../features/timeline/landing';
import { slipOf, slippedClip, trimText, whyNoSlip } from '../features/timeline/trimLabel';
import { leaveFull, toggleFull } from '../features/viewer/fullScreen';
import { selectedLayers } from '../features/viewer/selectedLayers';
import { clipMarks, markFile, rememberSource } from '../features/viewer/sourceMarks';
import { currentSession } from '../session/hooks';
import { guardLeaving } from '../session/leaving';
import { placesOfFiles } from '../session/serverName';
import { copyProjectMedia, notCopied } from '../session/mediaStore';
import { createProject } from '../session/projects';
import type { Session } from '../session/session';
import { confirm } from '../ui/confirm';
import { toast } from '../ui/core';
import { listed } from '../ui/listed';
import { spendKeys } from '../ui/layers';
import { mayEdit, refusalNotice, refuseEdit } from './access';
import { captionsBeside } from './allCaptions';
import {
  CAPTION_TRACK,
  captionClips,
  clipBeside,
  clipExtent,
  clipsBeside,
  closeGapAt,
  closeGapOn,
  copyNotes,
  duplicateClips,
  markerBeside,
  matchFrameAt,
  nearestEdge,
  insertTrack,
  pasteable,
  rippleDeleteClips,
  rippleDeleteRange,
  replaceEdits,
  rippleTrimToFrame,
  roomAt,
  selectionAtFrame,
  trackNudge,
  transitionEdits,
  transitionTargets,
  trimEdge,
  trimReference,
  unlocked,
} from './edits';
import { captionsGone } from './captionRipple';
import { placeCues, stackCaptions } from './captions';
import { CROSSFADE, meansCrossfade } from './crossfades';
import * as sound from './soundCommands';
import * as beat from './beatCommands';
import * as captions from './captionCommands';
import type { BeatChange } from './beats';
import * as hear from './hearCommands';
import { hideHere } from './hideCommands';
import { hides, PLACED_ON_OTHER } from './hiding';
import type { CaptionRequest } from './textCaptions';
import { attributePatch, copiedAttributes, partsFor, partsInWords, pastedNotice } from './attributes';
import { bringBackComment } from './deletedComment';
import { commitEdits, keeperOf, withMarkers } from './follow';
import { mark } from './keepMarks';
import { gapBefore, gapsLeft, joinsRow } from './gaps';
import { driftOf, syncEdits, type SyncHow } from './inSync';
import { isAway, lookTargets } from './looks';
import { gaveWayNotice, makeWay, replacedNotice, silentAmong, type Lost } from './makeWay';
import { endsPair, glanceAtPair, neighboursPair } from './pair';
import { panelCommands } from './panelCommands';
import { closePauses } from './pausesPanel';
import { doubtful, effectNotice, NO_CLIP_FOR_EFFECT, pictureCommands } from './pictureCommands';
import { patchClips } from './props';
import { say } from './said';
import { sayDone } from './sayDone';
import { placedBeside, soundTrackFor } from './soundAlone';
import { openFile, seenPlayer, type OpenFile } from './seen';
import { selectedThere, transitionThere } from './selected';
import {
  addPointChange,
  durationEdits,
  moveEdits,
  pointGroup,
  rampGroups,
  rampLead,
  retimeEach,
  retimeRefusal,
  reverseEdits,
  reverseRefusal,
  roomEdits,
  shapeChange,
  speedCutShort,
  speedRippleEdits,
  TOO_SHORT_TO_RAMP,
  type CutShort,
  type Retime,
} from './timing';
import { keepStretches, stretchesOf } from './stretches';
import { TITLE_FIRST } from './why';
import {
  beginsPicture,
  placedNotice,
  placeFromSource,
  pointsOf,
  threePoints,
  type PlacingHow,
} from './threePoints';
import { heldPoint } from './trackPoints';
import { ATTRIBUTE_PARTS, FIRST_TRANSITION, takesPartners, useUI, type AttributePart, type Tool } from './ui';
import { fitView, getTimelineWidth, revealedScroll, setTimelineWidth, stillFits, zoomView } from './view';
import {
  enterSequence,
  leaveSequence,
  namesTold,
  notePlaced,
  onlyCompound,
  openSequences,
  goToPeer,
  shownBy,
  timelineName,
  usesOf,
} from './sequences';
import { frameOf } from './shape';
import { noMarkers } from './why';
import { work } from './working';

const ui = () => useUI.getState();

function session(): Session | null {
  return currentSession();
}

/** Run `fn` only when the user may edit; otherwise explain why nothing happened. */
export function editing(fn: (s: Session, p: Project) => void): void {
  const s = session();
  if (!s) return;
  if (!mayEdit(s.getMeta())) {
    refuseEdit(s.getMeta());
    return;
  }
  fn(s, s.store.get());
}

/** The frame of the open timeline that the playhead is on. */
export function frame(): number {
  return Math.floor(session()?.player?.getFrame() ?? 0);
}

function selectedClips(p: Project): Clip[] {
  return unlocked(p, ui().selection).map((id) => p.clips[id]);
}

/**
 * Selection, widened to linked partners when linked selection is on. Clips on locked tracks are
 * never part of it, whichever way they came to be selected or linked.
 */
export function effectiveSelection(p: Project, ids: ID[] = ui().selection): ID[] {
  return unlocked(p, wholeSelection(p, ids));
}

/** The same with the clips on locked tracks: what was meant, for whoever has to say why nothing is done. */
function wholeSelection(p: Project, ids: ID[] = ui().selection): ID[] {
  const valid = ids.filter((id) => p.clips[id]);
  return takesPartners(ui(), valid) ? withLinked(p, valid) : valid;
}

/**
 * Whether a lock keeps a command from all it was asked to change: clips are selected, and each of them
 * is on a locked track. That is said here, and the command has nothing more to do or to say.
 */
function allLocked(p: Project, ids: ID[] = ui().selection): boolean {
  const meant = wholeSelection(p, ids);
  if (!meant.length || unlocked(p, meant).length) return false;
  // Once, however long a key is held.
  toast(LOCKED_TRACK, 'info', undefined, undefined, 'locked');
  return true;
}

// The timeline and the media pool plan ripples of their own and take this from here.
export { withMarkers };

// The timeline tells how wide it is through here, where it always has.
export { getTimelineWidth, setTimelineWidth };

/** Take the playhead somewhere the way a key does: what is there is heard as well as seen. */
const goTo = (f: number): void => cmd.seek(f, true, true);

/**
 * In the Colour workspace the shot one arrives at from edit to edit is the one to grade: it is
 * selected, and where there is none, nothing is. Several that are selected stay so for as long as one
 * walks among them, because they are graded together.
 */
function selectToGrade(): void {
  const s = session();
  if (!s || ui().workspace !== 'color') return;
  const p = s.store.get();
  const [shot] = lookTargets(p, [], frame()).clips;
  if (!shot) ui().clearSelection();
  else if (!ui().selection.includes(shot)) ui().select(effectiveSelection(p, [shot]));
}

/** Why there is no clip to slip or slide: none is selected, or all of them are on locked tracks. */
const nothingToTrim = (p: Project, what: 'slip' | 'slide'): string =>
  ui().selection.some((id) => p.clips[id]) ? LOCKED_TRACK : `Select a clip to ${what} it.`;

/** What a mark is set on: the picture that is seen, or the timeline also when that is hidden. */
type MarkedOn = 'seen' | 'line';

/** Whether what is seen can play. A still that is open in the source monitor has one frame. */
const moves = (): boolean => openFile()?.asset.kind !== 'image';

/** After the playhead was moved by a key: it stays in sight, and where it was put it is kept. */
function keepInSight(): void {
  const player = session()?.player;
  if (!player || seenPlayer() !== player) return;
  notePlaced();
  revealFrame(player.getFrame());
}

/** What marks are put on, with what puts them there. Null when nothing of what is seen can be marked. */
function toMark(on: MarkedOn): {
  s: Session;
  player: Player;
  project: Project;
  open: OpenFile | null;
  put: (range: MarkedRange | null, ...ends: ('in' | 'out')[]) => void;
} | null {
  const s = session();
  const open = on === 'seen' ? openFile(s) : null;
  const player = on === 'seen' ? seenPlayer(s) : s?.player;
  if (!s || !player || (!open && player !== s.player) || open?.asset.kind === 'image') return null;
  return {
    s,
    player,
    project: open?.file ?? s.store.get(),
    open,
    put: (range, ...ends) => (open ? markFile(open, range) : mark(s, range, ...ends)),
  };
}

const closeSource = (): void => ui().set({ sourceAsset: null, sourceCue: null });

/** Scroll the timeline so `f` is visible, with a little breathing room. */
export function revealFrame(f: number): void {
  const scrollX = revealedScroll(ui(), f, getTimelineWidth());
  if (scrollX !== ui().scrollX) ui().set({ scrollX });
}

/** The frames of the open timeline that fitting it brings into view. */
function fittedSpan(p: Project): { start: number; end: number } {
  // The inside of a compound clip keeps the frames its clips had outside, which can be far from
  // zero: what is fitted there is the stretch its contents cover.
  const inside = p.seq === MAIN ? null : sequenceSpan(p, p.seq);
  return inside ?? { start: 0, end: Math.max(sequenceEnd(p), secondsToFrame(10, p.settings)) };
}

function pickFiles(accept: string, multiple: boolean): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.multiple = multiple;
    input.style.display = 'none';
    document.body.appendChild(input);
    input.onchange = () => {
      resolve(Array.from(input.files ?? []));
      input.remove();
    };
    input.addEventListener('cancel', () => {
      resolve([]);
      input.remove();
    });
    input.click();
  });
}

export function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

const safeName = (s: string): string => s.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'Untitled';

const MOVE_STOPS = 'Another clip is in the way, so the move stops there.';
export const LOCKED_TRACK = 'That track is locked. Unlock it to change its clips.';

const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`;

/** A sentence for a toast, with what else there is to say after it. */
const said = (text: string, more: string | null): string => (more ? `${text} ${more}` : text);

/** Why a marker or a comment cannot be added while a compound clip is open. */
export const MAIN_ONLY = 'Markers and comments live on the main timeline. Go back to add one.';

/** What stepping from marker to marker says inside a compound clip, which has none. */
export const MARKERS_ON_MAIN = 'Markers live on the main timeline. Go back to step through them.';

/** What a command for one compound clip says when the selection holds more than one. */
export const ONE_COMPOUND = 'Select a single compound clip first.';

/** What deleting the unused compound clips says when every one of them is open. */
export const UNUSED_OPEN = 'Unused compound clips are kept while someone has them open.';

/** Why the track of a menu is not exported as captions while a compound clip is open. */
export const CAPTIONS_ON_MAIN =
  'Captions are exported from the main timeline only. Go back to export a track of it.';

/** What going back says on the main timeline, which nothing leads back from. */
export const ON_MAIN = 'You are on the main timeline.';

/** What going to the marks, or playing between them, says while nothing is marked. */
const NO_RANGE = 'There is no range yet. Press I and O to mark one, or X to mark a clip.';

/** What a command for the file behind a clip says of a compound clip. */
export const NO_FILE_OF_ITS_OWN =
  'A compound clip has no file of its own. Open it to work on the clips inside.';

/** What asking a compound clip to keep its pitch says. */
export const NO_PITCH_TO_KEEP =
  'The sound of a compound clip plays at normal speed only, so there is no pitch to keep.';

/**
 * Whether a command that found nothing to work on was asked of compound clips: the selection holds
 * nothing else, or, for the commands that go by the playhead where the selection has nothing for
 * them, one is to be seen at the frame `at` and no other clip that is selected.
 */
function askedOfCompounds(p: Project, at: number | null = null): boolean {
  const picked = ui().selection.flatMap((id) => (p.clips[id] ? [p.clips[id]] : []));
  if (picked.length && picked.every(isCompound)) return true;
  if (at === null) return false;
  const under = (c: Clip): boolean => c.start <= at && at < clipEnd(c);
  if (picked.some((c) => !isCompound(c) && under(c))) return false;
  return Object.values(p.clips).some(
    (c) => isCompound(c) && c.enabled && !p.tracks[c.trackId]?.hidden && under(c),
  );
}

/**
 * Bring files that have just been imported into view in the media pool, by the first of them:
 * the others follow below it, and what stands above the files can be longer than the panel. A
 * card that arrives is seen to arrive, so it is not marked as well.
 */
function revealImported(assets: readonly Asset[]): void {
  const [newest] = sorted(assets);
  if (newest) ui().set({ revealAsset: { id: newest.id, mark: false } });
}

/**
 * Select what was just added, to go on with it. On a phone the library it came from has the place of the
 * timeline, and gives it back: there it is to be seen.
 */
function goOnWith(created: ID[]): void {
  ui().select(created);
  if (isPhone()) cmd.showPanel('timeline');
}

/**
 * Lay files down on the timeline where they were dropped, now that they have been taken into the
 * project, as part of the step of their import. Returns how many there are to see there; the
 * others are in the pool, with a word when it is not plain why.
 */
function layDown(s: Session, assets: Asset[], spot: Spot, into: OpenStep): number {
  const media = assets.filter((a) => a.kind !== 'lut');
  if (!media.length || !mayEdit(s.getMeta())) return 0;
  // As with a recording: the frame is one of the timeline that was open then.
  if (s.store.looking() !== spot.seq) {
    toast(DROPPED_ELSEWHERE);
    return 0;
  }
  const p = s.store.get();
  const landing = landFiles(p, media, spot);
  if (landing.refused) toast(landing.refused);
  if (!landing.created.length) return 0;
  commitEdits(s, withMarkers(p, landing), { into, last: true });
  cmd.selectAdded(p, landing.created);
  cmd.offerShapeOf(p, landing.created);
  return media.length;
}

/** What the operation that was just made has to tell about what it did, as one notice. */
function sayNotes(s: Session, notes: readonly string[]): void {
  if (notes.length) sayDone(s, notes.join(' '), 'info');
}

/**
 * The compound clip a command is about: the clip a menu names, else the one that is selected. The
 * picture and the sound of a compound clip are one compound clip while they are linked, and of the
 * two it is the picture. In place of a clip, the sentence that says why there is none: the clip
 * named is no compound clip, none is selected, or more than one is.
 */
function compoundFor(p: Project, clipId?: ID): Clip | string {
  if (clipId !== undefined) {
    const named = p.clips[clipId];
    return named && isCompound(named) ? named : NOT_A_COMPOUND;
  }
  const picked = ui().selection.filter((id) => p.clips[id] && isCompound(p.clips[id]));
  if (!picked.length) return NOT_A_COMPOUND;
  return onlyCompound(p, picked) ?? ONE_COMPOUND;
}

/** Whether the things a list of words names are one thing: “opacity” is, “fades” and a list of two are not. */
const oneThing = (words: readonly string[]): boolean => words.length === 1 && !words[0].endsWith('s');

/** Whether a timeline is the same in two projects: its name and everything on it. */
const sameTimeline = (a: Sequence | undefined, b: Sequence | undefined): boolean =>
  a === b ||
  (!!a &&
    !!b &&
    a.name === b.name &&
    a.tracks === b.tracks &&
    a.clips === b.clips &&
    a.markers === b.markers);

/**
 * Say what an undo or a redo did where the person is not looking. The history is one for all of a
 * person's edits, on whichever timeline each was made, so a step can change a timeline that is not
 * open and leave the open one as it is: the key then seems to have done nothing. `before` and
 * `after` are the project around the step, and `open` the compound clips that were open before it.
 *
 * A step can also take a compound clip away while clips still show it: its maker takes back
 * having made it after others have placed it. Those clips are empty until the step is made again,
 * and that is what is said then. Someone whose open compound clip the step took away has been told
 * so, and that they are back on the main timeline (see `followSequences`); nothing is added to that.
 */
function sayElsewhere(
  { store }: Session,
  before: Project,
  after: Project,
  open: readonly ID[],
  step: 'undo' | 'redo',
): void {
  const then = everySequence(before);
  const now = everySequence(after);
  const had = (id: ID): boolean => Object.hasOwn(then, id);
  const has = (id: ID): boolean => Object.hasOwn(now, id);
  const gone = Object.keys(then).filter((id) => !has(id));
  const empty = gone.reduce((n, id) => n + usesOf(after, id), 0);
  if (empty) {
    const back = step === 'undo' ? 'Redo' : 'Undo';
    const [show, it] = gone.length === 1 ? ['this compound clip', 'it'] : ['these compound clips', 'them'];
    toast(
      empty === 1
        ? `1 other clip shows ${show} and is now empty. ${back} brings ${it} back.`
        : `${empty} other clips show ${show} and are now empty. ${back} brings ${it} back.`,
      'info',
      undefined,
      undefined,
      undefined,
      (end) =>
        store.subscribeUndo(() => {
          const now = everySequence(store.root());
          if (gone.every((id) => Object.hasOwn(now, id))) end();
        }),
    );
    return;
  }
  if (open.some((id) => gone.includes(id))) return;
  const changed = [...new Set([...Object.keys(then), ...Object.keys(now)])].filter(
    (id) => !sameTimeline(had(id) ? then[id] : undefined, has(id) ? now[id] : undefined),
  );
  // A change to the timeline that is open is there to be seen.
  if (!changed.length || changed.includes(after.seq)) return;
  // A compound clip that the step made or took away is named only when nothing else changed: the
  // change that matters to the person is on the timeline it was made on.
  const stayed = changed.filter((id) => had(id) && has(id));
  const names = (stayed.length ? stayed : changed).map((id) => timelineName(has(id) ? after : before, id));
  const did = step === 'undo' ? 'Undid' : 'Redid';
  toast(`${did} ${names.length === 1 ? 'a change' : 'changes'} in ${namesTold(names)}.`);
}

/**
 * How many clips and tracks a project holds in all: those of the main timeline and those inside
 * every compound clip, whichever timeline `p` shows. What replacing the project takes away.
 */
export function contentsOf(p: Project): { clips: number; tracks: number } {
  let clips = 0;
  let tracks = 0;
  for (const s of Object.values(everySequence(p))) {
    clips += Object.keys(s.clips).length;
    tracks += Object.keys(s.tracks).length;
  }
  return { clips, tracks };
}

/** What to do about a transition that has too little of a file beyond the cut (see `transitionRepeats`). */
const MAKE_ROOM = 'Trim the clips at the cut to make room for it.';
const COPY_FIRST = 'Copy the attributes of a clip first.';
const ONTO_WHICH = 'Select the clips to paste the attributes onto.';
const WRONG_KIND = 'Nothing was pasted: what was copied does not go onto this kind of clip.';
const ONTO_TITLES = 'Select titles or captions to paste the text style onto.';

/**
 * Move the edge of the selection that is nearest the playhead, by `delta` frames or to the
 * playhead. It is the edge of one clip and of what is trimmed with it (its linked partners). Under
 * ripple editing everything after follows; otherwise a cut is rolled and a free edge trimmed, so
 * that fine-tuning a cut by the keyboard neither opens a hole nor moves the rest of the sequence.
 */
function moveEdge(delta: number | 'playhead'): void {
  editing((s, p) => {
    const f = frame();
    const hit = nearestEdge(p, effectiveSelection(p), f);
    if (!hit) {
      if (!allLocked(p)) toast('Select a clip to trim its nearest edge.', 'info');
      return;
    }
    const { clip, edge } = hit;
    const by = delta === 'playhead' ? f - (edge === 'start' ? clip.start : clipEnd(clip)) : delta;
    if (by === 0) return;
    const r = trimEdge(p, effectiveSelection(p, [clip.id]), edge, by, ui().rippleMode);
    if (r.refused) toast(r.refused);
    else if (!r.moved) toast('That edge cannot move any further that way.', 'info');
    if (!r.edits.length) return;
    commitEdits(s, withMarkers(p, r));
    cmd.sayCaptionsGone(p);
    cmd.offerToClose(p);
    if (delta === 'playhead') return;
    // Show the frame being cut to, as a trim by dragging does.
    const trimmed = s.store.get().clips[clip.id];
    if (trimmed) cmd.seek(edge === 'start' ? trimmed.start : clipEnd(trimmed) - 1);
  });
}

/**
 * Say that the clip after it cut a change of speed short, and offer to move that clip out of the
 * way. Without ripple editing nothing moves by itself, but a clip that silently plays only part of
 * what it played before is not what was asked for either. `held` are the stretches the clips had
 * before the change: with room made for it, a clip plays the whole of its own again.
 */
function offerRoom(s: Session, short: CutShort[], held: Stretches): void {
  const left = s.store.get();
  const on = s.store.looking();
  const seconds = (frames: number): number => Number(framesToSeconds(frames, left.settings).toFixed(1));
  const [first] = short;
  const alike = short.every((c) => c.duration === first.duration && c.natural === first.natural);
  // A clip that is short by a frame or two has both lengths read alike in tenths of a second
  // ("the first 4 of its 4 seconds"): then they are counted in frames, which always differ.
  const lengths =
    seconds(first.duration) === seconds(first.natural)
      ? `${first.duration} of its ${first.natural} frames`
      : `${seconds(first.duration)} of its ${seconds(first.natural)} seconds`;
  const text = alike
    ? `The next clip is in the way, so the clip now plays only the first ${lengths}.`
    : `The next clip is in the way, so ${short.length} clips are cut short at their new speed.`;
  toast(text, 'info', {
    label: 'Make room',
    run: () => {
      if (session() !== s) return;
      // The clips are on the timeline that was open then: the room is made there, to be seen.
      if (s.store.looking() !== on) cmd.openSequence(on);
      editing((s, p) => {
        // The offer was about the clips as the change of speed left them.
        const still = short.filter((c) => {
          const now = p.clips[c.id];
          const then = left.clips[c.id];
          const same = now && then && now.speed === then.speed && deepEqual(now.ramp, then.ramp);
          return same && now.duration === c.duration;
        });
        const r = roomEdits(p, still);
        if (r.refused) toast(r.refused);
        else if (r.edits.length) commitEdits(s, withMarkers(r.from, r));
        keepStretches(s.store.get(), held);
      });
    },
  });
}

/**
 * Make a change of speed or of ramp to `ids` as one step. With ripple editing on, what follows
 * moves by as much as the clips grow or shrink; without, a clip stops at the next one, and when
 * that cuts it short the toast offers to make room, or to close the gap a shorter one has left. A change that would have to reach a clip on a
 * locked track is not made, and that is said. False when nothing was committed.
 */
function retimeClips(s: Session, p: Project, ids: ID[], asked: Retime): boolean {
  // Each clip keeps the stretch of media it had before the first of several changes.
  const held = stretchesOf(p, ids);
  const change: Retime = { ...asked, held };
  const locked = retimeRefusal(p, ids, change);
  if (locked) {
    toast(locked, 'info');
    return false;
  }
  if (ui().rippleMode) {
    const r = speedRippleEdits(p, ids, change);
    if (r.edits.length) commitEdits(s, withMarkers(p, r));
    keepStretches(s.store.get(), held);
    if (r.refused) toast(r.refused);
    return r.edits.length > 0;
  }
  const edits = retimeEach(p, ids, change);
  if (!edits.length) return false;
  const short = speedCutShort(p, ids, change);
  s.store.commit(edits);
  keepStretches(s.store.get(), held);
  if (short.length) offerRoom(s, short, held);
  // One that plays faster ends sooner, and the film is black from there to the next clip.
  else cmd.offerToClose(p);
  return true;
}

const SELECT_TO_RAMP = 'Select a video or sound clip to ramp its speed.';
const SELECT_TO_RETIME = 'Select a video or sound clip to change its speed.';

/** Whether a clip has a speed that can be changed: one that plays a file and is not held still. */
export const hasSpeed = (c: Clip | undefined): c is Clip => !!c && hasSourceTime(c.type) && !c.freeze;

/**
 * What is said when a command has found no clip to change. One that it could change is selected, but
 * on a locked track; or none is, and then it is `ask`.
 */
function lockedOr(p: Project, ask: string, fits: (c: Clip) => boolean, ids: ID[] = ui().selection): string {
  const locked = (c: Clip | undefined): boolean => !!c && fits(c) && p.tracks[c.trackId]?.locked === true;
  return ids.some((id) => locked(p.clips[id])) ? LOCKED_TRACK : ask;
}

const ONE_TO_POINT = 'Select one clip to add a point to its ramp.';

const percent = (speed: number): string => `${Math.round(speed * 100)}%`;

/**
 * Say so when a clip that was put on a ramp from one speed could not keep that speed: a ramp does
 * not go as slow or as fast as one speed can, and the clip now plays at the nearest it reaches.
 */
function sayRampLimit(s: Session, p: Project, groups: ID[][]): void {
  for (const group of groups) {
    const lead = p.clips[rampLead(p, group)];
    if (!lead || lead.ramp || (lead.speed >= RAMP_MIN && lead.speed <= RAMP_MAX)) continue;
    const now = percent(clamp(lead.speed, RAMP_MIN, RAMP_MAX));
    sayDone(
      s,
      `A ramp runs between ${percent(RAMP_MIN)} and ${percent(RAMP_MAX)}, so the clip now plays at ${now}.`,
      'info',
    );
    return;
  }
}

/**
 * Say so when an undo or redo passed over steps of which someone else's changes left nothing to
 * take back: otherwise the key seems to do nothing, or to do something other than the last step.
 */
function saySteps(s: Session, out: StepOutcome, verb: 'undo' | 'redo', done: 'undone' | 'redone'): void {
  if (!out.dropped) return;
  // It can have stopped before a step that waits for a press of its own (`StepOutcome.dropped`).
  const more = verb === 'undo' ? s.store.canUndo : s.store.canRedo;
  toast(
    out.changed || more
      ? `${count(out.dropped, 'earlier step')} could not be ${done}: someone else has changed the same things since.`
      : `Nothing left to ${verb}: someone else has changed what those steps touched.`,
  );
}

/**
 * Say so when a clip that an undo or a redo brought back is not where it was: its place is taken. It
 * is so for as long as one of them is on the track it came to.
 */
function sayGaveWay(s: Session): void {
  const { store } = s;
  const text = gaveWayNotice(store.get(), store.gaveWay);
  if (!text) return;
  const trackOf = (id: ID) => findClip(store.get(), id)?.clip.trackId;
  const came = store.gaveWay.map(({ id }) => ({ id, to: trackOf(id) }));
  toast(text, 'info', undefined, undefined, undefined, (end) =>
    store.subscribe(() => {
      if (!came.some(({ id, to }) => to !== undefined && trackOf(id) === to)) end();
    }),
  );
}

/** Let the user pick a `.tandem` file and read it. Says why when it cannot be read. */
async function pickProjectFile(): Promise<Project | null> {
  const [file] = await pickFiles('.tandem,application/json', false);
  if (!file) return null;
  const text = await file.text();
  const parsed = parseProjectFile(text);
  if (!parsed) toast(whyNotRead(text), 'error');
  return parsed;
}

/** `project` with every asset's `uploaded` flag decided by `onServer`. */
function withUploads(project: Project, onServer: (asset: Asset) => boolean): Project {
  const assets = Object.values(project.assets).map((a) => [a.id, { ...a, uploaded: onServer(a) }]);
  return { ...project, assets: Object.fromEntries(assets) };
}

/**
 * Integrated loudness of the stretch of source audio a clip plays, as it is heard: a file with one
 * channel comes out of both loudspeakers, which is 3 dB more than one of them alone. `tell` is told
 * how far it is, and `signal` gives it up.
 */
async function measureClip(
  s: Session,
  clip: Clip,
  p: Project,
  signal: AbortSignal,
  tell: (part: number) => void,
): Promise<LoudnessResult | null> {
  if (!clip.assetId) return null;
  const media = await s.thumbs.library.get(clip.assetId);
  signal.throwIfAborted();
  if (!media?.audio || !media.audioDecodable) return null;
  let start = media.audioStart + clip.sourceIn;
  let end = start + Math.max(clip.duration * sourcePerFrame(clip, p), 0.05);
  if (clip.ramp) {
    // On a ramp the stretch is not the length times one speed: it is read off the ramp.
    const span = sourceSpan(clip, p);
    start = media.audioStart + Math.max(0, span.in);
    end = Math.max(media.audioStart + span.out, start + 0.05);
  }
  // Read as the preview and an export read it: by whichever decoder the file's sound is on, and
  // without the stretches that will not decode, so that what is measured is what plays.
  const file = new Sound(clip.assetId, media.audio, undefined, soundEnd(media));
  // With Clear voice it is the voice without its noise that is heard, and that is to be so loud.
  if (clip.clearVoice > 0) {
    await s.speech.ready([], signal, [clip.assetId]).catch((err: unknown) => {
      s.speech.leave([clip.assetId!]);
      throw err;
    });
  }
  const print = clip.clearVoice > 0 ? s.speech.knownPrint(clip.assetId) : null;
  const sound = print?.places.length
    ? new Cleaned(file, media.audioStart, print, clip.clearVoice, streamBuffer)
    : file;
  let meter: LoudnessMeter | null = null;
  let lastYield = performance.now();
  for await (const { buffer, timestamp } of sound.buffers(start, end, () => {})) {
    signal.throwIfAborted();
    meter ??= new LoudnessMeter(buffer.sampleRate, Math.max(2, buffer.numberOfChannels));
    const from = Math.max(0, Math.round((start - timestamp) * buffer.sampleRate));
    const to = Math.min(buffer.length, Math.round((end - timestamp) * buffer.sampleRate));
    if (to <= from) continue;
    const planes: Float32Array[] = [];
    for (let c = 0; c < Math.min(meter.channels, buffer.numberOfChannels); c++)
      planes.push(buffer.getChannelData(c).subarray(from, to));
    if (planes.length === 1) planes.push(planes[0]);
    meter.push(planes);
    if (performance.now() - lastYield > 12) {
      tell((timestamp - start) / (end - start));
      await new Promise((r) => setTimeout(r, 0));
      lastYield = performance.now();
    }
  }
  return meter ? meter.result() : null;
}

/**
 * Focus the inspector's text field for `clipId` and select what is in it. The inspector draws the
 * field after the selection has changed (and only in an open section), so this looks again over
 * the next few frames and gives up if the selection has moved on by then.
 */
function focusTextField(clipId: ID, tries = 12): void {
  requestAnimationFrame(() => {
    const sel = ui().selection;
    if (sel.length !== 1 || sel[0] !== clipId) return;
    const panel = document.querySelector('[aria-label="Inspector"]');
    const field = panel?.querySelector<HTMLTextAreaElement>('textarea[aria-label="Text content"]');
    if (field) {
      field.focus();
      field.select();
      return;
    }
    for (const head of panel?.querySelectorAll<HTMLElement>('.section__head[aria-expanded="false"]') ?? []) {
      if (head.textContent?.trim() === 'Text') head.click();
    }
    if (tries > 0) focusTextField(clipId, tries - 1);
  });
}

/**
 * Paste the copied clips at the playhead, which then stands at their end, so that pasting again puts
 * the same after them. They overwrite what is there, and what is gone by that is said, except for sound
 * alone, which goes to another track where its own is taken (see `placedBeside`); or with
 * `insert` what is there is pushed later first by as much as the clips span, and room is made on the
 * tracks they go to: the way an insert from the source monitor makes it.
 */
function pasteClipboard(insert: boolean): void {
  editing((s, p) => {
    if (!ui().clipboard.length) return;
    const { clips: copied, missing } = pasteable(p, ui().clipboard, ui().clipboardFps);
    let clips = copied;
    if (missing) {
      const what = missing === 1 ? 'One clip was' : `${missing} clips were`;
      toast(`${clips.length ? `${what} left out` : 'Nothing was pasted'}: the media is not in this project.`);
    }
    if (!clips.length) return;
    // A compound clip is pasted as another clip of the same compound clip, and is left out where
    // it cannot be: inside itself, too deep, or in a project that does not have it. What is left
    // out is said, and no room is made for it. In the project it was copied in, one that it does
    // not have has been deleted since.
    const at = frame();
    let plain = pasteClips(p, clips, at);
    if (plain.leftOut) toast((ui().clipboardFrom === s.id ? copyNotes(plain.notes) : plain.notes).join(' '));
    if (!plain.created.length) return;
    let made: Edit[] = [];
    if (!insert && !ui().rippleMode && addedBy(plain).every((c) => c.type === 'audio')) {
      const first = Math.min(...clips.map((c) => c.start));
      const beside = placedBeside(
        p,
        clips.map((c) => ({ ...c, start: at + c.start - first })),
      );
      made = beside.made;
      clips = clips.map((c) => ({ ...c, trackId: beside.goes.get(c.trackId) ?? c.trackId }));
      plain = pasteClips(applyPreview(p, made), clips, at);
    }
    const onto = addedBy(plain);
    const end = Math.max(...onto.map(clipEnd));
    const tracks = onto.map((c) => c.trackId);
    const room = insert ? roomAt(p, at, end - at, tracks) : null;
    if (room?.refused) {
      toast(room.refused, 'info');
      return;
    }
    const isSilent = silentAmong(onto);
    // The way is made as for a drop: a picture that is pasted over takes its own sound along.
    const way = room
      ? { edits: room.edits, lost: [] }
      : makeWay(
          p,
          onto
            .filter((c) => p.tracks[c.trackId])
            .map((c) => ({ ...c, end: clipEnd(c), silent: isSilent(c) })),
          { linked: ui().linkedSelection },
        );
    const before = [...made, ...way.edits];
    const r = pasteClips(applyPreview(p, before), clips, at);
    commitEdits(s, room ? withMarkers(p, room, r.edits) : [...before, ...r.edits]);
    cmd.sayReplaced(p, way.lost);
    ui().select(r.created);
    cmd.seek(end);
  });
}

/** The words of a new title in letters that suit the frame of the project, unless their size is given. */
const suited = (p: Project, text: Partial<TextProps>): Partial<TextProps> =>
  text.size === undefined
    ? { ...text, size: presetText({ ...DEFAULT_TEXT, ...text }, frameOf(p)).size }
    : text;

/** The clips an operation made, as it put them down. */
const addedBy = (r: OpResult): Clip[] =>
  r.edits.flatMap((e) => (e.op === 'addClip' && r.created.includes(e.clip.id) ? [e.clip] : []));

/** Where what an operation has put on the timeline ends. */
const endOf = (p: Project, created: readonly ID[]): number =>
  Math.max(...created.map((id) => clipEnd(p.clips[id])));

/**
 * Whether a sound that is added goes under the picture and not after it: the playhead stands at the
 * end of the last one, where adding that one has left it, and a song that begins there would play
 * over black.
 */
function goesUnder(p: Project): boolean {
  const end = pictureEnd(p);
  return end > 0 && frame() === end;
}

/**
 * The same with the two the other way round: who begins with the music has the playhead at the end
 * of it, and the first picture would come when it is over, after so long of black. It goes over the
 * sound from the start of that, and the playhead to its end, where the next picture goes.
 */
const goesOver = (p: Project): boolean => frame() > timelineStart(p) && beginsPicture(p, frame());

/**
 * Where a picture goes that is added while the playhead stands at the very start, where it is when a
 * project has been opened again, or on the end of music that is longer than the film, where the End key
 * takes it: after the last one of the film. Files are added one after another. One that is laid over the
 * film from its first frame on would hide it, and one behind the music comes after so long of black. Null
 * when it does not stand there, or there is no picture; a title that was made first goes over that. A
 * single `still`, a logo for example, is laid over the beginning as well: it covers a few seconds.
 */
function endOfFilm(p: Project, still = false): number | null {
  const [at, start] = [frame(), timelineStart(p)];
  const film = tracksOf(p).video.find((t) => clipsOnTrack(p, t.id).some((c) => c.type !== 'text'));
  if (!film) return null;
  const covers = !still && at === start && !!clipAt(p, film.id, start);
  const behind = at === sequenceEnd(p) && pictureEnd(p) < at;
  return covers || behind ? clipEnd(clipsOnTrack(p, film.id).at(-1)!) : null;
}

/**
 * Whether what was added is one still that lies over a picture, as a logo does. The playhead stays where it is
 * then, for what comes next is to put it in its place, and from its end it is not seen.
 */
function liesOver(before: Project, after: Project, created: readonly ID[]): boolean {
  const still = created.length === 1 ? after.clips[created[0]] : null;
  const under = (c: Clip): boolean =>
    c.type !== 'audio' && c.type !== 'text' && !before.tracks[c.trackId]?.hidden;
  return (
    still?.type === 'image' &&
    Object.values(before.clips).some((c) => under(c) && c.start <= still.start && still.start < clipEnd(c))
  );
}

const sayAfter = (pictures: number, name: string): void => {
  cmd.sayWithUndo(
    `${pictures === 1 ? `“${name}” was` : `${pictures} pictures were`} added after the last picture.`,
  );
};

/** What is said when pictures were put over the sound that was there first (see `goesOver`). */
const overNotice = (pictures: number, name: string): string =>
  `${pictures === 1 ? `“${name}” lies` : `${pictures} pictures lie`} over the sound, from its start.`;

const sayOver = (pictures: number, name: string): void => {
  cmd.sayWithUndo(overNotice(pictures, name));
};

/**
 * Say that sounds were put under the picture. The playhead stays at the end of the pictures: the
 * next one goes there, and not after a song that may be longer than all of them.
 */
function sayUnder(sounds: readonly Asset[]): void {
  const what = sounds.length === 1 ? `“${sounds[0].name}” lies` : `${sounds.length} sounds lie`;
  cmd.sayWithUndo(`${what} under the picture, from its start.`);
}

/** A voiceover in progress: what records it, and where it belongs. */
interface Take {
  recorder: VoiceRecorder;
  session: Session;
  /** The timeline it was begun on, and the frame of it. */
  seq: ID;
  start: number;
  /** The project is not on the screen any more. */
  left: boolean;
}
let take: Take | null = null;
/** The end of the last take: from when it is stopped until it is in its project. */
let endingTake: Promise<void> | null = null;
let recorderBusy = false;

// Leaving the page takes a recording with it: only a page that goes on can finish one.
guardLeaving(() => (take || endingTake ? 'recording' : null));

/** What ending a voiceover says when another timeline is open than the one it was begun on. */
export const VOICEOVER_ELSEWHERE =
  'Voiceover saved to the library. It was recorded on another timeline, so it was not placed.';

const DROPPED_ELSEWHERE =
  'The files are in the library. They were dropped on another timeline, so they were not placed.';

/** What keeping a take came to, in words. `broke` is why it ended when nobody stopped it. */
function sayTake({ session: s, left }: Take, placed: boolean, broke: Error | null): void {
  const where = placed ? 'on the timeline' : 'in the library';
  if (left) {
    const why = broke?.message ?? 'The voiceover was stopped.';
    toast(`${why} It is ${where} of “${s.store.root().settings.name}”.`, broke ? 'error' : 'info');
  } else if (broke) toast(`${broke.message} What was recorded until then is ${where}.`, 'error');
  else if (placed) sayDone(s, 'Voiceover added to the timeline.');
  else toast(VOICEOVER_ELSEWHERE);
}

/** Put a finished recording into the project it was made for. */
async function keepTake(t: Take, blob: Blob, broke: Error | null): Promise<void> {
  const { session: s } = t;
  const taken = new Set(Object.values(s.store.root().assets).map((a) => a.name));
  let n = 1;
  while (taken.has(`Voiceover ${n}.wav`)) n++;
  const file = new File([blob], `Voiceover ${n}.wav`, { type: 'audio/wav' });
  if (!s.canEdit) {
    // Their access changed while they were speaking. What they said is still theirs.
    downloadBlob(file, file.name);
    toast(`${refusalNotice(s.getMeta())} Your voiceover was downloaded instead.`, 'error');
    return;
  }
  const [asset] = await s.importFiles([file]);
  if (!asset) return;
  // The frame the take began at is a frame of the timeline that was open then. With another
  // one open by now it names a different moment, so the take is left for the person to place.
  const placed = s.store.looking() === t.seq;
  if (placed) {
    // Start the clip where recording began; skip the input latency so speech lines up with picture.
    const r = addAssetToTimeline(s.store.get(), asset, { frame: t.start, sourceIn: t.recorder.latency });
    s.store.commit(r.edits);
    if (!t.left) ui().select(r.created);
  }
  sayTake(t, placed, broke);
}

/**
 * End a take and keep it. `finished` is the recording: it comes to null when there is nothing in
 * it, and rejects when it could not be had, `broke` is why it ended when nobody stopped it.
 */
function endTake(t: Take, finished: Promise<Blob | null>, broke: Error | null): Promise<void> {
  if (take === t) take = null;
  ui().set({ recording: null });
  t.session.getMeta().player?.pause();
  const ending = (async () => {
    try {
      const blob = await finished;
      if (blob) await keepTake(t, blob, broke);
      else toast(`${broke?.message ?? 'The voiceover ended.'} Nothing was recorded until then.`, 'error');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'The voiceover could not be saved.', 'error');
    }
  })().finally(() => {
    if (endingTake === ending) endingTake = null;
  });
  return (endingTake = ending);
}

export const MEDIA_ACCEPT = 'video/*,audio/*,image/*,.mkv,.mov,.ts,.cube,.srt,.vtt';

export const cmd = {
  // Which panels are open, and how large they are.
  ...panelCommands(session, frame),
  // The shape of the picture and what lies over it.
  ...pictureCommands({
    editing,
    session,
    frame,
    showPanel: (tab) => cmd.showPanel(tab),
    locked: LOCKED_TRACK,
    sayWithUndo: (text) => {
      cmd.sayWithUndo(text);
    },
    addTitle: (text, init) => {
      cmd.addTitle(text, init);
    },
    pickFiles,
    importFiles: (files): Promise<unknown> => cmd.importFiles(files),
  }),
  // ───────────────────────────────────────────────────────────── history ──
  undo(): void {
    if (!bringBackComment(session()?.doc)) cmd.undoStep();
  },
  /**
   * Take back the last step. With `only` it is that one or none, for a button beside what it did:
   * other than the keys, which mean the last thing that still can be taken back, or the comment
   * that was deleted just now.
   */
  undoStep(only = false): void {
    editing((s, before) => {
      const open = ui().seqPath.map((level) => level.seq);
      const out = s.store.undo({ only });
      if (only && out.dropped) toast('Nothing is left of it to undo: someone else has changed it since.');
      else saySteps(s, out, 'undo', 'undone');
      if (out.changed) sayElsewhere(s, before, s.store.get(), open, 'undo');
      sayGaveWay(s);
    });
  },
  /**
   * Say which clips an edit has just taken the place of, whole or for the most part, with a way
   * back. `before` is the project the edit was made on and `lost` what `makeWay` found there. The
   * notice stays for a while, and takes back this edit or nothing: not another one made since.
   */
  sayReplaced(before: Project, lost: readonly Lost[]): void {
    const text = replacedNotice(before, lost);
    if (text) cmd.sayWithUndo(text);
  },
  /**
   * Say what the edit that was just made did, with a button that takes it back: that edit, or nothing.
   * `about` is what only the last word counts on, as for `toast`.
   */
  sayWithUndo(text: string, kind: 'info' | 'success' = 'info', about?: string): void {
    const s = session();
    if (!s) return;
    const steps = () => s.store.undoManager.undoStack;
    const step = steps().at(-1);
    sayDone(
      s,
      text,
      kind,
      {
        label: 'Undo',
        run: () => {
          if (session() !== s) return;
          if (!step || !steps().includes(step)) toast('That is undone already.');
          else if (steps().at(-1) === step) cmd.undoStep(true);
          else toast('Something was changed after that. Undo it first.');
        },
      },
      about,
    );
  },
  /** Say how many captions went with the time an edit has just cut out. `before` is the project as it was. */
  sayCaptionsGone(before: Project): void {
    const s = session();
    const gone = s ? captionsGone(before, s.store.get()) : [];
    const chosen = new Set(ui().selection);
    const n = gone.filter((c) => !chosen.has(c.id)).length;
    if (n) cmd.sayWithUndo(`${count(n, 'caption')} went with what was cut out.`);
  },
  /**
   * Offer to close the gaps that a delete or a trim has just left on the main picture track:
   * without ripple editing what follows stays where it is, and there is black in the film. `before`
   * is the project as it was. After a drag, which `moved` clips, it is offered only when they have
   * changed places in their row (see `joinsRow`): whoever pulls shots apart wants the room. The
   * offer is about those gaps, wherever they are by the time it is taken up, and about none that
   * has been filled or closed by then.
   */
  offerToClose(before: Project, moved?: ReadonlySet<ID>): void {
    const s = session();
    if (!s) return;
    if (moved && !joinsRow(before, s.store.get(), moved)) return;
    const gaps = gapsLeft(before, s.store.get());
    if (!gaps.length) return;
    const on = s.store.looking();
    const one = gaps.length === 1;
    toast(one ? 'That left a gap in the picture.' : 'That left gaps in the picture.', 'info', {
      label: one ? 'Close gap' : 'Close gaps',
      run: () => {
        if (session() !== s) return;
        if (s.store.looking() !== on) cmd.openSequence(on);
        editing((s, open) => {
          let closed = 0;
          const refused = new Set<string>();
          // From the last to the first, each on the timeline as the one after it left it: one step.
          for (const { after } of [...gaps].reverse()) {
            const p = s.store.get();
            const gap = gapBefore(p, after);
            if (!gap) continue;
            if (p.tracks[gap.trackId]?.locked) {
              refused.add(LOCKED_TRACK);
              continue;
            }
            const r = closeGapOn(p, gap.trackId, gap.start);
            if (r.refused) refused.add(r.refused);
            if (!r.edits.length) continue;
            commitEdits(s, withMarkers(p, r), { merge: closed > 0 });
            closed++;
          }
          cmd.sayCaptionsGone(open);
          if (refused.size) toast([...refused].join(' '));
          else if (!closed) toast('There is no gap there any more.', 'info');
        });
      },
      // Undone, filled or closed some other way: the offer goes. Another timeline says nothing of it.
      watch: (end) =>
        s.store.subscribe(() => {
          const p = s.store.get();
          if (s.store.looking() === on && !gaps.some(({ after }) => gapBefore(p, after))) end();
        }),
    });
  },
  redo(): void {
    editing((s, before) => {
      const open = ui().seqPath.map((level) => level.seq);
      const out = s.store.redo();
      saySteps(s, out, 'redo', 'redone');
      if (out.changed) sayElsewhere(s, before, s.store.get(), open, 'redo');
      sayGaveWay(s);
    });
  },

  // ─────────────────────────────────────────────────────────── transport ──
  // These mean the picture that is seen: that of the timeline, or while the source monitor is open
  // that of its file. With `on: 'line'` they mean the timeline all the same.
  /** Play what is seen, or stop whatever is playing. */
  togglePlay(): void {
    const s = session();
    if (s?.players().some((player) => player.getState().playing)) s.hush();
    else if (moves()) seenPlayer()?.play();
  },
  /** Stop whatever is playing, the timeline or a file. */
  stop(): void {
    session()?.hush();
  },
  shuttle(dir: -1 | 1): void {
    if (moves()) seenPlayer()?.shuttle(dir);
  },
  /** Put the playhead of the timeline somewhere. With `heard` it is heard there as well (see `goTo`). */
  seek(f: number, reveal = true, heard = false): void {
    const s = session();
    if (!s?.player) return;
    // Behind an open monitor it is not seen, and says nothing either.
    s.player.seek(f, { heard: heard && seenPlayer(s) === s.player });
    notePlaced();
    if (reveal) revealFrame(s.player.getFrame());
    if (ui().following !== null) ui().set({ following: null });
  },
  /** Put the playhead of the picture that is seen on a frame of it, as the timecode field does. */
  seekSeen(f: number): void {
    const open = openFile();
    if (open) open.player.seek(f, { heard: true });
    else if (seenPlayer()) goTo(f);
  },
  /** The playhead of the timeline is being dragged, and is heard. Null: it is let go of. */
  scrub(f: number | null): void {
    const player = session()?.player;
    if (!player) return;
    // Behind an open source monitor it is moved without a sound, and the file goes on.
    if (f !== null && seenPlayer() !== player) player.seek(f);
    else player.scrub(f);
    if (f === null) return;
    notePlaced();
    if (ui().following !== null) ui().set({ following: null });
  },
  /** One frame on, and slowly on from there until it is called with 0: for a key that is held. */
  creep(dir: -1 | 0 | 1): void {
    // The file can have been closed with the key still held.
    if (dir === 0) for (const player of session()?.players() ?? []) player.creep(0);
    else if (moves()) seenPlayer()?.creep(dir);
    if (dir !== 0) keepInSight();
  },
  /**
   * Go to a moment of the main timeline, which is where comments and markers are: out of whatever
   * compound clip is open first.
   */
  seekMain(f: number): void {
    const s = session();
    if (!s) return;
    leaveSequence(s, ui().seqPath.length);
    cmd.seek(f);
  },
  step(delta: number): void {
    if (moves()) seenPlayer()?.step(delta);
    keepInSight();
  },
  /** Go to where the open timeline begins: inside a compound clip that is where its contents do. */
  goStart(): void {
    const s = session();
    if (s) cmd.seekSeen(openFile(s) ? 0 : timelineStart(s.store.get()));
  },
  goEnd(): void {
    const s = session();
    // The player of a file goes to its last frame, however far behind that one asks for.
    if (s) cmd.seekSeen(sequenceEnd(openFile(s)?.file ?? s.store.get()));
  },
  /** Go to the last edit before the playhead, or to where the timeline begins when there is none. */
  prevEdit(): void {
    const s = session();
    if (!s) return;
    const p = s.store.get();
    const f = frame();
    const start = timelineStart(p);
    const pts = editPoints(p).filter((at) => at < f && at >= start);
    goTo(pts.length ? pts[pts.length - 1] : start);
    selectToGrade();
  },
  nextEdit(): void {
    const s = session();
    if (!s) return;
    const f = frame();
    const next = editPoints(s.store.get()).find((p) => p > f);
    // A playhead that was put past the end has no edit after it, and is not taken back to one.
    goTo(next ?? Math.max(f, sequenceEnd(s.store.get())));
    selectToGrade();
  },
  /** Move the playhead to the nearest keyframe of the selected clips after (`1`) or before (`-1`) it. */
  goToKeyframe(dir: 1 | -1): void {
    const s = session();
    if (!s) return;
    const p = s.store.get();
    const f = frame();
    let to: number | null = null;
    for (const id of ui().selection) {
      const clip = p.clips[id];
      for (const t of clip ? keyframeTimes(clip) : []) {
        const at = clip.start + t;
        if (dir === 1 ? at <= f : at >= f) continue;
        if (to === null || (dir === 1 ? at < to : at > to)) to = at;
      }
    }
    if (to !== null) goTo(to);
    else if (!selectedThere(p, ui().selection).length)
      toast('Select a clip to step through its keyframes.', 'info');
  },
  /** The picture that is seen, the film's or that of the open file, on the whole screen and back. */
  toggleFullScreen: toggleFull,
  toggleLoop(): void {
    const p = seenPlayer();
    if (p) p.setLoop(!p.getState().loop);
  },
  markIn(on: MarkedOn = 'seen'): void {
    const to = toMark(on);
    if (!to) return;
    const at = Math.floor(to.player.getFrame());
    to.put(markedIn(to.player.getState().range, at), 'in');
    say(`In point at ${formatTimecode(at, to.project.settings)}`);
  },
  markOut(on: MarkedOn = 'seen'): void {
    const to = toMark(on);
    if (!to) return;
    // The frame that is seen is the last one in it. A playhead at the end shows the frame before it.
    const at = pictureFrame(to.project, Math.floor(to.player.getFrame()));
    to.put(markedOut(to.player.getState().range, at), 'out');
    say(`Out point at ${formatTimecode(at, to.project.settings)}`);
  },
  clearRange(on: MarkedOn = 'seen'): void {
    const to = toMark(on);
    if (!to?.player.getState().range) return;
    to.put(null);
    say('In and out cleared');
  },
  /**
   * Mark the extent of the selected clips, else of the clip seen under the playhead, as the range. Of
   * a file, all of it.
   */
  markClip(on: MarkedOn = 'seen'): void {
    const to = toMark(on);
    if (!to) return;
    const { s, open } = to;
    if (open) return to.put({ in: 0, out: sequenceEnd(open.file) });
    const extent = clipExtent(s.store.get(), frame(), ui().selection);
    if (extent) to.put(extent, 'in', 'out');
    else toast('Select a clip, or put the playhead on one, to mark it.', 'info');
  },
  /**
   * Move the playhead to the in point, or to the last frame of the marked range. An end that is not
   * marked is that of the timeline.
   */
  goToRange(end: 'in' | 'out', on: MarkedOn = 'seen'): void {
    const to = toMark(on);
    if (!to) return;
    const { range } = to.player.getState();
    if (!range && !to.open) return void toast(NO_RANGE, 'info');
    // A file has two ends to go to whether or not anything of it is marked.
    const at =
      end === 'in' ? (range?.in ?? timelineStart(to.project)) : (range?.out ?? sequenceEnd(to.project)) - 1;
    if (to.open) to.player.seek(at, { heard: true });
    else goTo(at);
  },
  /** Play what is marked, once, from its beginning. Of a file nothing is marked of, all of it. */
  playRange(on: MarkedOn = 'seen'): void {
    if (on === 'line') closeSource();
    const player = seenPlayer();
    if (!moves() || player?.playRange() !== false) return;
    if (!openFile()) return void toast(NO_RANGE, 'info');
    player.seek(0);
    player.play();
  },
  /** Play the moments before and after the playhead and come back to it. */
  playAround(on: MarkedOn = 'seen'): void {
    if (on === 'line') closeSource();
    if (moves()) seenPlayer()?.playAround();
  },
  /**
   * Open a file in the source monitor, over the picture of the timeline. It plays from where it was
   * left; with `at`, a second of the file, it stands there.
   */
  openSource(assetId: ID, at?: number): void {
    // What is recorded is spoken over the timeline: that goes on playing, and stays in sight.
    if (ui().recording) {
      toast('Stop the voiceover first.', 'info');
      return;
    }
    session()?.player?.pause();
    ui().set({ sourceAsset: assetId, sourceCue: at === undefined ? null : { assetId, time: at } });
  },
  closeSource,
  /**
   * Match frame: open the source monitor on the media under the playhead, at the frame the
   * timeline is showing and with its marks around what the clip uses of the file. A clip named by
   * a menu that is not under the playhead opens at its start.
   */
  matchFrame(clipId?: ID): void {
    const s = session();
    if (!s) return;
    const p = s.store.get();
    const named = clipId ? p.clips[clipId] : undefined;
    const f = frame();
    const at = named && (f < named.start || f >= clipEnd(named)) ? named.start : f;
    const m = matchFrameAt(p, at, clipId ? [clipId] : ui().selection);
    if (!m || (clipId && m.clip.id !== clipId)) {
      toast(
        clipId
          ? 'That clip has no media to match.'
          : askedOfCompounds(p, f)
            ? NO_FILE_OF_ITS_OWN
            : 'Put the playhead on a clip to match its frame.',
        'info',
      );
      return;
    }
    const assetId = m.clip.assetId!;
    const marks = clipMarks(m.clip, p);
    if (marks && !ui().recording) rememberSource(assetId, marks);
    cmd.openSource(assetId, m.time);
  },
  /**
   * Show where a clip's media sits in the pool: the clip a menu names, else the first selected
   * clip that has media, else the one under the playhead.
   */
  revealInPool(clipId?: ID): void {
    const s = session();
    if (!s) return;
    const p = s.store.get();
    const hasMedia = (c: Clip | undefined): c is Clip & { assetId: ID } =>
      !!c?.assetId && !!p.assets[c.assetId];
    const clip = clipId
      ? p.clips[clipId]
      : (ui()
          .selection.map((id) => p.clips[id])
          .find(hasMedia) ?? matchFrameAt(p, frame())?.clip);
    if (!hasMedia(clip)) {
      toast(
        clipId
          ? 'That clip has no file in the library.'
          : askedOfCompounds(p, frame())
            ? NO_FILE_OF_ITS_OWN
            : 'Select a clip to find its file in the library.',
        'info',
      );
      return;
    }
    // Only the colour workspace has no library; the audio one keeps its mixer.
    const workspace = ui().workspace === 'color' ? 'edit' : ui().workspace;
    ui().set({ workspace, libraryTab: 'media', revealAsset: { id: clip.assetId, mark: true } });
    cmd.showPanel('library');
  },

  // ─────────────────────────────────────────────────────────── selection ──
  selectAll(): void {
    const s = session();
    if (s) ui().select(unlocked(s.store.get(), Object.keys(s.store.get().clips)));
  },
  /** Select everything still to play from the playhead (`right`) or everything begun before it. */
  selectBeside(side: 'left' | 'right'): void {
    const s = session();
    if (s) ui().select(clipsBeside(s.store.get(), frame(), side));
  },
  /**
   * Select the clip under the playhead on the top-most unlocked track. Asked again, it goes down
   * the tracks one clip at a time, so every clip there can be reached without the pointer.
   */
  selectUnderPlayhead(): void {
    const s = session();
    if (!s) return;
    const p = s.store.get();
    const ids = selectionAtFrame(p, frame(), ui().selection, (id) => effectiveSelection(p, [id]));
    if (ids) ui().select(ids);
    else toast('There is no clip under the playhead to select.', 'info');
  },
  /**
   * Select the clip after (`1`) or before (`-1`) the selected one on its track; `extend` keeps
   * what is selected. With nothing selected it starts from the clip at the playhead.
   */
  selectClip(dir: 1 | -1, extend = false): void {
    const s = session();
    if (!s) return;
    const p = s.store.get();
    const selected = unlocked(p, ui().selection);
    const to = clipBeside(p, selected, frame(), dir);
    if (!to) {
      toast(
        selected.length
          ? `That is the ${dir === 1 ? 'last' : 'first'} clip on its track.`
          : 'There is no clip to select.',
        'info',
      );
      return;
    }
    ui().select(effectiveSelection(p, [to.id]), extend);
    revealFrame(to.start);
  },
  /** Escape. A picture that has the page to itself gives it back first, as the browser gives back the screen. */
  deselect(): void {
    if (!leaveFull() && !closePauses()) ui().clearSelection();
  },
  setTool(tool: Tool): void {
    // The blade and the slip tool do nothing but edit: without the access to, asking for one is
    // refused like the edit itself.
    if (tool === 'blade' || tool === 'slip') editing(() => ui().set({ tool }));
    else ui().set({ tool });
  },

  // ───────────────────────────────────────────────────────────── editing ──
  /**
   * Hold the frame under the playhead for two seconds (on the selected clip, else the top-most
   * video). The picture of a compound clip is held like a video clip's; its sound is not.
   */
  freezeFrame(): void {
    editing((s, p) => {
      const f = frame();
      const under = (id: string): boolean => {
        const c = p.clips[id];
        return !!c && c.type === 'video' && (!!c.assetId || isCompound(c)) && c.start <= f && f < clipEnd(c);
      };
      const order = new Map(tracksOf(p).video.map((t, i) => [t.id, i]));
      const pick =
        unlocked(p, ui().selection).find(under) ??
        clipsUnderFrame(p, f)
          .filter(under)
          .sort((a, b) => (order.get(p.clips[b].trackId) ?? 0) - (order.get(p.clips[a].trackId) ?? 0))[0];
      if (!pick) {
        if (!allLocked(p, Object.keys(p.clips).filter(under)))
          toast('Put the playhead on a video clip to freeze a frame.');
        return;
      }
      const hold = Math.max(1, Math.round(fpsOf(p.settings) * 2));
      // Everything from here on moves later, so what is linked to it has to be able to come along.
      const { refused } = roomAt(p, f, hold, [p.clips[pick].trackId]);
      if (refused) {
        toast(refused, 'info');
        return;
      }
      const r = freezeFrame(p, pick, f, hold);
      if (!r.edits.length) return;
      commitEdits(s, withMarkers(p, { edits: r.edits, spans: [{ from: f, by: hold }] }));
      ui().select(r.created);
    });
  },

  split(): void {
    editing((s, p) => {
      const f = frame();
      const under = (id: ID): boolean => p.clips[id].start < f && f < clipEnd(p.clips[id]);
      const sel = effectiveSelection(p).filter(under);
      // What is selected there is what was to be cut, and not everything else in its place.
      if (
        allLocked(
          p,
          ui().selection.filter((id) => p.clips[id] && under(id)),
        )
      )
        return;
      // Whoever goes on cutting along a take has the piece before still selected: it is cut on the same
      // tracks then, and not through the music as well. With nothing selected it goes through every track.
      const there = clipsUnderFrame(p, f);
      const worked = new Set(ui().selection.flatMap((id) => p.clips[id]?.trackId ?? []));
      const along = there.filter((id) => worked.has(p.clips[id].trackId));
      const more =
        along.length && !takesPartners() ? along : effectiveSelection(p, along.length ? along : there);
      const ids = sel.length ? sel : more;
      const r = splitClips(p, ids, f);
      if (r.edits.length) s.store.commit(r.edits);
      else if (!allLocked(p, Object.keys(p.clips).filter(under)))
        toast('There is nothing to cut at the playhead.', 'info');
    });
  },
  delete(ripple = false): void {
    editing((s, p) => {
      const tr = ui().selectedTransition;
      if (tr) {
        // As with a gap: one that is gone by now is let go of, and nothing is deleted in its place.
        if (transitionThere(p, tr)) cmd.removeTransition(tr.clipId, tr.side);
        else ui().set({ selectedTransition: null });
        return;
      }
      const point = ui().selectedPoint;
      if (point) {
        if (heldPoint(p, point)) cmd.removeVolumePoint(point.trackId, point.t);
        else ui().set({ selectedPoint: null });
        return;
      }
      const held = ui().selectedGap;
      if (held) {
        // Somebody else can have closed it meanwhile. It is let go of then, and nothing is deleted.
        const gap = gapBefore(p, held);
        if (gap) cmd.closeGap(gap.trackId, gap.start);
        if (!gapBefore(s.store.get(), held)) ui().set({ selectedGap: null });
        return;
      }
      const ids = effectiveSelection(p);
      if (allLocked(p)) return;
      if (!ids.length) {
        // No selection: delete the marked range, if any. With one end marked that would be all there
        // is on the other side of it, most of it out of sight.
        const range = s.player?.getState().range;
        if (!range) return;
        if (range.in === null || range.out === null) {
          toast(
            range.in === null
              ? 'Mark an in point too (I), then Delete takes that stretch out.'
              : 'Mark an out point too (O), then Delete takes that stretch out.',
            'info',
          );
        } else if (ripple) {
          const r = rippleDeleteRange(p, range.in, range.out);
          if (r.refused) {
            toast(r.refused);
            return;
          }
          commitEdits(s, withMarkers(p, r));
          // What was marked is gone, and comes back marked when this is undone.
          if (s.store.get() !== p) keeperOf(s).used();
        } else {
          const tracks = Object.values(p.tracks)
            .filter((t) => !t.locked)
            .map((t) => t.id);
          s.store.commit(deleteRange(p, tracks, range.in, range.out, false));
          cmd.offerToClose(p);
        }
        return;
      }
      if (ripple || ui().rippleMode) {
        const r = rippleDeleteClips(p, ids);
        if (r.refused) {
          toast(r.refused);
          return;
        }
        commitEdits(s, withMarkers(p, r));
        cmd.sayCaptionsGone(p);
      } else {
        s.store.commit(deleteClips(p, ids));
        cmd.offerToClose(p);
      }
      ui().clearSelection();
    });
  },
  copy(): void {
    const s = session();
    if (!s) return;
    const p = s.store.get();
    // A lock keeps a clip from being changed, not from being copied when it is what is selected.
    const free = effectiveSelection(p);
    const clips = (free.length ? free : wholeSelection(p)).map((id) => p.clips[id]);
    if (clips.length) {
      ui().set({ clipboard: clips, clipboardFps: fpsOf(p.settings), clipboardFrom: s.id });
      toast(`Copied ${clips.length} clip${clips.length > 1 ? 's' : ''}`, 'info');
    }
  },
  cut(): void {
    // There is nothing in a gap to be pasted elsewhere, and a volume point stays on its track.
    if (ui().selectedGap || ui().selectedPoint) return;
    const p = session()?.store.get();
    if (p && allLocked(p)) return;
    cmd.copy();
    cmd.delete(false);
  },
  paste(): void {
    pasteClipboard(false);
  },
  /** Paste at the playhead and push what is there later, on every unlocked track, instead of overwriting it. */
  pasteInsert(): void {
    pasteClipboard(true);
  },
  duplicate(): void {
    editing((s, p) => {
      if (allLocked(p)) return;
      const r = duplicateClips(p, effectiveSelection(p), ui().rippleMode);
      sayNotes(s, r.notes);
      if (!r.edits.length) return;
      commitEdits(s, withMarkers(p, r));
      ui().select(r.created);
    });
  },
  /**
   * Move the selection by `delta` frames, but not onto another clip (see `moveEdits`): the key repeats
   * while it is held, and would eat into the next clip a frame at a time without anybody noticing.
   */
  nudge(delta: number): void {
    editing((s, p) => {
      const ids = effectiveSelection(p);
      if (allLocked(p) || !ids.length) return;
      const r = moveEdits(p, ids, Math.min(...ids.map((id) => p.clips[id].start)) + delta);
      if (r.edits.length) s.store.commit(r.edits);
      if (r.limited) toast(MOVE_STOPS, 'info', undefined, undefined, 'nudge');
    });
  },
  /**
   * Slip the selected clips by `delta` frames: they stay where they are and show another part of their
   * files. Plus is to the right, as with the mouse: the picture goes to the right under the clip, and
   * what comes earlier in the file comes into view. A frozen frame among them stays as it is.
   */
  slip(delta: number): void {
    editing((s, p) => {
      const ids = effectiveSelection(p);
      const told = slippedClip(p, ids);
      if (!told) {
        toast(ids.length ? whyNoSlip(p, ids)! : nothingToTrim(p, 'slip'), 'info');
        return;
      }
      const range = slipRange(p, ids);
      const d = clamp(-delta, range.min, range.max) || 0;
      if (!d) {
        const of = isCompound(told) ? 'compound clip' : 'file';
        toast(`There is no more of the ${of} on that side.`, 'info');
        return;
      }
      s.store.commit(slipClips(p, ids, d));
      glanceAtPair(endsPair(s.store.get(), ids));
      say(trimText(slipOf(told), d, p.settings, d !== -delta));
    });
  },
  /**
   * Slide the selected clips between their neighbours, by `delta` frames, plus to the right. What they
   * show stays as it is; the clip in front ends later or sooner and the one behind begins as much later
   * or sooner.
   */
  slide(delta: number): void {
    editing((s, p) => {
      const ids = effectiveSelection(p);
      if (!ids.length) {
        toast(nothingToTrim(p, 'slide'), 'info');
        return;
      }
      const range = slideRange(p, ids);
      const d = clamp(delta, range.min, range.max) || 0;
      if (!d) {
        toast('It cannot slide any further that way.', 'info');
        return;
      }
      s.store.commit(slideClips(p, ids, d));
      glanceAtPair(neighboursPair(s.store.get(), ids));
      say(trimText({ how: 'slide' }, d, p.settings, d !== delta));
    });
  },
  /**
   * Move the selection one track up (+1) or down (-1) in the timeline. Of a sync clip selected
   * with its sound the picture moves and the sound stays on its track (see `trackNudge`).
   */
  nudgeTrack(dir: 1 | -1): void {
    editing((s, p) => {
      const r = trackNudge(p, ui().selection, dir);
      if (r.refused) toast(r.refused, 'info');
      else if (r.edits.length) s.store.commit(r.edits);
    });
  },
  toggleEnabled(): void {
    editing((s, p) => {
      const clips = selectedClips(p);
      if (allLocked(p) || !clips.length) return;
      const enabled = !clips.every((c) => c.enabled);
      s.store.commit(clips.map((c) => ({ op: 'updateClip', id: c.id, patch: { enabled } }) as Edit));
    });
  },
  link(): void {
    editing((s, p) => {
      if (!allLocked(p)) s.store.commit(linkClips(p, unlocked(p, ui().selection)));
    });
  },
  unlink(): void {
    editing((s, p) => {
      if (!allLocked(p)) s.store.commit(unlinkClips(p, effectiveSelection(p)));
    });
  },
  /**
   * Ripple-trim the head (Q) or tail (W) to the playhead: of the selected clips that lie under it,
   * else of the one clip the cut there is about and its linked partners (see `trimReference`).
   */
  trimToPlayhead(edge: 'start' | 'end'): void {
    editing((s, p) => {
      const f = frame();
      const under = (id: ID): boolean => p.clips[id].start < f && f < clipEnd(p.clips[id]);
      let ids = effectiveSelection(p).filter(under);
      if (
        allLocked(
          p,
          ui().selection.filter((id) => p.clips[id] && under(id)),
        )
      )
        return;
      if (!ids.length) {
        const ref = trimReference(p, f);
        if (!ref) {
          if (!allLocked(p, Object.keys(p.clips).filter(under)))
            toast('Put the playhead inside a clip to trim it.', 'info');
          return;
        }
        ids = unlocked(p, withLinked(p, [ref.id]));
      }
      // One plan for all of them: the time they give up in common closes once, on every track.
      const r = rippleTrimToFrame(p, ids, edge, f);
      if (r.refused) {
        toast(r.refused);
        return;
      }
      if (!r.edits.length) return;
      commitEdits(s, withMarkers(p, r));
      cmd.sayCaptionsGone(p);
      // The cut the trim was made at: where the trimmed clips begin now.
      const after = s.store.get();
      if (edge === 'start') cmd.seek(Math.min(...ids.filter(under).map((id) => after.clips[id].start)));
    });
  },
  closeGapAtPlayhead(): void {
    editing((s, p) => {
      const r = closeGapAt(p, frame());
      if (r.refused) toast(r.refused);
      else if (r.edits.length) {
        commitEdits(s, withMarkers(p, r));
        cmd.sayCaptionsGone(p);
      } else toast('There is no gap under the playhead to close.', 'info');
    });
  },
  /** Close the gap under `at` on one track; the other tracks follow where they can. */
  closeGap(trackId: ID, at: number): void {
    editing((s, p) => {
      if (p.tracks[trackId]?.locked) {
        toast(LOCKED_TRACK, 'info');
        return;
      }
      const r = closeGapOn(p, trackId, at);
      if (r.refused) toast(r.refused);
      else if (r.edits.length) {
        commitEdits(s, withMarkers(p, r));
        cmd.sayCaptionsGone(p);
      }
    });
  },
  /**
   * Put picture and sound that have come apart back in sync (see `syncEdits`): the clip `clipId`, or
   * the sounds of the selection, by moving them or by slipping what they show. The other half of
   * each stays where it is.
   */
  putInSync(how: SyncHow, clipId?: ID): void {
    editing((s, p) => {
      const wanted = (clipId ? [clipId] : ui().selection).filter((id) => p.clips[id]);
      const apart = wanted.filter((id) => driftOf(p, p.clips[id]));
      if (!apart.length) {
        toast(
          wanted.length ? 'Picture and sound are in sync here.' : 'Select a clip that is out of sync first.',
          'info',
        );
        return;
      }
      // Of a pair one half goes to the other: the sound, unless only the picture is selected or free.
      const free = unlocked(p, apart);
      const sounds = free.filter((id) => p.clips[id].type === 'audio');
      const taken = new Set(sounds.map((id) => p.clips[id].linkId));
      const ids = [...sounds, ...free.filter((id) => !taken.has(p.clips[id].linkId))];
      if (!ids.length) {
        toast(LOCKED_TRACK, 'info');
        return;
      }
      const r = syncEdits(p, ids, how);
      if (r.edits.length) {
        s.store.commit(r.edits);
        cmd.sayReplaced(p, r.lost);
      }
      if (r.refused) toast(r.refused, 'info');
    });
  },
  /** Move the edge of the selection nearest the playhead by `delta` frames (see `moveEdge`). */
  trimEdge(delta: number): void {
    moveEdge(delta);
  },
  /** Take the edge of the selection nearest the playhead to the playhead. */
  extendEdit(): void {
    moveEdge('playhead');
  },
  /**
   * Set the speed of the selected clips. With ripple editing on, what follows moves by as much as
   * they grow or shrink; without, a clip stops at the next one, and when that cuts it short the
   * toast offers to make room. A clip that is on a ramp goes to that one speed with everything
   * linked to it. With linked selection on nothing is changed when what is linked to a clip is on a
   * locked track: the two would come out of step.
   */
  setSpeed(speed: number, reverse?: boolean): void {
    editing((s, p) => {
      const ids = effectiveSelection(p);
      if (!ids.some((id) => hasSpeed(p.clips[id]))) toast(lockedOr(p, SELECT_TO_RETIME, hasSpeed), 'info');
      else retimeClips(s, p, ids, { speed, reverse, linked: takesPartners() });
    });
  },
  /**
   * Put the selected clips on a ready-made speed ramp, take them off their ramp (`none`), or make
   * them ready for points to be dragged (`custom`, see `shapeChange`). A ramp is set on a clip and
   * everything linked to it, whatever the linked selection, and changes their length the way a
   * change of speed does (see `setSpeed`).
   */
  setRamp(shape: RampShape | 'none' | 'custom'): void {
    editing((s, p) => {
      const ids = effectiveSelection(p);
      const groups = rampGroups(p, ids);
      if (!groups.length) {
        toast(lockedOr(p, SELECT_TO_RAMP, hasSpeed), 'info');
        return;
      }
      const change = shapeChange(p, groups, shape, stretchesOf(p, ids));
      if (!change) toast(TOO_SHORT_TO_RAMP, 'info');
      else if (retimeClips(s, p, ids, change) && shape === 'custom') sayRampLimit(s, p, groups);
    });
  },
  /**
   * Give the first of the selected clips, with everything linked to it, these points for its ramp,
   * or no ramp (`null`). The points are seconds of the clip's media and the speed there.
   */
  setRampPoints(points: RampPoint[] | null): void {
    editing((s, p) => {
      const [group] = rampGroups(p, effectiveSelection(p));
      if (!group) toast(lockedOr(p, SELECT_TO_RAMP, hasSpeed), 'info');
      else if (points && points.length > RAMP_POINTS)
        toast(`A ramp holds at most ${RAMP_POINTS} points.`, 'info');
      else retimeClips(s, p, group, { ramps: { [rampLead(p, group)]: points } });
    });
  },
  /**
   * Add a point to the ramp of one clip: where the playhead shows it, else in the widest gap
   * between its points (see `addPointChange`). The clip is `clipId`, for a menu that was opened on
   * one, else the selected one. Of several selected clips it is the one under the playhead, and
   * with the playhead on none or on more than one of them no point is added: it would land on a
   * clip that was not asked for (see `pointGroup`). Returns the place of the new point in seconds
   * of the clip's media, or null when none was added.
   */
  addRampPoint(clipId?: ID): number | null {
    let added: number | null = null;
    editing((s, p) => {
      const at = frame();
      const asked = clipId ? [clipId] : ui().selection;
      const groups = rampGroups(p, effectiveSelection(p, asked));
      if (!groups.length) {
        toast(lockedOr(p, SELECT_TO_RAMP, hasSpeed, asked), 'info');
        return;
      }
      const group = pointGroup(p, groups, at);
      if (!group) {
        toast(ONE_TO_POINT, 'info');
        return;
      }
      const point = addPointChange(p, group, at, stretchesOf(p, group));
      if ('refused' in point) {
        toast(point.refused, 'info');
        return;
      }
      if (!retimeClips(s, p, group, point.change)) return;
      added = point.m;
      sayRampLimit(s, p, [group]);
    });
    return added;
  },
  /**
   * Let the sound of the selected clips keep its pitch at another speed, or follow the speed as a
   * tape does. Left out, `on` switches over from what the first of them does now.
   */
  setKeepPitch(on?: boolean): void {
    editing((_, p) => {
      // The sound of a compound clip plays at normal speed or not at all: it has no pitch to keep.
      const pitched = (c: Clip): boolean => c.type === 'audio' && !isCompound(c);
      const sound = rampGroups(p, effectiveSelection(p))
        .flat()
        .filter((id) => pitched(p.clips[id]));
      const none = askedOfCompounds(p) ? NO_PITCH_TO_KEEP : 'Select a sound clip to keep its pitch.';
      if (!sound.length) toast(lockedOr(p, none, pitched), 'info');
      else patchClips(sound, { keepPitch: on ?? p.clips[sound[0]].keepPitch !== true });
    });
  },
  /**
   * Offer to make room for clips that a change of speed left cut short. For a control that sets
   * the speed in steps of its own and knows, when its gesture ends, what that left short.
   */
  offerSpeedRoom(short: CutShort[], held: Stretches): void {
    const s = session();
    if (s && short.length) offerRoom(s, short, held);
  },
  /**
   * Play the selected clips backwards or forwards, each at the speed it already has. Nothing is turned
   * round when the sound of a compound clip is among them, or, with linked selection on, when what is
   * linked to one of them is on a locked track.
   */
  setReverse(reverse: boolean): void {
    editing((s, p) => {
      const ids = effectiveSelection(p);
      const refused = ids.some((id) => hasSpeed(p.clips[id]))
        ? reverseRefusal(p, ids, reverse, takesPartners())
        : lockedOr(p, SELECT_TO_RETIME, hasSpeed);
      if (refused) {
        toast(refused, 'info');
        return;
      }
      const held = stretchesOf(p, ids);
      s.store.commit(reverseEdits(p, ids, reverse));
      keepStretches(s.store.get(), held);
    });
  },
  /**
   * Give the selected clips, or `clipIds`, an exact length by moving their ends, linked partners
   * included. With ripple mode on, what follows moves along; without it a clip stops at the next one.
   */
  setDuration(frames: number, clipIds: ID[] = ui().selection): void {
    editing((s, p) => {
      if (allLocked(p, clipIds)) return;
      const groups = unlocked(p, clipIds).map((id) => [
        id,
        ...effectiveSelection(p, [id]).filter((other) => other !== id),
      ]);
      const r = durationEdits(p, groups, frames, ui().rippleMode);
      if (r.edits.length) {
        commitEdits(s, withMarkers(p, r));
        cmd.sayCaptionsGone(p);
        cmd.offerToClose(p);
      }
      if (r.refused) toast(r.refused);
      else if (r.limited) toast('Stopped at the end of the media or at the next clip.', 'info');
    });
  },
  /** Move the selected clips, or `clipIds`, together, so that the earliest of them starts at `frame`. */
  moveTo(frame: number, clipIds: ID[] = ui().selection): void {
    editing((s, p) => {
      if (allLocked(p, clipIds)) return;
      const r = moveEdits(p, effectiveSelection(p, clipIds), frame);
      if (r.edits.length) s.store.commit(r.edits);
      if (r.limited) toast(MOVE_STOPS, 'info');
    });
  },
  /**
   * Put another file from the pool behind a clip where it stands, keeping what was done to the
   * clip (see `replaceEdits`). This swaps one clip's media; `replaceMedia` swaps the file itself.
   */
  replaceClip(clipId: ID, assetId: ID, sourceIn = 0): void {
    editing((s, p) => {
      const asset = p.assets[assetId];
      if (!p.clips[clipId] || !asset) return;
      if (!unlocked(p, [clipId]).length) {
        toast(LOCKED_TRACK, 'info');
        return;
      }
      const r = replaceEdits(p, clipId, asset, sourceIn);
      if (r.refused) {
        toast(r.refused, 'info');
        return;
      }
      s.store.commit(r.edits);
      ui().select(effectiveSelection(s.store.get(), [clipId]));
      if (r.shortened) {
        // Taken from an in point, a file as long as the clip still runs out before the clip does.
        const media = sourceIn > 0 ? `What is left of “${asset.name}” after its in point` : `“${asset.name}”`;
        sayDone(s, `${media} is shorter than the clip was, so the clip now ends earlier.`, 'info');
      }
      if (assetId !== p.clips[clipId].assetId && hides(p.clips[clipId])) sayDone(s, PLACED_ON_OTHER, 'info');
    });
  },
  updateSelected(patch: Partial<Clip>, merge = false): void {
    editing((s, p) => {
      const clips = selectedClips(p);
      if (clips.length)
        s.store.commit(
          clips.map((c) => ({ op: 'updateClip', id: c.id, patch }) as Edit),
          { merge },
        );
    });
  },

  // ───────────────────────────────────────────────────── adding content ──
  addAsset(
    asset: Asset,
    opts: {
      frame?: number;
      videoTrackId?: ID | null;
      audioTrackId?: ID | null;
      sourceIn?: number;
      sourceOut?: number;
      insert?: boolean;
      /** Only the picture, or only the sound, of a video that has both. */
      only?: 'video' | 'audio';
    } = {},
  ): void {
    editing((s, p) => {
      if (asset.kind === 'lut') {
        cmd.applyLut(asset.id);
        return;
      }
      const under = opts.frame === undefined && soundAlone(asset, opts.only) && goesUnder(p);
      const added = opts.frame === undefined && !opts.insert && !soundAlone(asset, opts.only);
      const over = added && goesOver(p);
      const after = added ? endOfFilm(p, asset.kind === 'image') : null;
      const at = opts.frame ?? after ?? (under || over ? timelineStart(p) : frame());
      let room: ReturnType<typeof roomAt> | null = null;
      let { videoTrackId, audioTrackId } = opts;
      if (opts.insert) {
        const len =
          asset.kind === 'image'
            ? secondsToFrame(5, p.settings)
            : secondsToFrame((opts.sourceOut ?? asset.duration) - (opts.sourceIn ?? 0), p.settings);
        // Room is made on the track it goes to. The sound of a picture goes where there is some.
        if (soundAlone(asset, opts.only)) audioTrackId ??= insertTrack(p, 'audio');
        else videoTrackId ??= insertTrack(p, 'video');
        const onto = [videoTrackId, audioTrackId].flatMap((id) => id ?? []);
        room = roomAt(p, at, Math.max(1, len), onto);
        if (room.refused) {
          toast(room.refused, 'info');
          return;
        }
      }
      let before = room?.edits ?? [];
      if (soundAlone(asset, opts.only) && !audioTrackId) {
        const long = lengthOf(addAssetToTimeline(p, asset, { ...opts, frame: at }));
        const to = soundTrackFor(p, [[at, at + long]]);
        audioTrackId = to.trackId;
        before = to.made;
      }
      // Compute placement against the timeline as it will look once the gap is open.
      const working = before.length ? applyPreview(p, before) : p;
      const r = addAssetToTimeline(working, asset, { frame: at, ...opts, videoTrackId, audioTrackId });
      commitEdits(s, room ? withMarkers(p, room, r.edits) : [...before, ...r.edits]);
      goOnWith(r.created);
      if (under) sayUnder([asset]);
      else if (opts.frame === undefined && !liesOver(p, s.store.get(), r.created))
        cmd.seek(endOf(s.store.get(), r.created));
      // One word at a time about the first picture: the shape is a question, where it lies can be seen.
      if (cmd.offerShapeOf(p, r.created)) return;
      if (over) sayOver(1, asset.name);
      if (after !== null) sayAfter(1, asset.name);
    });
  },
  /**
   * Three-point editing: put what is marked of the file in the source monitor on the timeline, where
   * the marks there say or else at the playhead (see `threePoints`). With `insert` what is there makes
   * way, with `over` it is replaced, and with `free` it goes on a track that has room. The playhead then
   * stands after it, ready for the next piece. The monitor stays open and keeps the keys for its file, so
   * the selection is left alone: a clip the user did not select is not what Delete should go on to
   * remove. Only where the selected clip was replaced is it the new one, which stands in its place.
   */
  addFromSource(how: PlacingHow): void {
    editing((s, p) => {
      const asset = p.assets[ui().sourceAsset ?? ''];
      if (!asset) {
        toast(
          'Nothing is open in the source monitor. Double-click a file in the library to open it there.',
          'info',
        );
        return;
      }
      const { selection, sourceMarks, linkedSelection } = ui();
      const range = s.player?.getState().range ?? null;
      const src = pointsOf(asset, sourceMarks[asset.id]);
      const first = !soundAlone(asset) && beginsPicture(p, frame(), range);
      const at = first ? timelineStart(p) : frame();
      const points = threePoints(src, range, at, timelineStart(p), p.settings, how === 'insert');
      const landing = placeFromSource(p, {
        load: (sourceIn, sourceOut) => filesLoad(p, asset, [], { sourceIn, sourceOut }),
        points,
        // Room for it would be made in the music it goes over.
        how: first && how === 'insert' ? 'over' : how,
        selection,
        range,
        linked: linkedSelection,
      });
      if (landing.refused) {
        toast(landing.refused, 'info');
        return;
      }
      if (!landing.edits.length) return;
      commitEdits(s, withMarkers(p, landing));
      const after = s.store.get();
      // The marks of the timeline have done what they were set for. Laid on top, a piece is only added
      // to what they stand around, and they stay for the next one.
      if (points.marked && how !== 'free') keeperOf(s).used();
      const over = first && frame() > at ? overNotice(1, asset.name) : null;
      const text = [over, placedNotice(p, landing, points, src)].filter(Boolean).join(' ') || null;
      // The question about the shape of a first picture takes along what else there is to say of it.
      if (!cmd.offerShapeOf(p, landing.created, text)) {
        if (text) cmd.sayWithUndo(text);
        // The timeline shows it, and to whoever does not see that nothing else would tell it.
        else
          say(`On the timeline at ${formatTimecode(after.clips[landing.created[0]].start, after.settings)}`);
      }
      if (selection.some((id) => p.clips[id] && !after.clips[id])) ui().select(landing.created);
      cmd.seek(endOf(after, landing.created));
    });
  },
  /**
   * Put several files on the timeline from the playhead, as one step: the pictures one after another
   * and the sounds under them, which is what a selection in the media pool does when it is added
   * (see `placeAssets`). The playhead then stands at the end of the pictures, where the next one goes.
   */
  addAssets(assets: Asset[]): void {
    editing((s, p) => {
      const files = assets.filter((a) => a.kind !== 'lut');
      const under = files.length > 0 && files.every((a) => soundAlone(a)) && goesUnder(p);
      const pictured = files.filter((a) => !soundAlone(a));
      const over = pictured.length > 0 && goesOver(p);
      const still = pictured.length === 1 && pictured[0].kind === 'image';
      const behind = pictured.length > 0 ? endOfFilm(p, still) : null;
      const at = behind ?? (under || over ? timelineStart(p) : frame());
      const r = placeAssets(p, files, { frame: at });
      if (!r.created.length) return;
      s.store.commit(r.edits);
      cmd.selectAdded(p, r.created);
      if (under) {
        sayUnder(files);
        return;
      }
      const after = s.store.get();
      const pictures = r.created.filter((id) => after.clips[id].type !== 'audio');
      if (!liesOver(p, after, r.created)) cmd.seek(endOf(after, pictures.length ? pictures : r.created));
      if (cmd.offerShapeOf(p, r.created)) return;
      if (over) sayOver(pictured.length, pictured[0].name);
      if (behind !== null) sayAfter(pictured.length, pictured[0].name);
    });
  },
  /**
   * Select what was just added, to go on with it. Several files that have made the beginning of a
   * film are not selected: what comes next is to take one of them somewhere else, and that would
   * take all the others along. `before` is the project as it was.
   */
  selectAdded(before: Project, created: ID[]): void {
    const { clips } = session()?.store.get() ?? before;
    const files = new Set(created.map((id) => clips[id]?.linkId ?? id));
    goOnWith(files.size > 1 && !Object.keys(before.clips).length ? [] : created);
  },
  addText(text: Partial<TextProps> = {}, init: Partial<Clip> = {}): void {
    editing((s, p) => {
      const r = addGenerator(p, 'text', { frame: frame(), text: suited(p, text), init });
      s.store.commit(r.edits);
      goOnWith(r.created);
    });
  },
  /**
   * Add a title and go straight to typing it. This is what asking for a title by hand does (the T
   * key, the toolbar, the menus); `addText` only places the clip.
   */
  addTitle(text: Partial<TextProps> = {}, init: Partial<Clip> = {}): void {
    editing((s, p) => {
      const r = addGenerator(p, 'text', { frame: frame(), text: suited(p, text), init });
      s.store.commit(r.edits);
      cmd.editText(r.created[0]);
    });
  },
  /**
   * Select a title and put the keyboard into its text. A title that is on show at the playhead is
   * typed into where it stands in the picture, which holds still for it: the caret goes to `at`
   * (a point of the window), and without one all of the text is selected, so that typing replaces
   * it. A title that is not on show is typed into in the inspector's field, selected likewise.
   */
  editText(clipId: ID, at: { x: number; y: number } | null = null): void {
    editing((s, p) => {
      const clip = p.clips[clipId];
      if (!clip || clip.type !== 'text') return;
      if (p.tracks[clip.trackId]?.locked) {
        toast(LOCKED_TRACK, 'info');
        return;
      }
      // Behind the source monitor the picture is not to be seen.
      const onShow = () => !ui().sourceAsset && selectedLayers(p, frame(), [clip.id]).length > 0;
      let shown = onShow();
      if (shown && s.player?.getState().playing) {
        s.player.pause();
        shown = onShow();
      }
      ui().set({ selection: [clip.id], selectedTransition: null, workspace: 'edit' });
      // The keyboard of a phone would lie over the picture that is typed on.
      if (shown && !isPhone()) {
        ui().set({ typing: { clip: clip.id, at } });
        return;
      }
      cmd.showPanel('main');
      // The key that asked for the title is still down when the field takes the keyboard, and has
      // done its work: held, it types nothing over the text that is selected there.
      spendKeys();
      focusTextField(clip.id);
    });
  },
  addShape(shape: Partial<ShapeProps> = {}): void {
    editing((s, p) => {
      const size = shape.kind && shape.w === undefined ? shapeFor(shape.kind, frameOf(p)) : {};
      const r = addGenerator(p, 'shape', { frame: frame(), shape: { ...size, ...shape } });
      s.store.commit(r.edits);
      goOnWith(r.created);
    });
  },
  addSolid(fill = '#1f2937'): void {
    editing((s, p) => {
      const r = addGenerator(p, 'solid', { frame: frame(), shape: { fill } });
      s.store.commit(r.edits);
      goOnWith(r.created);
    });
  },
  addAdjustment(): void {
    editing((s, p) => {
      const r = addGenerator(p, 'adjustment', { frame: frame() });
      s.store.commit(r.edits);
      goOnWith(r.created);
    });
  },
  addTrack(kind: 'video' | 'audio'): void {
    editing((s, p) => s.store.commit(addTrack(p, kind).edits));
  },
  removeTrack(id: ID): void {
    editing((s, p) => s.store.commit(removeTrack(p, id)));
  },
  /** Toggle a marker at the playhead, or add one at `at` (a place picked with the pointer). */
  addMarker(at?: number): void {
    editing((s, p) => {
      // The playhead inside a compound clip is on no frame of the main timeline, where markers are.
      if (p.seq !== MAIN) {
        toast(MAIN_ONLY, 'info');
        return;
      }
      const f = at ?? frame();
      const existing = Object.values(p.markers).find((m) => m.frame === f);
      if (existing) {
        // Pressed again on the marker just set, the key is for its name, as in other editors. It took the
        // marker away once, and whoever wanted to name it had lost it. Delete is in the card.
        if (at === undefined && !s.player?.getState().playing) {
          revealFrame(f);
          ui().set({ revealMarker: existing.id });
        }
        return;
      }
      const n = Object.keys(p.markers).length;
      s.store.commit([
        {
          op: 'setMarker',
          marker: {
            id: newId(8),
            frame: f,
            name: `Marker ${n + 1}`,
            color: MARKER_COLORS[n % MARKER_COLORS.length],
            note: '',
          },
        },
      ]);
    });
  },

  /** Move the playhead to the nearest marker after (`1`) or before (`-1`) it. */
  goToMarker(dir: 1 | -1): void {
    const s = session();
    if (!s) return;
    const p = s.store.get();
    // A compound clip has no markers, and its frames are not those the markers stand on.
    if (p.seq !== MAIN) {
      toast(MARKERS_ON_MAIN, 'info');
      return;
    }
    const to = markerBeside(p, frame(), dir);
    if (to !== null) goTo(to);
    else if (!Object.keys(p.markers).length) toast(noMarkers(), 'info');
  },

  /** Switch whether a step of the playhead and dragging it are heard. */
  toggleStepSound(): void {
    const stepSound = !ui().stepSound;
    ui().set({ stepSound });
    // As below: from the palette there is no switch to look at.
    toast(`Stepping and dragging the playhead ${stepSound ? 'makes a sound' : 'is silent'}.`);
  },
  /**
   * Switch whether review comments and markers move with the shots they stand on when a ripple
   * edit moves those.
   */
  toggleMarkersFollow(): void {
    const follow = !ui().markersFollow;
    ui().set({ markersFollow: follow });
    // Run from the palette there is no switch to look at, so the command says which way it now is.
    toast(
      follow
        ? 'Markers and comments follow ripple edits.'
        : 'Markers and comments stay where they are through ripple edits.',
    );
  },

  // ────────────────────────────────────────────────────── compound clips ──
  /**
   * Put the selected clips into a compound clip, which takes their place: one clip on the timeline
   * (two when they have sound) that shows a timeline of its own with those clips on it. Clips
   * linked to the selected ones go in with them.
   */
  makeCompound(): void {
    editing((s, p) => {
      const made = makeCompound(
        p,
        ui().selection.filter((id) => p.clips[id]),
        { now: Date.now() },
      );
      if (isRefused(made)) {
        toast(made.refused, 'info');
        return;
      }
      s.store.commit(made.edits);
      ui().select(made.created);
      sayNotes(s, made.notes);
    });
  },
  /**
   * Put the clips inside a compound clip back on the timeline in its place: the selected compound
   * clip, or the one a menu names. What the compound clip has of its own (an effect, a grade, a
   * fade) cannot come out with them, so that is asked about first. Every other clip that shows
   * the same compound clip stays as it is, and so does its entry in the library.
   */
  async takeApart(clipId?: ID): Promise<void> {
    const s = session();
    if (!s) return;
    if (!mayEdit(s.getMeta())) {
      refuseEdit(s.getMeta());
      return;
    }
    const clip = compoundFor(s.store.get(), clipId);
    if (typeof clip === 'string') {
      toast(clip, 'info');
      return;
    }
    const plan = takeApart(s.store.get(), clip.id);
    if (isRefused(plan)) {
      toast(plan.refused, 'info');
      return;
    }
    if (plan.dropped.length) {
      const go = await confirm({
        title: `Take apart “${clipLabel(s.store.get(), clip)}”?`,
        message: `This compound clip has its own ${listed(plan.dropped)}. The clips inside come out without ${oneThing(plan.dropped) ? 'it' : 'them'}.`,
        confirmLabel: 'Take apart',
      });
      // The question was about that clip in the project that was open when it was asked.
      if (!go || session() !== s || !mayEdit(s.getMeta())) return;
    }
    // The project may have changed while the question stood, so the edits are worked out now.
    const p = s.store.get();
    if (!p.clips[clip.id]) return;
    const apart = takeApart(p, clip.id);
    if (isRefused(apart)) {
      toast(apart.refused, 'info');
      return;
    }
    s.store.commit(apart.edits);
    ui().select(apart.created);
    sayNotes(s, apart.notes);
  },
  /**
   * Open a compound clip: the timeline and the viewer show its inside, and every edit is made
   * there, until `backToParent`. The selected compound clip, or the one named. Looking inside
   * changes nothing, so someone who may only view can do it too.
   */
  openCompound(clipId?: ID): void {
    const s = session();
    if (!s) return;
    const p = s.store.get();
    const clip = compoundFor(p, clipId);
    if (typeof clip === 'string') {
      toast(clip, 'info');
      return;
    }
    if (clip.seqId == null || !sequenceOf(p, clip.seqId)) {
      toast(COMPOUND_MISSING, 'info');
      return;
    }
    // Going somewhere of one's own accord ends following someone else around.
    if (ui().following !== null) ui().set({ following: null });
    enterSequence(s, clip.seqId, clip.id);
  },
  /** Open a compound clip by its entry in the library, through no clip in particular. */
  openSequence(seq: ID): void {
    const s = session();
    if (!s) return;
    if (seq === MAIN) {
      cmd.backToParent(ui().seqPath.length);
      return;
    }
    if (!sequenceOf(s.store.get(), seq)) {
      toast(COMPOUND_MISSING, 'info');
      return;
    }
    if (ui().following !== null) ui().set({ following: null });
    enterSequence(s, seq);
  },
  /**
   * Go back out of the open compound clip to the timeline it was opened from, or `levels` steps
   * out at once (a breadcrumb further up the path).
   */
  backToParent(levels = 1): void {
    const s = session();
    if (!s) return;
    if (!ui().seqPath.length) {
      toast(ON_MAIN, 'info');
      return;
    }
    if (levels < 1) return;
    if (ui().following !== null) ui().set({ following: null });
    leaveSequence(s, levels);
  },
  /**
   * Give a compound clip contents of its own: a copy of what it shows, which this clip (its
   * picture and its sound) shows from then on, so that changing it changes no other clip.
   */
  makeIndependent(clipId?: ID): void {
    editing((s, p) => {
      const clip = compoundFor(p, clipId);
      if (typeof clip === 'string') {
        toast(clip, 'info');
        return;
      }
      const made = makeIndependent(p, clip.id, Date.now());
      if (isRefused(made)) {
        toast(made.refused, 'info');
        return;
      }
      s.store.commit(made.edits);
      const name = sequenceOf(s.store.get(), made.seq)?.name;
      if (name) sayDone(s, `This clip now shows its own copy, “${name}”.`);
    });
  },
  /**
   * Give a compound clip that has a picture only the sound of it, linked to the picture, so that
   * what there is to hear inside is heard: the selected one, or the one a menu names.
   */
  addCompoundSound(clipId?: ID): void {
    editing((s, p) => {
      const clip = compoundFor(p, clipId);
      if (typeof clip === 'string') {
        toast(clip, 'info');
        return;
      }
      const r = addCompoundSound(p, clip.id);
      if (isRefused(r)) {
        toast(r.refused, 'info');
        return;
      }
      s.store.commit(r.edits);
      ui().select(r.created);
      sayNotes(s, r.notes);
    });
  },
  /** Give a compound clip another name, in the library and on every clip that shows it. */
  renameSequence(seq: ID, name: string): void {
    editing((s, p) => {
      const edits = renameSequence(p, seq, name);
      if (edits.length) s.store.commit(edits);
    });
  },
  /**
   * Copy a compound clip in the library: a second one with the same contents, which nothing shows
   * yet. Returns the copy's sequence, for the library to point at, or null when none was made.
   */
  duplicateSequence(seq: ID): ID | null {
    let copy: ID | null = null;
    editing((s, p) => {
      const made = duplicateSequence(p, seq, Date.now());
      if (isRefused(made)) {
        toast(made.refused, 'info');
        return;
      }
      s.store.commit(made.edits);
      copy = made.seq;
    });
    return copy;
  },
  /**
   * Delete a compound clip from the library, with everything in it and every clip that shows it,
   * on whichever timeline, or waiting for a track after theirs was removed. While clips show it
   * that is asked about first. Whoever has it open is put back on the main timeline, this person
   * included.
   */
  async deleteSequence(seq: ID): Promise<void> {
    const s = session();
    if (!s) return;
    if (!mayEdit(s.getMeta())) {
      refuseEdit(s.getMeta());
      return;
    }
    const root = s.store.root();
    const named = seq === MAIN ? null : sequenceOf(root, seq);
    if (!named) return;
    const shown = usesOf(root, seq, s.store.hiddenClips());
    if (shown) {
      const everyone = s.getMeta().shared ? ', for everyone working on the project' : '';
      const go = await confirm({
        title: `Delete “${named.name}”?`,
        message:
          (shown === 1
            ? `1 clip shows this compound clip. It is removed with it${everyone}.`
            : `${shown} clips show this compound clip. They are removed with it${everyone}.`) +
          ' Undo brings everything back.',
        confirmLabel: 'Delete compound clip',
        danger: true,
      });
      // The question was about the project that was open when it was asked.
      if (!go || session() !== s || !mayEdit(s.getMeta())) return;
    }
    // What shows it may have changed while the question stood, so the edits are worked out now.
    const edits = deleteSequence(s.store.get(), seq);
    if (!edits.length) return;
    // A clip without a track is not in the project as it shows, and would come back empty.
    const lost = s.store.hiddenClips().filter((c) => c.seqId === seq);
    s.store.commit([...lost.map((c): Edit => ({ op: 'removeClip', id: c.id })), ...edits]);
  },
  /**
   * Delete every compound clip that nothing shows any more. The ones that are open, here or for
   * someone else in the project, and those they show, are kept: someone is working in them. So are
   * those that a clip shows which waits for a track: restoring it is offered above the timeline.
   */
  deleteUnusedSequences(): void {
    editing((s, p) => {
      const lost = shownBy(s.store.hiddenClips());
      const open = openSequences(p, ui().seqPath, s.peers.get());
      const unused = deleteUnusedSequences(p, [...open, ...lost]);
      if (!unused.count) {
        const kept = deleteUnusedSequences(p, lost).count > 0;
        toast(kept ? UNUSED_OPEN : 'No compound clip is unused.', 'info');
        return;
      }
      s.store.commit(unused.edits);
      sayDone(s, `Deleted ${count(unused.count, 'unused compound clip')}.`);
    });
  },
  /**
   * Put a compound clip from the library on the open timeline at the playhead, which then stands
   * after it, or at `at` (a place and tracks picked with the pointer).
   */
  addCompound(
    seq: ID,
    at: { frame?: number; videoTrackId?: ID | null; audioTrackId?: ID | null } = {},
  ): void {
    editing((s, p) => {
      const { frames, picture, refused } = compoundFit(p, seq);
      const after = at.frame === undefined && picture ? endOfFilm(p) : null;
      const start = at.frame ?? after ?? frame();
      // One with nothing but sound in it goes where a sound file would.
      const to = !refused && !picture && !at.audioTrackId && soundTrackFor(p, [[start, start + frames]]);
      const on = to ? applyPreview(p, to.made) : p;
      const audioTrackId = to ? to.trackId : at.audioTrackId;
      const r = addCompoundToTimeline(on, seq, { ...at, audioTrackId, frame: start });
      if (isRefused(r)) {
        toast(r.refused, 'info');
        return;
      }
      s.store.commit([...(to ? to.made : []), ...r.edits]);
      goOnWith(r.created);
      if (at.frame !== undefined || !r.created.length) return;
      cmd.seek(endOf(s.store.get(), r.created));
      if (after !== null) sayAfter(1, sequenceOf(p, seq)!.name);
    });
  },
  /** Go to where somebody else is, once. Whoever was followed until now is not followed any further. */
  visit(clientId: number): void {
    const s = session();
    const peer = s?.peers.get().find((p) => p.clientId === clientId);
    if (!s || !peer) return;
    ui().set({ following: null });
    goToPeer(s, peer);
  },
  /**
   * Follow someone: go where they are and stay with them, on whichever timeline they have open.
   * `null` stops following. A person who has left cannot be followed.
   */
  follow(clientId: number | null): void {
    const s = session();
    if (!s) return;
    if (clientId !== null && !s.peers.get().some((peer) => peer.clientId === clientId)) return;
    ui().set({ following: clientId });
  },

  // ─────────────────────────────────────────────── effects & transitions ──
  /**
   * Add an effect to `clipIds`, or else to the selection. With nothing selected that has a picture it
   * goes on the clip a look would go on (`lookTargets`), which is then selected and named.
   */
  applyEffect(type: string, clipIds?: ID[]): void {
    editing((s, p) => {
      const def = getEffectDef(type);
      if (!def) return;
      // Whoever hides something is told what still shows it, whichever way it was asked for.
      if (type === HIDE_AREA) return hideHere(clipIds?.[0]);
      const wanted = (clipIds ?? ui().selection).filter((id) => p.clips[id] && p.clips[id].type !== 'audio');
      const under = wanted.length || clipIds ? null : lookTargets(p, [], frame());
      const ids = under ? under.clips : unlocked(p, wanted);
      if (!ids.length) {
        toast(wanted.length || under?.locked ? LOCKED_TRACK : NO_CLIP_FOR_EFFECT, 'info');
        return;
      }
      const added = ids.map((id) => ({ id, effect: makeEffect(type) }));
      s.store.commit(
        added.map(
          ({ id, effect }) =>
            ({ op: 'updateClip', id, patch: { effects: [...p.clips[id].effects, effect] } }) as Edit,
        ),
      );
      if (under) ui().select(ids);
      ui().set({ revealEffects: added.map(({ effect }) => effect.id) });
      // Dropped on a clip it is seen at once, unless there is nothing to see yet.
      if (!clipIds || def.neutral) {
        const away = !clipIds && isAway(p, ids, frame());
        const named = doubtful(p, ids, !!under, away);
        sayDone(s, effectNotice(p, def, ids, ui().selection, named, away));
      }
    });
  },
  /**
   * Put a transition on one side of `clipId`. Without a clip it goes on the cuts of the selection,
   * else on the cut nearest the playhead (see `transitionTargets`), and becomes the transition
   * `Add default transition` applies from then on. Between two sounds it is a crossfade, which is
   * asked for by a type of its own and is not kept.
   */
  applyTransition(type: string, clipId?: ID, side: 'in' | 'out' = 'in'): void {
    if (type === CROSSFADE) {
      cmd.addCrossfade(clipId);
      return;
    }
    editing((s, p) => {
      const def = getTransitionDef(type);
      if (!def) return;
      if (clipId && !unlocked(p, [clipId]).length) {
        toast(LOCKED_TRACK, 'info');
        return;
      }
      const targets = clipId ? [clipId] : transitionTargets(p, ui().selection, frame());
      if (!targets.length) {
        toast('Add a clip first, then drop a transition on a cut.', 'info');
        return;
      }
      const at = clipId ? side : 'in';
      const dur = secondsToFrame(0.6, p.settings);
      s.store.commit(transitionEdits(p, targets, at, makeTransition(type, dur)));
      const now = s.store.get();
      const still = at === 'in' ? targets.filter((id) => transitionRepeats(now, now.clips[id])).length : 0;
      // One transition is selected, ready to be adjusted. Several leave their clips selected.
      if (targets.length === 1) {
        ui().set({ selectedTransition: { clipId: targets[0], side: at }, selection: [] });
        if (still) sayDone(s, `This transition repeats frames. ${MAKE_ROOM}`, 'info');
      } else {
        const said = `${def.name} added to ${count(targets.length, 'clip')}`;
        if (!still) sayDone(s, said);
        else {
          const some =
            still === targets.length
              ? 'They repeat'
              : `${still} of them ${still === 1 ? 'repeats' : 'repeat'}`;
          sayDone(s, `${said}. ${some} frames. ${MAKE_ROOM}`, 'info');
        }
      }
      ui().set({ defaultTransition: type });
    });
  },
  /**
   * Put the transition last chosen (a cross dissolve to begin with) on the selected cuts, and with
   * nothing but sounds selected a crossfade on theirs.
   */
  addDefaultTransition(): void {
    const s = session();
    if (s && meansCrossfade(s.store.get(), ui().selection, frame())) {
      cmd.addCrossfade();
      return;
    }
    const last = ui().defaultTransition;
    cmd.applyTransition(getTransitionDef(last) ? last : FIRST_TRANSITION);
  },
  /**
   * Put a LUT on the selected clips. `onto` names the clips instead, on whichever timeline they are:
   * importing the file took a while, and another timeline can have been opened since. It comes from
   * the grade of those clips, which stays bypassed if it is; the clips of the selection show the LUT
   * they were asked to.
   */
  applyLut(assetId: ID, onto?: ID | readonly ID[]): void {
    editing((s, p) => {
      const ids = typeof onto === 'string' ? [onto] : onto;
      const named = ids?.flatMap((id) => findClip(p, id)?.clip ?? []);
      if (named && !named.length) return;
      const clips = named ?? selectedClips(p).filter((c) => c.type !== 'audio');
      if (!clips.length) {
        toast('Select a clip to apply the LUT to.', 'info');
        return;
      }
      s.store.commit(
        clips.map(
          (c) =>
            ({
              op: 'updateClip',
              id: c.id,
              patch: {
                grade: {
                  ...(c.grade ?? defaultGrade()),
                  lutId: assetId,
                  ...(named ? {} : { enabled: true }),
                },
              },
            }) as Edit,
        ),
      );
    });
  },
  /**
   * Copy the attributes of the selection: the look of its first picture clip and the sound
   * settings of its first audio clip. `clipId` copies from that clip alone, for a panel that shows
   * a clip of its own.
   */
  copyAttributes(clipId?: ID): void {
    const s = session();
    if (!s) return;
    const p = s.store.get();
    const from = (clipId ? [clipId] : ui().selection).flatMap((id) => p.clips[id] ?? []);
    const attributes = copiedAttributes(from, fpsOf(p.settings));
    if (!attributes) {
      toast('Select a clip to copy its attributes.', 'info');
      return;
    }
    ui().set({ attributes });
    toast('Attributes copied', 'info');
  },
  /**
   * Paste copied attributes onto the selected clips, or onto `clipIds`: the `parts` of them that are
   * named, or else those that were chosen last (see `attributePatch`).
   */
  pasteAttributes(parts: readonly AttributePart[] = ui().pasteParts, clipIds?: ID[]): void {
    editing((s, p) => {
      const a = ui().attributes;
      if (!a) {
        toast(COPY_FIRST, 'info');
        return;
      }
      const wanted = (clipIds ?? ui().selection).filter((id) => p.clips[id]);
      const clips = unlocked(p, wanted).map((id) => p.clips[id]);
      if (!clips.length) {
        toast(wanted.length ? LOCKED_TRACK : ONTO_WHICH, 'info');
        return;
      }
      const pasted = clips.flatMap((c) => {
        const r = attributePatch(p, c, a, parts);
        return r ? [{ id: c.id, ...r }] : [];
      });
      const changed = pasted.filter((r) => r.parts.length);
      if (!changed.length) {
        if (pasted.length) toast('Nothing was pasted: the clips have all of it already.', 'info');
        else if (parts.length === 1 && parts[0] === 'text')
          toast(a.look?.text ? ONTO_TITLES : TITLE_FIRST, 'info');
        else if (clips.some((c) => attributePatch(p, c, a, ATTRIBUTE_PARTS)))
          // It is the choice that leaves nothing, and it may have been made some time ago.
          toast(`Nothing was pasted: all that is chosen is ${partsInWords(parts).toLowerCase()}.`, 'info', {
            label: 'Choose',
            run: cmd.chooseAttributes,
          });
        else toast(WRONG_KIND, 'info');
        return;
      }
      s.store.commit(changed.map(({ id, patch }): Edit => ({ op: 'updateClip', id, patch })));
      // One caption has it, and all beside it are likely to be meant as well.
      const [{ id, parts: did }] = changed;
      const beside = changed.length === 1 && did.includes('text') ? captionsBeside(p, id) : [];
      const label = `All ${beside.length} captions`;
      sayDone(
        s,
        pastedNotice(changed),
        'info',
        beside.length ? { label, run: () => cmd.pasteAttributes(parts, beside) } : undefined,
      );
    });
  },
  /** Choose which of the copied attributes to paste. The choice holds for the next time (see `pasteParts`). */
  chooseAttributes(): void {
    editing((_, p) => {
      const a = ui().attributes;
      const wanted = ui().selection.filter((id) => p.clips[id]);
      if (!a) toast(COPY_FIRST, 'info');
      else if (!wanted.length) toast(ONTO_WHICH, 'info');
      else if (!unlocked(p, wanted).length) toast(LOCKED_TRACK, 'info');
      else if (
        !partsFor(
          a,
          wanted.map((id) => p.clips[id].type),
        ).length
      )
        toast(WRONG_KIND, 'info');
      else ui().set({ dialog: 'attributes' });
    });
  },

  // ───────────────────────────────────────────────────────────────── view ──
  zoom(factor: number, anchorX?: number): void {
    ui().set(zoomView(ui(), factor, getTimelineWidth(), frame(), anchorX));
  },
  /** Show all of the timeline, and go on doing so as it changes (see `keepFitted`). */
  zoomFit(): void {
    const s = session();
    if (!s) return;
    const { start, end } = fittedSpan(s.store.get());
    ui().set({ ...fitView(start, end, getTimelineWidth()), fitted: true });
  },
  /**
   * The timeline has got longer or shorter, or the window wider: as long as the person has not
   * zoomed, all of it stays in view.
   */
  keepFitted(): void {
    const s = session();
    if (!s || !ui().fitted) return;
    const { start, end } = fittedSpan(s.store.get());
    if (!stillFits(ui(), start, end, getTimelineWidth())) cmd.zoomFit();
  },
  /** Fill the timeline with the selected clips, or with the marked range when nothing is selected. */
  zoomToSelection(): void {
    const s = session();
    if (!s) return;
    const p = s.store.get();
    const clips = ui()
      .selection.map((id) => p.clips[id])
      .filter(Boolean);
    const range = closedRange(p, s.player?.getState().range ?? null);
    if (clips.length) {
      ui().set(
        fitView(Math.min(...clips.map((c) => c.start)), Math.max(...clips.map(clipEnd)), getTimelineWidth()),
      );
    } else if (range) ui().set(fitView(range.in, range.out, getTimelineWidth()));
    else toast('Select clips or mark a range to zoom to.', 'info');
  },

  // ───────────────────────────────────────────────────────────────── files ──
  /**
   * Voiceover: the first call starts recording the microphone and plays the timeline from the
   * playhead; the second stops, and the take lands on a free audio track where it began.
   */
  async toggleVoiceover(): Promise<void> {
    const s = session();
    if (!s || recorderBusy || endingTake) return;
    if (take) {
      await endTake(take, take.recorder.stop(), null);
      return;
    }
    if (!s.canEdit) {
      refuseEdit(s.getMeta(), 'error');
      return;
    }
    let recorder: VoiceRecorder;
    recorderBusy = true;
    const { player } = s.getMeta();
    try {
      // First the device that plays: once the recording runs, the picture must not wait for it.
      await player?.wakeSound();
      recorder = await VoiceRecorder.start();
    } catch (err) {
      player?.restSound();
      const name = (err as Error)?.name;
      toast(
        name === 'NotAllowedError'
          ? 'Microphone access was blocked. Allow it for this site to record a voiceover.'
          : name === 'NotFoundError'
            ? 'No microphone was found.'
            : err instanceof Error
              ? err.message
              : 'The voiceover could not begin.',
        'error',
      );
      return;
    } finally {
      recorderBusy = false;
    }
    // The project was left while the browser asked for the microphone.
    if (session() !== s) {
      void recorder.cancel();
      return;
    }
    const start = frame();
    const begun: Take = { recorder, session: s, seq: s.store.looking(), start, left: false };
    // A capture that breaks ends the take there and then, with what there is of it by that time.
    recorder.onError = (err, blob) => {
      if (take === begun) void endTake(begun, Promise.resolve(blob), err);
    };
    take = begun;
    closeSource();
    ui().set({ recording: { startFrame: start, startedAt: performance.now() } });
    // From the end on there is nothing to talk over, and playing would begin again at the start. What
    // was woken before may sleep again by now: the browser takes its time to ask for the microphone.
    if (start < sequenceEnd(s.store.get())) player?.play(1, { atOnce: true });
    else player?.restSound();
  },

  /**
   * The project is being left: a recording in progress ends here, and goes to where it would have
   * gone. Null when there is none, and otherwise done once the project has it.
   */
  keepVoiceover(): Promise<void> | null {
    if (!take) return endingTake;
    take.left = true;
    return endTake(take, take.recorder.stop(), null);
  },

  /** Microphone peak, 0…1, while recording. */
  voiceoverLevel(): number {
    return take?.recorder.level() ?? 0;
  },

  // ──────────────────────────────────────────────────────────────── sound ──
  // What these do is in `soundCommands.ts`.
  addCrossfade: (clipId?: ID): void => sound.addCrossfade(clipId),
  removeCrossfades: (ids: readonly ID[]): void => sound.removeCrossfades(ids),
  removeTransition: (clipId: ID, side: 'in' | 'out'): boolean => sound.removeTransition(clipId, side),
  rememberCrossfade: (clipId: ID): void => sound.rememberCrossfade(clipId),
  toggleDucking: (ids?: readonly ID[]): void => sound.toggleDucking(ids),
  showDucking: (trackId: ID): void => sound.showDucking(trackId),
  setDucking: (trackId: ID, on: boolean): void => sound.setDucking(trackId, on),
  setSpeaking: (trackId: ID, speaks: boolean, owner: ID): void => sound.setSpeaking(trackId, speaks, owner),
  showTrackLine: (trackId: ID, on: boolean): void => sound.showTrackLine(trackId, on),
  toggleVolumePoint: (trackId: ID): void => sound.toggleVolumePoint(trackId),
  removeVolumePoint: (trackId: ID, t: number): void => sound.removeVolumePoint(trackId, t),
  clearVolumePoints: (trackId: ID): void => sound.clearVolumePoints(trackId),
  stepVolumePoint: (trackId: ID, dir: -1 | 1): void => sound.stepVolumePoint(trackId, dir),
  measureLoudness: (): Promise<void> => sound.measureLoudness(),
  matchLoudness: (): Promise<void> => sound.matchLoudness(),
  // And what listens to what is said, in `hearCommands.ts`.
  setClearVoice: (strength: number, ids?: readonly ID[], pieces?: boolean): void =>
    hear.setClearVoice(strength, ids, pieces),
  toggleClearVoice: (ids?: readonly ID[]): void => hear.toggleClearVoice(ids),
  removePauses: (place?: PausePlace): void => hear.removePauses(place),
  lineUp: (ids?: readonly ID[]): Promise<void> => hear.lineUp(ids),
  // Captions from a text are in `captionCommands.ts`.
  captionsFromText: (): void => captions.askForText(),
  makeCaptions: (request: CaptionRequest, guessed?: boolean): Promise<void> =>
    captions.makeCaptions(request, guessed),
  captionBegins: (id?: ID): Promise<void> => captions.captionBegins(id),
  checkCaption: (dir?: -1 | 1): void => captions.checkCaption(dir),
  tapCaptions: (id?: ID): Promise<void> => captions.tapCaptions(id),
  // What goes by the beat of the music is in `beatCommands.ts`.
  markBeats: (id?: ID): Promise<void> => beat.markTheBeats(id),
  putBeatsRight: (to: BeatChange['to'], id?: ID): void => beat.putBeatsRight(to, id),
  cutToBeat: (every: number | 'nearest', ids?: readonly ID[]): Promise<void> => beat.cutToTheBeat(every, ids),

  /**
   * Loudness normalisation: measure each selected audio clip (ITU-R BS.1770 integrated loudness of
   * the part of the source it uses) and set its gain so it plays at `target` LUFS, never letting
   * the peak past −1 dBFS.
   */
  async normalizeLoudness(target = -14): Promise<void> {
    const s = session();
    if (!s) return;
    if (!s.canEdit) {
      refuseEdit(s.getMeta(), 'error');
      return;
    }
    const p = s.store.get();
    const clips = effectiveSelection(p)
      .map((id) => p.clips[id])
      .filter((c) => c && c.type === 'audio' && c.assetId);
    if (!clips.length) {
      if (wholeSelection(p).some((id) => p.clips[id].type === 'audio' && p.clips[id].assetId))
        toast(LOCKED_TRACK, 'info');
      else toast(askedOfCompounds(p) ? NO_FILE_OF_ITS_OWN : 'Select one or more audio clips to normalise.');
      return;
    }
    const name = `Measuring ${clips.length === 1 ? 'the clip' : `${clips.length} clips`}…`;
    const edits: Edit[] = [];
    let skipped = 0;
    const measured = await work(s, name, async (signal, tell) => {
      const all = clips.reduce((sum, { duration }) => sum + duration, 0);
      let before = 0;
      for (const clip of clips) {
        const told = (part: number): void => tell((before + part * clip.duration) / all);
        // A server that does not answer is not waited for once "Stop" was pressed.
        const loud = await unlessAborted(measureClip(s, clip, p, signal, told), signal).catch(() => null);
        signal.throwIfAborted();
        before += clip.duration;
        const gain = loud ? normalizationGain(loud, target) : null;
        // A clip with a volume envelope already has a deliberate shape; leave it alone.
        if (gain === null || clip.keyframes.volume?.length) {
          skipped++;
          continue;
        }
        edits.push({
          op: 'updateClip',
          id: clip.id,
          patch: { volume: clamp(Math.round(gain * 10) / 10, -48, 24) },
        });
      }
      return true;
    });
    // It was given up, or something else is being done.
    if (!measured) return;
    // The measurement was asynchronous: only touch clips that still exist, on whichever timeline
    // they are. The person may have gone into a compound clip or out of one since.
    const now = s.store.get();
    const live = edits.filter((e) => e.op === 'updateClip' && findClip(now, e.id));
    if (live.length) s.store.commit(live);
    const done = live.length;
    if (done)
      sayDone(
        s,
        `Normalised ${done === 1 ? 'the clip' : `${done} clips`} to ${target} LUFS${skipped ? ` (${skipped} skipped)` : ''}.`,
      );
    else toast('Nothing to normalise: the selection is silent, offline, or has a volume envelope.');
  },

  /** Make preview proxies for every large video that has none. */
  createProxies(): void {
    const s = session();
    if (!s) return;
    const n = s.createProxies();
    if (n) {
      toast(
        `Making ${n === 1 ? 'a proxy' : `${n} proxies`} in the background. Exports always use the originals.`,
      );
      if (!s.getMeta().proxies) s.setProxies(true);
    } else toast('Nothing to do: no large videos without a proxy.');
  },

  toggleProxies(): void {
    const s = session();
    if (!s) return;
    s.setProxies(!s.getMeta().proxies);
    toast(
      s.getMeta().proxies ? 'Previewing from proxies where they exist.' : 'Previewing from original media.',
    );
  },

  /** Pick a file to stand in for an asset: relink offline media or drop in a new version. */
  async replaceMedia(assetId: string): Promise<void> {
    const s = session();
    const asset = s?.store.get().assets[assetId];
    if (!s || !asset) return;
    const accept =
      asset.kind === 'video'
        ? 'video/*,.mkv,.mov,.ts'
        : asset.kind === 'audio'
          ? 'audio/*'
          : asset.kind === 'image'
            ? 'image/*'
            : '.cube';
    const [file] = await pickFiles(accept, false);
    if (file) await s.replaceAsset(assetId, file);
  },

  async importMedia(): Promise<void> {
    const s = session();
    if (!s) return;
    const files = await pickFiles(MEDIA_ACCEPT, true);
    if (files.length) await cmd.importFiles(files);
  },
  /**
   * Take files into the project. With `spot`, where they were dropped on the timeline, they are
   * laid down there as well, in the same undo step.
   */
  async importFiles(files: File[], spot?: Spot): Promise<Asset[]> {
    const s = session();
    if (!s) return [];
    // Said once of all of them, whatever they are: captions and media are taken in by two ways.
    if (!mayEdit(s.getMeta())) {
      refuseEdit(s.getMeta(), 'error');
      return [];
    }
    const subs = files.filter((f) => /\.(srt|vtt)$/i.test(f.name));
    const media = files.filter((f) => !/\.(srt|vtt)$/i.test(f.name));
    // All that comes of the files is one step to undo, whatever else is done while they are read.
    const step = s.store.openStep();
    const refused: Refused[] = [];
    for (const f of subs) {
      const text = await f.arrayBuffer().then(
        (bytes) => decodeSubtitles(new Uint8Array(bytes), navigator.language),
        () => null,
      );
      if (session() !== s || s.store.takenBack(step)) return [];
      if (text !== null && parseSubtitles(text).length) cmd.importSubtitles(text, step);
      else refused.push({ file: f.name, kind: text === null ? 'unread' : 'captions', format: null });
    }
    if (!media.length && !refused.length) return [];
    const assets = await s.importFiles(media, { step, beside: { total: subs.length, refused } });
    // The project was left meanwhile: what it got is not for the page that is open now.
    if (session() !== s) return assets;
    revealImported(assets);
    const placed = spot ? layDown(s, assets, spot, step) : 0;
    // Where there was something to say of a file, the message about that says how many came in.
    const told = importReports.hasToldOf(step);
    // Other steps can have been made while the files were read: this is about the one of the import.
    const here = (end: () => void) =>
      s.store.subscribeUndo(() => {
        if (s.store.takenBack(step)) end();
      });
    if (placed && (told || placed === assets.length)) {
      sayDone(s, placed > 1 ? `Added ${placed} files to the timeline` : 'Added to the timeline');
    } else if (assets.length && !told) {
      const text = `Imported ${assets.length} file${assets.length > 1 ? 's' : ''}`;
      toast(text, 'success', undefined, undefined, undefined, here);
    }
    // Footage beyond 1080p is where proxies start to pay off: offer, never impose.
    if (assets.some((a) => s.canProxy(a) && Math.min(a.width, a.height) > 1100)) {
      toast('Large footage imported. Proxies make it lighter to edit.', 'info', {
        label: 'Create proxies',
        run: () => cmd.createProxies(),
        watch: here,
      });
    }
    return assets;
  },
  /** Fetch the bundled sample media and assemble a short demo edit from it. */
  async loadSample(): Promise<void> {
    const s = session();
    if (!s) return;
    if (!mayEdit(s.getMeta())) {
      refuseEdit(s.getMeta());
      return;
    }
    const names = ['dusk.mp4', 'fractal.mp4', 'aurora.mp4', 'pulse.ogg'];
    let files: File[];
    try {
      files = await Promise.all(
        names.map(async (name) => {
          const res = await fetch(`${import.meta.env.BASE_URL}samples/${name}`);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const blob = await res.blob();
          return new File([blob], name, { type: name.endsWith('.ogg') ? 'audio/ogg' : 'video/mp4' });
        }),
      );
    } catch {
      toast('Could not load the sample media.', 'error');
      return;
    }
    const assets = await s.importFiles(files);
    revealImported(assets);
    const by = (n: string) => assets.find((a) => a.name === n);
    const [a, b, c, music] = [by('dusk.mp4'), by('fractal.mp4'), by('aurora.mp4'), by('pulse.ogg')];
    if (!a || !b || !c) return;
    // The sample edit is a programme: it is put together on the main timeline, when that is empty,
    // whichever timeline is open.
    let p = s.store.root();
    if (sequenceEnd(p) > 0) {
      sayDone(s, 'Sample files added to the library');
      return;
    }
    leaveSequence(s, ui().seqPath.length);
    const fps = p.settings.fpsNum / p.settings.fpsDen;
    const { video, audio } = tracksOf(p);
    const edits: Edit[] = [];
    const place = (
      asset: Asset,
      start: number,
      track: ID | undefined,
      extra: Partial<AddAssetOptions> = {},
    ) => {
      const r = addAssetToTimeline(p, asset, {
        frame: start,
        videoTrackId: track,
        audioTrackId: audio[0]?.id,
        ...extra,
      });
      edits.push(...r.edits);
      p = applyPreview(p, r.edits);
      return r.created;
    };
    const len = Math.round(4 * fps);
    const [ca] = place(a, 0, video[0]?.id, { sourceOut: 4 });
    // Both have something before the cut, so that the transitions into them have frames to show.
    const [cb] = place(b, len, video[0]?.id, { sourceIn: 1, sourceOut: 5 });
    const [cc] = place(c, len * 2, video[0]?.id, { sourceIn: 1, sourceOut: 5 });
    if (music) place(music, 0, undefined, { sourceOut: 12 });
    const dur = Math.round(0.8 * fps);
    edits.push(
      { op: 'updateClip', id: cb, patch: { transIn: makeTransition('crossZoom', dur) } },
      {
        op: 'updateClip',
        id: cc,
        patch: { transIn: makeTransition('lumaFade', dur), transOut: makeTransition('dipToBlack', dur) },
      },
      {
        op: 'updateClip',
        id: ca,
        patch: {
          transIn: makeTransition('dipToBlack', Math.round(0.5 * fps)),
          effects: [makeEffect('filmGrain')],
        },
      },
    );
    p = applyPreview(p, edits.slice(-3));
    const musicClip = Object.values(p.clips).find((x) => x.type === 'audio');
    if (musicClip)
      edits.push({
        op: 'updateClip',
        id: musicClip.id,
        patch: { fadeIn: Math.round(0.5 * fps), fadeOut: Math.round(1.5 * fps), volume: -4 },
      });
    // Its letters are measured by the height of the film, and an upright one has less room across for them.
    const wide = p.settings.width / p.settings.height;
    const title = addGenerator(p, 'text', {
      frame: Math.round(0.6 * fps),
      duration: Math.round(3 * fps),
      trackId: video[1]?.id,
      text: {
        ...DEFAULT_TEXT,
        content: 'Edit in tandem',
        size: 0.13 * Math.min(1, 0.8 * wide),
        weight: 800,
        letterSpacing: -0.02,
        animIn: { type: 'slideUp', duration: Math.round(0.5 * fps) },
        animOut: { type: 'fade', duration: Math.round(0.4 * fps) },
        shadow: { ...DEFAULT_TEXT.shadow, enabled: true },
      },
    });
    edits.push(...title.edits);
    edits.push({
      op: 'setMarker',
      marker: { id: newId(8), frame: len, name: 'First cut', color: MARKER_COLORS[0], note: '' },
    });
    s.store.commit(edits);
    cmd.seek(Math.round(1.5 * fps));
    cmd.zoomFit();
    sayDone(s, isPhone() ? 'Sample project loaded' : 'Sample project loaded — press Space to play');
  },
  /**
   * Captions from a subtitle file, as titles on a track of their own. They are the programme's, and
   * their times are its times: they go onto the main timeline, whichever timeline is open, which is
   * also where exporting captions takes them from. `step` is that of the import they come with.
   */
  importSubtitles(text: string, step?: OpenStep): void {
    editing((s) => {
      const p = s.store.root();
      const inside = s.store.get().seq !== MAIN;
      const cues = parseSubtitles(text);
      if (!cues.length) return;
      // Captions get a track of their own on top, and one more for each that is shown beside another.
      const shape = frameOf(p);
      const edits: Edit[] = [];
      const lanes: Clip[][] = [];
      const tracks: ID[] = [];
      let working = p;
      for (const cue of placeCues(cues, p.settings)) {
        if (!lanes[cue.lane]) {
          const t = addTrack(working, 'video');
          const name = cue.lane ? `${CAPTION_TRACK} ${cue.lane + 1}` : CAPTION_TRACK;
          const made: Edit[] = [...t.edits, { op: 'updateTrack', id: t.trackId, patch: { name } }];
          edits.push(...made);
          working = applyPreview(working, made);
          lanes[cue.lane] = [];
          tracks.push(t.trackId);
        }
        lanes[cue.lane].push(
          makeClip('text', tracks[cue.lane], {
            name: Array.from(cue.text.replace(/\n/g, ' ')).slice(0, 40).join(''),
            start: cue.start,
            duration: cue.end - cue.start,
            fit: 'none',
            y: captionEdge(shape),
            text: {
              ...DEFAULT_TEXT,
              content: cue.text,
              size: 0.05 * letterShare(shape),
              weight: 600,
              boxWidth: 0.8,
              bg: { ...DEFAULT_TEXT.bg, enabled: true },
              // They stand on one edge: a second line goes up from it, and not out of the frame.
              grow: 'up',
            },
          }),
        );
      }
      for (const clip of stackCaptions(lanes, shape)) edits.push({ op: 'addClip', clip });
      s.store.commit(edits, { into: step, last: true });
      sayDone(s, `Added ${count(cues.length, 'caption')}${inside ? ' to the main timeline' : ''}`);
    });
  },
  /** A CMX 3600 edit decision list of the cut, for conforming in another editor. */
  exportEdl(): void {
    const s = session();
    if (!s) return;
    // The cut is the main timeline's, whichever timeline is open. A compound clip on it has no
    // file to list, and the person is told how many were left out.
    const p = s.store.root();
    const edl = toEdl(p);
    const leftOut = edlNotice(p);
    if (!/^\d{3} /m.test(edl)) {
      toast(said('There are no media clips to list.', leftOut), 'info');
      return;
    }
    downloadBlob(new Blob([edl], { type: 'text/plain' }), `${safeName(p.settings.name)}.edl`);
    toast(
      said(
        'EDL exported: cuts, source ranges and speed changes. A speed ramp is written at its average speed. Effects and titles are not part of an EDL.',
        leftOut,
      ),
    );
  },

  /**
   * Write captions as an .srt file: the selected text clips, else what is on the caption tracks,
   * so that titles and lower thirds do not come out as subtitles (see `captionClips`). `trackId`
   * exports one track, whatever it is called.
   *
   * Subtitles are those of the main timeline, whichever timeline is open: a selection inside a
   * compound clip names nothing there. A track inside one, asked for by its own menu, is refused:
   * the file would hold the captions of other tracks. Titles inside compound clips are left out,
   * and the person is told how many.
   */
  exportSubtitles(trackId?: ID): void {
    const s = session();
    if (!s) return;
    const p = s.store.root();
    if (trackId !== undefined && !p.tracks[trackId] && s.store.get().tracks[trackId]) {
      toast(CAPTIONS_ON_MAIN, 'info');
      return;
    }
    const leftOut = srtNotice(p);
    const { clips, from, tracks } = captionClips(p, ui().selection, trackId);
    const where = tracks.length === 1 ? calledTrack(p, tracks[0]) : `${tracks.length} caption tracks`;
    if (!clips.length) {
      toast(
        said(
          from === 'everything'
            ? 'There are no titles to export.'
            : `There is no text on ${where} to export.`,
          leftOut,
        ),
        'info',
      );
      return;
    }
    const cues = clips.map((c) => ({
      start: framesToSeconds(c.start, p.settings),
      end: framesToSeconds(clipEnd(c), p.settings),
      text: c.text!.content,
    }));
    downloadBlob(
      new Blob([toSrt(cues)], { type: 'application/x-subrip' }),
      `${safeName(p.settings.name)}.srt`,
    );
    const several = tracks.length > 1 ? ' Hide a caption track to leave it out.' : '';
    toast(
      said(
        from === 'selection'
          ? `Exported ${count(cues.length, 'selected caption')}.`
          : from === 'everything'
            ? `Exported all ${count(cues.length, 'title')}. To export captions alone, select them or keep them on a track named “${CAPTION_TRACK}”.`
            : `Exported ${count(cues.length, 'caption')} from ${where}.${several}`,
        leftOut,
      ),
      from === 'everything' ? 'info' : 'success',
    );
  },
  /** Save the open project as a file, or `project`, a state of it from before, as `name`. */
  saveProjectFile(project?: Project, name?: string): void {
    // All of the project, from its main timeline, whichever timeline is open.
    const p = project ?? session()?.store.root();
    if (!p) return;
    downloadBlob(
      new Blob([serializeProject(p)], { type: 'application/json' }),
      `${safeName(name ?? p.settings.name)}.tandem`,
    );
  },
  /**
   * Open a project file as a project of its own. The open project is left alone: a file can come
   * from anywhere, and loading it over a shared timeline would replace that for everyone in it.
   */
  async openProjectFile(): Promise<void> {
    const parsed = await pickProjectFile();
    if (!parsed) return;
    const from = session();
    try {
      // What the file says about uploads was true of the project it was saved from, not of this one.
      const id = await createProject(
        parsed.settings,
        withUploads(parsed, () => false),
      );
      const ids = Object.keys(parsed.assets);
      // Media of the open project that the file also uses comes along, so a file saved from this
      // project opens with its footage instead of everything offline.
      const local = from ? ids.filter((a) => from.media.get(a).local) : [];
      let missed = 0;
      if (from && local.length) {
        toast(`Copying ${count(local.length, 'media file')} into the new project…`);
        missed = await copyProjectMedia(from.id, id, local);
      }
      navigate(id);
      if (missed) {
        toast(`Opened “${parsed.settings.name}” as a new project, but ${notCopied(missed)}`, 'error');
        return;
      }
      toast(
        local.length === ids.length
          ? `Opened “${parsed.settings.name}” as a new project.`
          : `Opened “${parsed.settings.name}” as a new project. Media that is not on this device shows as offline until it is relinked.`,
        'success',
      );
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not open the project file', 'error');
    }
  },
  /** Load a project file over the open project, after spelling out what that removes. */
  async replaceWithProjectFile(): Promise<void> {
    const s = session();
    if (!s) return;
    if (!s.canEdit) {
      refuseEdit(s.getMeta());
      return;
    }
    const parsed = await pickProjectFile();
    if (!parsed) return;
    const open = s.store.root();
    const { clips, tracks } = contentsOf(open);
    const contents = [
      count(clips, 'clip'),
      count(tracks, 'track'),
      count(Object.keys(open.assets).length, 'media file'),
    ];
    const everyone = s.getMeta().shared ? ' for everyone working on it' : '';
    const go = await confirm({
      title: `Replace “${open.settings.name}” with “${parsed.settings.name}”?`,
      message:
        `Everything in the open project is removed${everyone}: ${contents[0]}, ${contents[1]} and ${contents[2]}. ` +
        'Undo brings it back only until the project is closed or reloaded. After that, media that is ' +
        'not part of the new project is deleted from this device as well.',
      confirmLabel: 'Replace project',
      danger: true,
    });
    // The question was about the project that was open when it was asked.
    if (!go || session() !== s) return;
    editing((s) => {
      // Another project takes the place of this one, and opens on its main timeline as any does:
      // the compound clip that was open here is not one of its own.
      leaveSequence(s, ui().seqPath.length);
      // What the file says about uploads was true of the project it was saved from. The session
      // keeps what the server holds of this one.
      s.replaceProject(withUploads(parsed, () => false));
      ui().clearSelection();
      toast(
        `Replaced with “${parsed.settings.name}”. Media that is not on ${placesOfFiles(s.serverName)} shows as offline.`,
        'success',
      );
    });
  },
  async captureStill(): Promise<void> {
    const s = session();
    if (!s) return;
    try {
      const p = s.store.get();
      // The playhead can move on while the picture is made, and the file is named for its frame.
      const at = frame();
      const resolver = s.exportResolver();
      const blob = await renderStill(p, resolver, pictureFrame(p, at), (w) => toast(w.message));
      downloadBlob(blob, `${safeName(p.settings.name)}-frame-${at}.png`);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not capture the frame', 'error');
    }
  },
  renameProject(name: string): void {
    editing((s) => s.store.commit([{ op: 'settings', patch: { name: name.trim() || 'Untitled project' } }]));
  },
};

function defaultGrade() {
  return structuredClone(DEFAULT_GRADE);
}

export { displayTracks };
