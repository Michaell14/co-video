/**
 * The beats of a song, and cutting to them: what a screen calls for it.
 *
 * `markBeats` listens to the file of a clip, which takes a second or two for a song, says how far it is and
 * can be given up at any moment. What it finds is written into the project with the file, so everybody has the
 * same beats from then on. `changeBeats` puts them right without listening again. `cutToBeat` moves the
 * cuts of the selected clips onto them, in one step.
 *
 * How beats are found is in packages/engine (`audio/beats.ts`), what cutting to them does to the clips in
 * packages/core (`planToBeat`). To draw them, and to have cuts snap to them, there is `clipBeats` there.
 */
import {
  audibleTracks,
  barsFrom,
  beatsInBar,
  clipBeats,
  clipEnd,
  doubleBeats,
  fpsOf,
  halfBeats,
  mediaAt,
  planToBeat,
  songsUnder,
  takenForVoice,
  tempoOf,
  type Asset,
  type BeatRequest,
  type Beats,
  type Clip,
  type ID,
  type Project,
  type ReviewStore,
} from '@tandem/core';
import { findBeats, type MediaLibrary } from '@tandem/engine';
import { mayEdit, refusalNotice } from './access';
import { captionsGone } from './captionRipple';
import { isCaptionTrack } from './edits';
import { commitEdits, withMarkers } from './follow';
import { unheardSaid, type FileHost } from './unheard';

/** What is needed of the open project. A `Session` is one. */
export interface BeatHost extends FileHost {
  review: ReviewStore;
  player?: Parameters<typeof commitEdits>[0]['player'];
  thumbs: { library: MediaLibrary };
}

export interface MarkBeatsOptions {
  /** Told from 0 to 1 how far it is. */
  onProgress?: (part: number) => void;
  /** Aborting it ends the call with its reason, and nothing has been changed. */
  signal?: AbortSignal;
}

/** What came of it, for whoever asked. */
export interface BeatsDone {
  /** Something has been changed, and the last step to be undone takes it back. */
  done: boolean;
  /** What to say, in full sentences: what was done and what was not, or why nothing was. */
  said: string;
}

const not = (said: string): BeatsDone => ({ done: false, said });

/** The file with sound of a clip. */
function fileOf(p: Project, clipId: ID): Asset | null {
  const c: Clip | undefined = p.clips[clipId];
  const file = c?.assetId ? p.assets[c.assetId] : undefined;
  return file?.hasAudio && !c.freeze ? file : null;
}

/** The beats of the file of a clip, or null while nobody has had them marked. */
export const beatsOfFile = (s: BeatHost, clipId: ID): Beats | null =>
  fileOf(s.store.get(), clipId)?.beats ?? null;

/** How fast a song goes, as it is told beside its beats. */
export const tempo = (beats: Beats): string => {
  const { bpm, steady } = tempoOf(beats);
  return steady ? `${Math.round(bpm)} beats a minute` : `about ${Math.round(bpm)} beats a minute, not steady`;
};

/**
 * What was found in the files of a session, by their ids. A step that is undone, or beats that are taken
 * away and wanted again, need nobody to listen a second time.
 */
const foundIn = new WeakMap<MediaLibrary, Map<ID, Beats>>();

/** Listen to the file of a clip and mark its beats, as one step to undo. */
export async function markBeats(s: BeatHost, clipId: ID, options: MarkBeatsOptions = {}): Promise<BeatsDone> {
  const meta = s.getMeta();
  if (!mayEdit(meta)) return not(refusalNotice(meta));
  const file = fileOf(s.store.get(), clipId);
  if (!file) return not('Select a clip with music.');
  if (file.beats) return not(`The beats are marked already: ${tempo(file.beats)}.`);
  const { library } = s.thumbs;
  const known = foundIn.get(library) ?? new Map<ID, Beats>();
  foundIn.set(library, known);
  const last = known.get(file.id);
  const found = last ? { beats: last } : await findBeats(library, file.id, options);
  options.signal?.throwIfAborted();
  if (!found.beats) {
    if (found.why === 'missing' || found.why === 'unreadable')
      return not(
        unheardSaid(s, file.id, found.why === 'missing' ? 'away' : 'unreadable', {
          lacks: 'its beats are not known',
          comes: 'Try again when the file is here.',
        }),
      );
    if (found.why === 'silent') return not(`The sound of “${file.name}” cannot be played here.`);
    return not(`No steady beat was found in “${file.name}”.`);
  }
  known.set(file.id, found.beats);
  // Somebody else can have been quicker, or have taken the file or the right to edit away in the meantime.
  const now = s.getMeta();
  if (!mayEdit(now)) return not(refusalNotice(now));
  const there = s.store.get().assets[file.id];
  if (!there) return not(`“${file.name}” is no longer in the project.`);
  if (there.beats) return not(`The beats are marked already: ${tempo(there.beats)}.`);
  return write(s, there, found.beats, `Marked ${found.beats.at.length} beats: ${tempo(found.beats)}.`);
}

function write(s: BeatHost, file: Asset, beats: Beats, said: string): BeatsDone {
  const before = s.store.get();
  commitEdits(s, [{ op: 'updateAsset', id: file.id, patch: { beats } }]);
  return s.store.get() === before ? not('The beats could not be changed.') : { done: true, said };
}

/**
 * What can be put right by hand. `half` is every second beat, `other` the ones between those, `double` one
 * more between every two. `bar` has a bar begin on the beat nearest to a frame of the timeline, `none`
 * takes all of them away.
 */
export type BeatChange =
  { to: 'half' | 'other' | 'double' | 'none' } | { to: 'bar'; frame: number; inBar?: number };

/** Put the beats of the file of a clip right, as one step to undo. No clip is moved by it. */
export function changeBeats(s: BeatHost, clipId: ID, change: BeatChange): BeatsDone {
  const meta = s.getMeta();
  if (!mayEdit(meta)) return not(refusalNotice(meta));
  const p = s.store.get();
  const file = fileOf(p, clipId);
  if (!file?.beats) return not('Mark the beats of the song first.');
  const { beats } = file;
  switch (change.to) {
    case 'none':
      return write(s, file, { at: [], ones: [] }, 'Removed the beat marks.');
    case 'double': {
      const twice = doubleBeats(beats);
      if (twice.at.length === beats.at.length) return not('The beats cannot be closer together.');
      return write(s, file, twice, `Twice as many beats: ${tempo(twice)}.`);
    }
    case 'half': {
      const half = halfBeats(beats);
      if (half.at.length < 2) return not('There are too few beats to leave any out.');
      return write(s, file, half, `Half as many beats: ${tempo(half)}.`);
    }
    case 'other': {
      // The beats between these are the ones in the middle: every second of twice as many.
      const other = halfBeats(doubleBeats(beats), true);
      if (other.at.length < 2) return not('There are too few beats to move them.');
      return write(s, file, other, 'Moved the beats by half a beat.');
    }
    case 'bar': {
      const c = p.clips[clipId];
      const u = c.reverse ? clipEnd(c) - change.frame : change.frame - c.start;
      return write(s, file, barsFrom(beats, 1000 * mediaAt(c, u, p), change.inBar), 'A bar begins here now.');
    }
  }
}

/**
 * The song whose beats are cut to for these clips: null where none under them has its beats marked. A
 * screen can then offer to mark those of `songToMark`.
 */
export function songUnder(s: BeatHost, clips: readonly ID[]): Clip | null {
  const p = s.store.get();
  const span = spanOf(p, clips);
  return span && (songsUnder(p, ...span)[0] ?? null);
}

function spanOf(p: Project, ids: readonly ID[]): [number, number] | null {
  const clips = ids.map((id) => p.clips[id]).filter((c) => !!c && c.type !== 'audio');
  return clips.length ? [Math.min(...clips.map((c) => c.start)), Math.max(...clips.map(clipEnd))] : null;
}

/** The clip under these ones that is most likely their music: sound that is no voice and lies under most of them. */
export function songToMark(s: BeatHost, clips: readonly ID[]): Clip | null {
  const p = s.store.get();
  const span = spanOf(p, clips);
  if (!span) return null;
  const heard = audibleTracks(p);
  const shared = (c: Clip): number => Math.min(span[1], clipEnd(c)) - Math.max(span[0], c.start);
  const sounds = songsOf(p).filter((c) => c.enabled && heard.has(c.trackId) && shared(c) > 0);
  return sounds.reduce<Clip | null>((best, c) => (!best || shared(c) > shared(best) ? c : best), null);
}

const songsOf = (p: Project): Clip[] => Object.values(p.clips).filter((c) => mayBeMusic(p, c));

/** Whether a clip has a file with sound, and nothing says that somebody speaks in it. */
export const mayBeMusic = (p: Project, c: Clip): boolean =>
  c.type === 'audio' && !!fileOf(p, c.id) && !takenForVoice(p, c) && !p.tracks[c.trackId]?.speech;

/** Whether what is done with beats is offered for a clip: it can be music, or its beats were found all the same. */
export const isSong = (p: Project, c: Clip): boolean =>
  c.type === 'audio' && (!!fileOf(p, c.id)?.beats || mayBeMusic(p, c));

/** The music of the whole timeline, for somebody who has selected nothing: the longest there is. */
export const theMusic = (p: Project): Clip | null =>
  songsOf(p).reduce<Clip | null>((best, c) => (!best || c.duration > best.duration ? c : best), null);

const some = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** Cut the clips to the beat, as one step to undo, or with `merge` as a part of the one before it. */
export function cutToBeat(s: BeatHost, request: BeatRequest, { merge = false } = {}): BeatsDone {
  const meta = s.getMeta();
  if (!mayEdit(meta)) return not(refusalNotice(meta));
  const p = s.store.get();
  const captions = new Set(
    Object.values(p.tracks)
      .filter(isCaptionTrack)
      .map((t) => t.id),
  );
  const plan = planToBeat(p, request, captions);
  if (plan.refused) return not(plan.refused);
  const { cut, early, left } = plan;
  if (!plan.edits.length)
    return not(
      left.length && !cut.length
        ? 'There is no beat near the ends of these clips.'
        : 'These clips end on the beat already.',
    );
  commitEdits(s, withMarkers(p, plan), { merge });
  const after = s.store.get();
  if (after === p) return not('The clips could not be cut to the beat.');
  const said = [`Cut ${some(cut.length + early.length, 'clip', 'clips')} to the beat.`];
  if (early.length)
    said.push(
      early.length === 1
        ? '1 has too little left in its file and ends on an earlier beat.'
        : `${early.length} have too little left in their files and end on an earlier beat.`,
    );
  if (left.length)
    said.push(
      `${some(left.length, 'clip is', 'clips are')} as long as before: no beat is near enough, or the file has no more.`,
    );
  const gone = captionsGone(p, after).length;
  if (gone) said.push(`${some(gone, 'caption', 'captions')} went with what was cut off.`);
  return { done: true, said: said.join(' ') };
}

/** The beats along the timeline of all songs that lie there, for the lines on them and for snapping. */
export const beatFrames = (p: Project): number[] =>
  [...new Set(Object.values(p.clips).flatMap((c) => clipBeats(p, c).map((b) => b.frame)))].sort(
    (a, b) => a - b,
  );

/**
 * How many beats the clips can be made to last: one, two where a bar is even, a bar and two of them. Where the
 * bars are not known, or there is no song yet, a bar has four.
 */
export function beatChoices(p: Project, song: Clip | null): number[] {
  const beats = song?.assetId ? p.assets[song.assetId]?.beats : undefined;
  const bar = beats ? beatsInBar(beats) : 4;
  return [...new Set(bar % 2 ? [1, bar, 2 * bar] : [1, 2, bar, 2 * bar])];
}

/** Seconds from one cut to the next when clips last so many beats of this song: for the label of a choice. */
export function lastsFor(p: Project, song: Clip, every: number): number {
  const frames = clipBeats(p, song).map((b) => b.frame);
  if (frames.length < 2) return 0;
  return (every * (frames[frames.length - 1] - frames[0])) / (frames.length - 1) / fpsOf(p.settings);
}
