/**
 * Music that goes down while somebody speaks: what the one press comes to on the tracks of the open
 * timeline, and what is said of a track that goes down. Which tracks are guessed and where they go
 * down is worked out in the core (`ducking.ts` there).
 */
import {
  applyEdits,
  DEFAULT_DUCK,
  calledTrack,
  duckingOnTrack,
  duckPress,
  nobodyOn,
  soundTracks,
  speechFiles,
  speechGuess,
  tracksOf,
  type Clip,
  type DuckPress,
  type Edit,
  type ID,
  type KnownSpeech,
  type Project,
  type Track,
} from '@tandem/core';
import type { SpeechFinder, Unheard } from '@tandem/engine';
import { listed } from '../ui/listed';
import { areSoundAlone, carriesFilm } from './soundAlone';

/** Whether the music of a track goes down while somebody speaks. */
export const ducks = (t: Track | undefined): boolean => !!t?.duck?.enabled;

const setDuck = (t: Track, enabled: boolean): Edit => ({
  op: 'updateTrack',
  id: t.id,
  patch: { duck: { ...(t.duck ?? DEFAULT_DUCK), enabled } },
});
const setSpeech = (id: ID, speech: boolean): Edit => ({ op: 'updateTrack', id, patch: { speech } });

/** Tracks in a sentence, each by its name or its place: `Music`, `A1 and A3`, `A1, A2 and Music`. */
export function tracksSaid(p: Project, ids: readonly ID[]): string {
  return listed(ids.map((id) => calledTrack(p, p.tracks[id])));
}

/** The other tracks that are ticked as those somebody speaks on. */
const ticked = (p: Project, trackId: ID): ID[] =>
  tracksOf(p)
    .audio.filter((t) => t.speech && t.id !== trackId)
    .map((t) => t.id);

/** The press on one track, as a menu or a row offers it. */
export interface DuckEntry {
  label: string;
  /** It has been made. */
  on: boolean;
  /** The tracks that go down with it. */
  music: ID[];
  /** It is offered on the track of the person who speaks, and is about the music on the others. */
  spoken: boolean;
}

/**
 * What the press is called on the track `trackId`, and whether it has been made. `heard` is what has been
 * listened to already, here and below: it tells a voice beside shots of a street from those shots.
 */
export function duckEntry(p: Project, trackId: ID, heard?: KnownSpeech): DuckEntry {
  const own = { label: 'Lower while somebody speaks', music: [trackId], spoken: false };
  if (ducks(p.tracks[trackId])) return { ...own, on: true };
  const press = duckPress(p, trackId, heard);
  if ('refused' in press || press.duck.includes(trackId)) return { ...own, on: false };
  return {
    label: 'Lower the music while this is speaking',
    on: p.tracks[trackId].speech && press.duck.every((id) => ducks(p.tracks[id])),
    music: press.duck,
    spoken: true,
  };
}

/** The audio tracks the clips among `ids` lie on, in their order. */
export const soundTracksOf = (p: Project, ids: readonly ID[]): ID[] => [
  ...new Set(
    ids
      .map((id) => p.clips[id])
      .filter((c): c is Clip => c?.type === 'audio')
      .map((c) => c.trackId),
  ),
];

/**
 * The track that is meant when nobody has pointed at one: the only one that would go down, or the
 * only one there is.
 */
export function musicMeant(p: Project, heard?: KnownSpeech): ID[] {
  const all = soundTracks(p).map((t) => t.id);
  if (all.length === 1) return all;
  const music = all.filter((id) => {
    const press = duckPress(p, id, heard);
    return !('refused' in press) && press.duck.includes(id);
  });
  return music.length === 1 ? music : [];
}

type Refused = Extract<DuckPress, { refused: string }>['refused'];

/** What the press does: its edits, and which tracks go down for which, or stay at their level now. */
export type DuckSwitch =
  { edits: Edit[]; said: string; down: ID[]; voices: ID[] } | { refused: Refused; trackId: ID; said: string };

const REFUSED: Record<Refused, (p: Project, trackId: ID) => string> = {
  alone: () =>
    'The music and the voice are on one track. Move one of them to a track of its own, then try again.',
  speaks: (p, id) =>
    `${tracksSaid(p, [id])} is the track somebody speaks on. Do this on the track with the music.`,
  nobody: () => 'Tick the tracks somebody speaks on.',
};

const goesDown = (p: Project, music: readonly ID[], speaking: readonly ID[]): string =>
  `${tracksSaid(p, music)} ${music.length === 1 ? 'goes' : 'go'} down while somebody speaks on ${tracksSaid(p, speaking)}.`;

/**
 * The one press on the tracks `ids`: on where it has not been made on all of them, else off. The
 * marks of the tracks somebody speaks on stay when the music comes back, except where the press is
 * taken back on one of several who speak: then the music stops going down for that one.
 */
export function duckSwitch(p: Project, ids: readonly ID[], heard?: KnownSpeech): DuckSwitch {
  if (ids.every((id) => duckEntry(p, id, heard).on)) return switchedOff(p, ids);
  const down = new Set<ID>();
  const voices = new Set<ID>();
  let refused: Refused = 'nobody';
  for (const id of ids) {
    const press = duckPress(p, id, heard);
    if ('refused' in press) refused = press.refused;
    else {
      press.duck.forEach((other) => down.add(other));
      press.speech.forEach((other) => voices.add(other));
    }
  }
  // Two that would each go down for the other: there is no telling which of them is the music.
  if (ids.length > 1) for (const id of voices) down.delete(id);
  if (!down.size) return { refused, trackId: ids[0], said: REFUSED[refused](p, ids[0]) };
  const music = [...down];
  const speaking = [...voices];
  return {
    edits: [
      ...music.filter((id) => !ducks(p.tracks[id])).map((id) => setDuck(p.tracks[id], true)),
      ...speaking.filter((id) => !p.tracks[id].speech).map((id) => setSpeech(id, true)),
    ],
    said: goesDown(p, music, speaking),
    down: music,
    voices: speaking,
  };
}

/**
 * Why a press on a song has another track go down: the song lies on the track with the sound of the
 * video, and that was taken for the voice. Null when it is not so, or when somebody has marked that
 * track as one with a voice. `picked` are the clips the press was made on.
 */
export function takenForVoice(p: Project, voices: readonly ID[], picked: readonly ID[]): string | null {
  const songs = picked.map((id) => p.clips[id]).filter((c) => c?.type === 'audio');
  const song = songs.find((c) => voices.includes(c.trackId) && !p.tracks[c.trackId].speech);
  if (!song || !areSoundAlone(p, songs) || !carriesFilm(p, song.trackId)) return null;
  const on = tracksSaid(p, [song.trackId]);
  return `${on} also has the sound of the video, which was taken for the voice.`;
}

function switchedOff(p: Project, ids: readonly ID[]): DuckSwitch {
  const up = new Set<ID>();
  const quiet: ID[] = [];
  for (const id of ids) {
    if (ducks(p.tracks[id])) up.add(id);
    // The clip of somebody who speaks: the music goes on going down for the others who do.
    else if (ticked(p, id).length) quiet.push(id);
    else {
      const press = duckPress(p, id);
      if (!('refused' in press)) press.duck.forEach((other) => up.add(other));
    }
  }
  const back = [...up];
  const left = tracksOf(p).audio.filter((t) => ducks(t) && !up.has(t.id));
  const said = back.length
    ? `${tracksSaid(p, back)} ${back.length === 1 ? 'stays at its' : 'stay at their'} level now.`
    : `${tracksSaid(
        p,
        left.map((t) => t.id),
      )} no longer ${left.length === 1 ? 'goes' : 'go'} down for ${tracksSaid(p, quiet)}.`;
  return {
    edits: [...back.map((id) => setDuck(p.tracks[id], false)), ...quiet.map((id) => setSpeech(id, false))],
    said,
    down: [],
    voices: [],
  };
}

/**
 * The switch in the drawer of a track, which is about that track and no other. Null where there is
 * no telling who speaks: whoever pressed it has to say.
 */
export function duckThis(p: Project, trackId: ID, on: boolean, heard?: KnownSpeech): Edit[] | null {
  const edits = [setDuck(p.tracks[trackId], on)];
  if (!on || ticked(p, trackId).length) return edits;
  const guess = speechGuess(p, trackId, heard);
  return guess.length ? [...edits, ...guess.map((id) => setSpeech(id, true))] : null;
}

/** Tick a track as one somebody speaks on, or take the tick away; `duck` goes down from then on. */
export const markSpeech = (p: Project, trackId: ID, speech: boolean, duck: ID | null): Edit[] => [
  setSpeech(trackId, speech),
  ...(speech && duck && p.tracks[duck] ? [setDuck(p.tracks[duck], true)] : []),
];

/**
 * The answer that somebody speaks on the very track the press was made on: it is marked, and the
 * others with sound go down for it. Null where there is no other.
 */
export function speaksItself(p: Project, trackId: ID): Extract<DuckSwitch, { edits: Edit[] }> | null {
  const mark = setSpeech(trackId, true);
  const press = duckPress(applyEdits(p, [mark]), trackId);
  if ('refused' in press) return null;
  const music = press.duck;
  return {
    edits: [mark, ...music.filter((id) => !ducks(p.tracks[id])).map((id) => setDuck(p.tracks[id], true))],
    said: goesDown(p, music, [trackId]),
    down: music,
    voices: [trackId],
  };
}

/** What a track that goes down comes to, as far as is known. */
export type DuckNow =
  /** Nobody has said on which track somebody speaks. */
  | { kind: 'untold' }
  /** The voices are being listened to; `part` of it is done. */
  | { kind: 'listening'; part: number }
  /** Nothing is said on those tracks, or it is not known of a file of theirs, and why (`unheard`). */
  | { kind: 'none'; unheard: Unheard | null }
  | { kind: 'dips'; times: number };

/** How the track `trackId` goes down now. Asking has the voices listened to: only for one that does. */
export function duckNow(p: Project, trackId: ID, speech: SpeechFinder): DuckNow {
  if (!ticked(p, trackId).length) return { kind: 'untold' };
  const files = speechFiles(p);
  if (files.some((id) => speech.of(id) === null)) return { kind: 'listening', part: speech.progress() };
  const times = duckingOnTrack(p, trackId, speech)?.dips.length ?? 0;
  if (times) return { kind: 'dips', times };
  const unheard = files.map((id) => speech.whyUnheard(id)).find((why) => why !== null) ?? null;
  return { kind: 'none', unheard };
}

const VOICE_UNHEARD: Record<Unheard, string> = {
  away: 'A file with a voice is not here yet',
  unreadable: 'A file with a voice cannot be read',
  undecodable: 'A file with a voice cannot be played here',
};

/** The same in words, as a sentence without its full stop. */
export function duckNowSaid(now: DuckNow): string {
  switch (now.kind) {
    case 'untold':
      return 'Tick the tracks somebody speaks on';
    case 'listening':
      return `Listening to the voices… ${Math.round(now.part * 100)} %`;
    case 'none':
      return now.unheard ? VOICE_UNHEARD[now.unheard] : 'No speech found';
    case 'dips':
      return `Goes down ${['', 'once', 'twice'][now.times] ?? `${now.times} times`}`;
  }
}

/**
 * Put right who speaks, where that was guessed and nobody is heard on those tracks: `music` goes down for
 * the track somebody is heard on then. `guessed` are the tracks that were marked with the press. Null where
 * nobody is heard on another one either. What is on those has to have been listened to (`soundTracks`).
 */
export function duckInstead(
  p: Project,
  music: readonly ID[],
  guessed: readonly ID[],
  heard: KnownSpeech,
): Extract<DuckSwitch, { edits: Edit[] }> | null {
  const wrong = guessed.filter((id) => p.tracks[id]?.speech);
  const down = music.filter((id) => ducks(p.tracks[id]));
  if (!down.length || !wrong.length || !nobodyOn(p, wrong, heard)) return null;
  const unmark = wrong.map((id) => setSpeech(id, false));
  const voices = speechGuess(applyEdits(p, unmark), down[0], heard).filter((id) => !wrong.includes(id));
  if (!voices.length) return null;
  const said = `Nobody is heard on ${tracksSaid(p, wrong)}. ${goesDown(p, down, voices)}`;
  return { edits: [...unmark, ...voices.map((id) => setSpeech(id, true))], said, down, voices };
}

/** What is said once when the voices have been listened to and there was nobody in them. */
export function nobodyFound(p: Project, music: readonly ID[], voices: readonly ID[], speech: SpeechFinder) {
  const still = music.filter((id) => {
    if (!ducks(p.tracks[id])) return false;
    const now = duckNow(p, id, speech);
    return now.kind === 'none' && !now.unheard;
  });
  const on = voices.filter((id) => p.tracks[id]?.speech);
  if (!still.length || !on.length) return null;
  const stays = still.length === 1 ? 'stays as loud as it is' : 'stay as loud as they are';
  return `No speech was found on ${tracksSaid(p, on)}, so ${tracksSaid(p, still)} ${stays}.`;
}
