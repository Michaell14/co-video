/**
 * Captions from a text that somebody has pasted, laid under the voice: what a screen calls for it.
 *
 * `hearCaptions` has the voice listened to, which takes a while the first time, says how far it is and can
 * be given up. `captionsFromText` then makes the captions on a track of their own, in one step. Nobody
 * recognises the words, so they are lined up roughly: `moveCaption` puts one where it belongs and shares
 * out what follows anew, and `tapAlong` does the same for somebody who presses a key at the beginning of each.
 *
 * How a text becomes lines and gets its times is in packages/core (`captionText.ts`, `lineUp.ts`).
 */
import {
  DEFAULT_TEXT,
  addTrack,
  applyEdits,
  captionsFor,
  clipEnd,
  clipsOnTrack,
  fpsOf,
  makeClip,
  moveWords,
  parseSubtitles,
  saidWords,
  separateClips,
  shareOut,
  soundTracks,
  speechGuess,
  talkFiles,
  talkOn,
  tappedAt,
  trackLabel,
  type CaptionLine,
  type CaptionShape,
  type Clip,
  type Edit,
  type ID,
  type KnownSpeech,
  type OpenStep,
  type Project,
  type ProjectStore,
  type Span,
  type WordHearing,
} from '@tandem/core';
import { captionEdge, letterShare, type FrameShape } from '@tandem/engine';
import { listed } from '../ui/listed';
import { mayEdit, refusalNotice, type Editing } from './access';
import { CAPTION_TRACK } from './edits';
import { hearPauses, type HearOptions, type PauseHost } from './pauses';
import { frameOf } from './shape';

/** What is needed of the open project. A `Session` is one. */
export interface TextCaptionHost {
  store: ProjectStore;
  getMeta(): Editing;
  speech: PauseHost['speech'] & WordHearing & KnownSpeech;
}

export interface CaptionRequest {
  /** What is said, as somebody has pasted it. */
  text: string;
  /** The tracks on which it is said: see `voiceTracks`. */
  tracks: readonly ID[];
  /** The frames of the timeline in which it is said, where it is not all that is said on them. */
  from?: number;
  to?: number;
}

/** What came of it, for whoever asked. */
export interface CaptionsDone {
  /** Something has been changed, and the last step to be undone takes it back. */
  done: boolean;
  /** What to say, in full sentences: what was done and what was not, or why nothing was. */
  said: string;
  /** The captions that were made or have got another time, in order. */
  clips: ID[];
  /** Those of them that are most likely more than a second off, to be looked at first. */
  unsure: ID[];
}

const not = (said: string): CaptionsDone => ({ done: false, said, clips: [], unsure: [] });
const some = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** How likely a caption has to be in its place (`CaptionLine.sure`) for nobody to be sent there. */
const SURE = 0.5;

/** The tracks with sound, to choose the voice from. `likely` is where somebody most likely speaks. */
export function voiceTracks(s: TextCaptionHost): { id: ID; name: string; likely: boolean }[] {
  const p = s.store.get();
  const guess = speechGuess(p, '', s.speech);
  return soundTracks(p).map((t) => ({
    id: t.id,
    name: t.name || trackLabel(p, t),
    likely: guess.includes(t.id),
  }));
}

/** Listen to the voice on the tracks. Resolves at once where it is known already. */
export const hearCaptions = (
  s: TextCaptionHost,
  { tracks }: Pick<CaptionRequest, 'tracks'>,
  options: HearOptions = {},
): Promise<void> => hearPauses(s, { tracks }, options, talkFiles);

/**
 * How the captions are to be broken in a frame of this shape: a line is not to be wider than its box. None
 * stays longer than the film, which ends with the last clip that is not on the track `beside`.
 */
function shapeFor(p: Project, beside?: ID): CaptionShape {
  const shape = frameOf(p);
  const letter = SIZE * letterShare(shape) * shape.height * LETTER;
  const ends = Object.values(p.clips).reduce(
    (to, c) => (c.trackId === beside ? to : Math.max(to, clipEnd(c))),
    0,
  );
  return { fps: fpsOf(p.settings), letters: Math.min(42, Math.floor((BOX * shape.width) / letter)), ends };
}

/** The size of a caption as a share of the height, its box as one of the width, and a letter as one of the size. */
const SIZE = 0.05;
const BOX = 0.8;
const LETTER = 0.56;

/**
 * A caption as a title on the track `trackId`, as those of a subtitle file are. It knows when each of its
 * words is said, so that they can light up with the voice (`spokenWords.ts`).
 */
export function captionClip(
  trackId: ID,
  { text, start, end, words }: Pick<CaptionLine, 'text' | 'start' | 'end' | 'words'>,
  shape: FrameShape,
): Clip {
  return makeClip('text', trackId, {
    name: Array.from(text.replace(/\n/g, ' ')).slice(0, 40).join(''),
    start,
    duration: end - start,
    fit: 'none',
    y: captionEdge(shape),
    text: {
      ...DEFAULT_TEXT,
      content: text,
      words: saidWords({ text, words }),
      size: SIZE * letterShare(shape),
      weight: 600,
      boxWidth: BOX,
      bg: { ...DEFAULT_TEXT.bg, enabled: true },
      grow: 'up',
    },
  });
}

/** The stretches in which somebody speaks between two frames, or a sentence that says why they are not known. */
function heardOn(
  s: TextCaptionHost,
  p: Project,
  tracks: readonly ID[],
  from: number,
  to: number,
): Span[] | string {
  const files = talkFiles(p, { tracks });
  if (!files.length) return 'No sound is heard on this track. Choose the one with the voice.';
  const all = talkOn(p, { tracks }, s.speech);
  if (!all) return 'The sound is still being listened to.';
  const missing = files.find((id) => s.speech.unheard?.(id));
  if (missing) return `“${p.assets[missing].name}” cannot be listened to. Try again when it has loaded.`;
  return all.map(([a, b]): Span => [Math.max(a, from), Math.min(b, to)]).filter(([a, b]) => b > a);
}

/** Make captions of a text and lay them under the voice, as one step to undo. */
export function captionsFromText(s: TextCaptionHost, request: CaptionRequest, step?: OpenStep): CaptionsDone {
  const { text, tracks, from = 0, to = Infinity } = request;
  const meta = s.getMeta();
  if (!mayEdit(meta)) return not(refusalNotice(meta));
  if (!/[\p{L}\p{N}]/u.test(text)) return not('Paste the text that is said first.');
  if (text.includes('-->') && parseSubtitles(text).length)
    return not('This text has times already. Save it as an .srt file and import that: its times are kept.');
  const p = s.store.get();
  const heard = heardOn(s, p, tracks, from, to);
  if (typeof heard === 'string') return not(heard);
  const clips = tracks.flatMap((id) => clipsOnTrack(p, id));
  // Singing and whispering are not always heard as a voice. Then the text has all the time there is.
  const whole: Span = [
    Math.max(from, Math.min(...clips.map((c) => c.start))),
    Math.min(to, Math.max(...clips.map(clipEnd))),
  ];
  if (whole[1] <= whole[0])
    return not('There is no sound in this part. Mark the part in which the text is said.');
  const made = captionsFor(text, heard.length ? heard : [whole], shapeFor(p));
  if (!made.lines.length) return not('Paste the text that is said first.');

  const shape = frameOf(p);
  const track = addTrack(p, 'video');
  const edits: Edit[] = [
    ...track.edits,
    { op: 'updateTrack', id: track.trackId, patch: { name: CAPTION_TRACK } },
    ...made.lines.map((line): Edit => ({ op: 'addClip', clip: captionClip(track.trackId, line, shape) })),
  ];
  s.store.commit(edits, { into: step });
  const after = s.store.get();
  const ids = clipsOnTrack(after, track.trackId).map((c) => c.id);
  if (after === p || !ids.length) return not('The captions could not be added.');
  const unsure = heard.length ? ids.filter((_, i) => made.lines[i]?.sure < SURE) : [];
  return { done: true, said: madeNotice(made, ids.length, unsure.length, !heard.length), clips: ids, unsure };
}

function madeNotice(
  { names, doubt }: Pick<ReturnType<typeof captionsFor>, 'names' | 'doubt'>,
  count: number,
  unsure: number,
  spread: boolean,
): string {
  const said = spread
    ? [`Added ${some(count, 'caption', 'captions')}. Nobody was heard speaking, so they are spread evenly.`]
    : [`Added ${some(count, 'caption', 'captions')}, lined up roughly with the voice.`];
  if (names.length)
    said.push(
      names.length > 1 ? `The names ${listed(names)} are left out.` : `The name ${names[0]} is left out.`,
    );
  if (doubt === 'long')
    said.push(
      spread
        ? 'The text is too long for this part, so they pass too quickly.'
        : 'The text is longer than what is said here, so many are in the wrong place.',
    );
  else if (doubt === 'short' && !spread)
    said.push('Much more is said here than the text has. Mark the part it belongs to and try again.');
  else if (unsure) said.push(`${unsure} of them may be more than a second off.`);
  return said.join(' ');
}

/**
 * The captions of a track that came with times of their own, out of a file or by hand: those stay when
 * another is moved. That is all of them where hardly one knows when its words are said, and else none.
 */
function timedOn(p: Project, track: ID): Clip[] {
  const all = clipsOnTrack(p, track).filter((c) => c.type === 'text');
  return all.filter((c) => c.text?.words).length * 2 < all.length ? all : [];
}

/** Seconds without a caption after which the next one belongs to another text. */
const APART = 10;

/**
 * The captions on the track that hang together with those that are `certain`, and those that these are put
 * before or behind. `before` is the frame at which something else begins.
 */
function captionsAround(p: Project, certain: ReadonlyMap<ID, number>): { clips: Clip[]; before: number } {
  const all = clipsOnTrack(p, p.clips[[...certain.keys()][0]].trackId);
  const apart = APART * fpsOf(p.settings);
  const isCaption = (c: Clip): boolean => c.type === 'text' && !!c.text?.content.trim();
  const [first, last] = [Math.min(...certain.values()), Math.max(...certain.values())];
  let from = all.findIndex((c) => certain.has(c.id));
  let to = all.findLastIndex((c) => certain.has(c.id)) + 1;
  while (
    from > 0 &&
    isCaption(all[from - 1]) &&
    (all[from].start - clipEnd(all[from - 1]) < apart || clipEnd(all[from - 1]) > first)
  )
    from--;
  while (
    to < all.length &&
    isCaption(all[to]) &&
    (all[to].start - clipEnd(all[to - 1]) < apart || all[to].start <= last)
  )
    to++;
  return { clips: all.slice(from, to).filter(isCaption), before: all[to]?.start ?? Infinity };
}

/**
 * Where captions go when some of them begin at frames that are certain: those whose time changes. The
 * captions that begin at `until` or later are not touched.
 */
function sharedOut(
  s: TextCaptionHost,
  p: Project,
  certain: ReadonlyMap<ID, number>,
  tracks: readonly ID[],
  until = Infinity,
): { edits: Edit[]; clips: ID[]; unsure: ID[] } {
  const around = captionsAround(p, certain);
  const clips = around.clips.filter((c) => c.start < until);
  const before = Math.min(around.before, until);
  const lines = clips.map((c): CaptionLine => ({
    text: c.text!.content,
    start: c.start,
    end: clipEnd(c),
    words: [],
    sure: 1,
  }));
  const sure = new Map<number, number>();
  clips.forEach((c, i) => {
    const frame = certain.get(c.id);
    if (frame !== undefined) sure.set(i, frame);
  });
  const heard = heardOn(s, p, tracks, 0, Infinity);
  const speech = typeof heard === 'string' ? [] : heard;
  const after = shareOut(lines, sure, speech, shapeFor(p, clips[0]?.trackId), before);
  const moved = after.flatMap((line, i) => {
    const c = clips[i];
    return line.start === c.start && line.end === clipEnd(c) ? [] : [{ c, line }];
  });
  const edits = moved.map(({ c, line }): Edit => ({
    op: 'updateClip',
    id: c.id,
    patch: { start: line.start, duration: line.end - line.start, ...worded(c, line) },
  }));
  return {
    // Something else on their track that one was put over stays where it is.
    edits: [
      ...edits,
      ...separateClips(
        applyEdits(p, edits),
        moved.map(({ c }) => c.id),
      ),
    ],
    clips: moved.map(({ c }) => c.id),
    unsure: speech.length ? moved.filter(({ line }) => line.sure < SURE).map(({ c }) => c.id) : [],
  };
}

/** When the words of a caption are said that has got another place. One that only ends sooner keeps its own. */
function worded(c: Clip, line: CaptionLine): Pick<Clip, 'text'> | null {
  const text = c.text!;
  if (line.words.length) return { text: { ...text, words: saidWords(line) } };
  const last = line.end - line.start - 1;
  return text.words && { text: moveWords(text, (at) => Math.min(at, last)) };
}

/** Why the captions of a track cannot be moved, or null. */
export const lockedNotice = (p: Project, trackId: ID): string | null => {
  const t = p.tracks[trackId];
  return t?.locked ? `${t.name || trackLabel(p, t)} is locked. Unlock it to move its captions.` : null;
};

/**
 * Have a caption begin at `frame`, and share out those that follow anew, as one step to undo. What lies
 * before it stays. `certain` are captions somebody has put in their place before, in the same sitting: they
 * stay as well, and what lies behind them is not touched.
 */
export function moveCaption(
  s: TextCaptionHost,
  clipId: ID,
  frame: number,
  { tracks, certain = [], step }: { tracks: readonly ID[]; certain?: Iterable<ID>; step?: OpenStep },
): CaptionsDone {
  const meta = s.getMeta();
  if (!mayEdit(meta)) return not(refusalNotice(meta));
  const p = s.store.get();
  const c = p.clips[clipId] as Clip | undefined;
  if (c?.type !== 'text') return not('This caption is no longer there.');
  const locked = lockedNotice(p, c.trackId);
  if (locked) return not(locked);
  const at = Math.max(0, Math.round(frame));
  const later = [...Array.from(certain, (id) => p.clips[id] as Clip | undefined), ...timedOn(p, c.trackId)];
  const until = Math.min(
    ...later
      .filter((d) => d?.trackId === c.trackId && d.id !== clipId && d.start > Math.max(at, c.start))
      .map((d) => d!.start),
  );
  const { edits, clips, unsure } = sharedOut(s, p, new Map([[clipId, at]]), tracks, until);
  if (!edits.length) return not('The caption begins there already.');
  s.store.commit(edits, { into: step });
  if (s.store.get() === p) return not('The caption could not be moved.');
  return { done: true, said: lined('Moved the caption', clips, new Set([clipId])), clips, unsure };
}

/** What was done to those that were put somewhere, and how many others went with them. */
function lined(done: string, clips: readonly ID[], put: { has(id: ID): boolean }): string {
  const others = clips.filter((id) => !put.has(id)).length;
  return others ? `${done} and lined up ${some(others, 'other', 'others')} anew.` : `${done}.`;
}

/** The frame a press was meant for that came while the film was playing: everybody is a little late. */
export function pressedAt(s: TextCaptionHost, tracks: readonly ID[], frame: number, rate: number): number {
  const p = s.store.get();
  const heard = heardOn(s, p, tracks, 0, Infinity);
  return tappedAt(frame, typeof heard === 'string' ? [] : heard, fpsOf(p.settings), rate);
}

/** Somebody who listens to the film and presses a key at the beginning of every caption. */
export interface TapAlong {
  /** The caption that the next press begins, or null when there is none left. */
  next(): Clip | null;
  /** The key was pressed while the film stood at `frame`, played `rate` times as fast as it is. */
  tap(frame: number, rate?: number): void;
  /** The last press did not count. */
  back(): void;
  /** The captions that were tapped, in order. */
  put(): ID[];
  /** Put the captions where they were tapped, those after the last one shared out anew: one step to undo. */
  finish(step?: OpenStep): CaptionsDone;
}

/**
 * Tap along with the captions on a track, from the one at `frame` on. Nothing is changed before `finish`,
 * and leaving without it leaves everything as it was. What somebody else has changed by then counts.
 */
export function tapAlong(
  s: TextCaptionHost,
  { track, tracks, frame = 0 }: { track: ID; tracks: readonly ID[]; frame?: number },
): TapAlong {
  /** The captions that were tapped, where each lay, and where it is to begin. */
  const taps: { id: ID; was: number; at: number }[] = [];
  const captions = (): Clip[] =>
    clipsOnTrack(s.store.get(), track).filter((c) => c.type === 'text' && c.text?.content.trim());
  const first = captions().find((c) => clipEnd(c) > frame)?.id;
  const next = (): Clip | null => {
    const all = captions();
    const last = taps[taps.length - 1];
    if (!last) return all.find((c) => c.id === first) ?? all.find((c) => clipEnd(c) > frame) ?? null;
    const place = all.findIndex((c) => c.id === last.id);
    if (place >= 0) return all[place + 1] ?? null;
    // Somebody has removed the last one: on with what lies behind the place it had.
    return all.find((c) => c.start >= last.was && !taps.some(({ id }) => id === c.id)) ?? null;
  };
  return {
    next,
    tap(at, rate = 1) {
      const caption = next();
      if (!caption) return;
      const from = pressedAt(s, tracks, at, rate);
      const least = (taps[taps.length - 1]?.at ?? -1) + 1;
      taps.push({ id: caption.id, was: caption.start, at: Math.max(from, least) });
    },
    back: () => void taps.pop(),
    put: () => taps.map(({ id }) => id),
    finish(step) {
      const meta = s.getMeta();
      if (!mayEdit(meta)) return not(refusalNotice(meta));
      const p = s.store.get();
      const sure = new Map(
        taps.filter(({ id }) => p.clips[id]?.trackId === track).map(({ id, at }) => [id, at]),
      );
      if (!sure.size) return not('No caption was tapped, so nothing has changed.');
      const locked = lockedNotice(p, track);
      if (locked) return not(locked);
      const last = Math.max(...sure.values(), ...[...sure.keys()].map((id) => p.clips[id].start));
      const later = timedOn(p, track).filter((c) => c.start > last && !sure.has(c.id));
      const until = Math.min(...later.map((c) => c.start));
      const { edits, clips, unsure } = sharedOut(s, p, sure, tracks, until);
      s.store.commit(edits, { into: step });
      if (s.store.get() === p) return not('The captions lie where you tapped already.');
      return {
        done: true,
        said: lined(`Put ${some(sure.size, 'caption', 'captions')} where you tapped`, clips, sure),
        clips,
        unsure,
      };
    },
  };
}
