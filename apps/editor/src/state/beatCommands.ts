/**
 * The commands about the beats of a song: finding them, putting them right, and cutting to them. They are
 * part of `cmd` (`commands.ts`), which hands each on by name. What they do is in `beats.ts`.
 */
import { clipEnd, NO_BEATS_UNDER, planToBeat, type Clip, type ID, type Project } from '@tandem/core';
import { beatLines } from '../features/timeline/beatMarks';
import { currentSession } from '../session/hooks';
import type { Session } from '../session/session';
import { toast, type MenuEntry } from '../ui/core';
import {
  beatChoices,
  changeBeats,
  cutToBeat,
  lastsFor,
  markBeats,
  songToMark,
  songUnder,
  theMusic,
  type BeatChange,
  type BeatsDone,
} from './beats';
import { cmd, frame } from './commands';
import { isCaptionTrack } from './edits';
import { soundsOf } from './hearCommands';
import { selectedThere } from './selected';
import { useUI } from './ui';
import { whyNoWork, work } from './working';

const ui = () => useUI.getState();

/** What was said of the beats the last time goes when something new is said of them. */
const BEATS = 'beats';
const MUSIC_FIRST = 'Select a clip with music.';
const NO_MUSIC_UNDER = 'There is no music under these clips.';
const ON_THE_SONG = 'Open the compound clip and mark the beats of the song in it.';
const PLAYHEAD_ON_SONG = 'Put the playhead on this clip first.';

const say = ({ done, said }: BeatsDone): void => {
  if (done) cmd.sayWithUndo(said, 'success', BEATS);
  else toast(said, 'info', undefined, undefined, BEATS);
};

const isOn = (c: Clip, at: number): boolean => at >= c.start && at < clipEnd(c);

/** Without a clip the selected sound is meant, else the music under the selected pictures, else the longest there is. */
function meant(s: Session, id: ID | undefined): ID | null {
  if (id) return id;
  const p = s.store.get();
  const { selection } = ui();
  const [sound] = soundsOf(
    p,
    selection.filter((one) => p.clips[one]?.type === 'audio'),
  );
  if (sound) return sound;
  if (!selectedThere(p, selection).length) return theMusic(p)?.id ?? null;
  return (songUnder(s, selection) ?? songToMark(s, selection))?.id ?? null;
}

/** Listen to the song in a clip. Null when it was given up, when something else is going on, or the project was left. */
const find = (s: Session, song: ID): Promise<BeatsDone | null> =>
  work(s, 'Finding the beats…', (signal, tell) => markBeats(s, song, { signal, onProgress: tell })).catch(
    (err: unknown) => {
      console.error(err);
      return { done: false, said: 'The song could not be listened to. Nothing has changed.' };
    },
  );

/** What to do to see them, where the lines would lie too close together at this zoom. */
function withZoom(s: Session, song: ID, said: string): string {
  const p = s.store.get();
  const c = p.clips[song] as Clip | undefined;
  return c && !beatLines(p, c, ui().ppf) ? `${said} Zoom in on the timeline to see them.` : said;
}

/** Find the beats of the song in clip `id`, else in the clip that is meant, and show them on it. */
export async function markTheBeats(id?: ID): Promise<void> {
  const s = currentSession();
  if (!s) return;
  const song = meant(s, id);
  if (!song) {
    say({ done: false, said: MUSIC_FIRST });
    return;
  }
  const found = await find(s, song);
  if (found && currentSession() === s)
    say(found.done ? { done: true, said: withZoom(s, song, found.said) } : found);
}

/** Put the beats right: twice or half as many, those in between, a bar that begins at the playhead, or none. */
export function putBeatsRight(to: BeatChange['to'], id?: ID): void {
  const s = currentSession();
  if (!s) return;
  const song = meant(s, id);
  if (!song) say({ done: false, said: MUSIC_FIRST });
  else if (to === 'bar' && !isOn(s.store.get().clips[song], frame()))
    say({ done: false, said: PLAYHEAD_ON_SONG });
  else {
    const { done, said } = changeBeats(s, song, to === 'bar' ? { to, frame: frame() } : { to });
    say({ done, said: done && to !== 'none' ? withZoom(s, song, said) : said });
  }
}

/**
 * Have each of the clips last `every` beats of the music under them, or end on the beat nearest to where it
 * ends. Where the beats of the music are not known they are found first, and one Undo takes back both.
 */
export async function cutToTheBeat(every: number | 'nearest', ids?: readonly ID[]): Promise<void> {
  const s = currentSession();
  if (!s) return;
  const clips = [...(ids ?? ui().selection)];
  const why = whyNoCutToBeat(s, clips);
  if (why) {
    say({ done: false, said: why });
    return;
  }
  let first: BeatsDone | null = null;
  if (!songUnder(s, clips)) {
    first = await find(s, songToMark(s, clips)!.id);
    if (!first || currentSession() !== s) return;
    if (!first.done) {
      if (!songUnder(s, clips)) {
        say(first);
        return;
      }
      // Somebody else has marked them meanwhile. That is their step, and the cuts are one of their own.
      first = null;
    }
  }
  const cut = cutToBeat(s, { clips, every }, { merge: !!first });
  say(first ? { done: true, said: `${first.said} ${cut.said}` } : cut);
}

/** Why these clips cannot be cut to the beat, or null. That nobody has marked the beats yet is no reason. */
export function whyNoCutToBeat(s: Session, clips: readonly ID[]): string | null {
  const { refused } = planToBeat(s.store.get(), { clips, every: 'nearest' });
  if (refused !== NO_BEATS_UNDER) return refused;
  return songToMark(s, clips) ? whyNoWork() : NO_MUSIC_UNDER;
}

/** Whether there are pictures among the clips with music under them, so that a menu offers to cut them to it. */
export const mayCutToBeat = (s: Session, clips: readonly ID[]): boolean =>
  clips.some((id) => !isCaptionTrack(s.store.get().tracks[s.store.get().clips[id]?.trackId])) &&
  !!(songUnder(s, clips) ?? songToMark(s, clips));

// ───────────────────────────────────────────────────────────── menus ──

/** Finds the beats of the song in a sound clip. */
export const markEntry = (c: Clip) => ({
  label: 'Mark the beats',
  off: c.seqId != null ? ON_THE_SONG : whyNoWork(),
  onSelect: () => void markTheBeats(c.id),
});

/** The entry of a song: it finds the beats, and once they are there it opens what puts them right. */
export const beatEntry = (p: Project, c: Clip) =>
  c.assetId && p.assets[c.assetId]?.beats ? { label: 'Beats', items: () => beatEntries(c) } : markEntry(c);

/** What puts the beats right that were found in a sound clip. */
export function beatEntries(c: Clip): MenuEntry[] {
  const change = (label: string, to: 'double' | 'half' | 'other' | 'none'): MenuEntry => ({
    label,
    onSelect: () => putBeatsRight(to, c.id),
  });
  return [
    change('Twice as many', 'double'),
    change('Half as many', 'half'),
    change('Move by half a beat', 'other'),
    {
      label: 'A bar begins at the playhead',
      off: !isOn(c, frame()) && PLAYHEAD_ON_SONG,
      onSelect: () => putBeatsRight('bar', c.id),
    },
    change('Remove the beats', 'none'),
  ];
}

const LENGTH = new Intl.NumberFormat('en', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** How the clips can be cut to the music under them, with the seconds each of them lasts then. */
export function cutEntries(s: Session, clips: readonly ID[]): MenuEntry[] {
  const p: Project = s.store.get();
  const song = songUnder(s, clips);
  const lasts = (every: number): string => (song ? ` (${LENGTH.format(lastsFor(p, song, every))} s)` : '');
  return [
    !song && { heading: 'Finds the beats of the music first' },
    ...beatChoices(p, song).map((every) => ({
      label: `${every === 1 ? 'Every beat' : `Every ${every} beats`}${lasts(every)}`,
      onSelect: () => void cutToTheBeat(every, clips),
    })),
    { label: 'Nearest beat', onSelect: () => void cutToTheBeat('nearest', clips) },
  ];
}
