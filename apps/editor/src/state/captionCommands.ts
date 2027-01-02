/**
 * The commands about captions that are made of a text and laid under the voice: making them, going through
 * those that may be in the wrong place, "It begins here", and tapping along. They are part of `cmd`
 * (`commands.ts`), which hands each on by name. What they do is in `textCaptions.ts`.
 */
import {
  clipEnd,
  fpsOf,
  nobodyOn,
  parseSubtitles,
  sequenceEnd,
  soundTracks,
  talkFiles,
  type Clip,
  type ID,
  type Project,
  type Steps,
} from '@tandem/core';
import { currentSession } from '../session/hooks';
import type { Session } from '../session/session';
import { toast } from '../ui/core';
import {
  captionsOn,
  closeCaptionBar,
  draftUsed,
  endTapping,
  keepDraft,
  keepStep,
  sitWith,
  toCheck,
  useCaptionBar,
  type Tapping,
} from './captionBar';
import { cmd, editing, frame } from './commands';
import { tracksSaid } from './ducking';
import { isCaptionTrack } from './edits';
import {
  captionsFromText,
  hearCaptions,
  lockedNotice,
  moveCaption,
  pressedAt,
  tapAlong,
  voiceTracks,
  type CaptionRequest,
  type CaptionsDone,
} from './textCaptions';
import { useUI } from './ui';
import { NO_SOUND } from './why';
import { inPieces, soon } from './pieces';
import { work } from './working';

const ui = () => useUI.getState();
const bar = () => useCaptionBar.getState();

/** What was said of the captions before goes when something new is said of them. */
const CAPTIONS = 'captions';
const say = (text: string): void => toast(text, 'info', undefined, undefined, CAPTIONS);

/** Seconds that are heard before a caption, to come into what is said there. */
const BEFORE = 2;

/** Whether the voice on these tracks has been listened to, asked without beginning it. */
const isHeard = (s: Session, tracks: readonly ID[]): boolean =>
  talkFiles(s.store.get(), { tracks }).every((id) => s.speech.known(id) !== null || s.speech.unheard(id));

/**
 * Have the voice listened to where it is not known yet, and then do `then`, which is called `after` while it
 * goes on. Null when it was given up or something else is going on: nothing was done then. Where the tracks
 * were `guessed` and nobody is heard on them, the others are listened to as well, and `then` is given the one
 * somebody is heard on.
 */
async function heardFirst<T>(
  s: Session,
  name: string,
  tracks: readonly ID[],
  then: (tracks: readonly ID[]) => Steps<T>,
  { after = name, guessed = false }: { after?: string; guessed?: boolean } = {},
): Promise<T | null> {
  const files = talkFiles(s.store.get(), { tracks });
  let done: T | null = null;
  try {
    done = await work(s, name, async (signal, tell) => {
      await hearCaptions(s, { tracks }, { signal, onProgress: tell });
      let voices = tracks;
      if (guessed && nobodyOn(s.store.get(), tracks, s.speech)) {
        const all = soundTracks(s.store.get()).map((t) => t.id);
        await hearCaptions(s, { tracks: all }, { signal, onProgress: tell });
        const likely = voiceTracks(s).filter((t) => t.likely);
        if (likely.length) voices = likely.map(({ id }) => id);
      }
      tell(null, after);
      return inPieces(then(voices), signal, tell);
    });
  } catch (err) {
    console.error(err);
    say('The voice could not be listened to. Nothing has changed.');
  }
  if (done === null) s.speech.leave([...files, ...talkFiles(s.store.get(), { tracks })]);
  return done;
}

// ────────────────────────────────────────────────────────────── making them ──

/** Whether what was pasted is a file of captions, whose times are kept. */
export const hasTimes = (text: string): boolean => text.includes('-->') && parseSubtitles(text).length > 0;

/** Ask for the text. Who may change nothing here is told so, and not asked. */
export const askForText = (): void => editing(() => ui().set({ dialog: 'captions' }));

/**
 * Make captions of a text. What was put into the window is kept until something has come of it. `guessed`:
 * nobody has said on which track it is said, `request.tracks` are where somebody most likely speaks.
 */
export async function makeCaptions(request: CaptionRequest, guessed = false): Promise<void> {
  const s = currentSession();
  if (!s) return;
  if (hasTimes(request.text)) {
    cmd.importSubtitles(request.text);
    keepDraft(s, null);
    return;
  }
  const step = s.store.openStep();
  let voices = request.tracks;
  const made = await heardFirst(
    s,
    'Making the captions…',
    request.tracks,
    (tracks) => captionsFromText(s, { ...request, tracks: (voices = tracks) }, step),
    { guessed },
  );
  if (!made || currentSession() !== s) return;
  if (!made.done) {
    toast(made.said, 'info', { label: 'Back to the text', run: askForText }, undefined, CAPTIONS);
    return;
  }
  draftUsed(s, step);
  const p = s.store.get();
  const [first] = made.clips;
  sitWith(s, p.clips[first].trackId, voices);
  keepStep(s, { step, put: [], clips: made.clips, unsure: made.unsure });
  cmd.closeSource();
  const by =
    voices === request.tracks
      ? ''
      : ` Nobody is heard on ${tracksSaid(p, request.tracks)}, so they go by ${tracksSaid(p, voices)}.`;
  cmd.sayWithUndo(made.said + by, 'success', CAPTIONS);
  if (made.unsure.length) lookAt(p.clips[made.unsure[0]]);
  else cmd.seek(p.clips[first].start);
}

// ──────────────────────────────────────────────────── the one that is meant ──

/** The tracks with the voice for the captions on a track: those they were made with, else where somebody most likely speaks. */
function voicesFor(s: Session, track: ID): readonly ID[] {
  const now = bar();
  const { tracks } = s.store.get();
  if (now.track === track) return now.voices.filter((id) => Object.hasOwn(tracks, id));
  const all = voiceTracks(s);
  return (all.length === 1 ? all : all.filter((one) => one.likely)).map(({ id }) => id);
}

/** The tracks with captions that can be meant: the one they were made on last, else those from the top down. */
function captionTracks(p: Project): ID[] {
  const { track } = bar();
  const all = Object.values(p.tracks)
    .filter((t) => isCaptionTrack(t) && captionsOn(p, t.id).length)
    .sort((a, b) => b.order - a.order)
    .map((t) => t.id);
  return track && captionsOn(p, track).length ? [track, ...all.filter((id) => id !== track)] : all;
}

/** The caption that a command is about: `id`, else the selected one, else the one that is seen at the playhead. */
function meant(p: Project, id?: ID): Clip | null {
  const asked = id ?? ui().selection.find((one) => p.clips[one]?.type === 'text');
  if (asked) return p.clips[asked] && isCaption(p, p.clips[asked]) ? p.clips[asked] : null;
  const at = frame();
  const all = captionTracks(p).flatMap((track) => captionsOn(p, track));
  return all.find((c) => c.start <= at && at < clipEnd(c)) ?? null;
}

const CAPTION_FIRST = 'Select a caption first.';
const NO_CAPTIONS = 'There are no captions on the timeline.';

// ─────────────────────────────────────────────────────────── one by one ──

/** Show a caption: it is selected, and the playhead stands where it begins. */
function lookAt(c: Clip): void {
  useCaptionBar.setState({ mode: 'check', at: c.id, tapping: null });
  ui().select([c.id]);
  cmd.seek(c.start);
}

/** Why there is none to go to: they are only known of captions that were made from a text on this visit. */
export function whyNoCheck(p: Project): string | null {
  if (toCheck(p, bar()).length) return null;
  return bar().track
    ? 'There is no caption left to check.'
    : 'Only captions you have just made from a text are checked.';
}

/** Go to the next caption that may be in the wrong place, or with -1 to the one before, and round at the end. */
export function checkCaption(dir: -1 | 1 = 1): void {
  editing((s, p) => {
    const all = toCheck(p, bar());
    const why = whyNoCheck(p);
    if (why) {
      closeCaptionBar();
      say(why);
      return;
    }
    const now = bar().at ? s.store.get().clips[bar().at!] : undefined;
    const from = now?.start ?? frame();
    const next =
      dir > 0 ? all.find((c) => c.start > from) : all.findLast((c) => c.start < from && c.id !== now?.id);
    lookAt(next ?? all[dir > 0 ? 0 : all.length - 1]);
  });
}

/** The caption that is looked at is where it belongs: on to the next. */
export function captionIsRight(): void {
  const s = currentSession();
  const { at } = bar();
  if (!s || !at) return;
  keepStep(s, { step: null, put: [at], clips: [], unsure: [] });
  checkCaption();
}

/** Play from a little before the caption that is looked at. */
export function hearCaption(): void {
  const s = currentSession();
  const c = bar().at ? s?.store.get().clips[bar().at!] : undefined;
  if (!s?.player || !c) return;
  if (ui().recording) {
    say('Stop the voiceover first.');
    return;
  }
  cmd.closeSource();
  cmd.seek(before(s, c.start));
  s.player.play();
}

/** What is going on while the captions behind one that was put somewhere get their places. */
const LINING_UP = 'Lining up the captions…';

const before = (s: Session, at: number): number =>
  Math.max(0, Math.round(at - BEFORE * fpsOf(s.store.get().settings)));

/**
 * Have a caption begin where the playhead is, and line up those that follow anew. Pressed while the film is
 * playing it means the word that has just been heard.
 */
export async function captionBegins(id?: ID): Promise<void> {
  const s = currentSession();
  if (!s) return;
  const at = frame();
  const { playing = false, rate = 1 } = s.player?.getState() ?? {};
  let c: Clip | null = null;
  editing((_, p) => {
    c = meant(p, id);
    const why = c ? lockedNotice(p, c.trackId) : captionTracks(p).length ? CAPTION_FIRST : NO_CAPTIONS;
    if (!why) return;
    c = null;
    say(why);
  });
  if (!c) return;
  const caption: Clip = c;
  const tracks = voicesFor(s, caption.trackId);
  const step = s.store.openStep();
  const move = (): Steps<CaptionsDone> => {
    const to = playing && rate > 0 ? pressedAt(s, tracks, at, rate) : at;
    const certain = (): Iterable<ID> => (bar().track === caption.trackId ? bar().certain : []);
    return moveCaption(s, caption.id, to, { tracks, certain, step });
  };
  const got = isHeard(s, tracks)
    ? await soon(s, LINING_UP, move())
    : await heardFirst(s, 'Listening…', tracks, move, { after: LINING_UP });
  if (!got || currentSession() !== s) return;
  if (!got.done) {
    say(got.said);
    return;
  }
  sitWith(s, caption.trackId, tracks);
  keepStep(s, { step, put: [caption.id], clips: got.clips, unsure: got.unsure });
  cmd.sayWithUndo(got.said, 'success', CAPTIONS);
}

// ─────────────────────────────────────────────────────────── tapping along ──

const SLOW = 0.5;
const rateOf = ({ slow }: Pick<Tapping, 'slow'>): number => (slow ? SLOW : 1);

/** There is only the voice to be listened to. */
function* nothingMore(): Steps<true> {
  return true;
}

/** The first caption that is tapped: `id`, else the selected one, else the one that is seen or comes next, else the first. */
function tapsFrom(p: Project, id?: ID): Clip | null {
  const one = meant(p, id);
  if (one) return one;
  const [track] = captionTracks(p);
  if (!track) return null;
  const all = captionsOn(p, track);
  return all.find((c) => c.start >= frame()) ?? all[0];
}

/** Play the film from a little before a caption, and have every press of the space bar begin the next one. */
export async function tapCaptions(id?: ID): Promise<void> {
  const s = currentSession();
  if (!s) return;
  let from: Clip | null = null;
  editing((_, p) => {
    from = tapsFrom(p, id);
    // Said before somebody has tapped for minutes, and not at the end.
    const why = from
      ? (lockedNotice(p, from.trackId) ?? (ui().recording ? 'Stop the voiceover first.' : null))
      : NO_CAPTIONS;
    if (!why) return;
    from = null;
    say(why);
  });
  const first = from as Clip | null;
  if (!first) return;
  const { trackId, start } = first;
  const tracks = voicesFor(s, trackId);
  // A press goes to where somebody begins to speak, if that is near. So the voice has to be known.
  if (!isHeard(s, tracks) && !(await heardFirst(s, 'Listening…', tracks, nothingMore))) return;
  if (currentSession() !== s || !s.player) return;
  sitWith(s, trackId, tracks);
  const along = tapAlong(s, { track: trackId, tracks, frame: start });
  cmd.closeSource();
  ui().clearSelection();
  useCaptionBar.setState({ mode: 'tap', tapping: { along, presses: [], slow: false } });
  cmd.seek(before(s, start));
  s.player.play();
}

const now = (): { s: Session; tapping: Tapping } | null => {
  const s = currentSession();
  const { tapping } = bar();
  return s?.player && tapping ? { s, tapping } : null;
};
const tapped = (change: Partial<Tapping>): void =>
  useCaptionBar.setState(({ tapping }) => ({ tapping: tapping && { ...tapping, ...change } }));

/** The next caption begins now. While the film stands it goes on first: nothing is heard that one could tap to. */
export function tap(): void {
  const on = now();
  if (!on) return;
  const { s, tapping } = on;
  const { playing, rate } = s.player!.getState();
  if (!playing) {
    if (frame() < sequenceEnd(s.store.get())) s.player!.play(rateOf(tapping));
    return;
  }
  if (!tapping.along.next()) return;
  const at = frame();
  tapping.along.tap(at, rate);
  tapped({ presses: [...tapping.presses, at] });
}

/** The last press did not count: the film goes back to a little before it. */
export function tapBack(): void {
  const on = now();
  const last = on?.tapping.presses.at(-1);
  if (!on || last === undefined) return;
  on.tapping.along.back();
  tapped({ presses: on.tapping.presses.slice(0, -1) });
  const { playing } = on.s.player!.getState();
  cmd.seek(before(on.s, last));
  if (!playing) on.s.player!.play(rateOf(on.tapping));
}

/** Half as fast, or as fast as it is. */
export function tapSlowly(slow: boolean): void {
  const on = now();
  if (!on) return;
  tapped({ slow });
  if (on.s.player!.getState().playing) on.s.player!.play(rateOf({ slow }));
}

/** Put the captions where they were tapped. */
export async function finishTapping(): Promise<void> {
  const on = now();
  if (!on) return;
  const { s, tapping } = on;
  // Somebody has locked the track meanwhile, or Enter came too soon. What was tapped is not lost for that.
  const why = tapping.presses.length
    ? lockedNotice(s.store.get(), bar().track!)
    : 'No caption has been tapped yet.';
  if (why) {
    say(why);
    return;
  }
  s.player!.pause();
  const step = s.store.openStep();
  const { track } = bar();
  // For as long as it takes there is nothing to tap. Once it is stopped nothing of it is lost.
  useCaptionBar.setState({ mode: null, tapping: null });
  const got = await soon(s, LINING_UP, tapping.along.finish(step));
  if (currentSession() !== s || bar().track !== track) return;
  // Somebody may have begun to tap anew in the meantime.
  const free = !bar().tapping;
  if (!got) {
    if (free) useCaptionBar.setState({ mode: 'tap', tapping });
    return;
  }
  if (got.done) keepStep(s, { step, put: tapping.along.put(), clips: got.clips, unsure: got.unsure });
  if (free) endTapping(s.store.get());
  if (!got.done) {
    say(got.said);
    return;
  }
  cmd.sayWithUndo(got.said, 'success', CAPTIONS);
}

/** Leave everything as it was. Somebody who has tapped for a while can go on all the same. */
export function leaveTapping(): void {
  const on = now();
  if (!on) return;
  const { s, tapping } = on;
  const { track } = bar();
  s.player!.pause();
  endTapping(s.store.get());
  const n = tapping.presses.length;
  if (!n) return;
  const again = (): void => {
    if (currentSession() !== s || bar().track !== track) return;
    // A frame that was laid over the picture meanwhile goes with the clip it is for.
    ui().clearSelection();
    useCaptionBar.setState({ mode: 'tap', tapping });
    cmd.seek(before(s, tapping.presses[n - 1]));
  };
  toast(
    'The captions are as they were.',
    'info',
    { label: 'Go on tapping', run: again },
    undefined,
    CAPTIONS,
  );
}

/** Whether a clip is a caption: one on a track for them, or on the one that is sat with whatever its name is by now. */
export const isCaption = (p: Project, c: Clip): boolean =>
  c.type === 'text' &&
  !!c.text?.content.trim() &&
  (isCaptionTrack(p.tracks[c.trackId]) || c.trackId === bar().track);

/** Why there is no voice to lay a text under, or null. */
export const whyNoVoice = (p: Project): string | null => (soundTracks(p).length ? null : NO_SOUND);
